import { verifyCompactToken } from '../../shared/src/crypto.ts';
import { listen } from '../../shared/src/events.ts';
import { one } from '../../shared/src/db.ts';
import { platformOwnerSql } from '../../shared/src/platform-owner.ts';
import { config } from '../../shared/src/config.ts';
import { log } from '../../shared/src/logger.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CONSUMED_JTI_ENTRIES = 50_000;
const MAX_UI_BUFFERED_BYTES = 256 * 1024;
const CLOSE_UI_BUFFERED_BYTES = 1024 * 1024;

const consumedJtis = new Map<string, number>();

function pruneConsumedJtis(now = Date.now()) {
  for (const [jti, expMs] of consumedJtis) {
    if (expMs <= now) consumedJtis.delete(jti);
  }
  while (consumedJtis.size >= MAX_CONSUMED_JTI_ENTRIES) {
    const oldest = consumedJtis.keys().next().value;
    if (oldest === undefined) break;
    consumedJtis.delete(oldest);
  }
}

const jtiGc = setInterval(() => pruneConsumedJtis(), 60_000);
jtiGc.unref?.();

function consumeJti(jti: unknown, expSeconds: unknown): boolean {
  if (typeof jti !== 'string' || jti.length < 8 || jti.length > 128) return false;
  const now = Date.now();
  const existingExp = consumedJtis.get(jti);
  if (existingExp !== undefined && existingExp > now) return false;
  if (consumedJtis.size >= MAX_CONSUMED_JTI_ENTRIES) pruneConsumedJtis(now);
  const expMs = typeof expSeconds === 'number' && Number.isFinite(expSeconds)
    ? expSeconds * 1000
    : now + 120_000;
  consumedJtis.set(jti, expMs);
  return true;
}

function protocolToken(request: { headers: Record<string, unknown> }) {
  const raw = String(request.headers['sec-websocket-protocol'] || '');
  for (const item of raw.split(',').map((x) => x.trim())) {
    if (item.startsWith('token.')) return item.slice(6);
  }
  return null;
}

export function authenticateUiUpgrade(request: { headers: Record<string, unknown> }) {
  const token = protocolToken(request);
  const claims = verifyCompactToken(token, config.realtimeSigningSecret);
  if (!claims || claims.kind !== 'ui') return null;
  if (!consumeJti(claims.jti, claims.exp)) return null;
  return claims;
}

async function verifyActivePrincipal(claims: any): Promise<boolean> {
  if (!claims?.actorId || !claims?.role) return false;
  if (claims.role === 'integration') {
    const row = await one(
      `select 1 from apikey where id = $1 and enabled = true and ("expiresAt" is null or "expiresAt" > now()) limit 1`,
      [String(claims.actorId)],
    );
    return Boolean(row);
  }
  if (claims.role === 'platform_owner') {
    const owner = await one(`select ${platformOwnerSql('$1')} as ok`, [String(claims.actorId)]);
    return Boolean(owner?.ok);
  }
  const tenantId = claims.tenantId && UUID_RE.test(String(claims.tenantId)) ? String(claims.tenantId) : null;
  const row = await one(
    `select 1
       from ar_tenant_members m
       join ar_tenants t on t.id = m.tenant_id
      where m.user_id = $1
        and m.role = $2
        and m.tenant_id = $3::uuid
        and t.status = 'active'
        and (t.access_expires_at is null or t.access_expires_at > now())
        and not exists(select 1 from ar_account_profiles p where p.user_id = $1 and p.access_status = 'inactive')
      limit 1`,
    [String(claims.actorId), String(claims.role), tenantId],
  );
  return Boolean(row);
}

interface UiClient {
  ws: any;
  claims: any;
  orgs: Set<string>;
}

const uiClients = new Set<UiClient>();

function matchesRevocationEvent(client: UiClient, event: any): boolean {
  const type = String(event.event_type || '');
  const payload = event.payload && typeof event.payload === 'object' ? event.payload : {};
  if (
    type === 'user.role.revoked' ||
    type === 'user.revoked' ||
    type === 'session.revoked'
  ) {
    if (client.claims.role === 'integration') return false;
    const targetUser = payload.userId || payload.actorId || event.aggregate_id;
    return Boolean(targetUser && String(targetUser) === String(client.claims.actorId));
  }
  if (
    type === 'integration.api_key.revoked' ||
    type === 'integration.api_key.deleted' ||
    type === 'api_key.revoked'
  ) {
    if (client.claims.role !== 'integration') return false;
    const targetKey = payload.apiKeyId || payload.keyId || event.aggregate_id;
    return Boolean(targetKey && String(targetKey) === String(client.claims.actorId));
  }
  if (type === 'organization.deleted') {
    const orgId = event.aggregate_id || event.organization_id;
    return Boolean(orgId && client.orgs.has(orgId));
  }
  if (type === 'organization.updated' && (payload.status === 'suspended' || payload.status === 'archived')) {
    const orgId = event.aggregate_id || event.organization_id;
    return Boolean(orgId && client.orgs.has(orgId));
  }
  return false;
}

