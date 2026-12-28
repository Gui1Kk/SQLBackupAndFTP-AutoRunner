import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// Provide synthetic test secrets before dynamically importing modules that read config.ts.
Object.assign(process.env, {
  NODE_ENV: process.env.NODE_ENV || 'test',
  DATABASE_URL: process.env.DATABASE_URL || 'postgres://autorunner:test@127.0.0.1:5432/autorunner_test',
  BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET || 'test-better-auth-secret-32-chars-minimum',
  AGENT_SECRET_PEPPER: process.env.AGENT_SECRET_PEPPER || 'test-agent-secret-pepper-32-chars-min',
  REALTIME_SIGNING_SECRET: process.env.REALTIME_SIGNING_SECRET || 'test-realtime-signing-secret-32-chars',
  INTERNAL_SERVICE_SECRET: process.env.INTERNAL_SERVICE_SECRET || 'test-internal-service-secret-32-chars',
  WEBHOOK_ENCRYPTION_KEY: process.env.WEBHOOK_ENCRYPTION_KEY || 'test-webhook-encryption-key-32-chars',
});

const { isBlockedIp, resolveWebhookTarget } = await import('../services/shared/src/ssrf.ts');
const {
  randomToken,
  sha256,
  hmacSha256,
  hashAgentSecret,
  timingSafeHexEqual,
  stableJson,
  payloadHash,
  signCompactToken,
  verifyCompactToken,
  encryptSecret,
  decryptSecret,
} = await import('../services/shared/src/crypto.ts');
const { encodeCursor, decodeCursor, clampPageSize, parseCursorTimestamp } = await import('../services/shared/src/pagination.ts');
const { redactText, redactObject } = await import('../services/shared/src/redaction.ts');
const { id, normalizeSlug } = await import('../services/shared/src/ids.ts');
const {
  PROTOCOL_VERSION,
  AGENT_MESSAGE_TYPES,
  COMMAND_TYPES,
  SERVER_MESSAGE_TYPES,
  envelope,
  validateEnvelope,
} = await import('../services/shared/src/agent-protocol.ts');
const { DomainError, problem } = await import('../services/shared/src/problem.ts');
const { config } = await import('../services/shared/src/config.ts');

test('Production variables naming the retired Central host resolve to the current one', () => {
  const run = spawnSync(process.execPath, ['--input-type=module', '-e',
    "const {config:c}=await import('./services/shared/src/config.ts');console.log(JSON.stringify([c.betterAuthUrl,c.publicBaseUrl,c.publicWsUrl,c.trustedOrigins]))"], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      BETTER_AUTH_URL: 'https://alpha-autorunner.vercel.app',
      PUBLIC_BASE_URL: 'https://alpha-autorunner.vercel.app',
      PUBLIC_WS_URL: 'wss://alpha-autorunner.vercel.app/ws/agent',
      TRUSTED_ORIGINS: 'https://alpha-autorunner.vercel.app,https://example.com',
    },
  });
  const current = 'https://autorunner-sql.vercel.app';
  assert.deepEqual(JSON.parse(run.stdout), [current, current, 'wss://autorunner-sql.vercel.app/ws/agent', [current, 'https://example.com']]);
});

test('SSRF: isBlockedIp blocks private, loopback, link-local, CGNAT, reserved IPv4 and IPv6 ranges', () => {
  const blocked = [
    '127.0.0.1',
    '10.0.0.5',
    '172.16.0.1',
    '172.31.255.254',
    '192.168.1.10',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '192.0.2.1',
    '198.18.0.1',
    '203.0.113.5',
    '::1',
    '::',
    'fe80::1',
    'fc00::1',
    'fd12:3456::1',
    'ff02::1',
    '2001:db8::1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:10.0.0.1',
    '64:ff9b::7f00:1',
    '64:ff9b::808:808',
    '::7f00:1',
    '2002:7f00:1::',
    '2001::1',
    'fe80::1%eth0',
    '[::1]',
    'not-an-ip',
  ];
  for (const ip of blocked) {
    assert.equal(isBlockedIp(ip), true, `Expected ${ip} to be blocked`);
  }

  const allowed = ['8.8.8.8', '1.1.1.1', '172.15.255.254', '172.32.0.1', '93.184.216.34', '2606:4700:4700::1111', '::ffff:8.8.8.8'];
  for (const ip of allowed) {
    assert.equal(isBlockedIp(ip), false, `Expected ${ip} to be allowed`);
  }
});

test('SSRF: resolveWebhookTarget rejects invalid URLs, credentials, non-HTTPS and local targets', async () => {
  await assert.rejects(() => resolveWebhookTarget('not-a-url'), { code: 'WEBHOOK_URL_INVALID', status: 400 });
  await assert.rejects(() => resolveWebhookTarget('https://user:pass@example.com/hook'), { code: 'WEBHOOK_URL_INVALID', status: 400 });
  await assert.rejects(() => resolveWebhookTarget('http://example.com/hook'), { code: 'WEBHOOK_HTTPS_REQUIRED', status: 400 });
  await assert.rejects(() => resolveWebhookTarget('https://localhost/hook'), { code: 'WEBHOOK_SSRF_BLOCKED', status: 400 });
  await assert.rejects(() => resolveWebhookTarget('https://localhost.localdomain/hook'), { code: 'WEBHOOK_SSRF_BLOCKED', status: 400 });
  await assert.rejects(() => resolveWebhookTarget('https://127.0.0.1/hook'), { code: 'WEBHOOK_SSRF_BLOCKED', status: 400 });
  await assert.rejects(() => resolveWebhookTarget('https://169.254.169.254/latest/meta-data'), { code: 'WEBHOOK_SSRF_BLOCKED', status: 400 });
});

