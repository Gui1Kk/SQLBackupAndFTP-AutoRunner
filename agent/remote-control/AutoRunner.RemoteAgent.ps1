#Requires -Version 5.1
[CmdletBinding(DefaultParameterSetName='Run')]
param(
 [Parameter(ParameterSetName='Run')][switch]$Run,
 [Parameter(ParameterSetName='Enroll',Mandatory=$true)][switch]$Enroll,
 [Parameter(ParameterSetName='Enroll',Mandatory=$true)][string]$Token,
 [Parameter(ParameterSetName='EnrollFile',Mandatory=$true)][string]$EnrollmentRequestPath,
 [Parameter(ParameterSetName='EnrollFile',Mandatory=$true)][ValidatePattern('^[A-Fa-f0-9]{64}$')][string]$EnrollmentRequestSha256,
 [Parameter(ParameterSetName='Install')][switch]$InstallTask,
 [Parameter(ParameterSetName='Uninstall')][switch]$UninstallTask,
 [Parameter(ParameterSetName='Inventory')][switch]$Inventory
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version 2.0
function Read-EnrollmentRequestPinned {
    param([string]$Path,[string]$ExpectedSha256)
    $full=[IO.Path]::GetFullPath($Path)
    if(-not(Test-Path -LiteralPath $full -PathType Leaf)){throw 'Arquivo de enrollment não encontrado.'}
    $item=Get-Item -LiteralPath $full -Force
    if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'Arquivo de enrollment não pode ser reparse point.'}
    $bytes=[IO.File]::ReadAllBytes($full)
    $sha=[Security.Cryptography.SHA256]::Create()
    try{$actual=([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-','')}finally{$sha.Dispose()}
    if($actual.ToUpperInvariant() -cne $ExpectedSha256.ToUpperInvariant()){throw 'SHA-256 da solicitação de enrollment divergente.'}
    $text=[Text.Encoding]::UTF8.GetString($bytes)
    try{return ($text|ConvertFrom-Json -ErrorAction Stop)}catch{throw 'Solicitação de enrollment inválida.'}
}

$mode=$PSCmdlet.ParameterSetName
$corePath=Join-Path $PSScriptRoot '..\..\modules\AutoRunner.Core.psm1'
$modulePath=Join-Path $PSScriptRoot 'AutoRunner.RemoteAgent.psm1'
if($mode -in @('Enroll','EnrollFile','Install')){
    try {
        Import-Module $corePath -Force -DisableNameChecking
        Import-Module $modulePath -Force -DisableNameChecking
        if($mode -eq 'Enroll'){
            Write-Warning 'O parâmetro -Token está obsoleto por expor o token na linha de comando. Prefira -EnrollmentRequestPath com -EnrollmentRequestSha256.'
        }
        if($mode -eq 'EnrollFile'){
            $request=Read-EnrollmentRequestPinned -Path $EnrollmentRequestPath -ExpectedSha256 $EnrollmentRequestSha256
            $Token=[string](Get-AutoRunnerPropertyValue -InputObject $request -Name 'Token')
        }
        if($mode -ne 'Install'){
            if([string]::IsNullOrWhiteSpace($Token)){Write-Warning (Get-AutoRunnerEnrollmentErrorMessage 20);exit 20}
            $identity=Invoke-AgentEnrollment -Token $Token
            Clear-RemoteAgentEnrollmentRequestId
        }
    } catch {
        $failureCode=$_.Exception.Data['AutoRunnerEnrollmentCode']
        if(!$failureCode){$failureCode=26}
        if(Get-Command Get-AutoRunnerEnrollmentErrorMessage -ErrorAction SilentlyContinue){
            Write-Warning (Get-AutoRunnerEnrollmentErrorMessage $failureCode)
        }
        exit $failureCode
    }
    try { Install-RemoteAgentTask } catch {
        $taskCode=$_.Exception.Data['AutoRunnerEnrollmentCode']
        if(!$taskCode){$taskCode=25}
        Write-Warning (Get-AutoRunnerEnrollmentErrorMessage $taskCode)
        exit $taskCode
    }
    if($mode -eq 'Install'){Write-Host 'Tarefa do Remote Agent instalada.'}
    else{$identity|Select-Object AgentId,MachineId,BaseUrl,WsUrl}
    exit 0
}

Import-Module $corePath -Force -DisableNameChecking
Import-Module $modulePath -Force -DisableNameChecking
switch($mode){
 'Uninstall'{Uninstall-RemoteAgentTask;Write-Host 'Remote Agent removido.'}
 'Inventory'{Get-RemoteAgentInventory|ConvertTo-Json -Depth 12}
 default{Start-RemoteAgentLoop}
}
