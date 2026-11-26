Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security

$script:AgentRegistry = 'HKLM:\SOFTWARE\Alpha Software\SQLBackupAndFTP AutoRunner\RemoteAgent'
$script:AgentTaskName = 'SQLBackupAndFTP AutoRunner Remote Agent'
$script:AgentTaskPath = '\Alpha Software\'
$script:ProtocolVersion = 1
$script:MaxMessageBytes = 1024 * 1024
$script:CommandCacheLimit = 200

function Get-RemoteAgentRoot {
    param([switch]$Create)
    $root = Join-Path $env:ProgramData 'SQLBackupAndFTPAuto\remote-agent'
    if ($Create -and -not (Test-Path -LiteralPath $root)) { New-Item -ItemType Directory -Path $root -Force | Out-Null }
    return $root
}

function Get-RemoteAgentConfigPath { Join-Path (Get-RemoteAgentRoot) 'agent.json' }
function Get-RemoteAgentCommandCachePath { Join-Path (Get-RemoteAgentRoot) 'command-cache.json' }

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

function Get-RemoteAgentWebSocketUrl {
    $central = [uri](Get-AutoRunnerControlPlaneUrl)
    return ('wss://' + $central.Host + '/ws/agent')
}

function Get-RemoteAgentCoreModule { Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'modules\AutoRunner.Core.psm1' }
function Import-RemoteAgentCore {
    $path = Get-RemoteAgentCoreModule
    if (-not (Test-Path -LiteralPath $path)) { throw "AutoRunner.Core.psm1 não encontrado: $path" }
    Import-Module $path -Force -DisableNameChecking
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
    $secret = ''
    try { $secret = Unprotect-AgentSecret ([string]$row.SecretProtected) } catch {}
    if ([string]::IsNullOrWhiteSpace($secret)) { return $null }
    [pscustomobject]@{
        AgentId = [string]$row.AgentId
        Secret = $secret
        InstallId = [string]$row.InstallId
        BaseUrl = [string]$row.BaseUrl
        WsUrl = [string]$row.WsUrl
        MachineId = [string]$row.MachineId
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
        if ($row.$Name) { return [string]$row.$Name }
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
        diagnostics = $true; commandCancel = $true; agentUpdate = $false
        jobConfigRead = $hasCli; jobCreate = $hasCli; jobUpdate = $hasCli; jobDelete = $hasCli; jobLogs = $hasCli
    }
}

function Get-AgentMachineInfo {
    [ordered]@{
        stableKey = Get-AgentStableMachineKey
        displayName = $env:COMPUTERNAME
        hostname = $env:COMPUTERNAME
        osName = [Environment]::OSVersion.Platform.ToString()
        osVersion = [Environment]::OSVersion.VersionString
        architecture = $env:PROCESSOR_ARCHITECTURE
        metadata = @{ domain = $env:USERDOMAIN }
    }
}

function Convert-AgentConfidence($Value) {
    switch -Regex ([string]$Value) { 'High' { 90 } 'Medium' { 65 } 'Low' { 35 } default { 50 } }
}

function Get-RemoteAgentInventory {
    Import-RemoteAgentCore
    $install = $null; $discovery = $null; $jobs = @()
    try {
        $all = @(Find-SqlBackupAndFTPInstallations -Quick)
        if ($all.Count -eq 0) { $all = @(Find-SqlBackupAndFTPInstallations -DeepSearch) }
        if ($all.Count -gt 0) { $install = $all[0] }
    } catch {}
    if ($install) { try { $discovery = Get-SqlBakJobs -InstallInfo $install; $jobs = @($discovery.Jobs) } catch {} }
    $mapped = @()
    foreach ($job in $jobs) {
        $stable = if ($job.Id) { [string]$job.Id } else { [string]$job.Name }
        $mapped += [ordered]@{
            stableKey = $stable; nativeJobId = $(if ($job.Id) { [string]$job.Id } else { $null }); name = [string]$job.Name
            jobType = [string]$job.Type; isScheduled = $job.IsScheduled; scheduleState = $null; lastNativeRunAt = $job.LastRunAt
            source = [string]$job.Source; confidence = Convert-AgentConfidence $job.Confidence; databases = @(); destinations = @()
            metadata = @{ selectable = $job.Selectable; rawType = $job.RawType }
        }
    }
    $sqlBackup = [ordered]@{ present = $false }
    if ($install) {
        $sqlBackup = [ordered]@{
            present = $true; installPath = [string]$install.InstallDir; appVersion = [string]$install.AppVersion; cliVersion = [string]$install.CliVersion
            serviceName = [string]$install.ServiceName; serviceStatus = [string]$install.ServiceDisplayName
            discoverySource = [string](@($install.DetectionSources) -join '; '); discoveryConfidence = [int]$install.Score
            raw = @{ configRoot = $(if ($discovery) { $discovery.ConfigRoot } else { $null }) }
        }
    }
    [ordered]@{ inventoryComplete = $true; machine = Get-AgentMachineInfo; capabilities = (Get-AgentCapabilities -Install $install); sqlBackup = $sqlBackup; jobs = $mapped }
}

