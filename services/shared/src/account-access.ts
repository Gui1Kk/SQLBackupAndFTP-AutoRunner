import { one, pool } from './db.ts';

// Access set by the platform administrator (#51 follow-up). The platform owner is never blocked,
// so the administrator cannot lock themselves out.
export async function accountAccessBlock(userId) {
  if (!userId) return null;
  const row = await one(
    `select case when p.access_status='inactive' then 'ACCOUNT_INACTIVE'
                 when p.access_expires_at is not null and p.access_expires_at<=now() then 'ACCOUNT_EXPIRED' end as code
       from ar_account_profiles p
      where p.user_id=$1
        and not exists(select 1 from ar_user_roles r where r.user_id=$1 and r.active=true and r.role='platform_owner')`,
    [userId],
  );
  if (row?.code === 'ACCOUNT_INACTIVE') return { code: row.code, message: 'Seu acesso está desativado. Fale com o administrador da Central.' };
  if (row?.code === 'ACCOUNT_EXPIRED') return { code: row.code, message: 'Seu período de acesso terminou. Fale com o administrador da Central para renovar.' };
  return null;
}

export async function revokeUserSessions(userId, client = pool) {
  const { rowCount } = await client.query('delete from "session" where "userId"=$1', [userId]);
  return rowCount || 0;
}
