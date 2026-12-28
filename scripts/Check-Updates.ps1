#Requires -Version 5.1
[CmdletBinding()]
param(
    [string]$OutputPath = '',
    [switch]$IncludePrerelease,
    [switch]$Silent,
    [switch]$AutoApply,
    [switch]$Force,
    [switch]$RelaunchGuiIfRunning,
    [string]$SupportDir = (Join-Path $env:ProgramData 'SQLBackupAndFTPAuto')
)
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSCommandPath)
$module = Join-Path $root 'modules\AutoRunner.Core.psm1'
Import-Module $module -Force -DisableNameChecking

function Write-AutoUpdateCheckLog {
    param([string]$Message, [ValidateSet('TRACE','INFO','WARN','ERROR','SUCCESS')][string]$Level = 'INFO')
    $logPath = if (Test-Path -LiteralPath $SupportDir -PathType Container) { Join-Path $SupportDir 'logs\autoupdate.log' } else { Join-Path $env:TEMP 'SQLBackupAndFTPAuto\autoupdate.log' }
    try { Write-AutoRunnerLog -Path $logPath -Message $Message -Level $Level -Component 'AutoUpdateCheck' -NoConsole:$Silent } catch {}
}

# O instalador não executa PowerShell. Depois de uma atualização, esta tarefa (SYSTEM) alinha à versão
# instalada o runtime e a tarefa de boot que ficam em ProgramData, com o rollback do próprio reparo.
function Sync-AutoRunnerAutomation {
    $config = Read-AutoRunnerJson -Path (Join-Path $SupportDir 'config.json') -AllowMissing
    if ($null -eq $config) { return }
    $state = Get-AutoRunnerInstalledState -SupportDir $SupportDir
    $current = ([string](Get-AutoRunnerPropertyValue -InputObject $config -Name 'AppVersion' -Default '')) -eq (Get-AutoRunnerVersion)
    if ($current -and $state.HasTask -and (Test-Path -LiteralPath (Join-Path $SupportDir 'scripts\Run-SQLBackupAndFTPJob.ps1') -PathType Leaf)) { return }
    if (Test-AutoRunnerBackupJobActive -SupportDir $SupportDir) { return }
    # Uma falha persistente (SQLBackupAndFTP removido, por exemplo) é repetida uma vez por dia.
    $lastFailure = Get-ChildItem -Path (Join-Path $env:ProgramData 'SQLBackupAndFTPAuto-InstallFailures\InstallFailure_*.log') -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc | Select-Object -Last 1
    if ($lastFailure -and $lastFailure.LastWriteTimeUtc -gt [DateTime]::UtcNow.AddDays(-1)) { return }
    $installer = Join-Path $root 'scripts\Install-SQLBackupAndFTP-Auto.ps1'
    $repairArgs = @('-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',$installer,'-Mode','Repair','-SupportDir',$SupportDir,'-Quiet')
    $result = Invoke-AutoRunnerNativeProcess -FilePath (Get-AutoRunnerWindowsPowerShellPath) -Arguments $repairArgs -TimeoutMilliseconds 600000
    if ([int]$result.ExitCode -eq 0) { Write-AutoUpdateCheckLog ('Automação alinhada à versão ' + (Get-AutoRunnerVersion) + '.') 'SUCCESS' }
    else { Write-AutoUpdateCheckLog ("Alinhamento da automação retornou código $($result.ExitCode).") 'ERROR' }
}

if ($AutoApply -and (Test-AutoRunnerAdministrator)) {
    try { Sync-AutoRunnerAutomation } catch { Write-AutoUpdateCheckLog ('Falha ao alinhar a automação: ' + $_.Exception.Message) 'ERROR' }
    try {
        $updateState = Get-AutoRunnerAutoUpdateState -SupportDir $SupportDir
        $installedTag = 'v' + (Get-AutoRunnerVersion)
        if ([string]$updateState.LastAppliedVersion -ne $installedTag -and (Test-Path -LiteralPath $SupportDir -PathType Container)) {
            $updateState.LastAppliedVersion = $installedTag
            $updateState.FailureCount = 0
            $updateState.BackoffUntilUtc = ''
            Save-AutoRunnerAutoUpdateState -State $updateState -SupportDir $SupportDir
        }
    } catch {}
}