function New-AgentEnvelope([string]$Type, $Payload, [string]$CorrelationId = $null) {
    [ordered]@{ protocolVersion = $script:ProtocolVersion; messageId = [Guid]::NewGuid().ToString(); type = $Type; sentAt = (Get-Date).ToUniversalTime().ToString('o'); correlationId = $CorrelationId; payload = $Payload }
}

function Send-AgentEnvelope($Socket, $Envelope, [int]$TimeoutMilliseconds = 15000) {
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
        # O timeout da sondagem cede o controle ao loop sem abortar o socket.
        $remaining = [Math]::Max(0, $TimeoutMilliseconds - [int]$elapsed.ElapsedMilliseconds)
        if (-not $ReceiveState.Pending.Wait($remaining)) { return $null }
        $result = $ReceiveState.Pending.GetAwaiter().GetResult()
        $ReceiveState.Pending = $null
        if ($result.MessageType -eq [Net.WebSockets.WebSocketMessageType]::Close) { throw 'WebSocket fechado pelo servidor.' }
        if ($result.MessageType -ne [Net.WebSockets.WebSocketMessageType]::Text) { throw 'Mensagem WebSocket precisa usar texto.' }
        if (($ReceiveState.Stream.Length + $result.Count) -gt $script:MaxMessageBytes) { throw 'Mensagem WebSocket excede o limite local.' }
        $ReceiveState.Stream.Write($ReceiveState.Segment.Array, 0, $result.Count)
    } while (-not $result.EndOfMessage)
    $text = [Text.Encoding]::UTF8.GetString($ReceiveState.Stream.ToArray())
    $ReceiveState.Stream.SetLength(0)
    $ReceiveState.Stream.Position = 0
    return ($text | ConvertFrom-Json -ErrorAction Stop)
}

function Read-AgentCommandCache {
    $path = Get-RemoteAgentCommandCachePath
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return @() }
    try { return @((Get-Content -LiteralPath $path -Raw -ErrorAction Stop) | ConvertFrom-Json -ErrorAction Stop) } catch { return @() }
}

function Get-CachedAgentCommand([string]$CommandId) {
    $matches = @((Read-AgentCommandCache) | Where-Object { [string]$_.commandId -eq $CommandId })
    if ($matches.Count -eq 0) { return $null }
    return $matches[$matches.Count - 1]
}

function Save-CachedAgentCommand([string]$CommandId, [string]$Type, $CompletedPayload, $ExecutionPayload = $null) {
    $records = @(Read-AgentCommandCache | Where-Object { [string]$_.commandId -ne $CommandId })
    $records += [pscustomobject]@{ commandId = $CommandId; type = $Type; completedPayload = $CompletedPayload; executionPayload = $ExecutionPayload; completedAt = (Get-Date).ToUniversalTime().ToString('o') }
    if ($records.Count -gt $script:CommandCacheLimit) { $records = @($records | Select-Object -Last $script:CommandCacheLimit) }
    [void](Get-RemoteAgentRoot -Create)
    $path = Get-RemoteAgentCommandCachePath
    $temp = $path + '.tmp.' + [Guid]::NewGuid().ToString('N')
    [IO.File]::WriteAllText($temp, ($records | ConvertTo-Json -Depth 15), (New-Object Text.UTF8Encoding($false)))
    Move-Item -LiteralPath $temp -Destination $path -Force
}

