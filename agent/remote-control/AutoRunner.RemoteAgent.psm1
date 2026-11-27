Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {}

$script:AgentRegistry = 'HKLM:\SOFTWARE\Alpha Software\SQLBackupAndFTP AutoRunner\RemoteAgent'
$script:AgentTaskName = 'SQLBackupAndFTP AutoRunner Remote Agent'
$script:AgentUpdateTaskName = 'SQLBackupAndFTP AutoRunner SelfUpdate'
$script:AgentTaskPath = '\Alpha Software\'
$script:ProtocolVersion = 1
$script:MaxMessageBytes = 1024 * 1024
$script:CommandCacheLimit = 50
$script:DiscoveryCacheTtlSeconds = 60
$script:MaxSummaryBytes = 4096
$script:MaxErrorSummaryChars = 2000
$script:MaxCliOutputBytes = 65536
$script:CoreModuleImported = $false
$script:CommandCache = $null
$script:CommandCacheLoadedPath = $null
$script:LastPersistedCacheHash = ''
$script:InstallCache = $null
$script:InstallCacheExpiresUtc = [DateTime]::MinValue
$script:JobsCache = $null
$script:JobsCacheInstallDir = ''
$script:JobsCacheExpiresUtc = [DateTime]::MinValue
$script:JobEnvCache = $null
$script:JobEnvCacheInstallDir = ''
$script:JobEnvCacheExpiresUtc = [DateTime]::MinValue
$script:ActiveRunnerMutex = $null
$script:AgentStartedUtc = [DateTime]::UtcNow

function Get-RemoteAgentCoreModule {
    Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'modules\AutoRunner.Core.psm1'
}

function Import-RemoteAgentCore {
    param([switch]$Force)
    if (-not $Force -and ($script:CoreModuleImported -or (Get-Command Get-AutoRunnerControlPlaneUrl -ErrorAction SilentlyContinue))) {
        $script:CoreModuleImported = $true
        return
    }
    $path = Get-RemoteAgentCoreModule
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        throw "AutoRunner.Core.psm1 não encontrado: $path"
    }
    Import-Module $path -Force:$Force -DisableNameChecking
    $script:CoreModuleImported = $true
}

function Get-RemoteAgentReparseStopRoot {
    param([Parameter(Mandatory = $true)][string]$Path)
    if (Test-AutoRunnerPathIsWithin -ChildPath $Path -ParentPath $env:ProgramData) {
        return $env:ProgramData
    }
    return [IO.Path]::GetPathRoot([IO.Path]::GetFullPath($Path))
}

function Assert-RemoteAgentSafePath {
    param([Parameter(Mandatory = $true)][string]$Path)
    Import-RemoteAgentCore
    $stopAt = Get-RemoteAgentReparseStopRoot -Path $Path
    if (Test-AutoRunnerPathHasReparsePoint -Path $Path -StopAtPath $stopAt) {
        throw "Caminho inseguro do Remote Agent (reparse point detectado): $Path"
    }
}

function Protect-RemoteAgentFileSystemAcl {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [switch]$AllowAuthenticatedReadOnFile
    )
    Assert-RemoteAgentSafePath -Path $Path
    if (-not (Test-Path -LiteralPath $Path)) { return }
    $isDir = Test-Path -LiteralPath $Path -PathType Container
    if ($isDir) {
        $acl = [Security.AccessControl.DirectorySecurity]::new()
        $inheritance = [Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit
    } else {
        $acl = [Security.AccessControl.FileSecurity]::new()
        $inheritance = [Security.AccessControl.InheritanceFlags]::None
    }
    $acl.SetAccessRuleProtection($true, $false)
    $adminsSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
    $acl.SetOwner($adminsSid)
    $propagation = [Security.AccessControl.PropagationFlags]::None
    $allow = [Security.AccessControl.AccessControlType]::Allow
    foreach ($sidText in @('S-1-5-18', 'S-1-5-32-544')) {
        $sid = [Security.Principal.SecurityIdentifier]::new($sidText)
        $rule = [Security.AccessControl.FileSystemAccessRule]::new($sid, [Security.AccessControl.FileSystemRights]::FullControl, $inheritance, $propagation, $allow)
        $acl.AddAccessRule($rule)
    }
    if (-not $isDir -and $AllowAuthenticatedReadOnFile) {
        $authSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-11')
        $readRule = [Security.AccessControl.FileSystemAccessRule]::new($authSid, [Security.AccessControl.FileSystemRights]::Read, $inheritance, $propagation, $allow)
        $acl.AddAccessRule($readRule)
    }
    if ($isDir) {
        [IO.Directory]::SetAccessControl($Path, $acl)
    } else {
        [IO.File]::SetAccessControl($Path, $acl)
    }
}

function Get-RemoteAgentRoot {
    param([switch]$Create)
    Import-RemoteAgentCore
    $root = Join-Path $env:ProgramData 'SQLBackupAndFTPAuto\remote-agent'
    Assert-RemoteAgentSafePath -Path $root
    if ($Create) {
        if (-not (Test-Path -LiteralPath $root -PathType Container)) {
            New-Item -ItemType Directory -Path $root -Force | Out-Null
        }
        Assert-RemoteAgentSafePath -Path $root
        if (Test-AutoRunnerAdministrator) {
            Protect-RemoteAgentFileSystemAcl -Path $root
        }
    }
    return $root
}

function Get-RemoteAgentDiagnosticsRoot {
    param([switch]$Create)
    Import-RemoteAgentCore
    $root = Join-Path $env:ProgramData 'SQLBackupAndFTPAuto-Diagnostics'
    Assert-RemoteAgentSafePath -Path $root
    if ($Create) {
        if (-not (Test-Path -LiteralPath $root -PathType Container)) {
            New-Item -ItemType Directory -Path $root -Force | Out-Null
        }
        Assert-RemoteAgentSafePath -Path $root
        if (Test-AutoRunnerAdministrator) {
            Protect-RemoteAgentFileSystemAcl -Path $root
        }
    }
    return $root
}

function Get-RemoteAgentConfigPath { Join-Path (Get-RemoteAgentRoot) 'agent.json' }
function Get-RemoteAgentCommandCachePath { Join-Path (Get-RemoteAgentRoot) 'command-cache.json' }
function Get-RemoteAgentUpdateStatePath { Join-Path (Get-RemoteAgentRoot) 'update-state.json' }
function Get-RemoteAgentLogPath { Join-Path (Join-Path (Get-RemoteAgentRoot) 'logs') 'agent.log' }

function Write-RemoteAgentLog {
    param(
        [Parameter(Mandatory = $true)][string]$Message,
        [ValidateSet('TRACE', 'INFO', 'WARN', 'ERROR', 'SUCCESS')][string]$Level = 'INFO'
    )
    try {
        $root = Get-RemoteAgentRoot -Create
        $logDir = Join-Path $root 'logs'
        Assert-RemoteAgentSafePath -Path $logDir
        if (-not (Test-Path -LiteralPath $logDir -PathType Container)) {
            New-Item -ItemType Directory -Path $logDir -Force | Out-Null
            if (Test-AutoRunnerAdministrator) { Protect-RemoteAgentFileSystemAcl -Path $logDir }
        }
        $logPath = Join-Path $logDir 'agent.log'
        Assert-RemoteAgentSafePath -Path $logPath
        Write-AutoRunnerLog -Path $logPath -Message $Message -Level $Level -Component 'RemoteAgent' -NoConsole -MaxSizeMB 10 -KeepFiles 5 -RetentionDays 30
    } catch {}
}

function Protect-RemoteAgentIdentityRegistry {
    if (-not (Test-Path -LiteralPath $script:AgentRegistry)) { New-Item -Path $script:AgentRegistry -Force | Out-Null }
    $subkey = $script:AgentRegistry.Substring('HKLM:\'.Length)
    $rights = [Security.AccessControl.RegistryRights]::ReadPermissions -bor
        [Security.AccessControl.RegistryRights]::ChangePermissions -bor [Security.AccessControl.RegistryRights]::TakeOwnership
    $key = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey($subkey, [Microsoft.Win32.RegistryKeyPermissionCheck]::ReadWriteSubTree, $rights)
    if ($null -eq $key) { throw 'Não foi possível abrir a chave de identidade do agente.' }
    try {
        $acl = $key.GetAccessControl([Security.AccessControl.AccessControlSections]::Access -bor [Security.AccessControl.AccessControlSections]::Owner)
        $acl.SetAccessRuleProtection($true, $false)
        $acl.SetOwner([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))
        foreach ($existing in $acl.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier])) {
            $acl.RemoveAccessRuleSpecific($existing)
        }
        foreach ($sidText in @('S-1-5-18', 'S-1-5-32-544')) {
            $rule = [Security.AccessControl.RegistryAccessRule]::new(
                [Security.Principal.SecurityIdentifier]::new($sidText),
                [Security.AccessControl.RegistryRights]::FullControl,
                [Security.AccessControl.InheritanceFlags]::ContainerInherit,
                [Security.AccessControl.PropagationFlags]::None,
                [Security.AccessControl.AccessControlType]::Allow
            )
            $acl.AddAccessRule($rule)
        }
        $key.SetAccessControl($acl)
    } finally {
        $key.Dispose()
    }
}

function Clear-RemoteAgentEnrollmentRequestId {
    if (Test-Path -LiteralPath $script:AgentRegistry) {
        Remove-ItemProperty -LiteralPath $script:AgentRegistry -Name 'EnrollmentRequestId' -ErrorAction SilentlyContinue
    }
}

function Get-RemoteAgentWebSocketUrl {
    $central = [uri](Get-AutoRunnerControlPlaneUrl)
    return ('wss://' + $central.Host + '/ws/agent')
}

