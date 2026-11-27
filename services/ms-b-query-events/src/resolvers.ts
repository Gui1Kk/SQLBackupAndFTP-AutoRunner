import { GraphQLScalarType, Kind } from 'graphql';
import { many, one } from '../../shared/src/db.ts';
import { getPrincipal, resolveOrganizationScope } from '../../shared/src/authz.ts';
import { DomainError } from '../../shared/src/problem.ts';
import { decodeCursor, encodeCursor, parseCursorTimestamp } from '../../shared/src/pagination.ts';
import { listen } from '../../shared/src/events.ts';
import { config } from '../../shared/src/config.ts';
import { log } from '../../shared/src/logger.ts';
import { redactText } from '../../shared/src/redaction.ts';

export const typeDefs = /* GraphQL */ `
  scalar JSON
  scalar DateTime

  type PageInfo { hasNextPage: Boolean!, endCursor: String }
  type FleetSummary { organizations: Int!, clients: Int!, machines: Int!, agentsOnline: Int!, agentsOffline: Int!, jobs: Int!, failures24h: Int!, pendingCommands: Int! }
  type Organization { id: ID!, name: String!, slug: String!, status: String!, createdAt: DateTime! }
  type Client { id: ID!, organizationId: ID!, code: String, name: String!, status: String!, machinesTotal: Int!, jobsTotal: Int!, agentsOnline: Int!, createdAt: DateTime! }
  type Machine { id: ID!, organizationId: ID!, clientId: ID!, displayName: String!, hostname: String, osName: String, osVersion: String, architecture: String, metadata: JSON, agent: Agent, sqlBackup: SqlBackupInstallation, jobs: [Job!]!, lastExecution: Execution }
  type Agent { id: ID!, status: String!, version: String!, channel: String!, protocolVersion: Int!, capabilities: JSON!, lastSeenAt: DateTime, connectedAt: DateTime, lastIp: String }
  type SqlBackupInstallation { present: Boolean!, installPath: String, appVersion: String, cliVersion: String, serviceName: String, serviceStatus: String, discoverySource: String, discoveryConfidence: Int, detectedAt: DateTime }
  type Job { id: ID!, machineId: ID!, nativeJobId: String, stableKey: String!, name: String!, jobType: String, isScheduled: Boolean, scheduleState: String, lastNativeRunAt: DateTime, source: String, confidence: Int, databases: JSON!, destinations: JSON!, metadata: JSON, active: Boolean!, lastSeenAt: DateTime! }
  type Execution { id: ID!, jobId: ID, machineId: ID!, clientId: ID, organizationId: ID, commandId: ID, source: String!, backupType: String, status: String!, startedAt: DateTime!, completedAt: DateTime, durationSeconds: Float, exitCode: Int, errorCategory: String, summary: String, cliOutput: String }
  type Command { id: ID!, machineId: ID!, agentId: ID!, jobId: ID, type: String!, status: String!, payload: JSON!, createdAt: DateTime!, expiresAt: DateTime!, acceptedAt: DateTime, startedAt: DateTime, completedAt: DateTime, result: JSON, errorCode: String, errorSummary: String }
  type AuditEvent { id: ID!, actorType: String!, actorId: String!, action: String!, resourceType: String, resourceId: String, decision: String!, summary: JSON!, createdAt: DateTime! }
  type DomainEvent { id: ID!, organizationId: ID, eventType: String!, aggregateType: String, aggregateId: String, payload: JSON!, createdAt: DateTime! }

  type ClientEdge { cursor: String!, node: Client! }
  type ClientConnection { edges: [ClientEdge!]!, pageInfo: PageInfo! }
  type MachineEdge { cursor: String!, node: Machine! }
  type MachineConnection { edges: [MachineEdge!]!, pageInfo: PageInfo! }
  type ExecutionEdge { cursor: String!, node: Execution! }
  type ExecutionConnection { edges: [ExecutionEdge!]!, pageInfo: PageInfo! }
  type AuditEdge { cursor: String!, node: AuditEvent! }
  type AuditConnection { edges: [AuditEdge!]!, pageInfo: PageInfo! }

  type Query {
    me: JSON!
    fleetSummary(organizationId: ID): FleetSummary!
    organizations: [Organization!]!
    clients(organizationId: ID, first: Int = 50, after: String): ClientConnection!
    client(id: ID!): Client
    machines(clientId: ID, organizationId: ID, first: Int = 50, after: String): MachineConnection!
    machine(id: ID!): Machine
    job(id: ID!): Job
    executions(organizationId: ID, clientId: ID, machineId: ID, jobId: ID, status: String, first: Int = 100, after: String): ExecutionConnection!
    command(id: ID!): Command
    audit(organizationId: ID, first: Int = 100, after: String): AuditConnection!
  }

  type Subscription {
    events(organizationId: ID, eventTypes: [String!]): DomainEvent!
  }
`;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ROLE_PERMISSIONS: Record<string, string[]> = {
  platform_owner: ['*'],
  support_admin: [
    'clients:read', 'clients:manage', 'machines:read', 'machines:manage', 'agents:read', 'agents:enroll', 'agents:revoke', 'agents:update', 'agents:refresh',
    'jobs:read', 'jobs:execute', 'jobs:create', 'jobs:update', 'jobs:delete', 'executions:read', 'executions:cancel', 'executions:delete', 'diagnostics:read', 'diagnostics:request',
    'webhooks:read', 'webhooks:manage', 'audit:read', 'integrations:manage', 'users:manage',
  ],
  support_operator: ['clients:read', 'machines:read', 'agents:read', 'agents:refresh', 'jobs:read', 'jobs:execute', 'executions:read', 'diagnostics:read', 'diagnostics:request'],
  viewer: ['clients:read', 'machines:read', 'agents:read', 'jobs:read', 'executions:read'],
  auditor: ['clients:read', 'machines:read', 'agents:read', 'jobs:read', 'executions:read', 'audit:read'],
};

