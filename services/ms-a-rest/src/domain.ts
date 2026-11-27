import net from 'node:net';
import { pool, one, many, tx } from '../../shared/src/db.ts';
import { id, normalizeSlug } from '../../shared/src/ids.ts';
import { payloadHash, randomToken, hashAgentSecret, sha256, hmacSha256, timingSafeHexEqual, encryptSecret } from '../../shared/src/crypto.ts';
import { config } from '../../shared/src/config.ts';
import { DomainError } from '../../shared/src/problem.ts';
import { appendEvent } from '../../shared/src/events.ts';
import { writeAudit } from '../../shared/src/audit.ts';
import { redactObject, redactText } from '../../shared/src/redaction.ts';
import { COMMAND_TYPES } from '../../shared/src/agent-protocol.ts';
import { resolveOrganizationScope } from '../../shared/src/authz.ts';

function validIp(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return net.isIP(trimmed) ? trimmed : null;
}

async function recordRejectedEnrollmentAudit({ tokenId = null, installId, sourceIp, detail }) {
  try {
    await pool.query(
      `insert into ar_agent_enrollment_audit(token_id,install_id,source_ip,result,detail) values($1,$2,$3,'rejected',$4)`,
      [tokenId, installId, validIp(sourceIp), detail]
    );
  } catch {}
}

const SECRET_KEY_RE = /password|passwd|pwd|secret|token|authorization|api[-_]?key|connectionstring|credential|privatekey|accesskey|accountkey|applicationkey/i;
const FLAG_KEY_RE = /^(?:has|keep|clear)[A-Z_]|(?:Enabled|Configured|Set)$/i;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sealCommandPayload(value, depth = 0) {
  if (depth > 12) return '[DEPTH_LIMIT]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactText(value);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 500).map((item) => sealCommandPayload(item, depth + 1));
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (FLAG_KEY_RE.test(key) && typeof item === 'boolean') {
      out[key] = item;
    } else if (SECRET_KEY_RE.test(key)) {
      if (typeof item === 'string' && item.length > 0 && item !== '***REDACTED***' && item !== '[REDACTED]') {
        out[key] = { __arSealedSecret: encryptSecret(item) };
      } else if (typeof item === 'boolean') {
        out[key] = item;
      } else {
        out[key] = item ? '***REDACTED***' : '';
      }
    } else {
      out[key] = sealCommandPayload(item, depth + 1);
    }
  }
  return out;
}

function sanitizeCommandResult(value, depth = 0) {
  if (depth > 12) return '[DEPTH_LIMIT]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactText(value);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 500).map((item) => sanitizeCommandResult(item, depth + 1));
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (FLAG_KEY_RE.test(key) && typeof item === 'boolean') {
      out[key] = item;
    } else if (SECRET_KEY_RE.test(key)) {
      out[key] = typeof item === 'boolean' ? item : '***REDACTED***';
    } else {
      out[key] = sanitizeCommandResult(item, depth + 1);
    }
  }
  return out;
}

function normalizeDatabaseList(value) {
  if (value === undefined || value === null) return undefined;
  let items;
  if (Array.isArray(value)) {
    items = value.map((item) => String(item ?? '').trim()).filter(Boolean);
  } else if (typeof value === 'string') {
    items = value.split(/[\r\n,]+/).map((item) => item.trim()).filter(Boolean);
  } else {
    throw new DomainError('INVALID_JOB_SPEC', 'Lista de bancos inválida.', 400);
  }
  if (items.length > 200) {
    throw new DomainError('INVALID_JOB_SPEC', 'Lista de bancos excede o limite de 200 itens.', 400);
  }
  return Array.from(new Set(items));
}

function normalizeDbTimeout(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 0 || value > 86400) {
      throw new DomainError('INVALID_JOB_SPEC', 'dbTimeout inválido (0 a 86400 segundos).', 400);
    }
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      if (n < 0 || n > 86400) throw new DomainError('INVALID_JOB_SPEC', 'dbTimeout fora do intervalo permitido.', 400);
      return n;
    }
    const m = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(trimmed);
    if (m) {
      const total = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
      if (total <= 86400) return total;
    }
  }
  throw new DomainError('INVALID_JOB_SPEC', 'dbTimeout deve ser um número inteiro de segundos ou HH:MM:SS.', 400);
}

function normalizeNativeCompression(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'boolean') return value ? 'Compress' : 'DoNotCompress';
  const raw = String(value).trim();
  if (['Default', 'Compress', 'DoNotCompress'].includes(raw)) return raw;
  throw new DomainError('INVALID_JOB_SPEC', 'nativeBackupCompression inválido.', 400);
}

