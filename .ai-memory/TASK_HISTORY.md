# Histórico de tarefas

## 2026-12-28 — 3.7.0: falsos positivos de antivírus e Aplicativos instalados (issue #73)

- Binários nativos com CRT estático, `/GS`, CFG e *load config*; sem `-WindowStyle Hidden`; pasta temporária sem prefixo de ponto. Diagnóstico em `docs/DIAGNOSTICO_ANTIVIRUS.md`. O build nativo passou a exigir Visual C++ e Windows SDK (só Windows).
- `Remove-AutoRunnerLegacyUninstallEntry` elimina a chave `SQLBackupAndFTPAuto` quando o aplicativo está instalado.
- `Sign-Release.ps1` ignora `setup-base.exe`, o que permite assinar os arquivos internos antes de montar o pacote. Assinatura não testada: não há certificado.
- Validação: suítes portáteis e de pacotes; Defender sem detecção em todos os artefatos; no Windows Sandbox, instalação limpa, desinstalação com `/purgedata`, atualização da 3.6.2 com identidade preservada, reparo, `Agent-Enrollment-QA` e `Invoke-QA -Integration`. `GuiSmoke` passa na sessão interativa e falha na sessão 0. Não testado: Windows Server, clique manual no Painel de Controle e nuvem do Defender.

## 2026-12-28 — Domínio da Central e hotfix 3.6.2

- O domínio de produção passou a ser `autorunner-sql.vercel.app`; o antigo responde `DEPLOYMENT_NOT_FOUND`.
- `PR #80`: a Central resolve variáveis de produção que ainda citam o domínio antigo. Antes disso, o login era recusado com `ORIGIN_FORBIDDEN`.
- `3.6.2`: `Get-AutoRunnerControlPlaneUrl` aponta para o domínio atual e `Resolve-AutoRunnerControlPlaneUrl` aceita matrículas antigas sem novo token.
- `Build-Release.py` passou a gerar o `-ControlPlane.zip`, antes montado à mão.
- As suítes V230 e V235 falhavam desde a 3.6.0 por uma asserção desatualizada (4 rodadas de encerramento em vez de 5), não por falta de binário.
- Validação: suítes portáteis, pacotes e, no Windows Sandbox, instalação da 3.6.1, atualização silenciosa para a 3.6.2 com a identidade preservada, `Agent-Enrollment-QA` e `Invoke-QA -Integration`. Não testado: agente com matrícula real conectado à produção e Windows Server.

## 2026-12-28 — Atualização de dependências (`PR #76`)

- `ws` 8.21.1 para 8.23.4, `cross-spawn` 7.0.6 para 7.1.2 e `minimatch` 11.0.9 para 11.0.21.
- **Verificação:** `npm test` 23/23, `tsc` 0 erros, V300 e V301 verdes, `Agent-WebSocket-QA` com o agente PowerShell e smoke do `ws` com as opções do gateway. O gateway completo com PostgreSQL não foi executado.

## 2026-12-27 — Memória do projeto atualizada (PRs #58 a #75)

- `CURRENT_STATE.md` passou a registrar contas, empresas, titularidade, service worker, pendências e issues abertas.
- `AGENTS.md`: a regra de cache da Central Web agora inclui a `VERSION` do `sw.js` e os testes que fixam o número.

## 2026-12-09 — Download direto da última release estável

- A Central entrega o instalador Windows como anexo na rota existente. A resolução da versão usa uma consulta à API do GitHub e, em caso de falha, verifica a tag indicada pela página oficial da última release.
- Os testes cobrem reconhecimento de uma nova tag, entrega do binário e indisponibilidade do instalador.

## 2026-11-27 — Senha mínima, abertura instantânea e documentação da API