function apiKeyHasPermission(p: any, permission: string) {
  const [resource, action] = permission.split(':');
  const permissions = p.permissions || {};
  if (Array.isArray(permissions)) return permissions.includes('*') || permissions.includes(permission);
  const actions = permissions[resource] || [];
  return actions.includes('*') || actions.includes(action);
}

function principalHasPermission(p: any, permission: string) {
  if (!p) return false;
  if (p.authMethod === 'api_key') return apiKeyHasPermission(p, permission);
  const list = ROLE_PERMISSIONS[p.role] || [];
  return list.includes('*') || list.includes(permission);
}

function assertUuid(value: unknown, name = 'id') {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new DomainError('INVALID_ID', `Identificador inválido: ${name}.`, 400);
  }
  return value;
}

function parseJsonLiteral(ast: any): any {
  switch (ast.kind) {
    case Kind.STRING:
    case Kind.BOOLEAN: return ast.value;
    case Kind.INT:
    case Kind.FLOAT: return Number(ast.value);
    case Kind.NULL: return null;
    case Kind.LIST: return ast.values.map(parseJsonLiteral);
    case Kind.OBJECT: return Object.fromEntries(ast.fields.map((f: any) => [f.name.value, parseJsonLiteral(f.value)]));
    default: return null;
  }
}

function scalarJson() {
  return new GraphQLScalarType({
    name: 'JSON',
    serialize: (v) => v,
    parseValue: (v) => v,
    parseLiteral: parseJsonLiteral,
  });
}

