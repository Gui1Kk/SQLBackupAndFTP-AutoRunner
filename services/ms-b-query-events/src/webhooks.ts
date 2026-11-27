import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { pool, tx } from '../../shared/src/db.ts';
import { decryptSecret } from '../../shared/src/crypto.ts';
import { resolveWebhookTarget } from '../../shared/src/ssrf.ts';
import { config } from '../../shared/src/config.ts';
import { log } from '../../shared/src/logger.ts';
import { redactText } from '../../shared/src/redaction.ts';
import { DomainError } from '../../shared/src/problem.ts';

const PERMANENT_WEBHOOK_ERRORS = new Set([
  'WEBHOOK_URL_INVALID',
  'WEBHOOK_HTTPS_REQUIRED',
  'WEBHOOK_SSRF_BLOCKED',
]);

let hasMaterializedColumnCache: boolean | null = null;

function deliveryLeaseSeconds() {
  return Math.max(30, Math.ceil((Number(config.webhookTimeoutMs) || 8000) / 1000) * 3);
}

function delayForAttempt(attempt: number) {
  const base = Math.min(300_000, 2_000 * (2 ** Math.max(0, attempt - 1)));
  return Math.floor(base * (0.8 + Math.random() * 0.4));
}

export async function postPinnedWebhook(
  target: { url: URL; address: string; family: number },
  body: string,
  headers: Record<string, string>,
): Promise<{ status: number; ok: boolean; text: () => Promise<string> }> {
  const { url, address, family } = target;
  const transport = url.protocol === 'https:' ? https : http;
  const timeoutMs = Math.max(100, Number(config.webhookTimeoutMs) || 8000);

  return new Promise((resolve, reject) => {
    let settled = false;
    let req: http.ClientRequest | null = null;
    let resRef: http.IncomingMessage | null = null;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      fn();
    };

    const deadline = setTimeout(() => {
      const err = new Error('Timeout do webhook.');
      finish(() => reject(err));
      resRef?.destroy();
      req?.destroy(err);
    }, timeoutMs);
    deadline.unref?.();

    const options: https.RequestOptions & { autoSelectFamily?: boolean } = {
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || undefined,
      path: url.pathname + url.search,
      method: 'POST',
      headers: { ...headers, 'content-length': String(Buffer.byteLength(body)) },
      servername: url.protocol === 'https:' ? url.hostname : undefined,
      maxHeaderSize: 16 * 1024,
      autoSelectFamily: false,
      lookup(_hostname, lookupOptions, callback) {
        if (lookupOptions && (lookupOptions as { all?: boolean }).all) {
          (callback as unknown as (err: NodeJS.ErrnoException | null, addresses: Array<{ address: string; family: number }>) => void)(
            null,
            [{ address, family }],
          );
          return;
        }
        callback(null, address, family);
      },
    };

    req = transport.request(options, (res) => {
      resRef = res;
      const chunks: Buffer[] = [];
      let bytes = 0;

      const resolveResponse = () => {
        const excerpt = Buffer.concat(chunks).toString('utf8');
        finish(() =>
          resolve({
            status: res.statusCode || 0,
            ok: (res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300,
            text: () => Promise.resolve(excerpt),
          }),
        );
      };

      res.on('error', (err) => {
        finish(() => reject(err));
      });

      res.on('data', (chunk: Buffer) => {
        if (settled) return;
        if (bytes < 2048) {
          const remaining = 2048 - bytes;
          chunks.push(chunk.subarray(0, remaining));
          bytes += Math.min(chunk.length, remaining);
        }
        if (bytes >= 2048) {
          resolveResponse();
          res.destroy();
        }
      });

      res.on('end', () => {
        resolveResponse();
      });

      res.on('close', () => {
        if (!settled) {
          if (res.complete) resolveResponse();
          else finish(() => reject(new Error('Resposta do webhook encerrada prematuramente.')));
        }
      });
    });

    req.setTimeout(timeoutMs, () => {
      const err = new Error('Timeout do webhook.');
      finish(() => reject(err));
      req?.destroy(err);
    });
    req.on('error', (err) => {
      finish(() => reject(err));
    });
    req.end(body);
  });
}

async function hasWebhookMaterializedColumn(client: { query: (sql: string, params?: unknown[]) => Promise<{ rowCount: number | null }> }) {
  if (hasMaterializedColumnCache !== null) return hasMaterializedColumnCache;
  const res = await client.query(
    `select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'ar_outbox_events' and column_name = 'webhook_materialized_at'
      limit 1`,
  );
  hasMaterializedColumnCache = (res.rowCount || 0) > 0;
  return hasMaterializedColumnCache;
}

