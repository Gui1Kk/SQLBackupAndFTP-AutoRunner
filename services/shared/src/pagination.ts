const CURSOR_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURSOR_TS_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}(?::?\d{2})?)$/;

export function parseCursorTimestamp(value: string): number {
  const normalized = value
    .replace(' ', 'T')
    .replace(/([+-]\d{2})$/, '$1:00')
    .replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  return Date.parse(normalized);
}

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
    if (!CURSOR_TS_RE.test(createdAt) || Number.isNaN(parseCursorTimestamp(createdAt))) return null;
    if (!CURSOR_UUID_RE.test(id)) return null;
    return { createdAt, id };
  } catch { return null; }
}
export function clampPageSize(value, fallback = 50, max = 200) {
  const n = Number.parseInt(String(value ?? fallback), 10);
  return Number.isFinite(n) ? Math.max(1, Math.min(n, max)) : fallback;
}
