# Estado atual

Atualizado em 2026-12-28.

## Em andamento: v3.8.0 (branch `release/3.8.0`, não publicada)

- Última release publicada: **3.7.0**. A issue #74 continua aberta.
- Pronto: Setup em Inno Setup (`installer/AutoRunner.iss`), alinhamento da automação em `Check-Updates.ps1`, suítes adaptadas, CI e documentação. O ciclo do EXE passou no Windows Sandbox (instalar, atualizar da 3.7.0, reparar e remover).
- **Bloqueio:** `msiexec /i` do MSI (`installer/AutoRunner.wxs`) falhou com código `1603` no Sandbox. A causa não foi investigada; rode com `/l*v` para obter o log.
- Falta antes de publicar: corrigir e validar o MSI, recompilar `dist`, repetir as suítes depois das últimas edições (documentação, CI, `Sign-Release.ps1`), verificação do Defender, `Invoke-QA -Integration`, trocar os hashes provisórios de `downloads/` (zeros no MSI e valores da 3.7.0 nos demais) e testar o AutoUpdate real.
- A automação da 3.7.0 falhou em uma de duas execuções no teste do Sandbox (`Validação final encontrou falhas`, codigo 1); a causa não foi identificada.
- v3.9.0: branch `feat/3.9.0` só tem a dependência `uqr` (QR Code). v4.0.0 e v4.5.0 (Rust): não iniciadas.

## Marco

- `/download/windows` entrega diretamente o instalador estável mais recente. Se a API do GitHub estiver indisponível, a Central consulta a página oficial da última release no servidor.