test('Crypto: hashing, stableJson, timingSafeHexEqual, compact tokens and AES-256-GCM encryption', () => {
  const t1 = randomToken(24);
  const t2 = randomToken(24);
  assert.notEqual(t1, t2);
  assert.match(t1, /^[A-Za-z0-9_-]+$/);

  const digest = sha256('autorunner');
  assert.equal(digest.length, 64);
  assert.equal(hmacSha256('payload', 'secret').length, 64);
  assert.equal(hashAgentSecret('agent-secret'), hashAgentSecret('agent-secret'));

  assert.equal(timingSafeHexEqual(digest, digest), true);
  assert.equal(timingSafeHexEqual(digest, digest.toUpperCase()), true);
  assert.equal(timingSafeHexEqual(digest, '0'.repeat(64)), false);
  assert.equal(timingSafeHexEqual('abcd', 'ab'), false);

  assert.equal(stableJson({ b: 2, a: { y: 1, x: [3, 2, 1] } }), '{"a":{"x":[3,2,1],"y":1},"b":2}');
  assert.equal(payloadHash({ b: 1, a: 2 }), payloadHash({ a: 2, b: 1 }));
  assert.notEqual(payloadHash({ arr: [1, 2] }), payloadHash({ arr: [2, 1] }));

  const compact = signCompactToken({ kind: 'ui', actorId: 'u1', role: 'viewer' }, 'unit-secret', 60);
  const verified = verifyCompactToken(compact, 'unit-secret');
  assert.equal(verified?.kind, 'ui');
  assert.equal(verified?.actorId, 'u1');
  assert.ok(verified?.jti);

  const [encPart, sigPart] = compact.split('.');
  const tamperedSig = `${encPart}.${sigPart.slice(0, -1)}${sigPart.endsWith('A') ? 'B' : 'A'}`;
  assert.equal(verifyCompactToken(tamperedSig, 'unit-secret'), null);
  assert.equal(verifyCompactToken(compact, 'wrong-secret'), null);
  assert.equal(verifyCompactToken('malformed', 'unit-secret'), null);
  assert.equal(verifyCompactToken(null, 'unit-secret'), null);

  const expired = signCompactToken({ kind: 'ui' }, 'unit-secret', -10);
  assert.equal(verifyCompactToken(expired, 'unit-secret'), null);

  const cipherA = encryptSecret('super-secret-value');
  const cipherB = encryptSecret('super-secret-value');
  assert.ok(cipherA.startsWith('v2.'));
  assert.notEqual(cipherA, cipherB);
  assert.equal(decryptSecret(cipherA), 'super-secret-value');
  assert.equal(decryptSecret(cipherB), 'super-secret-value');
  assert.throws(() => decryptSecret('v1.bad.data'), /Segredo criptografado inválido/);
  assert.throws(() => decryptSecret(`${cipherA}tampered`));
});

test('Pagination: cursor roundtrip, invalid cursor handling and clampPageSize bounds', () => {
  const row = { createdAt: '2026-11-25T10:00:00.000Z', id: '00000000-0000-4000-8000-000000000001' };
  const cursor = encodeCursor(row);
  assert.deepEqual(decodeCursor(cursor), row);

  const snakeCursor = encodeCursor({ created_at: row.createdAt, id: row.id });
  assert.deepEqual(decodeCursor(snakeCursor), row);

  const pgFormats = [
    '2026-11-25 14:23:45.123456+00',
    '2026-11-25 14:23:45+00',
    '2026-11-25 11:23:45.123456-03',
    '2026-11-25 14:23:45.123456+05:30',
    '2026-11-25 14:23:45.123456+0000',
    '2026-11-25T14:23:45.123Z',
  ];
  for (const ts of pgFormats) {
    const pgRow = { createdAt: ts, id: row.id };
    assert.deepEqual(decodeCursor(encodeCursor(pgRow)), pgRow);
  }
  assert.equal(parseCursorTimestamp('2026-11-25 14:23:45.123456+00'), Date.parse('2026-11-25T14:23:45.123Z'));
  assert.equal(parseCursorTimestamp('2026-11-25 11:23:45.123456-03'), Date.parse('2026-11-25T14:23:45.123Z'));

  const badTsCursor = encodeCursor({ createdAt: '2026-99-99 14:23:45+00', id: row.id });
  assert.equal(decodeCursor(badTsCursor), null);
  const badInjectCursor = encodeCursor({ createdAt: "2026-11-25 14:23:45+00' OR 1=1--", id: row.id });
  assert.equal(decodeCursor(badInjectCursor), null);

  assert.equal(decodeCursor(null), null);
  assert.equal(decodeCursor(''), null);
  assert.equal(decodeCursor('!!!not-base64url-json!!!'), null);
  assert.equal(decodeCursor(Buffer.from('{"only":1}').toString('base64url')), null);

  assert.equal(clampPageSize(undefined), 50);
  assert.equal(clampPageSize('not-a-number', 25), 25);
  assert.equal(clampPageSize(0), 1);
  assert.equal(clampPageSize(-10), 1);
  assert.equal(clampPageSize(9999), 200);
  assert.equal(clampPageSize(300, 50, 500), 300);
});

test('Redaction: masks credentials in text and objects with depth and array caps', () => {
  const masked = redactText('Server=db;Password=S3cr3t!;Bearer abc.def.ghi;x-api-key: ar_live_12345');
  assert.doesNotMatch(masked, /S3cr3t!/);
  assert.doesNotMatch(masked, /abc\.def\.ghi/);
  assert.doesNotMatch(masked, /ar_live_12345/);
  assert.match(masked, /\*\*\*REDACTED\*\*\*/);

  const truncated = redactText('a'.repeat(100), 20);
  assert.match(truncated, /\.\.\.\[TRUNCATED\]$/);

  const obj = redactObject({
    password: 'p1',
    apiKey: 'k1',
    api_key: 'k2',
    connectionString: 'cs1',
    nested: { authorization: 'Bearer tok', safe: 'ok' },
    items: Array.from({ length: 550 }, (_, i) => i),
  });
  assert.equal(obj.password, '***REDACTED***');
  assert.equal(obj.apiKey, '***REDACTED***');
  assert.equal(obj.api_key, '***REDACTED***');
  assert.equal(obj.connectionString, '***REDACTED***');
  assert.equal(obj.nested.authorization, '***REDACTED***');
  assert.equal(obj.nested.safe, 'ok');
  assert.equal(obj.items.length, 500);

  let deep = { leaf: 'val' };
  for (let i = 0; i < 15; i += 1) deep = { child: deep };
  const redactedDeep = redactObject(deep);
  let cursor = redactedDeep;
  for (let i = 0; i < 13; i += 1) cursor = cursor.child;
  assert.equal(cursor, '[DEPTH_LIMIT]');
});

