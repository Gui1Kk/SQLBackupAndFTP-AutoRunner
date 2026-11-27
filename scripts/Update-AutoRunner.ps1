#Requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$Tag,
    [switch]$NoLaunchAfterUpdate,
    [switch]$Silent,
    [switch]$Force,
    [switch]$RelaunchGuiIfRunning,
    [string]$SupportDir = (Join-Path $env:ProgramData 'SQLBackupAndFTPAuto')
)
Set-StrictMode -Version 2.0
$ErrorActionPreference='Stop'
$root=Split-Path -Parent (Split-Path -Parent $PSCommandPath)
$module=Join-Path $root 'modules\AutoRunner.Core.psm1'
Import-Module $module -Force -DisableNameChecking
if(-not(Test-AutoRunnerAdministrator)){throw 'A atualização exige privilégios de administrador.'}
try{[IO.Directory]::SetCurrentDirectory($env:ProgramFiles)}catch{}

function Write-UpdaterLog {
    param([string]$Message,[ValidateSet('TRACE','INFO','WARN','ERROR','SUCCESS')][string]$Level='INFO')
    $logPath=if(Test-Path -LiteralPath $SupportDir -PathType Container){Join-Path $SupportDir 'logs\autoupdate.log'}else{Join-Path $env:TEMP 'SQLBackupAndFTPAuto\autoupdate.log'}
    try{Write-AutoRunnerLog -Path $logPath -Message $Message -Level $Level -Component 'Updater' -NoConsole:$Silent}catch{}
}

if(-not $Force -and (Test-AutoRunnerBackupJobActive -SupportDir $SupportDir)){
    Write-UpdaterLog 'Backup ativo em execução; atualização silenciosa adiada.' 'INFO'
    exit 0
}

$descriptor=ConvertTo-AutoRunnerReleaseDescriptor -Tag $Tag
if(-not $descriptor){throw "Tag de atualização inválida: $Tag"}
$current=Get-AutoRunnerCurrentReleaseDescriptor
if((Compare-AutoRunnerReleaseDescriptor -Left $descriptor -Right $current) -le 0){throw "A versão solicitada ($($descriptor.Display)) não é mais nova que a versão instalada ($($current.Display))."}