const DateTime = new GraphQLScalarType({
  name: 'DateTime',
  serialize(value) { return value == null ? null : new Date(value as string | number | Date).toISOString(); },
  parseValue(value) {
    const d = new Date(value as string | number);
    if (Number.isNaN(d.getTime())) throw new TypeError('DateTime inválido');
    return d.toISOString();
  },
  parseLiteral(ast) {
    if (ast.kind !== Kind.STRING) return null;
    const d = new Date(ast.value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  },
});

async function resolveCtxPrincipal(ctx: any) {
  if (!ctx._principalPromise) {
    ctx._principalPromise = getPrincipal({ headers: ctx.request.headers });
  }
  return ctx._principalPromise;
}

async function principal(ctx: any, permission: string, orgId: string | null = null) {
  const p = await resolveCtxPrincipal(ctx);
  if (!p) throw new DomainError('UNAUTHENTICATED', 'Autenticação obrigatória.', 401);
  if (!principalHasPermission(p, permission)) {
    throw new DomainError('FORBIDDEN_SCOPE', `Permissão ausente: ${permission}`, 403);
  }
  if (orgId && !(p.organizationIds || []).includes(orgId)) {
    throw new DomainError('FORBIDDEN_SCOPE', 'O recurso pertence a outra organização.', 403);
  }
  return p;
}

function clampFirst(value: unknown, max = 250) {
  if (value === undefined || value === null) return Math.min(50, max);
  const n = Number(value);
  if (!Number.isInteger(n)) throw new DomainError('INVALID_ARGS', 'Parâmetro first deve ser inteiro.', 400);
  return Math.max(1, Math.min(n, max));
}

function timeCursor(after: unknown) {
  if (after === undefined || after === null || after === '') return null;
  const parsed = decodeCursor(after);
  if (!parsed || typeof parsed.createdAt !== 'string' || typeof parsed.id !== 'string') {
    throw new DomainError('CURSOR_INVALID', 'Cursor inválido.', 400);
  }
  if (Number.isNaN(parseCursorTimestamp(parsed.createdAt)) || !UUID_RE.test(parsed.id)) {
    throw new DomainError('CURSOR_INVALID', 'Cursor inválido.', 400);
  }
  return parsed;
}

function connection(rows: any[], first: number) {
  const hasNextPage = rows.length > first;
  const slice = rows.slice(0, first);
  const edges = slice.map((row) => ({
    cursor: encodeCursor({ createdAt: row.cursor_timestamp ?? row.cursorTimestamp, id: row.id }),
    node: mapRow(row),
  }));
  return { edges, pageInfo: { hasNextPage, endCursor: edges.at(-1)?.cursor || null } };
}

function mapRow(r: any) {
  if (!r) return r;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(r)) {
    const camel = k.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
    out[camel] = v;
  }
  return out;
}

const EXECUTION_STATUSES = new Set(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'unknown']);

function mapExecutionRow(r: any) {
  const out = mapRow(r);
  if (!out) return out;
  if (out.durationSeconds !== null && out.durationSeconds !== undefined && out.durationSeconds !== '') {
    const n = Number(out.durationSeconds);
    out.durationSeconds = Number.isFinite(n) ? n : null;
  } else {
    out.durationSeconds = null;
  }
  if (out.summary !== null && out.summary !== undefined) {
    out.summary = redactText(String(out.summary));
  }
  return out;
}

const onlineAgent = `a.status='online' and a.revoked_at is null and coalesce(a.last_seen_at>now()-make_interval(secs=>${config.offlineAfterSeconds}),false)`;

function createBatchLoader<V>(batchFn: (keys: string[]) => Promise<Map<string, V>>, defaultValue: V) {
  let pending: Array<{ key: string; resolve: (val: V) => void; reject: (err: unknown) => void }> = [];
  let scheduled = false;

  const dispatch = async () => {
    const batch = pending;
    pending = [];
    scheduled = false;
    const uniqueKeys = Array.from(new Set(batch.map((item) => item.key)));
    try {
      const resultMap = await batchFn(uniqueKeys);
      for (const item of batch) {
        item.resolve(resultMap.has(item.key) ? (resultMap.get(item.key) as V) : defaultValue);
      }
    } catch (error) {
      for (const item of batch) item.reject(error);
    }
  };

  return {
    load(key: string): Promise<V> {
      return new Promise((resolve, reject) => {
        pending.push({ key, resolve, reject });
        if (!scheduled) {
          scheduled = true;
          queueMicrotask(() => { void dispatch(); });
        }
      });
    },
  };
}