test('IDs, Agent Protocol and Problem: slug normalization, envelope validation and DomainError', () => {
  assert.match(id(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.equal(normalizeSlug('  São Paulo — Produção #01!  '), 'sao-paulo-producao-01');
  assert.equal(normalizeSlug('a'.repeat(120)).length, 80);

  const env = envelope('hello', { version: '3.8.0' }, 'corr-1');
  assert.equal(env.protocolVersion, PROTOCOL_VERSION);
  assert.equal(validateEnvelope(env, AGENT_MESSAGE_TYPES), null);
  assert.equal(validateEnvelope(envelope('welcome', {}), SERVER_MESSAGE_TYPES), null);
  assert.ok(validateEnvelope(null, AGENT_MESSAGE_TYPES));
  assert.ok(validateEnvelope({ ...env, protocolVersion: 99 }, AGENT_MESSAGE_TYPES));
  assert.ok(validateEnvelope({ ...env, messageId: 'short' }, AGENT_MESSAGE_TYPES));
  assert.ok(validateEnvelope({ ...env, type: 'unknown.msg' }, AGENT_MESSAGE_TYPES));
  assert.ok(validateEnvelope({ ...env, sentAt: 'invalid-date' }, AGENT_MESSAGE_TYPES));
  assert.ok(validateEnvelope({ ...env, payload: null }, AGENT_MESSAGE_TYPES));

  const err = new DomainError('TEST_CODE', 'Falha de teste', 409, { extra: 1 });
  assert.equal(err.name, 'DomainError');
  assert.equal(err.code, 'TEST_CODE');
  assert.equal(err.status, 409);
  assert.deepEqual(err.meta, { extra: 1 });

  let sentStatus = 0;
  let sentType = '';
  let sentBody = null;
  const mockReply = {
    request: { id: 'req-42' },
    code(s) { sentStatus = s; return this; },
    type(t) { sentType = t; return this; },
    send(b) { sentBody = b; return b; },
  };
  problem(mockReply, 422, 'UNPROCESSABLE', 'Inválido', 'Detalhe');
  assert.equal(sentStatus, 422);
  assert.equal(sentType, 'application/problem+json');
  assert.equal(sentBody.type, 'urn:autorunner:problem:UNPROCESSABLE');
  assert.equal(sentBody.traceId, 'req-42');
});

test('Config & Contracts: frozen config defaults, tsconfig typecheck and GraphQL contract alignment', async () => {
  assert.equal(Object.isFrozen(config), true);
  assert.equal(config.offlineAfterSeconds, 90);
  assert.equal(config.graphqlMaxDepth, 10);
  assert.equal(config.graphqlMaxFields, 250);
  assert.equal(config.eventRetentionDays, 90);
  assert.equal(config.webhookMaxAttempts, 8);

  // No hardcoded agent version: it is only set through APPROVED_AGENT_VERSION.
  assert.equal(config.approvedAgentVersion, process.env.APPROVED_AGENT_VERSION ?? null);

  const tsconfig = JSON.parse(fs.readFileSync(path.join(ROOT, 'tsconfig.json'), 'utf8'));
  assert.notEqual(tsconfig.compilerOptions?.noCheck, true);
  assert.equal(tsconfig.compilerOptions?.noEmit, true);
  assert.equal(tsconfig.compilerOptions?.allowImportingTsExtensions, true);

  const schemaText = fs.readFileSync(path.join(ROOT, 'contracts/schema.graphql'), 'utf8');
  const resolversText = fs.readFileSync(path.join(ROOT, 'services/ms-b-query-events/src/resolvers.ts'), 'utf8');
  for (const field of ['me', 'fleetSummary', 'organizations', 'clients', 'client', 'machines', 'machine', 'job', 'executions', 'command', 'audit']) {
    assert.ok(schemaText.includes(field), `schema.graphql missing ${field}`);
    assert.ok(resolversText.includes(`${field}:`), `resolvers.ts missing ${field}`);
  }
  assert.ok(schemaText.includes('events(') && resolversText.includes('events:'), 'Subscription events must align');

  const msbServerText = fs.readFileSync(path.join(ROOT, 'services/ms-b-query-events/src/server.ts'), 'utf8');
  assert.match(msbServerText, /operationBudgetRule\(\s*config\.graphqlMaxDepth\s*,\s*config\.graphqlMaxFields\s*\)/);
  assert.ok(msbServerText.includes('NoSchemaIntrospectionCustomRule'));

  let graphqlPkg = null;
  try {
    graphqlPkg = await import('graphql');
  } catch {
    graphqlPkg = null;
  }
  if (graphqlPkg) {
    const schema = graphqlPkg.buildSchema(schemaText);
    const { typeDefs: runtimeTypeDefs } = await import('../services/ms-b-query-events/src/resolvers.ts');
    const runtimeSchema = graphqlPkg.buildSchema(runtimeTypeDefs);
    const validDoc = graphqlPkg.parse('{ fleetSummary { organizations machines agentsOnline } }');
    assert.deepEqual(graphqlPkg.validate(schema, validDoc), []);
    assert.deepEqual(graphqlPkg.validate(runtimeSchema, validDoc), []);
    const dashboardJobsQuery = graphqlPkg.parse('{ machines(first:10) { edges { node { id jobs { id nativeJobId name jobType metadata } } } } }');
    assert.deepEqual(graphqlPkg.validate(schema, dashboardJobsQuery), []);
    assert.deepEqual(graphqlPkg.validate(runtimeSchema, dashboardJobsQuery), []);
    const executionsQuery = graphqlPkg.parse('query Exec($org:ID,$client:ID,$status:String){ executions(organizationId:$org,clientId:$client,status:$status,first:50) { edges { node { id jobId machineId clientId organizationId commandId backupType status startedAt completedAt durationSeconds exitCode errorCategory summary } } pageInfo { hasNextPage endCursor } } }');
    assert.deepEqual(graphqlPkg.validate(schema, executionsQuery), []);
    assert.deepEqual(graphqlPkg.validate(runtimeSchema, executionsQuery), []);
    const invalidDoc = graphqlPkg.parse('{ nonExistentRootField { id } }');
    assert.ok(graphqlPkg.validate(schema, invalidDoc).length > 0);
  }
});

test('Webhooks: postPinnedWebhook connects to the pinned address on Node 24 and caps the response body', async () => {
  const http = await import('node:http');
  const { postPinnedWebhook } = await import('../services/ms-b-query-events/src/webhooks.ts');
  let seenHost = null;
  const server = http.createServer((req, res) => {
    seenHost = req.headers.host;
    req.resume();
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('x'.repeat(10_000));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const target = { url: new URL(`http://hooks.example.test:${port}/hook`), address: '127.0.0.1', family: 4 };
    const response = await postPinnedWebhook(target, '{"ok":true}', { 'content-type': 'application/json' });
    assert.equal(response.status, 200);
    assert.equal(response.ok, true);
    assert.equal(seenHost, `hooks.example.test:${port}`);
    assert.ok((await response.text()).length <= 2048);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('GraphQL: operationBudgetRule rejects exponential fragment spreads and accepts normal queries', async () => {
  const { buildSchema, parse, validate } = await import('graphql');
  const previousVercel = process.env.VERCEL;
  process.env.VERCEL = '1'; // import server.ts without listening or starting webhook workers
  const { operationBudgetRule } = await import('../services/ms-b-query-events/src/server.ts');
  if (previousVercel === undefined) delete process.env.VERCEL; else process.env.VERCEL = previousVercel;
  const schema = buildSchema('type Node { id: ID! name: String child: Node } type Query { node: Node }');
  const rule = operationBudgetRule(10, 250);

  assert.equal(validate(schema, parse('{ node { id name child { id } } }'), [rule]).length, 0);

  const fragments = ['fragment F0 on Node { id name }'];
  for (let i = 1; i <= 12; i += 1) fragments.push(`fragment F${i} on Node { ...F${i - 1} child { ...F${i - 1} } }`);
  const bomb = `{ node { ...F12 } } ${fragments.join(' ')}`;
  assert.ok(bomb.length < 2048);
  const started = Date.now();
  const errors = validate(schema, parse(bomb), [rule]);
  assert.ok(errors.length > 0, 'fragment bomb must be rejected');
  assert.ok(Date.now() - started < 1000, 'budget check must stay linear in the fragment DAG');
});

test('Crypto: timingSafeHexEqual rejects empty/non-hex input and decryptSecret keeps legacy v1 readable', async () => {
  assert.equal(timingSafeHexEqual('', ''), false);
  assert.equal(timingSafeHexEqual('zz', 'zz'), false);
  const crypto = await import('node:crypto');
  const key = crypto.createHash('sha256').update(config.webhookEncryptionKey).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update('legacy-secret', 'utf8'), cipher.final()]);
  const v1 = `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${data.toString('base64url')}`;
  assert.equal(decryptSecret(v1), 'legacy-secret');
  const parts = encryptSecret('abc').split('.');
  parts[0] = 'v1';
  assert.throws(() => decryptSecret(parts.join('.')));
});

test('Authz: apiKeyHasPermission requires array actions and never honours wildcards', async () => {
  const { apiKeyHasPermission } = await import('../services/shared/src/authz.ts');
  const key = (permissions) => ({ kind: 'apiKey', permissions });
  assert.equal(apiKeyHasPermission(key({ jobs: ['read'] }), 'jobs:read'), true);
  assert.equal(apiKeyHasPermission(key({ jobs: 'read' }), 'jobs:read'), false);
  assert.equal(apiKeyHasPermission(key({ jobs: ['*'] }), 'jobs:read'), false);
  assert.equal(apiKeyHasPermission(key({ '*': ['*'] }), 'jobs:read'), false);
  assert.equal(apiKeyHasPermission(key(['jobs:read']), 'jobs:read'), false);
  assert.equal(apiKeyHasPermission(key({ integrations: ['manage'] }), 'integrations:manage'), false);
});

test('Download: latest stable installer revalidates and falls back to the official release tag', async () => {
  const { createLatestReleaseResolver, GITHUB_LATEST_RELEASE_PAGE, ALLOWED_RELEASE_DOWNLOAD_PREFIX } = await import('../services/ms-a-rest/src/releases.ts');
  let clock = 0;
  const calls = [];
  const responses = [];
  const fetchImpl = async (url, init) => { calls.push({ url, etag: init.headers?.['if-none-match'] }); return responses.shift(); };
  const ok = (body, etag) => ({ ok: true, status: 200, headers: new Headers({ etag }), json: async () => body });
  const asset = `${ALLOWED_RELEASE_DOWNLOAD_PREFIX}v9.9.9/SQLBackupAndFTP-AutoRunner-Setup-v9.9.9.exe`;
  const resolve = createLatestReleaseResolver({ fetchImpl, now: () => clock, ttlMs: 1000, githubToken: null });

  responses.push(ok({ tag_name: 'v9.9.9', assets: [
    { name: 'evil.exe', browser_download_url: 'https://evil.example/evil.exe' },
    { name: 'SQLBackupAndFTP-AutoRunner-Setup-v9.9.9.exe', browser_download_url: asset },
  ] }, '"e1"'));
  const first = await resolve();
  assert.equal(first.downloadUrl, asset);
  assert.equal(first.version, '9.9.9');

  assert.equal((await resolve()).source, 'cache');
  assert.equal(calls.length, 1);

  clock = 2000;
  responses.push({ ok: false, status: 304, headers: new Headers({ etag: '"e1"' }) });
  const revalidated = await resolve();
  assert.equal(calls.at(-1).etag, '"e1"');
  assert.equal(revalidated.downloadUrl, asset);

  clock = 4000;
  responses.push(new Response(null, { status: 403 }), new Response(null, {
    status: 302,
    headers: { location: GITHUB_LATEST_RELEASE_PAGE.replace(/latest$/, 'tag/v9.9.10') },
  }));
  const updated = await resolve();
  assert.equal(calls.at(-1).url, GITHUB_LATEST_RELEASE_PAGE);
  assert.equal(updated.downloadUrl, `${ALLOWED_RELEASE_DOWNLOAD_PREFIX}v9.9.10/SQLBackupAndFTP-AutoRunner-Setup-v9.9.10.exe`);
  assert.equal(updated.version, '9.9.10');

  const cold = createLatestReleaseResolver({ fetchImpl: async () => { throw new Error('offline'); }, now: () => 0, githubToken: null });
  assert.equal(await cold(), null);
});

test('Download: Central sends a binary attachment and keeps upstream redirects private', async (t) => {
  const { buildRestApp } = await import('../services/ms-a-rest/src/app.ts');
  const { GITHUB_LATEST_RELEASE_API, GITHUB_LATEST_RELEASE_PAGE, ALLOWED_RELEASE_DOWNLOAD_PREFIX } = await import('../services/ms-a-rest/src/releases.ts');
  const exe = Buffer.from('MZfixture');
  const asset = `${ALLOWED_RELEASE_DOWNLOAD_PREFIX}v9.9.9/SQLBackupAndFTP-AutoRunner-Setup-v9.9.9.exe`;
  const cdn = 'https://release-assets.githubusercontent.com/fixtures/installer.exe';
  let cdnResponse = () => new Response(exe, { headers: { 'content-type': 'application/octet-stream', 'content-length': String(exe.length) } });
  const sentTo = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    sentTo.push(url);
    if (url === GITHUB_LATEST_RELEASE_API) return new Response(null, { status: 403 });
    if (url === GITHUB_LATEST_RELEASE_PAGE) return new Response(null, { status: 302, headers: { location: './tag/v9.9.9' } });
    if (url === asset) return new Response(null, { status: 302, headers: { location: cdn } });
    if (url === cdn) return cdnResponse();
    throw new Error('Unexpected outbound request');
  });

  const app = await buildRestApp();
  t.after(() => app.close());
  const response = await app.inject({ method: 'GET', url: '/download/windows' });
  assert.deepEqual(sentTo, [GITHUB_LATEST_RELEASE_API, GITHUB_LATEST_RELEASE_PAGE, asset, cdn]);
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.headers.location, undefined);
  assert.equal(response.headers['content-disposition'], 'attachment; filename="SQLBackupAndFTP-AutoRunner-Setup-v9.9.9.exe"');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.deepEqual(response.rawPayload, exe);

  cdnResponse = () => new Response('Temporariamente indisponível', { headers: { 'content-type': 'text/html' } });
  const unavailable = await app.inject({ method: 'GET', url: '/download/windows' });
  assert.equal(unavailable.statusCode, 503);
  assert.equal(unavailable.json().code, 'WINDOWS_INSTALLER_UNAVAILABLE');
  assert.equal(unavailable.headers.location, undefined);
});

test('Jobs: validateJobSpec enforces name, object sections and list limits', async () => {
  const { validateJobSpec, assertJobAvailable, validateTestConnectionPayload } = await import('../services/ms-a-rest/src/domain.ts');
  const bad = (spec, opts) => assert.throws(() => validateJobSpec(spec, opts), { code: 'INVALID_JOB_SPEC', status: 400 });
  assert.deepEqual(validateJobSpec({ name: '  Diário  ', destinations: [{ type: 'ftp' }] }), { name: 'Diário', destinations: [{ type: 'ftp' }] });
  assert.equal(validateJobSpec({ schedule: { daily: true } }, { requireName: false, fallbackName: 'Atual' }).name, 'Atual');
  const normalized = validateJobSpec({
    name: 'Novo Backup',
    connection: { $t: 'local-sql', server: '.\\ALPHASOFTWARE', inheritSecretsFromJobId: 1 },
    backup: {
      databases: 'betaexpress, db2',
      excludeDatabases: ['temp_db'],
      dbTimeout: '00:10:00',
      nativeBackupCompression: true,
    },
    destinations: [{ $t: 'ftp', inheritSecretsFromJobId: 1, inheritSecretsFromDestOrd: 0 }],
  });
  assert.deepEqual(normalized.backup.databases, ['betaexpress', 'db2']);
  assert.deepEqual(normalized.backup.excludeDatabases, ['temp_db']);
  assert.equal(normalized.backup.dbTimeout, 600);
  assert.equal(normalized.backup.nativeBackupCompression, 'Compress');
  assert.equal(validateJobSpec({ name: 'J', backup: { nativeBackupCompression: 'Default', dbTimeout: 0 } }).backup.nativeBackupCompression, 'Default');
  bad({ name: 'RestoreX', jobType: 'restore' });
  bad({ name: 'J', backup: { nativeBackupCompression: 'InvalidEnum' } });
  bad({ name: 'J', connection: { inheritSecretsFromJobId: 0 } });
  bad([]);
  bad({});
  bad({ name: 'x'.repeat(201) });
  bad({ name: 'J', connection: 'Server=x' });
  bad({ name: 'J', destinations: {} });
  bad({ name: 'J', destinations: Array.from({ length: 26 }, () => ({})) });
  bad({ name: 'J', scripts: ['rm -rf'] });
  bad({ name: '' }, { requireName: false, fallbackName: 'Atual' });

  assert.doesNotThrow(() => assertJobAvailable({ job_type: 'Backup', metadata: { selectable: true } }));
  assert.throws(() => assertJobAvailable({ job_type: 'Restore', metadata: { selectable: false } }), { code: 'JOB_UNAVAILABLE', status: 409 });
  assert.throws(() => assertJobAvailable({ job_type: 'Maintenance', metadata: { selectable: false } }), { code: 'JOB_UNAVAILABLE', status: 409 });

  const testConn = validateTestConnectionPayload({ connection: { server: '.\\ALPHASOFTWARE', integratedSecurity: false, userName: 'sa', inheritSecretsFromJobId: 1 } });
  assert.equal(testConn.server, '.\\ALPHASOFTWARE');
  assert.equal(testConn.integratedSecurity, false);
  assert.equal(testConn.inheritSecretsFromJobId, 1);
  assert.throws(() => validateTestConnectionPayload({ connection: { server: '' } }), { code: 'INVALID_CONNECTION_SPEC', status: 400 });

  assert.equal(COMMAND_TYPES.has('getJobEnvironment'), true);
  assert.equal(COMMAND_TYPES.has('testJobConnection'), true);
  assert.equal(SERVER_MESSAGE_TYPES.has('command.getJobEnvironment'), true);
  assert.equal(SERVER_MESSAGE_TYPES.has('command.testJobConnection'), true);
});

test('Central Web handles superseded AbortError cleanly', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT, 'apps/central-web/index.html'), 'utf8');
  const scalarHtml = fs.readFileSync(path.join(ROOT, 'apps/central-web/scalar.html'), 'utf8');
  const webhookHtml = fs.readFileSync(path.join(ROOT, 'apps/central-web/webhook-guide.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'apps/central-web/app.js'), 'utf8');
  assert.equal(indexHtml.includes('/app.js?v=central-web-19'), true);
  assert.equal(indexHtml.includes('/app.css?v=central-web-19'), true);
  assert.equal(scalarHtml.includes('/app.css?v=central-web-19'), true);
  assert.equal(webhookHtml.includes('/app.css?v=central-web-19'), true);
  assert.equal(indexHtml.includes('id="machineSelectControls"'), true);
  assert.equal(indexHtml.includes('id="clientSelectControls"'), true);
  assert.equal(indexHtml.includes('id="executionOrgFilter"'), true);
  assert.equal(indexHtml.includes('id="executionClientFilter"'), true);
  assert.equal(indexHtml.includes('id="executionStatusFilter"'), true);
  assert.equal(indexHtml.includes('id="executionFilter"'), false);
  assert.equal(appJs.includes('function isAbortError('), true);
  assert.equal(appJs.includes('async function openExecutionLog('), true);
  assert.equal(appJs.includes('/log'), true);
  assert.equal(appJs.includes('if (isAbortError(error, req.signal) || !req.isCurrent()) return false;'), true);
  assert.equal(appJs.includes('if (!isAbortError(error)) toast(error.message, 6000, { error: true });'), true);
});

