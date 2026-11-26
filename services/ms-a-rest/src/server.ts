import { buildRestApp } from './app.ts';
import { config } from '../../shared/src/config.ts';
import { pool } from '../../shared/src/db.ts';
import { log } from '../../shared/src/logger.ts';

const app = await buildRestApp();
let closing = false;
const close = async () => {
  if (closing) return;
  closing = true;
  try {
    await app.close();
  } finally {
    await pool.end().catch(() => {});
    process.exit(0);
  }
};
process.on('SIGTERM', close);
process.on('SIGINT', close);
await app.listen({ host: config.serviceHost, port: config.msAPort });
log('info', 'service_started', { port: config.msAPort, version: config.appVersion });
