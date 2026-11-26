import http from 'node:http';
import net from 'node:net';
import { Readable } from 'node:stream';
import { GraphQLError, Kind, NoSchemaIntrospectionCustomRule } from 'graphql';
import { createSchema, createYoga } from 'graphql-yoga';
import { resolvers, stopDomainEventHub, typeDefs } from './resolvers.ts';
import { databaseReady, pool } from '../../shared/src/db.ts';
import { config } from '../../shared/src/config.ts';
import { log } from '../../shared/src/logger.ts';
import { DomainError } from '../../shared/src/problem.ts';
import { startWebhookWorkers } from './webhooks.ts';
import { drainWebhookQueue } from './serverless-webhooks.ts';

process.env.SERVICE_NAME = 'ms-b-query-events';
const abort = new AbortController();
const isDev = config.nodeEnv === 'development';

const MAX_RATE_WINDOW_ENTRIES = 10_000;
const requestWindows = new Map<string, { startedAt: number; count: number }>();
const TRUSTED_PROXY_IPS = new Set(
  String(process.env.TRUSTED_PROXY_IPS || '')
    .split(',')
    .map((x) => normalizeIp(x))
    .filter(Boolean),
);

function normalizeIp(value: unknown): string {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.startsWith('::ffff:')) {
    const v4 = raw.slice(7);
    if (net.isIPv4(v4)) return v4;
  }
  return net.isIP(raw) ? raw : '';
}

function isTrustedProxyIp(ip: string): boolean {
  if (!ip) return false;
  if (TRUSTED_PROXY_IPS.has(ip)) return true;
  if (ip === '127.0.0.1' || ip === '::1') return true;
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  const lower = ip.toLowerCase();
  return lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:');
}

function requestIp(req: http.IncomingMessage): string {
  if (process.env.VERCEL) {
    const vercelIp = normalizeIp(req.headers['x-vercel-forwarded-for']);
    if (vercelIp) return vercelIp;
  }
  const remote = normalizeIp(req.socket?.remoteAddress);
  if (isTrustedProxyIp(remote)) {
    const forwarded = String(req.headers['x-forwarded-for'] || '')
      .split(',')
      .map((x) => normalizeIp(x))
      .filter(Boolean);
    for (let i = forwarded.length - 1; i >= 0; i -= 1) {
      if (!isTrustedProxyIp(forwarded[i])) return forwarded[i];
    }
    const realIp = normalizeIp(req.headers['x-real-ip']);
    if (realIp) return realIp;
  }
  return remote || 'unknown';
}

function evictRequestWindows(now: number) {
  const cutoff = now - 120_000;
  for (const [key, value] of requestWindows) {
    if (value.startedAt < cutoff) requestWindows.delete(key);
  }
  while (requestWindows.size >= MAX_RATE_WINDOW_ENTRIES) {
    const oldestKey = requestWindows.keys().next().value;
    if (oldestKey === undefined) break;
    requestWindows.delete(oldestKey);
  }
}

function allowRequest(ip: string, limit: number): boolean {
  const now = Date.now();
  const current = requestWindows.get(ip);
  if (!current || now - current.startedAt >= 60_000) {
    if (current) requestWindows.delete(ip);
    else if (requestWindows.size >= MAX_RATE_WINDOW_ENTRIES) evictRequestWindows(now);
    requestWindows.set(ip, { startedAt: now, count: 1 });
    return true;
  }
  current.count += 1;
  return current.count <= limit;
}

const requestWindowGc = setInterval(() => {
  const cutoff = Date.now() - 120_000;
  for (const [key, value] of requestWindows) {
    if (value.startedAt < cutoff) requestWindows.delete(key);
  }
}, 60_000);
requestWindowGc.unref?.();