test('Executions REST views expose summary metrics on list and redacted cliOutput only on log view', async () => {
  const { executionView, executionLogView } = await import('../services/ms-a-rest/src/domain.ts');
  const routesText = fs.readFileSync(path.join(ROOT, 'services/ms-a-rest/src/routes.ts'), 'utf8');
  const openApiText = fs.readFileSync(path.join(ROOT, 'contracts/openapi.yaml'), 'utf8');
  assert.ok(routesText.includes("app.get('/api/v1/executions/:executionId/log'"));
  assert.ok(openApiText.includes('/api/v1/executions/{executionId}/log:'));

  const row = {
    id: '00000000-0000-0000-0000-000000000001',
    job_id: '00000000-0000-0000-0000-000000000002',
    machine_id: '00000000-0000-0000-0000-000000000003',
    client_id: '00000000-0000-0000-0000-000000000004',
    organization_id: '00000000-0000-0000-0000-000000000005',
    command_id: '00000000-0000-0000-0000-000000000006',
    source: 'remote',
    backup_type: 'Full',
    status: 'failed',
    started_at: '2026-11-26T12:39:07Z',
    completed_at: '2026-11-26T12:41:36Z',
    duration_seconds: '148.32',
    exit_code: 1,
    error_category: 'destination_error',
    summary: 'Password=supersecret falhou no FTP',
    cli_output: '26/11/2026 12:39:14 Bearer abc123secret Password=passval Erro FTP',
    has_cli_output: true,
    raw_sanitized: {},
  };

  const summary = executionView(row);
  assert.equal(summary.durationSeconds, 148.32);
  assert.equal(summary.errorCategory, 'destination_error');
  assert.equal(summary.completedAt, '2026-11-26T12:41:36Z');
  assert.equal(summary.hasCliOutput, true);
  assert.equal('cliOutput' in summary, false);
  assert.equal('cli_output' in summary, false);
  assert.equal(summary.summary.includes('supersecret'), false);

  const log = executionLogView(row);
  assert.equal(log.executionId, row.id);
  assert.equal(log.durationSeconds, 148.32);
  assert.equal(log.errorCategory, 'destination_error');
  assert.equal(log.cliOutput.includes('abc123secret'), false);
  assert.equal(log.cliOutput.includes('passval'), false);
  assert.ok(log.cliOutput.includes('Erro FTP'));
});

