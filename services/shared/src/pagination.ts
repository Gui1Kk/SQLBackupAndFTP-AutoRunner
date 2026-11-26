const CURSOR_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURSOR_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

export function encodeCursor(row) {
  return Buffer.from(JSON.stringify([row.created_at ?? row.createdAt ?? null, row.id]), 'utf8').toString('base64url');
}
export function decodeCursor(cursor) {
  if (typeof cursor !== 'string' || !cursor || cursor.length > 512) return null;
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!Array.isArray(value) || value.length !== 2) return null;
    const [createdAt, id] = value;
    if (typeof createdAt !== 'string' || typeof id !== 'string') return null;
    if (!CURSOR_ISO_RE.test(createdAt) || Number.isNaN(Date.parse(createdAt))) return null;
    if (!CURSOR_UUID_RE.test(id)) return null;
    return { createdAt, id };
  } catch { return null; }
}
export function clampPageSize(value, fallback = 50, max = 200) {
  const n = Number.parseInt(String(value ?? fallback), 10);
  return Number.isFinite(n) ? Math.max(1, Math.min(n, max)) : fallback;
}
