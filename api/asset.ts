import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';

interface CachedAsset {
  data: Buffer;
  etag: string;
}

let cachedAsset: CachedAsset | null = null;

function matchesEtag(headerValue: string | string[] | undefined, etag: string): boolean {
  if (!headerValue) return false;
  const raw = Array.isArray(headerValue) ? headerValue.join(',') : headerValue;
  return raw.split(',').some((candidate) => {
    const token = candidate.trim();
    return token === '*' || token.replace(/^W\//, '') === etag;
  });
}

async function loadLogo(): Promise<CachedAsset> {
  if (cachedAsset) return cachedAsset;
  const data = await fs.readFile(path.join(process.cwd(), 'assets/AutoRunner.png'));
  const etag = `"${createHash('sha256').update(data).digest('base64url')}"`;
  cachedAsset = { data, etag };
  return cachedAsset;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    res.statusCode = 405;
    res.setHeader('allow', 'GET, HEAD');
    res.setHeader('content-type', 'text/plain; charset=utf-8');
    res.end('Method Not Allowed');
    return;
  }

  try {
    new URL(req.url || '/', 'https://localhost');
  } catch {
    res.statusCode = 400;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'bad_request' }));
    return;
  }

  try {
    const asset = await loadLogo();
    res.setHeader('content-type', 'image/png');
    res.setHeader('cache-control', 'public, max-age=86400, immutable');
    res.setHeader('etag', asset.etag);
    res.setHeader('strict-transport-security', 'max-age=63072000; includeSubDomains; preload');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('content-security-policy', "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'");
    if (matchesEtag(req.headers['if-none-match'], asset.etag)) {
      res.statusCode = 304;
      res.end();
      return;
    }
    res.setHeader('content-length', String(asset.data.byteLength));
    res.statusCode = 200;
    if (method === 'HEAD') {
      res.end();
      return;
    }
    res.end(asset.data);
  } catch {
    res.statusCode = 404;
    res.end();
  }
}