test('Authz: executions:delete permission is granted to support_admin and allowed for API keys', async () => {
  const { ROLE_PERMISSIONS, ALLOWED_API_KEY_PERMISSIONS, hasPermission, apiKeyHasPermission } = await import('../services/shared/src/authz.ts');
  assert.ok(ROLE_PERMISSIONS.support_admin.includes('executions:delete'));
  assert.equal(hasPermission('support_admin', 'executions:delete'), true);
  assert.equal(hasPermission('support_operator', 'executions:delete'), false);
  assert.equal(hasPermission('viewer', 'executions:delete'), false);
  assert.ok(ALLOWED_API_KEY_PERMISSIONS.executions.includes('delete'));
  assert.equal(apiKeyHasPermission({ permissions: { executions: ['read', 'delete'] } }, 'executions:delete'), true);
  assert.equal(apiKeyHasPermission({ permissions: { executions: ['read'] } }, 'executions:delete'), false);
});

test('Central Web shortExecutionSummary returns single job-level message for failures and successes', () => {
  const appJs = fs.readFileSync(path.join(ROOT, 'apps', 'central-web', 'app.js'), 'utf8');
  const m = appJs.match(/function shortExecutionSummary\(execution, jobNameHint = ''\) \{[\s\S]*?\n\}/);
  assert.ok(m, 'shortExecutionSummary must exist in app.js');
  const fn = new Function('executionJobName', `${m[0]}; return shortExecutionSummary;`)(
    (execution) => (execution?.jobId === 'job-1' ? 'Backup 09:00' : execution?.jobId || ''),
  );

  const failedVerbose = fn({
    jobId: 'job-1',
    status: 'failed',
    summary: 'Iniciando o job "Backup 09:00". Erro do Destino: FTP timeout 162.245.185.27 Job "Backup 09:00" finished with "1" errors.',
  });
  assert.equal(failedVerbose, 'Job "Backup 09:00" finished with "1" errors.');

  const failedTruncated = fn({
    jobId: 'job-1',
    status: 'failed',
    summary: 'Iniciando o job "Backup 09:00". 26/11/2026 12:39:43 Erro do Destino: connection timeout...',
  });
  assert.equal(failedTruncated, 'Job "Backup 09:00" foi finalizado com erro(s)');

  const succeededVerbose = fn({
    jobId: 'job-1',
    status: 'succeeded',
    summary: 'Iniciando o job "Backup 09:00". Copia concluída. Job "Backup 09:00" finished successfully.',
  });
  assert.equal(succeededVerbose, 'Job "Backup 09:00" finished successfully.');

  const succeededTruncated = fn({
    jobId: 'job-1',
    status: 'succeeded',
    summary: 'Copia concluída sem texto final',
  });
  assert.equal(succeededTruncated, 'Job "Backup 09:00" concluído com sucesso');
});