function assertOptionalInheritRef(obj, label) {
  if (!isPlainObject(obj)) return;
  if (obj.inheritSecretsFromJobId !== undefined && obj.inheritSecretsFromJobId !== null) {
    const jid = Number(obj.inheritSecretsFromJobId);
    if (!Number.isInteger(jid) || jid <= 0 || jid > 1_000_000) {
      throw new DomainError('INVALID_JOB_SPEC', `${label}.inheritSecretsFromJobId inválido.`, 400);
    }
  }
  if (obj.inheritSecretsFromDestOrd !== undefined && obj.inheritSecretsFromDestOrd !== null) {
    const ord = Number(obj.inheritSecretsFromDestOrd);
    if (!Number.isInteger(ord) || ord < 0 || ord > 100) {
      throw new DomainError('INVALID_JOB_SPEC', `${label}.inheritSecretsFromDestOrd inválido.`, 400);
    }
  }
}

export function assertJobAvailable(job) {
  const jobType = String(job?.job_type || '').trim().toLowerCase();
  const selectable = job?.metadata?.selectable;
  if (jobType === 'restore' || selectable === false) {
    throw new DomainError('JOB_UNAVAILABLE', 'Jobs do tipo Restore ou não-Backup são indisponíveis para execução e alteração.', 409);
  }
}

export function validateTestConnectionPayload(rawBody) {
  if (!isPlainObject(rawBody)) {
    throw new DomainError('INVALID_CONNECTION_SPEC', 'Payload de teste de conexão inválido.', 400);
  }
  const conn = isPlainObject(rawBody.connection) ? rawBody.connection : rawBody;
  const server = String(conn.server || '').trim();
  if (!server || server.length > 255) {
    throw new DomainError('INVALID_CONNECTION_SPEC', 'Informe o servidor ou instância SQL Server (1 a 255 caracteres).', 400);
  }
  if (conn.inheritSecretsFromJobId !== undefined && conn.inheritSecretsFromJobId !== null) {
    const jid = Number(conn.inheritSecretsFromJobId);
    if (!Number.isInteger(jid) || jid <= 0 || jid > 1_000_000) {
      throw new DomainError('INVALID_CONNECTION_SPEC', 'inheritSecretsFromJobId inválido.', 400);
    }
  }
  const normalized: Record<string, unknown> = {
    $t: String(conn.$t || 'local-sql').trim().slice(0, 64) || 'local-sql',
    server,
    integratedSecurity: conn.integratedSecurity !== false,
    encrypt: Boolean(conn.encrypt),
    trustServerCertificate: conn.trustServerCertificate !== false,
    userName: conn.userName !== undefined && conn.userName !== null ? String(conn.userName).trim().slice(0, 200) : '',
  };
  if (conn.port !== undefined && conn.port !== null && conn.port !== '') {
    const port = Number(conn.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new DomainError('INVALID_CONNECTION_SPEC', 'Porta inválida.', 400);
    }
    normalized.port = port;
  }
  if (conn.timeout !== undefined && conn.timeout !== null && conn.timeout !== '') {
    const timeout = Number(conn.timeout);
    if (!Number.isInteger(timeout) || timeout < 3 || timeout > 3600) {
      throw new DomainError('INVALID_CONNECTION_SPEC', 'Timeout inválido.', 400);
    }
    normalized.timeout = timeout;
  }
  if (typeof conn.password === 'string' && conn.password.length > 0) {
    normalized.password = conn.password.slice(0, 1024);
  }
  if (conn.inheritSecretsFromJobId !== undefined && conn.inheritSecretsFromJobId !== null) {
    normalized.inheritSecretsFromJobId = Number(conn.inheritSecretsFromJobId);
  }
  return normalized;
}

export function validateJobSpec(rawSpec, { requireName = true, fallbackName = null } = {}) {
  if (!isPlainObject(rawSpec)) throw new DomainError('INVALID_JOB_SPEC', 'Especificação do job deve ser um objeto JSON.', 400);
  if (rawSpec.jobType !== undefined && String(rawSpec.jobType).trim().toLowerCase() === 'restore') {
    throw new DomainError('INVALID_JOB_SPEC', 'Jobs do tipo Restore não podem ser criados ou alterados.', 400);
  }
  const name = String((rawSpec.name ?? fallbackName) || '').trim();
  if (requireName && (!name || name.length > 200)) {
    throw new DomainError('INVALID_JOB_SPEC', 'Informe o nome do job (1 a 200 caracteres).', 400);
  }
  if (rawSpec.name !== undefined && (!name || name.length > 200)) {
    throw new DomainError('INVALID_JOB_SPEC', 'Nome do job inválido (1 a 200 caracteres).', 400);
  }
  for (const objField of ['connection', 'backup', 'schedule', 'compression', 'folderBackup', 'email', 'systemCredentials']) {
    if (rawSpec[objField] !== undefined && rawSpec[objField] !== null && !isPlainObject(rawSpec[objField])) {
      throw new DomainError('INVALID_JOB_SPEC', `Campo ${objField} inválido.`, 400);
    }
  }
  for (const arrField of ['destinations', 'scripts', 'notifications', 'triggers']) {
    if (rawSpec[arrField] !== undefined && rawSpec[arrField] !== null) {
      if (!Array.isArray(rawSpec[arrField]) || rawSpec[arrField].length > 25) {
        throw new DomainError('INVALID_JOB_SPEC', `Campo ${arrField} inválido ou excede o limite.`, 400);
      }
      if (rawSpec[arrField].some((item) => !isPlainObject(item))) {
        throw new DomainError('INVALID_JOB_SPEC', `Itens de ${arrField} devem ser objetos.`, 400);
      }
    }
  }
  assertOptionalInheritRef(rawSpec.connection, 'connection');
  assertOptionalInheritRef(rawSpec.compression, 'compression');
  assertOptionalInheritRef(rawSpec.backup, 'backup');
  if (Array.isArray(rawSpec.destinations)) {
    rawSpec.destinations.forEach((dest, idx) => assertOptionalInheritRef(dest, `destinations[${idx}]`));
  }

  let normalizedBackup = rawSpec.backup;
  if (isPlainObject(rawSpec.backup)) {
    normalizedBackup = { ...rawSpec.backup };
    const databases = normalizeDatabaseList(rawSpec.backup.databases);
    if (databases !== undefined) normalizedBackup.databases = databases;
    const excludeDatabases = normalizeDatabaseList(rawSpec.backup.excludeDatabases);
    if (excludeDatabases !== undefined) normalizedBackup.excludeDatabases = excludeDatabases;
    const dbTimeout = normalizeDbTimeout(rawSpec.backup.dbTimeout);
    if (dbTimeout !== undefined) normalizedBackup.dbTimeout = dbTimeout;
    const nativeComp = normalizeNativeCompression(rawSpec.backup.nativeBackupCompression);
    if (nativeComp !== undefined) normalizedBackup.nativeBackupCompression = nativeComp;
  }

  return {
    ...rawSpec,
    ...(normalizedBackup !== undefined ? { backup: normalizedBackup } : {}),
    ...(name ? { name } : {}),
  };
}

