#Requires -Version 5.1
<#
Ciclo de vida do instalador numa máquina Windows DESCARTÁVEL (Windows Sandbox ou VM), como administrador.
Instala, atualiza a partir da versão anterior, repara e remove. Usa somente uma matrícula sintética.
#>
param(
    [Parameter(Mandatory = $true)][string]$Setup,
    [Parameter(Mandatory = $true)][string]$PreviousSetup,
    [Parameter(Mandatory = $true)][string]$Version,
    [string]$Msi,
    [switch]$MsiOnly,
    [int]$TimeoutSeconds = 120,
    [string]$Report = (Join-Path $env:TEMP 'setup-lifecycle.txt'),
    [switch]$IUnderstandThisMachineIsDisposable
)
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
if (-not $IUnderstandThisMachineIsDisposable) { throw 'Este teste instala, desinstala e apaga dados do AutoRunner. Use uma máquina descartável.' }
$app = Join-Path $env:ProgramFiles 'Alpha Software\SQLBackupAndFTP AutoRunner'
$support = Join-Path $env:ProgramData 'SQLBackupAndFTPAuto'
$machine = 'HKLM:\SOFTWARE\Alpha Software\SQLBackupAndFTP AutoRunner'
$agentKey = "$machine\RemoteAgent"
$innoKey = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{6B0D2B3E-5A0C-4C1B-9B55-0C9A6F0E7D31}_is1'
$script:failed = 0
Set-Content -LiteralPath $Report -Value "Setup-Lifecycle-QA $Version" -Encoding UTF8
function Say([string]$Text) { Add-Content -LiteralPath $Report -Value $Text -Encoding UTF8 }
function Check([string]$Name, [bool]$Ok, [string]$Detail = '') { if (-not $Ok) { $script:failed++ }; Say ("[{0}] {1} {2}" -f $(if ($Ok) { 'PASS' } else { 'FAIL' }), $Name, $Detail) }
function Run([string]$File, [string]$Arguments) {
    $process = Start-Process -FilePath $File -ArgumentList $Arguments -PassThru; $null = $process.Handle
    if (-not $process.WaitForExit($TimeoutSeconds * 1000)) { $process.Kill(); return 'timeout' }
    return $process.ExitCode
}
function Entries {
    foreach ($root in 'HKLM:\Software', 'HKLM:\Software\WOW6432Node') {
        Get-ChildItem "$root\Microsoft\Windows\CurrentVersion\Uninstall" -ErrorAction SilentlyContinue | Get-ItemProperty |
            Where-Object { $_.PSObject.Properties['DisplayName'] -and $_.DisplayName -like '*AutoRunner*' }
    }
}
function Tasks { @(Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object { $_.TaskPath -in '\Alpha Software\', '\SQLBackupAndFTPAuto\' }) }
function Installed { try { (Get-Content -LiteralPath "$app\VERSION" -Raw).Trim() } catch { '' } }
function Export-Task([string]$Name) { try { ([xml](Export-ScheduledTask -TaskPath '\Alpha Software\' -TaskName $Name)).Task } catch { $null } }
# Ignora horário de início, valores padrão do Agendador, caixa e aspas de caminhos sem espaço.
function Shape($Task) { if ($Task) { (($Task.Triggers.OuterXml + $Task.Settings.OuterXml + $Task.Principals.OuterXml + $Task.Actions.OuterXml) -replace '<StartBoundary>[^<]*</StartBoundary>|<StopAtDurationEnd>true</StopAtDurationEnd>|<Duration>PT10M</Duration><WaitTimeout>PT1H</WaitTimeout>|"').ToLowerInvariant() } }

# Observa os processos criados pelo instalador; o pai de cada powershell.exe não pode ser o Setup.
$query = "SELECT * FROM __InstanceCreationEvent WITHIN 0.2 WHERE TargetInstance ISA 'Win32_Process'"
Register-CimIndicationEvent -Query $query -SourceIdentifier processes | Out-Null

if (-not $MsiOnly) {

Check 'Instalação limpa' ((Run $Setup '/silent /nolaunch') -eq 0) (Installed)
Check 'Versão instalada' ((Installed) -eq $Version)
$entry = @(Entries)
Check 'Uma entrada em Aplicativos instalados' ($entry.Count -eq 1) (($entry | ForEach-Object { $_.PSChildName }) -join ',')
foreach ($field in 'DisplayName', 'DisplayVersion', 'Publisher', 'DisplayIcon', 'InstallLocation', 'EstimatedSize', 'ModifyPath', 'UninstallString', 'QuietUninstallString') {
    Check "Campo $field" ([bool]$entry[0].PSObject.Properties[$field]) ([string]$entry[0].$field)
}
Check 'NoModify e NoRepair desligados' ($entry[0].NoModify -eq 0 -and $entry[0].NoRepair -eq 0)
Import-Module "$app\modules\AutoRunner.Core.psm1" -Force -DisableNameChecking
$policy = Test-AutoRunnerProductFullControlAcl -Path $app
Check 'Política de acesso ADR-003' $policy.IsCompliant (@($policy.Issues | Select-Object -First 3) -join '; ')
foreach ($file in 'SQLBackupAndFTP-AutoRunner-Setup.exe', 'scripts\Update-AutoRunner.ps1') {
    $security = Test-AutoRunnerExecutionPathSecurity -ExecutablePath "$app\$file" -AllowProductFullControlPolicy -ProductRootPath $app
    Check "Caminho executável aceito: $file" $security.IsSafe ($security.Issues -join '; ')
}
$manifest = Test-AutoRunnerManifest -RootPath $app -ManifestPath "$app\manifest.json"
Check 'Manifesto instalado' $manifest.IsValid ($manifest.Issues -join '; ')
Check 'Atalho do Menu Iniciar' (Test-Path "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\Alpha Software\SQLBackupAndFTP AutoRunner.lnk")
New-Item "$support\logs" -ItemType Directory -Force | Out-Null; Set-Content "$support\logs\qa.log" 'x'
$quiet = $entry[0].QuietUninstallString -match '^"([^"]+)"\s*(.*)$'
Check 'Desinstalação silenciosa' ($quiet -and (Run $Matches[1] ($Matches[2] + ' /SUPPRESSMSGBOXES')) -eq 0)
Start-Sleep -Seconds 2
Check 'Aplicativo removido e dados mantidos' (-not (Test-Path $app) -and (Test-Path "$support\logs\qa.log") -and @(Entries).Count -eq 0 -and @(Tasks).Count -eq 0 -and -not (Test-Path $machine)) "app=$(Test-Path $app) tarefas=$(@(Tasks).Count) reg=$(Test-Path $machine)"

Check 'Versão anterior instalada' ((Run $PreviousSetup '/silent /nolaunch') -eq 0) (Installed)
$legacy = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\SQLBackupAndFTPAuto'
New-Item $legacy -Force | Out-Null; New-ItemProperty $legacy DisplayName -Value 'SQLBackupAndFTP AutoRunner' | Out-Null
Add-Type -AssemblyName System.Security
$secret = [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes('synthetic-agent-secret-for-qafixture'), $null, 'LocalMachine')).TrimEnd('=').Replace('+', '-').Replace('/', '_')
New-Item $agentKey -Force | Out-Null
$identity = @{ AgentId = [guid]::NewGuid(); InstallId = [guid]::NewGuid(); MachineId = [guid]::NewGuid(); SecretProtected = $secret; BaseUrl = 'https://autorunner-sql.vercel.app'; WsUrl = 'wss://autorunner-sql.vercel.app/ws/agent' }
$identity.GetEnumerator() | ForEach-Object { New-ItemProperty $agentKey -Name $_.Key -Value ([string]$_.Value) -Force | Out-Null }
[void](Run $PreviousSetup '/silent /update /nolaunch')
$agentTask = 'SQLBackupAndFTP AutoRunner Remote Agent'; $updateTask = 'SQLBackupAndFTP AutoRunner AutoUpdate'
$before = @{ $agentTask = (Shape (Export-Task $agentTask)); $updateTask = (Shape (Export-Task $updateTask)) }
# Automação sintética: um SQLBackupAndFTP falso basta para o reparo que a tarefa AutoUpdate executa.
$fake = Join-Path $env:ProgramFiles 'SQLBackupAndFTP'; New-Item $fake -ItemType Directory -Force | Out-Null
foreach ($name in 'SqlBak.Job.Cli.exe', 'SBF.Application.exe') { Copy-Item "$env:SystemRoot\System32\whoami.exe" "$fake\$name" -Force }
$request = Join-Path $env:TEMP 'request.json'
@{ Product = 'SQLBackupAndFTP AutoRunner'; PreferredSqlBackupPath = $fake; Jobs = @(@{ Name = 'QA'; BackupType = 'Default'; ConfirmedByTechnician = $true }) } | ConvertTo-Json -Depth 5 | Set-Content $request -Encoding UTF8
$automation = Run 'powershell.exe' ("-NoProfile -ExecutionPolicy Bypass -File `"$app\scripts\Install-SQLBackupAndFTP-Auto.ps1`" -Mode Install -RequestFile `"$request`" -RequestSha256 " + (Get-FileHash $request).Hash)
Check 'Automação da versão anterior' ($automation -eq 0) "codigo=$automation"
if ($automation -ne 0) { Get-Content "$env:ProgramData\SQLBackupAndFTPAuto-InstallFailures\*.log" -ErrorAction SilentlyContinue | Where-Object { $_ -match 'FALHA|Erro:' } | ForEach-Object { Say "    $_" } }
Get-Event -SourceIdentifier processes -ErrorAction SilentlyContinue | Remove-Event
Check 'Atualização silenciosa' ((Run $Setup '/silent /update /nolaunch') -eq 0) (Installed)
Check 'Versão atualizada' ((Installed) -eq $Version)
$entry = @(Entries); Check 'Uma entrada após a atualização' ($entry.Count -eq 1 -and $entry[0].PSPath -like '*_is1') (($entry | ForEach-Object { $_.PSChildName }) -join ',')
$now = Get-ItemProperty $agentKey
Check 'Matrícula preservada' (@($identity.Keys | Where-Object { [string]$now.$_ -cne [string]$identity[$_] }).Count -eq 0)
foreach ($name in $agentTask, $updateTask) {
    $after = Shape (Export-Task $name); Check "Mesma definição: $name" ($after -and $after -eq $before[$name])
    if ($after -ne $before[$name]) { Say "    antes:  $($before[$name])"; Say "    depois: $after" }
}
Check 'Agente em execução' ((Get-ScheduledTask -TaskPath '\Alpha Software\' -TaskName $agentTask).State -eq 'Running')
$events = @(Get-Event -SourceIdentifier processes | ForEach-Object { $_.SourceEventArgs.NewEvent.TargetInstance })
$ids = @($events | Where-Object { $_.Name -match 'Setup|is-.*\.tmp|AutoRunner' } | ForEach-Object { $_.ProcessId })
$bad = @($events | Where-Object { $_.Name -eq 'powershell.exe' -and $_.ParentProcessId -in $ids })
Check 'Nenhum PowerShell iniciado pelo instalador' ($ids.Count -gt 0 -and $bad.Count -eq 0) "processos do setup=$($ids.Count)"
if ($automation -eq 0) {
    for ($i = 0; $i -lt 60; $i++) { $config = Get-Content "$support\config.json" -Raw | ConvertFrom-Json; if ($config.AppVersion -eq $Version) { break }; Start-Sleep 1 }
    Check 'Automação alinhada pela tarefa AutoUpdate' ($config.AppVersion -eq $Version) "$i s"
    Start-Sleep 3
    Import-Module "$app\modules\AutoRunner.Core.psm1" -Force -DisableNameChecking
    $state = Test-AutoRunnerInstallation
    $bad = @($state.Checks | Where-Object { -not $_.Ok }); Check 'Validação da automação' ($bad.Count -eq 0) (($bad | ForEach-Object { "$($_.Name): $($_.Detail)" }) -join ' | ')
}
Remove-Item "$app\scripts\Manager.ps1" -Force
$modify = [regex]::Match($entry[0].ModifyPath, '^"([^"]+)"\s*(.*)$')
Check 'Reparo pelo Aplicativos instalados' ((Run $modify.Groups[1].Value ($modify.Groups[2].Value + ' /silent /nolaunch')) -eq 0 -and (Test-Path "$app\scripts\Manager.ps1"))
Check 'Instalador preservado após reparo' (Test-Path "$app\SQLBackupAndFTP-AutoRunner-Setup.exe")
[void](Run "$app\SQLBackupAndFTP-AutoRunner-Setup.exe" '/uninstall /silent /purgedata')
for ($i = 0; $i -lt 30 -and ((Test-Path $app) -or (Test-Path $support)); $i++) { Start-Sleep 1 }
Check 'Remoção completa' (-not (Test-Path $app) -and -not (Test-Path $support) -and @(Entries).Count -eq 0 -and @(Tasks).Count -eq 0 -and -not (Test-Path $machine)) "app=$(Test-Path $app) dados=$(Test-Path $support) tarefas=$(@(Tasks).Count) reg=$(Test-Path $machine)"
}
if ($Msi) {
    $code = Run 'msiexec.exe' "/i `"$Msi`" /qn /norestart"; Check 'MSI instalado' ($code -eq 0 -and (Installed) -eq $Version) "codigo=$code"
    Import-Module "$app\modules\AutoRunner.Core.psm1" -Force -DisableNameChecking
    Check 'MSI aplica a política de acesso' ((Test-AutoRunnerProductFullControlAcl -Path $app).IsCompliant)
    $code = Run $Setup '/silent /nolaunch'; Check 'EXE recusado sobre o MSI' ($code -eq 7) "codigo=$code"
    Check 'Uma entrada do MSI' (@(Entries).Count -eq 1)
    $code = Run 'msiexec.exe' "/x `"$Msi`" /qn /norestart"; Check 'MSI removido' ($code -eq 0 -and -not (Test-Path $app) -and @(Entries).Count -eq 0) "codigo=$code"
    if ((Run $Setup '/silent /nolaunch') -eq 0) { $code = Run 'msiexec.exe' "/i `"$Msi`" /qn /norestart"; Check 'MSI recusado sobre o EXE' ($code -eq 1603 -and (Installed) -eq $Version) "codigo=$code" }
}
Say "FALHAS=$script:failed"
exit $script:failed