- Versão atual: **3.7.0** Stable (`tag v3.7.0`): binários com CRT padrão contra falsos positivos de antivírus e uma única entrada em Aplicativos instalados.
- Versão anterior: **3.6.2** Stable (`tag v3.6.2`): o cliente Windows usa `autorunner-sql.vercel.app` e reaproveita as matrículas feitas no domínio antigo.
- **Risco aberto (ação do Gui)**: `alpha-autorunner.vercel.app` está sem dono. Agentes até a 3.6.1 continuam enviando a credencial para ele até se atualizarem. Recolocar o domínio no projeto da Vercel (Settings → Domains) elimina o risco.
- Versão anterior: **3.6.1** Stable (`tag v3.6.1`), hotfix sobre a `3.6.0` (`PR #65` / `PR #66`) corrigindo `Test-AutoRunnerExecutionPathSecurity` com `-AllowProductFullControlPolicy -ProductRootPath` para scripts internos do AutoRunner em subpastas (`scripts\Install-SQLBackupAndFTP-Auto.ps1`, `scripts\Uninstall-SQLBackupAndFTP-Auto.ps1`, `scripts\Update-AutoRunner.ps1`), validando ADR-003 a partir da raiz instalada e iniciando a checagem estrita de ancestrais acima dela.
- Releases publicadas anteriormente: **3.6.1** Stable (`tag v3.6.1`), **3.6.0** Stable (`tag v3.6.0`), **3.5.4** Stable (`tag v3.5.4`).
- Issues `#5` a `#19` fechadas pelos PRs `#20` a `#29`.
- `PR #31` (`e0d7512`): corrigida paginação GraphQL `CURSOR_INVALID` para aceitar `timestamptz::text` do PostgreSQL mantendo precisão de microssegundos.
- `PR #32` (`3b181ff`): bump para `3.5.0`, documentação, correções de build nativo CRT-free (`g_probe` estático contra `__chkstk` e `/O1` preservando literais UTF-16LE), correção de máscara ACE (`[uint32]` -> 64-bit) em `Get-AutoRunnerUnsafeAclEntries`, e QA completo local.
- `PR #33` (`b9a789e`): corrigido desempacotamento de arrays JSON em `ConvertFrom-Json` no PowerShell 5.1 em `AutoRunner.Core.psm1` e `AutoRunner.RemoteAgent.psm1`.
- `PR #34` (`f1609b1`): corrigida descoberta de jobs (`DataSource` `[string]`, `JobInfo`/`JobType=3`, parser estruturado `CliListJobsStructured`), exclusão/bloqueio de jobs `Restore` em toda a stack (`409 JOB_UNAVAILABLE`), e editor inteligente na Central Web (`getJobEnvironment`, `testJobConnection`, instâncias SQL, listagem de bancos, presets por destino, agendamento desligado por padrão, herança local de segredos e alinhamento ao `--import-job` real).
- `PR #43` + `PR #44` (`8249beb`, issue `#38`): parte 1 corrigiu dispatcher/socket max-lifetime na Vercel e `Test-AutoRunnerInstallation` + log do Manager; parte 2 implementou API/GraphQL/OpenAPI de execuções com `/log` sob demanda (`A3`), filtros e modal estruturado de log na Central Web (`B`), fast-path de descoberta no Core (`C3`), UI não bloqueante no `Manager.ps1` (`C4`) e cache + fila assíncrona em runspaces para comandos de job no Remote Agent (`C5`).
- `PR #45` (`4aea7d4`): resumo curto por job em **Visão geral → Falhas recentes**, **Execuções** e **Máquinas → Logs**, formatação + **Ver log** nas execuções remotas por job, exclusão em lote exclusiva para execuções remotas (`POST /api/v1/executions/delete`, `?v=central-web-7`), e ativação real do gate `PSScriptAnalyzer 1.25.0` em `scripts/Invoke-QA.ps1` (corrigido uso de `$error` na linha 55).
- `PR #48` (`11b477f`): hotfix de upgrade/manifesto/agente (`New-Item -Force` protegido com `Test-Path` para não apagar `HKLM\...\RemoteAgent`, reparo/reinício incondicional da tarefa `Remote Agent` no `Setup-Wizard.ps1`, validação de identidade + log de erro em `agent.log`, reparo silencioso elevado de conexão no `Manager.ps1` e remoção de `scripts/Invoke-QA.ps1` do manifesto de produção em `Test-AutoRunnerManifest`).
- `PR #52` (`3df6a67`): hotfix `3.5.4` corrigindo acesso indevido a `$script:JobsCache` fora do escopo do módulo em `Start-AsyncJobCommandTask`, normalização de servidor SQL (`/`→`\`) + arrays de `.jobx` (`weekdays`/`databases`) + conversão UTC/local de `schedule.startAt` na Central Web, permissão exclusiva para Cloud Files reparse tag (`0x9000001A`) no destino de `Export-AutoRunnerDiagnostics` (OneDrive Desktop), proteção para `Tag` vazio em `ConvertTo-AutoRunnerReleaseDescriptor`, endurecimento do fluxo de atualização (`-WindowStyle Hidden`, `/update`, pós-condição de `VERSION`, fallback na reabertura), modo **Selecionar** para exclusão em lote em **Máquinas** e **Clientes** (ocultando a coluna **Ações** durante a seleção) e fechamento de modal apenas com 2 cliques no backdrop (sem fechar ao arrastar de dentro para fora, `?v=central-web-8`).
- `v3.6.0` (Issue `#47` + hotfixes finais em `feat/v360-remote-automation-logs-and-fixes`):
  - `Export-AutoRunnerDiagnostics` (`modules/AutoRunner.Core.psm1`): adicionado `-AllowCloudFilesReparsePoint` também na segunda validação final do destino (linha 3454), validado ao vivo em `C:\Users\supor\OneDrive\Desktop` (`ZIP 9.123 bytes`).
  - Upgrade in-place transacional (`Manager.ps1`, `Update-AutoRunner.ps1`, `Setup-Wizard.ps1`, `AutoRunner.RemoteAgent.psm1`, `AutoRunner.Core.psm1`): `-WorkingDirectory` das tarefas e updater fora da pasta do app (`System32` / `$env:ProgramFiles`), lançamento destacado no updater interativo e silencioso, suspensão preventiva das tarefas agendadas (`Remote Agent` e `AutoUpdate`) + encerramento em árvore no `Stop-ApplicationProcessesUnderPath`, bloco `-Silent` com `try/catch` explícito e log `WORKER_EXIT`/`WORKER_FATAL`, além de fallback transacional em lugar (`Sync-ApplicationDirectoryInPlace` + backup de rollback) caso `[IO.Directory]::Move` enfrente lock externo, preservando integralmente `HKLM\...\RemoteAgent`, `C:\ProgramData\SQLBackupAndFTPAuto` e configurações.
  - Automação remota no boot (Issue `#47`): capabilities `automationManage`, `diagnosticsDownload`, `localLogs`; `Get-AgentAutomationStatus` publicado em `ar_machines.metadata.automation` e exposto no GraphQL (`Machine.metadata`); comandos `configureAutomation`, `repairAutomation`, `removeAutomation` e `validateAutomation` em background via Runspaces executando `Install-SQLBackupAndFTP-Auto.ps1` / `Uninstall-SQLBackupAndFTP-Auto.ps1` como `SYSTEM` com bloqueio de `Restore`; rotas `POST /api/v1/machines/:machineId/automation/(configure|repair|remove|validate)` e painel + configurador completo (modo simples e avançado opt-in) na Central Web.
  - Diagnóstico remoto (.zip): `Start-AsyncDiagnosticsTask` envia pacote ZIP em `archiveBase64` (compactando logs longos se passar de `688 KB` para respeitar o limite WS de `1 MiB`), gateway persiste em `ar_diagnostics.payload`, nova rota autenticada `GET /api/v1/commands/:commandId/diagnostic-download` (`diagnostics:read` + escopo), botão **Exportar diagnóstico (.zip)** direto no modal da máquina.
  - Gerenciador de logs locais (`C:\ProgramData\SQLBackupAndFTPAuto\logs` + `logs\jobs`): comandos `listLocalLogs`, `readLocalLogs` e `deleteLocalLogs` com validação anti-traversal/anti-reparse (`Resolve-AgentLocalLogPath`), rotas `POST /api/v1/machines/:machineId/local-logs/(list|read|delete)` e tela na Central Web (`?v=central-web-9`) listando nome, pasta, tamanho, criação e modificação, com filtro e seleção múltipla para download/exclusão.
- Central Web e Control Plane depois da `3.6.1` (na `main`, sem bump de versão; `?v=central-web-19`, última migration `007_companies.sql`):
  - **Contas** (`PR #58`, `#63`, `#67`, `#68`, `#69`): não há cadastro público; o login mostra botão e QR Code do WhatsApp. O dono da plataforma é único e fixado no código (`services/shared/src/platform-owner.ts`). Empresas (`ar_tenants`) ficam acima das organizações: o dono gerencia empresas e usuários de qualquer empresa e não vê dados de clientes; o Administrador gerencia só a própria empresa. Empresa inativa ou expirada bloqueia login, sessões e chaves de API. Senha mínima de 6 caracteres.
  - **Titularidade** (`PR #59`): Guilherme Gonçalves Dalanhol é o dono; a Alpha Software é cliente. Os identificadores legados `Alpha Software` (caminhos, registro, tarefas, mutex, `UpgradeCode`) foram mantidos de propósito.
  - **Abertura e interface** (`PR #71`): service worker (`apps/central-web/sw.js`), snapshot da última tela, tema claro por padrão e ícones de tema e de atualizar.
  - **Documentação da API** (`PR #72`): voltou a carregar (`let theme` estava declarado em dois scripts clássicos) e fica sempre escura.

## Confirmado

- Máquina real `SUPORTE-05` com SQLBackupAndFTP 12.8.4 e SQL Server `.\ALPHASOFTWARE`:
  - Descoberta (`Get-SqlBackupAndFTPInstall`): completa `21.066,3 ms` -> `910,2 ms` (1ª fria) / `192,6 ms` (2ª chamada); `-Quick` `7.878,7 ms` -> `55,0 ms`.
  - Cache em memória do Remote Agent (`Resolve-AgentSqlBakInstall` / `Get-AgentCachedJobs` / `Get-AgentCachedJobEnvironment`): frio `1.195,4 ms` / `1.912,3 ms` / `6.720,1 ms` -> quente `7,9 ms` / `36,4 ms` / `33,0 ms`.
  - `Resolve-AgentNativeJobId`: fallback por `jobName='Backup 09:00'` quando `nativeJobId='3'` está defasado resolveu `1`; nome inexistente falhou com `JOB_NOT_FOUND`.
  - `Optimize-AgentCacheRecord`: compactação de payload entregue reduziu `13.555` para `141` caracteres.
  - `Get-SqlBakJobs`: jobs `Backup 09:00` (`id=1`) e `Restore` (`id=2`, `IsBackup=False`) confirmados; inventário expõe capacidades e segredos continuam bloqueados fora do host.
- `Build-Native.py` (LLVM 22.1.8) + `Build-Release.py` + `ControlPlane.zip` (`3.5.4`): Setup validado com `Setup-Installer-QA.py`.
- `npm test`: `ControlPlane-Syntax-QA.py`, `ControlPlane-Contract-QA.py`, `control-plane.unit.test.mjs` (`19/19`); `npm run typecheck`: 0 erros; `V301-Regression-QA.py`: 65/65; probe ao vivo `Export-AutoRunnerDiagnostics` no OneDrive Desktop (`SIZE=9123`); verificação UTF-8 BOM + AST PowerShell aprovada.
- **Vercel (`APPROVED_AGENT_VERSION` / `GITHUB_TOKEN` opcional)**: MCP da Vercel retornou `Unauthorized: rejected by transport`; conferir manualmente no painel da Vercel que `APPROVED_AGENT_VERSION` esteja alinhada ou removida.
- **Validação interativa pelo mantenedor**: teste completo pelo usuário em máquina real + navegador autenticado.

## Pendências e riscos

- **CI:** os jobs do `qa.yml` continuam falhando em segundos (conta GitHub bloqueada por cobrança). Rode o QA local e registre no PR. `V22`, `V230` e `V235` falham sem os `.exe` compilados.
- **Dependências:** `PR #76` mergeado (`ws` 8.23.4, `cross-spawn` 7.1.2, `minimatch` 11.0.21). Resta o alerta moderado do `semver` (ReDoS), transitivo via `auth`, `@babel/*` e `fastify`; o `npm audit fix` indica correção disponível.
- **Migrations 005 a 007:** testadas só em PostgreSQL local descartável, não com dados reais de produção.
- **Usuários da Alpha sem empresa:** precisam ser vinculados no menu **Usuários**.
- **Vercel:** o conector MCP responde 403 no escopo do time; variáveis de ambiente são alteradas pelo mantenedor no painel.
- **Testes locais:** o navegador embutido não registra service worker; use o Playwright e apague a pasta `.playwright-mcp` depois (não está no `.gitignore`). O Better Auth limita o login a cerca de 3 tentativas a cada 10 s por IP; espace os logins nos testes de integração.

## Próximo foco

Issues abertas, sem ninguém trabalhando nelas. Aguardar a escolha do mantenedor; da mais leve à mais pesada:

1. `#55` (`v3.9.0`), adiada a pedido do mantenedor: auditoria de usuários por organização (listar, papel e desativar já vieram no `PR #68`), 2FA/TOTP opcional para owners, avatares de outros usuários e `/api/v1/auth/options` com valores reais.
2. `#73` (`v3.7.0`): falsos positivos do Defender e registro no Painel de Controle.
3. `#74` (`v3.8.0`): instalador com Inno Setup (EXE) e WiX (MSI).
4. `#39` (`v4.0.0`) e `#40` (`v4.5.0`): port parcial e depois completo para Rust. Arquitetura em `docs/4.x/`; o próximo passo técnico é o marco M0 do `docs/4.x/ROADMAP_4_0_A_4_5.md` (protótipos de descoberta, DPAPI e SQL Server Express sem TCP).