class UiEventHub {
  private listener: { close: () => Promise<void> } | null = null;
  private connecting: Promise<void> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private backoffMs = 500;
  private stopped = false;

  async ensureStarted() {
    this.stopped = false;
    if (this.listener || uiClients.size === 0) return;
    if (this.connecting) {
      await this.connecting;
      return;
    }
    this.connecting = (async () => {
      try {
        this.listener = await listen(
          'ar_domain_events',
          async (eventId) => {
            await this.handleEvent(eventId);
          },
          () => {
            this.listener = null;
            this.scheduleReconnect();
          },
        );
        this.backoffMs = 500;
      } catch (error) {
        log('warn', 'ui_event_hub_listen_failed', { error: (error as Error).message });
        this.listener = null;
        this.scheduleReconnect();
      } finally {
        this.connecting = null;
      }
    })();
    await this.connecting;
  }

  private scheduleReconnect() {
    if (this.stopped || uiClients.size === 0 || this.reconnectTimer) return;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(15_000, this.backoffMs * 2);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.ensureStarted();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private async handleEvent(eventId: unknown) {
    if (typeof eventId !== 'string' || !UUID_RE.test(eventId) || uiClients.size === 0) return;
    const event = await one(`select * from ar_outbox_events where id = $1`, [eventId]);
    if (!event) return;

    let serialized: string | null = null;
    for (const client of Array.from(uiClients)) {
      if (client.ws.readyState !== 1) {
        uiClients.delete(client);
        continue;
      }
      if (matchesRevocationEvent(client, event)) {
        uiClients.delete(client);
        try {
          client.ws.close(4403, 'revoked');
        } catch {}
        continue;
      }
      if (!client.orgs.has(event.organization_id)) continue;
      const buffered = Number(client.ws.bufferedAmount || 0);
      if (buffered > CLOSE_UI_BUFFERED_BYTES) {
        uiClients.delete(client);
        try {
          client.ws.close(1008, 'slow-consumer');
        } catch {}
        continue;
      }
      if (buffered > MAX_UI_BUFFERED_BYTES) continue;
      if (!serialized) serialized = JSON.stringify({ type: 'event', payload: event });
      try {
        client.ws.send(serialized);
      } catch {}
    }
  }

  async teardownIfIdle() {
    if (uiClients.size > 0) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const current = this.listener;
    this.listener = null;
    if (current) await current.close().catch(() => {});
  }

  async stop() {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const current = this.listener;
    this.listener = null;
    if (current) await current.close().catch(() => {});
  }
}

const uiEventHub = new UiEventHub();

export async function closeUiGateway() {
  clearInterval(jtiGc);
  for (const client of Array.from(uiClients)) {
    try {
      client.ws.close(1001, 'shutdown');
    } catch {}
  }
  uiClients.clear();
  await uiEventHub.stop();
}

export async function acceptUiSocket(
  ws: any,
  request: { headers: Record<string, unknown> },
  _url?: URL,
  preAuthClaims?: any,
) {
  const claims = preAuthClaims ?? authenticateUiUpgrade(request);
  if (!claims || claims.kind !== 'ui') {
    ws.close(4401, 'unauthorized');
    return;
  }

  const claimedOrgs = Array.isArray(claims.organizationIds) ? claims.organizationIds.map(String) : [];
  if (claimedOrgs.some((id) => !UUID_RE.test(id)) || (!claims.tenantId && claims.role !== 'platform_owner')) {
    ws.close(4403, 'forbidden');
    return;
  }

  const active = await verifyActivePrincipal(claims).catch(() => false);
  if (!active) {
    ws.close(4403, 'revoked');
    return;
  }

  // shortcut: the organization list is fixed when the socket opens; new organizations stream after a reconnect.
  const client: UiClient = { ws, claims, orgs: new Set(claimedOrgs) };

  ws.on('message', () => {
    try {
      ws.close(4400, 'unexpected-client-frame');
    } catch {}
  });

  ws.once('close', () => {
    uiClients.delete(client);
    void uiEventHub.teardownIfIdle();
  });

  if (ws.readyState !== 1) return;
  uiClients.add(client);
  await uiEventHub.ensureStarted();
  if (ws.readyState !== 1) {
    uiClients.delete(client);
    await uiEventHub.teardownIfIdle();
    return;
  }
  ws.send(
    JSON.stringify({
      type: 'welcome',
      payload: {
        actorId: claims.actorId,
        organizationIds: claimedOrgs,
        serverTime: new Date().toISOString(),
      },
    }),
  );
}
