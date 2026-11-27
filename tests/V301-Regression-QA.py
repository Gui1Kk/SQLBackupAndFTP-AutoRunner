#!/usr/bin/env python3
from __future__ import annotations
import json,os,re,sys
from pathlib import Path
IGNORED_DIRS = {'.git','node_modules','.venv','dist','test-results','__pycache__'}
ROOT=Path(__file__).resolve().parents[1]; R=[]
def rd(p): return (ROOT/p).read_text(encoding='utf-8-sig')
def add(n,p,d): R.append({'name':n,'passed':bool(p),'detail':d}); print(f"[{'PASS' if p else 'FAIL'}] {n}: {d}")
version=rd('VERSION').strip(); channel=rd('RELEASE_CHANNEL').strip()
add('Versão estável da linha 3',tuple(map(int,version.split('.'))) >= (3,0,1) and version.startswith('3.') and channel.upper()=='STABLE',f'{version}-{channel}')
manager=rd('scripts/Manager.ps1'); core=rd('modules/AutoRunner.Core.psm1'); runner=rd('scripts/Run-SQLBackupAndFTPJob.ps1'); setup=rd('scripts/Setup-Wizard.ps1'); winqa=rd('scripts/Invoke-QA.ps1')

# Bootstrap must accept the current canonical config schema before importing the module.
core_schema_match=re.search(r"\$script:ConfigSchemaVersion\s*=\s*(\d+)",core)
bootstrap_schema_match=re.search(r"\$bootstrapSupportedSchema\s*=\s*(\d+)",runner)
core_schema=int(core_schema_match.group(1)) if core_schema_match else -1
bootstrap_schema=int(bootstrap_schema_match.group(1)) if bootstrap_schema_match else -2
add('Bootstrap aceita schema canônico',core_schema==bootstrap_schema and core_schema>0,f'core={core_schema}; bootstrap={bootstrap_schema}')
add('Bootstrap rejeita somente schema futuro','if($bootstrapSchema -gt $bootstrapSupportedSchema)' in runner,'limite explícito e versionado')
workflow_path=ROOT/'.github/workflows/qa.yml'
workflow_text=workflow_path.read_text(encoding='utf-8') if workflow_path.exists() else ''
add('GitHub Actions roda em push/PR com permissão mínima',workflow_path.exists() and all(x in workflow_text for x in ('push:', 'pull_request:', 'contents: read')) and 'if: ${{ false }}' not in workflow_text,'CI habilitado sem escrita no repositório')
add('GitHub Actions falha no primeiro comando nativo com erro',"$LASTEXITCODE" in workflow_text and 'throw' in workflow_text,'exit code de cada suíte é verificado no PowerShell 5.1')
add('Referência QA usa VERSION dinâmico e cobre suíte 3.x', '$ver = (Get-Content VERSION -Raw).Trim()' in workflow_text and 'v3.0.2' not in workflow_text and all(x in workflow_text for x in ('ControlPlane-Syntax-QA.py','ControlPlane-Contract-QA.py','control-plane.unit.test.mjs','V300-Regression-QA.py','V301-Regression-QA.py')),'sem versão fixa v3.0.2 e com suítes 3.x')

# PowerShell #27558 regression: List<T> created by New-Object can throw on @($list).
ps_paths=[]
for dp,dn,fns in os.walk(ROOT):
    dn[:]=sorted(d for d in dn if d not in IGNORED_DIRS)
    for fn in sorted(fns):
        if fn.lower().endswith(('.ps1','.psm1')): ps_paths.append(Path(dp)/fn)
ps_text='\n'.join(p.read_text(encoding='utf-8-sig') for p in sorted(ps_paths))
legacy_lists=re.findall(r'New-Object\s+System\.Collections\.Generic\.List\s*\[',ps_text,re.I)
add('Nenhuma List<T> problemática criada por New-Object',not legacy_lists,f'{len(legacy_lists)} ocorrência(s)')
add('Salvar jobs usa array explícito seguro',"New-InstallRequest -Jobs $chosen.ToArray()" in manager,'ToArray no fluxo GUI')
sqlite_start=core.find('function Get-SqlBakJobsFromSqlite'); sqlite_end=core.find('\nfunction ',sqlite_start+10); sqlite=core[sqlite_start:sqlite_end]
add('Descoberta SQLite usa construtor .NET seguro','[System.Collections.Generic.List[object]]::new()' in sqlite,'sem binder problemático no retorno')

