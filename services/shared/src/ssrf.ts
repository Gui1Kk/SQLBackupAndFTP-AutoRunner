import dns from 'node:dns/promises';
import net from 'node:net';
import { config } from './config.ts';
import { DomainError } from './problem.ts';

function parseIpv4Num(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const octet = Number.parseInt(part, 10);
    if (octet < 0 || octet > 255) return null;
    num = ((num << 8) | octet) >>> 0;
  }
  return num;
}

function ipv4InCidr(ipNum, baseIp, prefixLen) {
  const baseNum = parseIpv4Num(baseIp);
  if (baseNum === null) return false;
  const mask = prefixLen === 0 ? 0 : (0xffffffff << (32 - prefixLen)) >>> 0;
  return (ipNum & mask) === (baseNum & mask);
}

const BLOCKED_IPV4_CIDRS = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

function isBlockedIpv4Num(ipNum) {
  return BLOCKED_IPV4_CIDRS.some(([base, prefix]) => ipv4InCidr(ipNum, base, prefix));
}

function parseIpv6BigInt(ip) {
  let normalized = ip.toLowerCase();
  if (normalized.includes('.')) {
    const lastColon = normalized.lastIndexOf(':');
    if (lastColon === -1) return null;
    const v4 = parseIpv4Num(normalized.slice(lastColon + 1));
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':').filter((x) => x.length > 0) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':').filter((x) => x.length > 0) : [];
  let groups;
  if (halves.length === 1) {
    if (left.length !== 8) return null;
    groups = left;
  } else {
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...Array(missing).fill('0'), ...right];
  }
  if (groups.length !== 8) return null;
  let result = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
    result = (result << 16n) | BigInt(Number.parseInt(g, 16));
  }
  return result;
}

function ipv6InCidr(ipBig, baseIp, prefixLen) {
  const baseBig = parseIpv6BigInt(baseIp);
  if (baseBig === null) return false;
  const shift = BigInt(128 - prefixLen);
  return (ipBig >> shift) === (baseBig >> shift);
}

const BLOCKED_IPV6_CIDRS = [
  ['::', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 32],
  ['2001:2::', 48],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
];

export function isBlockedIp(rawIp) {
  if (typeof rawIp !== 'string') return true;
  let ip = rawIp.trim();
  if (!ip || ip.includes('%')) return true;
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  const family = net.isIP(ip);
  if (family === 4) {
    const num = parseIpv4Num(ip);
    return num === null ? true : isBlockedIpv4Num(num);
  }
  if (family === 6) {
    const ipBig = parseIpv6BigInt(ip);
    if (ipBig === null) return true;
    if (ipv6InCidr(ipBig, '::ffff:0:0', 96)) {
      const mappedV4 = Number(ipBig & 0xffffffffn) >>> 0;
      return isBlockedIpv4Num(mappedV4);
    }
    return BLOCKED_IPV6_CIDRS.some(([base, prefix]) => ipv6InCidr(ipBig, base, prefix));
  }
  return true;
}

export async function resolveWebhookTarget(input) {
  let url;
  try { url = new URL(String(input)); } catch { throw new DomainError('WEBHOOK_URL_INVALID','URL de webhook inválida.',400); }
  if (url.username || url.password) throw new DomainError('WEBHOOK_URL_INVALID','Credenciais na URL não são permitidas.',400);
  if (url.protocol !== 'https:' && !(config.webhookAllowHttp && url.protocol === 'http:')) {
    throw new DomainError('WEBHOOK_HTTPS_REQUIRED','Webhook deve usar HTTPS.',400);
  }
  const effectivePort = url.port || (url.protocol === 'https:' ? '443' : '80');
  if (url.protocol === 'https:' && effectivePort !== '443') {
    throw new DomainError('WEBHOOK_PORT_INVALID', 'Apenas a porta 443 é permitida para webhooks HTTPS.', 400);
  }
  if (url.protocol === 'http:' && (!config.webhookAllowHttp || effectivePort !== '80')) {
    throw new DomainError('WEBHOOK_PORT_INVALID', 'Apenas a porta 80 é permitida para webhooks HTTP.', 400);
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const explicitlyAllowed = config.webhookAllowedHosts.map((x) => x.toLowerCase()).includes(host);
  if (['localhost', 'localhost.localdomain'].includes(host)) {
    throw new DomainError('WEBHOOK_SSRF_BLOCKED', 'Destino local bloqueado.', 400);
  }
  let addresses;
  if (net.isIP(host)) {
    addresses = [{ address: host, family: net.isIP(host) }];
  } else {
    try {
      addresses = await dns.lookup(host, { all: true, verbatim: true });
    } catch {
      throw new DomainError('WEBHOOK_DNS_FAILED', 'Destino não resolveu DNS.', 400);
    }
  }
  if (!addresses.length) throw new DomainError('WEBHOOK_DNS_FAILED','Destino não resolveu DNS.',400);
  const acceptable = addresses.filter((x) => !isBlockedIp(x.address));
  if (!acceptable.length || acceptable.length !== addresses.length) {
    throw new DomainError('WEBHOOK_SSRF_BLOCKED','Destino privado/reservado bloqueado.',400);
  }
  // O IP retornado é reutilizado na conexão HTTP. Isso fecha a janela clássica de
  // DNS rebinding entre a validação SSRF e a abertura do socket.
  return { url, address: acceptable[0].address, family: acceptable[0].family, explicitlyAllowed };
}

export async function validateWebhookUrl(input) {
  return (await resolveWebhookTarget(input)).url;
}
