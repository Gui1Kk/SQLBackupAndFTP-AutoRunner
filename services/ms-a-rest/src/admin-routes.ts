import { auth } from './auth.ts';
import { one, many, tx } from '../../shared/src/db.ts';
import { DomainError } from '../../shared/src/problem.ts';
import { writeAudit } from '../../shared/src/audit.ts';
import { requirePrincipal } from '../../shared/src/authz.ts';
import { revokeUserSessions } from '../../shared/src/account-access.ts';
import { isValidCnpj, isValidCpf, normalizeCnpj, normalizeCpf } from '../../shared/src/account.ts';
import { assertPhone, cleanText } from './account-routes.ts';
import { isPlatformOwnerEmail, platformOwnerSql } from '../../shared/src/platform-owner.ts';

// Platform administration: the platform owner creates customer accounts (public sign-up stays off),
// links them to an organization and decides until when they can sign in.
const ORG_ROLES = ['support_admin', 'support_operator', 'viewer', 'auditor'];
const nullableText = (maxLength) => ({ anyOf: [{ type: 'string', maxLength }, { type: 'null' }] });
const userParams = {
  type: 'object',
  additionalProperties: false,
  required: ['userId'],
  properties: { userId: { type: 'string', minLength: 1, maxLength: 200 } },
};
const editableFields = {
  name: { type: 'string', minLength: 2, maxLength: 120 },
  email: { type: 'string', format: 'email', maxLength: 254 },
  accountType: { type: 'string', enum: ['personal', 'business'] },
  fullName: nullableText(160),
  legalName: nullableText(200),
  cpf: nullableText(20),
  cnpj: nullableText(24),
  phone: nullableText(30),
  accessStatus: { type: 'string', enum: ['active', 'inactive'] },
  accessExpiresAt: { anyOf: [{ type: 'string', format: 'date-time' }, { type: 'null' }] },
  organizationId: { anyOf: [{ type: 'string', format: 'uuid' }, { type: 'null' }] },
  role: { type: 'string', enum: ORG_ROLES },
};
const password = { type: 'string', minLength: 12, maxLength: 128 };
const limited = { rateLimit: { max: 30, timeWindow: '1 minute' } };

const USER_SQL = `select u.id, u.name, u.email, u."createdAt" as created_at,
    coalesce(p.account_type, 'personal') as account_type, p.full_name, p.legal_name, p.cpf, p.cnpj,
    coalesce(p.phone, p.contact_phone) as phone, coalesce(p.access_status, 'active') as access_status, p.access_expires_at,
    ${platformOwnerSql('u.id')} as platform_admin,
    (select max(s."updatedAt") from "session" s where s."userId"=u.id) as last_active_at,
    m.organization_id, m.organization_name, m.role
  from "user" u
  left join ar_account_profiles p on p.user_id=u.id
  left join lateral (
    select r.organization_id, o.name as organization_name, r.role from ar_user_roles r
      join ar_organizations o on o.id=r.organization_id
     where r.user_id=u.id and r.active=true order by r.created_at limit 1
  ) m on true`;

function userView(row) {
  const expired = row.access_expires_at && new Date(row.access_expires_at).getTime() <= Date.now();
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    createdAt: row.created_at,
    lastActiveAt: row.last_active_at || null,
    platformAdmin: row.platform_admin,
    accountType: row.account_type,
    fullName: row.full_name || null,
    legalName: row.legal_name || null,
    cpf: row.cpf || null,
    cnpj: row.cnpj || null,
    phone: row.phone || null,
    access: {
      status: row.access_status,
      expiresAt: row.access_expires_at || null,
      state: row.platform_admin ? 'active' : row.access_status === 'inactive' ? 'inactive' : expired ? 'expired' : 'active',
    },
    organization: row.organization_id ? { id: row.organization_id, name: row.organization_name, role: row.role } : null,
  };
}

async function requirePlatformAdmin(req) {
  const principal = await requirePrincipal(req, 'clients:manage');
  if (principal.role !== 'platform_owner' || principal.authMethod !== 'session') {
    throw new DomainError('FORBIDDEN_SCOPE', 'Somente o administrador da plataforma acessa esta área.', 403);
  }
  return principal;
}

async function loadUser(userId) {
  const row = await one(`${USER_SQL} where u.id=$1`, [userId]);
  if (!row) throw new DomainError('USER_NOT_FOUND', 'Usuário não encontrado.', 404);
  return row;
}