function getMachineLoaders(ctx: any) {
  if (ctx._machineLoaders) return ctx._machineLoaders;
  const agent = createBatchLoader<any>(async (machineIds) => {
    const rows = await many(
      `select distinct on (a.machine_id)
         a.*,
         case when a.status='online' and not (${onlineAgent}) then 'offline' else a.status end as status
       from ar_agents a
       where a.machine_id = any($1::uuid[])
       order by a.machine_id, (a.revoked_at is null) desc, a.created_at desc`,
      [machineIds],
    );
    return new Map(rows.map((r: any) => [r.machine_id, mapRow(r)]));
  }, null);

  const sqlBackup = createBatchLoader<any>(async (machineIds) => {
    const rows = await many(
      `select * from ar_sqlbackup_installations where machine_id = any($1::uuid[])`,
      [machineIds],
    );
    return new Map(rows.map((r: any) => [r.machine_id, mapRow(r)]));
  }, null);

  const jobs = createBatchLoader<any[]>(async (machineIds) => {
    const rows = await many(
      `select * from ar_jobs where machine_id = any($1::uuid[]) and active=true and lower(coalesce(job_type,'')) <> 'restore' order by machine_id, name`,
      [machineIds],
    );
    const grouped = new Map<string, any[]>();
    for (const r of rows) {
      let list = grouped.get(r.machine_id);
      if (!list) {
        list = [];
        grouped.set(r.machine_id, list);
      }
      list.push(mapRow(r));
    }
    return grouped;
  }, []);

  const lastExecution = createBatchLoader<any>(async (machineIds) => {
    const rows = await many(
      `select distinct on (e.machine_id)
              e.id, e.job_id, e.machine_id, e.command_id, e.source, e.backup_type, e.status,
              e.started_at, e.completed_at, e.duration_seconds, e.exit_code, e.error_category, e.summary,
              m.client_id, cl.organization_id
       from ar_executions e
       join ar_machines m on m.id = e.machine_id
       join ar_clients cl on cl.id = m.client_id
       where e.machine_id = any($1::uuid[])
       order by e.machine_id, e.started_at desc, e.id desc`,
      [machineIds],
    );
    return new Map(rows.map((r: any) => [r.machine_id, mapExecutionRow(r)]));
  }, null);

  ctx._machineLoaders = { agent, sqlBackup, jobs, lastExecution };
  return ctx._machineLoaders;
}

function eventPermissionForType(eventType: string) {
  if (eventType.startsWith('organization.') || eventType.startsWith('client.')) return 'clients:read';
  if (eventType.startsWith('machine.') || eventType.startsWith('inventory.')) return 'machines:read';
  if (eventType.startsWith('agent.')) return 'agents:read';
  if (eventType.startsWith('job.')) return 'jobs:read';
  if (eventType.startsWith('command.') || eventType.startsWith('execution.')) return 'executions:read';
  if (eventType.startsWith('diagnostic.')) return 'diagnostics:read';
  if (eventType.startsWith('webhook.')) return 'webhooks:read';
  if (eventType.startsWith('audit.') || eventType.startsWith('integration.')) return 'audit:read';
  return 'clients:read';
}

const MAX_SUBSCRIPTION_QUEUE = 256;

interface EventSubscriber {
  principal: any;
  org: string[];
  eventTypes: Set<string> | null;
  push: (event: any) => void;
}

class DomainEventHub {
  private subscribers = new Set<EventSubscriber>();
  private listener: { close: () => Promise<void> } | null = null;
  private connecting: Promise<void> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private backoffMs = 500;
  private stopped = false;

  async subscribe(sub: EventSubscriber) {
    this.stopped = false;
    this.subscribers.add(sub);
    await this.ensureConnected();
    return () => {
      this.subscribers.delete(sub);
      if (this.subscribers.size === 0) {
        void this.teardown();
      }
    };
  }

