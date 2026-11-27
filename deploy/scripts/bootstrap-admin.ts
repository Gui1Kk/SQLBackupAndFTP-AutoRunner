import { auth, authPool } from '../../services/ms-a-rest/src/auth.ts';
import { pool } from '../../services/shared/src/db.ts';

const email = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim() || '';
const password = process.env.BOOTSTRAP_ADMIN_PASSWORD || '';
const name = process.env.BOOTSTRAP_ADMIN_NAME?.trim() || 'Administrador';
const reactivateOwner = process.env.BOOTSTRAP_REACTIVATE_OWNER === 'true';
const promoteExisting = process.env.BOOTSTRAP_PROMOTE_EXISTING === 'true';

async function main() {
  if (!email || !password) {
    const existingOwner = await pool.query(
      `select 1 from ar_user_roles where organization_id is null and role='platform_owner' and active=true limit 1`
    );
    if (existingOwner.rowCount && existingOwner.rowCount > 0) {
      console.log(JSON.stringify({ ok: true, skipped: true, reason: 'platform_owner_already_exists' }));
      return;
    }
    throw new Error('Defina BOOTSTRAP_ADMIN_EMAIL e BOOTSTRAP_ADMIN_PASSWORD (mínimo 16 caracteres).');
  }

  if (/change_me/i.test(password)) {
    throw new Error('Substitua BOOTSTRAP_ADMIN_PASSWORD por uma senha real antes do bootstrap.');
  }
  if (password.length < 16) {
    throw new Error('BOOTSTRAP_ADMIN_PASSWORD deve ter no mínimo 16 caracteres.');
  }

  let userId: string | null = null;
  let userCreated = false;
  try {
    const created = await auth.api.signUpEmail({ body: { email, password, name } });
    userId = created?.user?.id || null;
    userCreated = Boolean(userId);
  } catch (error) {
    const existing = await pool.query(`select id from "user" where lower(email)=lower($1) limit 1`, [email]);
    userId = existing.rows[0]?.id || null;
    if (!userId) throw error;
  }
  if (!userId) throw new Error('Não foi possível determinar o usuário bootstrap.');

  let roleRevoked = false;
  if (userCreated) {
    await pool.query(
      `insert into ar_user_roles(user_id, organization_id, role, active)
       select $1,null,'platform_owner',true
       where not exists (
         select 1 from ar_user_roles where user_id=$1 and organization_id is null and role='platform_owner'
       )`,
      [userId]
    );
  } else {
    const roleResult = await pool.query(
      `select active from ar_user_roles where user_id=$1 and organization_id is null and role='platform_owner' limit 1`,
      [userId]
    );
    if (!roleResult.rowCount) {
      if (promoteExisting) {
        await pool.query(
          `insert into ar_user_roles(user_id, organization_id, role, active)
           select $1,null,'platform_owner',true
           where not exists (
             select 1 from ar_user_roles where user_id=$1 and organization_id is null and role='platform_owner'
           )`,
          [userId]
        );
      } else {
        throw new Error('O usuário informado já existe sem papel platform_owner. Defina BOOTSTRAP_PROMOTE_EXISTING=true apenas se desejar promovê-lo.');
      }
    } else if (roleResult.rows[0].active === false) {
      if (reactivateOwner) {
        await pool.query(
          `update ar_user_roles set active=true where user_id=$1 and organization_id is null and role='platform_owner'`,
          [userId]
        );
      } else {
        roleRevoked = true;
      }
    }
  }

  // The platform owner belongs to no company, so the bootstrap creates no organization.
  console.log(JSON.stringify({ ok: true, roleRevoked }));
}

try {
  await main();
} finally {
  await Promise.allSettled([pool.end(), authPool.end()]);
}
