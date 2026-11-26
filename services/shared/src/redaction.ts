const SECRET_KEYS = /password|passwd|pwd|secret|token|authorization|cookie|api[-_]?key|connection[-_]?string|credential|private[-_]?key|access[-_]?key|session[-_]?id|signing[-_]?key|encryption[-_]?key|account[-_]?key/i;
const URI_USERINFO = /([a-z][a-z0-9+.-]*:\/\/)[^@\s/]+@/ig;
const CONNECTION_STRING = /((?:password|pwd|accountkey|sharedaccesskey|sas)\s*=\s*)[^;\s"']+/ig;
const BEARER_OR_BASIC = /((?:bearer|basic)\s+)[A-Za-z0-9._~+\/=-]+/ig;
const COOKIE_HEADER = /((?:set-)?cookie\s*[:=]\s*)[^\r\n]+/ig;
const API_KEY = /(x-api-key\s*[:=]\s*)[^\s,;]+/ig;
const AR_ENROLLMENT_TOKEN = /\b(arenr_)[A-Za-z0-9_-]{8,}/g;
const AR_API_KEY_TOKEN = /\b(ar_)(?=[A-Za-z0-9_-]*[A-Z0-9-])[A-Za-z0-9_-]{12,}/g;

export function redactText(value, maxBytes = 65536) {
  let text = String(value ?? '')
    .replace(URI_USERINFO, '$1***REDACTED***@')
    .replace(CONNECTION_STRING, '$1***REDACTED***')
    .replace(BEARER_OR_BASIC, '$1***REDACTED***')
    .replace(COOKIE_HEADER, '$1***REDACTED***')
    .replace(API_KEY, '$1***REDACTED***')
    .replace(AR_ENROLLMENT_TOKEN, '$1***REDACTED***')
    .replace(AR_API_KEY_TOKEN, '$1***REDACTED***');
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.length > maxBytes) {
    let end = Math.max(0, maxBytes);
    while (end > 0 && end < buffer.length && (buffer[end] & 0xc0) === 0x80) {
      end -= 1;
    }
    text = buffer.subarray(0, end).toString('utf8') + '\n...[TRUNCATED]';
  }
  return text;
}

export function redactObject(value, depth = 0) {
  if (depth > 12) return '[DEPTH_LIMIT]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactText(value);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 500).map((item) => redactObject(item, depth + 1));
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = SECRET_KEYS.test(key) ? '***REDACTED***' : redactObject(item, depth + 1);
  }
  return out;
}
