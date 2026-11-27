# Contracts 3.6.0

- `openapi.yaml`: contrato REST público do MS-A (OpenAPI 3.1), incluindo os endpoints de sessão/RBAC, integração, descoberta de ambiente e teste de conexão de jobs (`/api/v1/machines/{machineId}/jobs/environment`, `/test-connection`), log sob demanda e exclusão seletiva de execuções remotas (`/api/v1/executions/{executionId}/log`, `/api/v1/executions/delete`), download do instalador (`/download/windows`, `/api/v1/version`), entrega de webhooks HMAC e os handshakes WebSocket `/ws/ui` e `/ws/agent`.
- `schema.graphql`: contrato GraphQL do MS-B usado pelo painel central e integrações de consulta (incluindo `Job.metadata`), cobrindo queries com paginação por cursor e a subscription SSE `events`.
- O protocolo WSS do MS-C também é documentado em `docs/3.0.0-RC/WEBSOCKET_PROTOCOL_DRAFT.md` e validado em runtime pelo código compartilhado `services/shared/src/agent-protocol.ts`.

Better Auth também expõe sua referência OpenAPI própria em `/api/auth/reference` por meio do plugin oficial Open API.