export function operationBudgetRule(maxDepth: number, maxFields: number, maxRootFields = 12) {
  const visitBudget = Math.max(maxFields * 4, 1000);
  return (context: { reportError: (err: GraphQLError) => void }) => ({
    Document(node: { definitions: readonly any[] }) {
      const fragments = new Map(
        node.definitions
          .filter((d) => d.kind === Kind.FRAGMENT_DEFINITION)
          .map((d) => [d.name.value, d]),
      );
      const operations = node.definitions.filter((d) => d.kind === Kind.OPERATION_DEFINITION);

      for (const operation of operations) {
        const state = { visits: 0, budgetExceeded: false };
        const memo = new Map<string, { maxDepth: number; cost: number }>();
        const fragmentStack = new Set<string>();

        const measureSelectionSet = (selectionSet: any, depth: number): { maxDepth: number; cost: number } => {
          if (!selectionSet) return { maxDepth: depth - 1, cost: 0 };
          let deepest = depth;
          let cost = 0;

          for (const selection of selectionSet.selections) {
            state.visits += 1;
            if (state.visits > visitBudget) {
              state.budgetExceeded = true;
              return { maxDepth: deepest, cost: maxFields + 1 };
            }

            if (selection.kind === Kind.FIELD) {
              cost = Math.min(maxFields + 1, cost + 1);
              if (depth > maxDepth) {
                deepest = Math.max(deepest, depth);
              } else if (selection.selectionSet) {
                const sub = measureSelectionSet(selection.selectionSet, depth + 1);
                deepest = Math.max(deepest, sub.maxDepth);
                cost = Math.min(maxFields + 1, cost + sub.cost);
              }
            } else if (selection.kind === Kind.INLINE_FRAGMENT) {
              cost = Math.min(maxFields + 1, cost + 1);
              if (depth > maxDepth) {
                deepest = Math.max(deepest, depth);
              } else if (selection.selectionSet) {
                const sub = measureSelectionSet(selection.selectionSet, depth + 1);
                deepest = Math.max(deepest, sub.maxDepth);
                cost = Math.min(maxFields + 1, cost + sub.cost);
              }
            } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
              cost = Math.min(maxFields + 1, cost + 1);
              const name = selection.name.value;
              if (fragmentStack.has(name)) continue;
              const fragment = fragments.get(name);
              if (!fragment) continue;
              if (depth > maxDepth) {
                deepest = Math.max(deepest, depth);
                continue;
              }
              const key = `${name}:${depth}`;
              let sub = memo.get(key);
              if (!sub) {
                fragmentStack.add(name);
                sub = measureSelectionSet(fragment.selectionSet, depth + 1);
                fragmentStack.delete(name);
                memo.set(key, sub);
              }
              deepest = Math.max(deepest, sub.maxDepth);
              cost = Math.min(maxFields + 1, cost + sub.cost);
            }

            if (state.budgetExceeded || deepest > maxDepth || cost > maxFields) {
              return { maxDepth: deepest, cost };
            }
          }
          return { maxDepth: deepest, cost };
        };

        const rootMemo = new Map<string, number>();
        const rootStack = new Set<string>();
        let rootVisits = 0;
        const countRootFields = (selectionSet: any): number => {
          if (!selectionSet) return 0;
          let total = 0;
          for (const selection of selectionSet.selections) {
            rootVisits += 1;
            if (rootVisits > visitBudget) return maxRootFields + 1;
            if (selection.kind === Kind.FIELD) {
              if (selection.name.value !== '__typename') total += 1;
            } else if (selection.kind === Kind.INLINE_FRAGMENT) {
              total += countRootFields(selection.selectionSet);
            } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
              const name = selection.name.value;
              if (rootStack.has(name)) continue;
              const fragment = fragments.get(name);
              if (!fragment) continue;
              let cached = rootMemo.get(name);
              if (cached === undefined) {
                rootStack.add(name);
                cached = countRootFields(fragment.selectionSet);
                rootStack.delete(name);
                rootMemo.set(name, cached);
              }
              total += cached;
            }
            if (total > maxRootFields) return maxRootFields + 1;
          }
          return total;
        };

        const rootFields = countRootFields(operation.selectionSet);
        if (rootFields > maxRootFields) {
          context.reportError(
            new GraphQLError(`Consulta excede limite de ${maxRootFields} campos raiz.`, { nodes: [operation] }),
          );
        }

        const result = measureSelectionSet(operation.selectionSet, 1);
        if (result.maxDepth > maxDepth) {
          context.reportError(
            new GraphQLError(`Consulta excede profundidade máxima ${maxDepth}.`, { nodes: [operation] }),
          );
        }
        if (state.budgetExceeded || result.cost > maxFields) {
          context.reportError(
            new GraphQLError(`Consulta excede limite de ${maxFields} campos.`, { nodes: [operation] }),
          );
        }
      }
    },
  });
}

