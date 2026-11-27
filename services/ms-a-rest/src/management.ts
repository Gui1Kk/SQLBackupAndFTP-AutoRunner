import { defaultKeyHasher } from '@better-auth/api-key';
import { requirePrincipal, resolveOrganizationScope, resolveOrganizationTarget } from '../../shared/src/authz.ts';
import { tx } from '../../shared/src/db.ts';
import { DomainError } from '../../shared/src/problem.ts';
import { encryptSecret, randomToken } from '../../shared/src/crypto.ts';
import { writeAudit } from '../../shared/src/audit.ts';
import { appendEvent } from '../../shared/src/events.ts';

const uuid = { type: 'string', format: 'uuid' };
const name = { type: 'string', minLength: 2, maxLength: 200 };
const shortName = { type: 'string', minLength: 1, maxLength: 100 };
const nullable = (maxLength) => ({ anyOf: [{ type: 'string', maxLength }, { type: 'null' }] });
const params = (id: Record<string, unknown> = uuid) => ({ type: 'object', required: ['id'], properties: { id } });
const body = (properties, required = []) => ({
  type: 'object', minProperties: 1, additionalProperties: false, properties, required,
});
const authKeyId = { type: 'string', minLength: 1, maxLength: 200 };
const integrationScope = {
  type: 'object', required: ['organizationId'], properties: { organizationId: uuid },
};

function trimmedName(value) {
  const trimmed = value.trim();
  if (!trimmed) throw new DomainError('INVALID_NAME', 'Informe um nome válido.', 400);
  return trimmed;
}

async function find(client, sql, values, code, message) {
  const { rows: [row] } = await client.query(sql, values);
  if (!row) throw new DomainError(code, message, 404);
  return row;
}

async function audit(client, request, principal, organizationId, type, action, row, summary = {}) {
  await writeAudit(client, {
    organizationId, principal, request, action: type + '.' + action,
    resourceType: type, resourceId: row.id, summary,
  });
}

async function changeEntity(client, request, principal, organizationId, type, action, row) {
  await audit(client, request, principal, organizationId, type, action === 'updated' ? 'update' : 'delete', row);
  await appendEvent(client, { organizationId, type: type + '.' + action, aggregateType: type, aggregateId: row.id });
}

async function organizationEdit(req, remove) {
  const principal = await requirePrincipal(req, 'clients:manage', req.params.id);
  if (principal.role !== 'support_admin' || principal.authMethod !== 'session')
    throw new DomainError('FORBIDDEN_SCOPE', 'Somente o administrador da empresa gerencia organizações.', 403);
  return tx(async (client) => {
    const org = await find(client, 'select * from ar_organizations where id=$1 for update',
      [req.params.id], 'ORGANIZATION_NOT_FOUND', 'Organização não encontrada.');
    if (remove) {
      const dependents = await client.query('select 1 from ar_clients where organization_id=$1 limit 1', [org.id]);
      if (dependents.rowCount) throw new DomainError('ORGANIZATION_HAS_CLIENTS', 'Exclua primeiro os clientes desta organização.', 409);
      if (org.auth_organization_id) {
        await client.query('delete from apikey where "referenceId"=$1 and "configId"=$2', [org.auth_organization_id, 'integration']);
        await client.query('update "session" set "activeOrganizationId"=null where "activeOrganizationId"=$1', [org.auth_organization_id]);
        await client.query('delete from "organization" where id=$1', [org.auth_organization_id]);
      }
      await client.query('delete from ar_organizations where id=$1', [org.id]);
      await changeEntity(client, req, principal, null, 'organization', 'deleted', org);
      return;
    }
    const orgName = req.body.name === undefined ? null : trimmedName(req.body.name);
    if (orgName && org.auth_organization_id)
      await client.query('update "organization" set name=$2 where id=$1', [org.auth_organization_id, orgName]);
    const { rows: [updated] } = await client.query(
      'update ar_organizations set name=coalesce($2,name),status=coalesce($3,status),updated_at=now() where id=$1 returning *',
      [org.id, orgName, req.body.status ?? null],
    );
    await changeEntity(client, req, principal, org.id, 'organization', 'updated', updated);
    return updated;
  });
}