function Replay-CachedAgentCommand($Socket, $Cached) {
    if (-not $Cached) { return $false }
    $commandId = [string]$Cached.commandId
    if ($Cached.executionPayload) { Send-AgentEnvelope $Socket (New-AgentEnvelope 'execution.completed' $Cached.executionPayload $commandId) }
    Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.completed' $Cached.completedPayload $commandId)
    return $true
}

function Stop-AgentEnrollment([int]$Code) {
    $failure = [InvalidOperationException]::new((Get-AutoRunnerEnrollmentErrorMessage $Code))
    $failure.Data['AutoRunnerEnrollmentCode'] = $Code
    throw $failure
}

function Save-RemoteAgentLinkDetails($Identity, $Payload) {
    $path = Get-RemoteAgentConfigPath
    $previous = $null
    try { $previous = Read-AutoRunnerJson -Path $path -AllowMissing } catch {}
    $previousId = [string](Get-AutoRunnerPropertyValue -InputObject $previous -Name 'agentId' -Default '')
    $previousClient = [string](Get-AutoRunnerPropertyValue -InputObject $previous -Name 'clientName' -Default '')
    $previousOrg = [string](Get-AutoRunnerPropertyValue -InputObject $previous -Name 'organizationName' -Default '')
    $client = [string](Get-AutoRunnerPropertyValue -InputObject $Payload -Name 'clientName' -Default $previousClient)
    $organization = [string](Get-AutoRunnerPropertyValue -InputObject $Payload -Name 'organizationName' -Default $previousOrg)
    if ($previousId -eq $Identity.AgentId -and $client -ceq $previousClient -and $organization -ceq $previousOrg) { return }
    [void](Get-RemoteAgentRoot -Create)
    $cfg = [ordered]@{
        schemaVersion = 1; agentId = $Identity.AgentId; machineId = $Identity.MachineId
        baseUrl = $Identity.BaseUrl; wsUrl = $Identity.WsUrl
        clientName = $client; organizationName = $organization
        enrolledAt = Get-AutoRunnerPropertyValue -InputObject $previous -Name 'enrolledAt' -Default ([DateTime]::UtcNow.ToString('o'))
    }
    Write-AutoRunnerJsonAtomic -Path $path -InputObject $cfg -Depth 6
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

function Install-RemoteAgentTask {
    [CmdletBinding()] param()
    Import-RemoteAgentCore
    Ensure-AutoRunnerTaskFolder -TaskPath $script:AgentTaskPath
    $scriptPath = Join-Path $PSScriptRoot 'AutoRunner.RemoteAgent.ps1'
    $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $action = New-ScheduledTaskAction -Execute $powershell -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $scriptPath + '" -Run')
    $trigger = New-ScheduledTaskTrigger -AtStartup; $trigger.Delay = 'PT45S'
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -RestartCount 10 -RestartInterval (New-TimeSpan -Minutes 1)
    Register-ScheduledTask -TaskName $script:AgentTaskName -TaskPath $script:AgentTaskPath -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
    Start-ScheduledTask -TaskName $script:AgentTaskName -TaskPath $script:AgentTaskPath -ErrorAction Stop
}

function Uninstall-RemoteAgentTask {
    Unregister-ScheduledTask -TaskName $script:AgentTaskName -TaskPath $script:AgentTaskPath -Confirm:$false -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $script:AgentRegistry) { Remove-Item $script:AgentRegistry -Recurse -Force -ErrorAction SilentlyContinue }
    foreach ($path in @((Get-RemoteAgentConfigPath), (Get-RemoteAgentCommandCachePath))) { if (Test-Path -LiteralPath $path -PathType Leaf) { Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue } }
}

function Start-AgentJobExecution($Command) {
    Import-RemoteAgentCore
    $inventory = Get-RemoteAgentInventory
    if (-not $inventory.sqlBackup.present) { throw 'SQLBackupAndFTP não encontrado.' }
    $cli = Join-Path ([string]$inventory.sqlBackup.installPath) 'SqlBak.Job.Cli.exe'
    if (-not (Test-Path -LiteralPath $cli -PathType Leaf)) { throw 'SqlBak.Job.Cli.exe não encontrado.' }
    $payload = $Command.payload.payload
    $jobName = [string]$payload.jobName
    if ([string]::IsNullOrWhiteSpace($jobName)) { throw 'Nome do job ausente no comando.' }
    $backupType = [string]$payload.backupType
    if ([string]::IsNullOrWhiteSpace($backupType)) { $backupType = 'Default' }
    if ($backupType -notin @('Default', 'Full', 'FullCopy', 'Diff', 'TranLog', 'TranLogCopy')) { throw 'Tipo de backup inválido.' }
    return Start-Job -ScriptBlock {
        param($module, $cliPath, $name, $bt)
        Import-Module $module -Force -DisableNameChecking
        Invoke-SqlBakJobCli -CliPath $cliPath -JobName $name -BackupType $bt
    } -ArgumentList (Get-RemoteAgentCoreModule), $cli, $jobName, $backupType
}