function ConvertTo-AgentBase64Url([byte[]]$Bytes) { [Convert]::ToBase64String($Bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_') }
function ConvertFrom-AgentBase64Url([string]$Text) {
    $value = $Text.Replace('-', '+').Replace('_', '/')
    switch ($value.Length % 4) { 2 { $value += '==' } 3 { $value += '=' } }
    [Convert]::FromBase64String($value)
}
function Protect-AgentSecret([string]$Plain) {
    $bytes = [Text.Encoding]::UTF8.GetBytes($Plain)
    $protected = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, [Security.Cryptography.DataProtectionScope]::LocalMachine)
    ConvertTo-AgentBase64Url $protected
}
function Unprotect-AgentSecret([string]$Cipher) {
    $bytes = ConvertFrom-AgentBase64Url $Cipher
    $plain = [Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [Security.Cryptography.DataProtectionScope]::LocalMachine)
    [Text.Encoding]::UTF8.GetString($plain)
}

function Get-RemoteAgentIdentity {
    if (-not (Test-Path -LiteralPath $script:AgentRegistry)) { return $null }
    $row = Get-ItemProperty -Path $script:AgentRegistry -ErrorAction SilentlyContinue
    if (-not $row) { return $null }
    $secretCipher = [string](Get-AutoRunnerPropertyValue -InputObject $row -Name 'SecretProtected' -Default '')
    $secret = ''
    if (-not [string]::IsNullOrWhiteSpace($secretCipher)) {
        try { $secret = Unprotect-AgentSecret $secretCipher } catch {}
    }
    if ([string]::IsNullOrWhiteSpace($secret)) { return $null }
    [pscustomobject]@{
        AgentId = [string](Get-AutoRunnerPropertyValue -InputObject $row -Name 'AgentId' -Default '')
        Secret = $secret
        InstallId = [string](Get-AutoRunnerPropertyValue -InputObject $row -Name 'InstallId' -Default '')
        BaseUrl = [string](Get-AutoRunnerPropertyValue -InputObject $row -Name 'BaseUrl' -Default '')
        WsUrl = [string](Get-AutoRunnerPropertyValue -InputObject $row -Name 'WsUrl' -Default '')
        MachineId = [string](Get-AutoRunnerPropertyValue -InputObject $row -Name 'MachineId' -Default '')
    }
}

function Save-RemoteAgentIdentity($Identity) {
    Protect-RemoteAgentIdentityRegistry
    $values = @{
        AgentId = [string]$Identity.AgentId
        SecretProtected = Protect-AgentSecret ([string]$Identity.Secret)
        InstallId = [string]$Identity.InstallId
        BaseUrl = [string]$Identity.BaseUrl
        WsUrl = [string]$Identity.WsUrl
        MachineId = [string]$Identity.MachineId
    }
    foreach ($name in $values.Keys) { New-ItemProperty -Path $script:AgentRegistry -Name $name -Value $values[$name] -PropertyType String -Force | Out-Null }
    Protect-RemoteAgentIdentityRegistry
}

function Get-OrCreateRemoteRegistryId([string]$Name) {
    try {
        $row = Get-ItemProperty -LiteralPath $script:AgentRegistry -Name $Name -ErrorAction Stop
        $existing = [string](Get-AutoRunnerPropertyValue -InputObject $row -Name $Name -Default '')
        if ($existing) { return $existing }
    } catch {}
    $value = [Guid]::NewGuid().ToString()
    Protect-RemoteAgentIdentityRegistry
    New-ItemProperty -LiteralPath $script:AgentRegistry -Name $Name -Value $value -PropertyType String -Force | Out-Null
    return $value
}
function Get-OrCreateRemoteInstallId { Get-OrCreateRemoteRegistryId 'InstallId' }

function Get-AgentStableMachineKey {
    try {
        $guid = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Cryptography' -Name MachineGuid -ErrorAction Stop).MachineGuid
        if ($guid) { return [string]$guid }
    } catch {}
    return ($env:COMPUTERNAME + '-' + (Get-OrCreateRemoteInstallId))
}

function Get-AgentCapabilities {
    param($Install = $null)
    Import-RemoteAgentCore
    if ($null -eq $Install) {
        try { $Install = Find-SqlBackupAndFTPInstallations -Quick | Select-Object -First 1 } catch {}
    }
    $hasCli = [bool]($Install -and $Install.CliPath -and (Test-Path -LiteralPath ([string]$Install.CliPath) -PathType Leaf))
    [ordered]@{
        jobList = $true; jobRun = $true; jobRunBackupType = $true; inventoryRefresh = $true
        diagnostics = $true; diagnosticsDownload = $true; commandCancel = $true; agentUpdate = $true
        automationManage = $true; localLogs = $true
        jobConfigRead = $hasCli; jobCreate = $hasCli; jobUpdate = $hasCli; jobDelete = $hasCli; jobLogs = $hasCli
        jobEnvironment = $hasCli; jobTestConnection = $hasCli
    }
}

function Get-AgentAutomationStatus {
    Import-RemoteAgentCore
    $supportDir = Get-AutoRunnerDefaultSupportDir
    $taskName = 'SQLBackupAndFTP AutoRunner'
    $taskPath = '\SQLBackupAndFTPAuto\'
    $stateInfo = Get-AutoRunnerInstalledState -SupportDir $supportDir -TaskName $taskName -TaskPath $taskPath
    $cfg = $null
    if ($stateInfo.HasConfiguration) {
        try { $cfg = Read-AutoRunnerJson -Path (Join-Path $supportDir 'config.json') -AllowMissing } catch {}
    }
    $taskState = 'Missing'
    $lastTaskRunAt = $null
    $nextTaskRunAt = $null
    try {
        $taskObj = Get-ScheduledTask -TaskName $taskName -TaskPath $taskPath -ErrorAction SilentlyContinue
        if ($taskObj) {
            $taskState = [string]$taskObj.State
            $taskInfo = Get-ScheduledTaskInfo -TaskName $taskName -TaskPath $taskPath -ErrorAction SilentlyContinue
            if ($taskInfo) {
                if ($taskInfo.LastRunTime -and $taskInfo.LastRunTime.Year -gt 1999) {
                    $lastTaskRunAt = $taskInfo.LastRunTime.ToUniversalTime().ToString('o')
                }
                if ($taskInfo.NextRunTime -and $taskInfo.NextRunTime.Year -gt 1999) {
                    $nextTaskRunAt = $taskInfo.NextRunTime.ToUniversalTime().ToString('o')
                }
            }
        }
    } catch {}
    $configuredJobs = @()
    if ($cfg) {
        foreach ($j in @(Get-AutoRunnerPropertyValue -InputObject $cfg -Name 'Jobs' -Default @())) {
            $jName = [string](Get-AutoRunnerPropertyValue -InputObject $j -Name 'Name' -Default '')
            if ([string]::IsNullOrWhiteSpace($jName)) { continue }
            $configuredJobs += [ordered]@{
                name = $jName
                backupType = [string](Get-AutoRunnerPropertyValue -InputObject $j -Name 'BackupType' -Default 'Default')
                confirmedAtUtc = (Get-AutoRunnerPropertyValue -InputObject $j -Name 'ConfirmedAtUtc' -Default $null)
            }
        }
    }
    $exec = if ($cfg) { Get-AutoRunnerPropertyValue -InputObject $cfg -Name 'Execution' -Default $null } else { $null }
    $log = if ($cfg) { Get-AutoRunnerPropertyValue -InputObject $cfg -Name 'Logging' -Default $null } else { $null }
    return [ordered]@{
        installed = [bool]($stateInfo.HasConfiguration -and $stateInfo.HasTask)
        hasConfiguration = [bool]$stateInfo.HasConfiguration
        hasTask = [bool]$stateInfo.HasTask
        taskState = $taskState
        lastTaskRunAt = $lastTaskRunAt
        nextTaskRunAt = $nextTaskRunAt
        appVersion = if ($cfg) { [string](Get-AutoRunnerPropertyValue -InputObject $cfg -Name 'AppVersion' -Default '') } else { '' }
        updatedAtUtc = if ($cfg) { (Get-AutoRunnerPropertyValue -InputObject $cfg -Name 'UpdatedAtUtc' -Default $null) } else { $null }
        supportDir = $supportDir
        jobs = @($configuredJobs)
        execution = if ($exec) {
            [ordered]@{
                startupDelayMinutes = [int](Get-AutoRunnerPropertyValue -InputObject $exec -Name 'StartupDelayMinutes' -Default 0)
                minimumIntervalHours = [int](Get-AutoRunnerPropertyValue -InputObject $exec -Name 'MinimumIntervalHours' -Default 0)
                retryCount = [int](Get-AutoRunnerPropertyValue -InputObject $exec -Name 'RetryCount' -Default 0)
                retryDelayMinutes = [int](Get-AutoRunnerPropertyValue -InputObject $exec -Name 'RetryDelayMinutes' -Default 5)
                retryOnCliError = [bool](Get-AutoRunnerPropertyValue -InputObject $exec -Name 'RetryOnCliError' -Default $false)
                serviceWaitSeconds = [int](Get-AutoRunnerPropertyValue -InputObject $exec -Name 'ServiceWaitSeconds' -Default 60)
                sqlServiceWaitSeconds = [int](Get-AutoRunnerPropertyValue -InputObject $exec -Name 'SqlServiceWaitSeconds' -Default 60)
                sqlServiceWaitMode = [string](Get-AutoRunnerPropertyValue -InputObject $exec -Name 'SqlServiceWaitMode' -Default 'AnyAutomaticLocal')
                executionTimeLimitHours = [int](Get-AutoRunnerPropertyValue -InputObject $exec -Name 'ExecutionTimeLimitHours' -Default 8)
                postJobDelaySeconds = [int](Get-AutoRunnerPropertyValue -InputObject $exec -Name 'PostJobDelaySeconds' -Default 0)
                stopOnFirstFailure = [bool](Get-AutoRunnerPropertyValue -InputObject $exec -Name 'StopOnFirstFailure' -Default $false)
                taskRestartOnFailure = [bool](Get-AutoRunnerPropertyValue -InputObject $exec -Name 'TaskRestartOnFailure' -Default $false)
                taskRestartCount = [int](Get-AutoRunnerPropertyValue -InputObject $exec -Name 'TaskRestartCount' -Default 1)
                taskRestartIntervalMinutes = [int](Get-AutoRunnerPropertyValue -InputObject $exec -Name 'TaskRestartIntervalMinutes' -Default 15)
            }
        } else { $null }
        logging = if ($log) {
            [ordered]@{
                maxSizeMB = [int](Get-AutoRunnerPropertyValue -InputObject $log -Name 'MaxSizeMB' -Default 10)
                keepFiles = [int](Get-AutoRunnerPropertyValue -InputObject $log -Name 'KeepFiles' -Default 10)
                retentionDays = [int](Get-AutoRunnerPropertyValue -InputObject $log -Name 'RetentionDays' -Default 90)
            }
        } else { $null }
    }
}

function Get-AgentMachineInfo {
    $automation = $null
    try { $automation = Get-AgentAutomationStatus } catch {}
    [ordered]@{
        stableKey = Get-AgentStableMachineKey
        displayName = $env:COMPUTERNAME
        hostname = $env:COMPUTERNAME
        osName = [Environment]::OSVersion.Platform.ToString()
        osVersion = [Environment]::OSVersion.VersionString
        architecture = $env:PROCESSOR_ARCHITECTURE
        metadata = @{ domain = $env:USERDOMAIN; automation = $automation }
    }
}

function Convert-AgentConfidence($Value) {
    switch -Regex ([string]$Value) { 'High' { 90 } 'Medium' { 65 } 'Low' { 35 } default { 50 } }
}

function Get-RemoteAgentInventory {
    Import-RemoteAgentCore
    $install = $null; $discovery = $null; $jobs = @()
    $cliTrusted = $false; $cliSecurityIssues = @()
    try {
        $all = @(Find-SqlBackupAndFTPInstallations -Quick)
        if ($all.Count -eq 0) { $all = @(Find-SqlBackupAndFTPInstallations -DeepSearch) }
        if ($all.Count -gt 0) {
            foreach ($candidate in $all) {
                $candidateCli = [string](Get-AutoRunnerPropertyValue -InputObject $candidate -Name 'CliPath' -Default '')
                if (-not $candidateCli) {
                    $candidateDir = [string](Get-AutoRunnerPropertyValue -InputObject $candidate -Name 'InstallDir' -Default '')
                    if ($candidateDir) { $candidateCli = Join-Path $candidateDir 'SqlBak.Job.Cli.exe' }
                }
                if ($candidateCli -and (Test-Path -LiteralPath $candidateCli -PathType Leaf)) {
                    try {
                        $sec = Test-AutoRunnerExecutionPathSecurity -ExecutablePath $candidateCli
                        if ($sec.IsSafe) {
                            $install = $candidate
                            $cliTrusted = $true
                            break
                        }
                    } catch {}
                }
            }
            if ($null -eq $install) { $install = $all[0] }
        }
    } catch {}

    $installDir = ''
    $cliPath = ''
    if ($install) {
        $installDir = [string](Get-AutoRunnerPropertyValue -InputObject $install -Name 'InstallDir' -Default '')
        $cliPath = [string](Get-AutoRunnerPropertyValue -InputObject $install -Name 'CliPath' -Default '')
        if (-not $cliPath -and $installDir) { $cliPath = Join-Path $installDir 'SqlBak.Job.Cli.exe' }
        if (-not $cliTrusted -and $cliPath -and (Test-Path -LiteralPath $cliPath -PathType Leaf)) {
            try {
                $sec = Test-AutoRunnerExecutionPathSecurity -ExecutablePath $cliPath
                $cliTrusted = [bool]$sec.IsSafe
                if (-not $cliTrusted) { $cliSecurityIssues = @($sec.Issues) }
            } catch {
                $cliTrusted = $false
                $cliSecurityIssues = @($_.Exception.Message)
            }
        }
        try {
            if ($cliTrusted) {
                $discovery = Get-SqlBakJobs -InstallInfo $install
            } else {
                $discovery = Get-SqlBakJobs -InstallInfo $install -DisableCliFallback
            }
            $jobs = @(Get-AutoRunnerPropertyValue -InputObject $discovery -Name 'Jobs' -Default @())
        } catch {}
    }

    $mapped = @()
    foreach ($job in $jobs) {
        $jobId = Get-AutoRunnerPropertyValue -InputObject $job -Name 'Id'
        $jobName = [string](Get-AutoRunnerPropertyValue -InputObject $job -Name 'Name' -Default '')
        if ([string]::IsNullOrWhiteSpace($jobName)) { continue }
        $jobType = [string](Get-AutoRunnerPropertyValue -InputObject $job -Name 'Type' -Default 'Desconhecido')
        if ($jobType -ieq 'Restore') { continue }
        $selectable = [bool](Get-AutoRunnerPropertyValue -InputObject $job -Name 'Selectable' -Default $true)
        $isBackup = Get-AutoRunnerPropertyValue -InputObject $job -Name 'IsBackup' -Default $null
        if ($isBackup -eq $false) { $selectable = $false }
        $stable = if ($jobId) { [string]$jobId } else { $jobName }
        $meta = @{
            selectable = $selectable
            rawType = Get-AutoRunnerPropertyValue -InputObject $job -Name 'RawType'
        }
        if (-not $selectable) {
            $meta['unavailableReason'] = 'Somente jobs do tipo Backup podem ser alterados ou executados.'
        }
        $mapped += [ordered]@{
            stableKey = $stable
            nativeJobId = $(if ($jobId) { [string]$jobId } else { $null })
            name = $jobName
            jobType = $jobType
            isScheduled = Get-AutoRunnerPropertyValue -InputObject $job -Name 'IsScheduled'
            scheduleState = $null
            lastNativeRunAt = Get-AutoRunnerPropertyValue -InputObject $job -Name 'LastRunAt'
            source = [string](Get-AutoRunnerPropertyValue -InputObject $job -Name 'Source' -Default '')
            confidence = Convert-AgentConfidence (Get-AutoRunnerPropertyValue -InputObject $job -Name 'Confidence' -Default '')
            databases = @()
            destinations = @()
            metadata = $meta
        }
    }

    $sqlBackup = [ordered]@{ present = $false }
    if ($install) {
        $serviceName = [string](Get-AutoRunnerPropertyValue -InputObject $install -Name 'ServiceName' -Default '')
        $serviceState = [string](Get-AutoRunnerPropertyValue -InputObject $install -Name 'ServiceState' -Default '')
        if (([string]::IsNullOrWhiteSpace($serviceName) -or [string]::IsNullOrWhiteSpace($serviceState)) -and -not [string]::IsNullOrWhiteSpace($installDir)) {
            try {
                $svc = Get-SqlBackupAndFTPService -InstallDir $installDir
                if ($svc) {
                    if ([string]::IsNullOrWhiteSpace($serviceName)) { $serviceName = [string](Get-AutoRunnerPropertyValue -InputObject $svc -Name 'Name' -Default '') }
                    if ([string]::IsNullOrWhiteSpace($serviceState)) { $serviceState = [string](Get-AutoRunnerPropertyValue -InputObject $svc -Name 'State' -Default '') }
                }
            } catch {}
        }
        $detectionSources = @(Get-AutoRunnerPropertyValue -InputObject $install -Name 'DetectionSources' -Default @())
        $scoreVal = Get-AutoRunnerPropertyValue -InputObject $install -Name 'Score' -Default $null
        if ($null -eq $scoreVal) {
            $scoreVal = Get-AutoRunnerPropertyValue -InputObject $install -Name 'DetectionScore' -Default 0
        }
        $sqlBackup = [ordered]@{
            present = $true
            installPath = $installDir
            appVersion = [string](Get-AutoRunnerPropertyValue -InputObject $install -Name 'AppVersion' -Default '')
            cliVersion = [string](Get-AutoRunnerPropertyValue -InputObject $install -Name 'CliVersion' -Default '')
            serviceName = $serviceName
            serviceStatus = $serviceState
            discoverySource = [string]($detectionSources -join '; ')
            discoveryConfidence = [int]$scoreVal
            raw = @{
                configRoot = $(if ($discovery) { Get-AutoRunnerPropertyValue -InputObject $discovery -Name 'ConfigRoot' } else { $null })
                cliTrusted = $cliTrusted
                cliSecurityIssues = @($cliSecurityIssues)
            }
        }
    }
    [ordered]@{ inventoryComplete = $true; machine = Get-AgentMachineInfo; capabilities = (Get-AgentCapabilities -Install $install); sqlBackup = $sqlBackup; jobs = $mapped }
}

function Get-AgentUtf8Head {
    param([Parameter(Mandatory = $true)][string]$Text, [Parameter(Mandatory = $true)][int]$MaxBytes)
    if ($MaxBytes -le 0 -or [string]::IsNullOrEmpty($Text)) { return '' }
    $enc = [Text.Encoding]::UTF8
    if ($enc.GetByteCount($Text) -le $MaxBytes) { return $Text }
    $low = 0
    $high = $Text.Length
    while ($low -lt $high) {
        $mid = [int][Math]::Ceiling(($low + $high) / 2)
        if ($enc.GetByteCount($Text.Substring(0, $mid)) -le $MaxBytes) { $low = $mid }
        else { $high = $mid - 1 }
    }
    if ($low -gt 0 -and [char]::IsHighSurrogate($Text[$low - 1])) { $low-- }
    return $Text.Substring(0, $low)
}

function Get-AgentUtf8Tail {
    param([Parameter(Mandatory = $true)][string]$Text, [Parameter(Mandatory = $true)][int]$MaxBytes)
    if ($MaxBytes -le 0 -or [string]::IsNullOrEmpty($Text)) { return '' }
    $enc = [Text.Encoding]::UTF8
    if ($enc.GetByteCount($Text) -le $MaxBytes) { return $Text }
    $low = 0
    $high = $Text.Length
    while ($low -lt $high) {
        $mid = [int][Math]::Floor(($low + $high) / 2)
        if ($enc.GetByteCount($Text.Substring($mid)) -le $MaxBytes) { $high = $mid }
        else { $low = $mid + 1 }
    }
    if ($high -lt $Text.Length -and [char]::IsLowSurrogate($Text[$high])) { $high++ }
    return $Text.Substring($high)
}

function Format-AgentUtf8Truncated {
    param([AllowNull()][string]$Text, [int]$MaxBytes = 4096)
    if ([string]::IsNullOrEmpty($Text)) { return '' }
    $enc = [Text.Encoding]::UTF8
    if ($enc.GetByteCount($Text) -le $MaxBytes) { return $Text }
    $suffix = '...'
    $budget = [Math]::Max(0, $MaxBytes - $enc.GetByteCount($suffix))
    return (Get-AgentUtf8Head -Text $Text -MaxBytes $budget) + $suffix
}

function Format-AgentCliOutputBounded {
    param([AllowNull()][string]$Text, [int]$MaxBytes = 65536)
    if ([string]::IsNullOrEmpty($Text)) { return '' }
    $enc = [Text.Encoding]::UTF8
    $totalBytes = $enc.GetByteCount($Text)
    if ($totalBytes -le $MaxBytes) { return $Text }
    $marker = "`n... [saída truncada: total $totalBytes bytes, limite $MaxBytes bytes] ...`n"
    $markerBytes = $enc.GetByteCount($marker)
    if ($markerBytes -ge $MaxBytes) { return (Format-AgentUtf8Truncated -Text $Text -MaxBytes $MaxBytes) }
    $remaining = $MaxBytes - $markerBytes
    $headBudget = [int][Math]::Floor($remaining / 2)
    $tailBudget = $remaining - $headBudget
    $head = Get-AgentUtf8Head -Text $Text -MaxBytes $headBudget
    $tail = Get-AgentUtf8Tail -Text $Text -MaxBytes $tailBudget
    return ($head + $marker + $tail)
}

function New-AgentEnvelope([string]$Type, $Payload, [string]$CorrelationId = $null) {
    [ordered]@{ protocolVersion = $script:ProtocolVersion; messageId = [Guid]::NewGuid().ToString(); type = $Type; sentAt = ([DateTime]::UtcNow.ToString('o')); correlationId = $CorrelationId; payload = $Payload }
}

function Send-AgentEnvelope($Socket, $Envelope, [int]$TimeoutMilliseconds = 15000) {
    if ($null -eq $Socket -or $Socket.State -ne [Net.WebSockets.WebSocketState]::Open) {
        throw 'WebSocket não está conectado.'
    }
    $json = $Envelope | ConvertTo-Json -Depth 15 -Compress
    $bytes = [Text.Encoding]::UTF8.GetBytes($json)
    if ($bytes.Length -gt $script:MaxMessageBytes) { throw 'Envelope excede o limite local de tamanho.' }
    $segment = New-Object ArraySegment[byte] -ArgumentList (,$bytes)
    $cts = New-Object Threading.CancellationTokenSource
    $cts.CancelAfter($TimeoutMilliseconds)
    try { $Socket.SendAsync($segment, [Net.WebSockets.WebSocketMessageType]::Text, $true, $cts.Token).GetAwaiter().GetResult() | Out-Null }
    finally { $cts.Dispose() }
}

function New-AgentReceiveState {
    $buffer = New-Object byte[] 65536
    [pscustomobject]@{
        Segment = [ArraySegment[byte]]::new($buffer)
        Stream = [IO.MemoryStream]::new()
        Pending = $null
    }
}

function Receive-AgentEnvelope($Socket, $ReceiveState, [int]$TimeoutMilliseconds = 1000) {
    $elapsed = [Diagnostics.Stopwatch]::StartNew()
    do {
        if ($null -eq $ReceiveState.Pending) {
            $ReceiveState.Pending = $Socket.ReceiveAsync($ReceiveState.Segment, [Threading.CancellationToken]::None)
        }
        $remaining = [Math]::Max(0, $TimeoutMilliseconds - [int]$elapsed.ElapsedMilliseconds)
        if (-not $ReceiveState.Pending.Wait($remaining)) { return $null }
        $result = $ReceiveState.Pending.GetAwaiter().GetResult()
        $ReceiveState.Pending = $null
        if ($result.MessageType -eq [Net.WebSockets.WebSocketMessageType]::Close) {
            $closeCode = if ($null -ne $Socket.CloseStatus) { [int]$Socket.CloseStatus } elseif ($null -ne $result.CloseStatus) { [int]$result.CloseStatus } else { 0 }
            $closeReason = if ($Socket.CloseStatusDescription) { [string]$Socket.CloseStatusDescription } else { [string]$result.CloseStatusDescription }
            $ex = [InvalidOperationException]::new("WebSocket fechado pelo servidor ($closeCode $closeReason).")
            $ex.Data['WebSocketCloseCode'] = $closeCode
            $ex.Data['WebSocketCloseReason'] = $closeReason
            throw $ex
        }
        if ($result.MessageType -ne [Net.WebSockets.WebSocketMessageType]::Text) { throw 'Mensagem WebSocket precisa usar texto.' }
        if (($ReceiveState.Stream.Length + $result.Count) -gt $script:MaxMessageBytes) { throw 'Mensagem WebSocket excede o limite local.' }
        $ReceiveState.Stream.Write($ReceiveState.Segment.Array, 0, $result.Count)
    } while (-not $result.EndOfMessage)
    $text = [Text.Encoding]::UTF8.GetString($ReceiveState.Stream.ToArray())
    $ReceiveState.Stream.SetLength(0)
    $ReceiveState.Stream.Position = 0
    return ($text | ConvertFrom-Json -ErrorAction Stop)
}

function Initialize-AgentCommandCache {
    Import-RemoteAgentCore
    $path = Get-RemoteAgentCommandCachePath
    if ($null -ne $script:CommandCache -and $script:CommandCacheLoadedPath -ceq $path) { return }
    $list = [System.Collections.Generic.List[object]]::new()
    Assert-RemoteAgentSafePath -Path $path
    if (Test-Path -LiteralPath $path -PathType Leaf) {
        try {
            $loaded = Read-AutoRunnerJson -Path $path -AllowMissing
            foreach ($item in @($loaded)) {
                if ($null -ne $item) { [void]$list.Add($item) }
            }
        } catch {}
    }
    $script:CommandCache = $list
    $script:CommandCacheLoadedPath = $path
}

function Optimize-AgentCacheRecord($Record) {
    if ($null -eq $Record) { return $null }
    $isPending = [bool](Get-AutoRunnerPropertyValue -InputObject $Record -Name 'pendingDelivery' -Default $false)
    if ($isPending) { return $Record }
    $recType = [string](Get-AutoRunnerPropertyValue -InputObject $Record -Name 'type' -Default '')
    $completed = Get-AutoRunnerPropertyValue -InputObject $Record -Name 'completedPayload'
    $compactCompleted = $completed
    if ($null -ne $completed) {
        $compStatus = [string](Get-AutoRunnerPropertyValue -InputObject $completed -Name 'status' -Default 'succeeded')
        $compSuccess = [bool](Get-AutoRunnerPropertyValue -InputObject $completed -Name 'success' -Default ($compStatus -eq 'succeeded'))
        $compErrCode = Get-AutoRunnerPropertyValue -InputObject $completed -Name 'errorCode'
        $compErrSum = [string](Get-AutoRunnerPropertyValue -InputObject $completed -Name 'errorSummary' -Default '')
        if ($compErrSum.Length -gt 512) { $compErrSum = $compErrSum.Substring(0, 512) }
        $compactResult = $null
        $origResult = Get-AutoRunnerPropertyValue -InputObject $completed -Name 'result'
        if ($null -ne $origResult) {
            if ($recType -in @('getJobLogs', 'getJobConfig', 'getJobEnvironment', 'collectDiagnostics', 'readLocalLogs', 'listLocalLogs', 'configureAutomation', 'validateAutomation', 'command.getJobLogs', 'command.getJobConfig', 'command.getJobEnvironment', 'command.collectDiagnostics', 'command.readLocalLogs', 'command.listLocalLogs', 'command.configureAutomation', 'command.validateAutomation')) {
                $compactResult = [ordered]@{ pruned = $true }
            } else {
                $serializedLen = 0
                try { $serializedLen = ($origResult | ConvertTo-Json -Depth 6 -Compress).Length } catch { $serializedLen = 4096 }
                if ($serializedLen -gt 2048) {
                    $compactResult = [ordered]@{ pruned = $true }
                } else {
                    $compactResult = $origResult
                }
            }
        }
        $compactCompleted = [ordered]@{
            commandId = [string](Get-AutoRunnerPropertyValue -InputObject $completed -Name 'commandId' -Default '')
            status = $compStatus
            success = $compSuccess
            result = $compactResult
            errorCode = $compErrCode
            errorSummary = if ([string]::IsNullOrWhiteSpace($compErrSum)) { $null } else { $compErrSum }
        }
    }
    return [pscustomobject]@{
        commandId = [string](Get-AutoRunnerPropertyValue -InputObject $Record -Name 'commandId' -Default '')
        type = $recType
        completedPayload = $compactCompleted
        executionPayload = $null
        extraEnvelope = $null
        pendingDelivery = $false
        completedAt = [string](Get-AutoRunnerPropertyValue -InputObject $Record -Name 'completedAt' -Default '')
    }
}

function Persist-AgentCommandCache {
    [void](Get-RemoteAgentRoot -Create)
    $path = Get-RemoteAgentCommandCachePath
    Assert-RemoteAgentSafePath -Path $path
    $items = @($script:CommandCache.ToArray())
    $jsonPayload = ConvertTo-Json -InputObject $items -Depth 15 -Compress
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $hash = ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($jsonPayload)))).Replace('-', '')
    } finally { $sha.Dispose() }
    if ($hash -ceq $script:LastPersistedCacheHash -and (Test-Path -LiteralPath $path -PathType Leaf)) {
        return
    }
    Write-AutoRunnerJsonAtomic -InputObject $items -Path $path -Depth 15
    if (Test-AutoRunnerAdministrator) { Protect-RemoteAgentFileSystemAcl -Path $path }
    $script:LastPersistedCacheHash = $hash
}

function Read-AgentCommandCache {
    Initialize-AgentCommandCache
    return @($script:CommandCache.ToArray())
}

function Get-CachedAgentCommand([string]$CommandId) {
    Initialize-AgentCommandCache
    for ($i = $script:CommandCache.Count - 1; $i -ge 0; $i--) {
        $item = $script:CommandCache[$i]
        if ([string](Get-AutoRunnerPropertyValue -InputObject $item -Name 'commandId' -Default '') -eq $CommandId) {
            return $item
        }
    }
    return $null
}

function Save-CachedAgentCommand {
    param(
        [Parameter(Mandatory = $true)][string]$CommandId,
        [Parameter(Mandatory = $true)][string]$Type,
        [Parameter(Mandatory = $true)]$CompletedPayload,
        $ExecutionPayload = $null,
        $ExtraEnvelope = $null,
        [bool]$PendingDelivery = $false
    )
    Initialize-AgentCommandCache
    $next = [System.Collections.Generic.List[object]]::new()
    foreach ($item in $script:CommandCache) {
        if ([string](Get-AutoRunnerPropertyValue -InputObject $item -Name 'commandId' -Default '') -ne $CommandId) {
            [void]$next.Add((Optimize-AgentCacheRecord $item))
        }
    }
    $record = [pscustomobject]@{
        commandId = $CommandId
        type = $Type
        completedPayload = $CompletedPayload
        executionPayload = $ExecutionPayload
        extraEnvelope = $ExtraEnvelope
        pendingDelivery = $PendingDelivery
        completedAt = ([DateTime]::UtcNow.ToString('o'))
    }
    [void]$next.Add((Optimize-AgentCacheRecord $record))
    $deliveredCount = 0
    for ($idx = $next.Count - 1; $idx -ge 0; $idx--) {
        $isPend = [bool](Get-AutoRunnerPropertyValue -InputObject $next[$idx] -Name 'pendingDelivery' -Default $false)
        if (-not $isPend) {
            $deliveredCount++
            if ($deliveredCount -gt $script:CommandCacheLimit) {
                $next.RemoveAt($idx)
            }
        }
    }
    $script:CommandCache = $next
    Persist-AgentCommandCache
}

function Set-CachedAgentCommandDelivered([string]$CommandId) {
    Initialize-AgentCommandCache
    $changed = $false
    for ($i = 0; $i -lt $script:CommandCache.Count; $i++) {
        $item = $script:CommandCache[$i]
        if ([string](Get-AutoRunnerPropertyValue -InputObject $item -Name 'commandId' -Default '') -eq $CommandId) {
            if ($item.PSObject.Properties['pendingDelivery'] -and [bool]$item.pendingDelivery) {
                $item.pendingDelivery = $false
                $script:CommandCache[$i] = Optimize-AgentCacheRecord $item
                $changed = $true
            }
        }
    }
    if ($changed) { Persist-AgentCommandCache }
}

function Replay-CachedAgentCommand($Socket, $Cached) {
    if (-not $Cached) { return $false }
    $commandId = [string](Get-AutoRunnerPropertyValue -InputObject $Cached -Name 'commandId' -Default '')
    $extra = Get-AutoRunnerPropertyValue -InputObject $Cached -Name 'extraEnvelope'
    if ($extra) {
        $extraType = [string](Get-AutoRunnerPropertyValue -InputObject $extra -Name 'type' -Default '')
        $extraPayload = Get-AutoRunnerPropertyValue -InputObject $extra -Name 'payload'
        if ($extraType) {
            Send-AgentEnvelope $Socket (New-AgentEnvelope $extraType $extraPayload $commandId)
        }
    }
    $execPayload = Get-AutoRunnerPropertyValue -InputObject $Cached -Name 'executionPayload'
    if ($execPayload) { Send-AgentEnvelope $Socket (New-AgentEnvelope 'execution.completed' $execPayload $commandId) }
    $completedPayload = Get-AutoRunnerPropertyValue -InputObject $Cached -Name 'completedPayload'
    Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.completed' $completedPayload $commandId)
    Set-CachedAgentCommandDelivered -CommandId $commandId
    return $true
}

function Flush-PendingAgentDeliveries($Socket) {
    Initialize-AgentCommandCache
    $pending = @($script:CommandCache | Where-Object {
        [bool](Get-AutoRunnerPropertyValue -InputObject $_ -Name 'pendingDelivery' -Default $false)
    })
    foreach ($item in $pending) {
        if ($null -eq $Socket -or $Socket.State -ne [Net.WebSockets.WebSocketState]::Open) { break }
        try {
            [void](Replay-CachedAgentCommand $Socket $item)
        } catch {
            $itemId = [string](Get-AutoRunnerPropertyValue -InputObject $item -Name 'commandId' -Default '')
            Write-RemoteAgentLog ("Falha ao reenviar entrega pendente ($itemId): $($_.Exception.Message)") 'WARN'
            break
        }
    }
}

function Stop-AgentEnrollment([int]$Code) {
    $failure = [InvalidOperationException]::new((Get-AutoRunnerEnrollmentErrorMessage $Code))
    $failure.Data['AutoRunnerEnrollmentCode'] = $Code
    throw $failure
}