# UX simple-first and responsive layout.
add('Modo simples é padrão','UseAdvancedSettings = $false' in core and "Text='Usar configurações avançadas'" in manager,'avançado opt-in')
add('Modo simples oculta colunas técnicas',"@('Type','Scheduled','LastRun','Source','BackupType')" in manager and '.Visible=$enabled' in manager,'metadados só no avançado')
add('Modo simples força tipo Default',"$backupType=if($advancedToggle.Checked)" in manager and "else{'Default'}" in manager,'não exige conhecimento de backup type')
add('Modo simples usa perfil interno sem knobs','$execution=$defaults.Execution | Select-Object *' in manager and '$execution.MinimumIntervalHours=0' in manager and '$execution.RetryCount=0' in manager and '$logging=$defaults.Logging | Select-Object *' in manager,'cada boot, sem retry, defaults internos')
add('Janela principal tem host rolável','$mainHost.AutoScroll=$true' in manager and "$mainGrid.Dock='Top'" in manager,'conteúdo não é achatado')
add('Área de ações tem altura mínima estável',"SizeType]::Absolute,220" in manager and 'contentFloor' in manager and 'DeviceDpi' in manager,'floor vertical escalado por DPI + scroll')
add('Configuração usa DPI + scroll',"$dialog.AutoScaleMode=[Windows.Forms.AutoScaleMode]::Dpi" in manager and '$dialog.AutoScroll=$true' in manager and '$root.Dock=\'Top\'' in manager and 'baseHeight*$dpiScale' in manager,'layout adaptativo + floor escalado')

# ACL FullControl policy repaired after real 3.0.0-RC failure.
required=['S-1-5-18','S-1-5-32-544','S-1-5-32-545','S-1-5-11','S-1-1-0','S-1-15-2-1','S-1-15-2-2','S-1-3-0','S-1-3-4']
add('ACL mantém todos SIDs normativos',all(x in core for x in required),'9 SIDs + instalador atual')
add('icacls usa SID numérico prefixado por asterisco',"('*{0}:(OI)(CI)F' -f $sidText)" in core and 'Invoke-AutoRunnerIcacls' in core,'compatível com SID numérico')
add('CREATOR OWNER é inherit-only',"('*{0}:(OI)(CI)(IO)F' -f $sidText)" in core and "S-1-3-0 (CREATOR OWNER) sem FullControl inherit-only OI/CI" in core,'não exige ACE efetiva nos filhos')
eff_start=core.find('function Get-AutoRunnerProductEffectiveFullControlSidList'); eff_end=core.find('\nfunction ',eff_start+10); eff=core[eff_start:eff_end]
add('Validador efetivo exclui placeholder CREATOR OWNER',"$_ -ne 'S-1-3-0'" in eff,'filhos recebem ACL materializada')
add('Aplicação normaliza ACL herdada dos filhos',"'/reset','/T','/C','/Q'" in core,'staging antigo não preserva ACL protegida')
add('QA Windows exercita política FullControl real','ACL FullControl 3.0.1 real em ProgramData' in winqa and 'Set-AutoRunnerProductFullControlAcl -Path $aclDir' in winqa,'gate integrado administrativo')
add('Mensagens operacionais usam 3.0.1','3.0.0-RC não conforme' not in core and 'política 3.0.0-RC' not in setup,'sem gate antigo')

# Verify every advanced switch shown in UI has an implementation path.
exec_props=['StartupDelayMinutes','MinimumIntervalHours','RetryCount','RetryDelayMinutes','RetryOnCliError','ServiceWaitSeconds','SqlServiceWaitSeconds','SqlServiceWaitMode','ExecutionTimeLimitHours','PostJobDelaySeconds','StopOnFirstFailure','TaskRestartOnFailure','TaskRestartCount','TaskRestartIntervalMinutes']
for prop in exec_props:
    declared=prop in manager
    applied=(f'Execution.{prop}' in runner) or (f'Execution.{prop}' in core)
    add(f'Avançado aplicado: {prop}',declared and applied,'UI + runtime/task')
for prop in ['MaxSizeMB','KeepFiles','RetentionDays']:
    add(f'Log avançado aplicado: {prop}',prop in manager and prop in core,'UI + rotação/retention')
add('BackupType avançado chega à CLI','BackupType' in manager and "-backupType" in core and '$job.BackupType' in runner,'UI -> config -> CLI')

