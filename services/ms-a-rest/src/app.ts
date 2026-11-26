import path from 'node:path';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { fromNodeHeaders } from 'better-auth/node';
import { auth } from './auth.ts';
import { registerRoutes } from './routes.ts';
import { config } from '../../shared/src/config.ts';
import { DomainError } from '../../shared/src/problem.ts';
import { log } from '../../shared/src/logger.ts';
import { drainWebhookQueue } from '../../ms-b-query-events/src/serverless-webhooks.ts';

declare module 'fastify' {
  interface FastifyRequest {
    startedAt?: number;
  }
}

let cachedWaitUntil;
async function getWaitUntil() {
  if (cachedWaitUntil !== undefined) return cachedWaitUntil;
  try {
    const mod = await import('@vercel/functions');
    cachedWaitUntil = typeof mod.waitUntil === 'function' ? mod.waitUntil : null;
  } catch {
    cachedWaitUntil = null;
  }
  return cachedWaitUntil;
}

export async function buildRestApp() {
  const app = Fastify({
    logger: false,
    bodyLimit: 1024 * 1024,
    trustProxy: config.trustProxy,
    requestTimeout: 30_000,
    keepAliveTimeout: 72_000,
  });
  await app.register(cors, {
    origin: (origin, cb) => {
      if (!origin || config.trustedOrigins.includes(origin)) cb(null, true);
      else cb(new DomainError('ORIGIN_FORBIDDEN', 'Origin não confiável.', 403), false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['content-type', 'authorization', 'x-api-key', 'idempotency-key', 'x-requested-with'],
  });
  await app.register(helmet, { global: true, contentSecurityPolicy: false });
  await app.register(rateLimit, { global: true, max: 300, timeWindow: '1 minute', skipOnError: false });
  await app.register(swagger, {
    mode: 'static',
    specification: {
      path: './contracts/openapi.yaml',
      baseDir: path.resolve('contracts'),
      postProcessor: (document) => ({ ...document, servers: [{ url: config.publicBaseUrl }] }),
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs', uiConfig: { docExpansion: 'list', deepLinking: true } });

  app.addHook('onRequest', async (req) => {
    req.startedAt = Date.now();
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && req.headers.cookie && !req.headers['x-api-key']) {
      const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
      if (secFetchSite && !['same-origin', 'none'].includes(secFetchSite)) {
        const origin = req.headers.origin;
        if (!(secFetchSite === 'same-site' && origin && config.trustedOrigins.includes(origin))) {
          throw new DomainError('CSRF_REJECTED', 'Requisição cross-site com cookie bloqueada.', 403);
        }
      }
    }
  });
  app.addHook('onResponse', async (req, reply) => {
    log('info', 'http_request', {
      requestId: req.id,
      method: req.method,
      url: req.url,
      statusCode: reply.statusCode,
      durationMs: Date.now() - (req.startedAt || Date.now()),
      ip: req.ip,
    });
    if (process.env.VERCEL && ['POST', 'PATCH', 'DELETE'].includes(req.method) && reply.statusCode < 500) {
      const drainPromise = drainWebhookQueue(5).catch((error) =>
        log('warn', 'webhook_opportunistic_drain_failed', { error: error.message })
      );
      const waitUntil = await getWaitUntil();
      if (waitUntil) waitUntil(drainPromise);
      else await drainPromise;
    }
  });

  app.route({
    method: ['GET', 'POST'],
    url: '/api/auth/*',
    config: { rateLimit: { max: 100, timeWindow: '1 minute' } },
    async handler(request, reply) {
      let url;
      try {
        url = new URL(request.url, config.betterAuthUrl);
      } catch {
        throw new DomainError('INVALID_URL', 'URL de autenticação inválida.', 400);
      }
      let decodedPathname;
      try {
        decodedPathname = decodeURIComponent(url.pathname).toLowerCase();
      } catch {
        throw new DomainError('INVALID_URL', 'Codificação percentual inválida na URL.', 400);
      }
      const normalizedPath = path.posix.normalize(decodedPathname).replace(/\/{2,}/g, '/');
      // API-key and organization administration are intentionally exposed only through
      // the Control Plane routes, where our RBAC and organization scoping are enforced.
      if (
        normalizedPath === '/api/auth/api-key' ||
        normalizedPath.startsWith('/api/auth/api-key/') ||
        normalizedPath === '/api/auth/organization' ||
        normalizedPath.startsWith('/api/auth/organization/') ||
        !normalizedPath.startsWith('/api/auth/')
      ) {
        return reply.code(404).type('application/problem+json').send({
          type: 'urn:autorunner:problem:NOT_FOUND',
          title: 'Recurso não encontrado',
          status: 404,
          code: 'NOT_FOUND',
        });
      }
      const headers = fromNodeHeaders(request.headers);
      const init: RequestInit = { method: request.method, headers };
      if (request.body !== undefined && !['GET', 'HEAD'].includes(request.method)) {
        init.body = JSON.stringify(request.body);
        headers.delete('content-length');
        if (!headers.get('content-type')) headers.set('content-type', 'application/json');
      }
      const response = await auth.handler(new Request(url, init));
      reply.status(response.status);
      response.headers.forEach((value, key) => {
        if (key.toLowerCase() !== 'set-cookie') reply.header(key, value);
      });
      for (const cookie of response.headers.getSetCookie()) reply.header('set-cookie', cookie);
      const text = response.body ? await response.text() : '';
      return text ? reply.send(text) : reply.send();
    },
  });

  await registerRoutes(app);
  app.setNotFoundHandler(
    { preHandler: app.rateLimit({ max: 30, timeWindow: '1 minute' }) },
    async (_req, reply) =>
      reply.code(404).type('application/problem+json').send({
        type: 'urn:autorunner:problem:NOT_FOUND',
        title: 'Recurso não encontrado',
        status: 404,
        code: 'NOT_FOUND',
      })
  );
  app.setErrorHandler(async (error: any, req, reply) => {
    if (error instanceof DomainError) {
      return reply.code(error.status).type('application/problem+json').send({
        type: `urn:autorunner:problem:${error.code}`,
        title: error.code,
        status: error.status,
        code: error.code,
        detail: error.message,
        traceId: req.id,
        ...error.meta,
      });
    }
    if (error.validation) {
      return reply.code(400).type('application/problem+json').send({
        type: 'urn:autorunner:problem:VALIDATION_ERROR',
        title: 'Requisição inválida',
        status: 400,
        code: 'VALIDATION_ERROR',
        detail: error.message,
        traceId: req.id,
      });
    }
    if (error.code === '22P02') {
      return reply.code(400).type('application/problem+json').send({
        type: 'urn:autorunner:problem:VALIDATION_ERROR',
        title: 'Parâmetro inválido',
        status: 400,
        code: 'VALIDATION_ERROR',
        detail: 'Formato de parâmetro inválido.',
        traceId: req.id,
      });
    }
    if (error.code === '23503') {
      return reply.code(404).type('application/problem+json').send({
        type: 'urn:autorunner:problem:NOT_FOUND',
        title: 'Recurso não encontrado',
        status: 404,
        code: 'NOT_FOUND',
        detail: 'Referência não encontrada.',
        traceId: req.id,
      });
    }
    if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).type('application/problem+json').send({
        type: 'urn:autorunner:problem:HTTP_ERROR',
        title: error.code || 'Requisição inválida',
        status: error.statusCode,
        code: error.code || 'HTTP_ERROR',
        detail: error.message,
        traceId: req.id,
      });
    }
    log('error', 'unhandled_http_error', {
      requestId: req.id,
      error: error.message,
      stack: config.nodeEnv === 'development' ? error.stack : undefined,
    });
    return reply.code(500).type('application/problem+json').send({
      type: 'urn:autorunner:problem:INTERNAL_ERROR',
      title: 'Erro interno',
      status: 500,
      code: 'INTERNAL_ERROR',
      detail: 'Falha interna não tratada.',
      traceId: req.id,
    });
  });
  await app.ready();
  return app;
}