export async function materializeWebhookDeliveries(limit = 250) {
  return tx(async (client) => {
    const useColumn = await hasWebhookMaterializedColumn(client);
    const events = useColumn
      ? await client.query(
          `select e.*
             from ar_outbox_events e
            where e.webhook_materialized_at is null
            order by e.created_at, e.id
            limit $1
            for update skip locked`,
          [limit],
        )
      : await client.query(
          `select e.*
             from ar_outbox_events e
            where not exists(
              select 1 from ar_event_inbox i
               where i.consumer = 'webhook-materializer' and i.event_id = e.id
            )
            order by e.created_at, e.id
            limit $1
            for update skip locked`,
          [limit],
        );

    if (!events.rowCount) return 0;

    const orgIds = Array.from(new Set(events.rows.map((e) => e.organization_id).filter(Boolean)));
    const endpointsByOrg = new Map<string, Array<{ id: string; event_types: string[] | null }>>();
    if (orgIds.length) {
      const epRes = await client.query(
        `select id, organization_id, event_types
           from ar_webhook_endpoints
          where organization_id = any($1::uuid[]) and enabled = true`,
        [orgIds],
      );
      for (const ep of epRes.rows) {
        let list = endpointsByOrg.get(ep.organization_id);
        if (!list) {
          list = [];
          endpointsByOrg.set(ep.organization_id, list);
        }
        list.push(ep);
      }
    }

    const eventIds: string[] = [];
    for (const event of events.rows) {
      eventIds.push(event.id);
      const endpoints = event.organization_id ? endpointsByOrg.get(event.organization_id) || [] : [];
      for (const endpoint of endpoints) {
        if (endpoint.event_types?.length && !endpoint.event_types.includes(event.event_type)) continue;
        await client.query(
          `insert into ar_webhook_deliveries(endpoint_id,event_id,event_type,payload)
           values($1,$2,$3,$4::jsonb)
           on conflict(endpoint_id,event_id) do nothing`,
          [endpoint.id, event.id, event.event_type, JSON.stringify(event.payload)],
        );
      }
      await client.query(
        `insert into ar_event_inbox(consumer,event_id) values('webhook-materializer',$1) on conflict do nothing`,
        [event.id],
      );
    }

    if (useColumn && eventIds.length) {
      await client.query(
        `update ar_outbox_events set webhook_materialized_at = now() where id = any($1::uuid[])`,
        [eventIds],
      );
    }

    return events.rowCount;
  });
}

async function claimDelivery() {
  const leaseSeconds = deliveryLeaseSeconds();
  const maxAttempts = Math.max(1, Number(config.webhookMaxAttempts) || 8);

  return tx(async (client) => {
    await client.query(
      `update ar_webhook_deliveries
          set status = 'dead_letter',
              completed_at = now(),
              error_summary = coalesce(error_summary, 'Entrega expirada durante processamento após atingir o limite máximo de tentativas.')
        where id in (
          select d.id
            from ar_webhook_deliveries d
           where d.status = 'delivering'
             and coalesce(d.last_attempt_at, d.created_at) < now() - make_interval(secs => $1::int)
             and d.attempt_count >= $2
           order by d.last_attempt_at, d.created_at
           limit 50
           for update of d skip locked
        )`,
      [leaseSeconds, maxAttempts],
    );

    const result = await client.query(
      `select d.*, e.organization_id, e.created_at as event_created_at, w.url, w.secret_encrypted, w.enabled
         from ar_webhook_deliveries d
         join ar_webhook_endpoints w on w.id = d.endpoint_id
         join ar_outbox_events e on e.id = d.event_id
        where w.enabled = true
          and (
            (d.status in ('pending', 'failed') and d.next_attempt_at <= now())
            or (
              d.status = 'delivering'
              and coalesce(d.last_attempt_at, d.created_at) < now() - make_interval(secs => $1::int)
              and d.attempt_count < $2
            )
          )
        order by
          case when d.status = 'delivering' then 0 else 1 end,
          coalesce(d.next_attempt_at, d.last_attempt_at, d.created_at),
          d.created_at
        limit 1
        for update of d skip locked`,
      [leaseSeconds, maxAttempts],
    );
    if (!result.rowCount) return null;
    const row = result.rows[0];
    await client.query(
      `update ar_webhook_deliveries
          set status = 'delivering',
              attempt_count = attempt_count + 1,
              last_attempt_at = now()
        where id = $1`,
      [row.id],
    );
    return { ...row, attempt_count: Number(row.attempt_count) + 1 };
  });
}