async function clientEdit(req, remove) {
  const principal = await requirePrincipal(req, 'clients:manage');
  const orgScope = await resolveOrganizationScope(principal, null);
  return tx(async (client) => {
    const row = await find(
      client,
      'select * from ar_clients where id=$1 and ($2::uuid[] is null or organization_id = any($2::uuid[])) for update',
      [req.params.id, orgScope],
      'CLIENT_NOT_FOUND',
      'Cliente não encontrado.'
    );
    if (remove) {
      const dependents = await client.query('select 1 from ar_machines where client_id=$1 limit 1', [row.id]);
      if (dependents.rowCount) throw new DomainError('CLIENT_HAS_MACHINES', 'Exclua primeiro as máquinas deste cliente.', 409);
      await client.query('delete from ar_clients where id=$1', [row.id]);
      await changeEntity(client, req, principal, row.organization_id, 'client', 'deleted', row);
      return;
    }
    const { name: newName, status, code } = req.body;
    const { rows: [updated] } = await client.query(
      'update ar_clients set name=coalesce($2,name),code=case when $3 then $4 else code end,status=coalesce($5,status),updated_at=now() where id=$1 returning *',
      [row.id, newName === undefined ? null : trimmedName(newName), code !== undefined, code?.trim() || null, status ?? null],
    );
    await changeEntity(client, req, principal, row.organization_id, 'client', 'updated', updated);
    return updated;
  });
}

async function machineEdit(req, remove) {
  const principal = await requirePrincipal(req, 'machines:manage');
  const orgScope = await resolveOrganizationScope(principal, null);
  return tx(async (client) => {
    const row = await find(
      client,
      'select m.*, c.organization_id from ar_machines m join ar_clients c on c.id=m.client_id where m.id=$1 and ($2::uuid[] is null or c.organization_id = any($2::uuid[])) for update of m',
      [req.params.id, orgScope],
      'MACHINE_NOT_FOUND',
      'Máquina não encontrada.'
    );
    if (remove) {
      const { rows: agents } = await client.query('select id from ar_agents where machine_id=$1', [row.id]);
      await client.query('delete from ar_machines where id=$1', [row.id]);
      for (const agent of agents) {
        await appendEvent(client, {
          organizationId: row.organization_id, type: 'agent.revoked',
          aggregateType: 'agent', aggregateId: agent.id, payload: { agentId: agent.id, machineId: row.id },
        });
      }
      await changeEntity(client, req, principal, row.organization_id, 'machine', 'deleted', row);
      return;
    }
    const { displayName, hostname } = req.body;
    const { rows: [updated] } = await client.query(
      `update ar_machines set display_name=coalesce($2,display_name),hostname=case when $3 then $4 else hostname end,
       metadata=metadata
         || case when $2::text is not null and display_name<>$2 then '{"panelDisplayName":true}'::jsonb else '{}'::jsonb end
         || case when $3 and hostname is distinct from $4 then '{"panelHostname":true}'::jsonb else '{}'::jsonb end,
       updated_at=now() where id=$1 returning *`,
      [row.id, displayName === undefined ? null : trimmedName(displayName), hostname !== undefined, hostname?.trim() || null],
    );
    await changeEntity(client, req, principal, row.organization_id, 'machine', 'updated', updated);
    return updated;
  });
}

async function webhookEdit(req, rotate, reply) {
  const principal = await requirePrincipal(req, 'webhooks:manage');
  const orgScope = await resolveOrganizationScope(principal, null);
  const secret = rotate ? randomToken(32) : null;
  const updated = await tx(async (client) => {
    const row = await find(
      client,
      'select id, organization_id from ar_webhook_endpoints where id=$1 and ($2::uuid[] is null or organization_id = any($2::uuid[])) for update',
      [req.params.id, orgScope],
      'WEBHOOK_NOT_FOUND',
      'Webhook não encontrado.'
    );
    const { rows: [result] } = await client.query(
      `update ar_webhook_endpoints set name=coalesce($2,name),secret_encrypted=coalesce($3,secret_encrypted),updated_at=now()
       where id=$1 returning id,organization_id,name,url,event_types,enabled,created_at,updated_at`,
      [row.id, rotate ? null : trimmedName(req.body.name), rotate ? encryptSecret(secret) : null],
    );
    await audit(client, req, principal, row.organization_id, 'webhook', rotate ? 'renew' : 'update', row);
    return result;
  });
  if (rotate) reply.header('Cache-Control', 'no-store');
  return rotate ? { ...updated, secret } : updated;
}

