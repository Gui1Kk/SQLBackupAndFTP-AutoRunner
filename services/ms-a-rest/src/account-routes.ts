import crypto from 'node:crypto';
import { fromNodeHeaders } from 'better-auth/node';
import { auth } from './auth.ts';
import { one, many, tx } from '../../shared/src/db.ts';
import { DomainError } from '../../shared/src/problem.ts';
import { config } from '../../shared/src/config.ts';
import { writeAudit } from '../../shared/src/audit.ts';
import { assertAccountAccess } from '../../shared/src/authz.ts';
import {
  AvatarError, BRAZIL_UF, MAX_AVATAR_BYTES, isValidCnpj, isValidCpf, normalizeCnpj, normalizeCpf,
  normalizePhone, sanitizeAvatar,
} from '../../shared/src/account.ts';

const text = (maxLength) => ({ anyOf: [{ type: 'string', maxLength }, { type: 'null' }] });
const email = { anyOf: [{ type: 'string', format: 'email', maxLength: 254 }, { type: 'null' }] };
const sessionId = { type: 'string', minLength: 1, maxLength: 200 };

const PROFILE_FIELDS = {
  accountType: 'account_type',
  fullName: 'full_name',
  cpf: 'cpf',
  phone: 'phone',
  jobTitle: 'job_title',
  legalName: 'legal_name',
  tradeName: 'trade_name',
  cnpj: 'cnpj',
  billingEmail: 'billing_email',
  technicalEmail: 'technical_email',
  addressLine: 'address_line',
  city: 'city',
  stateUf: 'state_uf',
  contactPhone: 'contact_phone',
  organizationId: 'organization_id',
};

// Account routes act on the signed-in human only: API keys and agents never reach them.
async function requireAccount(req) {
  if (req.headers['x-api-key']) throw new DomainError('FORBIDDEN_SCOPE', 'Chaves de API não acessam a Central de Contas.', 403);
  const result = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  if (!result?.user || !result?.session) throw new DomainError('UNAUTHENTICATED', 'Autenticação obrigatória.', 401);
  await assertAccountAccess(result.user.id);
  return {
    user: result.user,
    sessionId: result.session.id,
    principal: { actorType: 'user', actorId: result.user.id, userId: result.user.id, authMethod: 'session' },
  };
}

function accountOrganizationsSql(filterById) {
  return `select o.id, o.name from ar_organizations o
    where o.status='active'
      and (exists(select 1 from ar_user_roles r where r.user_id=$1 and r.active=true and r.role='platform_owner')
           or exists(select 1 from ar_user_roles r where r.user_id=$1 and r.active=true and r.organization_id=o.id))
      ${filterById ? 'and o.id=$2' : ''}
    order by o.name limit 200`;
}

function profileView(row) {
  const profile = row || { account_type: 'personal' };
  return Object.fromEntries(Object.entries(PROFILE_FIELDS).map(([key, column]) => [key, profile[column] ?? null]));
}

async function accountView(account) {
  const [profile, avatar, user, organizations, platformAdmin] = await Promise.all([
    one('select * from ar_account_profiles where user_id=$1', [account.user.id]),
    one('select sha256, updated_at, width, height from ar_account_avatars where user_id=$1', [account.user.id]),
    one('select id, name, email, "emailVerified", "createdAt" from "user" where id=$1', [account.user.id]),
    many(accountOrganizationsSql(false), [account.user.id]),
    one(`select 1 from ar_user_roles where user_id=$1 and active=true and role='platform_owner' limit 1`, [account.user.id]),
  ]);
  return {
    user: {
      id: account.user.id,
      name: user?.name ?? account.user.name,
      email: user?.email ?? account.user.email,
      emailVerified: Boolean(user?.emailVerified ?? account.user.emailVerified),
      createdAt: user?.createdAt ?? account.user.createdAt ?? null,
    },
    profile: profileView(profile),
    avatar: avatar
      ? { url: `/api/v1/account/avatar?v=${avatar.sha256.slice(0, 16)}`, width: avatar.width, height: avatar.height, updatedAt: avatar.updated_at }
      : null,
    organizations,
    platformAdmin: Boolean(platformAdmin),
    access: { status: profile?.access_status || 'active', expiresAt: profile?.access_expires_at || null },
  };
}

export function cleanText(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = String(value).trim();
  return trimmed || null;
}

export function assertPhone(value, label) {
  if (value === null || value === undefined) return value;
  const digits = normalizePhone(value);
  if (!digits || digits.length < 10 || digits.length > 13) throw new DomainError('INVALID_PHONE', `${label} inválido. Use DDD + número.`, 400);
  return digits;
}