test('Central Web schedule UTC <-> local helpers roundtrip cleanly', () => {
  const appJs = fs.readFileSync(path.join(ROOT, 'apps', 'central-web', 'app.js'), 'utf8');
  const fmtMatch = appJs.match(/function formatLocalDatetimeInput\(date\) \{[\s\S]*?\n\}/);
  const u2lMatch = appJs.match(/function utcIsoToLocalInput\(value\) \{[\s\S]*?\n\}/);
  const l2uMatch = appJs.match(/function localInputToUtcIso\(value\) \{[\s\S]*?\n\}/);
  assert.ok(fmtMatch && u2lMatch && l2uMatch, 'schedule timezone helpers must exist in app.js');
  const { utcIsoToLocalInput, localInputToUtcIso } = new Function(
    `${fmtMatch[0]}; ${u2lMatch[0]}; ${l2uMatch[0]}; return { utcIsoToLocalInput, localInputToUtcIso };`,
  )();

  const roundtripUtc = localInputToUtcIso(utcIsoToLocalInput('2025-11-27T13:00:00'));
  assert.equal(roundtripUtc, '2025-11-27T13:00:00');
  const expectedLocal = fmtMatch ? new Date('2025-11-27T13:00:00Z') : null;
  const pad = (n) => String(n).padStart(2, '0');
  const expectedStr = `${expectedLocal.getFullYear()}-${pad(expectedLocal.getMonth() + 1)}-${pad(expectedLocal.getDate())}T${pad(expectedLocal.getHours())}:${pad(expectedLocal.getMinutes())}`;
  assert.equal(utcIsoToLocalInput('2025-11-27T13:00:00'), expectedStr);
});

