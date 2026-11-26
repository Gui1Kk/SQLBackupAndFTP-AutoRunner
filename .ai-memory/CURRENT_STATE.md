# Estado atual

Atualizado em 2026-11-26.

## Marco

- Versão no código e release publicada: **3.5.0** Stable (`tag v3.5.0`, artefatos não assinados publicados em GitHub Releases com `--latest`).
- Issues `#5` a `#19` fechadas pelos PRs `#20` a `#29`.
- `PR #31` (`e0d7512`): corrigida paginação GraphQL `CURSOR_INVALID` para aceitar `timestamptz::text` do PostgreSQL mantendo precisão de microssegundos.
- `PR #32` (`3b181ff`): bump para `3.5.0`, documentação, correções de build nativo CRT-free (`g_probe` estático contra `__chkstk` e `/O1` preservando literais UTF-16LE), correção de máscara ACE (`[uint32]` -> 64-bit) em `Get-AutoRunnerUnsafeAclEntries`, e QA completo local.
- `PR #33` (este ciclo): corrigido desempacotamento de arrays JSON em `ConvertFrom-Json` no PowerShell 5.1 em `AutoRunner.Core.psm1` e `AutoRunner.RemoteAgent.psm1` para descoberta de releases.

## Confirmado

- `Build-Native.py` (LLVM 22.1.8) + `Build-Release.py` + `ControlPlane.zip`: 10 artefatos em `dist\` e validados por `Setup-Installer-QA.py` (19/19), `Release-Package-QA.py` (4/4) e `Source-Package-QA.py` (7/7).
- `npm test`: `ControlPlane-Syntax-QA.py` (6/6), `ControlPlane-Contract-QA.py` (69/69), `control-plane.unit.test.mjs` (13/13); `npm run typecheck`: 0 erros.
- Todas as 15 suítes Python portáteis (`Static-QA.py`, `Deep-Review.py`, `Adversarial-Review.py`, `V22`–`V301`, `Behavioral-Model.py`, `Upgrade-Transaction-Model.py`, `State-Machine-Fuzz.py` 100.000 iterações) passaram 100%.
- QA administrativo Windows: `Invoke-QA.ps1 -Integration` (31 PASS, 0 FAIL, 1 SKIP esperado de `PSScriptAnalyzer` ausente), `GuiSmoke` PASS, `TutorialSmoke` PASS.
- Endpoints em produção (`https://alpha-autorunner.vercel.app`): `/api/v1/version` reportando `version=3.5.0` e `latestInstallerVersion=3.5.0`; `/download/windows` respondendo `302` para `SQLBackupAndFTP-AutoRunner-Setup-v3.5.0.exe`.
- Descoberta de atualização PS 5.1 confirmada em ambiente simulado `3.0.3 -> 3.5.0` tanto em `Get-AutoRunnerUpdateInfo` (`Core`) quanto em `Find-AgentGitHubUpdate` (`RemoteAgent`). Limitação conhecida em clientes `3.0.3` legados já instalados: o `Get-AutoRunnerUpdateInfo` da 3.0.3 usa `@(Invoke-RestMethod ...)` no PS 5.1, que sofre do mesmo encapsulamento de array (`Count=1`); atualizar `3.0.3 -> 3.5.0` via `Setup-v3.5.0.exe /update` ou comando remoto corrige os ciclos futuros para `3.5.0+`.

## Bloqueios / Itens delegados

- **GitHub Actions**: continua bloqueado por cobrança na conta; validação integral foi executada localmente neste host Windows Administrador.
- **MSI (`Build-MSI.ps1`)**: não gerado porque WiX Toolset v4 não estava instalado neste host.
- **Vercel (`APPROVED_AGENT_VERSION` / `GITHUB_TOKEN` opcional)**: MCP da Vercel retornou `Unauthorized: rejected by transport`; conferir manualmente no painel da Vercel que `APPROVED_AGENT_VERSION` esteja em `3.5.0` (ou removida).
- **Homologação em VM Windows limpa (`docs/HOMOLOGACAO_3_5_0.md` itens A–F)**: delegada ao mantenedor (instalação limpa, upgrade real a partir da 3.0.3, boot, backup/restore, CLI `--export-job`/`--import-job`/`--delete-job` no SQLBackupAndFTP real e retrocompatibilidade do agente 3.0.3).
