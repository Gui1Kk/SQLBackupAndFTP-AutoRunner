import {
  ALLOWED_API_KEY_PERMISSIONS,
  hasPermission,
  requirePrincipal,
  resolveOrganizationScope,
  resolveOrganizationTarget,
} from '../../shared/src/authz.ts';
import { pool, one, many, tx } from '../../shared/src/db.ts';
import { DomainError } from '../../shared/src/problem.ts';
import { config } from '../../shared/src/config.ts';
import { encryptSecret, randomToken, signCompactToken } from '../../shared/src/crypto.ts';
import { validateWebhookUrl } from '../../shared/src/ssrf.ts';
import { auth } from './auth.ts';
import { fromNodeHeaders } from 'better-auth/node';
import { writeAudit } from '../../shared/src/audit.ts';
import { appendEvent } from '../../shared/src/events.ts';
import { normalizeSlug } from '../../shared/src/ids.ts';
import { log } from '../../shared/src/logger.ts';
import { registerManagementRoutes } from './management.ts';
import { registerAccountRoutes } from './account-routes.ts';
import { registerAdminRoutes } from './admin-routes.ts';
import { fetchWindowsInstaller, resolveLatestWindowsRelease } from './releases.ts';
import {
  organizationById, clientById, machineById, agentById, jobById, requireCapability, validateJobSpec,
  assertJobAvailable, validateTestConnectionPayload, validateAutomationConfigurePayload, validateLocalLogPaths,
  createOrganization, createClient, createMachine, createEnrollment, enrollAgent,
  createCommand, commandView, executionView, executionLogView, listClients
} from './domain.ts';

const UUID = { type: 'string', format: 'uuid' };
const nullableUuid = { anyOf: [UUID, { type: 'null' }] };
const nullable = (maxLength) => ({ anyOf: [{ type: 'string', maxLength }, { type: 'null' }] });
const emptyOrNoBody = { anyOf: [{ type: 'object', additionalProperties: false, maxProperties: 0 }, { type: 'null' }] };
const optionalObject = { anyOf: [{ type: 'object' }, { type: 'null' }] };
const authKeyId = { type: 'string', minLength: 1, maxLength: 200 };

const apiKeyPermissionsSchema = {
  type: 'object',
  additionalProperties: false,
  properties: Object.fromEntries(
    Object.entries(ALLOWED_API_KEY_PERMISSIONS).map(([resource, actions]) => [
      resource,
      {
        type: 'array',
        minItems: 1,
        maxItems: actions.length,
        uniqueItems: true,
        items: { type: 'string', enum: actions },
      },
    ])
  ),
};

function idempotency(request) {
  return String(request.headers['idempotency-key'] || '').trim();
}

function accepted(reply, row, existing = false) {
  return reply.code(existing ? 200 : 202).send({ ...commandView(row), idempotentReplay: existing });
}

function assertAgentActive(agent) {
  if (!agent) throw new DomainError('AGENT_NOT_FOUND', 'Agente não encontrado.', 404);
  if (agent.revoked_at || ['revoked', 'blocked'].includes(agent.status)) {
    throw new DomainError('AGENT_INACTIVE', 'Agente revogado ou bloqueado.', 409);
  }
}

function parseJsonColumn(value, fallback = null) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'object') return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (typeof parsed === 'string') {
        try { return JSON.parse(parsed); } catch { return parsed; }
      }
      return parsed;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

