# Estado atual

Atualizado em 2026-11-26.

## Marco

- Versão no código e release: **3.5.3** Stable (`tag v3.5.3`, artefatos não assinados publicados em GitHub Releases com `--latest`).
- Issues `#5` a `#19` fechadas pelos PRs `#20` a `#29`.
- `PR #31` (`e0d7512`): corrigida paginação GraphQL `CURSOR_INVALID` para aceitar `timestamptz::text` do PostgreSQL mantendo precisão de microssegundos.
- `PR #32` (`3b181ff`): bump para `3.5.0`, documentação, correções de build nativo CRT-free (`g_probe` estático contra `__chkstk` e `/O1` preservando literais UTF-16LE), correção de máscara ACE (`[uint32]` -> 64-bit) em `Get-AutoRunnerUnsafeAclEntries`, e QA completo local.
- `PR #33` (`b9a789e`): corrigido desempacotamento de arrays JSON em `ConvertFrom-Json` no PowerShell 5.1 em `AutoRunner.Core.psm1` e `AutoRunner.RemoteAgent.psm1`.
- `PR #34` (`f1609b1`): corrigida descoberta de jobs (`DataSource` `[string]`, `JobInfo`/`JobType=3`, parser estruturado `CliListJobsStructured`), exclusão/bloqueio de jobs `Restore` em toda a stack (`409 JOB_UNAVAILABLE`), e editor inteligente na Central Web (`getJobEnvironment`, `testJobConnection`, instâncias SQL, listagem de bancos, presets por destino, agendamento desligado por padrão, herança local de segredos e alinhamento ao `--import-job` real).
- `PR #43` + `PR #44` (`8249beb`, issue `#38`): parte 1 corrigiu dispatcher/socket max-lifetime na Vercel e `Test-AutoRunnerInstallation` + log do Manager; parte 2 implementou API/GraphQL/OpenAPI de execuções com `/log` sob demanda (`A3`), filtros e modal estruturado de log na Central Web (`B`), fast-path de descoberta no Core (`C3`), UI não bloqueante no `Manager.ps1` (`C4`) e cache + fila assíncrona em runspaces para comandos de job no Remote Agent (`C5`).
- `PR #45` (`4aea7d4`): resumo curto por job em **Visão geral → Falhas recentes**, **Execuções** e **Máquinas → Logs**, formatação + **Ver log** nas execuções remotas por job, exclusão em lote exclusiva para execuções remotas (`POST /api/v1/executions/delete`, `?v=central-web-7`), e ativação real do gate `PSScriptAnalyzer 1.25.0` em `scripts/Invoke-QA.ps1` (corrigido uso de `$error` na linha 55).
- `PR #48` (`11b477f`): hotfix de upgrade/manifesto/agente (`New-Item -Force` protegido com `Test-Path` para não apagar `HKLM\...\RemoteAgent`, reparo/reinício incondicional da tarefa `Remote Agent` no `Setup-Wizard.ps1`, validação de identidade + log de erro em `agent.log`, reparo silencioso elevado de conexão no `Manager.ps1` e remoção de `scripts/Invoke-QA.ps1` do manifesto de produção em `Test-AutoRunnerManifest`).
- Hotfix `3.5.4` (em preparo nesta branch): corrigido acesso indevido a `$script:JobsCache` fora do escopo do módulo dentro de `Start-AsyncJobCommandTask`, normalização de servidor SQL (`/`→`\`) + arrays de `.jobx` (`weekdays`/`databases`) + conversão UTC/local de `schedule.startAt` na Central Web, permissão exclusiva para Cloud Files reparse tag (`0x9000001A`) no destino de `Export-AutoRunnerDiagnostics` (OneDrive Desktop), proteção para `Tag` vazio em `ConvertTo-AutoRunnerReleaseDescriptor`, endurecimento do fluxo de atualização (`-WindowStyle Hidden`, `/update`, pós-condição de `VERSION`, fallback na reabertura), modo **Selecionar** para exclusão em lote em **Máquinas** e **Clientes** (ocultando a coluna **Ações** durante a seleção) e fechamento de modal apenas com 2 cliques no backdrop (sem fechar ao arrastar de dentro para fora, `?v=central-web-8`).
- Issues abertas: `#47` atualizada para `v3.6.0` (automação remota completa, diagnóstico remoto e gerenciador/download/exclusão de logs locais em `ProgramData\logs` e `logs\jobs`), `#50` (`v4.0.0` animações globais e redesign visual da landing page) e `#51` (`v4.5.0` central de contas PF/PJ, perfil/avatar sobre Better Auth).

## Confirmado

- Máquina real `SUPORTE-05` com SQLBackupAndFTP 12.8.4 e SQL Server `.\ALPHASOFTWARE`:
  - Descoberta (`Get-SqlBackupAndFTPInstall`): completa `21.066,3 ms` -> `910,2 ms` (1ª fria) / `192,6 ms` (2ª chamada); `-Quick` `7.878,7 ms` -> `55,0 ms`.
  - Cache em memória do Remote Agent (`Resolve-AgentSqlBakInstall` / `Get-AgentCachedJobs` / `Get-AgentCachedJobEnvironment`): frio `1.195,4 ms` / `1.912,3 ms` / `6.720,1 ms` -> quente `7,9 ms` / `36,4 ms` / `33,0 ms`.
  - `Resolve-AgentNativeJobId`: fallback por `jobName='Backup 09:00'` quando `nativeJobId='3'` está defasado resolveu `1`; nome inexistente falhou com `JOB_NOT_FOUND`.
  - `Optimize-AgentCacheRecord`: compactação de payload entregue reduziu `13.555` para `141` caracteres.
  - `Get-SqlBakJobs`: jobs `Backup 09:00` (`id=1`) e `Restore` (`id=2`, `IsBackup=False`) confirmados; inventário expõe capacidades e segredos continuam bloqueados fora do host.
- `Build-Native.py` (LLVM 22.1.8) + `Build-Release.py` + `ControlPlane.zip` (`3.5.3`): artefatos validados por `Setup-Installer-QA.py`, `Release-Package-QA.py` e `Source-Package-QA.py`.
- `npm test`: `ControlPlane-Syntax-QA.py`, `ControlPlane-Contract-QA.py`, `control-plane.unit.test.mjs` (`17/17`); `npm run typecheck`: 0 erros.
- Todas as 15 suítes Python portáteis + `Invoke-QA.ps1 -Integration` (`33 PASS / 0 FAIL / 0 SKIP`, incluindo `[PASS] PSScriptAnalyzer` ativo) + `GuiSmoke` + `TutorialSmoke` aprovadas.

## Bloqueios / Itens delegados

- **GitHub Actions**: continua bloqueado por cobrança na conta; validação integral foi executada localmente neste host Windows Administrador.
- **MSI (`Build-MSI.ps1`)**: não gerado porque WiX Toolset v4 não estava instalado neste host.
- **Vercel (`APPROVED_AGENT_VERSION` / `GITHUB_TOKEN` opcional)**: MCP da Vercel retornou `Unauthorized: rejected by transport`; conferir manualmente no painel da Vercel que `APPROVED_AGENT_VERSION` esteja em `3.5.3` (ou removida).
- **Validação interativa pós-instalação (`3.5.3`)**: na `SUPORTE-05`, atualizar `3.5.2` → `3.5.3`, reconectar uma vez via **Conectar à Central** para recriar `HKLM\...\RemoteAgent` apagada pela `3.5.2`, validar **Instalar automação** e confirmar que upgrades seguintes preservam a conexão.
- **Homologação em VM Windows limpa (`docs/HOMOLOGACAO_3_5_0.md` itens A–F)**: delegada ao mantenedor.

## Próximo foco

- Arquitetura 4.x proposta em `docs/4.x/` (issues #39 e #40). Próximo passo técnico: marco M0 do `docs/4.x/ROADMAP_4_0_A_4_5.md` (protótipos de descoberta, DPAPI e SQL Server Express sem TCP).