const VALID_BACKUP_TYPES = new Set(['Default', 'Full', 'FullCopy', 'Diff', 'TranLog', 'TranLogCopy']);
const VALID_SQL_WAIT_MODES = new Set(['None', 'AnyAutomaticLocal', 'AllAutomaticLocal']);
const LOCAL_LOG_REL_RE = /^[A-Za-z0-9._ -]+(?:\/[A-Za-z0-9._ -]+)*\.(?:log|txt|json)$/i;

function assertIntRange(value, min, max, label) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new DomainError('INVALID_AUTOMATION_SPEC', `${label} deve ser inteiro entre ${min} e ${max}.`, 400);
  }
  return n;
}

export function validateAutomationConfigurePayload(rawBody) {
  if (!isPlainObject(rawBody)) {
    throw new DomainError('INVALID_AUTOMATION_SPEC', 'Configuração de automação deve ser um objeto JSON.', 400);
  }
  const mode = String(rawBody.mode || 'Reconfigure').trim();
  if (mode !== 'Install' && mode !== 'Reconfigure') {
    throw new DomainError('INVALID_AUTOMATION_SPEC', 'Modo de automação inválido (use Install ou Reconfigure).', 400);
  }
  if (!Array.isArray(rawBody.jobs) || rawBody.jobs.length === 0 || rawBody.jobs.length > 100) {
    throw new DomainError('INVALID_AUTOMATION_SPEC', 'Selecione entre 1 e 100 jobs para a automação.', 400);
  }
  const seenNames = new Set();
  const jobs = [];
  for (const rawJob of rawBody.jobs) {
    if (!isPlainObject(rawJob)) {
      throw new DomainError('INVALID_AUTOMATION_SPEC', 'Item de job inválido na configuração da automação.', 400);
    }
    const name = String(rawJob.name || '').trim();
    if (!name || name.length > 250 || /[\x00-\x1F\x7F]/.test(name)) {
      throw new DomainError('INVALID_AUTOMATION_SPEC', 'Nome de job inválido na automação.', 400);
    }
    const key = name.toLowerCase();
    if (seenNames.has(key)) {
      throw new DomainError('INVALID_AUTOMATION_SPEC', `Job duplicado na seleção: ${name}.`, 400);
    }
    seenNames.add(key);
    const jobType = String(rawJob.type || rawJob.jobType || 'Backup').trim();
    if (jobType.toLowerCase() === 'restore') {
      throw new DomainError('INVALID_AUTOMATION_SPEC', `Jobs do tipo Restore não são permitidos na automação: ${name}.`, 400);
    }
    const backupType = String(rawJob.backupType || 'Default').trim();
    if (!VALID_BACKUP_TYPES.has(backupType)) {
      throw new DomainError('INVALID_AUTOMATION_SPEC', `Tipo de backup inválido para '${name}': ${backupType}.`, 400);
    }
    const source = String(rawJob.source || 'CentralWeb').trim().slice(0, 100) || 'CentralWeb';
    jobs.push({
      name,
      backupType,
      type: jobType.slice(0, 100) || 'Backup',
      source,
      isScheduled: typeof rawJob.isScheduled === 'boolean' ? rawJob.isScheduled : null,
    });
  }

  let execution = undefined;
  if (rawBody.execution !== undefined && rawBody.execution !== null) {
    if (!isPlainObject(rawBody.execution)) {
      throw new DomainError('INVALID_AUTOMATION_SPEC', 'Campo execution inválido.', 400);
    }
    execution = {};
    const intRanges = [
      ['startupDelayMinutes', 0, 120],
      ['minimumIntervalHours', 0, 720],
      ['retryCount', 0, 10],
      ['retryDelayMinutes', 0, 60],
      ['serviceWaitSeconds', 0, 1800],
      ['sqlServiceWaitSeconds', 0, 1800],
      ['executionTimeLimitHours', 1, 168],
      ['postJobDelaySeconds', 0, 600],
      ['taskRestartCount', 1, 10],
      ['taskRestartIntervalMinutes', 1, 1440],
    ];
    for (const [field, min, max] of intRanges) {
      if (rawBody.execution[field] !== undefined && rawBody.execution[field] !== null) {
        execution[field] = assertIntRange(rawBody.execution[field], min, max, field);
      }
    }
    for (const boolField of ['retryOnCliError', 'stopOnFirstFailure', 'taskRestartOnFailure']) {
      if (rawBody.execution[boolField] !== undefined && rawBody.execution[boolField] !== null) {
        execution[boolField] = Boolean(rawBody.execution[boolField]);
      }
    }
    if (rawBody.execution.sqlServiceWaitMode !== undefined && rawBody.execution.sqlServiceWaitMode !== null) {
      const waitMode = String(rawBody.execution.sqlServiceWaitMode).trim();
      if (!VALID_SQL_WAIT_MODES.has(waitMode)) {
        throw new DomainError('INVALID_AUTOMATION_SPEC', 'sqlServiceWaitMode inválido.', 400);
      }
      execution.sqlServiceWaitMode = waitMode;
    }
  }

  let logging = undefined;
  if (rawBody.logging !== undefined && rawBody.logging !== null) {
    if (!isPlainObject(rawBody.logging)) {
      throw new DomainError('INVALID_AUTOMATION_SPEC', 'Campo logging inválido.', 400);
    }
    logging = {};
    const logRanges = [
      ['maxSizeMB', 1, 1024],
      ['keepFiles', 1, 50],
      ['retentionDays', 1, 3650],
    ];
    for (const [field, min, max] of logRanges) {
      if (rawBody.logging[field] !== undefined && rawBody.logging[field] !== null) {
        logging[field] = assertIntRange(rawBody.logging[field], min, max, field);
      }
    }
  }

  const out: Record<string, unknown> = { mode, jobs };
  if (rawBody.preferredSqlBackupPath !== undefined && rawBody.preferredSqlBackupPath !== null) {
    out.preferredSqlBackupPath = String(rawBody.preferredSqlBackupPath).trim().slice(0, 260);
  }
  if (execution && Object.keys(execution).length > 0) out.execution = execution;
  if (logging && Object.keys(logging).length > 0) out.logging = logging;
  return out;
}