export async function registerRoutes(app) {
  registerManagementRoutes(app);
  registerAccountRoutes(app);
  registerAdminRoutes(app);

  app.get('/health/live', { config: { public: true } }, async () => ({
    status: 'ok',
    service: 'ms-a-rest',
    version: config.appVersion,
  }));

  app.get('/health/ready', { config: { public: true } }, async (_req, reply) => {
    try {
      await pool.query('select 1');
      return { status: 'ready' };
    } catch (error) {
      log('warn', 'health_ready_failed', { error: error?.message || String(error) });
      return reply.code(503).send({ status: 'not_ready' });
    }
  });

  app.get('/api/v1/version', { config: { public: true } }, async () => {
    const release = await resolveLatestWindowsRelease();
    return {
      product: 'SQLBackupAndFTP AutoRunner Control Plane',
      version: config.appVersion,
      apiVersion: 'v1',
      latestInstallerVersion: release?.version ?? null,
      downloadUrl: '/download/windows',
    };
  });

  app.get('/download/windows', {
    config: { public: true, rateLimit: { max: 30, timeWindow: '1 minute' } },
  }, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const release = await resolveLatestWindowsRelease();
    try {
      const { response, body } = await fetchWindowsInstaller(release);
      const length = response.headers.get('content-length');
      if (length && !response.headers.get('content-encoding')) reply.header('Content-Length', length);
      return reply.type('application/octet-stream')
        .header('Content-Disposition', `attachment; filename="${release.assetName}"`)
        .header('X-AutoRunner-Release-Version', release.version)
        .send(body);
    } catch (error) {
      log('warn', 'windows_download_unavailable', { version: release?.version, error: error?.name });
      reply.header('Retry-After', '30');
      throw new DomainError('WINDOWS_INSTALLER_UNAVAILABLE', 'O instalador do AutoRunner está temporariamente indisponível. Tente novamente em instantes.', 503);
    }
  });

  app.post('/api/v1/agent/enroll', {
    config: { public: true, rateLimit: { max: 20, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['token', 'installId', 'machine'],
        properties: {
          token: { type: 'string', minLength: 20, maxLength: 256 },
          installId: { type: 'string', minLength: 8, maxLength: 200 },
          requestId: UUID,
          agentVersion: { type: 'string', maxLength: 50 },
          channel: { type: 'string', maxLength: 20 },
          protocolVersion: { type: 'integer', minimum: 1, maximum: 10 },
          machine: {
            type: 'object',
            additionalProperties: false,
            properties: {
              stableKey: { type: 'string', maxLength: 300 },
              displayName: { type: 'string', maxLength: 200 },
              hostname: nullable(255),
              osName: nullable(100),
              osVersion: nullable(100),
              architecture: nullable(50),
              metadata: { type: 'object' },
            },
          },
          capabilities: { type: 'object' },
        },
      },
    },
  }, async (req, reply) => {
    const result = await enrollAgent({ ...req.body, sourceIp: req.ip });
    return reply.header('Cache-Control', 'no-store').code(201).send(result);
  });

  app.get('/api/v1/me', async (req) => ({ principal: await requirePrincipal(req, 'clients:read') }));

  app.get('/api/v1/organizations', async (req) => {
    const p = await requirePrincipal(req, 'clients:read');
    const scope = await resolveOrganizationScope(p, null);
    return many(`select * from ar_organizations where id = any($1::uuid[]) order by name`, [scope]);
  });

  app.post('/api/v1/organizations', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['name'],
        properties: {
          name: { type: 'string', minLength: 2, maxLength: 200 },
          slug: { type: 'string', maxLength: 100 },
          metadata: { type: 'object' },
        },
      },
    },
  }, async (req, reply) => {
    const p = await requirePrincipal(req, 'clients:manage');
    // Organizations group a company's clients (branches); only that company's Administrador creates them.
    if (p.role !== 'support_admin' || p.authMethod !== 'session' || !p.userId || !p.tenantId) {
      throw new DomainError('FORBIDDEN_SCOPE', 'Somente o administrador da empresa cria organizações.', 403);
    }
    const name = req.body.name.trim();
    // Slugs are global; the company suffix keeps names like "Matriz" free for every company.
    const baseSlug = normalizeSlug(req.body.slug || name).slice(0, 70).replace(/-+$/, '');
    const slug = baseSlug ? `${baseSlug}-${String(p.tenantId).slice(0, 8)}` : '';
    if (name.length < 2 || !slug) {
      throw new DomainError('ORGANIZATION_INVALID_NAME', 'Informe um nome válido para a organização.', 400);
    }
    const slugConflict = () => new DomainError('ORGANIZATION_SLUG_CONFLICT', 'Já existe uma organização com esse nome ou identificador.', 409);
    if (await one('select 1 from ar_organizations where slug=$1', [slug])) throw slugConflict();

    let authOrg;
    try {
      authOrg = await auth.api.createOrganization({
        body: { name, slug, keepCurrentActiveOrganization: true },
        headers: fromNodeHeaders(req.headers),
      });
    } catch (error) {
      const code = error.body?.code || error.code;
      if (code === 'ORGANIZATION_ALREADY_EXISTS' || code === '23505') {
        // Retome uma criação interrompida entre o Better Auth e o cadastro local.
        authOrg = await one(
          `select o.id from "organization" o join "member" m on m."organizationId"=o.id
           where o.slug=$1 and o.name=$2 and m."userId"=$3 and 'owner'=any(string_to_array(m.role,','))
           and not exists(select 1 from ar_organizations a where a.auth_organization_id=o.id)`,
          [slug, name, p.userId],
        );
        if (!authOrg) throw slugConflict();
      } else {
        log('warn', 'auth_organization_create_failed', { requestId: req.id, code: code || 'UNKNOWN' });
        throw new DomainError('AUTH_ORGANIZATION_CREATE_FAILED', 'Não foi possível cadastrar a organização. Tente novamente em instantes.', 502);
      }
    }
    try {
      const organization = await createOrganization({
        name,
        slug,
        metadata: req.body.metadata || {},
        authOrganizationId: authOrg.id,
        tenantId: p.tenantId,
        principal: p,
        request: req,
      });
      return reply.code(201).send(organization);
    } catch (error) {
      if (error.code === '23505') throw slugConflict();
      throw error;
    }
  });

  app.get('/api/v1/clients', {
    schema: {
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: { organizationId: UUID },
      },
    },
  }, async (req) => {
    const p = await requirePrincipal(req, 'clients:read');
    const org = await resolveOrganizationScope(p, req.query?.organizationId || null);
    return { items: await listClients(org) };
  });

  app.post('/api/v1/clients', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['organizationId', 'name'],
        properties: {
          organizationId: UUID,
          code: nullable(100),
          name: { type: 'string', minLength: 2, maxLength: 200 },
          metadata: { type: 'object' },
        },
      },
    },
  }, async (req, reply) => {
    const p = await requirePrincipal(req, 'clients:manage', req.body.organizationId);
    const { organizationId, code = null, name, metadata = {} } = req.body;
    return reply.code(201).send(await createClient({ organizationId, code, name, metadata, principal: p, request: req }));
  });

  app.get('/api/v1/clients/:clientId', {
    schema: { params: { type: 'object', required: ['clientId'], properties: { clientId: UUID } } },
  }, async (req) => {
    const p = await requirePrincipal(req, 'clients:read');
    const orgScope = await resolveOrganizationScope(p, null);
    const row = await clientById(req.params.clientId, orgScope);
    if (!row) throw new DomainError('CLIENT_NOT_FOUND', 'Cliente não encontrado.', 404);
    return row;
  });

  app.get('/api/v1/clients/:clientId/machines', {
    schema: { params: { type: 'object', required: ['clientId'], properties: { clientId: UUID } } },
  }, async (req) => {
    const p = await requirePrincipal(req, 'machines:read');
    const orgScope = await resolveOrganizationScope(p, null);
    const client = await clientById(req.params.clientId, orgScope);
    if (!client) throw new DomainError('CLIENT_NOT_FOUND', 'Cliente não encontrado.', 404);
    return {
      items: await many(
        `select m.*,a.id agent_id,a.status agent_status,a.version agent_version,a.last_seen_at
         from ar_machines m left join lateral(select * from ar_agents x where x.machine_id=m.id order by created_at desc limit 1) a on true
         where m.client_id=$1 order by m.display_name`,
        [client.id]
      ),
    };
  });

  app.post('/api/v1/clients/:clientId/machines', {
    schema: {
      params: { type: 'object', required: ['clientId'], properties: { clientId: UUID } },
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['stableKey', 'displayName'],
        properties: {
          stableKey: { type: 'string', minLength: 1, maxLength: 300 },
          displayName: { type: 'string', minLength: 1, maxLength: 200 },
          hostname: nullable(255),
          siteId: nullableUuid,
          metadata: { type: 'object' },
        },
      },
    },
  }, async (req, reply) => {
    const p = await requirePrincipal(req, 'machines:manage');
    const orgScope = await resolveOrganizationScope(p, null);
    const client = await clientById(req.params.clientId, orgScope);
    if (!client) throw new DomainError('CLIENT_NOT_FOUND', 'Cliente não encontrado.', 404);
    const { stableKey, displayName, hostname = null, siteId = null, metadata = {} } = req.body;
    const machine = await createMachine({
      clientId: client.id,
      siteId,
      stableKey,
      displayName,
      hostname,
      metadata,
      principal: p,
      request: req,
    });
    return reply.code(201).send(machine);
  });

  app.get('/api/v1/machines/:machineId', {
    schema: { params: { type: 'object', required: ['machineId'], properties: { machineId: UUID } } },
  }, async (req) => {
    const p = await requirePrincipal(req, 'machines:read');
    const orgScope = await resolveOrganizationScope(p, null);
    const row = await machineById(req.params.machineId, orgScope);
    if (!row) throw new DomainError('MACHINE_NOT_FOUND', 'Máquina não encontrada.', 404);
    return row;
  });

  app.get('/api/v1/machines/:machineId/capabilities', {
    schema: { params: { type: 'object', required: ['machineId'], properties: { machineId: UUID } } },
  }, async (req) => {
    const p = await requirePrincipal(req, 'machines:read');
    const orgScope = await resolveOrganizationScope(p, null);
    const row = await machineById(req.params.machineId, orgScope);
    if (!row) throw new DomainError('MACHINE_NOT_FOUND', 'Máquina não encontrada.', 404);
    return { machineId: row.id, agentId: row.agent_id, capabilities: row.capabilities || {}, observedAt: row.last_seen_at };
  });

  app.get('/api/v1/machines/:machineId/jobs', {
    schema: { params: { type: 'object', required: ['machineId'], properties: { machineId: UUID } } },
  }, async (req) => {
    const p = await requirePrincipal(req, 'jobs:read');
    const orgScope = await resolveOrganizationScope(p, null);
    const row = await machineById(req.params.machineId, orgScope);
    if (!row) throw new DomainError('MACHINE_NOT_FOUND', 'Máquina não encontrada.', 404);
    return { items: await many(`select * from ar_jobs where machine_id=$1 and active=true and lower(coalesce(job_type,'')) <> 'restore' order by name`, [row.id]) };
  });

  app.post('/api/v1/machines/:machineId/jobs/environment', {
    schema: { params: { type: 'object', required: ['machineId'], properties: { machineId: UUID } }, body: emptyOrNoBody },
  }, async (req, reply) => {
    const { p, agent } = await jobCommandContext(req, 'jobs:read', 'jobEnvironment', { machineId: req.params.machineId });
    const result = await createCommand({ agent, type: 'getJobEnvironment', payload: {}, idempotencyKey: idempotency(req), principal: p, request: req });
    return accepted(reply, result.row, result.existing);
  });

  app.post('/api/v1/machines/:machineId/jobs/test-connection', {
    schema: {
      params: { type: 'object', required: ['machineId'], properties: { machineId: UUID } },
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          connection: { type: 'object' },
          server: { type: 'string', maxLength: 255 },
        },
      },
    },
  }, async (req, reply) => {
    const { p, agent } = await jobCommandContext(req, 'jobs:read', 'jobTestConnection', { machineId: req.params.machineId });
    const connection = validateTestConnectionPayload(req.body);
    const result = await createCommand({ agent, type: 'testJobConnection', payload: { connection }, idempotencyKey: idempotency(req), principal: p, request: req });
    return accepted(reply, result.row, result.existing);
  });

  async function machineCommandContext(req, permission, cap) {
    const p = await requirePrincipal(req, permission);
    const orgScope = await resolveOrganizationScope(p, null);
    const machine = await machineById(req.params.machineId, orgScope);
    if (!machine) throw new DomainError('MACHINE_NOT_FOUND', 'Máquina não encontrada.', 404);
    const agent = machine.agent_id ? await agentById(machine.agent_id, orgScope) : null;
    if (!agent) throw new DomainError('AGENT_NOT_FOUND', 'Máquina sem agente ativo.', 409);
    assertAgentActive(agent);
    requireCapability(agent, cap);
    return { p, machine, agent };
  }

  app.post('/api/v1/machines/:machineId/automation/configure', {
    schema: {
      params: { type: 'object', required: ['machineId'], properties: { machineId: UUID } },
      body: { type: 'object' },
    },
  }, async (req, reply) => {
    const { p, agent } = await machineCommandContext(req, 'machines:manage', 'automationManage');
    const spec = validateAutomationConfigurePayload(req.body);
    const payload = { ...spec, confirmedBy: String(p.actorId || 'central') };
    const result = await createCommand({ agent, type: 'configureAutomation', payload, idempotencyKey: idempotency(req), principal: p, request: req });
    return accepted(reply, result.row, result.existing);
  });

  app.post('/api/v1/machines/:machineId/automation/repair', {
    schema: { params: { type: 'object', required: ['machineId'], properties: { machineId: UUID } }, body: emptyOrNoBody },
  }, async (req, reply) => {
    const { p, agent } = await machineCommandContext(req, 'machines:manage', 'automationManage');
    const result = await createCommand({ agent, type: 'repairAutomation', payload: {}, idempotencyKey: idempotency(req), principal: p, request: req });
    return accepted(reply, result.row, result.existing);
  });

  app.post('/api/v1/machines/:machineId/automation/remove', {
    schema: { params: { type: 'object', required: ['machineId'], properties: { machineId: UUID } }, body: emptyOrNoBody },
  }, async (req, reply) => {
    const { p, agent } = await machineCommandContext(req, 'machines:manage', 'automationManage');
    const result = await createCommand({ agent, type: 'removeAutomation', payload: {}, idempotencyKey: idempotency(req), principal: p, request: req });
    return accepted(reply, result.row, result.existing);
  });

  app.post('/api/v1/machines/:machineId/automation/validate', {
    schema: { params: { type: 'object', required: ['machineId'], properties: { machineId: UUID } }, body: emptyOrNoBody },
  }, async (req, reply) => {
    const { p, agent } = await machineCommandContext(req, 'machines:read', 'automationManage');
    const result = await createCommand({ agent, type: 'validateAutomation', payload: {}, idempotencyKey: idempotency(req), principal: p, request: req });
    return accepted(reply, result.row, result.existing);
  });

  app.post('/api/v1/machines/:machineId/local-logs/list', {
    schema: { params: { type: 'object', required: ['machineId'], properties: { machineId: UUID } }, body: emptyOrNoBody },
  }, async (req, reply) => {
    const { p, agent } = await machineCommandContext(req, 'diagnostics:read', 'localLogs');
    const result = await createCommand({ agent, type: 'listLocalLogs', payload: {}, idempotencyKey: idempotency(req), principal: p, request: req });
    return accepted(reply, result.row, result.existing);
  });

  app.post('/api/v1/machines/:machineId/local-logs/read', {
    schema: {
      params: { type: 'object', required: ['machineId'], properties: { machineId: UUID } },
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['relativePaths'],
        properties: { relativePaths: { type: 'array', minItems: 1, maxItems: 30, items: { type: 'string', minLength: 1, maxLength: 260 } } },
      },
    },
  }, async (req, reply) => {
    const { p, agent } = await machineCommandContext(req, 'diagnostics:read', 'localLogs');
    const relativePaths = validateLocalLogPaths(req.body.relativePaths, 30);
    const result = await createCommand({ agent, type: 'readLocalLogs', payload: { relativePaths }, idempotencyKey: idempotency(req), principal: p, request: req });
    return accepted(reply, result.row, result.existing);
  });

  app.post('/api/v1/machines/:machineId/local-logs/delete', {
    schema: {
      params: { type: 'object', required: ['machineId'], properties: { machineId: UUID } },
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['relativePaths'],
        properties: { relativePaths: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'string', minLength: 1, maxLength: 260 } } },
      },
    },
  }, async (req, reply) => {
    const { p, agent } = await machineCommandContext(req, 'machines:manage', 'localLogs');
    const relativePaths = validateLocalLogPaths(req.body.relativePaths, 100);
    const result = await createCommand({ agent, type: 'deleteLocalLogs', payload: { relativePaths }, idempotencyKey: idempotency(req), principal: p, request: req });
    return accepted(reply, result.row, result.existing);
  });

  app.get('/api/v1/machines/:machineId/executions', {
    schema: { params: { type: 'object', required: ['machineId'], properties: { machineId: UUID } } },
  }, async (req) => {
    const p = await requirePrincipal(req, 'executions:read');
    const orgScope = await resolveOrganizationScope(p, null);
    const row = await machineById(req.params.machineId, orgScope);
    if (!row) throw new DomainError('MACHINE_NOT_FOUND', 'Máquina não encontrada.', 404);
    const rows = await many(
      `select e.id,e.job_id,e.machine_id,e.command_id,e.source,e.backup_type,e.status,
              e.started_at,e.completed_at,e.duration_seconds,e.exit_code,e.error_category,
              e.summary,e.raw_sanitized,
              (e.cli_output is not null and e.cli_output <> '') as has_cli_output,
              m.client_id,c.organization_id
         from ar_executions e
         join ar_machines m on m.id=e.machine_id
         join ar_clients c on c.id=m.client_id
        where e.machine_id=$1
        order by e.started_at desc
        limit 200`,
      [row.id]
    );
    return { items: rows.map(executionView) };
  });

  app.post('/api/v1/agents/enrollments', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['clientId'],
        properties: {
          organizationId: UUID,
          clientId: UUID,
          siteId: nullableUuid,
          label: nullable(200),
          ttlSeconds: { type: 'integer', minimum: 60, maximum: 86400 },
        },
      },
    },
  }, async (req, reply) => {
    const p = await requirePrincipal(req, 'agents:enroll');
    const org = await resolveOrganizationTarget(p, req.body.organizationId || null);
    const client = await clientById(req.body.clientId, [org]);
    if (!client) throw new DomainError('CLIENT_NOT_FOUND', 'Cliente não encontrado no escopo.', 404);
    if (client.organization_status !== 'active' || client.status !== 'active') {
      throw new DomainError('TENANT_INACTIVE', 'Organização ou cliente inativo.', 409);
    }
    const enrollment = await createEnrollment({
      organizationId: org,
      clientId: client.id,
      siteId: req.body.siteId || null,
      label: req.body.label ?? null,
      ttlSeconds: req.body.ttlSeconds,
      principal: p,
      request: req,
    });
    return reply.header('Cache-Control', 'no-store').code(201).send(enrollment);
  });

  app.post('/api/v1/agents/:agentId/revoke', {
    schema: {
      params: { type: 'object', required: ['agentId'], properties: { agentId: UUID } },
      body: emptyOrNoBody,
    },
  }, async (req) => {
    const p = await requirePrincipal(req, 'agents:revoke');
    const orgScope = await resolveOrganizationScope(p, null);
    return tx(async (c) => {
      const agentRes = await c.query(
        `select a.id,a.status,c.organization_id
         from ar_agents a join ar_machines m on m.id=a.machine_id join ar_clients c on c.id=m.client_id
         where a.id=$1 and ($2::uuid[] is null or c.organization_id = any($2::uuid[])) for update of a`,
        [req.params.agentId, orgScope]
      );
      const agent = agentRes.rows[0];
      if (!agent) throw new DomainError('AGENT_NOT_FOUND', 'Agente não encontrado.', 404);
      const r = await c.query(
        `update ar_agents set status='revoked',revoked_at=now(),updated_at=now() where id=$1 returning id,status,revoked_at`,
        [agent.id]
      );
      await c.query(
        `update ar_commands set status='cancelled',completed_at=now(),error_code='AGENT_REVOKED',error_summary='Agente revogado antes da conclusão.'
         where agent_id=$1 and status in ('queued','dispatched','accepted')`,
        [agent.id]
      );
      await writeAudit(c, { organizationId: agent.organization_id, principal: p, action: 'agent.revoke', resourceType: 'agent', resourceId: agent.id, request: req });
      await appendEvent(c, { organizationId: agent.organization_id, type: 'agent.revoked', aggregateType: 'agent', aggregateId: agent.id, payload: { agentId: agent.id } });
      return r.rows[0];
    });
  });

  app.post('/api/v1/agents/:agentId/inventory-refresh', {
    schema: {
      params: { type: 'object', required: ['agentId'], properties: { agentId: UUID } },
      body: emptyOrNoBody,
    },
  }, async (req, reply) => {
    const p = await requirePrincipal(req, 'jobs:execute');
    const orgScope = await resolveOrganizationScope(p, null);
    const agent = await agentById(req.params.agentId, orgScope);
    assertAgentActive(agent);
    requireCapability(agent, 'inventoryRefresh');
    const result = await createCommand({ agent, type: 'refreshInventory', payload: {}, idempotencyKey: idempotency(req), principal: p, request: req });
    return accepted(reply, result.row, result.existing);
  });

  app.post('/api/v1/agents/:agentId/diagnostics', {
    schema: {
      params: { type: 'object', required: ['agentId'], properties: { agentId: UUID } },
      body: {
        anyOf: [
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              includeLogs: { type: 'boolean' },
              reason: nullable(500),
            },
          },
          { type: 'null' },
        ],
      },
    },
  }, async (req, reply) => {
    const p = await requirePrincipal(req, 'diagnostics:request');
    const orgScope = await resolveOrganizationScope(p, null);
    const agent = await agentById(req.params.agentId, orgScope);
    assertAgentActive(agent);
    requireCapability(agent, 'diagnostics');
    const body: { includeLogs?: boolean; reason?: string } = req.body || {};
    const payload: { includeLogs?: boolean; reason?: string } = {};
    if (body.includeLogs !== undefined) payload.includeLogs = body.includeLogs;
    if (body.reason !== undefined) payload.reason = body.reason;
    const result = await createCommand({ agent, type: 'collectDiagnostics', payload, idempotencyKey: idempotency(req), principal: p, request: req });
    return accepted(reply, result.row, result.existing);
  });

  app.post('/api/v1/agents/:agentId/updates', {
    schema: {
      params: { type: 'object', required: ['agentId'], properties: { agentId: UUID } },
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['tag'],
        properties: {
          tag: { type: 'string', minLength: 5, maxLength: 64, pattern: '^v?\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?$' },
        },
      },
    },
  }, async (req, reply) => {
    const p = await requirePrincipal(req, 'agents:update');
    const orgScope = await resolveOrganizationScope(p, null);
    const agent = await agentById(req.params.agentId, orgScope);
    assertAgentActive(agent);
    requireCapability(agent, 'agentUpdate');
    const requestedTag = req.body.tag.trim();
    if (config.approvedAgentVersion) {
      const normalizedRequested = requestedTag.replace(/^v/i, '');
      const normalizedApproved = String(config.approvedAgentVersion).trim().replace(/^v/i, '');
      if (normalizedRequested !== normalizedApproved) {
        throw new DomainError('UNAPPROVED_AGENT_VERSION', 'Versão solicitada não corresponde à versão aprovada do agente.', 400);
      }
    }
    const result = await createCommand({ agent, type: 'updateAgent', payload: { tag: requestedTag }, idempotencyKey: idempotency(req), principal: p, request: req });
    return accepted(reply, result.row, result.existing);
  });

  app.get('/api/v1/jobs/:jobId', {
    schema: { params: { type: 'object', required: ['jobId'], properties: { jobId: UUID } } },
  }, async (req) => {
    const p = await requirePrincipal(req, 'jobs:read');
    const orgScope = await resolveOrganizationScope(p, null);
    const job = await jobById(req.params.jobId, orgScope);
    if (!job) throw new DomainError('JOB_NOT_FOUND', 'Job não encontrado.', 404);
    return job;
  });

  app.post('/api/v1/jobs/:jobId/executions', {
    schema: {
      params: { type: 'object', required: ['jobId'], properties: { jobId: UUID } },
      body: {
        anyOf: [
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              backupType: { type: 'string', enum: ['Default', 'Full', 'FullCopy', 'Diff', 'TranLog', 'TranLogCopy'] },
            },
          },
          { type: 'null' },
        ],
      },
    },
  }, async (req, reply) => {
    const p = await requirePrincipal(req, 'jobs:execute');
    const orgScope = await resolveOrganizationScope(p, null);
    const job = await jobById(req.params.jobId, orgScope);
    if (!job) throw new DomainError('JOB_NOT_FOUND', 'Job não encontrado.', 404);
    assertJobAvailable(job);
    const agent = await one(
      `select a.*,c.organization_id,c.status client_status,o.status organization_status
       from ar_agents a join ar_machines m on m.id=a.machine_id join ar_clients c on c.id=m.client_id join ar_organizations o on o.id=c.organization_id
       where a.machine_id=$1 order by a.created_at desc limit 1`,
      [job.machine_id]
    );
    if (!agent) throw new DomainError('AGENT_NOT_FOUND', 'Máquina sem agente ativo.', 409);
    assertAgentActive(agent);
    requireCapability(agent, 'jobRun');
    const backupType = req.body?.backupType || 'Default';
    const result = await createCommand({
      agent,
      jobId: job.id,
      type: 'executeJob',
      payload: { jobId: job.id, nativeJobId: job.native_job_id, jobName: job.name, backupType },
      idempotencyKey: idempotency(req),
      principal: p,
      request: req,
    });
    return accepted(reply, result.row, result.existing);
  });

  // Auth and tenant scope come before any lookup (API-05); the agent must be active and expose the capability.
  async function jobCommandContext(req, permission, cap, { jobId = null, machineId = null } = {}) {
    const p = await requirePrincipal(req, permission);
    const orgScope = await resolveOrganizationScope(p, null);
    let job = null;
    if (jobId) {
      job = await jobById(jobId, orgScope);
      if (!job) throw new DomainError('JOB_NOT_FOUND', 'Job não encontrado.', 404);
      if (cap !== 'jobLogs') assertJobAvailable(job);
      machineId = job.machine_id;
    }
    const machine = await machineById(machineId, orgScope);
    if (!machine) throw new DomainError('MACHINE_NOT_FOUND', 'Máquina não encontrada.', 404);
    const agent = machine.agent_id ? await agentById(machine.agent_id, orgScope) : null;
    if (!agent) throw new DomainError('AGENT_NOT_FOUND', 'Máquina sem agente ativo.', 409);
    assertAgentActive(agent);
    requireCapability(agent, cap);
    return { p, job, agent };
  }
  const jobParams = { type: 'object', required: ['jobId'], properties: { jobId: UUID } };
  const jobSpecBody = { type: 'object' };
  const jobRef = (job) => ({ jobId: job.id, nativeJobId: job.native_job_id, jobName: job.name });

  app.post('/api/v1/jobs', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['machineId', 'spec'], properties: { machineId: UUID, spec: jobSpecBody } } },
  }, async (req, reply) => {
    const { p, agent } = await jobCommandContext(req, 'jobs:create', 'jobCreate', { machineId: req.body.machineId });
    const spec = validateJobSpec(req.body.spec, { requireName: true });
    const result = await createCommand({ agent, type: 'createJob', payload: { spec }, idempotencyKey: idempotency(req), principal: p, request: req });
    return accepted(reply, result.row, result.existing);
  });

  app.patch('/api/v1/jobs/:jobId', {
    schema: { params: jobParams, body: { type: 'object', additionalProperties: false, required: ['spec'], properties: { spec: jobSpecBody } } },
  }, async (req, reply) => {
    const { p, job, agent } = await jobCommandContext(req, 'jobs:update', 'jobUpdate', { jobId: req.params.jobId });
    const spec = validateJobSpec(req.body.spec, { requireName: false, fallbackName: job.name });
    const result = await createCommand({ agent, jobId: job.id, type: 'updateJob', payload: { ...jobRef(job), spec }, idempotencyKey: idempotency(req), principal: p, request: req });
    return accepted(reply, result.row, result.existing);
  });

  app.delete('/api/v1/jobs/:jobId', {
    schema: { params: jobParams, body: emptyOrNoBody },
  }, async (req, reply) => {
    const { p, job, agent } = await jobCommandContext(req, 'jobs:delete', 'jobDelete', { jobId: req.params.jobId });
    const result = await createCommand({ agent, jobId: job.id, type: 'deleteJob', payload: jobRef(job), idempotencyKey: idempotency(req), principal: p, request: req });
    return accepted(reply, result.row, result.existing);
  });

  app.post('/api/v1/jobs/:jobId/config-fetch', {
    schema: { params: jobParams, body: emptyOrNoBody },
  }, async (req, reply) => {
    const { p, job, agent } = await jobCommandContext(req, 'jobs:read', 'jobConfigRead', { jobId: req.params.jobId });
    const result = await createCommand({ agent, jobId: job.id, type: 'getJobConfig', payload: jobRef(job), idempotencyKey: idempotency(req), principal: p, request: req });
    return accepted(reply, result.row, result.existing);
  });

  app.get('/api/v1/jobs/:jobId/logs', {
    schema: { params: jobParams },
  }, async (req) => {
    const p = await requirePrincipal(req, 'jobs:read');
    const orgScope = await resolveOrganizationScope(p, null);
    const job = await jobById(req.params.jobId, orgScope);
    if (!job) throw new DomainError('JOB_NOT_FOUND', 'Job não encontrado.', 404);
    const rows = await many(
      `select e.id,e.job_id,e.machine_id,e.command_id,e.source,e.backup_type,e.status,
              e.started_at,e.completed_at,e.duration_seconds,e.exit_code,e.error_category,
              e.summary,e.raw_sanitized,
              (e.cli_output is not null and e.cli_output <> '') as has_cli_output,
              m.client_id,c.organization_id
         from ar_executions e
         join ar_machines m on m.id=e.machine_id
         join ar_clients c on c.id=m.client_id
        where e.job_id=$1
        order by e.started_at desc
        limit 200`,
      [job.id]
    );
    return { ...jobRef(job), items: rows.map(executionView) };
  });

  app.post('/api/v1/jobs/:jobId/logs-fetch', {
    schema: {
      params: jobParams,
      body: {
        anyOf: [
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              limitRuns: { type: 'integer', minimum: 1, maximum: 30 },
              limitLogEntriesPerRun: { type: 'integer', minimum: 10, maximum: 200 },
            },
          },
          { type: 'null' },
        ],
      },
    },
  }, async (req, reply) => {
    const { p, job, agent } = await jobCommandContext(req, 'jobs:read', 'jobLogs', { jobId: req.params.jobId });
    const limitRuns = req.body?.limitRuns ?? 15;
    const limitLogEntriesPerRun = req.body?.limitLogEntriesPerRun ?? 100;
    const result = await createCommand({ agent, jobId: job.id, type: 'getJobLogs', payload: { ...jobRef(job), limitRuns, limitLogEntriesPerRun }, idempotencyKey: idempotency(req), principal: p, request: req });
    return accepted(reply, result.row, result.existing);
  });

  app.get('/api/v1/commands/:commandId', {
    schema: { params: { type: 'object', required: ['commandId'], properties: { commandId: UUID } } },
  }, async (req) => {
    const p = await requirePrincipal(req, 'executions:read');
    const orgScope = await resolveOrganizationScope(p, null);
    const row = await one(
      `select * from ar_commands where id=$1 and ($2::uuid[] is null or organization_id = any($2::uuid[]))`,
      [req.params.commandId, orgScope]
    );
    if (!row) throw new DomainError('COMMAND_NOT_FOUND', 'Comando não encontrado.', 404);
    return commandView(row);
  });

  app.get('/api/v1/commands/:commandId/diagnostic-download', {
    schema: { params: { type: 'object', required: ['commandId'], properties: { commandId: UUID } } },
  }, async (req, reply) => {
    const p = await requirePrincipal(req, 'diagnostics:read');
    const orgScope = await resolveOrganizationScope(p, null);
    const cmd = await one(
      `select id, organization_id, machine_id, type, status, result from ar_commands
       where id=$1 and ($2::uuid[] is null or organization_id = any($2::uuid[]))`,
      [req.params.commandId, orgScope]
    );
    if (!cmd) throw new DomainError('COMMAND_NOT_FOUND', 'Comando não encontrado.', 404);
    if (cmd.type !== 'collectDiagnostics') {
      throw new DomainError('NOT_DIAGNOSTIC_COMMAND', 'O comando informado não é uma coleta de diagnóstico.', 400);
    }
    const diag = await one(
      `select summary, payload from ar_diagnostics
       where command_id=$1 and ($2::uuid[] is null or organization_id = any($2::uuid[]))
       order by completed_at desc nulls last, created_at desc limit 1`,
      [cmd.id, orgScope]
    );
    const archiveBase64 = (typeof diag?.payload?.archiveBase64 === 'string' ? diag.payload.archiveBase64 : null)
      || (typeof cmd.result?.archiveBase64 === 'string' ? cmd.result.archiveBase64 : null);
    if (!archiveBase64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(archiveBase64)) {
      throw new DomainError('DIAGNOSTIC_ARCHIVE_UNAVAILABLE', 'O pacote ZIP de diagnóstico ainda não está disponível ou excedeu o limite de transferência.', 404);
    }
    const rawName = String(diag?.payload?.filename || diag?.summary?.filename || diag?.summary?.path || cmd.result?.filename || cmd.result?.path || `diagnostico-${cmd.id}.zip`);
    const safeName = rawName.replace(/[^A-Za-z0-9._-]/g, '_').replace(/\.zip$/i, '') + '.zip';
    const bytes = Buffer.from(archiveBase64, 'base64');
    return reply
      .header('Content-Type', 'application/zip')
      .header('Content-Disposition', `attachment; filename="${safeName}"`)
      .header('Cache-Control', 'no-store')
      .send(bytes);
  });

  app.post('/api/v1/commands/:commandId/cancel', {
    schema: {
      params: { type: 'object', required: ['commandId'], properties: { commandId: UUID } },
      body: emptyOrNoBody,
    },
  }, async (req, reply) => {
    const p = await requirePrincipal(req, 'executions:cancel');
    const orgScope = await resolveOrganizationScope(p, null);
    const row = await one(
      `select * from ar_commands where id=$1 and ($2::uuid[] is null or organization_id = any($2::uuid[]))`,
      [req.params.commandId, orgScope]
    );
    if (!row) throw new DomainError('COMMAND_NOT_FOUND', 'Comando não encontrado.', 404);
    if (!['queued', 'dispatched', 'accepted', 'running'].includes(row.status)) {
      throw new DomainError('COMMAND_ALREADY_TERMINAL', 'Comando já está em estado terminal.', 409);
    }
    const agent = await agentById(row.agent_id, orgScope);
    assertAgentActive(agent);
    requireCapability(agent, 'commandCancel');
    const result = await createCommand({ agent, type: 'cancel', payload: { targetCommandId: row.id }, idempotencyKey: idempotency(req), principal: p, request: req });
    return accepted(reply, result.row, result.existing);
  });

  app.get('/api/v1/executions/:executionId', {
    schema: { params: { type: 'object', additionalProperties: false, required: ['executionId'], properties: { executionId: UUID } } },
  }, async (req) => {
    const p = await requirePrincipal(req, 'executions:read');
    const orgScope = await resolveOrganizationScope(p, null);
    const row = await one(
      `select e.id,e.job_id,e.machine_id,e.command_id,e.source,e.backup_type,e.status,
              e.started_at,e.completed_at,e.duration_seconds,e.exit_code,e.error_category,
              e.summary,e.raw_sanitized,
              (e.cli_output is not null and e.cli_output <> '') as has_cli_output,
              m.client_id,c.organization_id
         from ar_executions e
         join ar_machines m on m.id=e.machine_id
         join ar_clients c on c.id=m.client_id
        where e.id=$1 and ($2::uuid[] is null or c.organization_id = any($2::uuid[]))`,
      [req.params.executionId, orgScope]
    );
    if (!row) throw new DomainError('EXECUTION_NOT_FOUND', 'Execução não encontrada.', 404);
    return executionView(row);
  });

  app.get('/api/v1/executions/:executionId/log', {
    schema: { params: { type: 'object', additionalProperties: false, required: ['executionId'], properties: { executionId: UUID } } },
  }, async (req) => {
    const p = await requirePrincipal(req, 'executions:read');
    const orgScope = await resolveOrganizationScope(p, null);
    const row = await one(
      `select e.id,e.job_id,e.machine_id,e.command_id,e.source,e.backup_type,e.status,
              e.started_at,e.completed_at,e.duration_seconds,e.exit_code,e.error_category,
              e.summary,e.cli_output,m.client_id,c.organization_id
         from ar_executions e
         join ar_machines m on m.id=e.machine_id
         join ar_clients c on c.id=m.client_id
        where e.id=$1 and ($2::uuid[] is null or c.organization_id = any($2::uuid[]))`,
      [req.params.executionId, orgScope]
    );
    if (!row) throw new DomainError('EXECUTION_NOT_FOUND', 'Execução não encontrada.', 404);
    return executionLogView(row);
  });

  app.post('/api/v1/executions/delete', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['executionIds'],
        properties: {
          executionIds: {
            type: 'array',
            minItems: 1,
            maxItems: 200,
            uniqueItems: true,
            items: UUID,
          },
        },
      },
    },
  }, async (req) => {
    const p = await requirePrincipal(req, 'executions:delete');
    const orgScope = await resolveOrganizationScope(p, null);
    const executionIds = req.body.executionIds;
    const deletedRows = await tx(async (client) => {
      const { rows } = await client.query(
        `delete from ar_executions e
          using ar_machines m, ar_clients c
          where e.machine_id = m.id
            and c.id = m.client_id
            and e.id = any($1::uuid[])
            and e.source = 'remote'
            and ($2::uuid[] is null or c.organization_id = any($2::uuid[]))
          returning e.id, c.organization_id`,
        [executionIds, orgScope]
      );
      if (rows.length > 0) {
        const byOrg = new Map();
        for (const r of rows) {
          const oid = r.organization_id || null;
          if (!byOrg.has(oid)) byOrg.set(oid, []);
          byOrg.get(oid).push(r.id);
        }
        for (const [oid, ids] of byOrg.entries()) {
          await writeAudit(client, {
            organizationId: oid,
            principal: p,
            action: 'executions.deleted',
            resourceType: 'execution',
            summary: { count: ids.length, executionIds: ids.slice(0, 50) },
            request: req,
          });
        }
      }
      return rows;
    });
    const deletedIds = deletedRows.map((r) => r.id);
    return { deletedCount: deletedIds.length, deletedIds };
  });

  app.get('/api/v1/webhooks', {
    schema: {
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: { organizationId: UUID },
      },
    },
  }, async (req) => {
    const p = await requirePrincipal(req, 'webhooks:read');
    const org = await resolveOrganizationScope(p, req.query?.organizationId || null);
    return {
      items: await many(
        `select id,organization_id,name,url,event_types,enabled,created_at,updated_at
         from ar_webhook_endpoints where ($1::uuid[] is null or organization_id = any($1::uuid[])) order by name`,
        [org]
      ),
    };
  });

  app.post('/api/v1/webhooks', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['organizationId', 'name', 'url'],
        properties: {
          organizationId: UUID,
          name: { type: 'string', minLength: 1, maxLength: 200 },
          url: { type: 'string', minLength: 8, maxLength: 2048 },
          eventTypes: { type: 'array', maxItems: 100, items: { type: 'string', minLength: 1, maxLength: 100 } },
        },
      },
    },
  }, async (req, reply) => {
    const p = await requirePrincipal(req, 'webhooks:manage', req.body.organizationId);
    const org = await organizationById(req.body.organizationId);
    if (!org) throw new DomainError('ORGANIZATION_NOT_FOUND', 'Organização não encontrada.', 404);
    if (org.status !== 'active') throw new DomainError('TENANT_INACTIVE', 'Organização inativa.', 409);
    const cleanName = req.body.name.trim();
    if (!cleanName) throw new DomainError('INVALID_NAME', 'Informe um nome válido para o webhook.', 400);
    await validateWebhookUrl(req.body.url);
    const secret = randomToken(32);
    const eventTypes = req.body.eventTypes || [];
    const row = await tx(async (c) => {
      const r = await c.query(
        `insert into ar_webhook_endpoints(organization_id,name,url,event_types,secret_encrypted)
         values($1,$2,$3,$4,$5) returning id,organization_id,name,url,event_types,enabled,created_at`,
        [req.body.organizationId, cleanName, req.body.url, eventTypes, encryptSecret(secret)]
      );
      await writeAudit(c, {
        organizationId: req.body.organizationId,
        principal: p,
        action: 'webhook.create',
        resourceType: 'webhook',
        resourceId: r.rows[0].id,
        request: req,
        summary: { url: req.body.url, eventTypes },
      });
      return r.rows[0];
    });
    return reply.header('Cache-Control', 'no-store').code(201).send({ ...row, secret });
  });

  app.delete('/api/v1/webhooks/:id', {
    schema: { params: { type: 'object', required: ['id'], properties: { id: UUID } } },
  }, async (req, reply) => {
    const p = await requirePrincipal(req, 'webhooks:manage');
    const orgScope = await resolveOrganizationScope(p, null);
    await tx(async (c) => {
      const res = await c.query(
        `delete from ar_webhook_endpoints where id=$1 and ($2::uuid[] is null or organization_id = any($2::uuid[])) returning id,organization_id`,
        [req.params.id, orgScope]
      );
      const row = res.rows[0];
      if (!row) throw new DomainError('WEBHOOK_NOT_FOUND', 'Webhook não encontrado.', 404);
      await writeAudit(c, { organizationId: row.organization_id, principal: p, action: 'webhook.delete', resourceType: 'webhook', resourceId: row.id, request: req });
    });
    return reply.code(204).send();
  });

  app.get('/api/v1/integrations/api-keys', {
    schema: {
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: {
          organizationId: UUID,
          limit: { type: 'integer', minimum: 1, maximum: 500 },
          offset: { type: 'integer', minimum: 0 },
        },
      },
    },
  }, async (req) => {
    const p = await requirePrincipal(req, 'integrations:manage');
    if (p.authMethod !== 'session') throw new DomainError('SESSION_REQUIRED', 'Gerenciamento de credenciais exige sessão de usuário.', 403);
    const orgId = await resolveOrganizationTarget(p, req.query?.organizationId || null);
    const org = await organizationById(orgId);
    if (!org) throw new DomainError('ORGANIZATION_NOT_FOUND', 'Organização não encontrada.', 404);
    if (!org.auth_organization_id) throw new DomainError('AUTH_ORGANIZATION_NOT_LINKED', 'Organização sem vínculo com o provedor de identidade.', 409);

    const limit = req.query?.limit ?? 100;
    const offset = req.query?.offset ?? 0;
    const rows = await many(
      `select id,name,prefix,start,enabled,permissions,metadata,"createdAt","expiresAt","lastRequest",
              count(*) over()::int as total_count
       from apikey
       where "referenceId"=$1 and "configId"='integration'
       order by "createdAt" desc, id asc
       limit $2 offset $3`,
      [org.auth_organization_id, limit, offset]
    );
    const total = rows[0]?.total_count ?? (offset === 0 ? 0 : Number((await one(
      `select count(*)::int as total_count from apikey where "referenceId"=$1 and "configId"='integration'`,
      [org.auth_organization_id]
    ))?.total_count || 0));

    return {
      items: rows.map((key) => ({
        id: key.id,
        name: key.name,
        prefix: key.prefix,
        start: key.start,
        enabled: key.enabled,
        permissions: parseJsonColumn(key.permissions, {}),
        metadata: parseJsonColumn(key.metadata, {}),
        createdAt: key.createdAt,
        expiresAt: key.expiresAt,
        lastRequest: key.lastRequest,
      })),
      total,
    };
  });

  app.post('/api/v1/integrations/api-keys', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['organizationId', 'name'],
        properties: {
          organizationId: UUID,
          name: { type: 'string', minLength: 1, maxLength: 100 },
          purpose: { type: 'string', minLength: 1, maxLength: 100 },
          expiresIn: { type: 'integer', minimum: 60, maximum: 31536000 },
          permissions: apiKeyPermissionsSchema,
        },
      },
    },
  }, async (req, reply) => {
    const p = await requirePrincipal(req, 'integrations:manage', req.body.organizationId);
    if (p.authMethod !== 'session' || !p.userId) {
      throw new DomainError('SESSION_REQUIRED', 'Criação de credenciais exige sessão de usuário.', 403);
    }
    const orgId = await resolveOrganizationTarget(p, req.body.organizationId);
    const org = await organizationById(orgId);
    if (!org) throw new DomainError('ORGANIZATION_NOT_FOUND', 'Organização não encontrada.', 404);
    if (org.status !== 'active') throw new DomainError('TENANT_INACTIVE', 'Organização inativa.', 409);
    if (!org.auth_organization_id) {
      throw new DomainError('AUTH_ORGANIZATION_NOT_LINKED', 'Organização sem vínculo com o provedor de identidade.', 409);
    }

    const cleanName = req.body.name.trim();
    if (!cleanName) throw new DomainError('INVALID_NAME', 'Informe um nome válido para a credencial.', 400);

    const permissions = req.body.permissions || { clients: ['read'], machines: ['read'], jobs: ['read'], executions: ['read'] };
    for (const [resource, actions] of Object.entries(permissions)) {
      const allowedActions = ALLOWED_API_KEY_PERMISSIONS[resource];
      if (!allowedActions || !Array.isArray(actions) || actions.length === 0) {
        throw new DomainError('INVALID_PERMISSIONS', `Recurso ou ações inválidas em permissions: ${resource}`, 400);
      }
      for (const action of actions) {
        if (!allowedActions.includes(action)) {
          throw new DomainError('INVALID_PERMISSIONS', `Ação não permitida em permissions: ${resource}:${action}`, 400);
        }
        const perm = `${resource}:${action}`;
        if (perm === 'integrations:manage' || !hasPermission(p.role, perm)) {
          throw new DomainError('FORBIDDEN_SCOPE', `Seu perfil não pode emitir a permissão ${perm} para uma chave de API.`, 403);
        }
      }
    }

    const keyBody = {
      configId: 'integration',
      name: cleanName,
      organizationId: org.auth_organization_id,
      userId: p.userId,
      prefix: 'ar_',
      metadata: { organizationId: orgId, purpose: String(req.body.purpose || 'integration').trim().slice(0, 100) },
      permissions,
    };
    if (req.body.expiresIn !== undefined) (keyBody as typeof keyBody & { expiresIn?: number }).expiresIn = req.body.expiresIn;

    const result = await auth.api.createApiKey({ body: keyBody });
    try {
      await tx(async (c) =>
        writeAudit(c, {
          organizationId: orgId,
          principal: p,
          action: 'integration.api_key.create',
          resourceType: 'api_key',
          resourceId: result.id,
          request: req,
          summary: { name: result.name, permissions },
        })
      );
    } catch (auditError) {
      await pool.query(`delete from apikey where id=$1 and "referenceId"=$2 and "configId"='integration'`, [result.id, org.auth_organization_id]).catch(() => {});
      throw auditError;
    }

    return reply.header('Cache-Control', 'no-store').code(201).send({
      id: result.id,
      name: result.name,
      key: result.key,
      prefix: result.prefix,
      start: result.start,
      permissions: result.permissions,
      createdAt: result.createdAt,
      expiresAt: result.expiresAt,
    });
  });

  app.delete('/api/v1/integrations/api-keys/:id', {
    schema: {
      params: { type: 'object', required: ['id'], properties: { id: authKeyId } },
      querystring: { type: 'object', additionalProperties: false, required: ['organizationId'], properties: { organizationId: UUID } },
    },
  }, async (req, reply) => {
    const p = await requirePrincipal(req, 'integrations:manage');
    if (p.authMethod !== 'session') throw new DomainError('SESSION_REQUIRED', 'Revogação de credenciais exige sessão de usuário.', 403);
    const orgId = await resolveOrganizationTarget(p, req.query.organizationId);
    const org = await organizationById(orgId);
    if (!org) throw new DomainError('ORGANIZATION_NOT_FOUND', 'Organização não encontrada.', 404);
    if (!org.auth_organization_id) throw new DomainError('AUTH_ORGANIZATION_NOT_LINKED', 'Organização sem vínculo com o provedor de identidade.', 409);

    await tx(async (c) => {
      const deleted = await c.query(
        `delete from apikey where id=$1 and "referenceId"=$2 and "configId"='integration' returning id`,
        [req.params.id, org.auth_organization_id]
      );
      if (!deleted.rowCount) {
        throw new DomainError('API_KEY_NOT_FOUND', 'Credencial não encontrada no escopo.', 404);
      }
      await writeAudit(c, {
        organizationId: orgId,
        principal: p,
        action: 'integration.api_key.delete',
        resourceType: 'api_key',
        resourceId: req.params.id,
        request: req,
      });
    });
    return reply.code(204).send();
  });

  app.post('/api/v1/realtime/token', async (req, reply) => {
    const p = await requirePrincipal(req, 'clients:read');
    const organizationIds = await resolveOrganizationScope(p, null);
    reply.header('Cache-Control', 'no-store');
    return {
      token: signCompactToken(
        { kind: 'ui', actorId: p.actorId, tenantId: p.tenantId || null, organizationIds, role: p.role, scope: 'company' },
        config.realtimeSigningSecret,
        120
      ),
      expiresIn: 120,
      url: config.publicWsUrl.replace(/\/ws\/agent$/, '/ws/ui'),
    };
  });
}