// Merges the request into the current values and validates the result before anything is written.
async function resolveChanges(body, current = null) {
  const next = {
    accountType: body.accountType ?? current?.account_type ?? 'personal',
    fullName: body.fullName !== undefined ? cleanText(body.fullName) : current?.full_name ?? null,
    legalName: body.legalName !== undefined ? cleanText(body.legalName) : current?.legal_name ?? null,
    cpf: body.cpf !== undefined ? cleanText(body.cpf) : current?.cpf ?? null,
    cnpj: body.cnpj !== undefined ? cleanText(body.cnpj) : current?.cnpj ?? null,
    phone: body.phone !== undefined ? assertPhone(cleanText(body.phone), 'Telefone') : current?.phone ?? null,
    accessStatus: body.accessStatus ?? current?.access_status ?? 'active',
    accessExpiresAt: body.accessExpiresAt !== undefined ? body.accessExpiresAt : current?.access_expires_at ?? null,
    organizationId: body.organizationId !== undefined ? body.organizationId : current?.organization_id ?? null,
    role: body.role ?? current?.role ?? 'support_admin',
  };
  if (next.cpf !== null) {
    if (!isValidCpf(next.cpf)) throw new DomainError('INVALID_CPF', 'CPF inválido.', 400);
    next.cpf = normalizeCpf(next.cpf);
  }
  if (next.cnpj !== null) {
    if (!isValidCnpj(next.cnpj)) throw new DomainError('INVALID_CNPJ', 'CNPJ inválido.', 400);
    next.cnpj = normalizeCnpj(next.cnpj);
  }
  if (current?.platform_admin && (next.accessStatus !== 'active' || next.accessExpiresAt !== null)) {
    throw new DomainError('PLATFORM_ADMIN_LOCKED', 'O administrador da plataforma não pode ser inativado nem ter data de expiração.', 409);
  }
  if (body.role !== undefined && !next.organizationId) {
    throw new DomainError('ORGANIZATION_REQUIRED', 'Escolha a organização antes de definir o papel.', 400);
  }
  if (next.organizationId && next.organizationId !== current?.organization_id
    && !await one('select 1 from ar_organizations where id=$1', [next.organizationId])) {
    throw new DomainError('ORGANIZATION_NOT_FOUND', 'Organização não encontrada.', 404);
  }
  return next;
}

async function saveChanges(client, userId, next, membershipChanged) {
  const business = next.accountType === 'business';
  await client.query(
    `insert into ar_account_profiles(user_id, account_type, full_name, legal_name, cpf, cnpj, phone, contact_phone,
       organization_id, access_status, access_expires_at, updated_at)
     values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now())
     on conflict (user_id) do update set account_type=excluded.account_type, full_name=excluded.full_name,
       legal_name=excluded.legal_name, cpf=excluded.cpf, cnpj=excluded.cnpj, phone=excluded.phone,
       contact_phone=excluded.contact_phone, organization_id=excluded.organization_id,
       access_status=excluded.access_status, access_expires_at=excluded.access_expires_at, updated_at=now()`,
    [userId, next.accountType, next.fullName, next.legalName, next.cpf, next.cnpj,
      business ? null : next.phone, business ? next.phone : null, next.organizationId, next.accessStatus, next.accessExpiresAt],
  );
  if (!membershipChanged) return;
  // One organization per customer account, matching how getPrincipal resolves the active role.
  await client.query(
    `update ar_user_roles set active=false
      where user_id=$1 and organization_id is not null and not (organization_id is not distinct from $2::uuid and role=$3)`,
    [userId, next.organizationId, next.role],
  );
  if (next.organizationId) {
    await client.query(
      `insert into ar_user_roles(user_id, organization_id, role, active) values($1,$2,$3,true)
       on conflict (user_id, organization_id, role) do update set active=true`,
      [userId, next.organizationId, next.role],
    );
  }
}

function blocked(next) {
  return next.accessStatus === 'inactive' || (next.accessExpiresAt && new Date(next.accessExpiresAt).getTime() <= Date.now());
}

