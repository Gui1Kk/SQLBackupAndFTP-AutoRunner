# AGENTS.md — SQLBackupAndFTP AutoRunner

Instruções canônicas para qualquer agente (Codex, Antigravity, Claude Code) neste repositório. `CLAUDE.md` apenas importa este arquivo. A memória operacional entre hosts fica em `.ai-memory/`.

## Antes de trabalhar

1. Leia `.ai-memory/CURRENT_STATE.md`. Para mudanças de arquitetura, setup ou release, leia também `PROJECT_OVERVIEW.md`, `ARCHITECTURE.md` e `DECISIONS.md`.
2. Rode `git status`, `git log --oneline -10` e `git branch -a`. Preserve o trabalho em andamento de outros agentes.
3. Nunca trabalhe direto na `main`. Use uma branch por tarefa (`fix/...`, `feat/...`, `docs/...`, `release/...`), abra PR e faça merge com merge commit (é o padrão do histórico). Apague a branch depois do merge.

## O que é o projeto

- **AutoRunner Windows**: PowerShell 5.1 (`modules/AutoRunner.Core.psm1`, `scripts/*.ps1`), bootstraps nativos em C sem CRT (`native/*.c`), instalador EXE autoextraível e MSI. Ele executa jobs do SQLBackupAndFTP no boot via Agendador de Tarefas como `SYSTEM`.
- **Remote Agent** (`agent/remote-control/`): conexão outbound WSS com a Central, inventário, execução e gestão de jobs, diagnósticos e auto-update.
- **Control Plane** (Node 24, TypeScript executado com a remoção de tipos nativa do Node, sem build): MS-A REST/OpenAPI/Better Auth (`services/ms-a-rest`), MS-B GraphQL/webhooks (`services/ms-b-query-events`), MS-C WebSocket (`services/ms-c-realtime`) e código compartilhado (`services/shared`). PostgreSQL é a fonte de verdade. Roda na Vercel (`api/*.ts`, `vercel.json`) e também via Docker/Caddy (`deploy/`).
- **Central Web** (`apps/central-web`): painel estático (HTML/CSS/JS sem framework).

## Comandos

```powershell
npm ci --ignore-scripts
npm test                  # sintaxe + contrato + node --test (tests/control-plane.unit.test.mjs)
npm run typecheck         # tsc, deve terminar com 0 erros (gate bloqueante no CI)
python tests\Static-QA.py # e as demais suítes listadas em BUILDING.md
python build\Build-Native.py --root .            # exige clang-cl e lld-link no PATH
python build\Build-Release.py --root . --output dist
powershell.exe -NoLogo -NoProfile -STA -ExecutionPolicy Bypass -File .\scripts\Invoke-QA.ps1 -Integration   # admin
```

Lista completa e ordem das suítes: `BUILDING.md` e `.github/workflows/qa.yml`. Sem os `.exe` compilados, `Static-QA`, `V22`, `V225`, `V230`, `V235` e `Invoke-QA` falham só por ausência de binário: compile antes de concluir que algo quebrou.

## Regras invariantes (não regredir)

