import { redactObject } from './redaction.ts';

export function log(level, msg, fields = {}) {
  const safeFields = fields && typeof fields === 'object' ? redactObject(fields) : {};
  const record = {
    ...safeFields,
    ts: new Date().toISOString(),
    level,
    service: process.env.SERVICE_NAME || 'unknown',
    msg,
  };
  const line = JSON.stringify(record);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}