$repo=Get-AutoRunnerRepository
$escaped=[Uri]::EscapeDataString($Tag)
$api='https://api.github.com/repos/'+$repo+'/releases/tags/'+$escaped
$headers=@{'User-Agent'=('SQLBackupAndFTP-AutoRunner-Updater/'+(Get-AutoRunnerVersion));'Accept'='application/vnd.github+json'}
try{[Net.ServicePointManager]::SecurityProtocol=[Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12}catch{}
$release=Invoke-RestMethod -Uri $api -Headers $headers -Method Get -TimeoutSec 12 -ErrorAction Stop
if([bool](Get-AutoRunnerPropertyValue -InputObject $release -Name 'draft' -Default $false)){throw 'A release solicitada ainda está em rascunho.'}
if(([string](Get-AutoRunnerPropertyValue -InputObject $release -Name 'tag_name' -Default '')) -ine $Tag){throw 'A API do GitHub retornou uma tag diferente da solicitada.'}
$assets=@(Get-AutoRunnerPropertyValue -InputObject $release -Name 'assets' -Default @())
$label=$Tag;if($label.StartsWith('v',[StringComparison]::OrdinalIgnoreCase)){$label=$label.Substring(1)}
$appReg=Get-AutoRunnerApplicationRegistration
$isMsiInstall=($appReg.IsRegistered -and $appReg.InstallTechnology -eq 'MSI')
$setupName=if($isMsiInstall){'SQLBackupAndFTP-AutoRunner-v'+$label+'-x64.msi'}else{'SQLBackupAndFTP-AutoRunner-Setup-v'+$label+'.exe'}
$setupAsset=$assets|Where-Object{[string](Get-AutoRunnerPropertyValue -InputObject $_ -Name 'name' -Default '') -ieq $setupName}|Select-Object -First 1
$sumAsset=$assets|Where-Object{[string](Get-AutoRunnerPropertyValue -InputObject $_ -Name 'name' -Default '') -ieq 'SHA256SUMS.txt'}|Select-Object -First 1
if(-not $setupAsset -or -not $sumAsset){throw "A release não contém o asset '$setupName' e o SHA256SUMS.txt obrigatórios."}
$setupUrl=[string](Get-AutoRunnerPropertyValue -InputObject $setupAsset -Name 'browser_download_url' -Default '')
$sumUrl=[string](Get-AutoRunnerPropertyValue -InputObject $sumAsset -Name 'browser_download_url' -Default '')
foreach($url in @($setupUrl,$sumUrl)){
    $uri=[Uri]$url
    if($uri.Scheme -ne 'https' -or $uri.Host -ine 'github.com' -or -not $uri.AbsolutePath.StartsWith('/'+$repo+'/releases/download/',[StringComparison]::OrdinalIgnoreCase)){throw "URL de asset recusada: $url"}
}

function Test-AllowedAssetHttpsRedirectChain([string]$StartUrl){
    $currentUrl=$StartUrl
    for($hop=0;$hop -lt 6;$hop++){
        $hopUri=[Uri]$currentUrl
        if($hopUri.Scheme -ne 'https'){throw "Redirecionamento não HTTPS recusado: $currentUrl"}
        $hostName=$hopUri.Host.ToLowerInvariant()
        $allowedHost=($hostName -eq 'github.com' -or $hostName -eq 'objects.githubusercontent.com' -or $hostName -eq 'release-assets.githubusercontent.com' -or $hostName -eq 'github-releases.githubusercontent.com' -or $hostName.EndsWith('.githubusercontent.com'))
        if(-not $allowedHost){throw "Host de redirecionamento recusado: $hostName"}
        $req=[System.Net.HttpWebRequest]::Create($hopUri)
        $req.Method='HEAD'
        $req.UserAgent=$headers['User-Agent']
        $req.AllowAutoRedirect=$false
        $req.Timeout=12000
        $location=''
        $status=0
        try{
            $resp=[System.Net.HttpWebResponse]$req.GetResponse()
            try{
                $status=[int]$resp.StatusCode
                $location=[string]$resp.Headers['Location']
            }finally{$resp.Dispose()}
        }catch [System.Net.WebException]{
            $errResp=$_.Exception.Response
            if($errResp){
                try{
                    $status=[int]$errResp.StatusCode
                    $location=[string]$errResp.Headers['Location']
                }finally{$errResp.Dispose()}
            }else{throw}
        }
        if($status -in @(301,302,303,307,308) -and -not [string]::IsNullOrWhiteSpace($location)){
            $nextUri=$null
            if(-not [Uri]::TryCreate($hopUri,$location,[ref]$nextUri)){throw "Destino de redirecionamento inválido: $location"}
            $currentUrl=$nextUri.AbsoluteUri
            continue
        }
        return
    }
    throw "Muitos redirecionamentos ao validar '$StartUrl'."
}

function Test-CodeSigningCertificateChain([Security.Cryptography.X509Certificates.X509Certificate2]$Certificate){
    if($null -eq $Certificate){return $false}
    if($Certificate.NotAfter -le [DateTime]::UtcNow -or $Certificate.NotBefore -gt [DateTime]::UtcNow){return $false}
    $chain=New-Object Security.Cryptography.X509Certificates.X509Chain
    try{
        $chain.ChainPolicy.RevocationMode=[Security.Cryptography.X509Certificates.X509RevocationMode]::Online
        $chain.ChainPolicy.RevocationFlag=[Security.Cryptography.X509Certificates.X509RevocationFlag]::ExcludeRoot
        $chain.ChainPolicy.VerificationFlags=[Security.Cryptography.X509Certificates.X509VerificationFlags]::NoFlag
        [void]$chain.ChainPolicy.ApplicationPolicy.Add((New-Object Security.Cryptography.Oid('1.3.6.1.5.5.7.3.3')))
        return $chain.Build($Certificate)
    }finally{$chain.Dispose()}
}

Test-AllowedAssetHttpsRedirectChain -StartUrl $sumUrl
Test-AllowedAssetHttpsRedirectChain -StartUrl $setupUrl

# A pasta pai também precisa ser protegida contra substituição durante a atualização.
$work=New-AutoRunnerPrivilegedScratchDirectory -Prefix 'AlphaAutoRunner-Update-'
$setupPath=Join-Path $work $setupName
$sumPath=Join-Path $work 'SHA256SUMS.txt'
$launchedDetached=$false
try{
    Invoke-WebRequest -Uri $sumUrl -Headers $headers -UseBasicParsing -TimeoutSec 30 -OutFile $sumPath -ErrorAction Stop
    Invoke-WebRequest -Uri $setupUrl -Headers $headers -UseBasicParsing -TimeoutSec 120 -OutFile $setupPath -ErrorAction Stop
    $expectedHashes=[System.Collections.Generic.List[string]]::new()
    foreach($line in @(Get-Content -LiteralPath $sumPath -Encoding UTF8)){
        if($line -match '^([A-Fa-f0-9]{64})\s+\*?(.+)$' -and $Matches[2].Trim() -ieq $setupName){$expectedHashes.Add($Matches[1].ToUpperInvariant())}
    }
    if($expectedHashes.Count -ne 1){throw "SHA256SUMS.txt não contém exatamente uma entrada para $setupName."}
    $actual=(Get-FileHash -LiteralPath $setupPath -Algorithm SHA256).Hash.ToUpperInvariant()
    if($actual -ne $expectedHashes[0]){throw "Hash SHA-256 divergente para o instalador baixado. Esperado $($expectedHashes[0]); recebido $actual."}

    $currentSetup=Get-AutoRunnerSetupPath
    if($currentSetup -and $currentSetup -match '[\[\]\*\?]'){throw "Caminho do instalador atual contém caractere curinga inválido: $currentSetup"}
    if($setupPath -match '[\[\]\*\?]'){throw "Caminho do instalador baixado contém caractere curinga inválido: $setupPath"}
    $currentSignature=$null;$newSignature=$null
    try{if($currentSetup){$currentSignature=Get-AuthenticodeSignature -FilePath $currentSetup}}catch{}
    if((-not $currentSignature -or $currentSignature.Status -ne 'Valid')){
        $currentLauncher=Get-AutoRunnerLauncherPath
        if($currentLauncher -and (Test-Path -LiteralPath $currentLauncher -PathType Leaf)){
            try{$currentSignature=Get-AuthenticodeSignature -LiteralPath $currentLauncher}catch{}
        }
    }
    try{$newSignature=Get-AuthenticodeSignature -FilePath $setupPath}catch{}
    if($newSignature -and $newSignature.Status -in @('HashMismatch','NotTrusted','UnknownError')){
        throw "A assinatura Authenticode da atualização é inválida ($($newSignature.Status)): $($newSignature.StatusMessage)"
    }
    if($newSignature -and $newSignature.Status -eq 'Valid'){
        if(-not(Test-CodeSigningCertificateChain -Certificate $newSignature.SignerCertificate)){
            throw 'O certificado Authenticode da atualização não passou na validação de cadeia Code Signing.'
        }
    }
    if($currentSignature -and $currentSignature.Status -eq 'Valid'){
        if(-not $newSignature -or $newSignature.Status -ne 'Valid'){throw 'A instalação atual é assinada, mas a atualização baixada não possui assinatura Authenticode válida.'}
        $thumbMatch=($currentSignature.SignerCertificate.Thumbprint -eq $newSignature.SignerCertificate.Thumbprint)
        $rolloverMatch=($currentSignature.SignerCertificate.Subject -ceq $newSignature.SignerCertificate.Subject -and (Test-CodeSigningCertificateChain -Certificate $newSignature.SignerCertificate))
        if(-not $thumbMatch -and -not $rolloverMatch){throw 'O certificado da atualização é diferente do certificado da instalação atual.'}
    }

    if(-not $Force -and (Test-AutoRunnerBackupJobActive -SupportDir $SupportDir)){
        Write-UpdaterLog 'Backup ativo iniciado antes da execução do instalador; atualização adiada.' 'INFO'
        exit 0
    }

    if($Silent){
        $env:ALPHA_SETUP_UPDATE='1'
        if($RelaunchGuiIfRunning){$env:ALPHA_SETUP_RELAUNCH_IF_RUNNING='1'}else{Remove-Item Env:\ALPHA_SETUP_RELAUNCH_IF_RUNNING -ErrorAction SilentlyContinue}
        if($isMsiInstall){
            $msiArgs=Join-AutoRunnerProcessArguments -Arguments @('/i',$setupPath,'/qn','/norestart')
            $proc=Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\msiexec.exe') -ArgumentList $msiArgs -WorkingDirectory $env:ProgramFiles -WindowStyle Hidden -PassThru
        }else{
            $exeArgs='/silent /update /nolaunch'
            $proc=Start-Process -FilePath $setupPath -ArgumentList $exeArgs -WorkingDirectory $env:ProgramFiles -WindowStyle Hidden -PassThru
        }
        $launchedDetached=$true
        $workQuoted=$work.Replace("'","''")
        $cleanupScript="`$ErrorActionPreference='SilentlyContinue';try{`$p=Get-Process -Id $($proc.Id) -ErrorAction SilentlyContinue;if(`$p){`$p.WaitForExit(180000)|Out-Null}}catch{};for(`$i=0;`$i -lt 60;`$i++){if(-not(Test-Path -LiteralPath '$workQuoted')){break};try{`$item=Get-Item -LiteralPath '$workQuoted' -Force;if((`$item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0){Remove-Item -LiteralPath '$workQuoted' -Recurse -Force -ErrorAction SilentlyContinue}}catch{};Start-Sleep -Milliseconds 500}"
        $ps=Get-AutoRunnerWindowsPowerShellPath
        Start-Process -FilePath $ps -ArgumentList (Join-AutoRunnerProcessArguments -Arguments @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-Command',$cleanupScript)) -WorkingDirectory $env:ProgramFiles -WindowStyle Hidden | Out-Null
        Write-UpdaterLog ("Instalador de atualização $setupName iniciado em modo destacado (PID=$($proc.Id)).") 'SUCCESS'
        exit 0
    }

    if($isMsiInstall){
        $msiArgs=Join-AutoRunnerProcessArguments -Arguments @('/i',$setupPath,'/passive','/norestart')
        $process=Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\msiexec.exe') -ArgumentList $msiArgs -WorkingDirectory $env:ProgramFiles -Wait -PassThru
        try{$process.Refresh()}catch{}
        $code=[int]$process.ExitCode
        if($code -notin @(0,1602,3010)){throw "O instalador da atualização encerrou com código $code."}
        exit $code
    }else{
        $env:ALPHA_SETUP_UPDATE='1'
        $arguments=@('/update')
        if($NoLaunchAfterUpdate){$arguments+='/nolaunch'}
        $argLine=($arguments -join ' ').Trim()
        $proc=Start-Process -FilePath $setupPath -ArgumentList $argLine -WorkingDirectory $env:ProgramFiles -PassThru
        $launchedDetached=$true
        $workQuoted=$work.Replace("'","''")
        $cleanupScript="`$ErrorActionPreference='SilentlyContinue';try{`$p=Get-Process -Id $($proc.Id) -ErrorAction SilentlyContinue;if(`$p){`$p.WaitForExit(1800000)|Out-Null}}catch{};for(`$i=0;`$i -lt 60;`$i++){if(-not(Test-Path -LiteralPath '$workQuoted')){break};try{`$item=Get-Item -LiteralPath '$workQuoted' -Force;if((`$item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0){Remove-Item -LiteralPath '$workQuoted' -Recurse -Force -ErrorAction SilentlyContinue}}catch{};Start-Sleep -Milliseconds 500}"
        $ps=Get-AutoRunnerWindowsPowerShellPath
        Start-Process -FilePath $ps -ArgumentList (Join-AutoRunnerProcessArguments -Arguments @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-Command',$cleanupScript)) -WorkingDirectory $env:ProgramFiles -WindowStyle Hidden | Out-Null
        Write-UpdaterLog ("Instalador de atualização $setupName iniciado em modo destacado interativo (PID=$($proc.Id)).") 'SUCCESS'
        exit 0
    }
}
finally{
    if(-not $launchedDetached){
        try{Remove-AutoRunnerPrivilegedScratchDirectory -Path $work -AllowedPrefixes @('AlphaAutoRunner-Update-')}catch{Write-Warning $_.Exception.Message}
    }
}
