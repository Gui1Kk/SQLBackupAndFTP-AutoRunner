import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';

interface PanelFileSpec {
  path: string;
  type: string;
  cache: string;
}

interface CachedAsset {
  data: Buffer;
  etag: string;
}

const FILES = new Map<string, PanelFileSpec>([
  ['index.html', { path: 'apps/central-web/index.html', type: 'text/html; charset=utf-8', cache: 'no-store' }],
  ['app.js', { path: 'apps/central-web/app.js', type: 'text/javascript; charset=utf-8', cache: 'public, max-age=31536000, immutable' }],
  ['app.css', { path: 'apps/central-web/app.css', type: 'text/css; charset=utf-8', cache: 'public, max-age=31536000, immutable' }],
  ['scalar.html', { path: 'apps/central-web/scalar.html', type: 'text/html; charset=utf-8', cache: 'no-store' }],
  ['scalar-init.js', { path: 'apps/central-web/scalar-init.js', type: 'text/javascript; charset=utf-8', cache: 'public, max-age=31536000, immutable' }],
  ['webhook-guide.html', { path: 'apps/central-web/webhook-guide.html', type: 'text/html; charset=utf-8', cache: 'no-store' }],
  ['docs-theme.js', { path: 'apps/central-web/docs-theme.js', type: 'text/javascript; charset=utf-8', cache: 'public, max-age=31536000, immutable' }],
  ['sw.js', { path: 'apps/central-web/sw.js', type: 'text/javascript; charset=utf-8', cache: 'no-cache' }],
]);

const CACHE = new Map<string, CachedAsset>();

const DEFAULT_CSP = "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self' wss://alpha-autorunner.vercel.app";
const SCALAR_CSP = "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net/npm/@scalar/; font-src 'self' https://cdn.jsdelivr.net data:; script-src 'self' https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.84.0/dist/browser/standalone.js; connect-src 'self'";

function matchesEtag(headerValue: string | string[] | undefined, etag: string): boolean {
  if (!headerValue) return false;
  const raw = Array.isArray(headerValue) ? headerValue.join(',') : headerValue;
  return raw.split(',').some((candidate) => {
    const token = candidate.trim();
    return token === '*' || token.replace(/^W\//, '') === etag;
  });
}

function setSecurityHeaders(res: ServerResponse, name: string, entry: PanelFileSpec, etag: string): void {
  res.setHeader('content-type', entry.type);
  res.setHeader('cache-control', entry.cache);
  res.setHeader('etag', etag);
  res.setHeader('strict-transport-security', 'max-age=63072000; includeSubDomains; preload');
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('content-security-policy', name === 'scalar.html' ? SCALAR_CSP : DEFAULT_CSP);
}

async function loadAsset(name: string, entry: PanelFileSpec): Promise<CachedAsset> {
  const existing = CACHE.get(name);
  if (existing) return existing;
  const data = await fs.readFile(path.join(process.cwd(), entry.path));
  const etag = `"${createHash('sha256').update(data).digest('base64url')}"`;
  const asset = { data, etag };
  CACHE.set(name, asset);
  return asset;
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

  let url: URL;
  try {
    url = new URL(req.url || '/', 'https://localhost');
  } catch {
    res.statusCode = 400;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'bad_request' }));
    return;
  }

  const name = url.searchParams.get('file') || 'index.html';
  const entry = FILES.get(name);
  if (!entry) {
    res.statusCode = 404;
    res.setHeader('content-type', 'text/plain; charset=utf-8');
    res.end('Not found');
    return;
  }

  try {
    const asset = await loadAsset(name, entry);
    setSecurityHeaders(res, name, entry, asset.etag);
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
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'panel_asset_unavailable' }));
  }
}
