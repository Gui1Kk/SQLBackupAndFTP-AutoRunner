import { auth } from './auth.ts';
import { one, many, tx } from '../../shared/src/db.ts';
import { DomainError } from '../../shared/src/problem.ts';
import { writeAudit } from '../../shared/src/audit.ts';
import { requirePrincipal } from '../../shared/src/authz.ts';
import { revokeUserSessions } from '../../shared/src/account-access.ts';
import { isValidCnpj, isValidCpf, normalizeCnpj, normalizeCpf } from '../../shared/src/account.ts';
import { assertPhone, cleanText } from './account-routes.ts';
import { isPlatformOwnerEmail, platformOwnerSql } from '../../shared/src/platform-owner.ts';

// Companies (the platform's customers) are managed by the platform owner only. Users are managed by
// the owner for any company, and by a company's Administrador (support_admin) for that company only.
const ROLES = ['support_admin', 'support_operator', 'viewer', 'auditor'];
const nullableText = (maxLength) => ({ anyOf: [{ type: 'string', maxLength }, { type: 'null' }] });
const userParams = {
  type: 'object',
  additionalProperties: false,
  required: ['userId'],
  properties: { userId: { type: 'string', minLength: 1, maxLength: 200 } },
};
const companyParams = {
  type: 'object',
  additionalProperties: false,
  required: ['companyId'],
  properties: { companyId: { type: 'string', format: 'uuid' } },
};
const profileFields = {
  name: { type: 'string', minLength: 2, maxLength: 120 },
  email: { type: 'string', format: 'email', maxLength: 254 },
  accountType: { type: 'string', enum: ['personal', 'business'] },
  fullName: nullableText(160),
  legalName: nullableText(200),
  cpf: nullableText(20),
  cnpj: nullableText(24),
  phone: nullableText(30),
};
const userFields = {
  ...profileFields,
  role: { type: 'string', enum: ROLES },
  accessStatus: { type: 'string', enum: ['active', 'inactive'] },
  companyId: { anyOf: [{ type: 'string', format: 'uuid' }, { type: 'null' }] },
};
const companyFields = {
  name: { type: 'string', minLength: 2, maxLength: 200 },
  status: { type: 'string', enum: ['active', 'inactive'] },
  accessExpiresAt: { anyOf: [{ type: 'string', format: 'date-time' }, { type: 'null' }] },
};
const password = { type: 'string', minLength: 12, maxLength: 128 };
const limited = { rateLimit: { max: 30, timeWindow: '1 minute' } };

const USER_SQL = `select u.id, u.name, u.email, u."createdAt" as created_at,
    coalesce(p.account_type, 'personal') as account_type, p.full_name, p.legal_name, p.cpf, p.cnpj,
    coalesce(p.phone, p.contact_phone) as phone, coalesce(p.access_status, 'active') as access_status,
    ${platformOwnerSql('u.id')} as platform_admin,
    (select max(s."updatedAt") from "session" s where s."userId"=u.id) as last_active_at,
    m.tenant_id, m.role, t.name as tenant_name
  from "user" u
  left join ar_account_profiles p on p.user_id=u.id
  left join ar_tenant_members m on m.user_id=u.id
  left join ar_tenants t on t.id=m.tenant_id`;

const COMPANY_SQL = `select t.id, t.name, t.status, t.access_expires_at, t.created_at,
    (select count(*) from ar_tenant_members m where m.tenant_id=t.id)::int as users,
    (select count(*) from ar_organizations o where o.tenant_id=t.id)::int as organizations,
    (select max(s."updatedAt") from "session" s join ar_tenant_members m on m.user_id=s."userId" where m.tenant_id=t.id) as last_active_at
  from ar_tenants t`;

function userView(row) {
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
    accessStatus: row.access_status,
    company: row.tenant_id ? { id: row.tenant_id, name: row.tenant_name } : null,
    role: row.role || null,
  };
}