# 3.5.2 (#38): StrictMode-safe duplicate list and an update poll timer that keeps its state while waiting.
add('Validação de duplicidade compatível com StrictMode 2.0','($duplicates.Name)' not in core and '(@($duplicates | ForEach-Object { $_.Name })) -join' in core,'array vazio não lança PropertyNotFound')
tick_start=manager.find('$updatePollTimer.Add_Tick({'); tick=manager[tick_start:manager.find('finally{',tick_start)+400]
add('Timer de update só limpa o estado ao terminar','$done=$false' in tick and 'if($done){' in tick and 'IsNullOrWhiteSpace([string]$script:UpdateCheckOutput)' in tick,'return antecipado não zera UpdateCheckOutput')
gateway=rd('services/ms-c-realtime/src/agent-gateway.ts'); realtime=rd('services/ms-c-realtime/src/server.ts')
add('Dispatcher de comandos sobe na Vercel','export function ensureCommandDispatcher' in gateway and "process.env.VERCEL && url.pathname === '/ws/agent') void ensureCommandDispatcher()" in realtime and 'startCommandDispatcher(' not in realtime,'lazy no primeiro socket de agente')
hb_start=gateway.find("if (msg.type === 'heartbeat') {"); hb=gateway[hb_start:gateway.find('if (isHello',hb_start)]
add('Heartbeat redespacha comandos pendentes','dispatchPending(agent.id)' in hb,'fallback quando o NOTIFY caiu em outra instância')
add('Socket fecha antes do maxDuration da Vercel',"socketMaxLifetimeSeconds: envInt('SOCKET_MAX_LIFETIME_SECONDS', process.env.VERCEL ? 270 : 0)" in rd('services/shared/src/config.ts') and "ws.close(1012, 'max-lifetime')" in realtime,'270 s < maxDuration 300 s')