function Save-RemoteAgentLinkDetails($Identity, $Payload, [string]$RevokedAt = '') {
    $path = Get-RemoteAgentConfigPath
    Assert-RemoteAgentSafePath -Path $path
    $previous = $null
    try { $previous = Read-AutoRunnerJson -Path $path -AllowMissing } catch {}
    $previousId = [string](Get-AutoRunnerPropertyValue -InputObject $previous -Name 'agentId' -Default '')
    $previousClient = [string](Get-AutoRunnerPropertyValue -InputObject $previous -Name 'clientName' -Default '')
    $previousOrg = [string](Get-AutoRunnerPropertyValue -InputObject $previous -Name 'organizationName' -Default '')
    $previousRevoked = [string](Get-AutoRunnerPropertyValue -InputObject $previous -Name 'revokedAt' -Default '')
    $client = [string](Get-AutoRunnerPropertyValue -InputObject $Payload -Name 'clientName' -Default $previousClient)
    $organization = [string](Get-AutoRunnerPropertyValue -InputObject $Payload -Name 'organizationName' -Default $previousOrg)
    if ($previousId -eq $Identity.AgentId -and $client -ceq $previousClient -and $organization -ceq $previousOrg -and $RevokedAt -ceq $previousRevoked) { return }
    [void](Get-RemoteAgentRoot -Create)
    $cfg = [ordered]@{
        schemaVersion = 1; agentId = $Identity.AgentId; machineId = $Identity.MachineId
        baseUrl = $Identity.BaseUrl; wsUrl = $Identity.WsUrl
        clientName = $client; organizationName = $organization
        enrolledAt = Get-AutoRunnerPropertyValue -InputObject $previous -Name 'enrolledAt' -Default ([DateTime]::UtcNow.ToString('o'))
    }
    if (-not [string]::IsNullOrWhiteSpace($RevokedAt)) { $cfg['revokedAt'] = $RevokedAt }
    Write-AutoRunnerJsonAtomic -Path $path -InputObject $cfg -Depth 6
    if (Test-AutoRunnerAdministrator) { Protect-RemoteAgentFileSystemAcl -Path $path -AllowAuthenticatedReadOnFile }
}

function Invoke-AgentEnrollment {
    [CmdletBinding()] param([Parameter(Mandatory = $true)][string]$Token)
    Import-RemoteAgentCore
    $Token = $Token.Trim()
    if ($Token -notmatch '^arenr_[A-Za-z0-9_-]{20,}$') { Stop-AgentEnrollment 20 }
    try {
        $installId = Get-OrCreateRemoteInstallId
        $requestId = Get-OrCreateRemoteRegistryId 'EnrollmentRequestId'
        $null = Protect-AgentSecret 'autorunner-dpapi-check'
        [void](Get-RemoteAgentRoot -Create)
        Ensure-AutoRunnerTaskFolder -TaskPath $script:AgentTaskPath
    } catch { Stop-AgentEnrollment 24 }
    $base = Get-AutoRunnerControlPlaneUrl
    $wsUrl = Get-RemoteAgentWebSocketUrl
    $body = [ordered]@{ token = $Token; installId = $installId; requestId = $requestId; agentVersion = (Get-AutoRunnerDisplayVersion).Replace(' ', '-'); channel = Get-AutoRunnerReleaseChannel; protocolVersion = $script:ProtocolVersion; machine = Get-AgentMachineInfo; capabilities = Get-AgentCapabilities }
    $json = $body | ConvertTo-Json -Depth 10 -Compress
    $result = $null
    for ($attempt = 1; $attempt -le 3; $attempt++) {
        try {
            $result = Invoke-RestMethod -UseBasicParsing -Method Post -Uri ($base + '/api/v1/agent/enroll') -MaximumRedirection 0 -TimeoutSec 12 -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($json))
            break
        } catch {
            $response = Get-AutoRunnerPropertyValue -InputObject $_.Exception -Name 'Response'
            $status = if ($response) { [int]$response.StatusCode } else { 0 }
            if ($status -in @(400,401,403)) { Stop-AgentEnrollment 20 }
            if ($status -eq 409) { Stop-AgentEnrollment 21 }
            if ($attempt -eq 3 -or ($status -ne 0 -and $status -lt 500 -and $status -ne 429)) { Stop-AgentEnrollment 22 }
            Start-Sleep -Milliseconds (500 * $attempt)
        }
    }
    $agentId = [string](Get-AutoRunnerPropertyValue -InputObject $result -Name 'agentId')
    $machineId = [string](Get-AutoRunnerPropertyValue -InputObject $result -Name 'machineId')
    $secret = [string](Get-AutoRunnerPropertyValue -InputObject $result -Name 'secret')
    $responseUrl = [string](Get-AutoRunnerPropertyValue -InputObject $result -Name 'wsUrl')
    $parsedAgentId = $parsedMachineId = [guid]::Empty
    if ($responseUrl -cne $wsUrl -or
        -not [guid]::TryParseExact($agentId, 'D', [ref]$parsedAgentId) -or
        -not [guid]::TryParseExact($machineId, 'D', [ref]$parsedMachineId) -or
        $secret -cnotmatch '^[A-Za-z0-9_-]{32,}$') { Stop-AgentEnrollment 23 }
    $identity = [pscustomobject]@{ AgentId = $agentId; Secret = $secret; InstallId = $installId; BaseUrl = $base; WsUrl = $wsUrl; MachineId = $machineId }
    try {
        Save-RemoteAgentIdentity $identity
        Save-RemoteAgentLinkDetails $identity $result
    } catch { Stop-AgentEnrollment 24 }
    return $identity
}

function Stop-RemoteAgentProcesses {
    param([int]$WaitSeconds = 5)
    try { Stop-ScheduledTask -TaskName $script:AgentTaskName -TaskPath $script:AgentTaskPath -ErrorAction SilentlyContinue } catch {}
    $deadline = [DateTime]::UtcNow.AddSeconds($WaitSeconds)
    while ([DateTime]::UtcNow -lt $deadline) {
        $lingering = @(Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe' OR Name = 'pwsh.exe'" -ErrorAction SilentlyContinue | Where-Object {
            $_.ProcessId -ne $PID -and
            [string]$_.CommandLine -match 'AutoRunner\.RemoteAgent\.ps1' -and
            [string]$_.CommandLine -notmatch '(?i)-(InstallTask|UninstallTask|Enroll|EnrollmentRequestPath|Inventory)\b'
        })
        if ($lingering.Count -eq 0) { break }
        foreach ($proc in $lingering) {
            try { Stop-Process -Id ([int]$proc.ProcessId) -Force -ErrorAction SilentlyContinue } catch {}
        }
        Start-Sleep -Milliseconds 300
    }
}

function Install-RemoteAgentTask {
    [CmdletBinding()] param()
    Import-RemoteAgentCore
    $identity = Get-RemoteAgentIdentity
    if ($null -eq $identity -or $identity.BaseUrl -cne (Get-AutoRunnerControlPlaneUrl)) {
        Stop-AgentEnrollment 20
    }
    Ensure-AutoRunnerTaskFolder -TaskPath $script:AgentTaskPath
    Stop-RemoteAgentProcesses -WaitSeconds 5
    $scriptPath = Join-Path $PSScriptRoot 'AutoRunner.RemoteAgent.ps1'
    $powershell = Get-AutoRunnerWindowsPowerShellPath
    $argLine = Join-AutoRunnerProcessArguments -Arguments @('-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', $scriptPath, '-Run')
    $action = New-ScheduledTaskAction -Execute $powershell -Argument $argLine -WorkingDirectory (Join-Path $env:SystemRoot 'System32')
    $trigger = New-ScheduledTaskTrigger -AtStartup; $trigger.Delay = 'PT45S'
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
    Register-ScheduledTask -TaskName $script:AgentTaskName -TaskPath $script:AgentTaskPath -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
    Start-ScheduledTask -TaskName $script:AgentTaskName -TaskPath $script:AgentTaskPath -ErrorAction Stop
    $deadline = [DateTime]::UtcNow.AddMilliseconds(2500)
    $started = $false
    while ([DateTime]::UtcNow -lt $deadline) {
        Start-Sleep -Milliseconds 250
        $taskNow = Get-ScheduledTask -TaskName $script:AgentTaskName -TaskPath $script:AgentTaskPath -ErrorAction SilentlyContinue
        if ($taskNow -and [string]$taskNow.State -eq 'Running') {
            $started = $true
            break
        }
    }
    if (-not $started) {
        $info = Get-ScheduledTaskInfo -TaskName $script:AgentTaskName -TaskPath $script:AgentTaskPath -ErrorAction SilentlyContinue
        $lastRes = if ($info) { [string]$info.LastTaskResult } else { '?' }
        Write-RemoteAgentLog ("Tarefa do Remote Agent não permaneceu em execução após Start-ScheduledTask (LastTaskResult=$lastRes).") 'ERROR'
        throw "Tarefa do Remote Agent não permaneceu em execução após inicialização (código $lastRes)."
    }
}

function Uninstall-RemoteAgentTask {
    Import-RemoteAgentCore
    Stop-RemoteAgentProcesses -WaitSeconds 5
    Unregister-ScheduledTask -TaskName $script:AgentTaskName -TaskPath $script:AgentTaskPath -Confirm:$false -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $script:AgentUpdateTaskName -TaskPath $script:AgentTaskPath -Confirm:$false -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $script:AgentRegistry) { Remove-Item $script:AgentRegistry -Recurse -Force -ErrorAction SilentlyContinue }
    $root = Get-RemoteAgentRoot
    if (Test-Path -LiteralPath $root -PathType Container) {
        Assert-RemoteAgentSafePath -Path $root
        foreach ($path in @((Get-RemoteAgentConfigPath), (Get-RemoteAgentCommandCachePath), (Get-RemoteAgentUpdateStatePath))) {
            if (Test-Path -LiteralPath $path -PathType Leaf) {
                Assert-RemoteAgentSafePath -Path $path
                Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
            }
        }
        $logDir = Join-Path $root 'logs'
        if (Test-Path -LiteralPath $logDir -PathType Container) {
            Assert-RemoteAgentSafePath -Path $logDir
            Remove-AutoRunnerTreeNoFollow -Path $logDir -IgnoreMissing
        }
    }
    $script:CommandCache = $null
    $script:CommandCacheLoadedPath = $null
}

function Test-AgentJobNameValid([AllowNull()][string]$JobName) {
    if ([string]::IsNullOrWhiteSpace($JobName)) { return $false }
    if ($JobName.Length -gt 250) { return $false }
    if ($JobName -match '[\x00-\x1F\x7F]') { return $false }
    if ($JobName.TrimStart().StartsWith('-')) { return $false }
    return $true
}

function Get-LocalAutoRunnerMutexName {
    Import-RemoteAgentCore
    $supportDir = Get-AutoRunnerDefaultSupportDir
    $configPath = Join-Path $supportDir 'config.json'
    if (Test-Path -LiteralPath $configPath -PathType Leaf) {
        try {
            Assert-RemoteAgentSafePath -Path $configPath
            $cfg = Read-AutoRunnerJson -Path $configPath -AllowMissing
            $installId = [string](Get-AutoRunnerPropertyValue -InputObject $cfg -Name 'InstallId' -Default '')
            $sanitized = $installId -replace '[^A-Za-z0-9-]', ''
            if (-not [string]::IsNullOrWhiteSpace($sanitized)) {
                return ('Global\SQLBackupAndFTPAutoRunner-' + $sanitized)
            }
        } catch {}
    }
    return $null
}

function Test-LocalAutoRunnerMutexHeld {
    if ($null -ne $script:ActiveRunnerMutex) { return $true }
    $mutexName = Get-LocalAutoRunnerMutexName
    if ([string]::IsNullOrWhiteSpace($mutexName)) { return $false }
    $mutex = $null
    $acquired = $false
    try {
        $created = $false
        $mutex = [Threading.Mutex]::new($false, $mutexName, [ref]$created)
        try {
            $acquired = $mutex.WaitOne(0)
        } catch [Threading.AbandonedMutexException] {
            $acquired = $true
        }
        return (-not $acquired)
    } catch [UnauthorizedAccessException] {
        return $true
    } catch {
        return $false
    } finally {
        if ($acquired -and $null -ne $mutex) {
            try { $mutex.ReleaseMutex() } catch {}
        }
        if ($null -ne $mutex) {
            try { $mutex.Dispose() } catch {}
        }
    }
}

function Acquire-AgentRunnerMutex {
    if ($null -ne $script:ActiveRunnerMutex) { return }
    $mutexName = Get-LocalAutoRunnerMutexName
    if ([string]::IsNullOrWhiteSpace($mutexName)) {
        $fallbackId = ((Get-OrCreateRemoteInstallId) -replace '[^A-Za-z0-9-]', '')
        if ([string]::IsNullOrWhiteSpace($fallbackId)) { return }
        $mutexName = 'Global\SQLBackupAndFTPAutoRunner-' + $fallbackId
    }
    $created = $false
    $mutex = [Threading.Mutex]::new($false, $mutexName, [ref]$created)
    $acquired = $false
    try {
        try {
            $acquired = $mutex.WaitOne(0)
        } catch [Threading.AbandonedMutexException] {
            $acquired = $true
            Write-RemoteAgentLog 'Mutex global do AutoRunner recuperado após abandono anterior.' 'WARN'
        }
        if (-not $acquired) {
            $ex = [InvalidOperationException]::new('Uma execução local do AutoRunner já está ativa neste servidor.')
            $ex.Data['AgentCommandErrorCode'] = 'RUNNER_BUSY'
            throw $ex
        }
        $script:ActiveRunnerMutex = $mutex
    } catch {
        if (-not $acquired -and $null -ne $mutex) {
            try { $mutex.Dispose() } catch {}
        }
        throw
    }
}

function Release-AgentRunnerMutexIfIdle($Running) {
    if ($null -ne $Running -and $Running.Count -gt 0) { return }
    if ($null -ne $script:ActiveRunnerMutex) {
        try { $script:ActiveRunnerMutex.ReleaseMutex() } catch {}
        try { $script:ActiveRunnerMutex.Dispose() } catch {}
        $script:ActiveRunnerMutex = $null
    }
}

function New-AgentCommandException([string]$Message, [string]$ErrorCode) {
    $ex = [InvalidOperationException]::new($Message)
    $ex.Data['AgentCommandErrorCode'] = $ErrorCode
    return $ex
}

function Start-AgentJobExecution($Command, $Running) {
    Import-RemoteAgentCore
    $cmdObj = Get-AutoRunnerPropertyValue -InputObject $Command -Name 'payload'
    $payload = Get-AutoRunnerPropertyValue -InputObject $cmdObj -Name 'payload'
    $jobName = [string](Get-AutoRunnerPropertyValue -InputObject $payload -Name 'jobName' -Default '')
    if (-not (Test-AgentJobNameValid $jobName)) {
        throw (New-AgentCommandException 'Nome do job ausente ou inválido no comando.' 'INVALID_JOB_NAME')
    }
    $backupType = [string](Get-AutoRunnerPropertyValue -InputObject $payload -Name 'backupType' -Default 'Default')
    if ([string]::IsNullOrWhiteSpace($backupType)) { $backupType = 'Default' }
    if ($backupType -notin @('Default', 'Full', 'FullCopy', 'Diff', 'TranLog', 'TranLogCopy')) {
        throw (New-AgentCommandException 'Tipo de backup inválido.' 'INVALID_BACKUP_TYPE')
    }

    $inventory = Get-RemoteAgentInventory
    if (-not $inventory.sqlBackup.present) {
        throw (New-AgentCommandException 'SQLBackupAndFTP não encontrado.' 'SQLBACKUP_NOT_FOUND')
    }

    $matchedJob = @($inventory.jobs | Where-Object { [string]$_.name -ceq $jobName } | Select-Object -First 1)
    if ($matchedJob.Count -eq 0) {
        $matchedJob = @($inventory.jobs | Where-Object { [string]$_.name -ieq $jobName } | Select-Object -First 1)
    }
    if ($matchedJob.Count -eq 0) {
        throw (New-AgentCommandException "Job '$jobName' não encontrado no inventário local." 'JOB_NOT_FOUND')
    }
    $matchedMeta = Get-AutoRunnerPropertyValue -InputObject $matchedJob[0] -Name 'metadata' -Default $null
    $isSelectable = [bool](Get-AutoRunnerPropertyValue -InputObject $matchedMeta -Name 'selectable' -Default $true)
    if (([string]$matchedJob[0].jobType -ieq 'Restore') -or (-not $isSelectable)) {
        throw (New-AgentCommandException 'Jobs do tipo Restore ou não-Backup são indisponíveis para execução.' 'JOB_UNAVAILABLE')
    }
    $canonicalJobName = [string]$matchedJob[0].name
    if (-not (Test-AgentJobNameValid $canonicalJobName)) {
        throw (New-AgentCommandException 'Nome do job descoberto contém caracteres inválidos.' 'INVALID_JOB_NAME')
    }

    foreach ($active in @($Running.Values)) {
        if ([string]$active.JobName -ieq $canonicalJobName -and $active.Process -and -not $active.Process.HasExited) {
            throw (New-AgentCommandException "O job '$canonicalJobName' já está em execução neste agente." 'JOB_ALREADY_RUNNING')
        }
    }

    $cli = Join-Path ([string]$inventory.sqlBackup.installPath) 'SqlBak.Job.Cli.exe'
    if (-not (Test-Path -LiteralPath $cli -PathType Leaf)) {
        throw (New-AgentCommandException 'SqlBak.Job.Cli.exe não encontrado.' 'CLI_NOT_FOUND')
    }
    $cliSec = Test-AutoRunnerExecutionPathSecurity -ExecutablePath $cli
    if (-not $cliSec.IsSafe) {
        throw (New-AgentCommandException ('Execução recusada: caminho da CLI inseguro (' + ($cliSec.Issues -join '; ') + ').') 'CLI_SECURITY_ERROR')
    }

    Acquire-AgentRunnerMutex
    $cliArgs = @('-runJob', '-jobName', $canonicalJobName)
    if ($backupType -ne 'Default') { $cliArgs += @('-backupType', $backupType) }

    $psi = [Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $cli
    $psi.Arguments = Join-AutoRunnerProcessArguments -Arguments $cliArgs
    $psi.WorkingDirectory = Split-Path -Parent $cli
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true

    $proc = [Diagnostics.Process]::new()
    $proc.StartInfo = $psi
    try {
        if (-not $proc.Start()) {
            throw (New-AgentCommandException 'Não foi possível iniciar SqlBak.Job.Cli.exe.' 'PROCESS_START_FAILED')
        }
        $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
        $stderrTask = $proc.StandardError.ReadToEndAsync()
        return [pscustomobject]@{
            Process = $proc
            StdoutTask = $stdoutTask
            StderrTask = $stderrTask
            JobName = $canonicalJobName
            Cancelled = $false
        }
    } catch {
        try { $proc.Dispose() } catch {}
        Release-AgentRunnerMutexIfIdle $Running
        throw
    }
}

function Stop-AgentProcessTree([System.Diagnostics.Process]$Process) {
    if ($null -eq $Process -or $Process.HasExited) { return $false }
    $procId = $Process.Id
    if ($Process.HasExited) { return $false }

    function Stop-ChildTree([int]$ParentId, [System.Collections.Generic.HashSet[int]]$Visited) {
        if (-not $Visited.Add($ParentId)) { return }
        $children = @(Get-CimInstance Win32_Process -Filter ("ParentProcessId = " + $ParentId) -ErrorAction SilentlyContinue)
        foreach ($child in $children) {
            $childId = [int]$child.ProcessId
            Stop-ChildTree -ParentId $childId -Visited $Visited
            try { Stop-Process -Id $childId -Force -ErrorAction SilentlyContinue } catch {}
        }
    }

    $killed = $false
    $taskkill = Join-Path $env:SystemRoot 'System32\taskkill.exe'
    if (Test-Path -LiteralPath $taskkill -PathType Leaf) {
        try {
            & $taskkill /PID $procId /T /F 2>&1 | Out-Null
            if ($LASTEXITCODE -eq 0) { $killed = $true }
        } catch {}
    }
    if (-not $Process.HasExited) {
        try { Stop-ChildTree -ParentId $procId -Visited ([System.Collections.Generic.HashSet[int]]::new()) } catch {}
        try {
            $Process.Kill()
            $killed = $true
        } catch {}
    }
    [void]$Process.WaitForExit(5000)
    return $killed
}

function Complete-AgentProcessEntry([string]$CommandId, $Entry, $Socket, $Running) {
    $proc = $Entry.Process
    $exitCode = $null
    $combinedOutput = ''
    $errorText = $null
    try {
        try {
            $tasks = @($Entry.StdoutTask, $Entry.StderrTask) | Where-Object { $null -ne $_ }
            if ($tasks.Count -gt 0) {
                [void][Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]$tasks, 5000)
            }
        } catch {}
        $stdout = if ($Entry.StdoutTask -and $Entry.StdoutTask.IsCompleted -and -not $Entry.StdoutTask.IsFaulted) { [string]$Entry.StdoutTask.Result } else { '' }
        $stderr = if ($Entry.StderrTask -and $Entry.StderrTask.IsCompleted -and -not $Entry.StderrTask.IsFaulted) { [string]$Entry.StderrTask.Result } else { '' }
        $parts = @($stdout.TrimEnd(), $stderr.TrimEnd()) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
        $combinedOutput = ($parts -join "`n")
        $exitCode = [int]$proc.ExitCode
    } catch {
        $errorText = $_.Exception.Message
    } finally {
        try { $proc.Dispose() } catch {}
        [void]$Running.Remove($CommandId)
        Release-AgentRunnerMutexIfIdle $Running
    }

    $status = 'failed'
    if ([bool]$Entry.Cancelled) { $status = 'cancelled' }
    elseif ($null -eq $errorText -and $null -ne $exitCode -and $exitCode -eq 0) { $status = 'succeeded' }

    $completedUtc = [DateTime]::UtcNow
    $durationSeconds = [math]::Round(($completedUtc - $Entry.StartedUtc).TotalSeconds, 2)
    $rawSummary = if ($errorText) { $errorText } elseif (-not [string]::IsNullOrWhiteSpace($combinedOutput)) { $combinedOutput } else { $status }
    $boundedSummary = Format-AgentUtf8Truncated -Text $rawSummary -MaxBytes $script:MaxSummaryBytes
    $boundedCliOutput = Format-AgentCliOutputBounded -Text $combinedOutput -MaxBytes $script:MaxCliOutputBytes
    $boundedErrorSummary = if ($status -eq 'succeeded') { $null } else {
        $s = Format-AgentUtf8Truncated -Text $rawSummary -MaxBytes $script:MaxErrorSummaryChars
        if ($s.Length -gt $script:MaxErrorSummaryChars) { $s.Substring(0, $script:MaxErrorSummaryChars) } else { $s }
    }

    $executionPayload = [ordered]@{
        commandId = $CommandId
        executionId = $Entry.ExecutionId
        jobId = $Entry.JobId
        status = $status
        completedAt = $completedUtc.ToString('o')
        durationSeconds = $durationSeconds
        exitCode = $exitCode
        summary = $boundedSummary
        cliOutput = $boundedCliOutput
    }
    $completedPayload = [ordered]@{
        commandId = $CommandId
        status = $status
        success = ($status -eq 'succeeded')
        result = @{ executionId = $Entry.ExecutionId; exitCode = $exitCode }
        errorCode = $(if ($status -eq 'succeeded') { $null } elseif ($status -eq 'cancelled') { 'COMMAND_CANCELLED' } else { 'SQLBAK_JOB_FAILED' })
        errorSummary = $boundedErrorSummary
    }
    $extraEnvelope = if (-not [bool]$Entry.ExecutionStartedSent -and $Entry.ExecutionStartedPayload) {
        @{ type = 'execution.started'; payload = $Entry.ExecutionStartedPayload }
    } else { $null }

    Save-CachedAgentCommand -CommandId $CommandId -Type 'executeJob' -CompletedPayload $completedPayload -ExecutionPayload $executionPayload -ExtraEnvelope $extraEnvelope -PendingDelivery $true
    Write-RemoteAgentLog ("Execução concluída: commandId=$CommandId job='$($Entry.JobName)' status=$status exitCode=$exitCode duration=${durationSeconds}s") ($(if ($status -eq 'succeeded') { 'SUCCESS' } else { 'WARN' }))

    if ($null -ne $Socket -and $Socket.State -eq [Net.WebSockets.WebSocketState]::Open) {
        try {
            if ($extraEnvelope) {
                Send-AgentEnvelope $Socket (New-AgentEnvelope $extraEnvelope.type $extraEnvelope.payload $CommandId)
            }
            Send-AgentEnvelope $Socket (New-AgentEnvelope 'execution.completed' $executionPayload $CommandId)
            Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.completed' $completedPayload $CommandId)
            Set-CachedAgentCommandDelivered -CommandId $CommandId
        } catch {
            Write-RemoteAgentLog ("Falha ao enviar conclusão da execução ($CommandId); retida na fila de entrega: $($_.Exception.Message)") 'WARN'
        }
    }
}