function companyView(row) {
  const expired = row.access_expires_at && new Date(row.access_expires_at).getTime() <= Date.now();
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    accessExpiresAt: row.access_expires_at || null,
    state: row.status === 'inactive' ? 'inactive' : expired ? 'expired' : 'active',
    users: row.users,
    organizations: row.organizations,
    createdAt: row.created_at,
    lastActiveAt: row.last_active_at || null,
  };
}

async function requireSession(req, permission) {
  const principal = await requirePrincipal(req, permission);
  if (principal.authMethod !== 'session' || !principal.userId) {
    throw new DomainError('SESSION_REQUIRED', 'Esta ação exige login de usuário.', 403);
  }
  return principal;
}

async function requireOwner(req) {
  const principal = await requireSession(req, 'clients:manage');
  if (principal.role !== 'platform_owner') {
    throw new DomainError('FORBIDDEN_SCOPE', 'Somente o administrador da plataforma acessa esta área.', 403);
  }
  return principal;
}

async function requireUserManager(req) {
  const principal = await requireSession(req, 'users:manage');
  const owner = principal.role === 'platform_owner';
  if (!owner && (principal.role !== 'support_admin' || !principal.tenantId)) {
    throw new DomainError('FORBIDDEN_SCOPE', 'Somente administradores gerenciam usuários.', 403);
  }
  return { principal, owner };
}

// A company Administrador only ever sees users of the same company; the owner sees everyone.
async function loadUser(userId, manager) {
  const row = await one(`${USER_SQL} where u.id=$1`, [userId]);
  if (!row || (!manager.owner && (row.platform_admin || row.tenant_id !== manager.principal.tenantId))) {
    throw new DomainError('USER_NOT_FOUND', 'Usuário não encontrado.', 404);
  }
  return row;
}

async function loadCompany(companyId) {
  const row = await one(`${COMPANY_SQL} where t.id=$1`, [companyId]);
  if (!row) throw new DomainError('COMPANY_NOT_FOUND', 'Empresa não encontrada.', 404);
  return row;
}

// Merges the request into the current profile and validates it before anything is written.
function resolveProfile(body, current = null) {
  const next = {
    accountType: body.accountType ?? current?.account_type ?? 'personal',
    fullName: body.fullName !== undefined ? cleanText(body.fullName) : current?.full_name ?? null,
    legalName: body.legalName !== undefined ? cleanText(body.legalName) : current?.legal_name ?? null,
    cpf: body.cpf !== undefined ? cleanText(body.cpf) : current?.cpf ?? null,
    cnpj: body.cnpj !== undefined ? cleanText(body.cnpj) : current?.cnpj ?? null,
    phone: body.phone !== undefined ? assertPhone(cleanText(body.phone), 'Telefone') : current?.phone ?? null,
    accessStatus: body.accessStatus ?? current?.access_status ?? 'active',
  };
  if (next.cpf !== null) {
    if (!isValidCpf(next.cpf)) throw new DomainError('INVALID_CPF', 'CPF inválido.', 400);
    next.cpf = normalizeCpf(next.cpf);
  }
  if (next.cnpj !== null) {
    if (!isValidCnpj(next.cnpj)) throw new DomainError('INVALID_CNPJ', 'CNPJ inválido.', 400);
    next.cnpj = normalizeCnpj(next.cnpj);
  }
  return next;
}

function cleanName(value) {
  const name = cleanText(value);
  if (!name || name.length < 2) throw new DomainError('INVALID_NAME', 'Informe um nome válido.', 400);
  return name;
}

function cleanEmail(value) {
  const email = String(value).trim().toLowerCase();
  if (isPlatformOwnerEmail(email)) throw new DomainError('PLATFORM_ADMIN_LOCKED', 'Este e-mail é reservado ao administrador da plataforma.', 409);
  return email;
}

