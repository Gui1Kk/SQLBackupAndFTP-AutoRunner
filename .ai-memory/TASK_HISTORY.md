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
