import { spawnSync } from 'node:child_process';

if (process.env.VERCEL_ENV === 'production') {
  if (!process.env.DATABASE_URL) throw new Error('Conecte um PostgreSQL a Production antes do deploy.');

  const database = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  const env = { ...process.env, DATABASE_URL: database };
  function run(command: string, args: string[], environment: NodeJS.ProcessEnv = env) {
    const result = spawnSync(command, args, { env: environment, stdio: 'inherit', shell: process.platform === 'win32' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Etapa de bootstrap falhou: ${args.join(' ')}`);
  }

  run(process.execPath, ['deploy/scripts/migrate-domain.ts']);
  run('npm', ['run', 'migrate:auth']);

  if (process.env.BOOTSTRAP_ADMIN_EMAIL && process.env.BOOTSTRAP_ADMIN_PASSWORD) {
    run(process.execPath, ['deploy/scripts/bootstrap-admin.ts'], { ...env, ALLOW_PUBLIC_SIGNUP: 'true' });
  }
}