async function saveProfile(client, userId, next) {
  const business = next.accountType === 'business';
  await client.query(
    `insert into ar_account_profiles(user_id, account_type, full_name, legal_name, cpf, cnpj, phone, contact_phone, access_status, updated_at)
     values($1,$2,$3,$4,$5,$6,$7,$8,$9,now())
     on conflict (user_id) do update set account_type=excluded.account_type, full_name=excluded.full_name,
       legal_name=excluded.legal_name, cpf=excluded.cpf, cnpj=excluded.cnpj, phone=excluded.phone,
       contact_phone=excluded.contact_phone, access_status=excluded.access_status, updated_at=now()`,
    [userId, next.accountType, next.fullName, next.legalName, next.cpf, next.cnpj,
      business ? null : next.phone, business ? next.phone : null, next.accessStatus],
  );
}

async function saveMembership(client, userId, tenantId, role) {
  await client.query(
    `insert into ar_tenant_members(user_id, tenant_id, role) values($1,$2,$3)
     on conflict (user_id) do update set tenant_id=excluded.tenant_id, role=excluded.role, updated_at=now()`,
    [userId, tenantId, role],
  );
}

// Creates the Better Auth user with a credential password, outside public sign-up (which stays off).
async function createAuthUser(name, email, plainPassword) {
  const ctx = await auth.$context;
  if (await ctx.internalAdapter.findUserByEmail(email)) throw new DomainError('USER_ALREADY_EXISTS', 'Já existe uma conta com este e-mail.', 409);
  const hash = await ctx.password.hash(plainPassword);
  const user = await ctx.internalAdapter.createUser({ email, name, emailVerified: false }, { method: 'admin' });
  if (!user?.id) throw new DomainError('USER_CREATE_FAILED', 'Não foi possível criar o usuário.', 500);
  await ctx.internalAdapter.linkAccount({ providerId: 'credential', accountId: user.id, password: hash, userId: user.id });
  return user;
}

async function resolveCompanyFor(manager, requested, current = null) {
  if (!manager.owner) return manager.principal.tenantId;
  const companyId = requested !== undefined ? requested : current;
  if (!companyId) throw new DomainError('COMPANY_REQUIRED', 'Escolha a empresa do usuário.', 400);
  await loadCompany(companyId);
  return companyId;
}

function blockedCompany(row) {
  return row.status === 'inactive' || (row.access_expires_at && new Date(row.access_expires_at).getTime() <= Date.now());
}