function Complete-RunningAgentJobs($Socket, $Running) {
    foreach ($key in @($Running.Keys)) {
        $entry = $Running[$key]
        if ($null -eq $entry.Process -or -not $entry.Process.HasExited) { continue }
        Complete-AgentProcessEntry -CommandId $key -Entry $entry -Socket $Socket -Running $Running
    }
}

function Clear-AgentDiscoveryCache {
    param([switch]$IncludeInstall)
    if ($IncludeInstall) {
        $script:InstallCache = $null
        $script:InstallCacheExpiresUtc = [DateTime]::MinValue
    }
    $script:JobsCache = $null
    $script:JobsCacheInstallDir = ''
    $script:JobsCacheExpiresUtc = [DateTime]::MinValue
    $script:JobEnvCache = $null
    $script:JobEnvCacheInstallDir = ''
    $script:JobEnvCacheExpiresUtc = [DateTime]::MinValue
}

function Set-AgentDiscoveryCacheState {
    param(
        $Install = $null,
        $Jobs = $null,
        $Env = $null,
        [int]$TtlSeconds = 60
    )
    $ttl = if ($TtlSeconds -gt 0) { $TtlSeconds } else { $script:DiscoveryCacheTtlSeconds }
    $expires = [DateTime]::UtcNow.AddSeconds($ttl)
    $dir = ''
    if ($null -ne $Install) {
        $script:InstallCache = $Install
        $script:InstallCacheExpiresUtc = $expires
        $dir = [string](Get-AutoRunnerPropertyValue -InputObject $Install -Name 'InstallDir' -Default '')
    }
    if ($null -ne $Jobs) {
        $script:JobsCache = $Jobs
        if ($dir) { $script:JobsCacheInstallDir = $dir }
        $script:JobsCacheExpiresUtc = $expires
    }
    if ($null -ne $Env) {
        $script:JobEnvCache = $Env
        if ($dir) { $script:JobEnvCacheInstallDir = $dir }
        $script:JobEnvCacheExpiresUtc = $expires
    }
}

function Get-AgentDiscoveryCacheState {
    return [pscustomobject]@{
        Install = $script:InstallCache
        Jobs = $script:JobsCache
        Environment = $script:JobEnvCache
    }
}

function Resolve-AgentSqlBakInstall {
    param([switch]$ForceRefresh)
    Import-RemoteAgentCore
    $now = [DateTime]::UtcNow
    if (-not $ForceRefresh -and $null -ne $script:InstallCache -and $now -lt $script:InstallCacheExpiresUtc) {
        $cachedCli = [string](Get-AutoRunnerPropertyValue -InputObject $script:InstallCache -Name 'CliPath' -Default '')
        if ($cachedCli -and (Test-Path -LiteralPath $cachedCli -PathType Leaf)) {
            return $script:InstallCache
        }
    }
    $all = @(Find-SqlBackupAndFTPInstallations -Quick)
    if ($all.Count -eq 0) { $all = @(Find-SqlBackupAndFTPInstallations -DeepSearch) }
    if ($all.Count -eq 0) { throw (New-AgentCommandException 'SQLBackupAndFTP não encontrado.' 'SQLBACKUP_NOT_FOUND') }
    $issues = @()
    foreach ($candidate in $all) {
        $cli = [string](Get-AutoRunnerPropertyValue -InputObject $candidate -Name 'CliPath' -Default '')
        if (-not $cli -or -not (Test-Path -LiteralPath $cli -PathType Leaf)) { continue }
        # Job commands run SqlBak.Job.Cli.exe as SYSTEM: same trust check as executeJob (AGT-04).
        $sec = Test-AutoRunnerExecutionPathSecurity -ExecutablePath $cli
        if ($sec.IsSafe) {
            $script:InstallCache = $candidate
            $script:InstallCacheExpiresUtc = [DateTime]::UtcNow.AddSeconds($script:DiscoveryCacheTtlSeconds)
            return $candidate
        }
        $issues += @($sec.Issues)
    }
    if ($issues.Count -gt 0) {
        throw (New-AgentCommandException ('Execução recusada: caminho da CLI inseguro (' + ($issues -join '; ') + ').') 'CLI_SECURITY_ERROR')
    }
    throw (New-AgentCommandException 'SqlBak.Job.Cli.exe não encontrado.' 'CLI_NOT_FOUND')
}

function Get-AgentCachedJobs {
    param([Parameter(Mandatory = $true)]$Install, [switch]$ForceRefresh)
    Import-RemoteAgentCore
    $installDir = [string](Get-AutoRunnerPropertyValue -InputObject $Install -Name 'InstallDir' -Default '')
    $now = [DateTime]::UtcNow
    if (-not $ForceRefresh -and $null -ne $script:JobsCache -and $script:JobsCacheInstallDir -ceq $installDir -and $now -lt $script:JobsCacheExpiresUtc) {
        return $script:JobsCache
    }
    $disc = Get-SqlBakJobs -InstallInfo $Install
    $script:JobsCache = $disc
    $script:JobsCacheInstallDir = $installDir
    $script:JobsCacheExpiresUtc = [DateTime]::UtcNow.AddSeconds($script:DiscoveryCacheTtlSeconds)
    return $disc
}

function Get-AgentCachedJobEnvironment {
    param([Parameter(Mandatory = $true)]$Install, [switch]$ForceRefresh)
    Import-RemoteAgentCore
    $installDir = [string](Get-AutoRunnerPropertyValue -InputObject $Install -Name 'InstallDir' -Default '')
    $now = [DateTime]::UtcNow
    if (-not $ForceRefresh -and $null -ne $script:JobEnvCache -and $script:JobEnvCacheInstallDir -ceq $installDir -and $now -lt $script:JobEnvCacheExpiresUtc) {
        return $script:JobEnvCache
    }
    $envData = Get-SqlBakJobEnvironment -InstallDir $installDir -CliPath ([string]$Install.CliPath)
    $script:JobEnvCache = $envData
    $script:JobEnvCacheInstallDir = $installDir
    $script:JobEnvCacheExpiresUtc = [DateTime]::UtcNow.AddSeconds($script:DiscoveryCacheTtlSeconds)
    return $envData
}

function Test-AgentNativeJobAvailable($Install, [int]$NativeJobId) {
    $discovery = Get-AgentCachedJobs -Install $Install
    foreach ($job in @($discovery.Jobs)) {
        $jid = 0
        if ([int]::TryParse([string]$job.Id, [ref]$jid) -and $jid -eq $NativeJobId) {
            if (([string]$job.Type -ieq 'Restore') -or ($job.IsBackup -eq $false) -or ($job.Selectable -eq $false)) {
                throw (New-AgentCommandException 'Jobs do tipo Restore ou não-Backup são indisponíveis para alteração.' 'JOB_UNAVAILABLE')
            }
            return
        }
    }
}

function Resolve-AgentNativeJobId($Install, $Payload) {
    $rawId = [string](Get-AutoRunnerPropertyValue -InputObject $Payload -Name 'nativeJobId' -Default '')
    $jobName = ([string](Get-AutoRunnerPropertyValue -InputObject $Payload -Name 'jobName' -Default '')).Trim()
    $parsedId = 0
    $hasParsedId = ([int]::TryParse($rawId, [ref]$parsedId) -and $parsedId -gt 0)

    function Find-LiveJobMatch($JobsList, [int]$TargetId, [string]$TargetName) {
        $byId = $null
        $byNameExact = $null
        $byNameInsensitive = $null
        foreach ($job in @($JobsList)) {
            $jid = 0
            $jName = ([string](Get-AutoRunnerPropertyValue -InputObject $job -Name 'Name' -Default '')).Trim()
            if ([int]::TryParse([string]$job.Id, [ref]$jid) -and $jid -gt 0) {
                if ($TargetId -gt 0 -and $jid -eq $TargetId) { $byId = [pscustomobject]@{ Id = $jid; Name = $jName } }
                if (-not [string]::IsNullOrWhiteSpace($TargetName)) {
                    if ($null -eq $byNameExact -and $jName -ceq $TargetName) { $byNameExact = $jid }
                    if ($null -eq $byNameInsensitive -and $jName -ieq $TargetName) { $byNameInsensitive = $jid }
                }
            }
        }
        if ($null -ne $byId -and ([string]::IsNullOrWhiteSpace($TargetName) -or $byId.Name -ieq $TargetName)) {
            return $byId.Id
        }
        if ($null -ne $byNameExact) { return $byNameExact }
        if ($null -ne $byNameInsensitive) { return $byNameInsensitive }
        return $null
    }

    $discovery = Get-AgentCachedJobs -Install $Install
    $resolved = Find-LiveJobMatch -JobsList $discovery.Jobs -TargetId $parsedId -TargetName $jobName
    if ($null -ne $resolved) { return [int]$resolved }

    $freshDiscovery = Get-AgentCachedJobs -Install $Install -ForceRefresh
    $resolved = Find-LiveJobMatch -JobsList $freshDiscovery.Jobs -TargetId $parsedId -TargetName $jobName
    if ($null -ne $resolved) { return [int]$resolved }

    try {
        $cliJobs = @(Get-SqlBakJobsFromCli -CliPath ([string]$Install.CliPath))
        $resolved = Find-LiveJobMatch -JobsList $cliJobs -TargetId $parsedId -TargetName $jobName
        if ($null -ne $resolved) { return [int]$resolved }
    } catch {}

    $detailLabel = if ($hasParsedId -and -not [string]::IsNullOrWhiteSpace($jobName)) { "#$parsedId ('$jobName')" } elseif (-not [string]::IsNullOrWhiteSpace($jobName)) { "'$jobName'" } elseif ($hasParsedId) { "#$parsedId" } else { '(desconhecido)' }
    throw (New-AgentCommandException "Job $detailLabel não encontrado no SQLBackupAndFTP." 'JOB_NOT_FOUND')
}

function Start-AgentBackgroundTask {
    param(
        [Parameter(Mandatory = $true)][string]$CommandId,
        [Parameter(Mandatory = $true)][string]$TaskType,
        [Parameter(Mandatory = $true)][scriptblock]$ScriptBlock,
        [hashtable]$Parameters = @{}
    )
    $runspace = [RunspaceFactory]::CreateRunspace()
    $ps = $null
    try {
        $runspace.Open()
        $ps = [PowerShell]::Create()
        $ps.Runspace = $runspace
        [void]$ps.AddScript($ScriptBlock)
        foreach ($entry in $Parameters.GetEnumerator()) {
            [void]$ps.AddParameter($entry.Key, $entry.Value)
        }
        $asyncResult = $ps.BeginInvoke()
        return [pscustomobject]@{
            CommandId = $CommandId
            TaskType = $TaskType
            PowerShell = $ps
            Runspace = $runspace
            AsyncResult = $asyncResult
            StartedUtc = [DateTime]::UtcNow
        }
    } catch {
        if ($ps) { try { $ps.Dispose() } catch {} }
        if ($runspace) { try { $runspace.Dispose() } catch {} }
        throw
    }
}

function Start-AsyncInventoryTask([string]$CommandId) {
    $modulePath = Join-Path $PSScriptRoot 'AutoRunner.RemoteAgent.psm1'
    $corePath = Get-RemoteAgentCoreModule
    return Start-AgentBackgroundTask -CommandId $CommandId -TaskType 'refreshInventory' -Parameters @{
        ModulePath = $modulePath
        CorePath = $corePath
    } -ScriptBlock {
        param([string]$ModulePath, [string]$CorePath)
        Set-StrictMode -Version 2.0
        $ErrorActionPreference = 'Stop'
        Import-Module $CorePath -Force -DisableNameChecking
        Import-Module $ModulePath -Force -DisableNameChecking
        return (Get-RemoteAgentInventory)
    }
}

function Start-AsyncJobEnvironmentPrewarmTask([string]$CommandId) {
    $modulePath = Join-Path $PSScriptRoot 'AutoRunner.RemoteAgent.psm1'
    $corePath = Get-RemoteAgentCoreModule
    return Start-AgentBackgroundTask -CommandId $CommandId -TaskType 'prewarmJobEnv' -Parameters @{
        ModulePath = $modulePath
        CorePath = $corePath
    } -ScriptBlock {
        param([string]$ModulePath, [string]$CorePath)
        Set-StrictMode -Version 2.0
        $ErrorActionPreference = 'Stop'
        Import-Module $CorePath -Force -DisableNameChecking
        Import-Module $ModulePath -Force -DisableNameChecking
        $install = Resolve-AgentSqlBakInstall
        $jobs = Get-SqlBakJobs -InstallInfo $install
        $envData = Get-SqlBakJobEnvironment -InstallDir ([string]$install.InstallDir) -CliPath ([string]$install.CliPath)
        return [pscustomobject]@{
            Install = $install
            Jobs = $jobs
            Environment = $envData
        }
    }
}

function Start-AsyncJobCommandTask {
    param(
        [Parameter(Mandatory = $true)][string]$CommandId,
        [Parameter(Mandatory = $true)][string]$TaskType,
        [Parameter(Mandatory = $true)]$Cmd,
        $CachedInstall = $null,
        $CachedJobs = $null,
        $CachedEnv = $null
    )
    $modulePath = Join-Path $PSScriptRoot 'AutoRunner.RemoteAgent.psm1'
    $corePath = Get-RemoteAgentCoreModule
    $cmdJson = $Cmd | ConvertTo-Json -Depth 20 -Compress
    return Start-AgentBackgroundTask -CommandId $CommandId -TaskType $TaskType -Parameters @{
        ModulePath = $modulePath
        CorePath = $corePath
        CommandId = $CommandId
        TaskType = $TaskType
        CmdJson = $cmdJson
        MaxMessageBytes = $script:MaxMessageBytes
        MaxErrorSummaryChars = $script:MaxErrorSummaryChars
        CachedInstall = $CachedInstall
        CachedJobs = $CachedJobs
        CachedEnv = $CachedEnv
    } -ScriptBlock {
        param(
            [string]$ModulePath,
            [string]$CorePath,
            [string]$CommandId,
            [string]$TaskType,
            [string]$CmdJson,
            [int]$MaxMessageBytes,
            [int]$MaxErrorSummaryChars,
            $CachedInstall,
            $CachedJobs,
            $CachedEnv
        )
        Set-StrictMode -Version 2.0
        $ErrorActionPreference = 'Stop'
        Import-Module $CorePath -Force -DisableNameChecking
        Import-Module $ModulePath -Force -DisableNameChecking
        try {
            $cmdObj = $CmdJson | ConvertFrom-Json
            $cmdPayload = Get-AutoRunnerPropertyValue -InputObject $cmdObj -Name 'payload'
            $cmdJobId = Get-AutoRunnerPropertyValue -InputObject $cmdObj -Name 'jobId' -Default $null

            $install = if ($null -ne $CachedInstall -and [string](Get-AutoRunnerPropertyValue -InputObject $CachedInstall -Name 'CliPath' -Default '') -and (Test-Path -LiteralPath ([string]$CachedInstall.CliPath) -PathType Leaf)) {
                $CachedInstall
            } else {
                Resolve-AgentSqlBakInstall
            }
            Set-AgentDiscoveryCacheState -Install $install -Jobs $CachedJobs -Env $CachedEnv -TtlSeconds 60

            $resultObj = $null
            $inventorySnapshot = $null
            $invalidateCache = $false
            $freshEnv = $null

            switch ($TaskType) {
                'getJobConfig' {
                    $nativeJobId = Resolve-AgentNativeJobId $install $cmdPayload
                    Test-AgentNativeJobAvailable $install $nativeJobId
                    $cfg = Get-SqlBakJobConfigExport -CliPath ([string]$install.CliPath) -JobId $nativeJobId
                    $resultObj = @{ jobId = $cmdJobId; nativeJobId = $nativeJobId; config = $cfg }
                }
                'getJobEnvironment' {
                    $envData = if ($null -ne $CachedEnv) {
                        $CachedEnv
                    } else {
                        Get-SqlBakJobEnvironment -InstallDir ([string]$install.InstallDir) -CliPath ([string]$install.CliPath)
                    }
                    $freshEnv = $envData
                    Set-AgentDiscoveryCacheState -Install $install -Env $envData -TtlSeconds 60
                    $donePreview = [ordered]@{ commandId = $CommandId; status = 'succeeded'; success = $true; result = @{ environment = $envData } }
                    $envPreview = New-AgentEnvelope 'command.completed' $donePreview $CommandId
                    $byteLen = [Text.Encoding]::UTF8.GetByteCount(($envPreview | ConvertTo-Json -Depth 16 -Compress))
                    if ($byteLen -gt ($MaxMessageBytes - 16384) -and $donePreview.result.environment.initialDatabases -and $donePreview.result.environment.initialDatabases.databases) {
                        $donePreview.result.environment.initialDatabases.databases = @($donePreview.result.environment.initialDatabases.databases | Select-Object -First 200)
                    }
                    $resultObj = $donePreview.result
                }
                'testJobConnection' {
                    $connSpec = Get-AutoRunnerPropertyValue -InputObject $cmdPayload -Name 'connection' -Default $cmdPayload
                    if ($null -eq $connSpec) {
                        throw (New-AgentCommandException 'Configuração de conexão ausente.' 'INVALID_ARGS')
                    }
                    $resultObj = Test-SqlBakDatabaseConnection -CliPath ([string]$install.CliPath) -Connection $connSpec -ConnectTimeoutSeconds 8
                }
                'createJob' {
                    $spec = Get-AutoRunnerPropertyValue -InputObject $cmdPayload -Name 'spec' -Default $cmdPayload
                    if ($null -eq $spec) { throw (New-AgentCommandException 'Especificação do job ausente.' 'INVALID_ARGS') }
                    $saved = Save-SqlBakJobConfig -CliPath ([string]$install.CliPath) -Config $spec
                    $invalidateCache = $true
                    try { $inventorySnapshot = Get-RemoteAgentInventory } catch {}
                    $resultObj = @{ created = $true; jobName = $saved.JobName; output = $saved.Output }
                }
                'updateJob' {
                    $nativeJobId = Resolve-AgentNativeJobId $install $cmdPayload
                    Test-AgentNativeJobAvailable $install $nativeJobId
                    $spec = Get-AutoRunnerPropertyValue -InputObject $cmdPayload -Name 'spec' -Default $cmdPayload
                    if ($null -eq $spec) { throw (New-AgentCommandException 'Especificação do job ausente.' 'INVALID_ARGS') }
                    $saved = Save-SqlBakJobConfig -CliPath ([string]$install.CliPath) -Config $spec -ExistingJobId $nativeJobId
                    $invalidateCache = $true
                    try { $inventorySnapshot = Get-RemoteAgentInventory } catch {}
                    $resultObj = @{ updated = $true; nativeJobId = $nativeJobId; jobName = $saved.JobName; output = $saved.Output }
                }
                'deleteJob' {
                    $nativeJobId = Resolve-AgentNativeJobId $install $cmdPayload
                    Test-AgentNativeJobAvailable $install $nativeJobId
                    $removed = Remove-SqlBakJob -CliPath ([string]$install.CliPath) -JobId $nativeJobId
                    $invalidateCache = $true
                    try { $inventorySnapshot = Get-RemoteAgentInventory } catch {}
                    $resultObj = @{ deleted = $true; nativeJobId = $nativeJobId; output = $removed.Output }
                }
                'getJobLogs' {
                    $nativeJobId = Resolve-AgentNativeJobId $install $cmdPayload
                    $reqRuns = [int](Get-AutoRunnerPropertyValue -InputObject $cmdPayload -Name 'limitRuns' -Default 15)
                    $reqLogs = [int](Get-AutoRunnerPropertyValue -InputObject $cmdPayload -Name 'limitLogEntriesPerRun' -Default 100)
                    if ($reqRuns -le 0) { $reqRuns = 15 }
                    if ($reqLogs -le 0) { $reqLogs = 100 }
                    $selectedResult = $null
                    foreach ($capRuns in @($reqRuns, [Math]::Min($reqRuns, 5), [Math]::Min($reqRuns, 2), 1)) {
                        $logs = Get-SqlBakJobNativeLogs -InstallDir ([string]$install.InstallDir) -JobId $nativeJobId -LimitRuns $capRuns -LimitLogEntriesPerRun $reqLogs
                        $candidateRes = @{ jobId = $cmdJobId; nativeJobId = $nativeJobId; nativeLogs = $logs }
                        $candidate = [ordered]@{ commandId = $CommandId; status = 'succeeded'; success = $true; result = $candidateRes }
                        $envPreview = New-AgentEnvelope 'command.completed' $candidate $CommandId
                        $byteLen = [Text.Encoding]::UTF8.GetByteCount(($envPreview | ConvertTo-Json -Depth 15 -Compress))
                        $selectedResult = $candidateRes
                        if ($byteLen -le ($MaxMessageBytes - 16384)) { break }
                    }
                    $resultObj = $selectedResult
                }
                default {
                    throw (New-AgentCommandException "TaskType não suportado: $TaskType" 'UNSUPPORTED_COMMAND')
                }
            }

            $cacheState = Get-AgentDiscoveryCacheState
            return [pscustomobject]@{
                Ok = $true
                CompletedPayload = [ordered]@{ commandId = $CommandId; status = 'succeeded'; success = $true; result = $resultObj }
                InventorySnapshot = $inventorySnapshot
                InvalidateCache = $invalidateCache
                CacheInstall = $install
                CacheJobs = $cacheState.Jobs
                CacheEnv = $freshEnv
            }
        } catch {
            $errCode = [string](Get-AutoRunnerPropertyValue -InputObject $_.Exception.Data -Name 'AgentCommandErrorCode' -Default '')
            if ([string]::IsNullOrWhiteSpace($errCode) -and $_.Exception.Data -and $_.Exception.Data.Contains('AgentCommandErrorCode')) {
                $errCode = [string]$_.Exception.Data['AgentCommandErrorCode']
            }
            if ([string]::IsNullOrWhiteSpace($errCode)) { $errCode = 'AGENT_COMMAND_ERROR' }
            $errSummary = Format-AgentUtf8Truncated -Text $_.Exception.Message -MaxBytes $MaxErrorSummaryChars
            if ($errSummary.Length -gt $MaxErrorSummaryChars) { $errSummary = $errSummary.Substring(0, $MaxErrorSummaryChars) }
            return [pscustomobject]@{
                Ok = $false
                ErrorCode = $errCode
                ErrorSummary = $errSummary
                InvalidateCache = $false
            }
        }
    }
}

