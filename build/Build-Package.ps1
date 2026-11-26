#Requires -Version 5.1
[CmdletBinding()]
param(
    [string]$RootDirectory = (Split-Path -Parent $PSScriptRoot),
    [string]$OutputDirectory = (Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'dist'),
    [switch]$RunQA,
    [switch]$IntegrationQA
)
Set-StrictMode -Version 2.0
$ErrorActionPreference='Stop'
$module=Join-Path $RootDirectory 'modules\AutoRunner.Core.psm1'
Import-Module $module -Force -DisableNameChecking
$rootFull=[IO.Path]::GetFullPath($RootDirectory).TrimEnd('\')
$volumeRoot=[IO.Path]::GetPathRoot($rootFull)
if($volumeRoot -and (Test-AutoRunnerPathHasReparsePoint -Path $rootFull -StopAtPath $volumeRoot)){throw 'A árvore de origem ou um ancestral contém junction ou link simbólico.'}
if(Test-AutoRunnerTreeHasReparsePoint -Path $RootDirectory){throw 'A árvore de origem contém junction ou link simbólico.'}
$versionPath=Join-Path $RootDirectory 'VERSION'
if(-not(Test-Path -LiteralPath $versionPath -PathType Leaf)){throw "Arquivo VERSION ausente em $RootDirectory"}
$version=(Get-Content -LiteralPath $versionPath -Raw -Encoding UTF8).Trim()
if($version -notmatch '^\d+\.\d+\.\d+$'){throw "VERSION inválida: $version"}
$channelPath=Join-Path $RootDirectory 'RELEASE_CHANNEL'
$rawChannel=if(Test-Path -LiteralPath $channelPath -PathType Leaf){(Get-Content -LiteralPath $channelPath -Raw -Encoding UTF8).Trim()}else{'Stable'}
$channelMap=@{'stable'='Stable';'rc'='RC';'beta'='Beta';'alpha'='Alpha'}
$channelKey=$rawChannel.ToLowerInvariant()
if(-not $channelMap.ContainsKey($channelKey)){throw "RELEASE_CHANNEL inválido: $rawChannel"}
$channel=$channelMap[$channelKey]
$label=if($channel -eq 'Stable'){$version}else{"$version-$channel"}
if($RunQA){
    $qa=Join-Path $RootDirectory 'scripts\Invoke-QA.ps1'
    & (Get-AutoRunnerWindowsPowerShellPath) -NoProfile -ExecutionPolicy Bypass -File $qa -Integration:$IntegrationQA
    if($LASTEXITCODE -ne 0){throw 'QA falhou; release não será gerada.'}
}
$python=Get-Command python.exe -ErrorAction SilentlyContinue
if(-not $python){$python=Get-Command python -ErrorAction SilentlyContinue}
if(-not $python){throw 'Python 3 não encontrado.'}
New-Item -ItemType Directory -Path $OutputDirectory -Force|Out-Null
& $python.Source (Join-Path $RootDirectory 'build\Build-Native.py') --root $RootDirectory
if($LASTEXITCODE -ne 0){throw 'Build-Native.py falhou.'}
& $python.Source (Join-Path $RootDirectory 'build\Build-Release.py') --root $RootDirectory --output $OutputDirectory
if($LASTEXITCODE -ne 0){throw 'Build-Release.py falhou.'}
$setup=Join-Path $OutputDirectory ("SQLBackupAndFTP-AutoRunner-Setup-v$label.exe")
$portable=Join-Path $OutputDirectory ("SQLBackupAndFTP-AutoRunner-v$label-Portable.zip")
$source=Join-Path $OutputDirectory ("SQLBackupAndFTP-AutoRunner-v$label-Source.zip")
foreach($artifact in @($setup,$portable,$source)){
    if(-not(Test-Path -LiteralPath $artifact -PathType Leaf)){throw "Artefato esperado não foi gerado: $artifact"}
}
return [pscustomobject]@{
    Version=$version
    ReleaseChannel=$channel
    Label=$label
    Setup=$setup
    SetupSha256=(Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash
    Portable=$portable
    PortableSha256=(Get-FileHash -LiteralPath $portable -Algorithm SHA256).Hash
    Source=$source
    SourceSha256=(Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash
}
