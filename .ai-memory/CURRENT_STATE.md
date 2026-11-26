# Estado atual

Atualizado em 2026-11-26.

## Marco

- Versão no código e release publicada: **3.5.1** Stable (`tag v3.5.1`, artefatos não assinados publicados em GitHub Releases com `--latest`).
- Issues `#5` a `#19` fechadas pelos PRs `#20` a `#29`.
- `PR #31` (`e0d7512`): corrigida paginação GraphQL `CURSOR_INVALID` para aceitar `timestamptz::text` do PostgreSQL mantendo precisão de microssegundos.
- `PR #32` (`3b181ff`): bump para `3.5.0`, documentação, correções de build nativo CRT-free (`g_probe` estático contra `__chkstk` e `/O1` preservando literais UTF-16LE), correção de máscara ACE (`[uint32]` -> 64-bit) em `Get-AutoRunnerUnsafeAclEntries`, e QA completo local.
- `PR #33` (`b9a789e`): corrigido desempacotamento de arrays JSON em `ConvertFrom-Json` no PowerShell 5.1 em `AutoRunner.Core.psm1` e `AutoRunner.RemoteAgent.psm1`.
- `PR #34` (`f1609b1`): corrigida descoberta de jobs (`DataSource` `[string]`, `JobInfo`/`JobType=3`, parser estruturado `CliListJobsStructured`), exclusão/bloqueio de jobs `Restore` em toda a stack (`409 JOB_UNAVAILABLE`), e editor inteligente na Central Web (`getJobEnvironment`, `testJobConnection`, instâncias SQL, listagem de bancos, presets por destino, agendamento desligado por padrão, herança local de segredos e alinhamento ao `--import-job` real).

## Confirmado

- Máquina real `SUPORTE-05` com SQLBackupAndFTP 12.8.4 e SQL Server `.\ALPHASOFTWARE`:
  - `Get-SqlBakJobs`: 3 jobs descobertos (`Backup 09:00`, `Backup 16:00 `, `Restore` com `IsBackup=False`).
  - `Get-RemoteAgentInventory`: 2 jobs `Backup` listados (`Restore` excluído), capacidades `jobEnvironment=True` e `jobTestConnection=True`.
  - `Get-SqlBakJobEnvironment`: instância `.\ALPHASOFTWARE (Running)`, `defaults.schedule.enabled=False`, `destinationPresets=(folder, ftp)`, 11 bancos listados via fallback Windows local (`windowsFallback`) e zero segredos vazados em JSON.
  - `Test-SqlBakDatabaseConnection`: sucesso com `inheritSecretsFromJobId` e falha honesta com senha SQL inválida explícita.
- `Build-Native.py` (LLVM 22.1.8) + `Build-Release.py` + `ControlPlane.zip` (`3.5.1`): artefatos validados por `Setup-Installer-QA.py`, `Release-Package-QA.py` e `Source-Package-QA.py`.
- `npm test`: `ControlPlane-Syntax-QA.py`, `ControlPlane-Contract-QA.py`, `control-plane.unit.test.mjs`; `npm run typecheck`: 0 erros.
- Todas as 15 suítes Python portáteis + `Invoke-QA.ps1 -Integration` + `GuiSmoke` + `TutorialSmoke` aprovadas 100%.

## Bloqueios / Itens delegados

- **GitHub Actions**: continua bloqueado por cobrança na conta; validação integral foi executada localmente neste host Windows Administrador.
- **MSI (`Build-MSI.ps1`)**: não gerado porque WiX Toolset v4 não estava instalado neste host.
- **Vercel (`APPROVED_AGENT_VERSION` / `GITHUB_TOKEN` opcional)**: MCP da Vercel retornou `Unauthorized: rejected by transport`; conferir manualmente no painel da Vercel que `APPROVED_AGENT_VERSION` esteja em `3.5.1` (ou removida).
- **Homologação em VM Windows limpa (`docs/HOMOLOGACAO_3_5_0.md` itens A–F)**: delegada ao mantenedor.

## Próximo foco

- Arquitetura 4.x proposta em `docs/4.x/` (issues #39 e #40). Próximo passo técnico: marco M0 do `docs/4.x/ROADMAP_4_0_A_4_5.md` (protótipos de descoberta, DPAPI e SQL Server Express sem TCP).