# 3.5.2 (#38, parte 2): Execuções REST/GraphQL/UI, fast-path de descoberta, Manager async e RemoteAgent background/cache.
routes_ts=rd('services/ms-a-rest/src/routes.ts'); domain_ts=rd('services/ms-a-rest/src/domain.ts'); resolvers_ts=rd('services/ms-b-query-events/src/resolvers.ts')
app_js=rd('apps/central-web/app.js'); app_css=rd('apps/central-web/app.css'); index_html=rd('apps/central-web/index.html'); remote_agent=rd('agent/remote-control/AutoRunner.RemoteAgent.psm1')
add('A3: rota /api/v1/executions/:executionId/log com escopo e redactText','/api/v1/executions/:executionId/log' in routes_ts and 'executionLogView' in routes_ts and 'redactText(String(row.cli_output))' in domain_ts,'cliOutput sob demanda redigido')
add('A3: GraphQL executions expõe filtros e completedAt/durationSeconds/errorCategory','executions(organizationId: ID, clientId: ID, machineId: ID, jobId: ID, status: String' in resolvers_ts and 'Execution: {' in resolvers_ts,'filtros + cliOutput resolver')
add('B: Tela de Execuções usa 3 selects, colunas e Ver log sem busca livre','executionFilter' not in index_html and all(x in index_html for x in ('executionOrgFilter','executionClientFilter','executionStatusFilter')) and 'openExecutionLog' in app_js and 'summary-ellipsis' in app_css,'filtros dropdown + modal de log')
add('B: Cache busting central-web-17 em todos os HTMLs','/app.js?v=central-web-17' in index_html and all('/app.css?v=central-web-17' in rd(p) for p in ('apps/central-web/index.html','apps/central-web/scalar.html','apps/central-web/webhook-guide.html')),'app.js + app.css v15')
add('B2: Exclusão em lote de execuções remotas + resumo curto + Ver log em Máquinas',"/api/v1/executions/delete" in routes_ts and "e.source = 'remote'" in routes_ts and 'executionDeleteControls' in index_html and 'toggleExecutionDeleteMode' in app_js and 'openJobLogs' in app_js and 'data-view-remote-log' in app_js and 'shortExecutionSummary(m.lastExecution' in app_js,'delete exclusivo para source=remote + resumo conciso em Visão geral/Execuções/Máquinas')
job_cmd_fn=remote_agent[remote_agent.find('function Start-AsyncJobCommandTask'):remote_agent.find('function Start-AsyncDiagnosticsTask')]
job_cmd_sb=job_cmd_fn[job_cmd_fn.find('-ScriptBlock {'):]
add('RemoteAgent: Start-AsyncJobCommandTask não acessa $script: em runspace isolado','$script:' not in job_cmd_sb and 'Set-AgentDiscoveryCacheState' in job_cmd_sb and 'Get-AgentDiscoveryCacheState' in job_cmd_sb,'usa helpers do módulo importado')
diag_fn=core[core.find('function Export-AutoRunnerDiagnostics'):core.find('\nfunction ',core.find('function Export-AutoRunnerDiagnostics')+10)]
add('Core: Export-AutoRunnerDiagnostics aceita apenas Cloud Files no destino (OneDrive) sem liberar junctions','-AllowCloudFilesReparsePoint' in diag_fn and '0x9000001A' in core and "Test-AutoRunnerTreeHasReparsePoint -Path $SupportDir" in diag_fn,'tag 0x9000001A restrita ao destino')
import_doc_fn=core[core.find('function ConvertTo-SqlBakImportDocument'):core.find('function Save-SqlBakJobConfig')]
add('Core: ConvertTo-SqlBakImportDocument preserva weekdays array e normaliza barra SQL','ConvertTo-SqlBakArrayValue' in import_doc_fn and 'ConvertTo-SqlBakServerName' in import_doc_fn,"weekdays + databases + /->\\")
add('Core: ConvertTo-AutoRunnerReleaseDescriptor tolera Tag vazio','[AllowEmptyString()]' in core[core.find('function ConvertTo-AutoRunnerReleaseDescriptor'):core.find('function Compare-AutoRunnerReleaseDescriptor')],'sem ParameterBindingValidationException')
add('Updater & Setup: /update, WindowStyle Hidden, validação VERSION e LaunchSafe',"'/update'" in rd('scripts/Update-AutoRunner.ps1') and "'-WindowStyle','Hidden','-File',$updater" in manager and 'installedVersionText -cne $version' in setup,'update silencioso/interativo endurecido')
add('Central Web: UTC<->Local agendamento, seleção em lote Máquinas/Clientes e duplo clique modal',all(x in app_js for x in ('utcIsoToLocalInput','localInputToUtcIso','modalPointerDownOnBackdrop','lastModalBackdropClickAt','machineSelectMode','clientSelectMode')) and all(x in index_html for x in ('machineSelectControls','clientSelectControls')),'UI e fuso horário consistentes')
add('Registry guarda Test-Path antes de New-Item -Force','if(-not(Test-Path -LiteralPath $machineKey)){New-Item -Path $machineKey -Force' in setup and 'if(-not(Test-Path -LiteralPath $uninstallKey)){New-Item -Path $uninstallKey -Force' in setup and 'if (-not (Test-Path -LiteralPath $script:UserRegistryPath)) { New-Item -Path $script:UserRegistryPath -Force' in core and 'if (-not (Test-Path -LiteralPath $key)) { New-Item -Path $key -Force' in core,'subchaves como RemoteAgent preservadas no upgrade')
inst_app=setup[setup.find('function Install-Application'):setup.find('function Uninstall-Application')]
add('Setup-Wizard repara/reinicia RemoteAgent em todo upgrade (não só auto-update)',inst_app.find('$hasRemoteIdentity') < inst_app.find('if($isAutoUpdate){',inst_app.find('Register-AutoRunnerAutoUpdateTask')),'reparo/restart incondicional fora de if($isAutoUpdate)')
manifest_fn=core[core.find('function Test-AutoRunnerManifest'):core.find('\nfunction ',core.find('function Test-AutoRunnerManifest')+10)]
add('Test-AutoRunnerManifest não exige scripts/Invoke-QA.ps1 em produção',"'scripts/Invoke-QA.ps1'" not in manifest_fn and "'scripts/Export-Diagnostics.ps1'" in manifest_fn,'runtime de produção sem QA')
add('Install-RemoteAgentTask valida identidade e Start-RemoteAgentLoop loga erro de partida','Get-RemoteAgentIdentity' in remote_agent[remote_agent.find('function Install-RemoteAgentTask'):remote_agent.find('function Uninstall-RemoteAgentTask')] and "Write-RemoteAgentLog 'Remote Agent encerrado: identidade HKLM" in remote_agent,'sem falso sucesso de reparo')
add('C3: Find-SqlBackupAndFTPInstallations tem fast-path antes de CIM/WMI',0 < core.find('if (-not $DeepSearch)') < core.find('Win32_Service',core.find('function Find-SqlBackupAndFTPInstallations')) and 'Get-SqlBackupAndFTPServiceFast' in core,'retorna antes de WMI/Registro completo')
add('C4: Show-ConfigurationDialog usa -Quick e Runspace async sem travar UI','Get-SqlBackupAndFTPInstall -AllowNotFound -Quick' in manager and '$dialog.Add_Shown({' in manager and 'Get-SqlBakJobs -InstallInfo $InstallObj' in manager,'descoberta em background')
add('C5: RemoteAgent cache TTL, background tasks, poda de cache e Resolve-AgentNativeJobId','Start-AsyncJobCommandTask' in remote_agent and 'Start-AsyncJobEnvironmentPrewarmTask' in remote_agent and 'Optimize-AgentCacheRecord' in remote_agent and 'JOB_NOT_FOUND' in remote_agent[remote_agent.find('function Resolve-AgentNativeJobId'):remote_agent.find('function Start-AgentBackgroundTask')],'60s TTL + AGT-13 + compactação + CLI fallback')
diag_tail=diag_fn[diag_fn.find('New-Item -ItemType Directory -Path $destFull'):]
add('Core: Export-AutoRunnerDiagnostics permite Cloud Files também na verificação final do destino','-AllowCloudFilesReparsePoint' in diag_tail,'linha final de validação OneDrive corrigida')
add('Upgrade in-place: Manager/Updater/Tasks saem do diretório do app e Setup usa fallback transacional',"-WorkingDirectory $env:ProgramFiles" in manager and "SetCurrentDirectory($env:ProgramFiles)" in rd('scripts/Update-AutoRunner.ps1') and 'Sync-ApplicationDirectoryInPlace' in setup and 'Suspend-ApplicationScheduledTasks' in setup,'lock/CWD + suspensão de tarefas + fallback seguro')
add('v3.6.0: RemoteAgent expõe automação, download ZIP de diagnóstico e logs locais seguros',all(x in remote_agent for x in ('automationManage = $true','diagnosticsDownload = $true','localLogs = $true','function Get-AgentAutomationStatus','function Start-AsyncAutomationCommandTask','function Start-AsyncLocalLogsTask','function Resolve-AgentLocalLogPath')),'capabilities + ciclo completo + path guard')
add('v3.6.0: Control Plane + OpenAPI + Central Web expõem automação remota, ZIP download e logs locais',all(x in routes_ts for x in ('/api/v1/machines/:machineId/automation/configure','/api/v1/commands/:commandId/diagnostic-download','/api/v1/machines/:machineId/local-logs/list')) and all(x in app_js for x in ('openAutomationConfigurator','triggerMachineDiagnosticDownload','openMachineLocalLogs')) and 'style=' not in rd('apps/central-web/index.html').lower() and 'style=' not in app_js.lower(),'REST + UI sem inline style')
# 4.0 (#50): motion respects reduced-motion and the modal exit animation never leaves stale content behind.
css=rd('apps/central-web/app.css'); appjs=rd('apps/central-web/app.js')
add('Animações respeitam prefers-reduced-motion','@media (prefers-reduced-motion: reduce)' in css and 'reducedMotion.matches' in appjs,'CSS + fechamento imediato do modal')
add('Modal cancela limpeza ao reabrir durante a saída','function finishModalClose' in appjs and 'clearTimeout(modalCloseTimer)' in appjs and 'isModalClosing()' in appjs,'conteúdo novo não é apagado pelo timer')
cw_versions={re.search(r'app\.css\?v=(central-web-\d+)',rd(f'apps/central-web/{h}')).group(1) for h in ('index.html','scalar.html','webhook-guide.html')}
add('app.css com a mesma versão nas três páginas',len(cw_versions)==1,', '.join(sorted(cw_versions)))

