#Requires -Version 5.1
[CmdletBinding()]
param(
    [string]$ApplicationRoot = (Split-Path -Parent (Split-Path -Parent $PSCommandPath)),
    [string]$SupportDir = (Join-Path $env:ProgramData 'SQLBackupAndFTPAuto'),
    [string]$TaskName = 'SQLBackupAndFTP AutoRunner',
    [string]$TaskPath = '\SQLBackupAndFTPAuto\',
    [ValidateSet('Cleanup','ProtectAcl')][string]$Action = 'Cleanup',
    [switch]$PreserveData
)
Set-StrictMode -Version 2.0
$ErrorActionPreference='Stop'
$module=Join-Path $ApplicationRoot 'modules\AutoRunner.Core.psm1'
if(-not(Test-Path -LiteralPath $module -PathType Leaf)){throw 'Módulo do AutoRunner ausente durante a remoção MSI.'}
Import-Module $module -Force -DisableNameChecking
if(-not(Test-AutoRunnerAdministrator)){throw 'A limpeza MSI exige privilégios administrativos.'}

if($Action -eq 'ProtectAcl'){
    if([string]::IsNullOrWhiteSpace($ApplicationRoot) -or -not(Test-Path -LiteralPath $ApplicationRoot -PathType Container)){
        throw "Pasta da aplicação inválida para proteção de ACL: $ApplicationRoot"
    }
    $appFull=[IO.Path]::GetFullPath($ApplicationRoot).TrimEnd('\')
    $appVol=[IO.Path]::GetPathRoot($appFull)
    if($appVol -and (Test-AutoRunnerPathHasReparsePoint -Path $appFull -StopAtPath $appVol)){
        throw 'Pasta da aplicação ou ancestral contém junction ou link simbólico; ACL MSI recusada.'
    }
    if(Test-AutoRunnerTreeHasReparsePoint -Path $appFull){
        throw 'Pasta da aplicação contém junction ou link simbólico; ACL MSI recusada.'
    }
    [void](Set-AutoRunnerProductFullControlAcl -Path $appFull)
    $launcher=Join-Path $appFull 'SQLBackupAndFTP-AutoRunner.exe'
    if(Test-Path -LiteralPath $launcher -PathType Leaf){
        $executionSecurity=Test-AutoRunnerExecutionPathSecurity -ExecutablePath $launcher -AllowProductFullControlPolicy
        if(-not $executionSecurity.IsSafe){
            throw ('Caminho MSI não atende a política de segurança 3.0.1: '+($executionSecurity.Issues -join '; '))
        }
    }
    exit 0
}

function Wait-AutoRunnerProcessesExit {
    param([string[]]$PathNeedles,[int]$TimeoutMilliseconds=5000)
    $deadline=[DateTime]::UtcNow.AddMilliseconds($TimeoutMilliseconds)
    while($true){
        $rows=$null
        try{$rows=@(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop)}
        catch{try{$rows=@(Get-WmiObject -Class Win32_Process -ErrorAction Stop)}catch{$rows=@()}}
        $active=@($rows|Where-Object{
            $procId=[int]$_.ProcessId
            if($procId -le 0 -or $procId -eq $PID){return $false}
            $exe=[string]$_.ExecutablePath
            $cmd=[string]$_.CommandLine
            if($cmd.IndexOf('Msi-Cleanup.ps1',[StringComparison]::OrdinalIgnoreCase) -ge 0){return $false}
            if($exe.IndexOf('SQLBackupAndFTP-AutoRunner-MsiBridge.exe',[StringComparison]::OrdinalIgnoreCase) -ge 0){return $false}
            foreach($needle in $PathNeedles){
                if([string]::IsNullOrWhiteSpace($needle)){continue}
                if($exe.IndexOf($needle,[StringComparison]::OrdinalIgnoreCase) -ge 0 -or $cmd.IndexOf($needle,[StringComparison]::OrdinalIgnoreCase) -ge 0){return $true}
            }
            return $false
        })
        if($active.Count -eq 0){return}
        if([DateTime]::UtcNow -ge $deadline){
            foreach($proc in $active){
                try{Stop-Process -Id ([int]$proc.ProcessId) -Force -ErrorAction SilentlyContinue}catch{}
            }
            Start-Sleep -Milliseconds 300
            return
        }
        Start-Sleep -Milliseconds 250
    }
}

$remoteAgentTaskName='SQLBackupAndFTP AutoRunner Remote Agent'
$remoteAgentTaskPath='\Alpha Software\'
$remoteAgentTask=$null
try{$remoteAgentTask=Get-ScheduledTask -TaskName $remoteAgentTaskName -TaskPath $remoteAgentTaskPath -ErrorAction SilentlyContinue}catch{}
if($null -ne $remoteAgentTask){
    try{Stop-ScheduledTask -TaskName $remoteAgentTaskName -TaskPath $remoteAgentTaskPath -ErrorAction SilentlyContinue}catch{}
    try{Unregister-ScheduledTask -TaskName $remoteAgentTaskName -TaskPath $remoteAgentTaskPath -Confirm:$false -ErrorAction SilentlyContinue}catch{}
}
$remoteAgentRegistry='HKLM:\SOFTWARE\Alpha Software\SQLBackupAndFTP AutoRunner\RemoteAgent'
if(Test-Path -LiteralPath $remoteAgentRegistry){
    Remove-Item -LiteralPath $remoteAgentRegistry -Recurse -Force -ErrorAction SilentlyContinue
}
try{
    $scheduler=New-Object -ComObject 'Schedule.Service'
    $scheduler.Connect()
    $rootFolder=$scheduler.GetFolder('\')
    $alphaFolder=$rootFolder.GetFolder('Alpha Software')
    if($alphaFolder.GetTasks(0).Count -eq 0 -and $alphaFolder.GetFolders(0).Count -eq 0){
        $rootFolder.DeleteFolder('Alpha Software',0)
    }
}catch{}

Remove-AutoRunnerIntegration -TaskName $TaskName -TaskPath $TaskPath
Wait-AutoRunnerProcessesExit -PathNeedles @($ApplicationRoot,$SupportDir) -TimeoutMilliseconds 5000

if(-not $PreserveData -and (Test-Path -LiteralPath $SupportDir)){
    if(-not(Test-AutoRunnerSupportPath -Path $SupportDir)){throw 'Diretório de suporte inválido; limpeza MSI recusada.'}
    if(Test-AutoRunnerTreeHasReparsePoint -Path $SupportDir){throw 'Diretório de suporte contém junction ou link simbólico; limpeza MSI recusada.'}
    $supportAcl=Get-Acl -LiteralPath $SupportDir -ErrorAction Stop
    $ownerSid=$supportAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value
    if($ownerSid -notin @('S-1-5-32-544','S-1-5-18')){
        throw "Propriedade inesperada no diretório de suporte ($ownerSid); limpeza MSI recusada."
    }
    Remove-AutoRunnerTreeNoFollow -Path $SupportDir
}
exit 0