- **`PR #69`:** senha mínima de 12 para 6 caracteres no Better Auth, nas rotas, na Central Web e no OpenAPI, a pedido do mantenedor.
- **`PR #71`:** service worker com precache e stale-while-revalidate, snapshot da última tela, tema claro por padrão e ícones de tema e de atualizar. Verificado no Chromium via Playwright contra o backend local.
- **`PR #72`:** a página da documentação da API não carregava porque `docs-theme.js` e `scalar-init.js` declaravam `let theme` no mesmo escopo global. Cada script roda agora em bloco próprio, com teste unitário de regressão. Botões de guia movidos para dentro dos painéis de Integrações.
- **Verificação:** `npm test` 22/22 no `PR #72`; `tsc` 0 erros nos PRs `#69` e `#71`.

## 2026-11-26 — Titularidade e card de contato

- **`PR #59`:** `LICENSE`, README, metadados de build e `Publisher` em nome de Guilherme Gonçalves Dalanhol; identificadores legados `Alpha Software` mantidos.
- **`PR #60`:** `.pyc` commitado por engano removido e `__pycache__` ignorado.
- **`PRs #61` a `#64`:** rótulos acima dos títulos removidos no login; QR Code e link fixo do WhatsApp no card de contato.

## 2026-11-25/26 — Revisão e merge dos PRs #20 a #29 (issues #5 a #19)

- **Objetivo:** revisar cada PR contra os critérios de aceite da sua issue, corrigir o que fosse comprovado e mergear.
- **Correções feitas na revisão:**
  - #26: CI religado, typecheck real e encoding da V22 corrigido.
  - #22: o agente passava `-AutoApply`, que o `Update-AutoRunner.ps1` não declara (`NamedParameterNotFound`).
  - #20: `connect-src` restrito a `'self'` e `wss://alpha-autorunner.vercel.app`.
  - #24: AAD no formato `v2` e testes de SSRF, API key e resolver de release.
  - #25: testes do pinning no Node 24 e do orçamento de fragments.
  - #27: testes da V225 alinhados ao `MemoryStream`.
  - #28: merge com a `main`; rotas de job com autenticação antes do banco e UUID; CLI validada como `SYSTEM`; cache antes do envio; segredos cifrados; UI no padrão do #20; bump do `?v=central-web-3`.
  - #29: 47 erros de `tsc` zerados, `@vercel/functions` adicionado, `locations` do GraphQL trocado por `source`/`positions`.
- **Verificação:** `npm test` 13/13, `tsc` com 0 erros, suítes Python, parse PowerShell, `Invoke-QA` sem `-Integration` e `buildRestApp()` testado via `fastify.inject`.
- **Pendências:** CI bloqueado por cobrança e a validação nativa e real listada em `CURRENT_STATE.md`.
- **Rollback:** cada PR entrou como merge commit; para desfazer, use `git revert -m 1 <merge>`.

## 2026-11-26 — Instruções para agentes e memória

- **Objetivo:** criar `AGENTS.md`, `CLAUDE.md` e `.ai-memory/`.
- **Arquivos:** os três itens acima.

## 2026-11-26 — Correção de descoberta de jobs, filtro de Restore, editor inteligente + Release v3.5.1

- **Objetivo:** corrigir a listagem de jobs no app local e na Central Web, filtrar/bloquear jobs de `Restore`, implementar criação/edição inteligente pela Central Web (instâncias SQL Server, teste de conexão, listagem de bancos, presets de destino, agendamento desligado por padrão e herança local de segredos) e lançar `v3.5.1` Stable (não assinado).
- **Entregas (`PR #34`, `PR` `release/3.5.1`):**
  - `PR #34` (`feat/job-discovery-restore-filter-and-smart-editor`, merge `f1609b1`): correção de cast `[string]$snapshot.DatabasePath`, mapeamento XML `JobInfo`/`JobType=3`, parser estruturado `-listJobs`, exclusão/bloqueio de `Restore` em toda a stack (`JOB_UNAVAILABLE`), comandos `getJobEnvironment`/`testJobConnection`, rotas REST `/jobs/environment` & `/test-connection`, OpenAPI/GraphQL, editor inteligente com `?v=central-web-4` e testes unitários.
  - `release/3.5.1`: bump para `3.5.1`, build nativo + 10 artefatos de release (não assinados), atualização de documentação, checksums em `downloads/` e publicação da tag `v3.5.1` (`--latest`).