export function validateLocalLogPaths(rawPaths, maxItems = 30) {
  if (!Array.isArray(rawPaths) || rawPaths.length === 0 || rawPaths.length > maxItems) {
    throw new DomainError('INVALID_LOG_PATHS', `Informe entre 1 e ${maxItems} caminhos de log válidos.`, 400);
  }
  const seen = new Set();
  const normalized = [];
  for (const item of rawPaths) {
    if (typeof item !== 'string') {
      throw new DomainError('INVALID_LOG_PATHS', 'Caminho de log deve ser texto.', 400);
    }
    const rel = item.trim().replaceAll('\\', '/');
    if (
      !rel ||
      rel.length > 260 ||
      rel.startsWith('/') ||
      rel.includes('..') ||
      rel.includes(':') ||
      !LOCAL_LOG_REL_RE.test(rel)
    ) {
      throw new DomainError('INVALID_LOG_PATHS', `Caminho relativo de log inválido ou não permitido: ${item}`, 400);
    }
    const segments = rel.split('/');
    if (segments.some((s) => !s || s === '.' || s === '..')) {
      throw new DomainError('INVALID_LOG_PATHS', `Caminho de log inválido: ${item}`, 400);
    }
    const key = rel.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      normalized.push(rel);
    }
  }
  return normalized;
}