export function registerAdminRoutes(app) {
  // shortcut: the list is capped at 500 accounts and filtered in the browser; paginate when it grows past that.
  app.get('/api/v1/admin/users', async (req) => {
    await requirePlatformAdmin(req);
    const rows = await many(`${USER_SQL} order by u."createdAt" desc limit 500`);
    return { items: rows.map(userView) };
  });

  app.post('/api/v1/admin/users', {
    config: limited,
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'email', 'password'],
        properties: { ...editableFields, password },
      },
    },
  }, async (req, reply) => {
    const principal = await requirePlatformAdmin(req);
    const body = req.body as Record<string, any>;
    const name = cleanText(body.name);
    if (!name || name.length < 2) throw new DomainError('INVALID_NAME', 'Informe um nome válido.', 400);
    const email = String(body.email).trim().toLowerCase();
    if (isPlatformOwnerEmail(email)) throw new DomainError('PLATFORM_ADMIN_LOCKED', 'Este e-mail é reservado ao administrador da plataforma.', 409);
    const ctx = await auth.$context;
    if (await ctx.internalAdapter.findUserByEmail(email)) throw new DomainError('USER_ALREADY_EXISTS', 'Já existe uma conta com este e-mail.', 409);
    const next = await resolveChanges(body);
    const hash = await ctx.password.hash(body.password);
    const user = await ctx.internalAdapter.createUser({ email, name, emailVerified: false }, { method: 'admin' });
    if (!user?.id) throw new DomainError('USER_CREATE_FAILED', 'Não foi possível criar o usuário.', 500);
    await ctx.internalAdapter.linkAccount({ providerId: 'credential', accountId: user.id, password: hash, userId: user.id });
    await tx(async (client) => {
      await saveChanges(client, user.id, next, Boolean(next.organizationId));
      await writeAudit(client, {
        principal, request: req, organizationId: next.organizationId, action: 'admin.user.create', resourceType: 'user',
        resourceId: user.id, summary: { fields: Object.keys(body).filter((key) => key !== 'password') },
      });
    });
    return reply.code(201).send(userView(await loadUser(user.id)));
  });

  app.patch('/api/v1/admin/users/:userId', {
    config: limited,
    schema: {
      params: userParams,
      body: { type: 'object', additionalProperties: false, minProperties: 1, properties: editableFields },
    },
  }, async (req) => {
    const principal = await requirePlatformAdmin(req);
    const { userId } = req.params as { userId: string };
    const body = req.body as Record<string, any>;
    // Fastify strips unknown properties (removeAdditional), so a body with only unknown keys arrives empty.
    if (!body || !Object.keys(body).length) throw new DomainError('VALIDATION_ERROR', 'Nenhum campo para atualizar.', 400);
    const current = await loadUser(userId);
    const next = await resolveChanges(body, current);
    const name = body.name === undefined ? undefined : cleanText(body.name);
    if (body.name !== undefined && (!name || name.length < 2)) throw new DomainError('INVALID_NAME', 'Informe um nome válido.', 400);
    const email = body.email === undefined ? undefined : String(body.email).trim().toLowerCase();
    // The owner's e-mail is the admin pin: it cannot move to another account or be changed here.
    if (email && email !== current.email && (current.platform_admin || isPlatformOwnerEmail(email))) {
      throw new DomainError('PLATFORM_ADMIN_LOCKED', 'O e-mail do administrador da plataforma não pode ser alterado nem reutilizado.', 409);
    }
    if (email && email !== current.email && await one('select 1 from "user" where lower(email)=$1 and id<>$2', [email, userId])) {
      throw new DomainError('USER_ALREADY_EXISTS', 'Já existe uma conta com este e-mail.', 409);
    }
    const membershipChanged = body.organizationId !== undefined || body.role !== undefined;
    await tx(async (client) => {
      await saveChanges(client, userId, next, membershipChanged);
      if (name !== undefined || (email && email !== current.email)) {
        await client.query(
          `update "user" set name=coalesce($1, name), email=coalesce($2, email),
             "emailVerified"=case when $2::text is null then "emailVerified" else false end, "updatedAt"=now() where id=$3`,
          [name ?? null, email && email !== current.email ? email : null, userId],
        );
      }
      const revoked = blocked(next) ? await revokeUserSessions(userId, client) : 0;
      await writeAudit(client, {
        principal, request: req, organizationId: next.organizationId, action: 'admin.user.update', resourceType: 'user',
        resourceId: userId, summary: { fields: Object.keys(body), sessionsRevoked: revoked },
      });
    });
    return userView(await loadUser(userId));
  });

  app.post('/api/v1/admin/users/:userId/password', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: {
      params: userParams,
      body: { type: 'object', additionalProperties: false, required: ['password'], properties: { password } },
    },
  }, async (req) => {
    const principal = await requirePlatformAdmin(req);
    const { userId } = req.params as { userId: string };
    if (userId === principal.userId) throw new DomainError('USE_ACCOUNT_CENTER', 'Altere a sua própria senha em Minha conta.', 409);
    await loadUser(userId);
    const ctx = await auth.$context;
    const hash = await ctx.password.hash((req.body as { password: string }).password);
    const accounts = await ctx.internalAdapter.findAccounts(userId);
    if (accounts.some((account) => account.providerId === 'credential')) await ctx.internalAdapter.updatePassword(userId, hash);
    else await ctx.internalAdapter.linkAccount({ providerId: 'credential', accountId: userId, password: hash, userId });
    return tx(async (client) => {
      const revoked = await revokeUserSessions(userId, client);
      await writeAudit(client, {
        principal, request: req, action: 'admin.user.password_reset', resourceType: 'user', resourceId: userId,
        summary: { sessionsRevoked: revoked },
      });
      return { sessionsRevoked: revoked };
    });
  });
}