function Complete-RunningAgentJobs($Socket, $Running) {
    foreach ($key in @($Running.Keys)) {
        $entry = $Running[$key]
        if ($entry.Job.State -notin @('Completed', 'Failed', 'Stopped')) { continue }
        $result = $null; $errorText = $null
        try { $result = Receive-Job $entry.Job -ErrorAction Stop | Select-Object -Last 1 } catch { $errorText = $_.Exception.Message }
        $status = 'failed'
        if ($entry.Job.State -eq 'Completed' -and $result -and [int]$result.ExitCode -eq 0) { $status = 'succeeded' }
        elseif ($entry.Job.State -eq 'Stopped') { $status = 'cancelled' }
        $completed = Get-Date
        $summary = if ($errorText) { $errorText } elseif ($result) { (@($result.Output) -join "`n") } else { $status }
        $executionPayload = [ordered]@{
            commandId = $key; executionId = $entry.ExecutionId; jobId = $entry.JobId; status = $status
            completedAt = $completed.ToUniversalTime().ToString('o'); durationSeconds = [math]::Round(($completed - $entry.Started).TotalSeconds, 2)
            exitCode = $(if ($result) { [int]$result.ExitCode } else { $null }); summary = $summary; cliOutput = $(if ($result) { @($result.Output) -join "`n" } else { '' })
        }
        $completedPayload = [ordered]@{
            commandId = $key; status = $status; success = ($status -eq 'succeeded')
            result = @{ executionId = $entry.ExecutionId; exitCode = $executionPayload.exitCode }
            errorCode = $(if ($status -eq 'succeeded') { $null } elseif ($status -eq 'cancelled') { 'COMMAND_CANCELLED' } else { 'SQLBAK_JOB_FAILED' })
            errorSummary = $(if ($status -eq 'succeeded') { $null } else { $summary })
        }
        Send-AgentEnvelope $Socket (New-AgentEnvelope 'execution.completed' $executionPayload $key)
        Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.completed' $completedPayload $key)
        Save-CachedAgentCommand -CommandId $key -Type 'executeJob' -CompletedPayload $completedPayload -ExecutionPayload $executionPayload
        Remove-Job $entry.Job -Force -ErrorAction SilentlyContinue
        $Running.Remove($key)
    }
}

function Resolve-AgentSqlBakInstall {
    Import-RemoteAgentCore
    $all = @(Find-SqlBackupAndFTPInstallations -Quick)
    if ($all.Count -eq 0) { $all = @(Find-SqlBackupAndFTPInstallations -DeepSearch) }
    if ($all.Count -eq 0) { throw 'SQLBackupAndFTP não encontrado.' }
    $install = $all[0]
    if (-not $install.CliPath -or -not (Test-Path -LiteralPath ([string]$install.CliPath) -PathType Leaf)) {
        throw 'SqlBak.Job.Cli.exe não encontrado.'
    }
    return $install
}

function Resolve-AgentNativeJobId($Install, $Payload) {
    $rawId = [string](Get-AutoRunnerPropertyValue -InputObject $Payload -Name 'nativeJobId' -Default '')
    $parsedId = 0
    if ([int]::TryParse($rawId, [ref]$parsedId) -and $parsedId -gt 0) { return $parsedId }
    $jobName = [string](Get-AutoRunnerPropertyValue -InputObject $Payload -Name 'jobName' -Default '')
    if (-not [string]::IsNullOrWhiteSpace($jobName)) {
        $discovery = Get-SqlBakJobs -InstallInfo $Install
        foreach ($job in @($discovery.Jobs)) {
            if ([string]$job.Name -ceq $jobName -and $job.Id) {
                $idVal = 0
                if ([int]::TryParse([string]$job.Id, [ref]$idVal) -and $idVal -gt 0) { return $idVal }
            }
        }
    }
    throw 'Identificador nativo do job (nativeJobId) não localizado.'
}

