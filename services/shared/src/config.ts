import fs from 'node:fs';
import process from 'node:process';

const packageJsonPath = new URL('../../../package.json', import.meta.url);
const packageVersion = String(JSON.parse(fs.readFileSync(packageJsonPath, 'utf8')).version || '').trim();
if (!packageVersion) {
  throw new Error('Versão ausente em package.json.');
}

export function env(name, fallback = undefined) {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}
export function requiredEnv(name) {
  const value = env(name);
  if (!value) throw new Error(`Variável obrigatória ausente: ${name}`);
  return value;
}
export function envInt(name, fallback) {
  const raw = env(name);
  if (raw === undefined) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) throw new Error(`Variável ${name} deve ser inteira.`);
  return parsed;
}
export function envBool(name, fallback = false) {
  const raw = env(name);
  if (raw === undefined) return fallback;
  return ['1','true','yes','on','sim'].includes(String(raw).toLowerCase());
}
export function csvEnv(name, fallback = []) {
  const raw = env(name);
  return raw ? raw.split(',').map((x) => x.trim()).filter(Boolean) : fallback;
}

const nodeEnv = env('NODE_ENV', 'production');
function requiredSecret(name, minLength = 32) {
  const value = requiredEnv(name);
  if (nodeEnv === 'production' && value.length < minLength) {
    throw new Error(`Segredo ${name} deve ter pelo menos ${minLength} caracteres em produção.`);
  }
  return value;
}

function parseTrustProxy() {
  const raw = env('TRUST_PROXY');
  if (raw === undefined) return 1;
  const lowered = raw.toLowerCase();
  if (lowered === 'true') return true;
  if (lowered === 'false') return false;
  if (/^\d+$/.test(raw)) return Number.parseInt(raw, 10);
  return raw.includes(',') ? raw.split(',').map((x) => x.trim()).filter(Boolean) : raw;
}

function isLocalUrl(value) {
  return /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/|$)/i.test(String(value||''));
}
const vercelProductionHost = env('VERCEL_ENV') === 'production' ? env('VERCEL_PROJECT_PRODUCTION_URL') : null;
const vercelHost = vercelProductionHost || env('VERCEL_URL');
const vercelBaseUrl = vercelHost ? `https://${vercelHost}` : null;
// The Central moved to autorunner-sql.vercel.app. The old host has no deployment and anyone can claim it,
// so production variables that still name it must never be trusted or handed to agents.
function currentHost(value) {
  return value?.replaceAll('alpha-autorunner.vercel.app', 'autorunner-sql.vercel.app');
}
function publicHttpEnv(name, fallback) {
  const configured = currentHost(env(name));
  if (vercelBaseUrl && (!configured || isLocalUrl(configured))) return vercelBaseUrl;
  return configured || fallback;
}
function publicWsEnv() {
  const configured = currentHost(env('PUBLIC_WS_URL'));
  if (vercelBaseUrl && (!configured || /^wss?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/|$)/i.test(configured))) {
    return vercelBaseUrl.replace(/^https:/,'wss:') + '/ws/agent';
  }
  return configured || 'ws://localhost:8080/ws/agent';
}
export const config = Object.freeze({
  nodeEnv,
  appVersion: env('APP_VERSION', packageVersion),
  databaseUrl: requiredEnv('DATABASE_URL'),
  databaseListenUrl: env('DATABASE_URL_UNPOOLED') || requiredEnv('DATABASE_URL'),
  betterAuthUrl: publicHttpEnv('BETTER_AUTH_URL', 'http://localhost:8080'),
  betterAuthSecret: requiredSecret('BETTER_AUTH_SECRET'),
  trustedOrigins: csvEnv('TRUSTED_ORIGINS', vercelBaseUrl ? [vercelBaseUrl] : ['http://localhost:8080']).map(currentHost),
  trustProxy: parseTrustProxy(),
  allowPublicSignup: envBool('ALLOW_PUBLIC_SIGNUP', false),
  agentSecretPepper: requiredSecret('AGENT_SECRET_PEPPER'),
  realtimeSigningSecret: requiredSecret('REALTIME_SIGNING_SECRET'),
  internalServiceSecret: requiredSecret('INTERNAL_SERVICE_SECRET'),
  webhookEncryptionKey: requiredSecret('WEBHOOK_ENCRYPTION_KEY'),
  publicBaseUrl: publicHttpEnv('PUBLIC_BASE_URL', 'http://localhost:8080'),
  publicWsUrl: publicWsEnv(),
  commandDefaultTtlSeconds: envInt('COMMAND_DEFAULT_TTL_SECONDS', 900),
  commandMaxRunningSeconds: envInt('COMMAND_MAX_RUNNING_SECONDS', 86400),
  heartbeatIntervalSeconds: envInt('HEARTBEAT_INTERVAL_SECONDS', 30),
  // Vercel kills the function at maxDuration (300 s for api/realtime.ts); close first so clients reconnect cleanly.
  socketMaxLifetimeSeconds: envInt('SOCKET_MAX_LIFETIME_SECONDS', process.env.VERCEL ? 270 : 0),
  offlineAfterSeconds: envInt('OFFLINE_AFTER_SECONDS', 90),
  maxAgentMessageBytes: envInt('MAX_AGENT_MESSAGE_BYTES', 1024 * 1024),
  maxCliOutputBytes: envInt('MAX_CLI_OUTPUT_BYTES', 64 * 1024),
  webhookTimeoutMs: envInt('WEBHOOK_TIMEOUT_MS', 8000),
  webhookMaxAttempts: envInt('WEBHOOK_MAX_ATTEMPTS', 8),
  eventRetentionDays: envInt('EVENT_RETENTION_DAYS', 90),
  retentionCleanupIntervalSeconds: envInt('RETENTION_CLEANUP_INTERVAL_SECONDS', 3600),
  serviceHost: env('SERVICE_HOST', '0.0.0.0'),
  msAPort: envInt('MS_A_PORT', 8081),
  msBPort: envInt('MS_B_PORT', 8082),
  msCPort: envInt('MS_C_PORT', 8083),
  graphqlMaxBodyBytes: envInt('GRAPHQL_MAX_BODY_BYTES', 1024 * 1024),
  graphqlRequestsPerMinute: envInt('GRAPHQL_REQUESTS_PER_MINUTE', 300),
  websocketUpgradesPerMinute: envInt('WEBSOCKET_UPGRADES_PER_MINUTE', 120),
  graphqlMaxDepth: envInt('GRAPHQL_MAX_DEPTH', 10),
  graphqlMaxFields: envInt('GRAPHQL_MAX_FIELDS', 250),
  graphqlAllowIntrospection: envBool('GRAPHQL_ALLOW_INTROSPECTION', false),
  webhookAllowHttp: envBool('WEBHOOK_ALLOW_HTTP', false),
  webhookAllowedHosts: csvEnv('WEBHOOK_ALLOWED_HOSTS', []),
  approvedAgentVersion: env('APPROVED_AGENT_VERSION', null),
  githubToken: env('GITHUB_TOKEN', null),
});