test('v3.6.0: Remote automation, local logs validators and diagnostic commandView contract', async () => {
  const {
    validateAutomationConfigurePayload,
    validateLocalLogPaths,
    commandView,
  } = await import('../services/ms-a-rest/src/domain.ts');

  for (const name of ['configureAutomation', 'repairAutomation', 'removeAutomation', 'validateAutomation', 'listLocalLogs', 'readLocalLogs', 'deleteLocalLogs']) {
    assert.equal(COMMAND_TYPES.has(name), true, `Missing COMMAND_TYPES entry: ${name}`);
    assert.equal(SERVER_MESSAGE_TYPES.has(`command.${name}`), true, `Missing SERVER_MESSAGE_TYPES entry: command.${name}`);
  }

  const autoSpec = validateAutomationConfigurePayload({
    mode: 'Install',
    jobs: [{ name: 'Backup_SQL', backupType: 'Full', type: 'Backup' }],
    execution: { startupDelayMinutes: 2, retryCount: 1, sqlServiceWaitMode: 'AllAutomaticLocal' },
    logging: { maxSizeMB: 20, keepFiles: 5, retentionDays: 60 },
  });
  assert.equal(autoSpec.mode, 'Install');
  assert.equal(autoSpec.jobs.length, 1);
  assert.throws(() => validateAutomationConfigurePayload({ mode: 'Install', jobs: [{ name: 'R1', type: 'Restore' }] }), { code: 'INVALID_AUTOMATION_SPEC', status: 400 });
  assert.throws(() => validateAutomationConfigurePayload({ mode: 'Install', jobs: [{ name: 'B1' }], execution: { retryCount: 99 } }), { code: 'INVALID_AUTOMATION_SPEC', status: 400 });

  assert.deepEqual(validateLocalLogPaths(['install.log', 'jobs/Backup 01.log']), ['install.log', 'jobs/Backup 01.log']);
  assert.throws(() => validateLocalLogPaths(['../secret.log']), { code: 'INVALID_LOG_PATHS', status: 400 });
  assert.throws(() => validateLocalLogPaths(['C:\\Windows\\win.log']), { code: 'INVALID_LOG_PATHS', status: 400 });
  assert.throws(() => validateLocalLogPaths(['payload.exe']), { code: 'INVALID_LOG_PATHS', status: 400 });

  const diagView = commandView({
    id: '00000000-0000-0000-0000-000000000099',
    type: 'collectDiagnostics',
    status: 'succeeded',
    created_at: '2026-11-27T00:00:00Z',
    expires_at: '2026-11-27T00:15:00Z',
    result: { filename: 'diag.zip', size: 1234, sha256: 'abc', downloadable: true, archiveBase64: 'UEsDBAoAAAAAAA==' },
  });
  assert.equal('archiveBase64' in diagView.result, false);
  assert.equal(diagView.result.downloadable, true);
  assert.equal(diagView.result.downloadPath, '/api/v1/commands/00000000-0000-0000-0000-000000000099/diagnostic-download');
});