export async function organizationById(id) { return one(`select * from ar_organizations where id=$1`, [id]); }
export async function clientById(id, organizationScope = null) {
  return one(
    `select c.*,o.name organization_name,o.status organization_status from ar_clients c
     join ar_organizations o on o.id=c.organization_id
     where c.id=$1 and ($2::uuid[] is null or c.organization_id = any($2::uuid[]))`,
    [id, organizationScope]
  );
}
export async function machineById(id, organizationScope = null) {
  return one(
    `select m.*,c.organization_id,c.name client_name,c.status client_status,o.status organization_status,
     a.id agent_id,a.status agent_status,a.version agent_version,a.channel agent_channel,a.revoked_at agent_revoked_at,a.last_seen_at,a.capabilities,
     s.present sqlbackup_present,s.app_version sqlbackup_version,s.cli_version sqlbackup_cli_version,s.install_path sqlbackup_install_path
     from ar_machines m join ar_clients c on c.id=m.client_id join ar_organizations o on o.id=c.organization_id
     left join lateral (select * from ar_agents aa where aa.machine_id=m.id order by aa.created_at desc limit 1) a on true
     left join ar_sqlbackup_installations s on s.machine_id=m.id
     where m.id=$1 and ($2::uuid[] is null or c.organization_id = any($2::uuid[]))`,
    [id, organizationScope]
  );
}
export async function agentById(id, organizationScope = null) {
  return one(
    `select a.*,m.client_id,c.organization_id,c.status client_status,o.status organization_status,m.display_name,m.hostname
     from ar_agents a join ar_machines m on m.id=a.machine_id join ar_clients c on c.id=m.client_id join ar_organizations o on o.id=c.organization_id
     where a.id=$1 and ($2::uuid[] is null or c.organization_id = any($2::uuid[]))`,
    [id, organizationScope]
  );
}
export async function jobById(id, organizationScope = null) {
  return one(
    `select j.*,m.display_name machine_name,m.client_id,c.organization_id,c.status client_status,o.status organization_status
     from ar_jobs j join ar_machines m on m.id=j.machine_id join ar_clients c on c.id=m.client_id join ar_organizations o on o.id=c.organization_id
     where j.id=$1 and j.active=true and ($2::uuid[] is null or c.organization_id = any($2::uuid[]))`,
    [id, organizationScope]
  );
}
export function capability(agent, name) {
  const caps = agent?.capabilities || {};
  return caps[name] === true || caps?.commands?.[name] === true;
}
export function requireCapability(agent, name) {
  if (!capability(agent, name)) throw new DomainError('CAPABILITY_NOT_SUPPORTED', `O agente não declarou a capacidade ${name}.`, 409, { capability: name });
}

export async function createOrganization({ name, slug, authOrganizationId = null, tenantId, metadata = {}, principal, request }) {
  return tx(async (client) => {
    const result = await client.query(`insert into ar_organizations(auth_organization_id,name,slug,metadata,tenant_id) values($1,$2,$3,$4::jsonb,$5) returning *`, [authOrganizationId, name, normalizeSlug(slug || name), JSON.stringify(redactObject(metadata)), tenantId]);
    const row = result.rows[0];
    await writeAudit(client,{organizationId:row.id,principal,action:'organization.create',resourceType:'organization',resourceId:row.id,request,summary:{name:row.name}});
    await appendEvent(client,{organizationId:row.id,type:'organization.created',aggregateType:'organization',aggregateId:row.id,payload:{organizationId:row.id,name:row.name}});
    return row;
  });
}

export async function createClient({ organizationId, code = null, name, metadata = {}, principal, request }) {
  const trimmedName = String(name || '').trim();
  if (trimmedName.length < 2) throw new DomainError('INVALID_NAME', 'Informe um nome válido para o cliente.', 400);
  const trimmedCode = code === null || code === undefined ? null : String(code).trim() || null;
  const org = await organizationById(organizationId);
  if (!org) throw new DomainError('ORGANIZATION_NOT_FOUND', 'Organização não encontrada.', 404);
  if (org.status !== 'active') throw new DomainError('TENANT_INACTIVE', 'Organização inativa.', 409);
  return tx(async (client) => {
    const result = await client.query(`insert into ar_clients(organization_id,code,name,metadata) values($1,$2,$3,$4::jsonb) returning *`, [organizationId, trimmedCode, trimmedName, JSON.stringify(redactObject(metadata))]);
    const row=result.rows[0];
    await writeAudit(client,{organizationId,principal,action:'client.create',resourceType:'client',resourceId:row.id,request,summary:{name:trimmedName,code:trimmedCode}});
    await appendEvent(client,{organizationId,type:'client.created',aggregateType:'client',aggregateId:row.id,payload:{clientId:row.id,name:trimmedName}});
    return row;
  });
}

export async function createMachine({ clientId, siteId = null, stableKey, displayName, hostname = null, metadata = {}, principal, request }) {
  const clientRow = await clientById(clientId);
  if (!clientRow) throw new DomainError('CLIENT_NOT_FOUND','Cliente não encontrado.',404);
  if (principal) {
    await resolveOrganizationScope(principal, clientRow.organization_id);
  }
  if (clientRow.organization_status !== 'active' || clientRow.status !== 'active') {
    throw new DomainError('TENANT_INACTIVE', 'Organização ou cliente inativo.', 409);
  }
  const cleanStableKey = String(stableKey || '').trim();
  const cleanDisplayName = String(displayName || '').trim();
  if (!cleanStableKey || !cleanDisplayName) {
    throw new DomainError('MACHINE_IDENTITY_REQUIRED', 'stableKey e displayName são obrigatórios.', 400);
  }
  if (siteId) {
    const site = await one('select id from ar_sites where id=$1 and client_id=$2', [siteId, clientId]);
    if (!site) throw new DomainError('SITE_NOT_FOUND', 'Site não encontrado para este cliente.', 404);
  }
  const cleanHostname = hostname === null || hostname === undefined ? null : String(hostname).trim() || null;
  return tx(async (client) => {
    const result=await client.query(`insert into ar_machines(client_id,site_id,stable_key,display_name,hostname,metadata) values($1,$2,$3,$4,$5,$6::jsonb)
      on conflict(client_id,stable_key) do update set display_name=excluded.display_name,hostname=coalesce(excluded.hostname,ar_machines.hostname),site_id=coalesce(excluded.site_id,ar_machines.site_id),updated_at=now() returning *`,
      [clientId,siteId || null,cleanStableKey,cleanDisplayName,cleanHostname,JSON.stringify(redactObject(metadata || {}))]);
    const row=result.rows[0];
    await writeAudit(client,{organizationId:clientRow.organization_id,principal,action:'machine.upsert',resourceType:'machine',resourceId:row.id,request,summary:{displayName:cleanDisplayName,stableKey:cleanStableKey}});
    await appendEvent(client,{organizationId:clientRow.organization_id,type:'machine.changed',aggregateType:'machine',aggregateId:row.id,payload:{machineId:row.id}});
    return row;
  });
}