export async function deliverOneWebhook() {
  const d = await claimDelivery();
  if (!d) return false;
  try {
    const target = await resolveWebhookTarget(d.url);
    const secret = decryptSecret(d.secret_encrypted);
    const occurredAt = d.event_created_at
      ? new Date(d.event_created_at).toISOString()
      : new Date().toISOString();
    const body = JSON.stringify({
      id: d.event_id,
      type: d.event_type,
      occurredAt,
      organizationId: d.organization_id,
      data: d.payload,
    });
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
    const response = await postPinnedWebhook(target, body, {
      'content-type': 'application/json',
      'user-agent': 'AutoRunner-ControlPlane/3.5.4',
      'x-autorunner-event-id': d.event_id,
      'x-autorunner-event-type': d.event_type,
      'x-autorunner-timestamp': timestamp,
      'x-autorunner-signature': `v1=${signature}`,
    });
    const excerpt = redactText((await response.text()).slice(0, 2048));
    if (response.ok) {
      await pool.query(
        `update ar_webhook_deliveries
            set status = 'succeeded',
                completed_at = now(),
                response_status = $2,
                response_excerpt = $3,
                error_summary = null
          where id = $1`,
        [d.id, response.status, excerpt],
      );
    } else {
      throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status, excerpt });
    }
  } catch (error) {
    const err = error as Error & { code?: string; status?: number; excerpt?: string };
    const permanent = err instanceof DomainError && PERMANENT_WEBHOOK_ERRORS.has(err.code);
    const dead = permanent || d.attempt_count >= config.webhookMaxAttempts;
    const delay = dead ? 0 : delayForAttempt(d.attempt_count);
    await pool.query(
      `update ar_webhook_deliveries
          set status = $2,
              next_attempt_at = case when $2 = 'dead_letter' then now() else now() + make_interval(secs => $3::int) end,
              response_status = $4,
              response_excerpt = $5,
              error_summary = $6,
              completed_at = case when $2 = 'dead_letter' then now() else null end
        where id = $1`,
      [
        d.id,
        dead ? 'dead_letter' : 'failed',
        Math.ceil(delay / 1000),
        err.status || null,
        err.excerpt || null,
        redactText(String(err.message || err)).slice(0, 1000),
      ],
    );
    log(dead ? 'error' : 'warn', 'webhook_delivery_failed', {
      deliveryId: d.id,
      attempt: d.attempt_count,
      deadLetter: dead,
      permanent,
      error: String(err.message || err),
    });
  }
  return true;
}

export async function cleanupRetainedOperationalData(limit = 5000) {
  const days = Math.max(1, config.eventRetentionDays);
  const batchLimit = Math.max(1, Math.min(Number(limit) || 5000, 10_000));
  const leaseSeconds = deliveryLeaseSeconds();

  const disabledDeliveries = await tx(async (client) => {
    const res = await client.query(
      `update ar_webhook_deliveries d
          set status = 'dead_letter',
              completed_at = now(),
              error_summary = coalesce(d.error_summary, 'Endpoint de webhook desabilitado.')
        where d.id in (
          select d2.id
            from ar_webhook_deliveries d2
            join ar_webhook_endpoints w on w.id = d2.endpoint_id
           where w.enabled = false
             and (
               d2.status in ('pending', 'failed')
               or (d2.status = 'delivering' and coalesce(d2.last_attempt_at, d2.created_at) < now() - make_interval(secs => $1::int))
             )
           order by d2.created_at
           limit $2
           for update of d2 skip locked
        )`,
      [leaseSeconds, batchLimit],
    );
    return res.rowCount || 0;
  });

  const events = await tx(async (client) => {
    const useColumn = await hasWebhookMaterializedColumn(client);
    const materializedFilter = useColumn
      ? `e.webhook_materialized_at is not null`
      : `exists(select 1 from ar_event_inbox i where i.consumer = 'webhook-materializer' and i.event_id = e.id)`;
    const candidates = await client.query(
      `select e.id
         from ar_outbox_events e
        where e.created_at < now() - make_interval(days => $1::int)
          and ${materializedFilter}
          and not exists(
            select 1 from ar_webhook_deliveries d
             where d.event_id = e.id and d.status not in ('succeeded', 'dead_letter')
          )
        order by e.created_at, e.id
        limit $2
        for update skip locked`,
      [days, batchLimit],
    );
    const ids = candidates.rows.map((row) => row.id);
    if (ids.length) {
      await client.query(`delete from ar_webhook_deliveries where event_id = any($1::uuid[])`, [ids]);
      await client.query(`delete from ar_event_inbox where event_id = any($1::uuid[])`, [ids]);
      await client.query(`delete from ar_outbox_events where id = any($1::uuid[])`, [ids]);
    }
    return ids.length;
  });

  const diagnostics = await tx(async (client) => {
    const res = await client.query(
      `delete from ar_diagnostics
        where id in (
          select id from ar_diagnostics
           where expires_at < now()
           order by expires_at, id
           limit $1
           for update skip locked
        )`,
      [batchLimit],
    );
    return res.rowCount || 0;
  });

  const executions = await tx(async (client) => {
    const res = await client.query(
      `delete from ar_executions
        where id in (
          select id from ar_executions
           where coalesce(completed_at, started_at) < now() - make_interval(days => $1::int)
             and status in ('succeeded', 'failed', 'cancelled', 'unknown')
           order by started_at, id
           limit $2
           for update skip locked
        )`,
      [days, batchLimit],
    );
    return res.rowCount || 0;
  });

  const commands = await tx(async (client) => {
    const res = await client.query(
      `delete from ar_commands
        where id in (
          select id from ar_commands
           where coalesce(completed_at, expires_at, created_at) < now() - make_interval(days => $1::int)
             and status in ('succeeded', 'failed', 'cancelled', 'expired', 'rejected')
           order by created_at, id
           limit $2
           for update skip locked
        )`,
      [days, batchLimit],
    );
    return res.rowCount || 0;
  });

  const auditEvents = await tx(async (client) => {
    const res = await client.query(
      `delete from ar_audit_events
        where id in (
          select id from ar_audit_events
           where created_at < now() - make_interval(days => $1::int)
           order by created_at, id
           limit $2
           for update skip locked
        )`,
      [days, batchLimit],
    );
    return res.rowCount || 0;
  });

  const enrollmentAudit = await tx(async (client) => {
    const res = await client.query(
      `delete from ar_agent_enrollment_audit
        where id in (
          select id from ar_agent_enrollment_audit
           where created_at < now() - make_interval(days => $1::int)
           order by created_at, id
           limit $2
           for update skip locked
        )`,
      [days, batchLimit],
    );
    return res.rowCount || 0;
  });

  const enrollmentTokens = await tx(async (client) => {
    const res = await client.query(
      `delete from ar_enrollment_tokens
        where id in (
          select id from ar_enrollment_tokens
           where expires_at < now() - make_interval(days => $1::int)
             and (used_at is null or used_at < now() - make_interval(days => $1::int))
           order by expires_at, id
           limit $2
           for update skip locked
        )`,
      [days, batchLimit],
    );
    return res.rowCount || 0;
  });

  return {
    events,
    diagnostics,
    disabledDeliveries,
    executions,
    commands,
    auditEvents,
    enrollmentAudit,
    enrollmentTokens,
  };
}