- **Pendências fora deste host:** conferência da variável `APPROVED_AGENT_VERSION` no painel da Vercel (`3.5.1` ou removida) e MSI (WiX v4 ausente).

## 2026-11-26 — Hotfix GraphQL cursor + Release v3.5.0 Stable

- **Objetivo:** corrigir erro de produção `CURSOR_INVALID` na Central Web e lançar `v3.5.0` Stable (não assinado) com build LLVM, QA completo local, atualização de documentação e publicação da release.
- **Entregas (`PR #31`, `PR #32`, `PR #33`):**
  - `PR #31` (`fix/pg-timestamptz-cursor`, merge `e0d7512`): `services/shared/src/pagination.ts`, `services/ms-b-query-events/src/resolvers.ts` e `tests/control-plane.unit.test.mjs` passaram a aceitar o formato `timestamptz::text` do PostgreSQL preservando microssegundos na paginação keyset.
  - `PR #32` (`release/3.5.0`, merge `3b181ff`): bump para `3.5.0`, docs completas (`README.md`, `CHANGELOG.md`, `BUILDING.md`, `docs/RELEASES.md`, `docs/NOTAS_DA_VERSAO.md`, `docs/HOMOLOGACAO_3_5_0.md`, `downloads/`, `contracts/README.md`, `agent/remote-control/README.md`, `tests/README.md`), correção CRT-free em `native/launcher.c` e `native/setup.c` (`g_probe` estático contra `__chkstk`) + `/O1` em `build/Build-Native.py`, correção `[uint32]` -> máscara 64-bit em `Get-AutoRunnerUnsafeAclEntries` (`modules/AutoRunner.Core.psm1`) para ACEs genéricas (`0xA0000000`) de `Program Files`, e exclusão de `node_modules`/`.git`/`.venv`/`dist`/`test-results` nas varreduras de QA.
  - `PR #33` (`fix/ps51-autoupdate-json-array`): correção do desempacotamento de array JSON no `ConvertFrom-Json` em PowerShell 5.1 (`AutoRunner.Core.psm1` e `AutoRunner.RemoteAgent.psm1`), rebuild completo dos 10 artefatos da `v3.5.0` e atualização de `downloads/` e `.ai-memory/`.
- **Pendências fora deste host:** homologação em VM Windows limpa (`docs/HOMOLOGACAO_3_5_0.md`, etapa 6 delegada ao mantenedor), conferência da env `APPROVED_AGENT_VERSION` no painel da Vercel (etapa 7, MCP Vercel sem sessão autenticada) e MSI (WiX v4 ausente).

## 2026-11-26 — Auditoria de arquitetura 4.0.0 e 4.5.0 (issues #39 e #40)

- **Objetivo:** especificar a migração parcial para Rust (4.0) e a stack 100% Rust com estudo de conectividade P2P (4.5).
- **Arquivos:** `docs/4.x/` (README, ADR-005, ADR-006, ADR-007 e roadmap) e link no `README.md`.
- **Evidências:** versões de crates lidas no crates.io em 2026-11-26; cold start do `powershell.exe` medido localmente (109–134 ms vazio, 190–312 ms com o Core); fatos externos citados com fonte em cada ADR.
- **Não verificado:** nenhum código Rust foi escrito ou compilado; tamanho de binário, memória e tempos da 4.x são metas até o marco M0/M4.

## 2026-11-26 — Issue #38, parte 1 (Claude Code)

