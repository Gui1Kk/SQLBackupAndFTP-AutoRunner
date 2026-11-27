import { one, pool } from './db.ts';
import { platformOwnerSql } from './platform-owner.ts';

// Access is set per user (active/inactive) and per company (active/inactive and access date).
// The platform owner is never blocked, so the administrator cannot lock themselves out.
export async function accountAccessBlock(userId) {
  if (!userId) return null;
  const row = await one(
    `select case when p.access_status='inactive' then 'ACCOUNT_INACTIVE'
                 when t.status='inactive' then 'ACCOUNT_COMPANY_INACTIVE'
                 when t.access_expires_at is not null and t.access_expires_at<=now() then 'ACCOUNT_EXPIRED' end as code
       from (select $1::text as id) u
       left join ar_account_profiles p on p.user_id=u.id
       left join ar_tenant_members m on m.user_id=u.id
       left join ar_tenants t on t.id=m.tenant_id
      where not ${platformOwnerSql('$1')}`,
    [userId],
  );
  if (row?.code === 'ACCOUNT_INACTIVE') return { code: row.code, message: 'Seu acesso está desativado. Fale com o administrador da Central.' };
  if (row?.code === 'ACCOUNT_COMPANY_INACTIVE') return { code: row.code, message: 'O acesso da sua empresa está desativado. Fale com o administrador da Central.' };
  if (row?.code === 'ACCOUNT_EXPIRED') return { code: row.code, message: 'O período de acesso da sua empresa terminou. Fale com o administrador da Central para renovar.' };
  return null;
}

export async function revokeUserSessions(userId, client = pool) {
  const { rowCount } = await client.query('delete from "session" where "userId"=$1', [userId]);
  return rowCount || 0;
}