export async function createEnrollment({ organizationId, clientId, siteId = null, label = null, ttlSeconds = 900, principal, request }) {
  if (siteId) {
    const site = await one('select id from ar_sites where id=$1 and client_id=$2', [siteId, clientId]);
    if (!site) throw new DomainError('SITE_NOT_FOUND', 'Site não encontrado para este cliente.', 404);
  }
  const ttl = Math.max(60, Math.min(Number(ttlSeconds)||900, 86400));
  const token = `arenr_${randomToken(36)}`;
  const tokenHash = sha256(token);
  const row = await tx(async (client) => {
    const result = await client.query(`insert into ar_enrollment_tokens(organization_id,client_id,site_id,token_hash,label,expires_at,created_by_type,created_by_id)
      values($1,$2,$3,$4,$5,now()+make_interval(secs=>$6::int),$7,$8) returning id,organization_id,client_id,site_id,label,expires_at,created_at`,
      [organizationId,clientId,siteId || null,tokenHash,label ?? null,String(ttl),principal.actorType,principal.actorId]);
    const value=result.rows[0];
    await writeAudit(client,{organizationId,principal,action:'agent.enrollment.create',resourceType:'enrollment',resourceId:value.id,request,summary:{clientId,label,ttlSeconds:ttl}});
    return value;
  });
  return { ...row, token };
}

function enrollmentResponse(agent, secret, enrollment) {
  return { agentId:agent.id,machineId:agent.machine_id,clientName:enrollment.client_name,
    organizationName:enrollment.organization_name,secret,wsUrl:config.publicWsUrl,
    protocolVersion:agent.protocol_version,heartbeatIntervalSeconds:config.heartbeatIntervalSeconds };
}