$effectivePrerelease = ([bool]$IncludePrerelease) -or ((Get-AutoRunnerReleaseChannel) -ne 'Stable')
if ($AutoApply -and -not $Force) {
    if (-not (Test-AutoRunnerShouldCheckUpdates -SupportDir $SupportDir)) {
        exit 0
    }
    if (Test-AutoRunnerBackupJobActive -SupportDir $SupportDir) {
        Write-AutoUpdateCheckLog 'Backup ativo em execução; atualização silenciosa adiada.' 'INFO'
        exit 0
    }
}

$info = $null
try {
    $info = Get-AutoRunnerUpdateInfo -IncludePrerelease:$effectivePrerelease -BypassCache:$Force -SupportDir $SupportDir
    $payload = [ordered]@{
        Success = $true
        IsUpdateAvailable = [bool]$info.IsUpdateAvailable
        Current = [string]$info.Current
        Tag = [string]$info.Tag
        DisplayVersion = [string]$info.DisplayVersion
        Name = [string]$info.Name
        PublishedAt = [string]$info.PublishedAt
        HtmlUrl = [string]$info.HtmlUrl
        ReleaseNotes = [string]$info.ReleaseNotes
        Error = ''
    }
}
catch {
    $info = $null
    $payload = [ordered]@{Success=$false;IsUpdateAvailable=$false;Current=(Get-AutoRunnerDisplayVersion);Tag='';DisplayVersion='';Name='';PublishedAt='';HtmlUrl='';ReleaseNotes='';Error=$_.Exception.Message}
    Write-AutoUpdateCheckLog ('Falha na verificação de atualização: ' + $_.Exception.Message) 'WARN'
}

if (-not [string]::IsNullOrWhiteSpace($OutputPath)) {
    Write-AutoRunnerJsonAtomic -InputObject $payload -Path $OutputPath -Depth 6
}

if ($AutoApply -and $info -and [bool]$info.IsUpdateAvailable) {
    if (-not (Test-AutoRunnerAdministrator)) {
        Write-AutoUpdateCheckLog 'AutoApply exige privilégios de administrador.' 'ERROR'
        if (-not $Silent) { throw 'AutoApply exige privilégios de administrador.' }
        exit 1
    }
    if (-not $Force -and (Test-AutoRunnerBackupJobActive -SupportDir $SupportDir)) {
        Write-AutoUpdateCheckLog 'Backup ativo detectado antes de aplicar atualização; atualização adiada.' 'INFO'
        exit 0
    }
    $updater = Join-Path $root 'scripts\Update-AutoRunner.ps1'
    if (-not (Test-Path -LiteralPath $updater -PathType Leaf)) {
        Write-AutoUpdateCheckLog "Script Update-AutoRunner.ps1 não encontrado em '$updater'." 'ERROR'
        if (-not $Silent) { throw "Updater não encontrado: $updater" }
        exit 1
    }
    Write-AutoUpdateCheckLog ("Nova versão detectada ($($info.DisplayVersion)); iniciando aplicação silenciosa.") 'INFO'
    $ps = Get-AutoRunnerWindowsPowerShellPath
    $updArgs = @('-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-File',$updater,'-Tag',[string]$info.Tag,'-SupportDir',$SupportDir)
    if ($Silent) { $updArgs += '-Silent' }
    if ($Force) { $updArgs += '-Force' }
    if ($RelaunchGuiIfRunning) { $updArgs += '-RelaunchGuiIfRunning' } else { $updArgs += '-NoLaunchAfterUpdate' }
    $argLine = Join-AutoRunnerProcessArguments -Arguments $updArgs
    $proc = Start-Process -FilePath $ps -ArgumentList $argLine -WorkingDirectory $env:ProgramFiles -WindowStyle Hidden -Wait -PassThru
    try { $proc.Refresh() } catch {}
    $rc = [int]$proc.ExitCode
    if ($rc -notin @(0, 1602)) {
        try {
            $state = Get-AutoRunnerAutoUpdateState -SupportDir $SupportDir
            $state.FailureCount = [int]$state.FailureCount + 1
            $backoffSec = [Math]::Min(21600, [int](300 * [Math]::Pow(2, [Math]::Min(6, $state.FailureCount - 1))))
            $state.BackoffUntilUtc = [DateTime]::UtcNow.AddSeconds($backoffSec).ToString('o')
            Save-AutoRunnerAutoUpdateState -State $state -SupportDir $SupportDir
        } catch {}
        Write-AutoUpdateCheckLog "Update-AutoRunner.ps1 retornou código $rc." 'ERROR'
        if (-not $Silent) { exit $rc }
    }
}
