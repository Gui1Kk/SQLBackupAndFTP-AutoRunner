import crypto from 'node:crypto';

// The single platform administrator (Guilherme Gonçalves Dalanhol), pinned in code by the SHA-256 of
// the lowercase e-mail. No database row, API key or admin action can grant platform-wide access to
// another account; changing the owner requires a code change and deploy.
export const PLATFORM_OWNER_EMAIL_SHA256 = '8e597a8eb5566e67235e475a8e94ec43ed3f9889337f2fa590d2499c7ee2e642';

export function isPlatformOwnerEmail(email) {
  if (typeof email !== 'string' || !email.trim()) return false;
  const digest = crypto.createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex');
  return crypto.timingSafeEqual(Buffer.from(digest), Buffer.from(PLATFORM_OWNER_EMAIL_SHA256));
}

// SQL predicate that is true only when the given user id is the pinned owner.
export function platformOwnerSql(userIdExpr) {
  return `exists(select 1 from "user" po where po.id=${userIdExpr}
    and encode(sha256(convert_to(lower(trim(po.email)),'UTF8')),'hex')='${PLATFORM_OWNER_EMAIL_SHA256}')`;
}