  private async ensureConnected() {
    if (this.stopped || this.listener || this.connecting || this.subscribers.size === 0) {
      if (this.connecting) await this.connecting;
      return;
    }
    this.connecting = (async () => {
      try {
        this.listener = await listen(
          'ar_domain_events',
          async (eventId) => {
            await this.handleNotification(eventId);
          },
          () => {
            this.listener = null;
            this.scheduleReconnect();
          },
        );
        this.backoffMs = 500;
      } catch (error) {
        log('warn', 'graphql_event_hub_listen_failed', { error: (error as Error).message });
        this.listener = null;
        this.scheduleReconnect();
      } finally {
        this.connecting = null;
      }
    })();
    await this.connecting;
  }

  private scheduleReconnect() {
    if (this.stopped || this.subscribers.size === 0 || this.reconnectTimer) return;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(15_000, this.backoffMs * 2);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.ensureConnected();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private async handleNotification(eventId: unknown) {
    if (typeof eventId !== 'string' || !UUID_RE.test(eventId) || this.subscribers.size === 0) return;
    const event = await one(`select * from ar_outbox_events where id = $1`, [eventId]);
    if (!event) return;
    const mapped = mapRow(event);
    const requiredPermission = eventPermissionForType(String(event.event_type || ''));
    for (const sub of this.subscribers) {
      if (!sub.org.includes(event.organization_id)) continue;
      if (sub.eventTypes && !sub.eventTypes.has(event.event_type)) continue;
      if (!principalHasPermission(sub.principal, requiredPermission)) continue;
      sub.push(mapped);
    }
  }

  async teardown() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const current = this.listener;
    this.listener = null;
    if (current) {
      await current.close().catch(() => {});
    }
  }

  async stop() {
    this.stopped = true;
    this.subscribers.clear();
    await this.teardown();
  }
}

const domainEventHub = new DomainEventHub();

export async function stopDomainEventHub() {
  await domainEventHub.stop();
}

