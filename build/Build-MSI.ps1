#Requires -Version 5.1
[CmdletBinding()]
param(
    [string]$RootDirectory = (Split-Path -Parent $PSScriptRoot),
    [string]$OutputDirectory = (Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'dist'),
    [switch]$RunQA
)
Set-StrictMode -Version 2.0
$ErrorActionPreference='Stop'
$wix=Get-Command wix.exe -ErrorAction SilentlyContinue
if(-not $wix){throw 'WiX Toolset v4 não encontrado. Instale o WiX em Windows e execute novamente.'}
$python=Get-Command python.exe -ErrorAction SilentlyContinue
if(-not $python){$python=Get-Command python -ErrorAction SilentlyContinue}
if(-not $python){throw 'Python 3 não encontrado para montar o payload de produção.'}
$module=Join-Path $RootDirectory 'modules\AutoRunner.Core.psm1'
Import-Module $module -Force -DisableNameChecking
$rootFull=[IO.Path]::GetFullPath($RootDirectory).TrimEnd('\')
$volumeRoot=[IO.Path]::GetPathRoot($rootFull)
if($volumeRoot -and (Test-AutoRunnerPathHasReparsePoint -Path $rootFull -StopAtPath $volumeRoot)){throw 'A árvore de origem ou um ancestral contém junction ou link simbólico.'}
if(Test-AutoRunnerTreeHasReparsePoint -Path $RootDirectory){throw 'A árvore de origem contém junction ou link simbólico.'}
if($RunQA){
    & (Get-AutoRunnerWindowsPowerShellPath) -NoProfile -ExecutionPolicy Bypass -File (Join-Path $RootDirectory 'scripts\Invoke-QA.ps1') -Integration
    if($LASTEXITCODE -ne 0){throw 'QA nativo falhou; MSI não será gerado.'}
}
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
$displayVersion=if($channel -eq 'Stable'){$version}else{"$version $channel"}
# The seed keeps the legacy 'Alpha Software' text: changing it changes the UpgradeCode and breaks upgrades of installed MSIs.
function New-VersionGuid([string]$Value){
    $sha=[Security.Cryptography.SHA256]::Create()
    try{$bytes=$sha.ComputeHash([Text.Encoding]::UTF8.GetBytes('Alpha Software|SQLBackupAndFTP AutoRunner|'+$Value))[0..15]}
    finally{$sha.Dispose()}
    $bytes[6]=($bytes[6] -band 0x0F) -bor 0x50
    $bytes[8]=($bytes[8] -band 0x3F) -bor 0x80
    return '{'+([Guid]::new([byte[]]$bytes)).ToString().ToUpperInvariant()+'}'
}
function Escape-Xml([string]$Value){return [Security.SecurityElement]::Escape($Value)}
$productCode=New-VersionGuid -Value $label
$upgradeCode='{2F689305-39C8-4D21-9AA0-E0BE43D3FA4B}'
New-Item -ItemType Directory -Path $OutputDirectory -Force|Out-Null
$stage=Join-Path $env:TEMP ('SQLBackupAndFTPAuto-MSI-'+[Guid]::NewGuid().ToString('N'))
$release=Join-Path $stage 'Release'
$sourceRoot=Join-Path $stage 'Source'
$wxs=Join-Path $stage 'SQLBackupAndFTPAuto.wxs'
try{
    New-Item -ItemType Directory -Path $release,$sourceRoot -Force|Out-Null
    & $python.Source (Join-Path $RootDirectory 'build\Build-Native.py') --root $RootDirectory | Out-Null
    if($LASTEXITCODE -ne 0){throw 'Falha ao compilar os executáveis nativos.'}
    & $python.Source (Join-Path $RootDirectory 'build\Build-Release.py') --root $RootDirectory --output $release | Out-Null
    if($LASTEXITCODE -ne 0){throw 'Falha ao montar o payload de produção.'}
    $portable=Join-Path $release ("SQLBackupAndFTP-AutoRunner-v$label-Portable.zip")
    if(-not(Test-Path -LiteralPath $portable)){throw "ZIP portátil ausente: $portable"}
    Expand-Archive -LiteralPath $portable -DestinationPath $stage -Force
    $expanded=Join-Path $stage ("SQLBackupAndFTP-AutoRunner-v$label")
    Copy-AutoRunnerTreeSafe -Source $expanded -Destination $sourceRoot
    Copy-Item -LiteralPath (Join-Path $RootDirectory 'scripts\Msi-Cleanup.ps1') -Destination (Join-Path $sourceRoot 'scripts\Msi-Cleanup.ps1') -Force
    Copy-Item -LiteralPath (Join-Path $RootDirectory 'native\SQLBackupAndFTP-AutoRunner-MsiBridge.exe') -Destination (Join-Path $sourceRoot 'SQLBackupAndFTP-AutoRunner-MsiBridge.exe') -Force
    $checksumPath=Join-Path $sourceRoot 'SHA256SUMS.txt'
    $checksumLines=[System.Collections.Generic.List[string]]::new()
    foreach($file in @(Get-ChildItem -LiteralPath $sourceRoot -Recurse -File -Force|Where-Object{$_.FullName -ine $checksumPath}|Sort-Object FullName)){
        $relative=$file.FullName.Substring($sourceRoot.Length).TrimStart('\').Replace('\','/')
        $checksumLines.Add("$((Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash) *$relative")
    }
    [IO.File]::WriteAllText($checksumPath,(($checksumLines -join "`r`n")+"`r`n"),(New-Object Text.UTF8Encoding($false)))
    $checksumValidation=Test-AutoRunnerPackageChecksums -RootPath $sourceRoot
    if(-not $checksumValidation.IsValid){throw ('Payload MSI inválido após regenerar checksums: '+($checksumValidation.Issues -join '; '))}

    $closeProcessesScript=@'
$ErrorActionPreference='SilentlyContinue'
$needle='Alpha Software\SQLBackupAndFTP AutoRunner'
for($round=0;$round -lt 4;$round++){
    $rows=@(Get-CimInstance -ClassName Win32_Process)
    if($rows.Count -eq 0){$rows=@(Get-WmiObject -Class Win32_Process)}
    $targets=@($rows|Where-Object{
        $id=[int]$_.ProcessId
        $id -gt 0 -and $id -ne $PID -and (
            ([string]$_.ExecutablePath).IndexOf($needle,[StringComparison]::OrdinalIgnoreCase) -ge 0 -or
            ([string]$_.CommandLine).IndexOf($needle,[StringComparison]::OrdinalIgnoreCase) -ge 0
        )
    })
    if($targets.Count -eq 0){break}
    foreach($p in $targets){try{Stop-Process -Id ([int]$p.ProcessId) -Force -ErrorAction SilentlyContinue}catch{}}
    Start-Sleep -Milliseconds 400
}
'@
    $encodedCloseProcesses=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($closeProcessesScript))
    $source=Escape-Xml $sourceRoot
    $launcher=Escape-Xml (Join-Path $sourceRoot 'SQLBackupAndFTP-AutoRunner.exe')
    $bridge=Escape-Xml (Join-Path $sourceRoot 'SQLBackupAndFTP-AutoRunner-MsiBridge.exe')
    $icon=Escape-Xml (Join-Path $sourceRoot 'assets\AutoRunner.ico')
    $xml=@"
<Wix xmlns="http://wixtoolset.org/schemas/v4/wxs">
  <Package Name="SQLBackupAndFTP AutoRunner" Manufacturer="Guilherme Gonçalves Dalanhol" Version="$version" ProductCode="$productCode" UpgradeCode="$upgradeCode" Scope="perMachine" InstallerVersion="500" Compressed="yes">
    <SummaryInformation Description="Instala o SQLBackupAndFTP AutoRunner $displayVersion." />
    <MajorUpgrade Schedule="afterInstallInitialize" AllowSameVersionUpgrades="yes" DowngradeErrorMessage="Já existe uma versão mais recente instalada." />
    <MediaTemplate EmbedCab="yes" />
    <Property Id="ARPPRODUCTICON" Value="AutoRunnerIcon" />
    <Property Id="CREATEDESKTOPSHORTCUT" Value="0" Secure="yes" />
    <Property Id="LAUNCHAFTERINSTALL" Value="0" Secure="yes" />
    <Property Id="PRESERVEDATA" Value="0" Secure="yes" />
    <Icon Id="AutoRunnerIcon" SourceFile="$icon" />

    <StandardDirectory Id="ProgramFiles64Folder">
      <Directory Id="AlphaSoftwareFolder" Name="Alpha Software">
        <Directory Id="INSTALLFOLDER" Name="SQLBackupAndFTP AutoRunner" />
      </Directory>
    </StandardDirectory>
    <StandardDirectory Id="System64Folder" />
    <StandardDirectory Id="ProgramMenuFolder">
      <Directory Id="AlphaProgramsFolder" Name="Alpha Software" />
    </StandardDirectory>
    <StandardDirectory Id="DesktopFolder" />

    <Feature Id="MainFeature" Title="SQLBackupAndFTP AutoRunner" Level="1">
      <Files Include="$source\**" Directory="INSTALLFOLDER">
        <Exclude Files="$launcher" />
        <Exclude Files="$bridge" />
      </Files>
      <ComponentRef Id="ApplicationIntegration" />
      <ComponentRef Id="MsiBridgeComponent" />
      <ComponentRef Id="DesktopIntegration" />
    </Feature>

    <Fragment>
      <DirectoryRef Id="INSTALLFOLDER">
        <Component Id="ApplicationIntegration" Guid="{69E6C7DB-EE84-43EE-8A6D-84A953E9D804}">
          <File Id="LauncherFile" Source="$launcher" KeyPath="yes" />
          <Shortcut Id="StartMenuShortcut" Directory="AlphaProgramsFolder" Name="SQLBackupAndFTP AutoRunner" Description="Gerenciar SQLBackupAndFTP AutoRunner" Target="[#LauncherFile]" WorkingDirectory="INSTALLFOLDER" Icon="AutoRunnerIcon" />
          <RegistryValue Root="HKLM" Key="Software\Alpha Software\SQLBackupAndFTP AutoRunner" Name="ApplicationInstallDir" Value="[INSTALLFOLDER]" Type="string" />
          <RegistryValue Root="HKLM" Key="Software\Alpha Software\SQLBackupAndFTP AutoRunner" Name="ApplicationVersion" Value="$version" Type="string" />
          <RegistryValue Root="HKLM" Key="Software\Alpha Software\SQLBackupAndFTP AutoRunner" Name="InstallTechnology" Value="MSI" Type="string" />
          <RegistryValue Root="HKLM" Key="Software\Alpha Software\SQLBackupAndFTP AutoRunner" Name="MsiProductCode" Value="[ProductCode]" Type="string" />
          <RegistryValue Root="HKLM" Key="Software\Alpha Software\SQLBackupAndFTP AutoRunner" Name="SetupPath" Value="" Type="string" />
          <RemoveFolder Id="RemoveAlphaProgramsFolder" Directory="AlphaProgramsFolder" On="uninstall" />
        </Component>
        <Component Id="MsiBridgeComponent" Guid="{B7CB9948-E778-4F21-965D-1858209B389C}">
          <File Id="MsiBridgeFile" Source="$bridge" KeyPath="yes" />
        </Component>
        <Component Id="DesktopIntegration" Guid="{47722068-E7D3-4376-A517-7DFA54E81580}">
          <Condition>CREATEDESKTOPSHORTCUT = 1</Condition>
          <Shortcut Id="DesktopShortcut" Directory="DesktopFolder" Name="SQLBackupAndFTP AutoRunner" Description="Gerenciar SQLBackupAndFTP AutoRunner" Target="[#LauncherFile]" WorkingDirectory="INSTALLFOLDER" Icon="AutoRunnerIcon" />
          <RegistryValue Root="HKLM" Key="Software\Alpha Software\SQLBackupAndFTP AutoRunner" Name="DesktopShortcut" Value="1" Type="integer" KeyPath="yes" />
        </Component>
      </DirectoryRef>
    </Fragment>

    <CustomAction Id="CloseRunningProcesses" Directory="System64Folder" ExeCommand="WindowsPowerShell\v1.0\powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand $encodedCloseProcesses" Execute="deferred" Impersonate="no" Return="ignore" />
    <CustomAction Id="CleanupAutomation" FileRef="MsiBridgeFile" ExeCommand="PRESERVEDATA=[PRESERVEDATA]" Execute="deferred" Impersonate="no" Return="check" />
    <CustomAction Id="ProtectApplicationAcl" FileRef="MsiBridgeFile" ExeCommand="ACTION=PROTECTACL" Execute="deferred" Impersonate="no" Return="check" />
    <CustomAction Id="LaunchApplication" FileRef="LauncherFile" ExeCommand="" Execute="immediate" Impersonate="yes" Return="asyncNoWait" />
    <InstallExecuteSequence>
      <Custom Action="CloseRunningProcesses" Before="RemoveExistingProducts" Condition="WIX_UPGRADE_DETECTED OR REINSTALL OR Installed" />
      <Custom Action="CleanupAutomation" Before="RemoveFiles" Condition="REMOVE~=&quot;ALL&quot; AND NOT UPGRADINGPRODUCTCODE" />
      <Custom Action="ProtectApplicationAcl" After="InstallFiles" Condition="NOT (REMOVE~=&quot;ALL&quot;)" />
      <Custom Action="LaunchApplication" After="InstallFinalize" Condition="LAUNCHAFTERINSTALL=1 AND NOT Installed AND UILevel &gt;= 4" />
    </InstallExecuteSequence>
  </Package>
</Wix>
"@
    [IO.File]::WriteAllText($wxs,$xml,(New-Object Text.UTF8Encoding($false)))
    $msi=Join-Path $OutputDirectory ("SQLBackupAndFTP-AutoRunner-v$label-x64.msi")
    & $wix.Source build -arch x64 $wxs -o $msi
    if($LASTEXITCODE -ne 0){throw "WiX retornou código $LASTEXITCODE"}
    if(-not(Test-Path -LiteralPath $msi -PathType Leaf)){throw 'WiX não produziu o MSI esperado.'}
    $hash=(Get-FileHash -LiteralPath $msi -Algorithm SHA256).Hash
    $msiName=[IO.Path]::GetFileName($msi)
    $msiHashFile=$msiName+'.sha256.txt'
    [IO.File]::WriteAllText(($msi+'.sha256.txt'),("$hash *$msiName`r`n"),(New-Object Text.UTF8Encoding($false)))
    $msiSize=(Get-Item -LiteralPath $msi).Length
    $manifestPath=Join-Path $OutputDirectory 'RELEASE-MANIFEST.json'
    $sumsPath=Join-Path $OutputDirectory 'SHA256SUMS.txt'
    if(Test-Path -LiteralPath $manifestPath -PathType Leaf){
        $manifest=Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8|ConvertFrom-Json
        $manifestEntries=[ordered]@{}
        if($null -eq $manifest.files){$manifest|Add-Member -NotePropertyName 'files' -NotePropertyValue ([pscustomobject]@{}) -Force}
        foreach($prop in $manifest.files.PSObject.Properties){$manifestEntries[$prop.Name]=$prop.Value}
        $manifestEntries[$msiName]=[pscustomobject]@{kind='msi';sha256=$hash;size=$msiSize;hashFile=$msiHashFile}
        $sortedFiles=[ordered]@{}
        foreach($key in @($manifestEntries.Keys|Sort-Object {$_.ToLowerInvariant()})){$sortedFiles[$key]=$manifestEntries[$key]}
        $manifest.files=[pscustomobject]$sortedFiles
        [IO.File]::WriteAllText($manifestPath,(($manifest|ConvertTo-Json -Depth 10)+"`n"),(New-Object Text.UTF8Encoding($false)))
        $sumLines=@($sortedFiles.Keys|ForEach-Object{"$($sortedFiles[$_].sha256) *$_"})
        [IO.File]::WriteAllText($sumsPath,(($sumLines -join "`r`n")+"`r`n"),(New-Object Text.UTF8Encoding($false)))
    }else{
        $sumMap=@{}
        if(Test-Path -LiteralPath $sumsPath -PathType Leaf){
            foreach($line in @(Get-Content -LiteralPath $sumsPath -Encoding UTF8)){
                if($line -match '^([A-Fa-f0-9]{64})\s+\*?(.+)$'){$sumMap[$matches[2].Trim()]=$matches[1].ToUpperInvariant()}
            }
        }
        $sumMap[$msiName]=$hash
        $sumLines=@($sumMap.Keys|Sort-Object {$_.ToLowerInvariant()}|ForEach-Object{"$($sumMap[$_]) *$_"})
        [IO.File]::WriteAllText($sumsPath,(($sumLines -join "`r`n")+"`r`n"),(New-Object Text.UTF8Encoding($false)))
    }
    return $msi
}
finally{Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue}