export function startWebhookWorkers(signal?: AbortSignal) {
  let stopped = Boolean(signal?.aborted);
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const activeTasks = new Set<Promise<unknown>>();

  const track = <T>(promise: Promise<T>): Promise<T> => {
    activeTasks.add(promise);
    promise.finally(() => activeTasks.delete(promise));
    return promise;
  };

  function scheduleLoop(initialDelayMs: number, intervalMs: number, fn: () => Promise<void>) {
    let running = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const scheduleNext = (delayMs: number) => {
      if (stopped || signal?.aborted) return;
      timer = setTimeout(run, delayMs);
      timer.unref?.();
      timers.add(timer);
    };

    const run = async () => {
      if (timer) {
        timers.delete(timer);
        timer = null;
      }
      if (stopped || signal?.aborted || running) return;
      running = true;
      try {
        await track(fn());
      } finally {
        running = false;
        scheduleNext(intervalMs);
      }
    };

    scheduleNext(initialDelayMs);
  }

  scheduleLoop(1500, 1500, async () => {
    try {
      await materializeWebhookDeliveries();
    } catch (e) {
      log('error', 'webhook_materialize_failed', { error: (e as Error).message });
    }
  });

  scheduleLoop(500, 500, async () => {
    try {
      for (let i = 0; i < 10; i += 1) {
        if (stopped || signal?.aborted) break;
        if (!(await deliverOneWebhook())) break;
      }
    } catch (e) {
      log('error', 'webhook_worker_failed', { error: (e as Error).message });
    }
  });

  const cleanupIntervalMs = Math.max(300, config.retentionCleanupIntervalSeconds) * 1000;
  scheduleLoop(15_000, cleanupIntervalMs, async () => {
    try {
      const removed = await cleanupRetainedOperationalData();
      if (
        removed.events ||
        removed.diagnostics ||
        removed.disabledDeliveries ||
        removed.executions ||
        removed.commands ||
        removed.auditEvents ||
        removed.enrollmentAudit ||
        removed.enrollmentTokens
      ) {
        log('info', 'retention_cleanup', { ...removed, eventRetentionDays: config.eventRetentionDays });
      }
    } catch (e) {
      log('error', 'retention_cleanup_failed', { error: (e as Error).message });
    }
  });

  const stop = async () => {
    stopped = true;
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    await Promise.allSettled(Array.from(activeTasks));
  };

  signal?.addEventListener('abort', () => {
    void stop();
  }, { once: true });

  return stop;
}