# 4.5 (#51): Central de Contas (perfil PF/PJ, avatar sanitizado, sessões sem token).
adm_routes=rd('services/ms-a-rest/src/admin-routes.ts'); adm_sql=rd('deploy/postgres/init/005_platform_admin.sql'); acc_access=rd('services/shared/src/account-access.ts'); auth_ts=rd('services/ms-a-rest/src/auth.ts'); authz_ts=rd('services/shared/src/authz.ts')
add('Migration 005 idempotente e registrada',"version = '005_platform_admin'" in adm_sql and "INSERT INTO ar_schema_migrations(version) VALUES ('005_platform_admin')" in adm_sql and 'ADD COLUMN IF NOT EXISTS access_expires_at' in adm_sql,'status + data de acesso')
add('Empresas só pelo dono; usuários pelo dono ou Administrador da empresa, sempre por sessão',"principal.role !== 'platform_owner'" in adm_routes and "principal.authMethod !== 'session'" in adm_routes and "row.tenant_id !== manager.principal.tenantId" in adm_routes,'requireOwner / requireUserManager / loadUser')
authz_src=rd('services/shared/src/authz.ts'); migr7=rd('deploy/postgres/init/007_companies.sql')
add('Escopo por empresa: dono sem dados, lista nunca nula',"organizationIds: []" in authz_src and "return allowed;" in authz_src and "uuid[] is null or" in rd('services/ms-a-rest/src/domain.ts'),'resolveOrganizationScope devolve array')
add('Migration 007 cria Alpha Software com as organizações existentes',"version = '007_companies'" in migr7 and "'Alpha Software'" in migr7 and 'ar_tenant_members' in migr7,'backfill idempotente')
add('Login recusado para conta inativa/expirada','databaseHooks' in auth_ts and 'accountAccessBlock' in auth_ts and "platformOwnerSql" in acc_access,'hook session.create.before; dono nunca bloqueado')
add('Sessões abertas caem quando o acesso termina','assertAccountAccess(session.user.id)' in authz_ts and 'revokeUserSessions' in authz_ts,'getPrincipal revalida a cada request')
acc_routes=rd('services/ms-a-rest/src/account-routes.ts'); acc_sql=rd('deploy/postgres/init/004_account_center.sql')
add('Migration 004 idempotente e registrada',"version = '004_account_center'" in acc_sql and "INSERT INTO ar_schema_migrations(version) VALUES ('004_account_center')" in acc_sql and 'CREATE TABLE IF NOT EXISTS ar_account_profiles' in acc_sql,'perfil + avatar em bytea')
handlers=[h for h in acc_routes.split("app.")[1:] if h.startswith(('get(','patch(','put(','delete(','post(')) and "'/api/v1/auth/options'" not in h[:60]]
add('Rotas de conta resolvem a sessão antes do banco',handlers and all(h.find('requireAccount(req)') != -1 and (h.find('one(') == -1 or h.find('requireAccount(req)') < h.find('one(')) for h in handlers) and "req.headers['x-api-key']" in acc_routes,f'{len(handlers)} rotas; API key recusada')
add('Avatar passa por sanitizeAvatar e é servido com nosniff/sandbox','sanitizeAvatar(' in acc_routes and "'X-Content-Type-Options', 'nosniff'" in acc_routes and "sandbox" in acc_routes,'sem SVG, metadados ou bytes extras')
sess_sql=acc_routes[acc_routes.find("'/api/v1/account/sessions'"):acc_routes.find("'/api/v1/account/sessions/:sessionId'")]
add('Listagem de sessões não expõe token','"token"' not in sess_sql and 'token' not in sess_sql.split('from "session"')[0].lower(),'somente id, datas, IP e user-agent')
exec_sec_fn=core[core.find('function Test-AutoRunnerExecutionPathSecurity'):core.find('function Copy-SqliteDatabaseSnapshot')]
add('v3.6.1: Test-AutoRunnerExecutionPathSecurity aceita ProductRootPath em subpastas ADR-003 e RemoteAgent o usa','[string]$ProductRootPath' in exec_sec_fn and 'Split-Path -Parent $policyRoot' in exec_sec_fn and all(call in remote_agent for call in ('Test-AutoRunnerExecutionPathSecurity -ExecutablePath $installScript -AllowProductFullControlPolicy -ProductRootPath $AppRoot','Test-AutoRunnerExecutionPathSecurity -ExecutablePath $uninstallScript -AllowProductFullControlPolicy -ProductRootPath $AppRoot','Test-AutoRunnerExecutionPathSecurity -ExecutablePath $updater -AllowProductFullControlPolicy -ProductRootPath $appRoot')) and remote_agent.count('Test-AutoRunnerExecutionPathSecurity -ExecutablePath $installScript -AllowProductFullControlPolicy -ProductRootPath $AppRoot')==2,'scripts internos sob ADR-003 + proteção de ancestrais mantida')

report={'tool':'V301-Regression-QA.py','passed':sum(x['passed'] for x in R),'failed':sum(not x['passed'] for x in R),'results':R}
(ROOT/'test-results').mkdir(exist_ok=True); (ROOT/'test-results/v301-regression.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
sys.exit(1 if report['failed'] else 0)
