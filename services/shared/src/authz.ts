import { auth } from '../../ms-a-rest/src/auth.ts';
import { fromNodeHeaders } from 'better-auth/node';
import { one } from './db.ts';
import { DomainError } from './problem.ts';
import { accountAccessBlock, revokeUserSessions } from './account-access.ts';
import { isPlatformOwnerEmail } from './platform-owner.ts';


function headerValue(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name) ?? headers.get(name.toLowerCase()) ?? null;
  const value = headers[name.toLowerCase()] ?? headers[name] ?? null;
  return Array.isArray(value) ? value[0] : value;
}

function hasHeader(headers, name) {
  if (!headers) return false;
  if (typeof headers.has === 'function') return headers.has(name) || headers.has(name.toLowerCase());
  return Object.prototype.hasOwnProperty.call(headers, name.toLowerCase()) || Object.prototype.hasOwnProperty.call(headers, name);
}

function betterAuthHeaders(headers) {
  if (headers && typeof headers.get === 'function') return headers;
  return fromNodeHeaders(headers || {});
}

export const ROLE_PERMISSIONS = Object.freeze({
  platform_owner: ['*'],
  support_admin: [
    'clients:read','clients:manage','machines:read','machines:manage','agents:read','agents:enroll','agents:revoke','agents:update','agents:refresh',
    'jobs:read','jobs:execute','jobs:create','jobs:update','jobs:delete','executions:read','executions:cancel','executions:delete','diagnostics:read','diagnostics:request',
    'webhooks:read','webhooks:manage','audit:read','integrations:manage','users:manage'
  ],
  support_operator: ['clients:read','machines:read','agents:read','agents:refresh','jobs:read','jobs:execute','executions:read','diagnostics:read','diagnostics:request'],
  viewer: ['clients:read','machines:read','agents:read','jobs:read','executions:read'],
  auditor: ['clients:read','machines:read','agents:read','jobs:read','executions:read','audit:read'],
});

export const ALLOWED_API_KEY_PERMISSIONS = Object.freeze({
  clients: ['read', 'manage'],
  machines: ['read', 'manage'],
  agents: ['read', 'enroll', 'revoke', 'update', 'refresh'],
  jobs: ['read', 'execute', 'create', 'update', 'delete'],
  executions: ['read', 'cancel', 'delete'],
  diagnostics: ['read', 'request'],
  webhooks: ['read', 'manage'],
  audit: ['read'],
});

export function hasPermission(role, permission) {
  if (!role || typeof permission !== 'string') return false;
  const list = ROLE_PERMISSIONS[role] || [];
  return list.includes('*') || list.includes(permission);
}

async function authFromApiKey(key) {
  if (typeof key !== 'string' || !key.trim()) return null;
  const verified = await auth.api.verifyApiKey({ body: { configId: 'integration', key: key.trim() } });
  if (!verified?.valid || !verified.key) return null;
  const metadata = verified.key.metadata && typeof verified.key.metadata === 'object' ? verified.key.metadata : {};
  // Keys stop working when their company is deactivated or its access date has passed.
  const mapped = verified.key.referenceId
    ? await one(
      `select o.id, o.status, o.tenant_id from ar_organizations o join ar_tenants t on t.id=o.tenant_id
        where o.auth_organization_id=$1 and t.status='active' and (t.access_expires_at is null or t.access_expires_at>now())
        limit 1`,
      [verified.key.referenceId])
    : null;
  if (!mapped || mapped.status !== 'active' || (metadata.organizationId && metadata.organizationId !== mapped.id)) return null;
  const organizationId = mapped.id;
  return {
    actorType: 'integration',
    actorId: verified.key.id,
    userId: null,
    tenantId: mapped.tenant_id,
    organizationIds: [organizationId],
    organizationId,
    role: 'integration',
    permissions: verified.key.permissions || metadata.permissions || {},
    authMethod: 'api_key',
  };
}