export async function enrollAgent({ token, installId, requestId, machine, agentVersion, channel='RC', protocolVersion=1, capabilities={}, sourceIp=null }) {
  const tokenHash=sha256(token);
  const cleanIp=validIp(sourceIp);
  const agentSecret=requestId
    ? hmacSha256(JSON.stringify(['enrollment-retry-v1',token,installId,requestId]),config.agentSecretPepper)
    : randomToken(48);
  return tx(async (client) => {
    const tokenResult=await client.query(`select t.*, (t.used_at is not null and t.used_at > now() - interval '2 minutes') as within_replay_window,
      c.name client_name, c.status client_status, o.name organization_name, o.status organization_status
      from ar_enrollment_tokens t
      join ar_clients c on c.id=t.client_id join ar_organizations o on o.id=t.organization_id
      where t.token_hash=$1 for update of t`,[tokenHash]);
    const enrollment=tokenResult.rows[0];
    const expired=!enrollment || new Date(enrollment.expires_at).getTime() < Date.now();
    if(enrollment && !expired && (enrollment.organization_status !== 'active' || enrollment.client_status !== 'active')) {
      await recordRejectedEnrollmentAudit({ tokenId: enrollment.id, installId, sourceIp: cleanIp, detail: 'org_or_client_inactive' });
      throw new DomainError('TENANT_INACTIVE', 'Organização ou cliente inativo para matrícula.', 403);
    }
    if(!expired && enrollment.used_at && enrollment.within_replay_window && requestId && enrollment.used_by_agent_id){
      const previous=(await client.query(
        'select id,machine_id,protocol_version,secret_hash from ar_agents where id=$1 and install_id=$2 and revoked_at is null and status<>\'blocked\'',
        [enrollment.used_by_agent_id,installId],
      )).rows[0];
      if(previous && timingSafeHexEqual(previous.secret_hash,hashAgentSecret(agentSecret)))return enrollmentResponse(previous,agentSecret,enrollment);
    }
    if(expired || enrollment.used_at) {
      await recordRejectedEnrollmentAudit({ tokenId: enrollment?.id || null, installId, sourceIp: cleanIp, detail: 'token_invalid_or_expired' });
      throw new DomainError('ENROLLMENT_TOKEN_INVALID','Token de enrollment inválido, expirado ou já utilizado.',401);
    }
    const stableKey=String(machine?.stableKey || installId || '').trim();
    if(!stableKey) throw new DomainError('MACHINE_IDENTITY_REQUIRED','stableKey/installId obrigatório.',400);
    const displayName=String(machine?.displayName || machine?.hostname || stableKey).slice(0,200);
    let mr=await client.query(`select * from ar_machines where client_id=$1 and stable_key=$2 for update`,[enrollment.client_id,stableKey]);
    let machineRow=mr.rows[0];
    if(!machineRow){
      mr=await client.query(`insert into ar_machines(client_id,site_id,stable_key,display_name,hostname,os_name,os_version,architecture,metadata)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) returning *`,[enrollment.client_id,enrollment.site_id,stableKey,displayName,machine?.hostname||null,machine?.osName||null,machine?.osVersion||null,machine?.architecture||null,JSON.stringify(redactObject(machine?.metadata||{}))]);
      machineRow=mr.rows[0];
    } else {
      await client.query(`update ar_machines set display_name=case when metadata ? 'panelDisplayName' then display_name else $2 end,
        hostname=case when metadata ? 'panelHostname' then hostname else $3 end,os_name=$4,os_version=$5,architecture=$6,updated_at=now() where id=$1`,
        [machineRow.id,displayName,machine?.hostname||machineRow.hostname,machine?.osName||machineRow.os_name,machine?.osVersion||machineRow.os_version,machine?.architecture||machineRow.architecture]);
    }
    const existing=await client.query(`select * from ar_agents where install_id=$1 and revoked_at is null for update`,[installId]);
    if(existing.rowCount) {
      await recordRejectedEnrollmentAudit({ tokenId: enrollment.id, installId, sourceIp: cleanIp, detail: 'install_already_enrolled' });
      throw new DomainError('INSTALL_ALREADY_ENROLLED','Esta instalação já possui identidade ativa.',409);
    }
    const ar=await client.query(`insert into ar_agents(machine_id,install_id,secret_hash,version,channel,protocol_version,status,capabilities,last_ip)
      values($1,$2,$3,$4,$5,$6,'offline',$7::jsonb,$8) returning *`,[machineRow.id,installId,hashAgentSecret(agentSecret),agentVersion||'unknown',channel,protocolVersion,JSON.stringify(capabilities||{}),cleanIp]);
    const agent=ar.rows[0];
    await client.query(`update ar_enrollment_tokens set used_at=now(),used_by_agent_id=$2 where id=$1`,[enrollment.id,agent.id]);
    await client.query(`insert into ar_agent_version_history(agent_id,version,channel) values($1,$2,$3)`,[agent.id,agent.version,agent.channel]);
    await client.query(`insert into ar_agent_enrollment_audit(token_id,agent_id,install_id,source_ip,result) values($1,$2,$3,$4,'accepted')`,[enrollment.id,agent.id,installId,cleanIp]);
    await appendEvent(client,{organizationId:enrollment.organization_id,type:'agent.enrolled',aggregateType:'agent',aggregateId:agent.id,payload:{agentId:agent.id,machineId:machineRow.id,version:agent.version}});
    return enrollmentResponse(agent,agentSecret,enrollment);
  });
}

export async function createCommand({ agent, jobId=null, type, payload={}, idempotencyKey, ttlSeconds=config.commandDefaultTtlSeconds, principal, request }) {
  if (!COMMAND_TYPES.has(type)) throw new DomainError('UNSUPPORTED_COMMAND_TYPE', `Tipo de comando não suportado: ${type}`, 400);
  const normalizedKey = String(idempotencyKey || '').trim();
  if (normalizedKey.length < 8 || normalizedKey.length > 200) {
    throw new DomainError('IDEMPOTENCY_KEY_REQUIRED','Idempotency-Key obrigatório (8 a 200 caracteres).',400);
  }
  if (!agent || agent.revoked_at || ['revoked', 'blocked'].includes(agent.status)) {
    throw new DomainError('AGENT_INACTIVE', 'Agente revogado ou bloqueado.', 409);
  }
  if ((agent.organization_status && agent.organization_status !== 'active') || (agent.client_status && agent.client_status !== 'active')) {
    throw new DomainError('TENANT_INACTIVE', 'Organização ou cliente inativo.', 409);
  }
  const safePayload=redactObject(payload);
  const hash=payloadHash({agentId:agent.id,machineId:agent.machine_id,type,jobId,payload:safePayload});
  // Job specs carry credentials the agent needs: store them sealed (decrypted only at dispatch), hash the redacted form.
  const storedPayload=sealCommandPayload(payload);
  const ttl=Math.max(30,Math.min(Number(ttlSeconds)||config.commandDefaultTtlSeconds,86400));
  return tx(async(client)=>{
    const cr=await client.query(
      `insert into ar_commands(organization_id,agent_id,machine_id,job_id,type,payload,payload_hash,idempotency_key,actor_type,actor_id,expires_at)
       values($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,now()+make_interval(secs=>$11::int))
       on conflict (organization_id,actor_type,actor_id,idempotency_key) do nothing
       returning *`,
      [agent.organization_id,agent.id,agent.machine_id,jobId,type,JSON.stringify(storedPayload),hash,normalizedKey,principal.actorType,principal.actorId,String(ttl)]
    );
    if(!cr.rowCount){
      const existing=await client.query(
        `select * from ar_commands where organization_id=$1 and actor_type=$2 and actor_id=$3 and idempotency_key=$4`,
        [agent.organization_id,principal.actorType,principal.actorId,normalizedKey]
      );
      const row=existing.rows[0];
      if(!row) throw new DomainError('IDEMPOTENCY_CONFLICT','Falha ao resolver chave de idempotência.',409);
      if(row.payload_hash!==hash) throw new DomainError('IDEMPOTENCY_CONFLICT','A mesma Idempotency-Key já foi usada com payload diferente.',409);
      return { row, existing:true };
    }
    const row=cr.rows[0];
    await writeAudit(client,{organizationId:agent.organization_id,principal,action:`command.${type}.request`,resourceType:'command',resourceId:row.id,request,summary:{machineId:agent.machine_id,agentId:agent.id,jobId,type}});
    await appendEvent(client,{organizationId:agent.organization_id,type:'command.queued',aggregateType:'command',aggregateId:row.id,payload:{commandId:row.id,agentId:agent.id,machineId:agent.machine_id,type}});
    return { row, existing:false };
  });
}