function Start-AsyncDiagnosticsTask([string]$CommandId) {
    $modulePath = Join-Path $PSScriptRoot 'AutoRunner.RemoteAgent.psm1'
    $corePath = Get-RemoteAgentCoreModule
    $diagRoot = Get-RemoteAgentDiagnosticsRoot -Create
    return Start-AgentBackgroundTask -CommandId $CommandId -TaskType 'collectDiagnostics' -Parameters @{
        ModulePath = $modulePath
        CorePath = $corePath
        DiagRoot = $diagRoot
    } -ScriptBlock {
        param([string]$ModulePath, [string]$CorePath, [string]$DiagRoot)
        Set-StrictMode -Version 2.0
        $ErrorActionPreference = 'Stop'
        Import-Module $CorePath -Force -DisableNameChecking
        Import-Module $ModulePath -Force -DisableNameChecking
        Assert-RemoteAgentSafePath -Path $DiagRoot
        $cutoff = [DateTime]::UtcNow.AddDays(-1)
        Get-ChildItem -LiteralPath $DiagRoot -File -Force -ErrorAction SilentlyContinue |
            Where-Object { $_.LastWriteTimeUtc -lt $cutoff } |
            Remove-Item -Force -ErrorAction SilentlyContinue
        $diag = Export-AutoRunnerDiagnostics -DestinationDirectory $DiagRoot
        try {
            Assert-RemoteAgentSafePath -Path $diag
            $fileItem = Get-Item -LiteralPath $diag -Force -ErrorAction Stop
            $sha256 = Get-AutoRunnerFileHash -Path $diag
            $originalSize = [int64]$fileItem.Length
            $maxZipBytes = 688128
            $transferZipPath = $diag
            $archiveTruncated = $false
            $trimDir = $null
            $trimmedZip = $null
            try {
                if ($originalSize -gt $maxZipBytes) {
                    $trimDir = Join-Path $DiagRoot ('trim-' + [Guid]::NewGuid().ToString('N'))
                    $trimmedZip = Join-Path $DiagRoot ('compact-' + [Guid]::NewGuid().ToString('N') + '.zip')
                    Expand-Archive -LiteralPath $diag -DestinationPath $trimDir -Force
                    foreach ($f in @(Get-ChildItem -LiteralPath $trimDir -Recurse -File -Force)) {
                        if ($f.Length -gt 32768 -and ($f.Extension -match '(?i)^\.(log|txt)$' -or $f.Name -match '(?i)\.log\.\d+$')) {
                            $raw = [IO.File]::ReadAllText($f.FullName, [Text.Encoding]::UTF8)
                            $tail = Get-AgentUtf8Tail -Text $raw -MaxBytes 24576
                            [IO.File]::WriteAllText($f.FullName, ("[truncado para transmissão remota]`r`n" + $tail), (New-Object Text.UTF8Encoding($false)))
                        }
                    }
                    Compress-Archive -Path (Join-Path $trimDir '*') -DestinationPath $trimmedZip -Force
                    $trimmedItem = Get-Item -LiteralPath $trimmedZip -Force
                    if ([int64]$trimmedItem.Length -le $maxZipBytes) {
                        $transferZipPath = $trimmedZip
                        $archiveTruncated = $true
                        $sha256 = Get-AutoRunnerFileHash -Path $trimmedZip
                    }
                }
                $bytes = [IO.File]::ReadAllBytes($transferZipPath)
                $downloadable = ($bytes.Length -le $maxZipBytes)
                $archiveBase64 = if ($downloadable) { [Convert]::ToBase64String($bytes) } else { $null }
                return [ordered]@{
                    path = [IO.Path]::GetFileName($diag)
                    filename = [IO.Path]::GetFileName($diag)
                    size = [int64]$bytes.Length
                    originalSize = $originalSize
                    sha256 = $sha256
                    downloadable = $downloadable
                    archiveTruncated = $archiveTruncated
                    archiveBase64 = $archiveBase64
                    cleanedUp = $true
                    note = if ($downloadable) {
                        if ($archiveTruncated) { 'Pacote ZIP compactado (logs longos truncados) e enviado ao Control Plane.' }
                        else { 'Diagnóstico ZIP enviado com segurança ao Control Plane.' }
                    } else {
                        "Pacote ZIP excedeu o limite remoto de $maxZipBytes bytes mesmo após compactação; apenas resumo foi enviado."
                    }
                }
            } finally {
                if ($trimmedZip) { Remove-Item -LiteralPath $trimmedZip -Force -ErrorAction SilentlyContinue }
                if ($trimDir) { Remove-Item -LiteralPath $trimDir -Recurse -Force -ErrorAction SilentlyContinue }
            }
        } finally {
            Remove-Item -LiteralPath $diag -Force -ErrorAction SilentlyContinue
        }
    }
}

