import { AGENT_MESSAGE_TYPES, envelope, validateEnvelope } from '../../shared/src/agent-protocol.ts';
import { authenticateAgent } from '../../shared/src/agent-auth.ts';
import { pool, one, tx } from '../../shared/src/db.ts';
import { appendEvent, listen } from '../../shared/src/events.ts';
import { config } from '../../shared/src/config.ts';
import { log } from '../../shared/src/logger.ts';
import { decryptSecret } from '../../shared/src/crypto.ts';
import { redactObject, redactText } from '../../shared/src/redaction.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SOCKET_QUEUE_DEPTH = 32;
const LAST_SEEN_THROTTLE_MS = 30_000;
const redispatchAfterSeconds = 15;
const SECRET_KEY_RE = /password|passwd|pwd|secret|token|authorization|api[-_]?key|connectionstring|credential|privatekey|accesskey|accountkey|applicationkey/i;
const FLAG_KEY_RE = /^(?:has|keep|clear)[A-Z_]|(?:Enabled|Configured|Set)$/i;

function unsealCommandPayload(value, depth = 0) {
  if (depth > 12 || value === null || value === undefined || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => unsealCommandPayload(item, depth + 1));
  if (typeof value.__arSealedSecret === 'string' && Object.keys(value).length === 1) {
    return decryptSecret(value.__arSealedSecret);
  }
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = unsealCommandPayload(item, depth + 1);
  }
  return out;
}

function sanitizeCommandData(value, depth = 0) {
  if (depth > 12) return '[DEPTH_LIMIT]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactText(value);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 500).map((item) => sanitizeCommandData(item, depth + 1));
  if (typeof value.__arSealedSecret === 'string' && Object.keys(value).length === 1) {
    return '***REDACTED***';
  }
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === 'archiveBase64' && typeof item === 'string' && item.length <= 1_200_000 && /^[A-Za-z0-9+/]+={0,2}$/.test(item)) {
      out[key] = item;
    } else if (FLAG_KEY_RE.test(key) && typeof item === 'boolean') {
      out[key] = item;
    } else if (SECRET_KEY_RE.test(key)) {
      out[key] = typeof item === 'boolean' ? item : '***REDACTED***';
    } else {
      out[key] = sanitizeCommandData(item, depth + 1);
    }
  }
  return out;
}

const sessions = new Map<string, { ws: any; connectionStamp: string }>();

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