export function apiKeyHasPermission(principal, permission) {
  if (typeof permission !== 'string' || !permission.includes(':')) return false;
  if (permission === 'integrations:manage') return false;
  const [resource, action] = permission.split(':');
  const permissions = principal?.permissions;
  if (!permissions || typeof permissions !== 'object' || Array.isArray(permissions)) return false;
  const actions = permissions[resource];
  if (!Array.isArray(actions)) return false;
  if (actions.includes('*') || action === '*') return false;
  return actions.includes(action);
}

// Sessions opened before a deactivation or expiry are dropped on their next request.
export async function assertAccountAccess(userId) {
  const block = await accountAccessBlock(userId);
  if (!block) return;
  await revokeUserSessions(userId);
  throw new DomainError(block.code, block.message, 401);
}

export async function getPrincipal(request) {
  if (hasHeader(request.headers, 'x-api-key')) {
    const rawKey = headerValue(request.headers, 'x-api-key');
    try {
      return await authFromApiKey(rawKey);
    } catch {
      return null;
    }
  }

  const session = await auth.api.getSession({ headers: betterAuthHeaders(request.headers) });
  if (!session?.user) return null;
  await assertAccountAccess(session.user.id);
  const base = { actorType: 'user', actorId: session.user.id, userId: session.user.id, email: session.user.email, authMethod: 'session' };
  // platform_owner comes only from the pinned owner e-mail. The owner belongs to no company, so the
  // data scope is empty: customers' organizations are never visible from the owner's account.
  if (isPlatformOwnerEmail(session.user.email)) {
    return { ...base, role: 'platform_owner', tenantId: null, organizationIds: [], organizationId: null };
  }
  const member = await one(
    `select m.role, m.tenant_id,
            coalesce(array_agg(o.id order by o.name) filter (where o.id is not null), '{}') as organization_ids
       from ar_tenant_members m
       left join ar_organizations o on o.tenant_id=m.tenant_id
      where m.user_id=$1
      group by m.role, m.tenant_id`,
    [session.user.id]
  );
  const organizationIds = member ? member.organization_ids.map(String) : [];
  return {
    ...base,
    role: member?.role || null,
    tenantId: member?.tenant_id || null,
    organizationIds,
    organizationId: organizationIds[0] || null,
  };
}

export async function requirePrincipal(request, permission, resourceOrganizationId = null) {
  const principal = await getPrincipal(request);
  if (!principal) throw new DomainError('UNAUTHENTICATED', 'Autenticação obrigatória.', 401);

  const permitted = principal.authMethod === 'api_key'
    ? apiKeyHasPermission(principal, permission)
    : hasPermission(principal.role, permission);
  if (!permitted) throw new DomainError('FORBIDDEN_SCOPE', `Permissão ausente: ${permission}`, 403);

  if (resourceOrganizationId && !(principal.organizationIds || []).includes(resourceOrganizationId)) {
    throw new DomainError('FORBIDDEN_SCOPE', 'O recurso pertence a outra organização.', 403);
  }
  return principal;
}

// Returns the organizations the principal may see: always an array (never null), so SQL written as
// `organization_id = any($n::uuid[])` returns nothing for the platform owner and for empty companies.
export async function resolveOrganizationScope(principal, requestedOrganizationId = null) {
  const allowed = principal.organizationIds || [];
  if (principal.role !== 'platform_owner' && !principal.tenantId) {
    throw new DomainError('FORBIDDEN_SCOPE', 'Usuário sem empresa vinculada.', 403);
  }
  if (requestedOrganizationId) {
    if (!allowed.includes(requestedOrganizationId)) throw new DomainError('FORBIDDEN_SCOPE', 'Organização fora do escopo.', 403);
    return [requestedOrganizationId];
  }
  return allowed;
}

// A single organization the principal may write to; required for creates and per-organization settings.
export async function resolveOrganizationTarget(principal, requestedOrganizationId) {
  if (!requestedOrganizationId) throw new DomainError('ORGANIZATION_REQUIRED', 'organizationId obrigatório.', 400);
  const [organizationId] = await resolveOrganizationScope(principal, requestedOrganizationId);
  return organizationId;
}