- **Entregue:** dispatcher de comandos ativo na Vercel (`ensureCommandDispatcher`, lazy no primeiro socket de agente) e redespacho a cada heartbeat; sockets fecham com `1012 max-lifetime` aos 270 s (`SOCKET_MAX_LIFETIME_SECONDS`), antes do `maxDuration` de 300 s; `Test-AutoRunnerInstallation` sem `PropertyNotFound` em StrictMode quando não há duplicatas (causa do código 1 na instalação); timer de update do Manager não perde mais o resultado nem gera spam no `manager.log`.
- **Evidências:** repro StrictMode no PS 5.1; simulação do tick real do Manager (AST) em `main` e no fix; 5 verificações novas no `V301` (falham no `main`, passam no fix); `npm test` 14/14; `tsc` 0 erros; `Invoke-QA` 16 PASS.
- **Não verificado:** deploy real na Vercel com agente conectado.
- **Restante para o Antigravity:** A3, toda a seção B e C3–C5 da issue #38.

## 2026-11-26 — Issue #38, parte 2 (A3, B, C3–C5)

- **Objetivo:** concluir a issue `#38` mantendo invariantes de segurança, PS 5.1 StrictMode 2.0 + UTF-8 BOM e CSP estrita da Central Web.
- **Entregas (`fix/v352-executions-and-agent-perf`):**
  - **A3 (`services/ms-a-rest`, `services/ms-b-query-events`, `contracts/`):** adicionados `executionView` e `executionLogView` em `domain.ts`; rotas de execução passam a retornar `completedAt`, `durationSeconds`, `errorCategory`, `clientId`, `organizationId` e `hasCliOutput` sem `cliOutput` inline; nova rota `GET /api/v1/executions/:executionId/log` com `requirePrincipal('executions:read')`, `resolveOrganizationScope` antes da consulta, UUID em `params` e `redactText`; GraphQL `executions(organizationId, clientId, machineId, jobId, status, first, after)` + resolver `Execution.cliOutput` sob demanda; `contracts/openapi.yaml` e `contracts/schema.graphql` atualizados.
  - **B (`apps/central-web/`):** filtro `#executionFilter` substituído pelos 3 `<select>` em cascata (`#executionOrgFilter`, `#executionClientFilter`, `#executionStatusFilter`), colunas `Organização`, `Cliente` e `Duração`, resumo em 1 linha com `.summary-ellipsis` e botão `Ver log` com modal estruturado (cartão de cabeçalho + linhas com `✓`/`⚠`/`✖`, filtro por severidade e fetch sob demanda em `/api/v1/executions/:id/log`); bump `?v=central-web-6` e Zero inline `style=`/`<script>`.
  - **C3 (`modules/AutoRunner.Core.psm1`):** fast-path em `Find-SqlBackupAndFTPInstallations` com verificação de reparse point e `Get-SqlBackupAndFTPServiceFast` via `[Microsoft.Win32.Registry]` em duas passadas (chaves alvo `SqlBak|SQLBackupAndFTP|Pranas` antes de fallback).
  - **C4 (`scripts/Manager.ps1`):** `Invoke-ConsoleConfiguration` e `Show-ConfigurationDialog` usando `-Quick` primeiro e carregamento assíncrono de `Get-SqlBakJobs` via Runspace + `Timer` WinForms sem congelar a janela.
  - **C5 (`agent/remote-control/AutoRunner.RemoteAgent.psm1`):** cache em memória TTL 60 s para instalação/jobs/ambiente, prewarm assíncrono após `welcome`, execução assíncrona em Runspace para `getJobConfig`, `getJobEnvironment`, `testJobConnection`, `createJob`, `updateJob`, `deleteJob` e `getJobLogs` com persistência antes do envio (AGT-13), invalidação em mutações, `Optimize-AgentCacheRecord` + SHA-256 skip no `command-cache.json`, e fallback por `jobName` com `JOB_NOT_FOUND` em `Resolve-AgentNativeJobId`.
- **Evidências:** `SUPORTE-05` (`Get-SqlBackupAndFTPInstall` de `21.066,3 ms` para `192,6 ms` / `-Quick` de `7.878,7 ms` para `55,0 ms`; cache frio `6.720,1 ms` -> quente `33,0 ms`; `Resolve-AgentNativeJobId`; `Optimize-AgentCacheRecord` `13.555` -> `141`), todas as 15 suítes Python, `npm test`, `npm run typecheck`, `Invoke-QA.ps1 -Integration`, `GuiSmoke` e `TutorialSmoke`.
- **Não verificado nesta etapa:** rodada E2E interativa no navegador autenticado e agente `v3.5.2` instalado em `Program Files` falando com a Vercel (requer deploy da Central e build/instalação do pacote `3.5.2`).

