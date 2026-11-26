# MS-B — Query & Events

Serviço responsável pelo endpoint GraphQL (consultas de leitura e subscriptions SSE) e pelo pipeline de entrega assíncrona de webhooks do Control Plane.

## Componentes em `src/`

- `resolvers.ts`: schema GraphQL e resolvers do MS-B (`me`, `fleetSummary`, `organizations`, `clients`, `client`, `machines`, `machine`, `job`, `executions`, `command`, `audit`) com paginação por cursor e subscription `events` baseada em `LISTEN/NOTIFY` do PostgreSQL.
- `server.ts`: servidor HTTP com `graphql-yoga`, limites de profundidade (`GRAPHQL_MAX_DEPTH`), contagem de campos (`GRAPHQL_MAX_FIELDS`), tamanho de corpo (`GRAPHQL_MAX_BODY_BYTES`), rate limit por IP, bloqueio de introspecção em produção e drenagem oportunista de webhooks na Vercel.
- `webhooks.ts`: materialização transacional de entregas a partir da outbox (`ar_outbox_events` / `ar_event_inbox`), assinatura HMAC-SHA256 (`v1`), entrega com validação anti-SSRF e pinning de IP sem redirects automáticos, backoff exponencial com `dead_letter` e limpeza incremental por retenção (`EVENT_RETENTION_DAYS`).
- `serverless-webhooks.ts`: drenagem limitada da fila de webhooks para execução em ambiente serverless.

Referências de arquitetura e contrato: `../../contracts/schema.graphql` e `../../docs/3.0.0-RC/ARQUITETURA.md`.
