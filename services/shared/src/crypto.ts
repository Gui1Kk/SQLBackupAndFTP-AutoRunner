import crypto from 'node:crypto';
import { config } from './config.ts';

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function hmacSha256(value, secret) {
  return crypto.createHmac('sha256', secret).update(value).digest('hex');
}

export function hashAgentSecret(secret) {
  return hmacSha256(secret, config.agentSecretPepper);
}

const HEX_REGEX = /^[0-9a-f]+$/i;

export function timingSafeHexEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  if (left.length === 0 || left.length % 2 !== 0 || left.length !== right.length) return false;
  if (!HEX_REGEX.test(left) || !HEX_REGEX.test(right)) return false;
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function stableJson(value) {
  if (value === undefined) return undefined;
  if (value !== null && typeof value === 'object' && typeof value.toJSON === 'function') {
    return stableJson(value.toJSON());
  }
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => {
      const serialized = stableJson(item);
      return serialized === undefined ? 'null' : serialized;
    }).join(',')}]`;
  }
  const entries = [];
  for (const key of Object.keys(value).sort()) {
    const serialized = stableJson(value[key]);
    if (serialized !== undefined) entries.push(`${JSON.stringify(key)}:${serialized}`);
  }
  return `{${entries.join(',')}}`;
}

export function payloadHash(value) {
  return sha256(stableJson(value) ?? 'null');
}

function base64url(input) {
  return Buffer.from(input).toString('base64url');
}

export function signCompactToken(payload, secret = config.realtimeSigningSecret, ttlSeconds = 60) {
  const now = Math.floor(Date.now() / 1000);
  const body = { ...payload, iat: now, exp: now + ttlSeconds, jti: crypto.randomUUID() };
  const encoded = base64url(JSON.stringify(body));
  const signature = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${signature}`;
}

export function verifyCompactToken(token, secret = config.realtimeSigningSecret) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, signature] = parts;
  const expected = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    const now = Math.floor(Date.now() / 1000);
    if (!payload.exp || payload.exp < now) return null;
    return payload;
  } catch {
    return null;
  }
}

// v1 ciphertexts already stored in ar_webhook_endpoints stay readable without AAD.
const WEBHOOK_SECRET_V2_AAD = Buffer.from('autorunner:webhook-secret:v2', 'utf8');

function deriveWebhookKeyV2() {
  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      Buffer.from(config.webhookEncryptionKey, 'utf8'),
      Buffer.alloc(0),
      Buffer.from('autorunner-webhook-secret-v2', 'utf8'),
      32
    )
  );
}

function deriveWebhookKeyV1() {
  return crypto.createHash('sha256').update(config.webhookEncryptionKey).digest();
}

export function encryptSecret(plainText) {
  const key = deriveWebhookKeyV2();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  cipher.setAAD(WEBHOOK_SECRET_V2_AAD);
  const encrypted = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v2.${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptSecret(cipherText) {
  const parts = String(cipherText || '').split('.');
  if (parts.length !== 4) throw new Error('Segredo criptografado inválido.');
  const [version, ivRaw, tagRaw, dataRaw] = parts;
  if (!ivRaw || !tagRaw || !dataRaw || (version !== 'v1' && version !== 'v2')) {
    throw new Error('Segredo criptografado inválido.');
  }
  const iv = Buffer.from(ivRaw, 'base64url');
  const tag = Buffer.from(tagRaw, 'base64url');
  const data = Buffer.from(dataRaw, 'base64url');
  if (iv.length !== 12 || tag.length !== 16) {
    throw new Error('Segredo criptografado inválido.');
  }
  const key = version === 'v2' ? deriveWebhookKeyV2() : deriveWebhookKeyV1();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  if (version === 'v2') decipher.setAAD(WEBHOOK_SECRET_V2_AAD);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}