## 2026-11-26 — Ajustes de Execuções, PSScriptAnalyzer e Release v3.5.2 Stable (`PR #45` + `release/3.5.2`)

- **Objetivo:** simplificar os resumos de execução por job na Central Web, formatar logs remotos em Máquinas com **Ver log**, adicionar exclusão em lote exclusiva de logs remotos (`POST /api/v1/executions/delete`), ativar `PSScriptAnalyzer` no `Invoke-QA.ps1` e publicar os artefatos `3.5.2` Stable.
- **Entregas:**
  - `PR #45` (`4aea7d4`): permissão `executions:delete`, endpoint `POST /api/v1/executions/delete` restrito a `source='remote'`, `shortExecutionSummary` enxuto em **Visão geral**, **Execuções** e **Máquinas → Logs**, seleção múltipla com checkboxes em **Execuções**, `?v=central-web-7`, e instalação/ativação do `PSScriptAnalyzer 1.25.0` no host com correção da variável `$error` em `scripts/Invoke-QA.ps1`.
  - `release/3.5.2`: bump de versão para `3.5.2`, build LLVM + `Build-Release.py` + `ControlPlane.zip`, checksums em `downloads/` e documentação atualizada.

## 2026-11-26 — Issue #47 + Hotfix Upgrade/Manifesto (PR #48) e Release v3.5.3 Stable

- **Objetivo:** abrir a issue `#47` para instalação remota de automação na `v3.6.0`, corrigir as causas-raiz do bloqueio de instalação local e da perda de conexão do agente remoto pós-upgrade (`SUPORTE-05`), e publicar a release `3.5.3` Stable.
- **Entregas:**
  - Issue `#47`: especificada para `v3.6.0` (instalação, reconfiguração e reparo remoto da automação local pela Central Web).
  - `PR #48` (`11b477f`): proteção de chaves de registro com `Test-Path` antes de `New-Item -Force` (`AutoRunner.Core.psm1`, `Setup-Wizard.ps1`), reparo/reinício incondicional da tarefa `Remote Agent` no `Setup-Wizard.ps1` com parada preventiva no upgrade, validação de identidade + log de exceção em `agent.log`, reparo silencioso elevado no `Manager.ps1` e remoção de `scripts/Invoke-QA.ps1` de `$defaultRequired` em `Test-AutoRunnerManifest`.
  - `release/3.5.3`: bump de versão para `3.5.3`, build LLVM + `Build-Release.py` + `ControlPlane.zip`, checksums em `downloads/` e documentação atualizada.

## 2026-11-26 — Correções `$script:JobsCache`, Diagnóstico OneDrive, Job Editor, Seleção em Lote e Issues v3.6/v4.0/v4.5 (`3.5.4`)

