import http from 'node:http';
import net from 'node:net';
import { WebSocketServer } from 'ws';
import { config } from '../../shared/src/config.ts';
import { databaseReady, pool } from '../../shared/src/db.ts';
import { log } from '../../shared/src/logger.ts';
import {
  acceptAgentSocket,
  authenticateAgentUpgrade,
  ensureCommandDispatcher,
  markStaleAgentsOffline,
} from './agent-gateway.ts';
import { acceptUiSocket, authenticateUiUpgrade, closeUiGateway } from './ui-gateway.ts';
import { startWebhookWorkers } from '../../ms-b-query-events/src/webhooks.ts';

process.env.SERVICE_NAME = 'ms-c-realtime';
const abort = new AbortController();
const MAX_RATE_WINDOW_ENTRIES = 10_000;
const upgradeWindows = new Map<string, { startedAt: number; count: number }>();
const TRUSTED_PROXY_IPS = new Set(
  String(process.env.TRUSTED_PROXY_IPS || '')
    .split(',')
    .map((x) => normalizeIp(x))
    .filter(Boolean),
);

function normalizeIp(value: unknown): string {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.startsWith('::ffff:')) {
    const v4 = raw.slice(7);
    if (net.isIPv4(v4)) return v4;
  }
  return net.isIP(raw) ? raw : '';
}

function isTrustedProxyIp(ip: string): boolean {
  if (!ip) return false;
  if (TRUSTED_PROXY_IPS.has(ip)) return true;
  if (ip === '127.0.0.1' || ip === '::1') return true;
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  const lower = ip.toLowerCase();
  return lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:');
}

function requestIp(req: http.IncomingMessage): string {
  if (process.env.VERCEL) {
    const vercelIp = normalizeIp(req.headers['x-vercel-forwarded-for']);
    if (vercelIp) return vercelIp;
  }
  const remote = normalizeIp(req.socket?.remoteAddress);
  if (isTrustedProxyIp(remote)) {
    const forwarded = String(req.headers['x-forwarded-for'] || '')
      .split(',')
      .map((x) => normalizeIp(x))
      .filter(Boolean);
    for (let i = forwarded.length - 1; i >= 0; i -= 1) {
      if (!isTrustedProxyIp(forwarded[i])) return forwarded[i];
    }
    const realIp = normalizeIp(req.headers['x-real-ip']);
    if (realIp) return realIp;
  }
  return remote || 'unknown';
}

function evictUpgradeWindows(now: number) {
  const cutoff = now - 120_000;
  for (const [key, value] of upgradeWindows) {
    if (value.startedAt < cutoff) upgradeWindows.delete(key);
  }
  while (upgradeWindows.size >= MAX_RATE_WINDOW_ENTRIES) {
    const oldest = upgradeWindows.keys().next().value;
    if (oldest === undefined) break;
    upgradeWindows.delete(oldest);
  }
}

function allowUpgrade(ip: string): boolean {
  const now = Date.now();
  const current = upgradeWindows.get(ip);
  if (!current || now - current.startedAt >= 60_000) {
    if (current) upgradeWindows.delete(ip);
    else if (upgradeWindows.size >= MAX_RATE_WINDOW_ENTRIES) evictUpgradeWindows(now);
    upgradeWindows.set(ip, { startedAt: now, count: 1 });
    return true;
  }
  current.count += 1;
  return current.count <= config.websocketUpgradesPerMinute;
}

const upgradeGc = setInterval(() => {
  const cutoff = Date.now() - 120_000;
  for (const [key, value] of upgradeWindows) {
    if (value.startedAt < cutoff) upgradeWindows.delete(key);
  }
}, 60_000);
upgradeGc.unref?.();

const server = http.createServer(async (req, res) => {
  if (req.url === '/health/live') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end('{"status":"ok","service":"ms-c"}');
  }
  if (req.url === '/health/ready') {
    const ok = await databaseReady();
    res.writeHead(ok ? 200 : 503, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ status: ok ? 'ready' : 'not-ready' }));
  }
  if (String(req.headers.upgrade || '').toLowerCase() === 'websocket') {
    res.writeHead(426, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ error: 'websocket_upgrade_unsupported_here' }));
  }
  res.writeHead(404);
  res.end();
});