- **ADR-002**: nenhuma escrita direta em `context.db` ou `routines.db` do SQLBackupAndFTP. Toda mutação de job usa a CLI oficial `SqlBak.Job.Cli.exe` (`--import-job`, `--delete-job`, `--export-job`). Esses bancos só são lidos em modo read-only, por snapshot.
- **CLI como SYSTEM**: antes de executar `SqlBak.Job.Cli.exe`, sempre valide o caminho com `Test-AutoRunnerExecutionPathSecurity` (AGT-04). Execute com `[Diagnostics.Process]` + `Join-AutoRunnerProcessArguments`, nunca com `& $cli @args 2>&1`.
- **Agente**: grave o resultado no cache (`Save-CachedAgentCommand -PendingDelivery $true`) **antes** de enviá-lo e marque como entregue depois (AGT-13), para que uma falha de rede não reexecute comandos.
- **REST**: em toda rota, autentique e resolva o escopo da organização (`requirePrincipal` + `resolveOrganizationScope`) **antes** de qualquer consulta ao banco (API-05). Use schemas Fastify estritos (`UUID` nos params, `additionalProperties: false`).
- **Segredos de comandos**: o payload é gravado cifrado (`sealCommandPayload`/`encryptSecret`), decifrado só no envio ao agente e apagado ao concluir, expirar ou falhar. O hash de idempotência usa o payload redigido. Nunca grave senha em claro em `ar_commands` ou `ar_audit_events`.
- **Webhooks**: segredos `v2.` usam AES-256-GCM com HKDF e AAD; segredos `v1.` antigos continuam legíveis. O lookup DNS fixado deve aceitar `{ all: true }` (Node 24).
- **Central Web**: `app.js` e `app.css` são servidos com cache `immutable` por 1 ano. **Toda** mudança nesses arquivos exige subir o `?v=central-web-N` em `index.html`, `scalar.html` e `webhook-guide.html`, além da `VERSION` em `apps/central-web/sw.js` e do número fixado em `tests/control-plane.unit.test.mjs` e `tests/V301-Regression-QA.py`.
- **PowerShell**: arquivos `.ps1`/`.psm1` em UTF-8 **com BOM** (exigido por `Static-QA`), compatíveis com Windows PowerShell 5.1 e `Set-StrictMode -Version 2.0`.
- **Migrations SQL**: novas migrations em `deploy/postgres/init/NNN_*.sql`, idempotentes e registradas em `ar_schema_migrations` (veja `003_scalability_and_integrity.sql`).

## Versão e release

A versão aparece em vários arquivos e os testes verificam se eles batem: `VERSION`, `$script:AutoRunnerVersion` em `modules/AutoRunner.Core.psm1`, `package.json` e `package-lock.json`, `contracts/openapi.yaml` (`info.version` e `const`), as tags de imagem e o `APPROVED_AGENT_VERSION` em `deploy/docker/docker-compose.yml`, `deploy/docker/.env.example` e `deploy/windows/New-ControlPlaneEnv.ps1`, o user-agent em `services/ms-b-query-events/src/webhooks.ts`, além de README, `BUILDING.md`, `CHANGELOG.md`, `docs/RELEASES.md` e `downloads/`. Antes de fechar um bump, procure com `grep -rn "<versão antiga>" --exclude-dir=node_modules`.

A release no GitHub precisa seguir estas regras, senão o auto-update e o `/download/windows` falham:

- tag `vX.Y.Z` estrita (exemplo: `v3.5.0`), release não-draft e não-prerelease para Stable (o `/download/windows` usa `/releases/latest`);
- assets com estes nomes exatos: `SQLBackupAndFTP-AutoRunner-Setup-vX.Y.Z.exe` e `SHA256SUMS.txt` (com exatamente uma linha por instalador) são obrigatórios para o updater; o MSI, se publicado, precisa se chamar `SQLBackupAndFTP-AutoRunner-vX.Y.Z-x64.msi`. `Build-Release.py` gera Setup, Portable, Source, `RELEASE-MANIFEST.json`, `SHA256SUMS.txt` e um `.sha256.txt` por arquivo. O `-ControlPlane.zip` da v3.0.3 foi montado fora do repositório: não existe script para ele;
- o updater aceita release sem assinatura quando a instalação atual também não é assinada. Depois que uma versão for assinada, todas as seguintes precisam ser assinadas pela mesma cadeia.

## CI

`.github/workflows/qa.yml` roda em push na `main` e em PRs, com o job `control-plane` (Ubuntu) e o job `windows-native` (Windows 2022 com LLVM). **Hoje os jobs não iniciam** porque a conta GitHub está bloqueada por cobrança. Até isso ser resolvido, rode o QA localmente e registre o resultado no PR.

## Estilo

- Commits em inglês no formato Conventional Commits (`fix(scope): ...`), com corpo explicando o porquê. Documentação e mensagens ao usuário em português.
- Mudanças pequenas e revisáveis; siga o padrão do arquivo que você está editando.
- Não versione `.env`, dumps, certificados, PFX ou tokens. `Build-Release.py` já bloqueia esses arquivos no `Source.zip`.
- Ao concluir uma tarefa significativa, atualize `.ai-memory/CURRENT_STATE.md` e `.ai-memory/TASK_HISTORY.md`. Registre em `.ai-memory/DECISIONS.md` as decisões de arquitetura, dependência ou fluxo.