function Process-AgentCommand($Socket, $Message, $Running) {
    $cmd = $Message.payload; $commandId = [string]$cmd.commandId
    if ([string]::IsNullOrWhiteSpace($commandId)) { return }
    if ($Running.ContainsKey($commandId)) {
        Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.accepted' @{ commandId = $commandId } $commandId)
        Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.progress' @{ commandId = $commandId; progress = $null; state = 'running' } $commandId)
        return
    }
    $cached = Get-CachedAgentCommand $commandId
    if ($cached) { [void](Replay-CachedAgentCommand $Socket $cached); return }
    try {
        switch ([string]$Message.type) {
            'command.executeJob' {
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.accepted' @{ commandId = $commandId } $commandId)
                $execId = [Guid]::NewGuid().ToString()
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'execution.started' @{ commandId = $commandId; executionId = $execId; jobId = $cmd.jobId; backupType = $cmd.payload.backupType; startedAt = (Get-Date).ToUniversalTime().ToString('o') } $commandId)
                $job = Start-AgentJobExecution $Message
                $Running[$commandId] = [pscustomobject]@{ Job = $job; ExecutionId = $execId; JobId = $cmd.jobId; Started = Get-Date }
            }
            'command.refreshInventory' {
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.accepted' @{ commandId = $commandId } $commandId)
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'inventory.snapshot' (Get-RemoteAgentInventory) $commandId)
                $done = [ordered]@{ commandId = $commandId; status = 'succeeded'; success = $true; result = @{ refreshed = $true } }
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.completed' $done $commandId)
                Save-CachedAgentCommand $commandId 'refreshInventory' $done
            }
            'command.getJobConfig' {
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.accepted' @{ commandId = $commandId } $commandId)
                $install = Resolve-AgentSqlBakInstall
                $nativeJobId = Resolve-AgentNativeJobId $install $cmd.payload
                $cfg = Get-SqlBakJobConfigExport -CliPath ([string]$install.CliPath) -JobId $nativeJobId
                $done = [ordered]@{
                    commandId = $commandId; status = 'succeeded'; success = $true
                    result = @{ jobId = $cmd.jobId; nativeJobId = $nativeJobId; config = $cfg }
                }
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.completed' $done $commandId)
                Save-CachedAgentCommand $commandId 'getJobConfig' $done
            }
            'command.createJob' {
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.accepted' @{ commandId = $commandId } $commandId)
                $install = Resolve-AgentSqlBakInstall
                $spec = Get-AutoRunnerPropertyValue -InputObject $cmd.payload -Name 'spec' -Default $cmd.payload
                if ($null -eq $spec) { throw 'Especificação do job ausente.' }
                $saved = Save-SqlBakJobConfig -CliPath ([string]$install.CliPath) -Config $spec
                try { Send-AgentEnvelope $Socket (New-AgentEnvelope 'inventory.snapshot' (Get-RemoteAgentInventory) $commandId) } catch {}
                $done = [ordered]@{
                    commandId = $commandId; status = 'succeeded'; success = $true
                    result = @{ created = $true; jobName = $saved.JobName; output = $saved.Output }
                }
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.completed' $done $commandId)
                Save-CachedAgentCommand $commandId 'createJob' $done
            }
            'command.updateJob' {
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.accepted' @{ commandId = $commandId } $commandId)
                $install = Resolve-AgentSqlBakInstall
                $nativeJobId = Resolve-AgentNativeJobId $install $cmd.payload
                $spec = Get-AutoRunnerPropertyValue -InputObject $cmd.payload -Name 'spec' -Default $cmd.payload
                if ($null -eq $spec) { throw 'Especificação do job ausente.' }
                $saved = Save-SqlBakJobConfig -CliPath ([string]$install.CliPath) -Config $spec -ExistingJobId $nativeJobId
                try { Send-AgentEnvelope $Socket (New-AgentEnvelope 'inventory.snapshot' (Get-RemoteAgentInventory) $commandId) } catch {}
                $done = [ordered]@{
                    commandId = $commandId; status = 'succeeded'; success = $true
                    result = @{ updated = $true; nativeJobId = $nativeJobId; jobName = $saved.JobName; output = $saved.Output }
                }
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.completed' $done $commandId)
                Save-CachedAgentCommand $commandId 'updateJob' $done
            }
            'command.deleteJob' {
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.accepted' @{ commandId = $commandId } $commandId)
                $install = Resolve-AgentSqlBakInstall
                $nativeJobId = Resolve-AgentNativeJobId $install $cmd.payload
                $removed = Remove-SqlBakJob -CliPath ([string]$install.CliPath) -JobId $nativeJobId
                try { Send-AgentEnvelope $Socket (New-AgentEnvelope 'inventory.snapshot' (Get-RemoteAgentInventory) $commandId) } catch {}
                $done = [ordered]@{
                    commandId = $commandId; status = 'succeeded'; success = $true
                    result = @{ deleted = $true; nativeJobId = $nativeJobId; output = $removed.Output }
                }
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.completed' $done $commandId)
                Save-CachedAgentCommand $commandId 'deleteJob' $done
            }
            'command.getJobLogs' {
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.accepted' @{ commandId = $commandId } $commandId)
                $install = Resolve-AgentSqlBakInstall
                $nativeJobId = Resolve-AgentNativeJobId $install $cmd.payload
                $reqRuns = [int](Get-AutoRunnerPropertyValue -InputObject $cmd.payload -Name 'limitRuns' -Default 15)
                $reqLogs = [int](Get-AutoRunnerPropertyValue -InputObject $cmd.payload -Name 'limitLogEntriesPerRun' -Default 100)
                if ($reqRuns -le 0) { $reqRuns = 15 }
                if ($reqLogs -le 0) { $reqLogs = 100 }
                $done = $null
                foreach ($capRuns in @($reqRuns, [Math]::Min($reqRuns, 5), [Math]::Min($reqRuns, 2), 1)) {
                    $logs = Get-SqlBakJobNativeLogs -InstallDir ([string]$install.InstallDir) -JobId $nativeJobId -LimitRuns $capRuns -LimitLogEntriesPerRun $reqLogs
                    $candidate = [ordered]@{
                        commandId = $commandId; status = 'succeeded'; success = $true
                        result = @{ jobId = $cmd.jobId; nativeJobId = $nativeJobId; nativeLogs = $logs }
                    }
                    $envPreview = New-AgentEnvelope 'command.completed' $candidate $commandId
                    $byteLen = [Text.Encoding]::UTF8.GetByteCount(($envPreview | ConvertTo-Json -Depth 15 -Compress))
                    $done = $candidate
                    if ($byteLen -le ($script:MaxMessageBytes - 16384)) { break }
                }
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.completed' $done $commandId)
                Save-CachedAgentCommand $commandId 'getJobLogs' $done
            }
            'command.collectDiagnostics' {
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.accepted' @{ commandId = $commandId } $commandId)
                $diag = Export-AutoRunnerDiagnostics -DestinationDirectory (Get-RemoteAgentRoot -Create)
                $summary = @{ path = [IO.Path]::GetFileName($diag); size = (Get-Item $diag).Length; note = 'Arquivo permanece local nesta RC; resumo enviado ao Control Plane.' }
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'diagnostic.completed' @{ commandId = $commandId; summary = $summary; payload = @{} } $commandId)
                $done = [ordered]@{ commandId = $commandId; status = 'succeeded'; success = $true; result = $summary }
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.completed' $done $commandId)
                Save-CachedAgentCommand $commandId 'collectDiagnostics' $done
            }
            'command.cancel' {
                $target = [string]$cmd.payload.targetCommandId
                if ($Running.ContainsKey($target)) {
                    Stop-Job $Running[$target].Job -ErrorAction SilentlyContinue
                    $done = [ordered]@{ commandId = $commandId; status = 'succeeded'; success = $true; result = @{ cancelled = $target } }
                } else {
                    $done = [ordered]@{ commandId = $commandId; status = 'failed'; success = $false; errorCode = 'TARGET_NOT_RUNNING'; errorSummary = 'Comando alvo não está em execução.' }
                }
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.completed' $done $commandId)
                Save-CachedAgentCommand $commandId 'cancel' $done
            }
            'command.updateAgent' {
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.rejected' @{ commandId = $commandId; errorCode = 'CAPABILITY_DISABLED'; errorSummary = 'Atualização remota do agente está desabilitada nesta RC.' } $commandId)
            }
            default {
                Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.rejected' @{ commandId = $commandId; errorCode = 'UNSUPPORTED_COMMAND'; errorSummary = 'Comando não suportado.' } $commandId)
            }
        }
    } catch {
        $done = [ordered]@{ commandId = $commandId; status = 'failed'; success = $false; errorCode = 'AGENT_COMMAND_ERROR'; errorSummary = $_.Exception.Message }
        Send-AgentEnvelope $Socket (New-AgentEnvelope 'command.completed' $done $commandId)
        Save-CachedAgentCommand $commandId 'error' $done
    }
}