function Resolve-AgentLocalLogPath {
    param(
        [Parameter(Mandatory = $true)][string]$LogsRoot,
        [Parameter(Mandatory = $true)][string]$RelativePath
    )
    Import-RemoteAgentCore
    $clean = [string]$RelativePath
    if ([string]::IsNullOrWhiteSpace($clean)) {
        throw (New-AgentCommandException 'Caminho de log vazio.' 'INVALID_LOG_PATH')
    }
    $clean = $clean.Trim().Replace('/', '\').TrimStart('\')
    if ($clean.Contains(':') -or $clean -match '[\x00-\x1F\x7F]' -or $clean -match '^[\\/]') {
        throw (New-AgentCommandException "Caminho de log inválido: $RelativePath" 'INVALID_LOG_PATH')
    }
    $parts = @($clean.Split('\'))
    if ($parts.Count -eq 0 -or ($parts -contains '') -or ($parts -contains '.') -or ($parts -contains '..')) {
        throw (New-AgentCommandException "Caminho relativo inválido: $RelativePath" 'INVALID_LOG_PATH')
    }
    if ($clean -notmatch '(?i)\.(?:log|txt|json)$') {
        throw (New-AgentCommandException "Extensão de arquivo não permitida: $RelativePath" 'INVALID_LOG_PATH')
    }
    $rootFull = [IO.Path]::GetFullPath($LogsRoot).TrimEnd('\')
    if (Test-AutoRunnerPathHasReparsePoint -Path $rootFull -StopAtPath ([IO.Path]::GetPathRoot($rootFull))) {
        throw (New-AgentCommandException 'Diretório de logs contém reparse point.' 'UNSAFE_LOG_PATH')
    }
    $candidateFull = [IO.Path]::GetFullPath((Join-Path $rootFull $clean))
    if (-not (Test-AutoRunnerPathIsWithin -ChildPath $candidateFull -ParentPath $rootFull)) {
        throw (New-AgentCommandException "Caminho fora da pasta de logs: $RelativePath" 'UNSAFE_LOG_PATH')
    }
    if (-not (Test-Path -LiteralPath $candidateFull -PathType Leaf)) {
        throw (New-AgentCommandException "Arquivo de log não encontrado: $RelativePath" 'LOG_FILE_NOT_FOUND')
    }
    if (Test-AutoRunnerPathHasReparsePoint -Path $candidateFull -StopAtPath $rootFull) {
        throw (New-AgentCommandException "Arquivo ou subpasta de log contém reparse point: $RelativePath" 'UNSAFE_LOG_PATH')
    }
    return [pscustomobject]@{ FullPath = $candidateFull; RelativePath = $clean.Replace('\', '/') }
}

function Start-AsyncLocalLogsTask {
    param(
        [Parameter(Mandatory = $true)][string]$CommandId,
        [Parameter(Mandatory = $true)][string]$TaskType,
        [Parameter(Mandatory = $true)]$Cmd
    )
    $modulePath = Join-Path $PSScriptRoot 'AutoRunner.RemoteAgent.psm1'
    $corePath = Get-RemoteAgentCoreModule
    return Start-AgentBackgroundTask -CommandId $CommandId -TaskType $TaskType -Parameters @{
        ModulePath = $modulePath
        CorePath = $corePath
        CommandId = $CommandId
        TaskType = $TaskType
        Cmd = $Cmd
        MaxMessageBytes = $script:MaxMessageBytes
        MaxErrorSummaryChars = $script:MaxErrorSummaryChars
    } -ScriptBlock {
        param([string]$ModulePath, [string]$CorePath, [string]$CommandId, [string]$TaskType, $Cmd, [int]$MaxMessageBytes, [int]$MaxErrorSummaryChars)
        Set-StrictMode -Version 2.0
        $ErrorActionPreference = 'Stop'
        Import-Module $CorePath -Force -DisableNameChecking
        Import-Module $ModulePath -Force -DisableNameChecking
        try {
            $cmdPayload = Get-AutoRunnerPropertyValue -InputObject $Cmd -Name 'payload'
            $supportDir = Get-AutoRunnerDefaultSupportDir
            $logsRoot = [IO.Path]::GetFullPath((Join-Path $supportDir 'logs')).TrimEnd('\')
            $resultObj = $null
            switch ($TaskType) {
                'listLocalLogs' {
                    $items = [System.Collections.Generic.List[object]]::new()
                    if (Test-Path -LiteralPath $logsRoot -PathType Container) {
                        if (Test-AutoRunnerPathHasReparsePoint -Path $logsRoot -StopAtPath ([IO.Path]::GetPathRoot($logsRoot))) {
                            throw (New-AgentCommandException 'Diretório de logs contém reparse point.' 'UNSAFE_LOG_PATH')
                        }
                        $prefixLen = $logsRoot.Length + 1
                        $files = @(Get-ChildItem -LiteralPath $logsRoot -Recurse -File -Force -ErrorAction SilentlyContinue | Where-Object {
                            (($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) -and ($_.Extension -match '(?i)^\.(?:log|txt|json)$')
                        } | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 500)
                        foreach ($f in $files) {
                            if (Test-AutoRunnerPathHasReparsePoint -Path $f.FullName -StopAtPath $logsRoot) { continue }
                            $rel = $f.FullName.Substring($prefixLen).Replace('\', '/')
                            $folder = Split-Path -Parent $rel
                            if ([string]::IsNullOrWhiteSpace($folder)) { $folder = 'raiz' } else { $folder = $folder.Replace('\', '/') }
                            $items.Add([ordered]@{
                                relativePath = $rel
                                name = $f.Name
                                folder = $folder
                                sizeBytes = [int64]$f.Length
                                createdAt = $f.CreationTimeUtc.ToString('o')
                                modifiedAt = $f.LastWriteTimeUtc.ToString('o')
                            })
                        }
                    }
                    $resultObj = @{ logsRoot = $logsRoot; total = $items.Count; files = @($items.ToArray()) }
                }
                'readLocalLogs' {
                    $relPaths = @(Get-AutoRunnerPropertyValue -InputObject $cmdPayload -Name 'relativePaths' -Default @())
                    if ($relPaths.Count -eq 0) { throw (New-AgentCommandException 'Informe ao menos um arquivo para download.' 'INVALID_LOG_PATH') }
                    $filesOut = [System.Collections.Generic.List[object]]::new()
                    $failedOut = [System.Collections.Generic.List[object]]::new()
                    $totalBudget = [Math]::Max(65536, [Math]::Min(720000, $MaxMessageBytes - 131072))
                    $usedBytes = 0
                    foreach ($rel in $relPaths) {
                        try {
                            $resolved = Resolve-AgentLocalLogPath -LogsRoot $logsRoot -RelativePath ([string]$rel)
                            $info = Get-Item -LiteralPath $resolved.FullPath -Force -ErrorAction Stop
                            $rawText = ''
                            $fs = [IO.File]::Open($resolved.FullPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, ([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
                            try {
                                $sr = New-Object IO.StreamReader($fs, [Text.Encoding]::UTF8, $true)
                                try { $rawText = $sr.ReadToEnd() } finally { $sr.Dispose() }
                            } finally { $fs.Dispose() }
                            $cleanText = Protect-AutoRunnerDiagnosticText -Content $rawText
                            $remaining = [Math]::Max(0, $totalBudget - $usedBytes)
                            if ($remaining -lt 256) {
                                $failedOut.Add([ordered]@{ relativePath = $resolved.RelativePath; error = 'Limite de tamanho por transferência atingido; baixe em lotes menores.' })
                                continue
                            }
                            $encodedBytes = [Text.Encoding]::UTF8.GetByteCount($cleanText)
                            $truncated = $false
                            if ($encodedBytes -gt $remaining) {
                                $truncated = $true
                                $notice = "`r`n... [arquivo truncado para caber no limite da transferência: original $encodedBytes bytes] ...`r`n"
                                $tailBudget = [Math]::Max(1024, $remaining - [Text.Encoding]::UTF8.GetByteCount($notice))
                                $cleanText = $notice + (Get-AgentUtf8Tail -Text $cleanText -MaxBytes $tailBudget)
                                $encodedBytes = [Text.Encoding]::UTF8.GetByteCount($cleanText)
                            }
                            $usedBytes += $encodedBytes
                            $filesOut.Add([ordered]@{
                                relativePath = $resolved.RelativePath
                                name = $info.Name
                                sizeBytes = [int64]$info.Length
                                createdAt = $info.CreationTimeUtc.ToString('o')
                                modifiedAt = $info.LastWriteTimeUtc.ToString('o')
                                truncated = $truncated
                                content = $cleanText
                            })
                        } catch {
                            $failedOut.Add([ordered]@{ relativePath = [string]$rel; error = $_.Exception.Message })
                        }
                    }
                    $resultObj = @{ files = @($filesOut.ToArray()); failed = @($failedOut.ToArray()) }
                }
                'deleteLocalLogs' {
                    $relPaths = @(Get-AutoRunnerPropertyValue -InputObject $cmdPayload -Name 'relativePaths' -Default @())
                    if ($relPaths.Count -eq 0) { throw (New-AgentCommandException 'Informe ao menos um arquivo para exclusão.' 'INVALID_LOG_PATH') }
                    $deletedOut = [System.Collections.Generic.List[string]]::new()
                    $failedOut = [System.Collections.Generic.List[object]]::new()
                    foreach ($rel in $relPaths) {
                        try {
                            $resolved = Resolve-AgentLocalLogPath -LogsRoot $logsRoot -RelativePath ([string]$rel)
                            Remove-Item -LiteralPath $resolved.FullPath -Force -ErrorAction Stop
                            $deletedOut.Add($resolved.RelativePath)
                        } catch {
                            $failedOut.Add([ordered]@{ relativePath = [string]$rel; error = $_.Exception.Message })
                        }
                    }
                    $resultObj = @{
                        deleted = @($deletedOut.ToArray())
                        failed = @($failedOut.ToArray())
                        deletedCount = $deletedOut.Count
                        failedCount = $failedOut.Count
                    }
                }
                default {
                    throw (New-AgentCommandException "TaskType de logs inválido: $TaskType" 'UNSUPPORTED_COMMAND')
                }
            }
            return [pscustomobject]@{
                Ok = $true
                CompletedPayload = [ordered]@{ commandId = $CommandId; status = 'succeeded'; success = $true; result = $resultObj }
                InventorySnapshot = $null
                InvalidateCache = $false
                CacheInstall = $null
                CacheJobs = $null
                CacheEnv = $null
            }
        } catch {
            $errCode = [string](Get-AutoRunnerPropertyValue -InputObject $_.Exception.Data -Name 'AgentCommandErrorCode' -Default '')
            if ([string]::IsNullOrWhiteSpace($errCode) -and $_.Exception.Data -and $_.Exception.Data.Contains('AgentCommandErrorCode')) {
                $errCode = [string]$_.Exception.Data['AgentCommandErrorCode']
            }
            if ([string]::IsNullOrWhiteSpace($errCode)) { $errCode = 'AGENT_COMMAND_ERROR' }
            $errSummary = Format-AgentUtf8Truncated -Text $_.Exception.Message -MaxBytes $MaxErrorSummaryChars
            return [pscustomobject]@{ Ok = $false; ErrorCode = $errCode; ErrorSummary = $errSummary; InvalidateCache = $false }
        }
    }
}

function Start-AsyncAutomationCommandTask {
    param(
        [Parameter(Mandatory = $true)][string]$CommandId,
        [Parameter(Mandatory = $true)][string]$TaskType,
        [Parameter(Mandatory = $true)]$Cmd
    )
    $modulePath = Join-Path $PSScriptRoot 'AutoRunner.RemoteAgent.psm1'
    $corePath = Get-RemoteAgentCoreModule
    $appRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
    return Start-AgentBackgroundTask -CommandId $CommandId -TaskType $TaskType -Parameters @{
        ModulePath = $modulePath
        CorePath = $corePath
        AppRoot = $appRoot
        CommandId = $CommandId
        TaskType = $TaskType
        Cmd = $Cmd
        MaxErrorSummaryChars = $script:MaxErrorSummaryChars
    } -ScriptBlock {
        param([string]$ModulePath, [string]$CorePath, [string]$AppRoot, [string]$CommandId, [string]$TaskType, $Cmd, [int]$MaxErrorSummaryChars)
        Set-StrictMode -Version 2.0
        $ErrorActionPreference = 'Stop'
        Import-Module $CorePath -Force -DisableNameChecking
        Import-Module $ModulePath -Force -DisableNameChecking
        try {
            $cmdPayload = Get-AutoRunnerPropertyValue -InputObject $Cmd -Name 'payload'
            $supportDir = Get-AutoRunnerDefaultSupportDir
            $taskName = 'SQLBackupAndFTP AutoRunner'
            $taskPath = '\SQLBackupAndFTPAuto\'
            $powershell = Get-AutoRunnerWindowsPowerShellPath
            $installScript = Join-Path $AppRoot 'scripts\Install-SQLBackupAndFTP-Auto.ps1'
            $uninstallScript = Join-Path $AppRoot 'scripts\Uninstall-SQLBackupAndFTP-Auto.ps1'
            $resultObj = $null
            $inventorySnapshot = $null

            switch ($TaskType) {
                'configureAutomation' {
                    $sec = Test-AutoRunnerExecutionPathSecurity -ExecutablePath $installScript -AllowProductFullControlPolicy -ProductRootPath $AppRoot
                    if (-not $sec.IsSafe) {
                        throw (New-AgentCommandException ('Instalador da automação em caminho inseguro: ' + ($sec.Issues -join '; ')) 'SECURITY_ERROR')
                    }
                    $mode = [string](Get-AutoRunnerPropertyValue -InputObject $cmdPayload -Name 'mode' -Default 'Reconfigure')
                    if ($mode -notin @('Install', 'Reconfigure')) { $mode = 'Reconfigure' }
                    $rawJobs = @(Get-AutoRunnerPropertyValue -InputObject $cmdPayload -Name 'jobs' -Default @())
                    if ($rawJobs.Count -eq 0) {
                        throw (New-AgentCommandException 'Selecione ao menos um job para configurar a automação.' 'INVALID_AUTOMATION_SPEC')
                    }
                    $installInfo = Get-SqlBackupAndFTPInstall -PreferredPath ([string](Get-AutoRunnerPropertyValue -InputObject $cmdPayload -Name 'preferredSqlBackupPath' -Default ''))
                    $discovery = Get-SqlBakJobs -InstallInfo $installInfo
                    $discoveredByName = @{}
                    foreach ($dj in @($discovery.Jobs)) {
                        $discoveredByName[[string]$dj.Name] = $dj
                    }
                    $confirmedBy = [string](Get-AutoRunnerPropertyValue -InputObject $cmdPayload -Name 'confirmedBy' -Default 'CentralWeb')
                    if ([string]::IsNullOrWhiteSpace($confirmedBy)) { $confirmedBy = 'CentralWeb' }
                    $reqJobs = [System.Collections.Generic.List[object]]::new()
                    foreach ($rj in $rawJobs) {
                        $jName = ([string](Get-AutoRunnerPropertyValue -InputObject $rj -Name 'name' -Default '')).Trim()
                        if ([string]::IsNullOrWhiteSpace($jName)) { continue }
                        $discovered = if ($discoveredByName.ContainsKey($jName)) { $discoveredByName[$jName] } else { $null }
                        $jType = [string](Get-AutoRunnerPropertyValue -InputObject $rj -Name 'type' -Default '')
                        if ($discovered -and [string]$discovered.Type -ieq 'Restore') {
                            throw (New-AgentCommandException "Jobs do tipo Restore não podem ser adicionados à automação ($jName)." 'RESTORE_JOB_FORBIDDEN')
                        }
                        if ($jType -ieq 'Restore') {
                            throw (New-AgentCommandException "Jobs do tipo Restore não podem ser adicionados à automação ($jName)." 'RESTORE_JOB_FORBIDDEN')
                        }
                        $reqJobs.Add([ordered]@{
                            Name = $jName
                            BackupType = [string](Get-AutoRunnerPropertyValue -InputObject $rj -Name 'backupType' -Default 'Default')
                            Source = if ($discovered -and $discovered.Source) { [string]$discovered.Source } else { [string](Get-AutoRunnerPropertyValue -InputObject $rj -Name 'source' -Default 'CentralWeb') }
                            Type = if ($discovered -and $discovered.Type) { [string]$discovered.Type } elseif ($jType) { $jType } else { 'Backup' }
                            IsScheduled = if ($discovered) { $discovered.IsScheduled } else { (Get-AutoRunnerPropertyValue -InputObject $rj -Name 'isScheduled' -Default $null) }
                            LastRunAt = if ($discovered) { $discovered.LastRunAt } else { $null }
                            ConfirmedByTechnician = $true
                            ConfirmedAtUtc = ([DateTime]::UtcNow.ToString('o'))
                            ConfirmedBy = $confirmedBy
                            ConfirmationReason = 'Configuração remota via Central AutoRunner'
                        })
                    }
                    if ($reqJobs.Count -eq 0) {
                        throw (New-AgentCommandException 'Nenhum job válido selecionado para a automação.' 'INVALID_AUTOMATION_SPEC')
                    }
                    $defaults = New-AutoRunnerDefaultConfig -InstallInfo $installInfo -Jobs @($reqJobs.ToArray())
                    $reqExec = Get-AutoRunnerPropertyValue -InputObject $cmdPayload -Name 'execution'
                    $execMap = [ordered]@{}
                    foreach ($prop in $defaults.Execution.Keys) { $execMap[$prop] = $defaults.Execution[$prop] }
                    if ($reqExec) {
                        foreach ($pair in @(
                            @('startupDelayMinutes','StartupDelayMinutes'),
                            @('minimumIntervalHours','MinimumIntervalHours'),
                            @('retryCount','RetryCount'),
                            @('retryDelayMinutes','RetryDelayMinutes'),
                            @('retryOnCliError','RetryOnCliError'),
                            @('serviceWaitSeconds','ServiceWaitSeconds'),
                            @('sqlServiceWaitSeconds','SqlServiceWaitSeconds'),
                            @('sqlServiceWaitMode','SqlServiceWaitMode'),
                            @('executionTimeLimitHours','ExecutionTimeLimitHours'),
                            @('postJobDelaySeconds','PostJobDelaySeconds'),
                            @('stopOnFirstFailure','StopOnFirstFailure'),
                            @('taskRestartOnFailure','TaskRestartOnFailure'),
                            @('taskRestartCount','TaskRestartCount'),
                            @('taskRestartIntervalMinutes','TaskRestartIntervalMinutes')
                        )) {
                            $v = Get-AutoRunnerPropertyValue -InputObject $reqExec -Name $pair[0]
                            if ($null -ne $v) { $execMap[$pair[1]] = $v }
                        }
                    }
                    $reqLog = Get-AutoRunnerPropertyValue -InputObject $cmdPayload -Name 'logging'
                    $logMap = [ordered]@{}
                    foreach ($prop in $defaults.Logging.Keys) { $logMap[$prop] = $defaults.Logging[$prop] }
                    if ($reqLog) {
                        foreach ($pair in @(@('maxSizeMB','MaxSizeMB'), @('keepFiles','KeepFiles'), @('retentionDays','RetentionDays'))) {
                            $v = Get-AutoRunnerPropertyValue -InputObject $reqLog -Name $pair[0]
                            if ($null -ne $v) { $logMap[$pair[1]] = $v }
                        }
                    }
                    $scratch = New-AutoRunnerPrivilegedScratchDirectory -Prefix 'AlphaAutoRunner-RemoteAuto-'
                    try {
                        $reqPath = Join-Path $scratch 'install-request.json'
                        $reqObj = [ordered]@{
                            Product = 'SQLBackupAndFTP AutoRunner'
                            PreferredSqlBackupPath = $installInfo.InstallDir
                            Jobs = @($reqJobs.ToArray())
                            Execution = $execMap
                            Logging = $logMap
                        }
                        $reqSha = Write-AutoRunnerJsonAtomic -InputObject $reqObj -Path $reqPath -Depth 20
                        $args = @('-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', $installScript, '-Mode', $mode, '-SupportDir', $supportDir, '-RequestFile', $reqPath, '-RequestSha256', $reqSha, '-Quiet')
                        $psi = New-Object Diagnostics.ProcessStartInfo
                        $psi.FileName = $powershell
                        $psi.Arguments = (Join-AutoRunnerProcessArguments -Arguments $args)
                        $psi.WorkingDirectory = (Join-Path $env:SystemRoot 'System32')
                        $psi.UseShellExecute = $false
                        $psi.CreateNoWindow = $true
                        $psi.RedirectStandardOutput = $true
                        $psi.RedirectStandardError = $true
                        $p = [Diagnostics.Process]::Start($psi)
                        $stdout = $p.StandardOutput.ReadToEnd()
                        $stderr = $p.StandardError.ReadToEnd()
                        if (-not $p.WaitForExit(180000)) {
                            try { $p.Kill() } catch {}
                            throw (New-AgentCommandException 'Tempo limite ao instalar/reconfigurar automação local.' 'AUTOMATION_TIMEOUT')
                        }
                        if ($p.ExitCode -ne 0) {
                            $installLogTail = ''
                            try {
                                $ilPath = Join-Path $supportDir 'logs\install.log'
                                if (Test-Path -LiteralPath $ilPath -PathType Leaf) {
                                    $installLogTail = ((Get-Content -LiteralPath $ilPath -Tail 8 -ErrorAction SilentlyContinue) -join ' | ')
                                }
                            } catch {}
                            $errText = @($stderr.Trim(), $stdout.Trim(), $installLogTail.Trim()) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -First 2
                            throw (New-AgentCommandException ("Falha ao aplicar automação (código $($p.ExitCode)): " + ($errText -join ' — ')) 'AUTOMATION_INSTALL_FAILED')
                        }
                        $autoState = Get-AgentAutomationStatus
                        try { $inventorySnapshot = Get-RemoteAgentInventory } catch {}
                        $resultObj = @{ mode = $mode; installed = [bool]$autoState.installed; automation = $autoState }
                    } finally {
                        try { Remove-AutoRunnerPrivilegedScratchDirectory -Path $scratch -AllowedPrefixes @('AlphaAutoRunner-RemoteAuto-') } catch {}
                    }
                }
                'repairAutomation' {
                    $sec = Test-AutoRunnerExecutionPathSecurity -ExecutablePath $installScript -AllowProductFullControlPolicy -ProductRootPath $AppRoot
                    if (-not $sec.IsSafe) {
                        throw (New-AgentCommandException ('Instalador da automação em caminho inseguro: ' + ($sec.Issues -join '; ')) 'SECURITY_ERROR')
                    }
                    $cfgPath = Join-Path $supportDir 'config.json'
                    if (-not (Test-Path -LiteralPath $cfgPath -PathType Leaf)) {
                        throw (New-AgentCommandException 'Não existe configuração de automação para reparar. Use Instalar automação.' 'AUTOMATION_NOT_CONFIGURED')
                    }
                    $args = @('-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', $installScript, '-Mode', 'Repair', '-SupportDir', $supportDir, '-Quiet')
                    $psi = New-Object Diagnostics.ProcessStartInfo
                    $psi.FileName = $powershell
                    $psi.Arguments = (Join-AutoRunnerProcessArguments -Arguments $args)
                    $psi.WorkingDirectory = (Join-Path $env:SystemRoot 'System32')
                    $psi.UseShellExecute = $false
                    $psi.CreateNoWindow = $true
                    $psi.RedirectStandardOutput = $true
                    $psi.RedirectStandardError = $true
                    $p = [Diagnostics.Process]::Start($psi)
                    $stdout = $p.StandardOutput.ReadToEnd()
                    $stderr = $p.StandardError.ReadToEnd()
                    if (-not $p.WaitForExit(180000)) {
                        try { $p.Kill() } catch {}
                        throw (New-AgentCommandException 'Tempo limite ao reparar automação local.' 'AUTOMATION_TIMEOUT')
                    }
                    if ($p.ExitCode -ne 0) {
                        $errDetail = @($stderr.Trim(), $stdout.Trim()) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -First 1
                        throw (New-AgentCommandException ("Falha ao reparar automação (código $($p.ExitCode)): $errDetail") 'AUTOMATION_REPAIR_FAILED')
                    }
                    $autoState = Get-AgentAutomationStatus
                    try { $inventorySnapshot = Get-RemoteAgentInventory } catch {}
                    $resultObj = @{ repaired = $true; automation = $autoState }
                }
                'removeAutomation' {
                    $sec = Test-AutoRunnerExecutionPathSecurity -ExecutablePath $uninstallScript -AllowProductFullControlPolicy -ProductRootPath $AppRoot
                    if (-not $sec.IsSafe) {
                        throw (New-AgentCommandException ('Desinstalador da automação em caminho inseguro: ' + ($sec.Issues -join '; ')) 'SECURITY_ERROR')
                    }
                    $args = @('-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', $uninstallScript, '-SupportDir', $supportDir, '-Quiet')
                    $psi = New-Object Diagnostics.ProcessStartInfo
                    $psi.FileName = $powershell
                    $psi.Arguments = (Join-AutoRunnerProcessArguments -Arguments $args)
                    $psi.WorkingDirectory = (Join-Path $env:SystemRoot 'System32')
                    $psi.UseShellExecute = $false
                    $psi.CreateNoWindow = $true
                    $psi.RedirectStandardOutput = $true
                    $psi.RedirectStandardError = $true
                    $p = [Diagnostics.Process]::Start($psi)
                    $stdout = $p.StandardOutput.ReadToEnd()
                    $stderr = $p.StandardError.ReadToEnd()
                    if (-not $p.WaitForExit(120000)) {
                        try { $p.Kill() } catch {}
                        throw (New-AgentCommandException 'Tempo limite ao remover automação local.' 'AUTOMATION_TIMEOUT')
                    }
                    if ($p.ExitCode -ne 0) {
                        $errDetail = @($stderr.Trim(), $stdout.Trim()) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -First 1
                        throw (New-AgentCommandException ("Falha ao remover automação (código $($p.ExitCode)): $errDetail") 'AUTOMATION_REMOVE_FAILED')
                    }
                    $autoState = Get-AgentAutomationStatus
                    try { $inventorySnapshot = Get-RemoteAgentInventory } catch {}
                    $resultObj = @{ removed = $true; automation = $autoState }
                }
                'validateAutomation' {
                    $validation = Test-AutoRunnerInstallation -SupportDir $supportDir -TaskName $taskName -TaskPath $taskPath
                    $autoState = Get-AgentAutomationStatus
                    try { $inventorySnapshot = Get-RemoteAgentInventory } catch {}
                    $checksOut = @()
                    foreach ($c in @($validation.Checks)) {
                        $checksOut += [ordered]@{
                            name = [string]$c.Name
                            ok = [bool]$c.Ok
                            detail = [string]$c.Detail
                        }
                    }
                    $resultObj = @{
                        isValid = [bool]$validation.IsValid
                        checks = $checksOut
                        automation = $autoState
                    }
                }
                default {
                    throw (New-AgentCommandException "TaskType de automação inválido: $TaskType" 'UNSUPPORTED_COMMAND')
                }
            }
            return [pscustomobject]@{
                Ok = $true
                CompletedPayload = [ordered]@{ commandId = $CommandId; status = 'succeeded'; success = $true; result = $resultObj }
                InventorySnapshot = $inventorySnapshot
                InvalidateCache = $false
                CacheInstall = $null
                CacheJobs = $null
                CacheEnv = $null
            }
        } catch {
            $errCode = [string](Get-AutoRunnerPropertyValue -InputObject $_.Exception.Data -Name 'AgentCommandErrorCode' -Default '')
            if ([string]::IsNullOrWhiteSpace($errCode) -and $_.Exception.Data -and $_.Exception.Data.Contains('AgentCommandErrorCode')) {
                $errCode = [string]$_.Exception.Data['AgentCommandErrorCode']
            }
            if ([string]::IsNullOrWhiteSpace($errCode)) { $errCode = 'AGENT_COMMAND_ERROR' }
            $errSummary = Format-AgentUtf8Truncated -Text $_.Exception.Message -MaxBytes $MaxErrorSummaryChars
            return [pscustomobject]@{ Ok = $false; ErrorCode = $errCode; ErrorSummary = $errSummary; InvalidateCache = $false }
        }
    }
}

function Get-AgentCryptoRandomInt {
    param([Parameter(Mandatory = $true)][int]$MinInclusive, [Parameter(Mandatory = $true)][int]$MaxExclusive)
    if ($MaxExclusive -le $MinInclusive) { return $MinInclusive }
    if (Get-Command Get-AutoRunnerCryptoRandomInt -ErrorAction SilentlyContinue) {
        return (Get-AutoRunnerCryptoRandomInt -MinInclusive $MinInclusive -MaxExclusive $MaxExclusive)
    }
    $range = [uint64]($MaxExclusive - $MinInclusive)
    $rng = [Security.Cryptography.RNGCryptoServiceProvider]::new()
    try {
        $bytes = New-Object byte[] 8
        $limit = [uint64]::MaxValue - ([uint64]::MaxValue % $range)
        while ($true) {
            $rng.GetBytes($bytes)
            $val = [BitConverter]::ToUInt64($bytes, 0)
            if ($val -lt $limit) {
                return ($MinInclusive + [int]($val % $range))
            }
        }
    } finally {
        $rng.Dispose()
    }
}

function Read-AgentUpdateState {
    $path = Get-RemoteAgentUpdateStatePath
    Assert-RemoteAgentSafePath -Path $path
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return $null }
    try { return (Read-AutoRunnerJson -Path $path -AllowMissing) } catch { return $null }
}

function Save-AgentUpdateState($State) {
    [void](Get-RemoteAgentRoot -Create)
    $path = Get-RemoteAgentUpdateStatePath
    Assert-RemoteAgentSafePath -Path $path
    Write-AutoRunnerJsonAtomic -InputObject $State -Path $path -Depth 8
    if (Test-AutoRunnerAdministrator) { Protect-RemoteAgentFileSystemAcl -Path $path }
}

function Test-AgentReleaseDescriptorAssets($ReleaseObject, [string]$Tag, [string]$Repo) {
    $label = $Tag.Trim()
    if ($label.StartsWith('v', [StringComparison]::OrdinalIgnoreCase)) { $label = $label.Substring(1) }
    $setupName = 'SQLBackupAndFTP-AutoRunner-Setup-v' + $label + '.exe'
    $assets = @(Get-AutoRunnerPropertyValue -InputObject $ReleaseObject -Name 'assets' -Default @())
    $setupAsset = $assets | Where-Object { [string](Get-AutoRunnerPropertyValue -InputObject $_ -Name 'name' -Default '') -ieq $setupName } | Select-Object -First 1
    $sumAsset = $assets | Where-Object { [string](Get-AutoRunnerPropertyValue -InputObject $_ -Name 'name' -Default '') -ieq 'SHA256SUMS.txt' } | Select-Object -First 1
    if (-not $setupAsset -or -not $sumAsset) { return $null }
    $setupUrl = [string](Get-AutoRunnerPropertyValue -InputObject $setupAsset -Name 'browser_download_url' -Default '')
    $sumUrl = [string](Get-AutoRunnerPropertyValue -InputObject $sumAsset -Name 'browser_download_url' -Default '')
    foreach ($url in @($setupUrl, $sumUrl)) {
        try {
            $uri = [Uri]$url
            if ($uri.Scheme -ne 'https' -or $uri.Host -ine 'github.com' -or -not $uri.AbsolutePath.StartsWith('/' + $Repo + '/releases/download/', [StringComparison]::OrdinalIgnoreCase)) {
                return $null
            }
        } catch { return $null }
    }
    return [pscustomobject]@{ SetupName = $setupName; SetupUrl = $setupUrl; SumUrl = $sumUrl }
}

function Test-AgentReleaseAssetReachable {
    param(
        [Parameter(Mandatory = $true)][string]$Uri,
        [Parameter(Mandatory = $true)][string]$UserAgent,
        [int]$TimeoutSeconds = 10
    )
    $req = [Net.HttpWebRequest]::Create($Uri)
    $req.Method = 'HEAD'
    $req.AllowAutoRedirect = $false
    $req.UserAgent = $UserAgent
    $req.Timeout = $TimeoutSeconds * 1000
    $req.ReadWriteTimeout = $TimeoutSeconds * 1000
    $resp = $null
    try {
        $resp = [Net.HttpWebResponse]$req.GetResponse()
        $code = [int]$resp.StatusCode
        if ($code -eq 200) { return $true }
        if ($code -in @(301, 302, 303, 307, 308)) {
            $loc = [string]$resp.Headers['Location']
            if ($loc) {
                $targetUri = [Uri]::new([Uri]$Uri, $loc)
                return ($targetUri.Scheme -eq 'https')
            }
        }
        return $false
    } catch {
        return $false
    } finally {
        if ($resp) { try { $resp.Dispose() } catch {} }
    }
}

function Find-AgentGitHubUpdateByRedirect {
    param(
        [Parameter(Mandatory = $true)][string]$Repo,
        [Parameter(Mandatory = $true)]$CurrentDescriptor,
        [Parameter(Mandatory = $true)][string]$UserAgent,
        [int]$TimeoutSeconds = 10
    )
    $latestWebUri = 'https://github.com/' + $Repo + '/releases/latest'
    $req = [Net.HttpWebRequest]::Create($latestWebUri)
    $req.Method = 'HEAD'
    $req.AllowAutoRedirect = $false
    $req.UserAgent = $UserAgent
    $req.Timeout = $TimeoutSeconds * 1000
    $req.ReadWriteTimeout = $TimeoutSeconds * 1000
    $resp = $null
    try {
        $resp = [Net.HttpWebResponse]$req.GetResponse()
        $code = [int]$resp.StatusCode
        if ($code -notin @(301, 302, 303, 307, 308)) { return $null }
        $loc = [string]$resp.Headers['Location']
        if ([string]::IsNullOrWhiteSpace($loc)) { return $null }
        $resolved = [Uri]::new([Uri]$latestWebUri, $loc)
        if ($resolved.Scheme -ne 'https' -or $resolved.Host -ine 'github.com') { return $null }
        $prefix = '/' + $Repo + '/releases/tag/'
        if (-not $resolved.AbsolutePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { return $null }
        $tag = [Uri]::UnescapeDataString($resolved.AbsolutePath.Substring($prefix.Length)).Trim('/')
        if ($tag -notmatch '^v?\d+\.\d+\.\d+$') { return $null }
        $descriptor = ConvertTo-AutoRunnerReleaseDescriptor -Tag $tag
        if (-not $descriptor -or $descriptor.Channel -ne 'Stable') { return $null }
        if ((Compare-AutoRunnerReleaseDescriptor -Left $descriptor -Right $CurrentDescriptor) -le 0) { return $null }
        $label = $tag.Trim()
        if ($label.StartsWith('v', [StringComparison]::OrdinalIgnoreCase)) { $label = $label.Substring(1) }
        $setupUrl = 'https://github.com/' + $Repo + '/releases/download/' + [Uri]::EscapeDataString($tag) + '/SQLBackupAndFTP-AutoRunner-Setup-v' + $label + '.exe'
        $sumUrl = 'https://github.com/' + $Repo + '/releases/download/' + [Uri]::EscapeDataString($tag) + '/SHA256SUMS.txt'
        if (-not (Test-AgentReleaseAssetReachable -Uri $sumUrl -UserAgent $UserAgent -TimeoutSeconds $TimeoutSeconds)) { return $null }
        if (-not (Test-AgentReleaseAssetReachable -Uri $setupUrl -UserAgent $UserAgent -TimeoutSeconds $TimeoutSeconds)) { return $null }
        return [pscustomobject]@{
            IsUpdateAvailable = $true
            Tag = $tag
            Version = $descriptor.Version.ToString(3)
            Descriptor = $descriptor
        }
    } catch {
        return $null
    } finally {
        if ($resp) { try { $resp.Dispose() } catch {} }
    }
}

function Find-AgentGitHubUpdate {
    param([int]$TimeoutSeconds = 10)
    Import-RemoteAgentCore
    $repo = Get-AutoRunnerRepository
    $current = Get-AutoRunnerCurrentReleaseDescriptor
    $userAgent = 'SQLBackupAndFTP-AutoRunner-Agent/' + (Get-AutoRunnerVersion)
    $headers = @{
        'User-Agent' = $userAgent
        'Accept' = 'application/vnd.github+json'
    }
    $state = $null
    try { $state = Read-AgentUpdateState } catch {}
    $etag = [string](Get-AutoRunnerPropertyValue -InputObject $state -Name 'etag' -Default '')

    $selected = $null
    $notModified = $false
    $newEtag = $etag
    $releasesUri = 'https://api.github.com/repos/' + $repo + '/releases?per_page=20'
    $reqHeaders = @{} + $headers
    if (-not [string]::IsNullOrWhiteSpace($etag)) { $reqHeaders['If-None-Match'] = $etag }

    $usedConditional = $false
    try {
        $resp = Invoke-WebRequest -Uri $releasesUri -Headers $reqHeaders -Method Get -UseBasicParsing -TimeoutSec $TimeoutSeconds -ErrorAction Stop
        $respEtag = $resp.Headers['ETag']
        if ($respEtag) { $newEtag = ([string](@($respEtag) | Select-Object -First 1)).Trim() }
        $parsedReleases = $resp.Content | ConvertFrom-Json -ErrorAction Stop
        $releases = if ($null -eq $parsedReleases) { @() } elseif ($parsedReleases -is [System.Array]) { $parsedReleases } else { @($parsedReleases) }
        foreach ($release in $releases) {
            if ([bool](Get-AutoRunnerPropertyValue -InputObject $release -Name 'draft' -Default $false)) { continue }
            if ([bool](Get-AutoRunnerPropertyValue -InputObject $release -Name 'prerelease' -Default $false)) { continue }
            $tag = [string](Get-AutoRunnerPropertyValue -InputObject $release -Name 'tag_name' -Default '')
            if ([string]::IsNullOrWhiteSpace($tag)) { continue }
            $descriptor = ConvertTo-AutoRunnerReleaseDescriptor -Tag $tag
            if (-not $descriptor -or $descriptor.Channel -ne 'Stable') { continue }
            if ((Compare-AutoRunnerReleaseDescriptor -Left $descriptor -Right $current) -le 0) { continue }
            $assetCheck = Test-AgentReleaseDescriptorAssets -ReleaseObject $release -Tag $tag -Repo $repo
            if (-not $assetCheck) { continue }
            if ($null -eq $selected -or (Compare-AutoRunnerReleaseDescriptor -Left $descriptor -Right $selected.Descriptor) -gt 0) {
                $selected = [pscustomobject]@{
                    IsUpdateAvailable = $true
                    Tag = $tag
                    Version = $descriptor.Version.ToString(3)
                    Descriptor = $descriptor
                }
            }
        }
        $usedConditional = $true
    } catch {
        $response = Get-AutoRunnerPropertyValue -InputObject $_.Exception -Name 'Response'
        $statusCode = if ($response) { [int]$response.StatusCode } else { 0 }
        if ($statusCode -eq 304) {
            $notModified = $true
            $usedConditional = $true
        }
    }

    if (-not $usedConditional -and -not $notModified) {
        $selected = Find-AgentGitHubUpdateByRedirect -Repo $repo -CurrentDescriptor $current -UserAgent $userAgent -TimeoutSeconds $TimeoutSeconds
    }

    if ($null -eq $selected -and -not $usedConditional -and -not $notModified) {
        try {
            $latestUri = 'https://api.github.com/repos/' + $repo + '/releases/latest'
            $latest = Invoke-RestMethod -Uri $latestUri -Headers $headers -Method Get -TimeoutSec $TimeoutSeconds -ErrorAction Stop
            if ($latest -and -not [bool](Get-AutoRunnerPropertyValue -InputObject $latest -Name 'draft' -Default $false) -and -not [bool](Get-AutoRunnerPropertyValue -InputObject $latest -Name 'prerelease' -Default $false)) {
                $tag = [string](Get-AutoRunnerPropertyValue -InputObject $latest -Name 'tag_name' -Default '')
                $descriptor = ConvertTo-AutoRunnerReleaseDescriptor -Tag $tag
                if ($descriptor -and $descriptor.Channel -eq 'Stable' -and (Compare-AutoRunnerReleaseDescriptor -Left $descriptor -Right $current) -gt 0) {
                    if (Test-AgentReleaseDescriptorAssets -ReleaseObject $latest -Tag $tag -Repo $repo) {
                        $selected = [pscustomobject]@{
                            IsUpdateAvailable = $true
                            Tag = $tag
                            Version = $descriptor.Version.ToString(3)
                            Descriptor = $descriptor
                        }
                    }
                }
            }
        } catch {}
    }

    try {
        $cachedTag = if ($notModified) { [string](Get-AutoRunnerPropertyValue -InputObject $state -Name 'latestStableTag' -Default '') } elseif ($selected) { $selected.Tag } else { '' }
        Save-AgentUpdateState ([ordered]@{
            etag = $newEtag
            lastCheckedUtc = ([DateTime]::UtcNow.ToString('o'))
            latestStableTag = $cachedTag
        })
        if ($notModified -and -not [string]::IsNullOrWhiteSpace($cachedTag)) {
            $desc = ConvertTo-AutoRunnerReleaseDescriptor -Tag $cachedTag
            if ($desc -and $desc.Channel -eq 'Stable' -and (Compare-AutoRunnerReleaseDescriptor -Left $desc -Right $current) -gt 0) {
                $selected = [pscustomobject]@{
                    IsUpdateAvailable = $true
                    Tag = $cachedTag
                    Version = $desc.Version.ToString(3)
                    Descriptor = $desc
                }
            }
        }
    } catch {}

    if ($selected) { return $selected }
    return [pscustomobject]@{ IsUpdateAvailable = $false; Tag = ''; Version = (Get-AutoRunnerVersion) }
}

function Test-AgentReleaseTagStrict([Parameter(Mandatory = $true)][string]$Tag) {
    Import-RemoteAgentCore
    $trimmed = $Tag.Trim()
    if ($trimmed -notmatch '^v?\d+\.\d+\.\d+$') {
        throw (New-AgentCommandException 'Tag de atualização inválida; somente releases estáveis semver são aceitas.' 'INVALID_UPDATE_TAG')
    }
    $descriptor = ConvertTo-AutoRunnerReleaseDescriptor -Tag $trimmed
    if (-not $descriptor -or $descriptor.Channel -ne 'Stable') {
        throw (New-AgentCommandException 'Tag de atualização inválida.' 'INVALID_UPDATE_TAG')
    }
    $current = Get-AutoRunnerCurrentReleaseDescriptor
    if ((Compare-AutoRunnerReleaseDescriptor -Left $descriptor -Right $current) -le 0) {
        throw (New-AgentCommandException "A versão solicitada ($($descriptor.Display)) não é mais nova que a instalada ($($current.Display))." 'UPDATE_NOT_NEWER')
    }
    $repo = Get-AutoRunnerRepository
    $escaped = [Uri]::EscapeDataString($trimmed)
    $uri = 'https://api.github.com/repos/' + $repo + '/releases/tags/' + $escaped
    $headers = @{
        'User-Agent' = ('SQLBackupAndFTP-AutoRunner-Agent/' + (Get-AutoRunnerVersion))
        'Accept' = 'application/vnd.github+json'
    }
    $release = $null
    try {
        $release = Invoke-RestMethod -Uri $uri -Headers $headers -Method Get -TimeoutSec 12 -ErrorAction Stop
    } catch {
        throw (New-AgentCommandException "Release '$trimmed' não confirmada no GitHub Releases." 'RELEASE_NOT_FOUND')
    }
    if (-not $release -or [bool](Get-AutoRunnerPropertyValue -InputObject $release -Name 'draft' -Default $false) -or [bool](Get-AutoRunnerPropertyValue -InputObject $release -Name 'prerelease' -Default $false)) {
        throw (New-AgentCommandException 'Release solicitada é rascunho ou pré-lançamento.' 'RELEASE_NOT_STABLE')
    }
    $canonicalTag = [string](Get-AutoRunnerPropertyValue -InputObject $release -Name 'tag_name' -Default '')
    if ($canonicalTag -ine $trimmed) {
        throw (New-AgentCommandException 'Tag retornada pelo GitHub diverge da solicitada.' 'RELEASE_TAG_MISMATCH')
    }
    if (-not (Test-AgentReleaseDescriptorAssets -ReleaseObject $release -Tag $canonicalTag -Repo $repo)) {
        throw (New-AgentCommandException 'Release não contém os assets oficiais esperados no GitHub.' 'RELEASE_ASSETS_INVALID')
    }
    return [pscustomobject]@{
        Tag = $canonicalTag
        Version = $descriptor.Version.ToString(3)
    }
}

function Start-AgentDetachedSelfUpdate {
    param(
        [Parameter(Mandatory = $true)][string]$Tag,
        [string]$InitiatedBy = 'auto',
        $Socket = $null,
        [string]$CorrelationId = $null
    )
    Import-RemoteAgentCore
    $appRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
    $updater = Join-Path $appRoot 'scripts\Update-AutoRunner.ps1'
    if (-not (Test-Path -LiteralPath $updater -PathType Leaf)) {
        throw (New-AgentCommandException "Update-AutoRunner.ps1 não encontrado: $updater" 'UPDATER_NOT_FOUND')
    }
    $sec = Test-AutoRunnerExecutionPathSecurity -ExecutablePath $updater -AllowProductFullControlPolicy -ProductRootPath $appRoot
    if (-not $sec.IsSafe) {
        throw (New-AgentCommandException ('Update-AutoRunner.ps1 em caminho inseguro: ' + ($sec.Issues -join '; ')) 'UPDATER_SECURITY_ERROR')
    }

    $updaterArgs = @('-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', $updater, '-Tag', $Tag)
    $updaterCmd = Get-Command -Name $updater -ErrorAction SilentlyContinue
    # Update-AutoRunner.ps1 is an advanced script: an undeclared switch aborts it with NamedParameterNotFound.
    $updaterParams = if ($null -ne $updaterCmd) { $updaterCmd.Parameters } else { @{} }
    foreach ($switchName in @('Silent', 'AutoApply', 'RelaunchGuiIfRunning')) {
        if ($updaterParams.ContainsKey($switchName)) { $updaterArgs += ('-' + $switchName) }
    }
    if (-not $updaterParams.ContainsKey('Silent') -and $updaterParams.ContainsKey('NoLaunchAfterUpdate')) {
        $updaterArgs += @('-NoLaunchAfterUpdate')
    }

    $powershell = Get-AutoRunnerWindowsPowerShellPath
    $argLine = Join-AutoRunnerProcessArguments -Arguments $updaterArgs
    $system32 = Join-Path $env:SystemRoot 'System32'
    Ensure-AutoRunnerTaskFolder -TaskPath $script:AgentTaskPath
    $action = New-ScheduledTaskAction -Execute $powershell -Argument $argLine -WorkingDirectory $system32
    $trigger = New-ScheduledTaskTrigger -Once -At ((Get-Date).AddSeconds(3))
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
    Register-ScheduledTask -TaskName $script:AgentUpdateTaskName -TaskPath $script:AgentTaskPath -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null

    if ($null -ne $Socket -and $Socket.State -eq [Net.WebSockets.WebSocketState]::Open) {
        try {
            $updatingPayload = [ordered]@{
                currentVersion = (Get-AutoRunnerDisplayVersion).Replace(' ', '-')
                targetTag = $Tag
                channel = Get-AutoRunnerReleaseChannel
                initiatedBy = $InitiatedBy
            }
            Send-AgentEnvelope $Socket (New-AgentEnvelope 'agent.updating' $updatingPayload $CorrelationId)
        } catch {}
    }

    Start-ScheduledTask -TaskName $script:AgentUpdateTaskName -TaskPath $script:AgentTaskPath -ErrorAction Stop
    Write-RemoteAgentLog "Auto-atualização iniciada para tag '$Tag' (origem=$InitiatedBy)." 'INFO'
}

function Start-AsyncUpdateCheckTask {
    $modulePath = Join-Path $PSScriptRoot 'AutoRunner.RemoteAgent.psm1'
    $corePath = Get-RemoteAgentCoreModule
    return Start-AgentBackgroundTask -CommandId ('__autoupdate_' + [Guid]::NewGuid().ToString('N')) -TaskType 'autoUpdateCheck' -Parameters @{
        ModulePath = $modulePath
        CorePath = $corePath
    } -ScriptBlock {
        param([string]$ModulePath, [string]$CorePath)
        Set-StrictMode -Version 2.0
        $ErrorActionPreference = 'Stop'
        Import-Module $CorePath -Force -DisableNameChecking
        Import-Module $ModulePath -Force -DisableNameChecking
        return (Find-AgentGitHubUpdate -TimeoutSeconds 10)
    }
}

function Complete-AgentBackgroundTasks {
    param($Socket, $BackgroundTasks, $Running, [ref]$PendingUpdateTag)
    foreach ($key in @($BackgroundTasks.Keys)) {
        $task = $BackgroundTasks[$key]
        if (-not $task.AsyncResult.IsCompleted) { continue }
        $result = $null
        $errMsg = $null
        try {
            $output = $task.PowerShell.EndInvoke($task.AsyncResult)
            if ($task.PowerShell.Streams.Error.Count -gt 0 -and -not $output) {
                $errMsg = [string]$task.PowerShell.Streams.Error[0].Exception.Message
            } else {
                $result = @($output) | Select-Object -Last 1
            }
        } catch {
            $errMsg = $_.Exception.Message
        } finally {
            try { $task.PowerShell.Dispose() } catch {}
            try { $task.Runspace.Dispose() } catch {}
            [void]$BackgroundTasks.Remove($key)
        }

        switch ($task.TaskType) {
            'initialInventory' {
                if ($errMsg) {
                    Write-RemoteAgentLog ("Falha na coleta assíncrona inicial de inventário: $errMsg") 'WARN'
                } elseif ($result -and $null -ne $Socket -and $Socket.State -eq [Net.WebSockets.WebSocketState]::Open) {
                    try { Send-AgentEnvelope $Socket (New-AgentEnvelope 'inventory.snapshot' $result) } catch {}
                }
            }
            'refreshInventory' {
                if ($errMsg) {
                    $errSummary = Format-AgentUtf8Truncated -Text $errMsg -MaxBytes $script:MaxErrorSummaryChars
                    $done = [ordered]@{ commandId = $key; status = 'failed'; success = $false; errorCode = 'INVENTORY_ERROR'; errorSummary = $errSummary }
                    Save-CachedAgentCommand -CommandId $key -Type 'refreshInventory' -CompletedPayload $done -PendingDelivery $true
                    if ($null -ne $Socket -and $Socket.State -eq [Net.WebSockets.WebSocketState]::Open) {
                        try {
                            Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.completed' $done $key)
                            Set-CachedAgentCommandDelivered -CommandId $key
                        } catch {}
                    }
                } else {
                    $done = [ordered]@{ commandId = $key; status = 'succeeded'; success = $true; result = @{ refreshed = $true } }
                    $extra = @{ type = 'inventory.snapshot'; payload = $result }
                    Save-CachedAgentCommand -CommandId $key -Type 'refreshInventory' -CompletedPayload $done -ExtraEnvelope $extra -PendingDelivery $true
                    if ($null -ne $Socket -and $Socket.State -eq [Net.WebSockets.WebSocketState]::Open) {
                        try {
                            Send-AgentEnvelope $Socket (New-AgentEnvelope 'inventory.snapshot' $result $key)
                            Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.completed' $done $key)
                            Set-CachedAgentCommandDelivered -CommandId $key
                        } catch {}
                    }
                }
            }
            'collectDiagnostics' {
                if ($errMsg) {
                    $errSummary = Format-AgentUtf8Truncated -Text $errMsg -MaxBytes $script:MaxErrorSummaryChars
                    $done = [ordered]@{ commandId = $key; status = 'failed'; success = $false; errorCode = 'DIAGNOSTICS_ERROR'; errorSummary = $errSummary }
                    Save-CachedAgentCommand -CommandId $key -Type 'collectDiagnostics' -CompletedPayload $done -PendingDelivery $true
                    if ($null -ne $Socket -and $Socket.State -eq [Net.WebSockets.WebSocketState]::Open) {
                        try {
                            Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.completed' $done $key)
                            Set-CachedAgentCommandDelivered -CommandId $key
                        } catch {}
                    }
                } else {
                    $diagArchive = Get-AutoRunnerPropertyValue -InputObject $result -Name 'archiveBase64'
                    $summaryObj = [ordered]@{}
                    foreach ($propName in @('path', 'filename', 'size', 'originalSize', 'sha256', 'downloadable', 'archiveTruncated', 'cleanedUp', 'note')) {
                        $val = Get-AutoRunnerPropertyValue -InputObject $result -Name $propName
                        if ($null -ne $val) { $summaryObj[$propName] = $val }
                    }
                    $diagPayloadObj = [ordered]@{}
                    if ($diagArchive) {
                        $diagPayloadObj = [ordered]@{
                            archiveBase64 = $diagArchive
                            filename = $summaryObj['filename']
                            sha256 = $summaryObj['sha256']
                            size = $summaryObj['size']
                        }
                    }
                    $diagPayload = @{ commandId = $key; summary = $summaryObj; payload = $diagPayloadObj }
                    $done = [ordered]@{ commandId = $key; status = 'succeeded'; success = $true; result = $result }
                    $extra = @{ type = 'diagnostic.completed'; payload = $diagPayload }
                    Save-CachedAgentCommand -CommandId $key -Type 'collectDiagnostics' -CompletedPayload $done -ExtraEnvelope $extra -PendingDelivery $true
                    if ($null -ne $Socket -and $Socket.State -eq [Net.WebSockets.WebSocketState]::Open) {
                        try {
                            Send-AgentEnvelope $Socket (New-AgentEnvelope 'diagnostic.completed' $diagPayload $key)
                            Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.completed' $done $key)
                            Set-CachedAgentCommandDelivered -CommandId $key
                        } catch {}
                    }
                }
            }
            'prewarmJobEnv' {
                if ($errMsg) {
                    Write-RemoteAgentLog ("Pré-aquecimento do ambiente de jobs falhou: $errMsg") 'WARN'
                } elseif ($result) {
                    $nowPre = [DateTime]::UtcNow
                    $preInst = Get-AutoRunnerPropertyValue -InputObject $result -Name 'Install'
                    $preJobs = Get-AutoRunnerPropertyValue -InputObject $result -Name 'Jobs'
                    $preEnv = Get-AutoRunnerPropertyValue -InputObject $result -Name 'Environment'
                    if ($preInst) {
                        $script:InstallCache = $preInst
                        $script:InstallCacheExpiresUtc = $nowPre.AddSeconds($script:DiscoveryCacheTtlSeconds)
                        $preDir = [string](Get-AutoRunnerPropertyValue -InputObject $preInst -Name 'InstallDir' -Default '')
                        if ($preJobs) {
                            $script:JobsCache = $preJobs
                            $script:JobsCacheInstallDir = $preDir
                            $script:JobsCacheExpiresUtc = $nowPre.AddSeconds($script:DiscoveryCacheTtlSeconds)
                        }
                        if ($preEnv) {
                            $script:JobEnvCache = $preEnv
                            $script:JobEnvCacheInstallDir = $preDir
                            $script:JobEnvCacheExpiresUtc = $nowPre.AddSeconds($script:DiscoveryCacheTtlSeconds)
                        }
                    }
                }
            }
            { $_ -in @('getJobConfig', 'getJobEnvironment', 'testJobConnection', 'createJob', 'updateJob', 'deleteJob', 'getJobLogs', 'configureAutomation', 'repairAutomation', 'removeAutomation', 'validateAutomation', 'listLocalLogs', 'readLocalLogs', 'deleteLocalLogs') } {
                $tType = [string]$task.TaskType
                $ok = ($null -eq $errMsg) -and ($null -ne $result) -and [bool](Get-AutoRunnerPropertyValue -InputObject $result -Name 'Ok' -Default $false)
                if ($ok) {
                    $done = Get-AutoRunnerPropertyValue -InputObject $result -Name 'CompletedPayload'
                    $invSnap = Get-AutoRunnerPropertyValue -InputObject $result -Name 'InventorySnapshot'
                    $needInvalidate = [bool](Get-AutoRunnerPropertyValue -InputObject $result -Name 'InvalidateCache' -Default $false)
                    if ($needInvalidate) {
                        Clear-AgentDiscoveryCache
                    } else {
                        $nowUpd = [DateTime]::UtcNow
                        $cInst = Get-AutoRunnerPropertyValue -InputObject $result -Name 'CacheInstall'
                        $cJobs = Get-AutoRunnerPropertyValue -InputObject $result -Name 'CacheJobs'
                        $cEnv = Get-AutoRunnerPropertyValue -InputObject $result -Name 'CacheEnv'
                        if ($cInst) {
                            $script:InstallCache = $cInst
                            $script:InstallCacheExpiresUtc = $nowUpd.AddSeconds($script:DiscoveryCacheTtlSeconds)
                            $cDir = [string](Get-AutoRunnerPropertyValue -InputObject $cInst -Name 'InstallDir' -Default '')
                            if ($cJobs) {
                                $script:JobsCache = $cJobs
                                $script:JobsCacheInstallDir = $cDir
                                $script:JobsCacheExpiresUtc = $nowUpd.AddSeconds($script:DiscoveryCacheTtlSeconds)
                            }
                            if ($cEnv) {
                                $script:JobEnvCache = $cEnv
                                $script:JobEnvCacheInstallDir = $cDir
                                $script:JobEnvCacheExpiresUtc = $nowUpd.AddSeconds($script:DiscoveryCacheTtlSeconds)
                            }
                        }
                    }
                    $extra = if ($null -ne $invSnap) { @{ type = 'inventory.snapshot'; payload = $invSnap } } else { $null }
                    Save-CachedAgentCommand -CommandId $key -Type $tType -CompletedPayload $done -ExtraEnvelope $extra -PendingDelivery $true
                    if ($null -ne $Socket -and $Socket.State -eq [Net.WebSockets.WebSocketState]::Open) {
                        try {
                            if ($null -ne $invSnap) {
                                Send-AgentEnvelope $Socket (New-AgentEnvelope 'inventory.snapshot' $invSnap $key)
                            }
                            Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.completed' $done $key)
                            Set-CachedAgentCommandDelivered -CommandId $key
                        } catch {}
                    }
                } else {
                    $code = if ($errMsg) { 'AGENT_COMMAND_ERROR' } else { [string](Get-AutoRunnerPropertyValue -InputObject $result -Name 'ErrorCode' -Default 'AGENT_COMMAND_ERROR') }
                    $sum = if ($errMsg) { Format-AgentUtf8Truncated -Text $errMsg -MaxBytes $script:MaxErrorSummaryChars } else { [string](Get-AutoRunnerPropertyValue -InputObject $result -Name 'ErrorSummary' -Default 'Erro ao executar comando.') }
                    if ($sum.Length -gt $script:MaxErrorSummaryChars) { $sum = $sum.Substring(0, $script:MaxErrorSummaryChars) }
                    $done = [ordered]@{ commandId = $key; status = 'failed'; success = $false; errorCode = $code; errorSummary = $sum }
                    Save-CachedAgentCommand -CommandId $key -Type $tType -CompletedPayload $done -PendingDelivery $true
                    Write-RemoteAgentLog ("Comando $key falhou ($code): $sum") 'WARN'
                    if ($null -ne $Socket -and $Socket.State -eq [Net.WebSockets.WebSocketState]::Open) {
                        try {
                            Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.completed' $done $key)
                            Set-CachedAgentCommandDelivered -CommandId $key
                        } catch {}
                    }
                }
            }
            'autoUpdateCheck' {
                if ($errMsg) {
                    Write-RemoteAgentLog ("Verificação automática de atualização falhou: $errMsg") 'WARN'
                } elseif ($result -and [bool](Get-AutoRunnerPropertyValue -InputObject $result -Name 'IsUpdateAvailable' -Default $false)) {
                    $PendingUpdateTag.Value = [string]$result.Tag
                    Write-RemoteAgentLog ("Nova versão estável detectada no GitHub: $($PendingUpdateTag.Value).") 'INFO'
                }
            }
        }
    }
}

function Process-AgentCommand($Socket, $Message, $Running, $BackgroundTasks) {
    $cmd = Get-AutoRunnerPropertyValue -InputObject $Message -Name 'payload'
    $commandId = [string](Get-AutoRunnerPropertyValue -InputObject $cmd -Name 'commandId' -Default '')
    if ([string]::IsNullOrWhiteSpace($commandId)) { return }
    if ($Running.ContainsKey($commandId) -or $BackgroundTasks.ContainsKey($commandId)) {
        Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.accepted' @{ commandId = $commandId } $commandId)
        Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.progress' @{ commandId = $commandId; progress = $null; state = 'running' } $commandId)
        return
    }
    $cached = Get-CachedAgentCommand $commandId
    if ($cached) { [void](Replay-CachedAgentCommand $Socket $cached); return }

    $cmdType = [string](Get-AutoRunnerPropertyValue -InputObject $Message -Name 'type' -Default '')
    try {
        switch ($cmdType) {
            'command.executeJob' {
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.accepted' @{ commandId = $commandId } $commandId)
                $execId = [Guid]::NewGuid().ToString()
                $startedInfo = Start-AgentJobExecution -Command $Message -Running $Running
                $startedUtc = [DateTime]::UtcNow
                $cmdPayload = Get-AutoRunnerPropertyValue -InputObject $cmd -Name 'payload'
                $cmdJobId = Get-AutoRunnerPropertyValue -InputObject $cmd -Name 'jobId' -Default $null
                $backupType = [string](Get-AutoRunnerPropertyValue -InputObject $cmdPayload -Name 'backupType' -Default 'Default')
                if ([string]::IsNullOrWhiteSpace($backupType)) { $backupType = 'Default' }
                $startedPayload = @{
                    commandId = $commandId
                    executionId = $execId
                    jobId = $cmdJobId
                    backupType = $backupType
                    startedAt = $startedUtc.ToString('o')
                }
                $entry = [pscustomobject]@{
                    Process = $startedInfo.Process
                    StdoutTask = $startedInfo.StdoutTask
                    StderrTask = $startedInfo.StderrTask
                    JobName = $startedInfo.JobName
                    Cancelled = $false
                    ExecutionId = $execId
                    JobId = $cmdJobId
                    StartedUtc = $startedUtc
                    ExecutionStartedSent = $false
                    ExecutionStartedPayload = $startedPayload
                }
                $Running[$commandId] = $entry
                Write-RemoteAgentLog ("Execução iniciada: commandId=$commandId job='$($entry.JobName)' backupType=$backupType") 'INFO'
                try {
                    Send-AgentEnvelope $Socket (New-AgentEnvelope 'execution.started' $startedPayload $commandId)
                    $entry.ExecutionStartedSent = $true
                } catch {
                    Write-RemoteAgentLog ("Falha ao enviar execution.started ($commandId): $($_.Exception.Message)") 'WARN'
                }
            }
            'command.refreshInventory' {
                Clear-AgentDiscoveryCache -IncludeInstall
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.accepted' @{ commandId = $commandId } $commandId)
                $BackgroundTasks[$commandId] = Start-AsyncInventoryTask -CommandId $commandId
            }
            { $_ -in @('command.getJobConfig', 'command.getJobEnvironment', 'command.testJobConnection', 'command.createJob', 'command.updateJob', 'command.deleteJob', 'command.getJobLogs') } {
                $tType = $cmdType.Substring('command.'.Length)
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.accepted' @{ commandId = $commandId } $commandId)
                $nowCmd = [DateTime]::UtcNow
                $cInstall = if ($null -ne $script:InstallCache -and $nowCmd -lt $script:InstallCacheExpiresUtc) { $script:InstallCache } else { $null }
                $cJobs = if ($null -ne $script:JobsCache -and $nowCmd -lt $script:JobsCacheExpiresUtc) { $script:JobsCache } else { $null }
                $cEnv = if ($tType -eq 'getJobEnvironment' -and $null -ne $script:JobEnvCache -and $nowCmd -lt $script:JobEnvCacheExpiresUtc) { $script:JobEnvCache } else { $null }
                $BackgroundTasks[$commandId] = Start-AsyncJobCommandTask -CommandId $commandId -TaskType $tType -Cmd $cmd -CachedInstall $cInstall -CachedJobs $cJobs -CachedEnv $cEnv
            }
            { $_ -in @('command.configureAutomation', 'command.repairAutomation', 'command.removeAutomation', 'command.validateAutomation') } {
                $tType = $cmdType.Substring('command.'.Length)
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.accepted' @{ commandId = $commandId } $commandId)
                $BackgroundTasks[$commandId] = Start-AsyncAutomationCommandTask -CommandId $commandId -TaskType $tType -Cmd $cmd
            }
            { $_ -in @('command.listLocalLogs', 'command.readLocalLogs', 'command.deleteLocalLogs') } {
                $tType = $cmdType.Substring('command.'.Length)
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.accepted' @{ commandId = $commandId } $commandId)
                $BackgroundTasks[$commandId] = Start-AsyncLocalLogsTask -CommandId $commandId -TaskType $tType -Cmd $cmd
            }
            'command.collectDiagnostics' {
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.accepted' @{ commandId = $commandId } $commandId)
                $BackgroundTasks[$commandId] = Start-AsyncDiagnosticsTask -CommandId $commandId
            }
            'command.cancel' {
                $cmdPayload = Get-AutoRunnerPropertyValue -InputObject $cmd -Name 'payload'
                $target = [string](Get-AutoRunnerPropertyValue -InputObject $cmdPayload -Name 'targetCommandId' -Default '')
                if ($Running.ContainsKey($target)) {
                    $targetEntry = $Running[$target]
                    if ($targetEntry.Process -and $targetEntry.Process.HasExited) {
                        Complete-AgentProcessEntry -CommandId $target -Entry $targetEntry -Socket $Socket -Running $Running
                        $done = [ordered]@{ commandId = $commandId; status = 'failed'; success = $false; errorCode = 'TARGET_ALREADY_COMPLETED'; errorSummary = 'Comando alvo já foi concluído.' }
                    } else {
                        $stopped = Stop-AgentProcessTree -Process $targetEntry.Process
                        if ($stopped) {
                            $targetEntry.Cancelled = $true
                            Complete-AgentProcessEntry -CommandId $target -Entry $targetEntry -Socket $Socket -Running $Running
                            $done = [ordered]@{ commandId = $commandId; status = 'succeeded'; success = $true; result = @{ cancelled = $target } }
                        } else {
                            Complete-AgentProcessEntry -CommandId $target -Entry $targetEntry -Socket $Socket -Running $Running
                            $done = [ordered]@{ commandId = $commandId; status = 'failed'; success = $false; errorCode = 'TARGET_ALREADY_COMPLETED'; errorSummary = 'Comando alvo já foi concluído.' }
                        }
                    }
                } else {
                    $targetCached = Get-CachedAgentCommand $target
                    if ($targetCached) {
                        $done = [ordered]@{ commandId = $commandId; status = 'failed'; success = $false; errorCode = 'TARGET_ALREADY_COMPLETED'; errorSummary = 'Comando alvo já foi concluído.' }
                    } else {
                        $done = [ordered]@{ commandId = $commandId; status = 'failed'; success = $false; errorCode = 'TARGET_NOT_RUNNING'; errorSummary = 'Comando alvo não está em execução.' }
                    }
                }
                Save-CachedAgentCommand -CommandId $commandId -Type 'cancel' -CompletedPayload $done -PendingDelivery $true
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.completed' $done $commandId)
                Set-CachedAgentCommandDelivered -CommandId $commandId
            }
            'command.updateAgent' {
                $payloadObj = Get-AutoRunnerPropertyValue -InputObject $cmd -Name 'payload'
                foreach ($forbiddenUrlProp in @('url', 'downloadUrl', 'setupUrl', 'installerUrl', 'sourceUrl')) {
                    if ($null -ne (Get-AutoRunnerPropertyValue -InputObject $payloadObj -Name $forbiddenUrlProp)) {
                        throw (New-AgentCommandException 'URLs arbitrárias não são aceitas para atualização do agente.' 'UNTRUSTED_UPDATE_URL')
                    }
                }
                $requestedTag = [string](Get-AutoRunnerPropertyValue -InputObject $payloadObj -Name 'tag' -Default '')
                if ([string]::IsNullOrWhiteSpace($requestedTag)) {
                    $requestedTag = [string](Get-AutoRunnerPropertyValue -InputObject $payloadObj -Name 'targetTag' -Default '')
                }
                if ([string]::IsNullOrWhiteSpace($requestedTag)) {
                    $requestedTag = [string](Get-AutoRunnerPropertyValue -InputObject $payloadObj -Name 'version' -Default '')
                }
                if ([string]::IsNullOrWhiteSpace($requestedTag)) {
                    throw (New-AgentCommandException 'Tag de atualização ausente no comando.' 'INVALID_UPDATE_TAG')
                }
                if ($Running.Count -gt 0 -or $BackgroundTasks.Count -gt 0 -or (Test-LocalAutoRunnerMutexHeld)) {
                    throw (New-AgentCommandException 'Agente ocupado executando backup ou tarefa; tente atualizar quando estiver ocioso.' 'AGENT_BUSY')
                }
                $verified = Test-AgentReleaseTagStrict -Tag $requestedTag
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.accepted' @{ commandId = $commandId } $commandId)
                Start-AgentDetachedSelfUpdate -Tag $verified.Tag -InitiatedBy 'command' -Socket $Socket -CorrelationId $commandId
                $done = [ordered]@{ commandId = $commandId; status = 'succeeded'; success = $true; result = @{ tag = $verified.Tag; version = $verified.Version; updating = $true } }
                Save-CachedAgentCommand -CommandId $commandId -Type 'updateAgent' -CompletedPayload $done -PendingDelivery $true
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.completed' $done $commandId)
                Set-CachedAgentCommandDelivered -CommandId $commandId
            }
            default {
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.rejected' @{ commandId = $commandId; errorCode = 'UNSUPPORTED_COMMAND'; errorSummary = 'Comando não suportado.' } $commandId)
            }
        }
    } catch {
        $errorCode = [string](Get-AutoRunnerPropertyValue -InputObject $_.Exception.Data -Name 'AgentCommandErrorCode' -Default '')
        if ([string]::IsNullOrWhiteSpace($errorCode) -and $_.Exception.Data -and $_.Exception.Data.Contains('AgentCommandErrorCode')) {
            $errorCode = [string]$_.Exception.Data['AgentCommandErrorCode']
        }
        if ([string]::IsNullOrWhiteSpace($errorCode)) { $errorCode = 'AGENT_COMMAND_ERROR' }
        $errSummary = Format-AgentUtf8Truncated -Text $_.Exception.Message -MaxBytes $script:MaxErrorSummaryChars
        if ($errSummary.Length -gt $script:MaxErrorSummaryChars) { $errSummary = $errSummary.Substring(0, $script:MaxErrorSummaryChars) }
        $done = [ordered]@{ commandId = $commandId; status = 'failed'; success = $false; errorCode = $errorCode; errorSummary = $errSummary }
        Save-CachedAgentCommand -CommandId $commandId -Type 'error' -CompletedPayload $done -PendingDelivery $true
        Write-RemoteAgentLog ("Comando $commandId falhou ($errorCode): $errSummary") 'WARN'
        try {
            Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.completed' $done $commandId)
            Set-CachedAgentCommandDelivered -CommandId $commandId
        } catch {}
    }
}

function Invoke-AgentAutoUpdateStep {
    param(
        $Socket,
        $Running,
        $BackgroundTasks,
        [ref]$NextCheckUtc,
        [ref]$PendingUpdateTag,
        [ref]$LastTriggeredTag,
        [ref]$LastTriggeredUtc
    )
    $now = [DateTime]::UtcNow
    $hasCheckRunning = (@($BackgroundTasks.Values | Where-Object { $_.TaskType -eq 'autoUpdateCheck' }).Count -gt 0)
    if ($now -ge $NextCheckUtc.Value -and -not $hasCheckRunning) {
        $intervalSeconds = Get-AgentCryptoRandomInt -MinInclusive 7200 -MaxExclusive 21601
        $NextCheckUtc.Value = $now.AddSeconds($intervalSeconds)
        $checkTask = Start-AsyncUpdateCheckTask
        $BackgroundTasks[$checkTask.CommandId] = $checkTask
    }

    if (-not [string]::IsNullOrWhiteSpace($PendingUpdateTag.Value)) {
        $nonUpdateActive = (@($BackgroundTasks.Values | Where-Object { $_.TaskType -ne 'autoUpdateCheck' }).Count -gt 0)
        $cooldownPassed = ($LastTriggeredTag.Value -ine $PendingUpdateTag.Value) -or (($now - $LastTriggeredUtc.Value).TotalMinutes -ge 30)
        if ($Running.Count -eq 0 -and -not $nonUpdateActive -and $cooldownPassed -and -not (Test-LocalAutoRunnerMutexHeld)) {
            $tagToApply = $PendingUpdateTag.Value
            $PendingUpdateTag.Value = ''
            $LastTriggeredTag.Value = $tagToApply
            $LastTriggeredUtc.Value = $now
            try {
                Start-AgentDetachedSelfUpdate -Tag $tagToApply -InitiatedBy 'auto' -Socket $Socket
            } catch {
                Write-RemoteAgentLog ("Falha ao disparar auto-atualização para '$tagToApply': $($_.Exception.Message)") 'WARN'
            }
        }
    }
}

function Start-RemoteAgentLoop {
    [CmdletBinding()] param()
    Import-RemoteAgentCore
    if (Test-AutoRunnerAdministrator) {
        if (Test-Path -LiteralPath $script:AgentRegistry) {
            Protect-RemoteAgentIdentityRegistry
            Clear-RemoteAgentEnrollmentRequestId
        }
        [void](Get-RemoteAgentRoot -Create)
        [void](Get-RemoteAgentDiagnosticsRoot -Create)
        try {
            $existingUpdateTask = Get-ScheduledTask -TaskName $script:AgentUpdateTaskName -TaskPath $script:AgentTaskPath -ErrorAction SilentlyContinue
            if ($existingUpdateTask -and $existingUpdateTask.State -ne 'Running') {
                Unregister-ScheduledTask -TaskName $script:AgentUpdateTaskName -TaskPath $script:AgentTaskPath -Confirm:$false -ErrorAction SilentlyContinue
            }
        } catch {}
    }

    $identity = Get-RemoteAgentIdentity
    if (-not $identity) {
        Write-RemoteAgentLog 'Remote Agent encerrado: identidade HKLM (RemoteAgent) ausente ou ilegível. Execute nova matrícula pela Central.' 'ERROR'
        throw 'Agente ainda não matriculado. Execute -Enroll primeiro.'
    }
    if ($identity.BaseUrl -cne (Get-AutoRunnerControlPlaneUrl)) {
        Write-RemoteAgentLog ("Remote Agent encerrado: BaseUrl da identidade ($($identity.BaseUrl)) diverge da Central oficial.") 'ERROR'
        throw 'Faça uma nova matrícula na Central oficial antes de iniciar o agente.'
    }
    $uri = [uri](Get-RemoteAgentWebSocketUrl)
    $backoff = 2
    $running = @{}
    $backgroundTasks = @{}
    $script:AgentStartedUtc = [DateTime]::UtcNow

    $initialUpdateDelay = Get-AgentCryptoRandomInt -MinInclusive 20 -MaxExclusive 46
    $nextUpdateCheckUtc = [DateTime]::UtcNow.AddSeconds($initialUpdateDelay)
    $pendingUpdateTag = ''
    $lastTriggeredTag = ''
    $lastTriggeredUtc = [DateTime]::MinValue

    Write-RemoteAgentLog ("Remote Agent iniciado. Versão=$((Get-AutoRunnerDisplayVersion)) Canal=$(Get-AutoRunnerReleaseChannel) NextUpdateCheckIn=${initialUpdateDelay}s") 'INFO'

    while ($true) {
        $socket = $null
        $receiveState = $null
        $closeCode = 0
        $revokedByMessage = $false
        try {
            $socket = New-Object Net.WebSockets.ClientWebSocket
            $socket.Options.SetRequestHeader('Authorization', ('Agent ' + $identity.AgentId + '.' + $identity.Secret))
            $socket.Options.KeepAliveInterval = [TimeSpan]::FromSeconds(20)
            $dial = [Threading.CancellationTokenSource]::new([TimeSpan]::FromSeconds(20))
            try { $socket.ConnectAsync($uri, $dial.Token).GetAwaiter().GetResult() }
            finally { $dial.Dispose() }
            $receiveState = New-AgentReceiveState
            $welcome = Receive-AgentEnvelope $socket $receiveState 20000
            if (!$welcome -or [string](Get-AutoRunnerPropertyValue -InputObject $welcome -Name 'type' -Default '') -ne 'welcome') { throw 'A Central não confirmou a abertura da conexão.' }
            $welcomePayload = Get-AutoRunnerPropertyValue -InputObject $welcome -Name 'payload'
            try { Save-RemoteAgentLinkDetails $identity $welcomePayload '' } catch {}
            $backoff = 2
            Write-RemoteAgentLog 'Conectado ao Control Plane via WebSocket.' 'SUCCESS'
            Send-AgentEnvelope $socket (New-AgentEnvelope 'hello' ([ordered]@{ version = (Get-AutoRunnerDisplayVersion).Replace(' ', '-'); channel = Get-AutoRunnerReleaseChannel; capabilities = Get-AgentCapabilities }))
            Flush-PendingAgentDeliveries -Socket $socket

            $initInvKey = '__initial_inventory_' + [Guid]::NewGuid().ToString('N')
            $initInvTask = Start-AsyncInventoryTask -CommandId $initInvKey
            $initInvTask.TaskType = 'initialInventory'
            $backgroundTasks[$initInvKey] = $initInvTask

            $prewarmKey = '__prewarm_jobenv_' + [Guid]::NewGuid().ToString('N')
            $backgroundTasks[$prewarmKey] = Start-AsyncJobEnvironmentPrewarmTask -CommandId $prewarmKey

            $heartbeatTimer = [Diagnostics.Stopwatch]::StartNew()
            $responseTimer = [Diagnostics.Stopwatch]::StartNew()
            while ($socket.State -eq [Net.WebSockets.WebSocketState]::Open) {
                if ($heartbeatTimer.Elapsed.TotalSeconds -ge 25) {
                    $uptimeSeconds = [int64][math]::Floor(([DateTime]::UtcNow - $script:AgentStartedUtc).TotalSeconds)
                    Send-AgentEnvelope $socket (New-AgentEnvelope 'heartbeat' ([ordered]@{ uptimeSeconds = $uptimeSeconds }))
                    $heartbeatTimer.Restart()
                }
                Complete-RunningAgentJobs -Socket $socket -Running $running
                Complete-AgentBackgroundTasks -Socket $socket -BackgroundTasks $backgroundTasks -Running $running -PendingUpdateTag ([ref]$pendingUpdateTag)
                Invoke-AgentAutoUpdateStep -Socket $socket -Running $running -BackgroundTasks $backgroundTasks -NextCheckUtc ([ref]$nextUpdateCheckUtc) -PendingUpdateTag ([ref]$pendingUpdateTag) -LastTriggeredTag ([ref]$lastTriggeredTag) -LastTriggeredUtc ([ref]$lastTriggeredUtc)

                $msg = Receive-AgentEnvelope $socket $receiveState 750
                if ($msg) {
                    $responseTimer.Restart()
                    $msgType = [string](Get-AutoRunnerPropertyValue -InputObject $msg -Name 'type' -Default '')
                    $msgPayload = Get-AutoRunnerPropertyValue -InputObject $msg -Name 'payload'
                    if ($msgType -eq 'welcome') {
                        try { Save-RemoteAgentLinkDetails $identity $msgPayload '' } catch {}
                    } elseif ($msgType -eq 'ping') {
                        $corrId = [string](Get-AutoRunnerPropertyValue -InputObject $msg -Name 'correlationId' -Default '')
                        if ([string]::IsNullOrWhiteSpace($corrId)) { $corrId = $null }
                        Send-AgentEnvelope $socket (New-AgentEnvelope 'pong' ([ordered]@{ serverTime = ([DateTime]::UtcNow.ToString('o')) }) $corrId)
                    } elseif ($msgType -eq 'session.revoke') {
                        $revokedByMessage = $true
                        Write-RemoteAgentLog 'Sessão revogada pelo Control Plane (session.revoke).' 'WARN'
                        try { Save-RemoteAgentLinkDetails $identity $null ([DateTime]::UtcNow.ToString('o')) } catch {}
                        try {
                            $closeCts = [Threading.CancellationTokenSource]::new([TimeSpan]::FromSeconds(3))
                            try { $socket.CloseAsync([Net.WebSockets.WebSocketCloseStatus]::NormalClosure, 'session-revoked', $closeCts.Token).GetAwaiter().GetResult() }
                            finally { $closeCts.Dispose() }
                        } catch {}
                        break
                    } elseif ($msgType.StartsWith('command.')) {
                        Process-AgentCommand -Socket $socket -Message $msg -Running $running -BackgroundTasks $backgroundTasks
                    }
                }
                if ($responseTimer.Elapsed.TotalSeconds -gt 90) { throw 'A Central deixou de confirmar a conexão.' }
            }
            if ($null -ne $socket -and $null -ne $socket.CloseStatus) {
                $closeCode = [int]$socket.CloseStatus
            }
        } catch {
            if ($_.Exception.Data -and $_.Exception.Data.Contains('WebSocketCloseCode')) {
                $closeCode = [int]$_.Exception.Data['WebSocketCloseCode']
            } elseif ($null -ne $socket -and $null -ne $socket.CloseStatus) {
                $closeCode = [int]$socket.CloseStatus
            }
            Write-RemoteAgentLog ("Conexão WebSocket encerrada/falhou (closeCode=$closeCode): $($_.Exception.Message)") 'WARN'
        } finally {
            if ($socket) { try { $socket.Dispose() } catch {} }
            if ($receiveState) { try { $receiveState.Stream.Dispose() } catch {} }
        }

        if ($revokedByMessage -or $closeCode -in @(4401, 4403)) {
            $sleepSeconds = Get-AgentCryptoRandomInt -MinInclusive 900 -MaxExclusive 3601
            $backoff = 300
            Write-RemoteAgentLog ("Backoff prolongado após rejeição/revogação (code=$closeCode revoked=$revokedByMessage): aguardando ${sleepSeconds}s.") 'WARN'
        } else {
            $sleepSeconds = Get-AgentCryptoRandomInt -MinInclusive 0 -MaxExclusive ($backoff + 1)
            $backoff = [Math]::Min(300, $backoff * 2)
        }

        $sleepUntil = [DateTime]::UtcNow.AddSeconds($sleepSeconds)
        while ([DateTime]::UtcNow -lt $sleepUntil) {
            Complete-RunningAgentJobs -Socket $null -Running $running
            Complete-AgentBackgroundTasks -Socket $null -BackgroundTasks $backgroundTasks -Running $running -PendingUpdateTag ([ref]$pendingUpdateTag)
            Invoke-AgentAutoUpdateStep -Socket $null -Running $running -BackgroundTasks $backgroundTasks -NextCheckUtc ([ref]$nextUpdateCheckUtc) -PendingUpdateTag ([ref]$pendingUpdateTag) -LastTriggeredTag ([ref]$lastTriggeredTag) -LastTriggeredUtc ([ref]$lastTriggeredUtc)
            $remainingSec = ($sleepUntil - [DateTime]::UtcNow).TotalSeconds
            if ($remainingSec -le 0) { break }
            Start-Sleep -Milliseconds ([int]([Math]::Min(5000, [Math]::Max(200, $remainingSec * 1000))))
        }
    }
}

Export-ModuleMember -Function *