function sanitizeValidationMessage(message: string) {
  if (isDev) return message;
  return message.replace(/\s*Did you mean [^?]+\?/g, '');
}

const requestFlags = new WeakMap<object, { isMutation: boolean }>();

const validationPlugin = {
  onValidate({ addValidationRule }: { addValidationRule: (rule: any) => void }) {
    addValidationRule(operationBudgetRule(config.graphqlMaxDepth, config.graphqlMaxFields));
    if (!isDev && !config.graphqlAllowIntrospection) {
      addValidationRule(NoSchemaIntrospectionCustomRule);
    }
  },
  onExecute({ args }: { args: any }) {
    if (args?.operation?.operation === 'mutation' && args?.contextValue?._flags) {
      args.contextValue._flags.isMutation = true;
    }
  },
  onResultProcess({ result, setResult }: { result: any; setResult: (r: any) => void }) {
    if (isDev || !result || !Array.isArray(result.errors) || !result.errors.length) return;
    const sanitizedErrors = result.errors.map((err: any) => {
      if (!(err instanceof GraphQLError)) return err;
      const clean = sanitizeValidationMessage(err.message);
      if (clean === err.message) return err;
      return new GraphQLError(clean, {
        nodes: err.nodes,
        positions: err.positions,
        path: err.path,
        extensions: err.extensions,
      });
    });
    setResult({ ...result, errors: sanitizedErrors });
  },
};

const yoga = createYoga({
  schema: createSchema({ typeDefs, resolvers }),
  graphqlEndpoint: '/graphql',
  graphiql: isDev,
  maskedErrors: isDev
    ? false
    : {
        maskError(error, message) {
          const original = (error as { originalError?: unknown })?.originalError;
          if (original instanceof DomainError) {
            return new GraphQLError(original.message, {
              nodes: (error as GraphQLError).nodes,
              path: (error as GraphQLError).path,
              extensions: {
                code: original.code,
                http: { status: original.status },
              },
            });
          }
          if (original) {
            return new GraphQLError('Erro interno ao processar consulta.', {
              path: (error as GraphQLError).path,
              extensions: { code: 'INTERNAL_ERROR' },
            });
          }
          const clean = sanitizeValidationMessage(
            error instanceof Error ? error.message : String(message || 'Consulta inválida.'),
          );
          return new GraphQLError(clean, {
            nodes: (error as GraphQLError).nodes,
            source: (error as GraphQLError).source,
            positions: (error as GraphQLError).positions,
            path: (error as GraphQLError).path,
            extensions: (error as GraphQLError).extensions,
          });
        },
      },
  context: ({ req, request }: any) => {
    const flags = { isMutation: false };
    if (req) requestFlags.set(req, flags);
    return { request, signal: request.signal, _flags: flags };
  },
  cors: { origin: config.trustedOrigins, credentials: true, allowedHeaders: ['content-type', 'authorization', 'x-api-key'] },
  plugins: [validationPlugin],
});

function readLimitedBody(req: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let finished = false;

    const cleanup = () => {
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('error', onError);
      req.removeListener('aborted', onAborted);
    };

    const onData = (chunk: Buffer) => {
      if (finished) return;
      total += chunk.length;
      if (total > maxBytes) {
        finished = true;
        cleanup();
        const err = new Error('Corpo GraphQL excede o limite permitido.') as Error & { status?: number };
        err.status = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    };

    const onEnd = () => {
      if (finished) return;
      finished = true;
      cleanup();
      resolve(Buffer.concat(chunks));
    };

    const onError = (err: Error) => {
      if (finished) return;
      finished = true;
      cleanup();
      reject(err);
    };

    const onAborted = () => {
      if (finished) return;
      finished = true;
      cleanup();
      const err = new Error('Requisição abortada pelo cliente.') as Error & { status?: number };
      err.status = 499;
      reject(err);
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
  });
}