const wss = new WebSocketServer({
  noServer: true,
  maxPayload: config.maxAgentMessageBytes,
  perMessageDeflate:false,
  handleProtocols(protocols) {
    return protocols.has('autorunner-ui') ? 'autorunner-ui' : false;
  },
});

function originAllowed(origin: string | undefined): boolean {
  if (!origin) return false;
  try {
    return config.trustedOrigins.includes(new URL(origin).origin);
  } catch {
    return false;
  }
}

server.on('upgrade', async (req, socket, head) => {
  socket.on('error', () => {});
  if (!allowUpgrade(requestIp(req))) {
    socket.write('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 60\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  let url: URL;
  try {
    url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  } catch {
    socket.destroy();
    return;
  }
  if (!['/ws/agent', '/ws/ui'].includes(url.pathname)) {
    socket.destroy();
    return;
  }

  let preAuthAgent: any = null;
  let preAuthClaims: any = null;

  try {
    if (url.pathname === '/ws/agent') {
      preAuthAgent = await authenticateAgentUpgrade(req);
      if (!preAuthAgent) {
        if (!socket.destroyed && socket.writable) {
          socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        }
        socket.destroy();
        return;
      }
    } else {
      if (!originAllowed(req.headers.origin)) {
        if (!socket.destroyed && socket.writable) {
          socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        }
        socket.destroy();
        return;
      }
      preAuthClaims = authenticateUiUpgrade(req);
      if (!preAuthClaims) {
        if (!socket.destroyed && socket.writable) {
          socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        }
        socket.destroy();
        return;
      }
    }
  } catch {
    if (!socket.destroyed && socket.writable) {
      socket.write('HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n');
    }
    socket.destroy();
    return;
  }

  if (socket.destroyed || !socket.writable) return;

  wss.handleUpgrade(req, socket, head, (ws: any) => {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });
    if (config.socketMaxLifetimeSeconds > 0) {
      const lifetime = setTimeout(() => {
        try {
          ws.close(1012, 'max-lifetime');
        } catch {}
      }, config.socketMaxLifetimeSeconds * 1000);
      lifetime.unref?.();
      ws.on('close', () => clearTimeout(lifetime));
    }
    if (process.env.VERCEL && url.pathname === '/ws/agent') void ensureCommandDispatcher();
    if (url.pathname === '/ws/agent') {
      acceptAgentSocket(ws, req, preAuthAgent).catch(() => ws.close(1011, 'internal'));
    } else {
      acceptUiSocket(ws, req, url, preAuthClaims).catch(() => ws.close(1011, 'internal'));
    }
  });
});

if(!process.env.VERCEL){
  const ping = setInterval(() => {
    for (const ws of wss.clients as Set<any>) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30_000);
  ping.unref?.();

  const stale = setInterval(() => {
    markStaleAgentsOffline().catch(() => {});
  }, 30_000);
  stale.unref?.();

  const stopDispatcher = await ensureCommandDispatcher(abort.signal);
  const stopWebhooks = startWebhookWorkers(abort.signal);

  server.listen(config.msCPort, config.serviceHost, () => log('info', 'ms_c_listening', { port: config.msCPort }));

  async function shutdown(signal: string) {
    log('info', 'shutdown', { signal });
    abort.abort();
    clearInterval(ping);
    clearInterval(stale);
    clearInterval(upgradeGc);
    for (const ws of wss.clients) {
      try {
        ws.close(1001, 'shutdown');
      } catch {}
    }
    await Promise.allSettled([
      stopWebhooks(),
      stopDispatcher(),
      closeUiGateway(),
      new Promise((resolve) => server.close(resolve)),
    ]);
    await pool.end();
    process.exit(0);
  }
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => void shutdown(sig));
}

export default server;