function Start-RemoteAgentLoop {
    [CmdletBinding()] param()
    Import-RemoteAgentCore
    $identity = Get-RemoteAgentIdentity
    if (-not $identity) { throw 'Agente ainda não matriculado. Execute -Enroll primeiro.' }
    if ($identity.BaseUrl -cne (Get-AutoRunnerControlPlaneUrl)) { throw 'Faça uma nova matrícula na Central oficial antes de iniciar o agente.' }
    $uri = [uri](Get-RemoteAgentWebSocketUrl)
    $backoff = 2
    $running = @{}
    while ($true) {
        $socket = $null
        $receiveState = $null
        try {
            $socket = New-Object Net.WebSockets.ClientWebSocket
            $socket.Options.SetRequestHeader('Authorization', ('Agent ' + $identity.AgentId + '.' + $identity.Secret))
            $socket.Options.KeepAliveInterval = [TimeSpan]::FromSeconds(20)
            $dial = [Threading.CancellationTokenSource]::new([TimeSpan]::FromSeconds(20))
            try { $socket.ConnectAsync($uri, $dial.Token).GetAwaiter().GetResult() }
            finally { $dial.Dispose() }
            $receiveState = New-AgentReceiveState
            $welcome = Receive-AgentEnvelope $socket $receiveState 20000
            if (!$welcome -or $welcome.type -ne 'welcome') { throw 'A Central não confirmou a abertura da conexão.' }
            try { Save-RemoteAgentLinkDetails $identity $welcome.payload } catch {}
            $backoff = 2
            Send-AgentEnvelope $socket (New-AgentEnvelope 'hello' ([ordered]@{ version = (Get-AutoRunnerDisplayVersion).Replace(' ', '-'); channel = Get-AutoRunnerReleaseChannel; capabilities = Get-AgentCapabilities }))
            try { Send-AgentEnvelope $socket (New-AgentEnvelope 'inventory.snapshot' (Get-RemoteAgentInventory)) } catch {}
            $lastHeartbeat = Get-Date
            $lastResponse = $lastHeartbeat
            while ($socket.State -eq [Net.WebSockets.WebSocketState]::Open) {
                if (((Get-Date) - $lastHeartbeat).TotalSeconds -ge 25) {
                    Send-AgentEnvelope $socket (New-AgentEnvelope 'heartbeat' ([ordered]@{ uptimeSeconds = [Environment]::TickCount / 1000 }))
                    $lastHeartbeat = Get-Date
                }
                Complete-RunningAgentJobs -Socket $socket -Running $running
                $msg = Receive-AgentEnvelope $socket $receiveState 750
                if ($msg) {
                    $lastResponse = Get-Date
                    if ($msg.type -eq 'welcome') { try { Save-RemoteAgentLinkDetails $identity $msg.payload } catch {} }
                    elseif (([string]$msg.type).StartsWith('command.')) { Process-AgentCommand -Socket $socket -Message $msg -Running $running }
                }
                if (((Get-Date) - $lastResponse).TotalSeconds -gt 90) { throw 'A Central deixou de confirmar a conexão.' }
            }
        } catch {
            Start-Sleep -Seconds ($backoff + (Get-Random -Minimum 0 -Maximum 3))
            $backoff = [Math]::Min(60, $backoff * 2)
        } finally {
            if ($socket) { try { $socket.Dispose() } catch {} }
            if ($receiveState) { $receiveState.Stream.Dispose() }
        }
    }
}

Export-ModuleMember -Function *
