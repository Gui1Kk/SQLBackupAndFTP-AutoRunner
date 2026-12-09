# Arquitetura

## Componentes

| Componente | Local | Responsabilidade |
|---|---|---|
| Core Windows | `modules/AutoRunner.Core.psm1` | detecção do SQLBackupAndFTP, ACL e reparse points, mutexes, config/estado, CLI, export/import de jobs e update |
| Runner | `scripts/Run-SQLBackupAndFTPJob.ps1` | executa jobs no boot (tarefa `SYSTEM`) |
| GUI e instalação | `scripts/Manager.ps1`, `Setup-Wizard.ps1`, `Install-*`, `Uninstall-*` | WinForms em PS 5.1 |
| Updater | `scripts/Check-Updates.ps1`, `Update-AutoRunner.ps1` | GitHub Releases, ETag, SHA-256 e política Authenticode |
| Nativos | `native/setup.c`, `launcher.c`, `msi-bridge.c` | bootstraps em C sem CRT, compilados com clang-cl/lld-link |
| Remote Agent | `agent/remote-control/AutoRunner.RemoteAgent.psm1` | WSS outbound, comandos, cache de deduplicação, auto-update 2–6h |
| MS-A REST | `services/ms-a-rest` | Better Auth, RBAC, organizações/clientes/máquinas, matrícula, comandos, `/download/windows` |
| MS-B | `services/ms-b-query-events` | GraphQL (orçamento de fragments, RBAC por campo), webhooks HMAC com pinning de DNS |
| MS-C | `services/ms-c-realtime` | gateways WebSocket de agente e de UI, despacho de comandos, hub `LISTEN` |
| Compartilhado | `services/shared` | config, crypto, SSRF, authz, redaction, protocolo |
| Central Web | `apps/central-web` | painel estático |
| Adaptadores Vercel | `api/*.ts`, `vercel.json` | funções serverless e headers/CSP |

## Fluxos

- **Comando remoto:**
  1. A REST autentica e cria o comando em `ar_commands`, com o payload cifrado e o outbox na mesma transação.
  2. O MS-C despacha ao agente pelo WSS, decifrando o payload só no envio.
  3. O agente executa, grava o resultado no cache e envia `command.completed`.
  4. O MS-C apaga os segredos do payload e grava o evento.
- **Webhooks:**
  1. O outbox é materializado em `ar_webhook_deliveries`.
  2. O worker reivindica cada entrega com lease e envia o POST com DNS fixado, timeout total e corpo limitado a 2 KB.
  3. Na Vercel, o drain roda com `waitUntil` (`@vercel/functions`).
- **Download**. `/download/windows` entrega o executável da release estável do GitHub com `Content-Disposition: attachment`. O servidor consulta a API ou a página oficial da última release e guarda o resultado por 30 segundos.
- **Auto-update:** o agente (e a tarefa `Check-Updates`) consulta a release, valida o SHA-256 e a política de assinatura e roda o `Update-AutoRunner.ps1 -Silent`.

## Invariantes

As invariantes que não podem regredir estão em `AGENTS.md` ("Regras invariantes").

## Pontos frágeis conhecidos

- Existem dois agendadores de update independentes, ambos a cada 2–6h e como `SYSTEM`: o do Remote Agent e o da tarefa `SQLBackupAndFTP AutoRunner AutoUpdate` (`Check-Updates.ps1`). Isso ainda não foi unificado.
- Com o PostgreSQL fora do ar, a autenticação responde 500 em todas as rotas, inclusive sem credencial.
- Os comandos `--export-job`, `--import-job` e `--delete-job` não foram testados contra uma instalação real do SQLBackupAndFTP.
- A migration `003_scalability_and_integrity.sql` não foi aplicada em um Postgres real durante a revisão.
