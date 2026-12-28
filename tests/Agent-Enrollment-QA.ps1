#Requires -Version 5.1
#Requires -RunAsAdministrator
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$module = Import-Module (Join-Path $root 'agent\remote-control\AutoRunner.RemoteAgent.psm1') -PassThru -Force -DisableNameChecking
$fixture = 'AutoRunner-Enrollment-QA-' + [Guid]::NewGuid().ToString('N')
$registry = Join-Path 'HKLM:\SOFTWARE' $fixture
$programData = $env:ProgramData
$env:ProgramData = Join-Path $env:TEMP $fixture

try {
    & $module {
        param([string]$Registry)
        $script:AgentRegistry = $Registry
        $script:EnrollmentRequests = @()
        $script:AgentIdFixture = [Guid]::NewGuid().ToString()
        $script:MachineIdFixture = [Guid]::NewGuid().ToString()

        Set-Item -Path Function:script:Ensure-AutoRunnerTaskFolder -Value { param($TaskPath) }
        Set-Item -Path Function:script:Invoke-RestMethod -Value {
            param([switch]$UseBasicParsing, $Method, $Uri, $MaximumRedirection, $TimeoutSec, $ContentType, $Body)
            if ($Uri -cne 'https://autorunner-sql.vercel.app/api/v1/agent/enroll') { throw 'Unexpected enrollment URL' }
            $script:EnrollmentRequests += [Text.Encoding]::UTF8.GetString($Body)
            if ($script:EnrollmentRequests.Count -eq 1) { throw [System.Net.WebException]::new('Simulated loss of the first enrollment response') }
            [pscustomobject]@{
                agentId = $script:AgentIdFixture
                machineId = $script:MachineIdFixture
                clientName = 'Fixture Client'
                organizationName = 'Fixture Organization'
                wsUrl = 'wss://autorunner-sql.vercel.app/ws/agent'
                secret = 'synthetic-agent-secret-for-qafixture'
            }
        }

        $token = 'arenr_synthetic-enrollment-token-for-qafixture'
        $identity = Invoke-AgentEnrollment -Token $token
        if ($script:EnrollmentRequests.Count -ne 2 -or $script:EnrollmentRequests[0] -cne $script:EnrollmentRequests[1]) {
            throw 'A lost response must retry with identical enrollment data'
        }
        $submitted = $script:EnrollmentRequests[0] | ConvertFrom-Json
        if ([Guid]$submitted.installId -ne [Guid](Get-OrCreateRemoteInstallId) -or
            [Guid]$submitted.requestId -ne [Guid](Get-OrCreateRemoteRegistryId 'EnrollmentRequestId')) {
            throw 'Enrollment identifiers must survive a subsequent read'
        }
        $saved = Get-RemoteAgentIdentity
        if ($saved.AgentId -cne $identity.AgentId -or $saved.Secret -cne $identity.Secret) { throw 'DPAPI identity could not be restored' }
        $config = Read-AutoRunnerJson -Path (Get-RemoteAgentConfigPath)
        if ($config.clientName -cne 'Fixture Client' -or $config.organizationName -cne 'Fixture Organization') { throw 'Enrollment link details not saved' }
        # Uma matrícula feita na 3.6.1 (domínio aposentado) continua válida sem nova matrícula.
        New-ItemProperty -Path $script:AgentRegistry -Name 'BaseUrl' -Value 'https://alpha-autorunner.vercel.app' -Force | Out-Null
        New-ItemProperty -Path $script:AgentRegistry -Name 'WsUrl' -Value 'wss://alpha-autorunner.vercel.app/ws/agent' -Force | Out-Null
        $migrated = Get-RemoteAgentIdentity
        if ($migrated.BaseUrl -cne (Get-AutoRunnerControlPlaneUrl) -or $migrated.WsUrl -cne 'wss://autorunner-sql.vercel.app/ws/agent' -or
            $migrated.AgentId -cne $saved.AgentId -or $migrated.Secret -cne $saved.Secret) { throw 'A retired Central domain must resolve to the current one' }
        $json = Get-Content -Raw -LiteralPath (Get-RemoteAgentConfigPath)
        if ($json.Contains($token) -or $json.Contains($saved.Secret)) { throw 'Enrollment credentials leaked into agent.json' }
        Save-RemoteAgentLinkDetails $saved ([pscustomobject]@{ clientName = 'Renamed Client'; organizationName = 'Renamed Organization' })
        $updated = Read-AutoRunnerJson -Path (Get-RemoteAgentConfigPath)
        if ($updated.clientName -cne 'Renamed Client' -or $updated.organizationName -cne 'Renamed Organization' -or
            $updated.enrolledAt -cne $config.enrolledAt) { throw 'Link details did not refresh' }
    } $registry
    Write-Host 'PASS: Windows registry, DPAPI, retry and linked client/organization.'
} finally {
    if (Test-Path -LiteralPath $registry) { Remove-Item -LiteralPath $registry -Force }
    $agentPath = Join-Path $env:ProgramData 'SQLBackupAndFTPAuto\remote-agent'
    foreach ($path in @((Join-Path $agentPath 'agent.json'), $agentPath, (Split-Path -Parent $agentPath), $env:ProgramData)) {
        if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force }
    }
    $env:ProgramData = $programData
}