- **Objetivo:** corrigir os defeitos observados na `SUPORTE-05` pós-`3.5.3` (erro `$script:JobsCache` em runspaces remotos, agendamento/instância/bancos no `.jobx` e na Central Web, bloqueio do `Exportar diagnóstico` em Pasta do OneDrive, `/update` + consolidação no updater/reabertura), entregar seleção em lote em **Máquinas** e **Clientes** + fechamento seguro de modais, e atualizar/abrir roadmap em issues (`#47`, `#50`, `#51`).
- **Entregas:**
  - `agent/remote-control/AutoRunner.RemoteAgent.psm1`: helpers `Set-AgentDiscoveryCacheState` / `Get-AgentDiscoveryCacheState` eliminando referências diretas a `$script:` dentro de `Start-AsyncJobCommandTask`.
  - `modules/AutoRunner.Core.psm1`: `Get-AutoRunnerReparseTag` / `Test-AutoRunnerIsCloudFilesReparseTag` (`0x9000001A`) opt-in via `-AllowCloudFilesReparsePoint` somente para o destino em `Export-AutoRunnerDiagnostics`; `ConvertTo-SqlBakArrayValue` + `ConvertTo-SqlBakServerName` em `ConvertTo-SqlBakImportDocument` e `Test-SqlBakDatabaseConnection`; `[AllowEmptyString()]` em `ConvertTo-AutoRunnerReleaseDescriptor`.
  - `scripts/Manager.ps1`, `scripts/Update-AutoRunner.ps1`, `scripts/Setup-Wizard.ps1`: `-WindowStyle Hidden` ao chamar o updater, argumento `/update`, validação pós-condição de `VERSION` no destino e reabertura segura sem falso positivo de PID anterior.
  - `apps/central-web/`: conversão UTC ↔ horário local (`utcIsoToLocalInput`/`localInputToUtcIso`), exclusividade entre `allNonSystemDatabases` e bancos específicos, normalização `/` → `\` na instância, botão **Selecionar** (ocultando **Ações**) com exclusão em lote em **Máquinas** e **Clientes**, confirmação em 2 cliques somente iniciados fora do cartão do modal (`?v=central-web-8`).
  - `PR #52` (`3df6a67`) e `release/3.5.4`: bump para `3.5.4`, build LLVM + `Build-Release.py` + `ControlPlane.zip`, checksums em `downloads/` e documentação atualizada.

## 2026-11-26 — Hotfixes OneDrive/Upgrade in-place + Entrega v3.6.0 (Issue #47)

- **Objetivo:** corrigir os 2 bugs remanescentes reportados na `3.5.4` (`Exportar diagnóstico` no OneDrive Desktop e falha silenciosa/lock no upgrade in-place) e entregar integralmente a `v3.6.0` (Issue `#47`) sem rodar QA pesado desnecessário (mantendo revisão de lógica, testes unitários/contrato/regressão e validação do instalador).
- **Entregas (`feat/v360-remote-automation-logs-and-fixes`):**
  - **Diagnóstico OneDrive Desktop (`modules/AutoRunner.Core.psm1`):** adicionada a flag `-AllowCloudFilesReparsePoint` na segunda checagem final (`destino se tornou reparse point`), eliminando a falha em Desktop sincronizado no OneDrive sem abrir mão do bloqueio a junctions/symlinks. Validado ao vivo gerando ZIP de `9.123 bytes`.
  - **Upgrade in-place transacional (`Setup-Wizard.ps1`, `Update-AutoRunner.ps1`, `Manager.ps1`, `AutoRunner.Core.psm1`, `AutoRunner.RemoteAgent.psm1`):** CWD de updater e tarefas agendadas tirados de dentro da pasta do app (`System32`/`ProgramFiles`), lançamento destacado no updater, suspensão preventiva das tarefas `Remote Agent` e `AutoUpdate` antes da troca, encerramento em árvore dos processos do app, tratamento explícito de exceção no modo `-Silent` com log `WORKER_EXIT`/`WORKER_FATAL`, e fallback transacional `Sync-ApplicationDirectoryInPlace` preservando `HKLM\...\RemoteAgent`, `ProgramData` e configurações.
  - **Automação remota + download ZIP de diagnóstico + gerenciador de logs locais (`services/shared`, `services/ms-a-rest`, `services/ms-b-query-events`, `services/ms-c-realtime`, `agent/remote-control`, `apps/central-web`, `contracts/`):** 7 novos comandos (`configureAutomation`, `repairAutomation`, `removeAutomation`, `validateAutomation`, `listLocalLogs`, `readLocalLogs`, `deleteLocalLogs`), payload ZIP binário em `ar_diagnostics` + endpoint `/api/v1/commands/:commandId/diagnostic-download`, estado de automação em `Machine.metadata`, e interface completa na Central Web (`?v=central-web-15`).
- **Evidências:** probe ao vivo OneDrive (`SIZE=9123`), AST+BOM em todos os scripts alterados, `V301-Regression-QA.py` (`73/73`), `npm run typecheck` (`0` erros), `npm test` (`ControlPlane-Syntax-QA.py` + `ControlPlane-Contract-QA.py` + `20/20` unitários).