export function commandView(row) {
  let sanitizedResult = sanitizeCommandResult(row.result);
  if (row.type === 'collectDiagnostics' && sanitizedResult && typeof sanitizedResult === 'object') {
    const { archiveBase64, ...rest } = sanitizedResult;
    const downloadable = Boolean(rest.downloadable || (typeof archiveBase64 === 'string' && archiveBase64.length > 0));
    sanitizedResult = {
      ...rest,
      downloadable,
      downloadPath: downloadable ? `/api/v1/commands/${row.id}/diagnostic-download` : null,
    };
  }
  return { commandId:row.id,status:row.status,type:row.type,createdAt:row.created_at,expiresAt:row.expires_at,dispatchedAt:row.dispatched_at,acceptedAt:row.accepted_at,startedAt:row.started_at,completedAt:row.completed_at,result:sanitizedResult,errorCode:row.error_code,errorSummary:row.error_summary };
}

function normalizeDurationSeconds(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function executionView(row) {
  const durationSeconds = normalizeDurationSeconds(row.duration_seconds);
  const summary = row.summary === null || row.summary === undefined ? null : redactText(String(row.summary));
  return {
    id: row.id,
    job_id: row.job_id ?? null,
    jobId: row.job_id ?? null,
    machine_id: row.machine_id,
    machineId: row.machine_id,
    client_id: row.client_id ?? null,
    clientId: row.client_id ?? null,
    organization_id: row.organization_id ?? null,
    organizationId: row.organization_id ?? null,
    command_id: row.command_id ?? null,
    commandId: row.command_id ?? null,
    source: row.source,
    backup_type: row.backup_type ?? null,
    backupType: row.backup_type ?? null,
    status: row.status,
    started_at: row.started_at,
    startedAt: row.started_at,
    completed_at: row.completed_at ?? null,
    completedAt: row.completed_at ?? null,
    duration_seconds: durationSeconds,
    durationSeconds,
    exit_code: row.exit_code ?? null,
    exitCode: row.exit_code ?? null,
    error_category: row.error_category ?? null,
    errorCategory: row.error_category ?? null,
    summary,
    raw_sanitized: row.raw_sanitized ?? {},
    hasCliOutput: Boolean(row.has_cli_output),
  };
}

export function executionLogView(row) {
  const durationSeconds = normalizeDurationSeconds(row.duration_seconds);
  return {
    executionId: row.id,
    jobId: row.job_id ?? null,
    machineId: row.machine_id,
    clientId: row.client_id ?? null,
    organizationId: row.organization_id ?? null,
    commandId: row.command_id ?? null,
    source: row.source,
    backupType: row.backup_type ?? null,
    status: row.status,
    startedAt: row.started_at,
    completedAt: row.completed_at ?? null,
    durationSeconds,
    exitCode: row.exit_code ?? null,
    errorCategory: row.error_category ?? null,
    summary: row.summary === null || row.summary === undefined ? null : redactText(String(row.summary)),
    cliOutput: row.cli_output === null || row.cli_output === undefined ? null : redactText(String(row.cli_output)),
  };
}

export async function listClients(orgId=null) {
  return many(`select c.*,count(distinct m.id)::int machines_total,count(distinct j.id) filter(where j.active and lower(coalesce(j.job_type,'')) <> 'restore')::int jobs_total,
    count(distinct a.id) filter(where a.status='online')::int agents_online from ar_clients c
    left join ar_machines m on m.client_id=c.id left join ar_agents a on a.machine_id=m.id left join ar_jobs j on j.machine_id=m.id
    where ($1::uuid[] is null or c.organization_id = any($1::uuid[])) group by c.id order by c.name`,[orgId]);
}
