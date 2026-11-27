# Histórico de tarefas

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

## 2026-11-26 — Issue #50: animações da Central Web e redesign do login

- **Objetivo:** animações curtas (120–220 ms) em toda a Central Web e tela de acesso sem fundo chapado.
- **Entregas:** tokens de movimento em `app.css`; botões com press e spinner (`aria-busy`); modal com entrada e saída (fechamento adiado em 140 ms, cancelado se reabrir) e troca de conteúdo animada via `MutationObserver`; views e abas com fade/rise; cards com entrada escalonada só na primeira renderização; linhas que mudam em tempo real piscam (assinatura por linha em `data-row-sig`); toast e indicador de conexão animados; `prefers-reduced-motion` desliga tudo. Login com gradientes, grade em CSS, lista de recursos e prévia decorativa da frota. `?v=central-web-5` (css) e `-6` (js).
- **Verificação:** preview local claro/escuro e 1360/800 px, teste do ciclo do modal no navegador, `npm test` 14/14, `tsc` 0 erros, V300 e V301 verdes.