## 2026-11-27 — Empresas, usuários por empresa e administrador único

- **Entregas:** PR #67 (dono fixado pelo hash do e-mail; migration 006) e PR desta tarefa: migration `007_companies`, escopo por empresa em REST/GraphQL/tempo real/chaves de API, `/api/v1/admin/companies*`, `/api/v1/users*`, views **Empresas** e **Usuários**, perfil sem organização, `?v=central-web-16`.
- **Verificação:** PostgreSQL 17 local com seed no formato antigo + migration 007: 13/13 checks (backfill da Alpha, dono vazio, isolamento entre empresas, bloqueio por empresa e chave de API, papéis); navegador com Alpha (Administrador) e dono; `npm test` 21/21, `tsc` 0, V300/V301/Contract verdes.

## 2026-11-26 — Administração da plataforma (ajuste do #51)

- **Entregas:** migration `005_platform_admin`; `services/shared/src/account-access.ts`; hook de login em `auth.ts`; revalidação em `authz.ts`, `account-routes.ts` e `ui-gateway.ts`; `services/ms-a-rest/src/admin-routes.ts`; contato por WhatsApp no login; view **Administrador**; OpenAPI; `?v=central-web-11`.
- **Verificação:** PostgreSQL 17 em Docker local (migrations 2x, `auth migrate`, bootstrap); 17 checks de integração via `fastify.inject`; navegador (contato WhatsApp, criação de usuário, tabela com ativo/expirado/inativo/ambos); `npm test` 19/19; `tsc` 0 erros; V300/V301 e Contract/Syntax QA verdes.

## 2026-11-26 — Issue #51: Central de Contas (parte 1)

- **Entregas:** migration `004_account_center`; `services/shared/src/account.ts` (CPF, CNPJ alfanumérico, sanitização de avatar); `services/ms-a-rest/src/account-routes.ts` (`/api/v1/auth/options`, `/api/v1/account` GET/PATCH, avatar GET/PUT/DELETE, sessões GET/DELETE/revoke-others, auditoria sem CPF/CNPJ); OpenAPI; Central Web com cadastro PF/PJ, estado "sem organização" e modal **Minha conta** (Perfil, Foto, Segurança, Sessões); `?v=central-web-10`.
- **Verificação:** PostgreSQL 17 em Docker local com `migrate-domain` (2x, idempotente) + `auth migrate`; 20 checks de integração via `fastify.inject`; fluxo completo no navegador (cadastro PJ, CNPJ inválido e alfanumérico, upload de avatar, sessões, senha errada e troca de senha); `npm test` 19/19; `tsc` 0 erros; V300/V301 verdes.
- **Pendente (parte 2):** e-mail transacional (reset, verificação, convites), 2FA/TOTP opcional e gestão de usuários por organização.

## 2026-11-26 — Issue #50: animações da Central Web e redesign do login

- **Objetivo:** animações curtas (120–220 ms) em toda a Central Web e tela de acesso sem fundo chapado.
- **Entregas:** tokens de movimento em `app.css`; botões com press e spinner (`aria-busy`); modal com entrada e saída (fechamento adiado em 140 ms, cancelado se reabrir) e troca de conteúdo animada via `MutationObserver`; views e abas com fade/rise; cards com entrada escalonada só na primeira renderização; linhas que mudam em tempo real piscam (assinatura por linha em `data-row-sig`); toast e indicador de conexão animados; `prefers-reduced-motion` desliga tudo. Login com gradientes, grade em CSS, lista de recursos e prévia decorativa da frota. `?v=central-web-5` (css) e `-6` (js).
- **Verificação:** preview local claro/escuro e 1360/800 px, teste do ciclo do modal no navegador, `npm test` 14/14, `tsc` 0 erros, V300 e V301 verdes.