function validTimestamp(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

function validNonNegNumber(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function validInt(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  const n = Number(value);
  return Number.isInteger(n) ? n : null;
}

function jsonSend(ws: any, message: unknown) {
  if (ws.readyState !== 1) return false;
  const text = JSON.stringify(message);
  if (Buffer.byteLength(text) > config.maxAgentMessageBytes) return false;
  ws.send(text);
  return true;
}

function commandType(type: string) {
  return (
    ({
      executeJob: 'command.executeJob',
      refreshInventory: 'command.refreshInventory',
      collectDiagnostics: 'command.collectDiagnostics',
      updateAgent: 'command.updateAgent',
      cancel: 'command.cancel',
      getJobConfig: 'command.getJobConfig',
      createJob: 'command.createJob',
      updateJob: 'command.updateJob',
      deleteJob: 'command.deleteJob',
      getJobLogs: 'command.getJobLogs',
      getJobEnvironment: 'command.getJobEnvironment',
      testJobConnection: 'command.testJobConnection',
      configureAutomation: 'command.configureAutomation',
      repairAutomation: 'command.repairAutomation',
      removeAutomation: 'command.removeAutomation',
      validateAutomation: 'command.validateAutomation',
      listLocalLogs: 'command.listLocalLogs',
      readLocalLogs: 'command.readLocalLogs',
      deleteLocalLogs: 'command.deleteLocalLogs',
    } as Record<string, string>)[type] || null
  );
}

async function claimDispatch(commandId: string) {
  return tx(async (client) => {
    const result = await client.query(
      `update ar_commands
       set status='dispatched',
           dispatched_at=coalesce(dispatched_at,now()),
           last_dispatch_at=now(),
           dispatch_attempts=dispatch_attempts+1,
           version=version+1
       where id=$1
         and expires_at>now()
         and (status='queued' or (status='dispatched' and coalesce(last_dispatch_at,to_timestamp(0)) < now()-make_interval(secs=>$2::int)))
       returning *`,
      [commandId, redispatchAfterSeconds],
    );
    if (!result.rowCount) return null;
    const row = result.rows[0];
    await appendEvent(client, {
      organizationId: row.organization_id,
      type: row.dispatch_attempts > 1 ? 'command.redispatched' : 'command.dispatched',
      aggregateType: 'command',
      aggregateId: row.id,
      payload: {
        commandId: row.id,
        agentId: row.agent_id,
        machineId: row.machine_id,
        type: row.type,
        attempt: row.dispatch_attempts,
      },
    });
    return row;
  });
}

export async function dispatchPending(agentId: string) {
  if (!isUuid(agentId)) return 0;
  const session = sessions.get(agentId);
  if (!session?.ws || session.ws.readyState !== 1) return 0;
  const candidates = await pool.query(
    `select id from ar_commands
     where agent_id=$1 and expires_at>now()
       and (status='queued' or (status='dispatched' and coalesce(last_dispatch_at,to_timestamp(0)) < now()-make_interval(secs=>$2::int)))
     order by created_at limit 50`,
    [agentId, redispatchAfterSeconds],
  );
  let count = 0;
  for (const candidate of candidates.rows) {
    const command = await claimDispatch(candidate.id);
    if (!command) continue;
    const type = commandType(command.type);
    if (!type) {
      await pool.query(
        `update ar_commands set status='rejected',completed_at=now(),error_code='UNSUPPORTED_COMMAND_TYPE',error_summary='Tipo de comando não suportado pelo gateway.' where id=$1 and status='dispatched'`,
        [command.id],
      );
      continue;
    }
    let wirePayload;
    try {
      wirePayload = unsealCommandPayload(command.payload);
    } catch {
      await pool.query(
        `update ar_commands set status='failed',completed_at=now(),payload=$2::jsonb,error_code='SECRET_UNSEAL_ERROR',error_summary='Falha ao decifrar credencial transitória do comando.' where id=$1 and status='dispatched'`,
        [command.id, JSON.stringify(sanitizeCommandData(command.payload || {}))],
      );
      continue;
    }
    const sent = jsonSend(
      session.ws,
      envelope(
        type,
        {
          commandId: command.id,
          jobId: command.job_id,
          type: command.type,
          payload: wirePayload,
          expiresAt: command.expires_at,
          dispatchAttempt: command.dispatch_attempts,
        },
        command.id,
      ),
    );
    if (!sent) break;
    count += 1;
  }
  return count;
}

async function updateInventory(agent: any, msg: any) {
  const p = redactObject(msg.payload || {});
  await tx(async (client) => {
    const machine = p.machine || {};
    await client.query(
      `update ar_machines set display_name=case when metadata ? 'panelDisplayName' then display_name else coalesce($2,display_name) end,
       hostname=case when metadata ? 'panelHostname' then hostname else coalesce($3,hostname) end,
       os_name=coalesce($4,os_name),os_version=coalesce($5,os_version),architecture=coalesce($6,architecture),
       metadata=metadata||($7::jsonb-ARRAY['panelDisplayName','panelHostname']),updated_at=now() where id=$1`,
      [
        agent.machine_id,
        machine.displayName || null,
        machine.hostname || null,
        machine.osName || null,
        machine.osVersion || null,
        machine.architecture || null,
        JSON.stringify(machine.metadata || {}),
      ],
    );
    const sql = p.sqlBackup || {};
    await client.query(
      `insert into ar_sqlbackup_installations(machine_id,present,install_path,app_version,cli_version,service_name,service_status,discovery_source,discovery_confidence,detected_at,raw_sanitized)
       values($1,$2,$3,$4,$5,$6,$7,$8,$9,now(),$10::jsonb)
       on conflict(machine_id) do update set present=excluded.present,install_path=excluded.install_path,app_version=excluded.app_version,cli_version=excluded.cli_version,service_name=excluded.service_name,service_status=excluded.service_status,discovery_source=excluded.discovery_source,discovery_confidence=excluded.discovery_confidence,detected_at=now(),raw_sanitized=excluded.raw_sanitized`,
      [
        agent.machine_id,
        Boolean(sql.present),
        sql.installPath || null,
        sql.appVersion || null,
        sql.cliVersion || null,
        sql.serviceName || null,
        sql.serviceStatus || null,
        sql.discoverySource || null,
        validInt(sql.discoveryConfidence),
        JSON.stringify(sql.raw || {}),
      ],
    );
    const seen: string[] = [];
    for (const job of Array.isArray(p.jobs) ? p.jobs : []) {
      const stable = String(job.stableKey || job.nativeJobId || job.name || '').trim();
      if (!stable) continue;
      seen.push(stable);
      await client.query(
        `insert into ar_jobs(machine_id,native_job_id,stable_key,name,job_type,is_scheduled,schedule_state,last_native_run_at,source,confidence,databases,destinations,active,last_seen_at,metadata)
         values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,true,now(),$13::jsonb)
         on conflict(machine_id,stable_key) do update set native_job_id=excluded.native_job_id,name=excluded.name,job_type=excluded.job_type,is_scheduled=excluded.is_scheduled,schedule_state=excluded.schedule_state,last_native_run_at=excluded.last_native_run_at,source=excluded.source,confidence=excluded.confidence,databases=excluded.databases,destinations=excluded.destinations,inventory_version=ar_jobs.inventory_version+1,active=true,last_seen_at=now(),metadata=excluded.metadata`,
        [
          agent.machine_id,
          job.nativeJobId || null,
          stable,
          String(job.name || stable).slice(0, 300),
          job.jobType || null,
          job.isScheduled ?? null,
          job.scheduleState || null,
          validTimestamp(job.lastNativeRunAt),
          job.source || null,
          validInt(job.confidence),
          JSON.stringify(job.databases || []),
          JSON.stringify(job.destinations || []),
          JSON.stringify(job.metadata || {}),
        ],
      );
    }
    // Inventory.changed may be partial. Only a declared complete inventory is allowed
    // to deactivate jobs that disappeared from the latest snapshot.
    if (p.inventoryComplete === true) {
      if (seen.length) {
        await client.query(
          `update ar_jobs set active=false where machine_id=$1 and not(stable_key=any($2::text[]))`,
          [agent.machine_id, seen],
        );
      } else {
        await client.query(`update ar_jobs set active=false where machine_id=$1`, [agent.machine_id]);
      }
    }
    await client.query(
      `update ar_agents set capabilities=$2::jsonb,last_seen_at=now(),updated_at=now() where id=$1 and revoked_at is null`,
      [agent.id, JSON.stringify(p.capabilities || agent.capabilities || {})],
    );
    await appendEvent(client, {
      organizationId: agent.organization_id,
      type: 'inventory.updated',
      aggregateType: 'machine',
      aggregateId: agent.machine_id,
      payload: {
        machineId: agent.machine_id,
        agentId: agent.id,
        jobs: seen.length,
        inventoryComplete: p.inventoryComplete === true,
        sqlBackupPresent: Boolean(sql.present),
      },
    });
  });
}

function transitionFor(msg: any) {
  if (msg.type === 'command.accepted') return { status: 'accepted', time: 'accepted_at', event: 'command.accepted', allowed: ['queued', 'dispatched'] };
  if (msg.type === 'command.rejected') return { status: 'rejected', time: 'completed_at', event: 'command.rejected', allowed: ['queued', 'dispatched', 'accepted'] };
  if (msg.type === 'command.progress') return { status: 'running', time: 'started_at', event: 'command.running', allowed: ['dispatched', 'accepted', 'running'] };
  if (msg.type === 'command.completed') {
    const reported = String(msg.payload?.status || '').toLowerCase();
    const status = reported === 'cancelled' ? 'cancelled' : msg.payload?.success === false ? 'failed' : 'succeeded';
    return {
      status,
      time: 'completed_at',
      event: status === 'cancelled' ? 'command.cancelled' : status === 'failed' ? 'command.failed' : 'command.succeeded',
      allowed: ['queued', 'dispatched', 'accepted', 'running'],
    };
  }
  return null;
}

async function commandTransition(agent: any, msg: any) {
  const commandId = msg.payload?.commandId || msg.correlationId;
  if (!isUuid(commandId)) {
    log('warn', 'agent_invalid_command_id', { agentId: agent.id, commandId });
    return;
  }
  const transition = transitionFor(msg);
  if (!transition) return;
  const result = sanitizeCommandData(msg.payload?.result || {});
  const errorSummary = redactText(String(msg.payload?.errorSummary || '')).slice(0, 2000) || null;
  const isTerminal = ['succeeded', 'failed', 'cancelled', 'rejected'].includes(transition.status);
  await tx(async (client) => {
    const updated = await client.query(
      `update ar_commands set status=$2,${transition.time}=coalesce(${transition.time},now()),
       result=case when $3::jsonb='{}'::jsonb then result else $3::jsonb end,
       error_code=coalesce($4,error_code),error_summary=coalesce($5,error_summary),version=version+1
       where id=$1 and agent_id=$6 and machine_id=$7 and status=any($8::text[]) returning *`,
      [
        commandId,
        transition.status,
        JSON.stringify(result),
        msg.payload?.errorCode || null,
        errorSummary,
        agent.id,
        agent.machine_id,
        transition.allowed,
      ],
    );
    if (!updated.rowCount) return;
    if (isTerminal) {
      const redactedPayload = sanitizeCommandData(updated.rows[0].payload || {});
      await client.query(`update ar_commands set payload=$2::jsonb where id=$1`, [commandId, JSON.stringify(redactedPayload)]);
    }
    await appendEvent(client, {
      organizationId: agent.organization_id,
      type: transition.event,
      aggregateType: 'command',
      aggregateId: commandId,
      payload: {
        commandId,
        agentId: agent.id,
        machineId: agent.machine_id,
        status: transition.status,
        progress: msg.payload?.progress ?? null,
      },
    });
  });
}

async function executionMessage(agent: any, msg: any) {
  const p = redactObject(msg.payload || {});
  const rawCommandId = p.commandId ?? msg.correlationId ?? null;
  if (rawCommandId !== null && rawCommandId !== undefined && rawCommandId !== '' && !isUuid(rawCommandId)) {
    log('warn', 'agent_execution_invalid_command_id', { agentId: agent.id, commandId: rawCommandId });
    return;
  }
  const commandId = rawCommandId || null;

  if (p.jobId !== null && p.jobId !== undefined && p.jobId !== '' && !isUuid(p.jobId)) {
    log('warn', 'agent_execution_invalid_job_id', { agentId: agent.id, jobId: p.jobId });
    return;
  }
  const jobId = p.jobId || null;

  if (p.executionId !== null && p.executionId !== undefined && p.executionId !== '' && !isUuid(p.executionId)) {
    log('warn', 'agent_execution_invalid_execution_id', { agentId: agent.id, executionId: p.executionId });
    return;
  }
  let executionId: string | null = p.executionId || null;

  await tx(async (client) => {
    if (commandId) {
      const cmdCheck = await client.query(
        `select id from ar_commands where id = $1 and agent_id = $2 and machine_id = $3 limit 1`,
        [commandId, agent.id, agent.machine_id],
      );
      if (!cmdCheck.rowCount) {
        log('warn', 'agent_execution_foreign_command', { agentId: agent.id, commandId });
        return;
      }
    }

    if (jobId) {
      const jobCheck = await client.query(
        `select id from ar_jobs where id = $1 and machine_id = $2 limit 1`,
        [jobId, agent.machine_id],
      );
      if (!jobCheck.rowCount) {
        log('warn', 'agent_execution_foreign_job', { agentId: agent.id, jobId });
        return;
      }
    }

    if (msg.type === 'execution.started') {
      const startedAt = validTimestamp(p.startedAt);
      const result = await client.query(
        `insert into ar_executions(id,job_id,machine_id,command_id,source,backup_type,status,started_at)
         values(coalesce($1::uuid,gen_random_uuid()),$2,$3,$4,'remote',$5,'running',coalesce($6::timestamptz,now()))
         on conflict(id) do update
           set command_id = coalesce(ar_executions.command_id, excluded.command_id)
          where ar_executions.machine_id = $3
         returning id`,
        [executionId, jobId, agent.machine_id, commandId, p.backupType || null, startedAt],
      );
      if (!result.rowCount) {
        log('warn', 'agent_execution_foreign_id', { agentId: agent.id, executionId });
        return;
      }
      executionId = result.rows[0]?.id || executionId;
    } else {
      if (!executionId && commandId) {
        const r = await client.query(
          `select id from ar_executions where command_id=$1 and machine_id=$2 order by started_at desc limit 1`,
          [commandId, agent.machine_id],
        );
        executionId = r.rows[0]?.id || null;
      }
      const allowedStatus = new Set(['succeeded', 'failed', 'cancelled', 'unknown']);
      const status = allowedStatus.has(String(p.status)) ? String(p.status) : 'unknown';
      if (executionId) {
        const updated = await client.query(
          `update ar_executions
              set status=$2,
                  completed_at=coalesce($3::timestamptz,now()),
                  duration_seconds=$4,
                  exit_code=$5,
                  error_category=$6,
                  summary=$7,
                  cli_output=$8,
                  raw_sanitized=$9::jsonb
            where id=$1 and machine_id=$10`,
          [
            executionId,
            status,
            validTimestamp(p.completedAt),
            validNonNegNumber(p.durationSeconds),
            validInt(p.exitCode),
            p.errorCategory || null,
            redactText(p.summary || '').slice(0, 4000),
            redactText(p.cliOutput || '').slice(0, config.maxCliOutputBytes),
            JSON.stringify(p.raw || {}),
            agent.machine_id,
          ],
        );
        if (!updated.rowCount) {
          log('warn', 'agent_execution_update_denied', { agentId: agent.id, executionId });
          return;
        }
      }
    }
    await appendEvent(client, {
      organizationId: agent.organization_id,
      type: msg.type,
      aggregateType: 'machine',
      aggregateId: agent.machine_id,
      payload: {
        machineId: agent.machine_id,
        agentId: agent.id,
        commandId,
        executionId,
        status: p.status || 'running',
      },
    });
  });
}

async function diagnosticMessage(agent: any, msg: any) {
  const raw = msg.payload || {};
  const rawArchive = typeof raw.payload?.archiveBase64 === 'string'
    ? raw.payload.archiveBase64
    : (typeof raw.summary?.archiveBase64 === 'string' ? raw.summary.archiveBase64 : null);
  const validArchive = rawArchive && rawArchive.length <= 1_200_000 && /^[A-Za-z0-9+/]+={0,2}$/.test(rawArchive)
    ? rawArchive
    : null;
  const p = redactObject(raw);
  const rawCommandId = p.commandId ?? msg.correlationId ?? null;
  if (rawCommandId !== null && rawCommandId !== undefined && rawCommandId !== '' && !isUuid(rawCommandId)) {
    log('warn', 'agent_diagnostic_invalid_command_id', { agentId: agent.id, commandId: rawCommandId });
    return;
  }
  const commandId = rawCommandId || null;

  const summary = p.summary && typeof p.summary === 'object' ? { ...p.summary } : {};
  delete summary.archiveBase64;
  const storedPayload = p.payload && typeof p.payload === 'object' ? { ...p.payload } : {};
  if (validArchive) {
    storedPayload.archiveBase64 = validArchive;
    storedPayload.filename = storedPayload.filename || summary.filename || summary.path || null;
    storedPayload.sha256 = storedPayload.sha256 || summary.sha256 || null;
    storedPayload.size = storedPayload.size ?? summary.size ?? null;
  } else {
    delete storedPayload.archiveBase64;
  }

  await tx(async (client) => {
    if (commandId) {
      const cmdCheck = await client.query(
        `select id from ar_commands where id = $1 and agent_id = $2 and machine_id = $3 limit 1`,
        [commandId, agent.id, agent.machine_id],
      );
      if (!cmdCheck.rowCount) {
        log('warn', 'agent_diagnostic_foreign_command', { agentId: agent.id, commandId });
        return;
      }
    }
    await client.query(
      `insert into ar_diagnostics(organization_id,machine_id,agent_id,command_id,status,summary,payload,completed_at)
       values($1,$2,$3,$4,'ready',$5::jsonb,$6::jsonb,now())`,
      [
        agent.organization_id,
        agent.machine_id,
        agent.id,
        commandId,
        JSON.stringify(summary),
        JSON.stringify(storedPayload),
      ],
    );
    await appendEvent(client, {
      organizationId: agent.organization_id,
      type: 'diagnostic.ready',
      aggregateType: 'machine',
      aggregateId: agent.machine_id,
      payload: { machineId: agent.machine_id, agentId: agent.id, commandId },
    });
  });
}

async function agentUpdatingMessage(agent: any, msg: any) {
  const p = redactObject(msg.payload || {});
  const rawCommandId = p.commandId ?? msg.correlationId ?? null;
  const commandId = isUuid(rawCommandId) ? rawCommandId : null;
  await tx(async (client) => {
    await client.query(
      `update ar_agents set last_seen_at = now(), updated_at = now() where id = $1 and revoked_at is null`,
      [agent.id],
    );
    await appendEvent(client, {
      organizationId: agent.organization_id,
      type: 'agent.updating',
      aggregateType: 'agent',
      aggregateId: agent.id,
      payload: {
        agentId: agent.id,
        machineId: agent.machine_id,
        commandId,
        currentVersion: p.currentVersion || agent.version,
        targetVersion: p.targetVersion || p.version || null,
      },
    });
  });
}

export async function authenticateAgentUpgrade(request: { headers: Record<string, unknown> }) {
  return authenticateAgent(request.headers.authorization);
}

export async function acceptAgentSocket(ws: any, request: any, preAuthAgent?: any) {
  const agent = preAuthAgent ?? (await authenticateAgent(request.headers.authorization));
  if (!agent) {
    ws.close(4401, 'unauthorized');
    return;
  }
  const connection = await tx(async (client) => {
    const {
      rows: [row],
    } = await client.query(
      `update ar_agents
          set status='online',
              connected_at=clock_timestamp(),
              last_seen_at=now(),
              disconnected_at=null,
              last_ip=$2,
              updated_at=now()
        where id=$1 and revoked_at is null and status<>'blocked'
        returning connected_at::text as stamp`,
      [agent.id, request.socket?.remoteAddress || null],
    );
    if (!row) return null;
    await appendEvent(client, {
      organizationId: agent.organization_id,
      type: 'agent.online',
      aggregateType: 'agent',
      aggregateId: agent.id,
      payload: { agentId: agent.id, machineId: agent.machine_id, connectionStamp: row.stamp },
    });
    return row.stamp as string;
  });
  if (!connection) {
    ws.close(4403, 'revoked-or-blocked');
    return;
  }

  const previous = sessions.get(agent.id);
  if (previous?.ws && previous.ws !== ws) {
    try {
      previous.ws.close(4009, 'replaced');
    } catch {}
  }
  sessions.set(agent.id, { ws, connectionStamp: connection });

  const disconnect = async () => {
    const current = sessions.get(agent.id);
    if (!current || current.ws !== ws) return;
    sessions.delete(agent.id);
    await tx(async (client) => {
      const offline = await client.query(
        `update ar_agents set status='offline',disconnected_at=now(),updated_at=now()
         where id=$1 and connected_at=$2 and status='online' and revoked_at is null`,
        [agent.id, connection],
      );
      if (offline.rowCount) {
        await appendEvent(client, {
          organizationId: agent.organization_id,
          type: 'agent.offline',
          aggregateType: 'agent',
          aggregateId: agent.id,
          payload: { agentId: agent.id, machineId: agent.machine_id },
        });
      }
    }).catch(() => {});
  };

  ws.once('close', () => {
    void disconnect();
  });
  if (ws.readyState !== 1) {
    await disconnect();
    return;
  }

  let lastSeenPersistedAt = Date.now();
  let currentStatus = 'online';
  const queue: Buffer[] = [];
  let processing = false;

  const processRawMessage = async (raw: Buffer) => {
    try {
      const msg = JSON.parse(raw.toString('utf8'));
      const invalid = validateEnvelope(msg, AGENT_MESSAGE_TYPES);
      if (invalid) {
        ws.close(4400, 'bad-envelope');
        return;
      }

      const now = Date.now();
      const isHello = msg.type === 'hello';
      if (isHello || now - lastSeenPersistedAt >= LAST_SEEN_THROTTLE_MS || currentStatus !== 'online') {
        const heartbeat = await pool.query(
          `update ar_agents
              set last_seen_at=now(),
                  status='online',
                  version=coalesce($2,version),
                  capabilities=coalesce($3::jsonb,capabilities),
                  updated_at=now()
            where id=$1 and status not in ('revoked','blocked') and revoked_at is null and connected_at=$4
            returning id`,
          [
            agent.id,
            isHello ? msg.payload?.version || null : null,
            isHello ? JSON.stringify(msg.payload?.capabilities || {}) : null,
            connection,
          ],
        );
        if (!heartbeat.rowCount) {
          ws.close(4403, 'revoked-or-blocked');
          return;
        }
        lastSeenPersistedAt = now;
        currentStatus = 'online';
      }

      if (msg.type === 'heartbeat') {
        jsonSend(ws, envelope('heartbeat.ack', { serverTime: new Date().toISOString() }));
        // Fallback when this instance missed the NOTIFY (another Vercel instance queued the command).
        dispatchPending(agent.id).catch(() => {});
      }
      if (isHello && msg.payload?.version) {
        const channel = String(msg.payload.channel || agent.channel);
        await pool.query(
          `with latest as (
             select version, channel
               from ar_agent_version_history
              where agent_id = $1
              order by observed_at desc, id desc
              limit 1
           )
           insert into ar_agent_version_history(agent_id, version, channel)
           select $1, $2, $3
            where not exists (select 1 from latest where version = $2 and channel = $3)`,
          [agent.id, String(msg.payload.version), channel],
        );
      }
      if (msg.type === 'inventory.snapshot' || msg.type === 'inventory.changed') {
        await updateInventory(agent, msg);
      } else if (msg.type.startsWith('command.')) {
        await commandTransition(agent, msg);
      } else if (msg.type.startsWith('execution.')) {
        await executionMessage(agent, msg);
      } else if (msg.type === 'diagnostic.completed') {
        await diagnosticMessage(agent, msg);
      } else if (msg.type === 'agent.updating') {
        await agentUpdatingMessage(agent, msg);
      }
    } catch (error) {
      log('warn', 'agent_message_error', { agentId: agent.id, error: (error as Error).message });
    }
  };

  const drainQueue = async () => {
    if (processing) return;
    processing = true;
    try {
      while (queue.length && ws.readyState === 1) {
        const next = queue.shift() as Buffer;
        if (queue.length < MAX_SOCKET_QUEUE_DEPTH / 2 && typeof ws.resume === 'function') {
          try {
            ws.resume();
          } catch {}
        }
        await processRawMessage(next);
      }
    } finally {
      processing = false;
    }
  };

  ws.on('message', (raw: Buffer) => {
    if (raw.length > config.maxAgentMessageBytes) {
      ws.close(4409, 'message-too-large');
      return;
    }
    if (queue.length >= MAX_SOCKET_QUEUE_DEPTH) {
      ws.close(4429, 'message-queue-overflow');
      return;
    }
    queue.push(raw);
    if (queue.length >= MAX_SOCKET_QUEUE_DEPTH / 2 && typeof ws.pause === 'function') {
      try {
        ws.pause();
      } catch {}
    }
    void drainQueue();
  });

  jsonSend(
    ws,
    envelope('welcome', {
      agentId: agent.id,
      machineId: agent.machine_id,
      clientName: agent.client_name,
      organizationName: agent.organization_name,
      protocolVersion: 1,
      heartbeatIntervalSeconds: config.heartbeatIntervalSeconds,
      serverTime: new Date().toISOString(),
    }),
  );
  dispatchPending(agent.id).catch(() => {});
}

async function expireStaleCommands() {
  await tx(async (client) => {
    const expired = await client.query(
      `update ar_commands set status='expired',completed_at=now(),error_code='TTL_EXPIRED',error_summary='Comando expirou antes da execução.'
       where status in ('queued','dispatched','accepted') and expires_at<now() returning *`,
    );
    const affectedCommandIds: string[] = [];
    for (const row of expired.rows) {
      await client.query(`update ar_commands set payload=$2::jsonb where id=$1`, [row.id, JSON.stringify(sanitizeCommandData(row.payload || {}))]);
      affectedCommandIds.push(row.id);
      await appendEvent(client, {
        organizationId: row.organization_id,
        type: 'command.expired',
        aggregateType: 'command',
        aggregateId: row.id,
        payload: { commandId: row.id, agentId: row.agent_id, machineId: row.machine_id },
      });
    }
    const lost = await client.query(
      `update ar_commands set status='failed',completed_at=now(),error_code='RUNNING_TIMEOUT',error_summary='Comando permaneceu em execução além do limite operacional.'
       where status='running' and started_at < now()-make_interval(secs=>$1::int) returning *`,
      [config.commandMaxRunningSeconds],
    );
    for (const row of lost.rows) {
      await client.query(`update ar_commands set payload=$2::jsonb where id=$1`, [row.id, JSON.stringify(sanitizeCommandData(row.payload || {}))]);
      affectedCommandIds.push(row.id);
      await appendEvent(client, {
        organizationId: row.organization_id,
        type: 'command.failed',
        aggregateType: 'command',
        aggregateId: row.id,
        payload: {
          commandId: row.id,
          agentId: row.agent_id,
          machineId: row.machine_id,
          status: 'failed',
          errorCode: 'RUNNING_TIMEOUT',
        },
      });
    }
    if (affectedCommandIds.length) {
      await client.query(
        `update ar_executions
            set status = 'unknown',
                completed_at = now(),
                error_category = coalesce(error_category, 'command_timeout'),
                summary = coalesce(nullif(summary, ''), 'Execução encerrada por expiração ou timeout do comando.')
          where command_id = any($1::uuid[])
            and status in ('queued', 'running')`,
        [affectedCommandIds],
      );
    }
    await client.query(
      `update ar_executions e
          set status = 'unknown',
              completed_at = now(),
              error_category = coalesce(e.error_category, 'orphaned_timeout'),
              summary = coalesce(nullif(e.summary, ''), 'Execução órfã encerrada por expiração operacional.')
        where e.status in ('queued', 'running')
          and (
            e.started_at < now() - make_interval(secs => $1::int)
            or exists (
              select 1 from ar_commands c
               where c.id = e.command_id
                 and c.status in ('failed', 'cancelled', 'expired', 'rejected', 'succeeded')
                 and c.completed_at < now() - interval '60 seconds'
            )
          )`,
      [config.commandMaxRunningSeconds],
    );
  });
}

function superviseListen(
  channel: string,
  onNotification: (payload: unknown) => Promise<void>,
  onReconnect: (() => void) | null,
  signal?: AbortSignal,
) {
  let stopped = Boolean(signal?.aborted);
  let activeListener: { close: () => Promise<void> } | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let backoffMs = 500;
  let hasConnectedOnce = false;

  const scheduleReconnect = () => {
    if (stopped || signal?.aborted || reconnectTimer) return;
    const delay = backoffMs;
    backoffMs = Math.min(15_000, backoffMs * 2);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, delay);
    reconnectTimer.unref?.();
  };

  const connect = async () => {
    if (stopped || signal?.aborted) return;
    try {
      const listener = await listen(
        channel,
        onNotification,
        () => {
          if (activeListener === listener) activeListener = null;
          scheduleReconnect();
        },
      );
      if (stopped || signal?.aborted) {
        await listener.close().catch(() => {});
        return;
      }
      activeListener = listener;
      backoffMs = 500;
      if (hasConnectedOnce && onReconnect) onReconnect();
      hasConnectedOnce = true;
    } catch (error) {
      log('warn', 'agent_gateway_listen_failed', { channel, error: (error as Error).message });
      scheduleReconnect();
    }
  };

  const ready = connect();

  const stop = async () => {
    stopped = true;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    const current = activeListener;
    activeListener = null;
    if (current) await current.close().catch(() => {});
  };

  return { ready, stop };
}

let sharedDispatcher: Promise<() => Promise<void>> | null = null;

// Single entry point so the dispatcher runs once per process: at boot on a
// persistent host, or lazily on the first agent socket on Vercel, where no
// boot hook exists.
export function ensureCommandDispatcher(signal?: AbortSignal) {
  sharedDispatcher ??= startCommandDispatcher(signal).catch((error) => {
    sharedDispatcher = null;
    log('warn', 'command_dispatcher_start_failed', { error: (error as Error).message });
    return async () => {};
  });
  return sharedDispatcher;
}

export async function startCommandDispatcher(signal?: AbortSignal) {
  const commandSupervisor = superviseListen(
    'ar_command_dispatch',
    async (payload) => {
      if (!isUuid(payload)) return;
      const event = await one(`select payload from ar_outbox_events where id=$1`, [payload]);
      const id = event?.payload?.agentId;
      if (id) await dispatchPending(id);
    },
    () => {
      for (const id of sessions.keys()) {
        dispatchPending(id).catch(() => {});
      }
    },
    signal,
  );

  const lifecycleSupervisor = superviseListen(
    'ar_domain_events',
    async (eventId) => {
      if (!isUuid(eventId)) return;
      const event = await one(`select event_type,aggregate_id,payload from ar_outbox_events where id=$1`, [eventId]);
      if (!event) return;
      if (event.event_type === 'agent.revoked' || event.event_type === 'agent.blocked') {
        const session = sessions.get(event.aggregate_id);
        if (session?.ws) {
          try {
            session.ws.close(4403, event.event_type);
          } catch {}
        }
      } else if (event.event_type === 'agent.online' || event.event_type === 'agent.connected') {
        const agentId = event.payload?.agentId || event.aggregate_id;
        const stamp = event.payload?.connectionStamp;
        const session = agentId ? sessions.get(agentId) : null;
        if (session?.ws && stamp && session.connectionStamp !== stamp) {
          sessions.delete(agentId);
          try {
            session.ws.close(4009, 'replaced');
          } catch {}
        }
      }
    },
    null,
    signal,
  );

  await Promise.all([commandSupervisor.ready, lifecycleSupervisor.ready]);

  let stopped = Boolean(signal?.aborted);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;

  const scheduleNext = () => {
    if (stopped || signal?.aborted) return;
    timer = setTimeout(runSweep, 5000);
    timer.unref?.();
  };

  const runSweep = async () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (stopped || signal?.aborted || running) return;
    running = true;
    try {
      const ids = Array.from(sessions.keys());
      for (const id of ids) await dispatchPending(id).catch(() => {});
      await expireStaleCommands().catch((e) =>
        log('warn', 'expire_stale_commands_failed', { error: (e as Error).message }),
      );
    } finally {
      running = false;
      scheduleNext();
    }
  };
  scheduleNext();

  const stop = async () => {
    stopped = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    await Promise.all([commandSupervisor.stop(), lifecycleSupervisor.stop()]);
  };

  signal?.addEventListener('abort', () => {
    void stop();
  }, { once: true });

  return stop;
}

export async function markStaleAgentsOffline() {
  return tx(async (client) => {
    const result = await client.query(
      `update ar_agents a
          set status='offline',
              disconnected_at=coalesce(a.disconnected_at,now()),
              updated_at=now()
         from ar_machines m, ar_clients c
        where a.machine_id = m.id
          and m.client_id = c.id
          and a.status='online'
          and a.revoked_at is null
          and coalesce(a.last_seen_at,a.connected_at,a.created_at) < now()-make_interval(secs=>$1::int)
        returning a.id, a.machine_id, c.organization_id`,
      [config.offlineAfterSeconds],
    );
    for (const row of result.rows) {
      await appendEvent(client, {
        organizationId: row.organization_id,
        type: 'agent.offline',
        aggregateType: 'agent',
        aggregateId: row.id,
        payload: { agentId: row.id, machineId: row.machine_id, reason: 'heartbeat_timeout' },
      });
    }
    return result.rowCount;
  });
}