test('Account Center validates CPF/CNPJ (alphanumeric included) and sanitizes avatars', async () => {
  const m = await import('../services/shared/src/account.ts');
  assert.equal(m.isValidCpf('529.982.247-25'), true);
  assert.equal(m.isValidCpf('529.982.247-24'), false);
  assert.equal(m.isValidCpf('111.111.111-11'), false);
  assert.equal(m.isValidCnpj('11.222.333/0001-81'), true);
  assert.equal(m.isValidCnpj('11.222.333/0001-80'), false);
  assert.equal(m.isValidCnpj('12.abc.345/01de-35'), true);
  assert.equal(m.normalizeCnpj('12.abc.345/01de-35'), '12ABC34501DE35');

  const be32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  const pngChunk = (type, data) => Buffer.concat([be32(data.length), Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
  const ihdr = Buffer.concat([be32(2), be32(3), Buffer.from([8, 2, 0, 0, 0])]);
  const cleanPng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', ihdr), pngChunk('IDAT', Buffer.from([1, 2, 3])), pngChunk('IEND', Buffer.alloc(0))]);
  const dirtyPng = Buffer.concat([cleanPng.subarray(0, 33), pngChunk('tEXt', Buffer.from('c\0<script>')), cleanPng.subarray(33), Buffer.from('<?php')]);
  const png = m.sanitizeAvatar(dirtyPng, 'image/png');
  assert.deepEqual(png.bytes, cleanPng);
  assert.equal(png.width, 2);
  assert.equal(png.height, 3);

  const seg = (marker, data) => { const h = Buffer.from([0xff, marker, 0, 0]); h.writeUInt16BE(data.length + 2, 2); return Buffer.concat([h, data]); };
  const sof = seg(0xc0, Buffer.from([8, 0, 40, 0, 50, 1, 1, 0x11, 0]));
  const sos = seg(0xda, Buffer.from([1, 1, 0, 0, 63, 0]));
  const scan = Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56]);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe0, Buffer.from('JFIF\0')), seg(0xe1, Buffer.from('Exif\0\0GPS')), seg(0xfe, Buffer.from('comment')), sof, sos, scan, Buffer.from([0xff, 0xd9]), Buffer.from('trailer')]);
  const cleanJpeg = m.sanitizeAvatar(jpeg, 'image/jpeg');
  assert.deepEqual(cleanJpeg.bytes, Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe0, Buffer.from('JFIF\0')), sof, sos, scan, Buffer.from([0xff, 0xd9])]));
  assert.equal(cleanJpeg.width, 50);
  assert.equal(cleanJpeg.height, 40);

  const le32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const riffChunk = (type, data) => Buffer.concat([Buffer.from(type, 'latin1'), le32(data.length), data, data.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]);
  const vp8x = Buffer.from([0x08 | 0x10, 0, 0, 0, 9, 0, 0, 19, 0, 0]);
  const vp8l = Buffer.from([0x2f, 0, 0, 0, 0]);
  const body = Buffer.concat([riffChunk('VP8X', vp8x), riffChunk('VP8L', vp8l), riffChunk('EXIF', Buffer.from('gps!'))]);
  const webp = Buffer.concat([Buffer.from('RIFF'), le32(body.length + 4), Buffer.from('WEBP'), body]);
  const cleanWebp = m.sanitizeAvatar(webp, 'image/webp');
  assert.equal(cleanWebp.bytes.includes(Buffer.from('EXIF')), false);
  assert.equal(cleanWebp.bytes[20] & 0x08, 0);
  assert.equal(cleanWebp.bytes.readUInt32LE(4), cleanWebp.bytes.length - 8);
  assert.equal(cleanWebp.width, 10);
  assert.equal(cleanWebp.height, 20);

  assert.throws(() => m.sanitizeAvatar(Buffer.from('<svg onload="x"/>'), 'image/png'), m.AvatarError);
  assert.throws(() => m.sanitizeAvatar(cleanPng, 'image/jpeg'), m.AvatarError);
  assert.throws(() => m.sanitizeAvatar(Buffer.alloc(m.MAX_AVATAR_BYTES + 1, 1), 'image/png'), m.AvatarError);
  const hugePng = Buffer.from(cleanPng);
  hugePng.writeUInt32BE(5000, 16);
  assert.throws(() => m.sanitizeAvatar(hugePng, 'image/png'), m.AvatarError);
});

test('Platform owner is pinned to a single e-mail hash, never to database rows', async () => {
  const m = await import('../services/shared/src/platform-owner.ts');
  assert.equal(m.isPlatformOwnerEmail('guilhermegdalanhol@gmail.com'), true);
  assert.equal(m.isPlatformOwnerEmail('  GuilhermeGDalanhol@Gmail.com '), true);
  for (const other of ['contato@alphasoftware.com.br', 'guilhermegdalanhol@gmail.co', '', null, undefined, 42]) {
    assert.equal(m.isPlatformOwnerEmail(other), false);
  }
  assert.match(m.platformOwnerSql('$1'), new RegExp(m.PLATFORM_OWNER_EMAIL_SHA256));
  const authz = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../services/shared/src/authz.ts'), 'utf8');
  assert.equal(/role='platform_owner'/.test(authz), false, 'getPrincipal must not read platform_owner from ar_user_roles');
});

test('Docs scripts share one global scope without redeclaring names (API reference must load)', async () => {
  const vm = await import('node:vm');
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../apps/central-web');
  let mounted = false;
  const root = { replaceChildren() {}, classList: { add() {} }, setAttribute() {} };
  const context = vm.createContext({
    document: { documentElement: { dataset: { themeLock: 'dark', theme: 'dark' } }, querySelector: () => root },
    localStorage: { getItem: () => 'light' },
  });
  context.globalThis = context;
  context.Scalar = { createApiReference: (_el, options) => { mounted = options.darkMode === true; } };
  for (const file of ['docs-theme.js', 'scalar-init.js']) vm.runInContext(fs.readFileSync(path.join(dir, file), 'utf8'), context);
  assert.equal(mounted, true);
  assert.equal(context.document.documentElement.dataset.theme, 'dark');
});
