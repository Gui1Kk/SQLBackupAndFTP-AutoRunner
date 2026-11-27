import { betterAuth } from 'better-auth';
import { APIError } from 'better-auth/api';
import { organization, openAPI } from 'better-auth/plugins';
import { apiKey } from '@better-auth/api-key';
import { config } from '../../shared/src/config.ts';
import { pool } from '../../shared/src/db.ts';
import { accountAccessBlock } from '../../shared/src/account-access.ts';
import { isPlatformOwnerEmail } from '../../shared/src/platform-owner.ts';

export const authPool = pool;

export const auth = betterAuth({
  database: pool,
  baseURL: config.betterAuthUrl,
  secret: config.betterAuthSecret,
  trustedOrigins: config.trustedOrigins,
  emailAndPassword: {
    enabled: true,
    disableSignUp: !config.allowPublicSignup,
    minPasswordLength: 12,
    maxPasswordLength: 128,
    autoSignIn: true,
  },
  databaseHooks: {
    session: {
      create: {
        // Login is refused once the administrator deactivates the account or its access date passes.
        async before(session) {
          const block = await accountAccessBlock(session.userId);
          if (block) throw APIError.from('FORBIDDEN', { message: block.message, code: block.code });
        },
      },
    },
  },
  session: {
    expiresIn: 60 * 60 * 12,
    updateAge: 60 * 30,
    cookieCache: {
      enabled: false,
    },
  },
  advanced: {
    useSecureCookies: config.publicBaseUrl.startsWith('https://'),
    cookiePrefix: 'autorunner',
  },
  rateLimit: {
    enabled: true,
    window: 60,
    max: 100,
  },
  plugins: [
    organization({
      // Only a company's Administrador creates organizations (for that company); the owner has no company.
      allowUserToCreateOrganization: async (user) => {
        if (isPlatformOwnerEmail(user.email)) return false;
        const result = await pool.query(
          `select 1 from ar_tenant_members m join ar_tenants t on t.id=m.tenant_id
            where m.user_id=$1 and m.role='support_admin' and t.status='active' limit 1`,
          [user.id],
        ).catch(() => ({ rowCount: 0 }));
        return result.rowCount > 0;
      },
      disableOrganizationDeletion: true,
    }),
    apiKey([{
      configId: 'integration',
      references: 'organization',
      apiKeyHeaders: ['x-api-key'],
      defaultPrefix: 'ar_',
      enableMetadata: true,
      permissions: { defaultPermissions: {} },
    }]),
    ...(config.nodeEnv !== 'production' ? [openAPI()] : []),
  ],
});