export function registerAccountRoutes(app) {
  app.get('/api/v1/auth/options', { config: { public: true } }, async () => ({
    signUpEnabled: config.allowPublicSignup,
    contactWhatsappUrl: config.adminContactWhatsapp.length >= 10
      ? `https://wa.me/${config.adminContactWhatsapp}?text=${encodeURIComponent('Olá! Quero conhecer a Central AutoRunner, os planos e os preços.')}`
      : null,
    passwordMinLength: 12,
    passwordMaxLength: 128,
    // Reset and verification need an e-mail transport, which the Control Plane does not have yet.
    passwordResetEnabled: false,
    emailVerificationEnabled: false,
  }));

  app.get('/api/v1/account', async (req) => accountView(await requireAccount(req)));

  app.patch('/api/v1/account', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        minProperties: 1,
        properties: {
          name: { type: 'string', minLength: 2, maxLength: 120 },
          accountType: { type: 'string', enum: ['personal', 'business'] },
          fullName: text(160),
          cpf: text(20),
          phone: text(30),
          jobTitle: text(120),
          legalName: text(200),
          tradeName: text(200),
          cnpj: text(24),
          billingEmail: email,
          technicalEmail: email,
          addressLine: text(240),
          city: text(120),
          stateUf: { anyOf: [{ type: 'string', enum: [...BRAZIL_UF] }, { type: 'null' }] },
          contactPhone: text(30),
          organizationId: { anyOf: [{ type: 'string', format: 'uuid' }, { type: 'null' }] },
        },
      },
    },
  }, async (req) => {
    const account = await requireAccount(req);
    const body = req.body as Record<string, any>;
    // Fastify strips unknown properties (removeAdditional), so a body with only unknown keys arrives empty.
    if (!body || !Object.keys(body).length) throw new DomainError('VALIDATION_ERROR', 'Nenhum campo de perfil para atualizar.', 400);
    const current = profileView(await one('select * from ar_account_profiles where user_id=$1', [account.user.id]));
    const next = { ...current };
    for (const key of Object.keys(PROFILE_FIELDS)) {
      if (body[key] !== undefined) next[key] = key === 'accountType' ? body[key] : cleanText(body[key]);
    }
    if (next.cpf !== null) {
      if (!isValidCpf(next.cpf)) throw new DomainError('INVALID_CPF', 'CPF inválido.', 400);
      next.cpf = normalizeCpf(next.cpf);
    }
    if (next.cnpj !== null) {
      if (!isValidCnpj(next.cnpj)) throw new DomainError('INVALID_CNPJ', 'CNPJ inválido.', 400);
      next.cnpj = normalizeCnpj(next.cnpj);
    }
    next.phone = assertPhone(next.phone, 'Telefone');
    next.contactPhone = assertPhone(next.contactPhone, 'Telefone de contato');
    if (body.accountType === 'personal' && !next.fullName) throw new DomainError('FULL_NAME_REQUIRED', 'Informe o nome completo.', 400);
    if (body.accountType === 'business' && !next.legalName) throw new DomainError('LEGAL_NAME_REQUIRED', 'Informe a razão social.', 400);
    if (next.organizationId && next.organizationId !== current.organizationId) {
      const allowed = await one(accountOrganizationsSql(true), [account.user.id, next.organizationId]);
      if (!allowed) throw new DomainError('FORBIDDEN_SCOPE', 'Organização fora do seu escopo.', 403);
    }
    const name = body.name === undefined ? undefined : cleanText(body.name);
    if (body.name !== undefined && (!name || name.length < 2)) throw new DomainError('INVALID_NAME', 'Informe um nome válido.', 400);

    const keys = Object.keys(PROFILE_FIELDS);
    const columns = keys.map((key) => PROFILE_FIELDS[key]);
    await tx(async (client) => {
      await client.query(
        `insert into ar_account_profiles(user_id, ${columns.join(', ')}, updated_at)
         values($1, ${columns.map((_, i) => `$${i + 2}`).join(', ')}, now())
         on conflict (user_id) do update set ${columns.map((column) => `${column}=excluded.${column}`).join(', ')}, updated_at=now()`,
        [account.user.id, ...keys.map((key) => next[key])],
      );
      if (name !== undefined) {
        await client.query('update "user" set name=$1, "updatedAt"=now() where id=$2', [name, account.user.id]);
      }
      await writeAudit(client, {
        principal: account.principal, request: req, action: 'account.update', resourceType: 'account',
        resourceId: account.user.id, summary: { fields: Object.keys(body) },
      });
    });
    return accountView(account);
  });

  app.get('/api/v1/account/avatar', async (req, reply) => {
    const account = await requireAccount(req);
    const avatar = await one('select mime_type, content, sha256 from ar_account_avatars where user_id=$1', [account.user.id]);
    if (!avatar) throw new DomainError('AVATAR_NOT_FOUND', 'Nenhuma foto de perfil cadastrada.', 404);
    const etag = `"${avatar.sha256}"`;
    reply
      .header('Cache-Control', 'private, max-age=0, must-revalidate')
      .header('ETag', etag)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', 'inline; filename="avatar"')
      .header('Content-Security-Policy', "default-src 'none'; sandbox");
    if (req.headers['if-none-match'] === etag) return reply.code(304).send();
    return reply.type(avatar.mime_type).send(avatar.content);
  });

  app.put('/api/v1/account/avatar', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['contentType', 'data'],
        properties: {
          contentType: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/webp'] },
          data: { type: 'string', minLength: 4, maxLength: Math.ceil(MAX_AVATAR_BYTES / 3) * 4, pattern: '^[A-Za-z0-9+/]+={0,2}$' },
        },
      },
    },
  }, async (req) => {
    const account = await requireAccount(req);
    const { contentType, data } = req.body as { contentType: string; data: string };
    let image;
    try {
      image = sanitizeAvatar(Buffer.from(data, 'base64'), contentType);
    } catch (error) {
      if (error instanceof AvatarError) throw new DomainError('INVALID_AVATAR', error.message, 422);
      throw error;
    }
    const sha256 = crypto.createHash('sha256').update(image.bytes).digest('hex');
    await tx(async (client) => {
      await client.query(
        `insert into ar_account_avatars(user_id, mime_type, content, byte_size, sha256, width, height, updated_at)
         values($1,$2,$3,$4,$5,$6,$7,now())
         on conflict (user_id) do update set mime_type=excluded.mime_type, content=excluded.content, byte_size=excluded.byte_size,
           sha256=excluded.sha256, width=excluded.width, height=excluded.height, updated_at=now()`,
        [account.user.id, image.mimeType, image.bytes, image.bytes.length, sha256, image.width, image.height],
      );
      await writeAudit(client, {
        principal: account.principal, request: req, action: 'account.avatar.update', resourceType: 'account',
        resourceId: account.user.id, summary: { mimeType: image.mimeType, bytes: image.bytes.length, width: image.width, height: image.height },
      });
    });
    return accountView(account);
  });

  app.delete('/api/v1/account/avatar', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const account = await requireAccount(req);
    await tx(async (client) => {
      await client.query('delete from ar_account_avatars where user_id=$1', [account.user.id]);
      await writeAudit(client, {
        principal: account.principal, request: req, action: 'account.avatar.delete', resourceType: 'account', resourceId: account.user.id,
      });
    });
    return accountView(account);
  });

  // Our own session listing never returns Better Auth session tokens to the browser.
  app.get('/api/v1/account/sessions', async (req) => {
    const account = await requireAccount(req);
    const rows = await many(
      `select id, "createdAt", "updatedAt", "expiresAt", "ipAddress", "userAgent"
       from "session" where "userId"=$1 and "expiresAt">now() order by "updatedAt" desc limit 50`,
      [account.user.id],
    );
    return {
      items: rows.map((row) => ({
        id: row.id,
        current: row.id === account.sessionId,
        createdAt: row.createdAt,
        lastActiveAt: row.updatedAt,
        expiresAt: row.expiresAt,
        ipAddress: row.ipAddress || null,
        userAgent: row.userAgent ? String(row.userAgent).slice(0, 300) : null,
      })),
    };
  });

  app.delete('/api/v1/account/sessions/:sessionId', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: { params: { type: 'object', required: ['sessionId'], properties: { sessionId } } },
  }, async (req, reply) => {
    const account = await requireAccount(req);
    const { sessionId: target } = req.params as { sessionId: string };
    if (target === account.sessionId) throw new DomainError('CURRENT_SESSION', 'Use "Sair" para encerrar a sessão atual.', 409);
    await tx(async (client) => {
      const { rowCount } = await client.query('delete from "session" where id=$1 and "userId"=$2', [target, account.user.id]);
      if (!rowCount) throw new DomainError('SESSION_NOT_FOUND', 'Sessão não encontrada.', 404);
      await writeAudit(client, {
        principal: account.principal, request: req, action: 'account.session.revoke', resourceType: 'session', resourceId: target,
      });
    });
    return reply.code(204).send();
  });

  app.post('/api/v1/account/sessions/revoke-others', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (req) => {
    const account = await requireAccount(req);
    return tx(async (client) => {
      const { rowCount } = await client.query('delete from "session" where "userId"=$1 and id<>$2', [account.user.id, account.sessionId]);
      await writeAudit(client, {
        principal: account.principal, request: req, action: 'account.session.revoke_others', resourceType: 'account',
        resourceId: account.user.id, summary: { revoked: rowCount },
      });
      return { revoked: rowCount };
    });
  });
}