let vercelWaitUntilPromise: Promise<((p: Promise<unknown>) => void) | null> | null = null;
function getVercelWaitUntil() {
  if (!vercelWaitUntilPromise) {
    vercelWaitUntilPromise = import('@vercel/functions' as string)
      .then((mod: any) => (typeof mod?.waitUntil === 'function' ? mod.waitUntil : null))
      .catch(() => null);
  }
  return vercelWaitUntilPromise;
}

const server = http.createServer(async (req, res) => {
  if (req.url === '/health/live') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ status: 'ok', service: 'ms-b' }));
  }
  if (req.url === '/health/ready') {
    const ok = await databaseReady();
    res.writeHead(ok ? 200 : 503, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ status: ok ? 'ready' : 'not-ready' }));
  }
  if (!String(req.url || '').startsWith('/graphql')) {
    res.writeHead(404);
    return res.end();
  }
  const contentLength = Number(req.headers['content-length'] || 0);
  if (Number.isFinite(contentLength) && contentLength > config.graphqlMaxBodyBytes) {
    res.writeHead(413, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ errors: [{ message: 'Corpo GraphQL excede o limite permitido.' }] }));
  }
  if (!allowRequest(requestIp(req), config.graphqlRequestsPerMinute)) {
    res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '60' });
    return res.end(JSON.stringify({ errors: [{ message: 'Limite de requisições excedido.' }] }));
  }

  let targetReq: any = req;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    if (req.readableEnded) {
      const rawBody = (req as any).rawBody ?? (req as any).body;
      const byteSize = rawBody == null
        ? 0
        : Buffer.isBuffer(rawBody)
          ? rawBody.length
          : Buffer.byteLength(typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody));
      if (byteSize > config.graphqlMaxBodyBytes) {
        res.writeHead(413, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ errors: [{ message: 'Corpo GraphQL excede o limite permitido.' }] }));
      }
    } else {
      try {
        const bodyBuffer = await readLimitedBody(req, config.graphqlMaxBodyBytes);
        targetReq = Object.assign(Readable.from(bodyBuffer.length ? [bodyBuffer] : []), {
          headers: req.headers,
          method: req.method,
          url: req.url,
          socket: req.socket,
          connection: req.connection,
          httpVersion: req.httpVersion,
          httpVersionMajor: req.httpVersionMajor,
          httpVersionMinor: req.httpVersionMinor,
          complete: true,
        });
      } catch (error) {
        const status = (error as { status?: number })?.status;
        if (status === 413) {
          if (!res.headersSent) res.writeHead(413, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ errors: [{ message: 'Corpo GraphQL excede o limite permitido.' }] }));
        }
        if (!res.writableEnded) res.destroy();
        return;
      }
    }
  }

  await yoga(targetReq, res);

  if (process.env.VERCEL && requestFlags.get(targetReq)?.isMutation) {
    const waitUntil = await getVercelWaitUntil();
    const drain = drainWebhookQueue(5).catch((error) =>
      log('warn', 'webhook_opportunistic_drain_failed', { error: (error as Error).message }),
    );
    if (waitUntil) waitUntil(drain);
    else await drain;
  }
});

if(!process.env.VERCEL){
  const stopWebhooks = startWebhookWorkers(abort.signal);
  server.listen(config.msBPort, config.serviceHost, () => log('info', 'ms_b_listening', { port: config.msBPort }));
  async function shutdown(signal: string) {
    log('info', 'shutdown', { signal });
    abort.abort();
    clearInterval(requestWindowGc);
    await Promise.allSettled([
      stopWebhooks(),
      stopDomainEventHub(),
      new Promise((resolve) => server.close(resolve)),
    ]);
    await pool.end();
    process.exit(0);
  }
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => void shutdown(sig));
}

export default server;