export function registerAdminRoutes(app) {
  // ---- Companies (owner only) ----
  app.get('/api/v1/admin/companies', async (req) => {
    await requireOwner(req);
    return { items: (await many(`${COMPANY_SQL} order by t.name`)).map(companyView) };
  });

  app.post('/api/v1/admin/companies', {
    config: limited,
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'admin'],
        properties: {
          ...companyFields,
          admin: {
            type: 'object',
            additionalProperties: false,
            required: ['name', 'email', 'password'],
            properties: { ...profileFields, password },
          },
        },
      },
    },
  }, async (req, reply) => {
    const principal = await requireOwner(req);
    const body = req.body as Record<string, any>;
    const companyName = cleanName(body.name);
    const admin = body.admin;
    const adminName = cleanName(admin.name);
    const email = cleanEmail(admin.email);
    const profile = resolveProfile(admin);
    const user = await createAuthUser(adminName, email, admin.password);
    const companyId = await tx(async (client) => {
      const { rows: [company] } = await client.query(
        `insert into ar_tenants(name, status, access_expires_at) values($1,$2,$3) returning id`,
        [companyName, body.status || 'active', body.accessExpiresAt ?? null],
      );
      await saveProfile(client, user.id, profile);
      await saveMembership(client, user.id, company.id, 'support_admin');
      await writeAudit(client, {
        principal, request: req, action: 'admin.company.create', resourceType: 'company', resourceId: company.id,
        summary: { adminUserId: user.id },
      });
      return company.id;
    });
    return reply.code(201).send(companyView(await loadCompany(companyId)));
  });

  app.patch('/api/v1/admin/companies/:companyId', {
    config: limited,
    schema: { params: companyParams, body: { type: 'object', additionalProperties: false, minProperties: 1, properties: companyFields } },
  }, async (req) => {
    const principal = await requireOwner(req);
    const { companyId } = req.params as { companyId: string };
    const body = req.body as Record<string, any>;
    // Fastify strips unknown properties (removeAdditional), so a body with only unknown keys arrives empty.
    if (!body || !Object.keys(body).length) throw new DomainError('VALIDATION_ERROR', 'Nenhum campo para atualizar.', 400);
    const current = await loadCompany(companyId);
    const next = {
      name: body.name !== undefined ? cleanName(body.name) : current.name,
      status: body.status ?? current.status,
      access_expires_at: body.accessExpiresAt !== undefined ? body.accessExpiresAt : current.access_expires_at,
    };
    await tx(async (client) => {
      await client.query(
        'update ar_tenants set name=$2, status=$3, access_expires_at=$4, updated_at=now() where id=$1',
        [companyId, next.name, next.status, next.access_expires_at],
      );
      let revoked = 0;
      if (blockedCompany(next)) {
        const result = await client.query(
          'delete from "session" where "userId" in (select user_id from ar_tenant_members where tenant_id=$1)',
          [companyId],
        );
        revoked = result.rowCount || 0;
      }
      await writeAudit(client, {
        principal, request: req, action: 'admin.company.update', resourceType: 'company', resourceId: companyId,
        summary: { fields: Object.keys(body), sessionsRevoked: revoked },
      });
    });
    return companyView(await loadCompany(companyId));
  });

  // ---- Users (owner: any company; company Administrador: own company) ----
  // shortcut: lists are capped at 500 users and filtered in the browser; paginate when that grows.
  app.get('/api/v1/users', async (req) => {
    const manager = await requireUserManager(req);
    const rows = manager.owner
      ? await many(`${USER_SQL} order by t.name nulls first, u.name limit 500`)
      : await many(`${USER_SQL} where m.tenant_id=$1 order by u.name limit 500`, [manager.principal.tenantId]);
    return { items: rows.map(userView) };
  });

  app.post('/api/v1/users', {
    config: limited,
    schema: {
      body: { type: 'object', additionalProperties: false, required: ['name', 'email', 'password', 'role'], properties: { ...userFields, password } },
    },
  }, async (req, reply) => {
    const manager = await requireUserManager(req);
    const body = req.body as Record<string, any>;
    const name = cleanName(body.name);
    const email = cleanEmail(body.email);
    const companyId = await resolveCompanyFor(manager, body.companyId);
    const profile = resolveProfile(body);
    const user = await createAuthUser(name, email, body.password);
    await tx(async (client) => {
      await saveProfile(client, user.id, profile);
      await saveMembership(client, user.id, companyId, body.role);
      await writeAudit(client, {
        principal: manager.principal, request: req, action: 'user.create', resourceType: 'user', resourceId: user.id,
        summary: { companyId, role: body.role, fields: Object.keys(body).filter((key) => key !== 'password') },
      });
    });
    return reply.code(201).send(userView(await loadUser(user.id, manager)));
  });

  app.patch('/api/v1/users/:userId', {
    config: limited,
    schema: { params: userParams, body: { type: 'object', additionalProperties: false, minProperties: 1, properties: userFields } },
  }, async (req) => {
    const manager = await requireUserManager(req);
    const { userId } = req.params as { userId: string };
    const body = req.body as Record<string, any>;
    if (!body || !Object.keys(body).length) throw new DomainError('VALIDATION_ERROR', 'Nenhum campo para atualizar.', 400);
    const current = await loadUser(userId, manager);
    const self = userId === manager.principal.userId;
    const membershipChange = body.role !== undefined || body.companyId !== undefined;
    if (current.platform_admin && (membershipChange || (body.accessStatus && body.accessStatus !== 'active'))) {
      throw new DomainError('PLATFORM_ADMIN_LOCKED', 'O administrador da plataforma não pertence a empresas e não pode ser inativado.', 409);
    }
    // An Administrador cannot lock themselves out by changing their own role or deactivating themselves.
    if (self && ((body.role !== undefined && body.role !== current.role) || body.accessStatus === 'inactive')) {
      throw new DomainError('SELF_LOCKOUT', 'Você não pode alterar o próprio papel nem se inativar.', 409);
    }
    const name = body.name !== undefined ? cleanName(body.name) : undefined;
    const email = body.email === undefined ? undefined : String(body.email).trim().toLowerCase();
    if (email && email !== current.email) {
      // The owner's e-mail is the admin pin: it cannot move to another account or be changed here.
      if (current.platform_admin || isPlatformOwnerEmail(email)) {
        throw new DomainError('PLATFORM_ADMIN_LOCKED', 'O e-mail do administrador da plataforma não pode ser alterado nem reutilizado.', 409);
      }
      if (await one('select 1 from "user" where lower(email)=$1 and id<>$2', [email, userId])) {
        throw new DomainError('USER_ALREADY_EXISTS', 'Já existe uma conta com este e-mail.', 409);
      }
    }
    const profile = resolveProfile(body, current);
    const companyId = membershipChange ? await resolveCompanyFor(manager, body.companyId, current.tenant_id) : null;
    const role = body.role ?? current.role;
    if (membershipChange && !role) throw new DomainError('ROLE_REQUIRED', 'Escolha o papel do usuário.', 400);
    await tx(async (client) => {
      await saveProfile(client, userId, profile);
      if (membershipChange) await saveMembership(client, userId, companyId, role);
      if (name !== undefined || (email && email !== current.email)) {
        await client.query(
          `update "user" set name=coalesce($1, name), email=coalesce($2, email),
             "emailVerified"=case when $2::text is null then "emailVerified" else false end, "updatedAt"=now() where id=$3`,
          [name ?? null, email && email !== current.email ? email : null, userId],
        );
      }
      const revoked = profile.accessStatus === 'inactive' ? await revokeUserSessions(userId, client) : 0;
      await writeAudit(client, {
        principal: manager.principal, request: req, action: 'user.update', resourceType: 'user', resourceId: userId,
        summary: { fields: Object.keys(body), sessionsRevoked: revoked },
      });
    });
    return userView(await loadUser(userId, manager));
  });

  app.post('/api/v1/users/:userId/password', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: {
      params: userParams,
      body: { type: 'object', additionalProperties: false, required: ['password'], properties: { password } },
    },
  }, async (req) => {
    const manager = await requireUserManager(req);
    const { userId } = req.params as { userId: string };
    if (userId === manager.principal.userId) throw new DomainError('USE_ACCOUNT_CENTER', 'Altere a sua própria senha em Minha conta.', 409);
    await loadUser(userId, manager);
    const ctx = await auth.$context;
    const hash = await ctx.password.hash((req.body as { password: string }).password);
    const accounts = await ctx.internalAdapter.findAccounts(userId);
    if (accounts.some((account) => account.providerId === 'credential')) await ctx.internalAdapter.updatePassword(userId, hash);
    else await ctx.internalAdapter.linkAccount({ providerId: 'credential', accountId: userId, password: hash, userId });
    return tx(async (client) => {
      const revoked = await revokeUserSessions(userId, client);
      await writeAudit(client, {
        principal: manager.principal, request: req, action: 'user.password_reset', resourceType: 'user', resourceId: userId,
        summary: { sessionsRevoked: revoked },
      });
      return { sessionsRevoked: revoked };
    });
  });
}