async function apiKeyEdit(req, reply, action) {
  const principal = await requirePrincipal(req, 'integrations:manage');
  if (principal.authMethod !== 'session')
    throw new DomainError('SESSION_REQUIRED', 'Gerenciamento de credenciais exige sessão de usuário.', 403);
  const organizationId = await resolveOrganizationTarget(principal, req.query.organizationId);
  const rotate = action === 'renew';
  const key = rotate ? 'ar_' + randomToken(48) : null;
  const hash = rotate ? await defaultKeyHasher(key) : null;
  const updated = await tx(async (client) => {
    const org = await find(client, 'select * from ar_organizations where id=$1 for key share',
      [organizationId], 'ORGANIZATION_NOT_FOUND', 'Organização não encontrada.');
    const scope = [req.params.id, org.auth_organization_id, 'integration'];
    const row = await find(client, `select id,enabled,"expiresAt" from apikey
      where id=$1 and "referenceId"=$2 and "configId"=$3 for update`,
      scope, 'API_KEY_NOT_FOUND', 'Chave de API não encontrada nesta organização.');
    if (rotate && (!row.enabled || (row.expiresAt && new Date(row.expiresAt) <= new Date())))
      throw new DomainError('API_KEY_INACTIVE', 'Crie uma nova chave para substituir uma chave revogada ou expirada.', 409);
    const { rows: [result] } = await client.query(
      `update apikey set name=coalesce($2,name),enabled=coalesce($3,enabled),
       key=coalesce($4,key),start=coalesce($5,start),"updatedAt"=now()
       where id=$1 returning id,name,enabled,prefix,start,"expiresAt"`,
      [row.id, action === 'update' ? trimmedName(req.body.name) : null,
        action === 'revoke' ? false : null, hash, key?.slice(0, 6) ?? null],
    );
    await audit(client, req, principal, organizationId, 'integration.api_key', action, row);
    return result;
  });
  if (rotate) reply.header('Cache-Control', 'no-store');
  return rotate ? { ...updated, key } : updated;
}

export function registerManagementRoutes(app) {
  const entityParams = params();
  app.patch('/api/v1/organizations/:id', { schema: { params: entityParams, body: body({
    name, status: { enum: ['active', 'suspended', 'archived'] },
  }) } }, (req) => organizationEdit(req, false));
  app.delete('/api/v1/organizations/:id', { schema: { params: entityParams } }, async (req, reply) => {
    await organizationEdit(req, true);
    return reply.code(204).send();
  });
  app.patch('/api/v1/clients/:id', { schema: { params: entityParams, body: body({
    name, code: nullable(100), status: { enum: ['active', 'inactive', 'archived'] },
  }) } }, (req) => clientEdit(req, false));
  app.delete('/api/v1/clients/:id', { schema: { params: entityParams } }, async (req, reply) => {
    await clientEdit(req, true);
    return reply.code(204).send();
  });
  app.patch('/api/v1/machines/:id', { schema: { params: entityParams, body: body({
    displayName: name, hostname: nullable(253),
  }) } }, (req) => machineEdit(req, false));
  app.delete('/api/v1/machines/:id', { schema: { params: entityParams } }, async (req, reply) => {
    await machineEdit(req, true);
    return reply.code(204).send();
  });
  const rename = body({ name: shortName }, ['name']);
  app.patch('/api/v1/webhooks/:id', { schema: { params: entityParams, body: rename } },
    (req, reply) => webhookEdit(req, false, reply));
  app.post('/api/v1/webhooks/:id/renew', { schema: { params: entityParams } },
    (req, reply) => webhookEdit(req, true, reply));
  const keySchema = { params: params(authKeyId), querystring: integrationScope };
  app.patch('/api/v1/integrations/api-keys/:id', { schema: { ...keySchema, body: rename } },
    (req, reply) => apiKeyEdit(req, reply, 'update'));
  app.post('/api/v1/integrations/api-keys/:id/renew', { schema: keySchema },
    (req, reply) => apiKeyEdit(req, reply, 'renew'));
  app.post('/api/v1/integrations/api-keys/:id/revoke', { schema: keySchema },
    (req, reply) => apiKeyEdit(req, reply, 'revoke'));
}