export const resolvers = {
  JSON: scalarJson(),
  DateTime,
  Execution: {
    cliOutput: async (execution: any, _args: any, ctx: any) => {
      if (execution.cliOutput !== undefined) {
        return execution.cliOutput === null ? null : redactText(String(execution.cliOutput));
      }
      const p = await principal(ctx, 'executions:read', execution.organizationId || null);
      const scoped = await resolveOrganizationScope(p, execution.organizationId || null);
      const row = await one(
        `select e.cli_output
           from ar_executions e
           join ar_machines m on m.id = e.machine_id
           join ar_clients cl on cl.id = m.client_id
          where e.id = $1 and ($2::uuid[] is null or cl.organization_id = any($2::uuid[]))`,
        [execution.id, scoped],
      );
      return row?.cli_output ? redactText(String(row.cli_output)) : null;
    },
  },
  Machine: {
    agent: async (machine: any, _args: any, ctx: any) => {
      await principal(ctx, 'agents:read', machine.organizationId);
      return getMachineLoaders(ctx).agent.load(machine.id);
    },
    sqlBackup: async (machine: any, _args: any, ctx: any) => {
      await principal(ctx, 'machines:read', machine.organizationId);
      return getMachineLoaders(ctx).sqlBackup.load(machine.id);
    },
    jobs: async (machine: any, _args: any, ctx: any) => {
      await principal(ctx, 'jobs:read', machine.organizationId);
      return getMachineLoaders(ctx).jobs.load(machine.id);
    },
    lastExecution: async (machine: any, _args: any, ctx: any) => {
      await principal(ctx, 'executions:read', machine.organizationId);
      return getMachineLoaders(ctx).lastExecution.load(machine.id);
    },
  },
  Query: {
    me: async (_root: any, _args: any, ctx: any) => await principal(ctx, 'clients:read'),
    fleetSummary: async (_root: any, { organizationId }: { organizationId?: string | null }, ctx: any) => {
      if (organizationId) assertUuid(organizationId, 'organizationId');
      const p = await principal(ctx, 'clients:read');
      await principal(ctx, 'machines:read');
      await principal(ctx, 'agents:read');
      await principal(ctx, 'jobs:read');
      await principal(ctx, 'executions:read');
      const org = await resolveOrganizationScope(p, organizationId || null);
      const row = await one(
        `select
          (select count(*) from ar_organizations where ($1::uuid[] is null or id = any($1::uuid[])))::int organizations,
          (select count(*) from ar_clients where ($1::uuid[] is null or organization_id = any($1::uuid[])))::int clients,
          (select count(*) from ar_machines m join ar_clients c on c.id=m.client_id where ($1::uuid[] is null or c.organization_id = any($1::uuid[])))::int machines,
          (select count(*) from ar_agents a join ar_machines m on m.id=a.machine_id join ar_clients c on c.id=m.client_id where ${onlineAgent} and ($1::uuid[] is null or c.organization_id = any($1::uuid[])))::int agents_online,
          (select count(*) from ar_agents a join ar_machines m on m.id=a.machine_id join ar_clients c on c.id=m.client_id where a.revoked_at is null and a.status not in ('revoked','blocked') and not (${onlineAgent}) and ($1::uuid[] is null or c.organization_id = any($1::uuid[])))::int agents_offline,
          (select count(*) from ar_jobs j join ar_machines m on m.id=j.machine_id join ar_clients c on c.id=m.client_id where j.active and lower(coalesce(j.job_type,'')) <> 'restore' and ($1::uuid[] is null or c.organization_id = any($1::uuid[])))::int jobs,
          (select count(*) from ar_executions e join ar_machines m on m.id=e.machine_id join ar_clients c on c.id=m.client_id where e.status='failed' and e.started_at>now()-interval '24 hours' and ($1::uuid[] is null or c.organization_id = any($1::uuid[])))::int "failures24h",
          (select count(*) from ar_commands where status in ('queued','dispatched','accepted','running') and ($1::uuid[] is null or organization_id = any($1::uuid[])))::int pending_commands`,
        [org],
      );
      return mapRow(row);
    },
    organizations: async (_r: any, _a: any, ctx: any) => {
      const p = await principal(ctx, 'clients:read');
      const scope = await resolveOrganizationScope(p, null);
      return (await many(`select * from ar_organizations where id = any($1::uuid[]) order by name`, [scope])).map(mapRow);
    },
    clients: async (_r: any, { organizationId, first, after }: any, ctx: any) => {
      if (organizationId) assertUuid(organizationId, 'organizationId');
      const p = await principal(ctx, 'clients:read');
      const org = await resolveOrganizationScope(p, organizationId || null);
      const n = clampFirst(first);
      const c = timeCursor(after);
      const rows = await many(
        `with page as (
           select c.*
             from ar_clients c
            where ($1::uuid[] is null or c.organization_id = any($1::uuid[]))
              and ($2::timestamptz is null or (c.created_at, c.id) < ($2, $3::uuid))
            order by c.created_at desc, c.id desc
            limit $4
         )
         select p.*,
                p.created_at::text as cursor_timestamp,
                coalesce(stats.machines_total, 0)::int as machines_total,
                coalesce(stats.jobs_total, 0)::int as jobs_total,
                coalesce(stats.agents_online, 0)::int as agents_online
           from page p
           left join lateral (
             select
               (select count(*)::int from ar_machines m where m.client_id = p.id) as machines_total,
               (select count(*)::int from ar_jobs j join ar_machines m on m.id = j.machine_id where m.client_id = p.id and j.active and lower(coalesce(j.job_type,'')) <> 'restore') as jobs_total,
               (select count(*)::int from ar_agents a join ar_machines m on m.id = a.machine_id where m.client_id = p.id and ${onlineAgent}) as agents_online
           ) stats on true
          order by p.created_at desc, p.id desc`,
        [org, c?.createdAt || null, c?.id || null, n + 1],
      );
      return connection(rows, n);
    },
    client: async (_r: any, { id }: { id: string }, ctx: any) => {
      assertUuid(id, 'id');
      const p = await principal(ctx, 'clients:read');
      const org = await resolveOrganizationScope(p, null);
      const row = await one(
        `select c.*,
           (select count(*)::int from ar_machines m where m.client_id = c.id) as machines_total,
           (select count(*)::int from ar_jobs j join ar_machines m on m.id = j.machine_id where m.client_id = c.id and j.active and lower(coalesce(j.job_type,'')) <> 'restore') as jobs_total,
           (select count(*)::int from ar_agents a join ar_machines m on m.id = a.machine_id where m.client_id = c.id and ${onlineAgent}) as agents_online
         from ar_clients c
         where c.id = $1 and ($2::uuid[] is null or c.organization_id = any($2::uuid[]))`,
        [id, org],
      );
      return row ? mapRow(row) : null;
    },
    machines: async (_r: any, { clientId, organizationId, first, after }: any, ctx: any) => {
      if (clientId) assertUuid(clientId, 'clientId');
      if (organizationId) assertUuid(organizationId, 'organizationId');
      const p = await principal(ctx, 'machines:read');
      const org = await resolveOrganizationScope(p, organizationId || null);
      const n = clampFirst(first);
      const c = timeCursor(after);
      const rows = await many(
        `select m.*, m.created_at::text cursor_timestamp, c.organization_id
           from ar_machines m
           join ar_clients c on c.id = m.client_id
          where ($1::uuid[] is null or c.organization_id = any($1::uuid[]))
            and ($2::uuid is null or m.client_id = $2)
            and ($3::timestamptz is null or (m.created_at, m.id) < ($3, $4::uuid))
          order by m.created_at desc, m.id desc
          limit $5`,
        [org, clientId || null, c?.createdAt || null, c?.id || null, n + 1],
      );
      return connection(rows, n);
    },
    machine: async (_r: any, { id }: { id: string }, ctx: any) => {
      assertUuid(id, 'id');
      const p = await principal(ctx, 'machines:read');
      const org = await resolveOrganizationScope(p, null);
      const row = await one(
        `select m.*, c.organization_id
           from ar_machines m
           join ar_clients c on c.id = m.client_id
          where m.id = $1 and ($2::uuid[] is null or c.organization_id = any($2::uuid[]))`,
        [id, org],
      );
      return row ? mapRow(row) : null;
    },
    job: async (_r: any, { id }: { id: string }, ctx: any) => {
      assertUuid(id, 'id');
      const p = await principal(ctx, 'jobs:read');
      const org = await resolveOrganizationScope(p, null);
      const row = await one(
        `select j.*, c.organization_id
           from ar_jobs j
           join ar_machines m on m.id = j.machine_id
           join ar_clients c on c.id = m.client_id
          where j.id = $1 and ($2::uuid[] is null or c.organization_id = any($2::uuid[]))`,
        [id, org],
      );
      return row ? mapRow(row) : null;
    },
    executions: async (_r: any, { organizationId, clientId, machineId, jobId, status, first, after }: any, ctx: any) => {
      if (organizationId) assertUuid(organizationId, 'organizationId');
      if (clientId) assertUuid(clientId, 'clientId');
      if (machineId) assertUuid(machineId, 'machineId');
      if (jobId) assertUuid(jobId, 'jobId');
      let cleanStatus: string | null = null;
      if (status !== undefined && status !== null && String(status).trim() !== '') {
        cleanStatus = String(status).trim().toLowerCase();
        if (!EXECUTION_STATUSES.has(cleanStatus)) {
          throw new DomainError('INVALID_STATUS', 'Status de execução inválido.', 400);
        }
      }
      const p = await principal(ctx, 'executions:read');
      const scoped = await resolveOrganizationScope(p, organizationId || null);
      const n = clampFirst(first, 500);
      const c = timeCursor(after);
      const rows = await many(
        `select e.id, e.job_id, e.machine_id, e.command_id, e.source, e.backup_type, e.status,
                e.started_at, e.completed_at, e.duration_seconds, e.exit_code, e.error_category, e.summary,
                m.client_id, cl.organization_id, e.started_at::text cursor_timestamp
           from ar_executions e
           join ar_machines m on m.id = e.machine_id
           join ar_clients cl on cl.id = m.client_id
          where ($1::uuid[] is null or cl.organization_id = any($1::uuid[]))
            and ($2::uuid is null or m.client_id = $2)
            and ($3::uuid is null or e.machine_id = $3)
            and ($4::uuid is null or e.job_id = $4)
            and ($5::text is null or e.status = $5)
            and ($6::timestamptz is null or (e.started_at, e.id) < ($6, $7::uuid))
          order by e.started_at desc, e.id desc
          limit $8`,
        [scoped, clientId || null, machineId || null, jobId || null, cleanStatus, c?.createdAt || null, c?.id || null, n + 1],
      );
      const hasNextPage = rows.length > n;
      const slice = hasNextPage ? rows.slice(0, n) : rows;
      const edges = slice.map((r: any) => ({
        cursor: encodeCursor({ createdAt: String(r.cursor_timestamp ?? r.started_at), id: r.id }),
        node: mapExecutionRow(r),
      }));
      return { edges, pageInfo: { hasNextPage, endCursor: edges.at(-1)?.cursor || null } };
    },
    command: async (_r: any, { id }: { id: string }, ctx: any) => {
      assertUuid(id, 'id');
      const p = await principal(ctx, 'executions:read');
      const org = await resolveOrganizationScope(p, null);
      const row = await one(
        `select * from ar_commands where id = $1 and ($2::uuid[] is null or organization_id = any($2::uuid[]))`,
        [id, org],
      );
      return row ? mapRow(row) : null;
    },
    audit: async (_r: any, { organizationId, first, after }: any, ctx: any) => {
      if (organizationId) assertUuid(organizationId, 'organizationId');
      const p = await principal(ctx, 'audit:read');
      const org = await resolveOrganizationScope(p, organizationId || null);
      const n = clampFirst(first, 500);
      const c = timeCursor(after);
      const rows = await many(
        `select *, created_at::text cursor_timestamp
           from ar_audit_events
          where ($1::uuid[] is null or organization_id = any($1::uuid[]))
            and ($2::timestamptz is null or (created_at, id) < ($2, $3::uuid))
          order by created_at desc, id desc
          limit $4`,
        [org, c?.createdAt || null, c?.id || null, n + 1],
      );
      return connection(rows, n);
    },
  },
  Subscription: {
    events: {
      subscribe: async function* (_r: any, { organizationId, eventTypes }: any, ctx: any) {
        if (organizationId) assertUuid(organizationId, 'organizationId');
        const p = await principal(ctx, 'clients:read');
        const org = await resolveOrganizationScope(p, organizationId || null);
        const queue: any[] = [];
        let wake: (() => void) | null = null;
        const typeSet = Array.isArray(eventTypes) && eventTypes.length ? new Set<string>(eventTypes) : null;

        const unsubscribe = await domainEventHub.subscribe({
          principal: p,
          org,
          eventTypes: typeSet,
          push(event) {
            if (queue.length >= MAX_SUBSCRIPTION_QUEUE) {
              queue.shift();
            }
            queue.push(event);
            if (wake) {
              const w = wake;
              wake = null;
              w();
            }
          },
        });

        const onAbort = () => {
          if (wake) {
            const w = wake;
            wake = null;
            w();
          }
        };
        ctx.signal?.addEventListener('abort', onAbort, { once: true });

        try {
          while (!ctx.signal?.aborted) {
            if (!queue.length) {
              await new Promise<void>((resolve) => {
                wake = resolve;
                const timer = setTimeout(() => {
                  if (wake === resolve) wake = null;
                  resolve();
                }, 25_000);
                timer.unref?.();
              });
            }
            while (queue.length && !ctx.signal?.aborted) {
              yield { events: queue.shift() };
            }
          }
        } finally {
          ctx.signal?.removeEventListener('abort', onAbort);
          unsubscribe();
        }
      },
      resolve: (payload: any) => payload.events,
    },
  },
};