- **`v3.6.0` Stable (`release/3.6.0`, pós `PR #65`)**:
  - Bump de versão para `3.6.0`, rebuild nativo LLVM e geração dos pacotes em `dist\`:
    - `SQLBackupAndFTP-AutoRunner-Setup-v3.6.0.exe` (`SHA-256: FA333D1D1A30E915DDC9E2512BF7A5F5F81692A14D56C09762887D087CAB89E3`)
    - `SQLBackupAndFTP-AutoRunner-v3.6.0-ControlPlane.zip` (`SHA-256: ABA56EABE1AB23F9551FC321238D3D394BA093D8E06D761949AF0860D830699A`)
    - `SQLBackupAndFTP-AutoRunner-v3.6.0-Portable.zip` (`SHA-256: EF10700690DAA0A1B99570BFE478998AFF07356E3F81AAA3861EDD942E7AB8E3`)
    - `SQLBackupAndFTP-AutoRunner-v3.6.0-Source.zip` (`SHA-256: 1579EF58A8645CF8EAF505B91102CC5F6E8D5780BEC55518686C3D9DFC02B834`)
  - Correções críticas mantidas e validadas sem full QA: destino Cloud Files OneDrive Desktop em `Export-AutoRunnerDiagnostics` (`-AllowCloudFilesReparsePoint`), suspensão preventiva de tarefas agendadas (`Remote Agent` e `AutoUpdate`), troca de CWD fora da pasta instalada e fallback transacional `Sync-ApplicationDirectoryInPlace` preservando registro `HKLM\...\RemoteAgent`, `ProgramData` e conexão com a Central.

- **`v3.6.1` Stable (`release/3.6.1`, hotfix ACL ADR-003 em subpastas)**:
  - `modules/AutoRunner.Core.psm1`: `Test-AutoRunnerExecutionPathSecurity` recebeu `[string]$ProductRootPath = ''` para validar conformidade ADR-003 desde `$policyRoot` (`Test-AutoRunnerProductFullControlAcl -Path $policyRoot`) e iniciar a auditoria estrita de ancestrais em `Split-Path -Parent $policyRoot`, mantendo bloqueio a arquivos fora de `$ProductRootPath` e *reparse points*; chamadas de terceiros (`SqlBak.Job.Cli.exe`, `System.Data.SQLite.dll`) permanecem inalteradas.
  - `agent/remote-control/AutoRunner.RemoteAgent.psm1`: as 4 validações internas em `Start-AsyncAutomationCommandTask` (`configureAutomation`, `repairAutomation`, `removeAutomation`) e `Start-AgentDetachedSelfUpdate` (`Update-AutoRunner.ps1`) passaram a informar `-AllowProductFullControlPolicy -ProductRootPath`.
  - `tests/V301-Regression-QA.py`: adicionada asserção de regressão; probe ao vivo contra `C:\Program Files\Alpha Software\SQLBackupAndFTP AutoRunner\scripts\*.ps1` aprovou os 3 scripts com `-AllowProductFullControlPolicy -ProductRootPath` e recusou raiz inválida (`C:\Windows`) e chamada sem `-AllowProductFullControlPolicy`.
  - Artefatos gerados em `dist\`:
    - `SQLBackupAndFTP-AutoRunner-Setup-v3.6.1.exe` (`SHA-256: 1B8A5F78E4D6C5F0653D1F3101071991D93D390250761F1A9A4881F7887F5414`)
    - `SQLBackupAndFTP-AutoRunner-v3.6.1-ControlPlane.zip` (`SHA-256: 71A11A85561C13844226B7B5AD3CC77F14A0952F2E36812156CD985B6A2387BD`)
    - `SQLBackupAndFTP-AutoRunner-v3.6.1-Portable.zip` (`SHA-256: 122D2D6C03BD68C2FB0240C123856A5AE401DF2FACD47B0C1D33D7E5C53F5342`)
    - `SQLBackupAndFTP-AutoRunner-v3.6.1-Source.zip` (`SHA-256: FB7EA4F06F2DA897EE41E732C15C40E3A2363338278B83C9619D4162169CCFF8`)
