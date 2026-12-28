Set-StrictMode -Version 2.0

$script:AutoRunnerVersion = '3.7.0'
$script:AutoRunnerReleaseChannel = 'Stable'
$script:ConfigSchemaVersion = 6
$script:DefaultSupportDir = Join-Path $env:ProgramData 'SQLBackupAndFTPAuto'
$script:DefaultTaskName = 'SQLBackupAndFTP AutoRunner'
$script:DefaultTaskPath = '\SQLBackupAndFTPAuto\'

function Get-AutoRunnerVersion { return $script:AutoRunnerVersion }
function Get-AutoRunnerReleaseChannel { return $script:AutoRunnerReleaseChannel }
function Get-AutoRunnerDisplayVersion {
    if ([string]::IsNullOrWhiteSpace($script:AutoRunnerReleaseChannel) -or $script:AutoRunnerReleaseChannel -ieq 'Stable') { return $script:AutoRunnerVersion }
    return ($script:AutoRunnerVersion + ' ' + $script:AutoRunnerReleaseChannel)
}
function Get-AutoRunnerSchemaVersion { return $script:ConfigSchemaVersion }
function Get-AutoRunnerDefaultSupportDir { return $script:DefaultSupportDir }
function Get-AutoRunnerDefaultTaskName { return $script:DefaultTaskName }
function Get-AutoRunnerDefaultTaskPath { return $script:DefaultTaskPath }

$script:UserRegistryPath = 'HKCU:\Software\Alpha Software\SQLBackupAndFTP AutoRunner'
$script:MachineRegistryPath = 'HKLM:\Software\Alpha Software\SQLBackupAndFTP AutoRunner'

function Get-AutoRunnerUserRegistryPath { return $script:UserRegistryPath }
function Get-AutoRunnerMachineRegistryPath { return $script:MachineRegistryPath }
function Get-AutoRunnerControlPlaneUrl { return 'https://autorunner-sql.vercel.app' }
# Matrículas feitas até a 3.6.1 guardam o domínio aposentado da Central; a identidade continua válida no atual.
function Resolve-AutoRunnerControlPlaneUrl([string]$Url) {
    if ($Url -ceq 'https://alpha-autorunner.vercel.app') { return Get-AutoRunnerControlPlaneUrl }
    return $Url
}

function Get-AutoRunnerEnrollmentErrorMessage([int]$Code) {
    switch ($Code) {
        20 { 'Token inválido, expirado ou já utilizado. Gere um novo token na aba Matrículas da Central.' }
        21 { 'Esta instalação já está vinculada à Central. Confira o cadastro da máquina no painel.' }
        22 { 'A Central não respondeu após novas tentativas. Confira a conexão de internet e tente novamente com o mesmo token.' }
        23 { 'A Central retornou uma resposta de matrícula inválida. Tente novamente com o mesmo token.' }
        24 { 'O Windows não conseguiu preparar ou salvar a matrícula. Confira as permissões de administrador e tente novamente com o mesmo token.' }
        25 { 'O Windows não conseguiu iniciar a tarefa do agente. Use Reparar conexão em Detalhes de ambiente.' }
        default { 'O Windows não conseguiu iniciar a matrícula. Confirme a autorização de administrador e tente novamente.' }
    }
}

function Get-AutoRunnerApplicationInstallDir {
    [CmdletBinding()]
    param()
    if (-not (Test-AutoRunnerIsWindows)) { return $null }
    foreach ($key in @($script:MachineRegistryPath,$script:UserRegistryPath)) {
        try {
            $item=Get-ItemProperty -LiteralPath $key -ErrorAction Stop
            $path=[string](Get-AutoRunnerPropertyValue -InputObject $item -Name 'ApplicationInstallDir' -Default '')
            if($path -and (Test-Path -LiteralPath $path -PathType Container)){return [IO.Path]::GetFullPath($path).TrimEnd('\')}
        } catch {}
    }
    return $null
}

function Get-AutoRunnerApplicationRegistration {
    [CmdletBinding()]
    param()
    $defaults=[ordered]@{
        IsRegistered=$false
        InstallDir=''
        Version=''
        SetupPath=''
        InstallTechnology='EXE'
        MsiProductCode=''
    }
    if(-not(Test-AutoRunnerIsWindows)){return [pscustomobject]$defaults}
    foreach($key in @($script:MachineRegistryPath,$script:UserRegistryPath)){
        try{
            $item=Get-ItemProperty -LiteralPath $key -ErrorAction Stop
            $defaults.IsRegistered=$true
            $defaults.InstallDir=[string](Get-AutoRunnerPropertyValue -InputObject $item -Name 'ApplicationInstallDir' -Default '')
            $defaults.Version=[string](Get-AutoRunnerPropertyValue -InputObject $item -Name 'ApplicationVersion' -Default '')
            $defaults.SetupPath=[string](Get-AutoRunnerPropertyValue -InputObject $item -Name 'SetupPath' -Default '')
            $technology=[string](Get-AutoRunnerPropertyValue -InputObject $item -Name 'InstallTechnology' -Default 'EXE')
            $defaults.InstallTechnology=if($technology -ieq 'MSI'){'MSI'}else{'EXE'}
            $defaults.MsiProductCode=[string](Get-AutoRunnerPropertyValue -InputObject $item -Name 'MsiProductCode' -Default '')
            break
        }catch{}
    }
    return [pscustomobject]$defaults
}

function Test-AutoRunnerApplicationMaintenanceAvailable {
    [CmdletBinding()]
    param()
    $registration=Get-AutoRunnerApplicationRegistration
    if(-not $registration.IsRegistered){return $false}
    if($registration.InstallTechnology -eq 'MSI'){
        return ([string]$registration.MsiProductCode -match '^\{[0-9A-Fa-f-]{36}\}$')
    }
    return (-not [string]::IsNullOrWhiteSpace([string]$registration.SetupPath) -and (Test-Path -LiteralPath $registration.SetupPath -PathType Leaf))
}

function Start-AutoRunnerApplicationMaintenance {
    [CmdletBinding()]
    param([Parameter(Mandatory=$true)][ValidateSet('Repair','Uninstall')][string]$Action)
    if(-not(Test-AutoRunnerIsWindows)){throw 'Manutenção do aplicativo disponível somente no Windows.'}
    $registration=Get-AutoRunnerApplicationRegistration
    if(-not $registration.IsRegistered){throw 'Registro da instalação do AutoRunner não encontrado.'}
    if($registration.InstallTechnology -eq 'MSI'){
        $productCode=[string]$registration.MsiProductCode
        if($productCode -notmatch '^\{[0-9A-Fa-f-]{36}\}$'){throw 'ProductCode do MSI ausente ou inválido.'}
        $arguments=if($Action -eq 'Repair'){@('/fa',$productCode)}else{@('/x',$productCode)}
        return Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\msiexec.exe') -ArgumentList (Join-AutoRunnerProcessArguments -Arguments $arguments) -PassThru
    }
    $setup=[string]$registration.SetupPath
    if([string]::IsNullOrWhiteSpace($setup) -or -not(Test-Path -LiteralPath $setup -PathType Leaf)){throw 'Instalador local não encontrado.'}
    $executionSecurity=Test-AutoRunnerExecutionPathSecurity -ExecutablePath $setup -AllowProductFullControlPolicy
    if(-not $executionSecurity.IsSafe){throw ('O instalador local está em caminho inseguro: '+($executionSecurity.Issues -join '; '))}
    # O Setup-Wizard elevado detecta que este executável está dentro da instalação,
    # cria uma cópia em TEMP com ACL exclusiva e relança a manutenção. Não copiamos
    # para LOCALAPPDATA antes da elevação, evitando uma janela TOCTOU privilegiada.
    $argument=if($Action -eq 'Repair'){'/repair'}else{'/uninstall'}
    return Start-Process -FilePath $setup -ArgumentList $argument -Verb RunAs -PassThru
}
function Get-AutoRunnerLauncherPath {
    [CmdletBinding()]
    param()
    $dir=Get-AutoRunnerApplicationInstallDir
    if($dir){
        $launcher=Join-Path $dir 'SQLBackupAndFTP-AutoRunner.exe'
        if(Test-Path -LiteralPath $launcher -PathType Leaf){return $launcher}
    }
    return $null
}

function Get-AutoRunnerSetupPath {
    [CmdletBinding()]
    param()
    if (-not (Test-AutoRunnerIsWindows)) { return $null }
    foreach ($key in @($script:MachineRegistryPath,$script:UserRegistryPath)) {
        try {
            $item=Get-ItemProperty -LiteralPath $key -ErrorAction Stop
            $path=[string](Get-AutoRunnerPropertyValue -InputObject $item -Name 'SetupPath' -Default '')
            if($path -and (Test-Path -LiteralPath $path -PathType Leaf)){return $path}
        } catch {}
    }
    $dir=Get-AutoRunnerApplicationInstallDir
    if($dir){$path=Join-Path $dir 'SQLBackupAndFTP-AutoRunner-Setup.exe';if(Test-Path -LiteralPath $path -PathType Leaf){return $path}}
    return $null
}

function Get-AutoRunnerUserSettings {
    [CmdletBinding()]
    param()
    $defaults = [ordered]@{
        PreferredSqlBackupPath = ''
        PreferredSqlBackupCliPath = ''
        PreferredSqlBackupAppPath = ''
        DetectionSource = ''
        DetectionUpdatedUtc = ''
        TutorialCompleted = $false
        TutorialDoNotShowAgain = $false
        TutorialVersion = ''
        UpdateCheckEnabled = $true
        UseAdvancedSettings = $false
        LastUpdateCheckUtc = ''
        SkippedUpdateTag = ''
    }
    if (-not (Test-AutoRunnerIsWindows)) { return [pscustomobject]$defaults }
    try {
        $item = Get-ItemProperty -LiteralPath $script:UserRegistryPath -ErrorAction Stop
        foreach ($name in @($defaults.Keys)) {
            $value = Get-AutoRunnerPropertyValue -InputObject $item -Name $name -Default $defaults[$name]
            if ($name -in @('TutorialCompleted','TutorialDoNotShowAgain','UpdateCheckEnabled','UseAdvancedSettings')) {
                $defaultBoolean=[bool]$defaults[$name]
                try { $defaults[$name] = ConvertTo-AutoRunnerBoolean -Value $value -Default $defaultBoolean -Name $name } catch { $defaults[$name] = $defaultBoolean }
            }
            else { $defaults[$name] = [string]$value }
        }
    }
    catch {}
    return [pscustomobject]$defaults
}

function Set-AutoRunnerUserSettings {
    [CmdletBinding()]
    param(
        [AllowNull()][string]$PreferredSqlBackupPath,
        [AllowNull()][string]$PreferredSqlBackupCliPath,
        [AllowNull()][string]$PreferredSqlBackupAppPath,
        [AllowNull()][string]$DetectionSource,
        [AllowNull()][bool]$TutorialCompleted,
        [AllowNull()][bool]$TutorialDoNotShowAgain,
        [AllowNull()][string]$TutorialVersion,
        [AllowNull()][bool]$UpdateCheckEnabled,
        [AllowNull()][bool]$UseAdvancedSettings,
        [AllowNull()][string]$LastUpdateCheckUtc,
        [AllowNull()][string]$SkippedUpdateTag
    )
    if (-not (Test-AutoRunnerIsWindows)) { return }
    if (-not (Test-Path -LiteralPath $script:UserRegistryPath)) { New-Item -Path $script:UserRegistryPath -Force | Out-Null }
    $values = [ordered]@{}
    foreach ($entry in @{
        PreferredSqlBackupPath=$PreferredSqlBackupPath
        PreferredSqlBackupCliPath=$PreferredSqlBackupCliPath
        PreferredSqlBackupAppPath=$PreferredSqlBackupAppPath
        DetectionSource=$DetectionSource
        TutorialVersion=$TutorialVersion
        LastUpdateCheckUtc=$LastUpdateCheckUtc
        SkippedUpdateTag=$SkippedUpdateTag
    }.GetEnumerator()) {
        if ($null -ne $entry.Value) { $values[$entry.Key] = [string]$entry.Value }
    }
    if ($PSBoundParameters.ContainsKey('TutorialCompleted')) { $values['TutorialCompleted'] = if($TutorialCompleted){1}else{0} }
    if ($PSBoundParameters.ContainsKey('TutorialDoNotShowAgain')) { $values['TutorialDoNotShowAgain'] = if($TutorialDoNotShowAgain){1}else{0} }
    if ($PSBoundParameters.ContainsKey('UpdateCheckEnabled')) { $values['UpdateCheckEnabled'] = if($UpdateCheckEnabled){1}else{0} }
    if ($PSBoundParameters.ContainsKey('UseAdvancedSettings')) { $values['UseAdvancedSettings'] = if($UseAdvancedSettings){1}else{0} }
    if ($values.Contains('PreferredSqlBackupPath') -or $values.Contains('DetectionSource')) { $values['DetectionUpdatedUtc'] = [DateTime]::UtcNow.ToString('o') }
    foreach ($entry in $values.GetEnumerator()) {
        $type = if ($entry.Value -is [int]) { 'DWord' } else { 'String' }
        New-ItemProperty -Path $script:UserRegistryPath -Name $entry.Key -Value $entry.Value -PropertyType $type -Force | Out-Null
    }
}

function Clear-AutoRunnerSqlBackupPreference {
    [CmdletBinding()]
    param()
    if (-not (Test-AutoRunnerIsWindows)) { return }
    foreach ($name in @('PreferredSqlBackupPath','PreferredSqlBackupCliPath','PreferredSqlBackupAppPath','DetectionSource','DetectionUpdatedUtc')) {
        Remove-ItemProperty -LiteralPath $script:UserRegistryPath -Name $name -ErrorAction SilentlyContinue
    }
}



$script:AutoRunnerRepository = 'Gui1Kk/SQLBackupAndFTP-AutoRunner'
$script:SqlBackupAndFTPDownloadUrl = 'https://sqlbackupandftp.com/home/downloadlatestversion'
function Get-AutoRunnerRepository { return $script:AutoRunnerRepository }
function Get-SqlBackupAndFTPDownloadUrl { return $script:SqlBackupAndFTPDownloadUrl }

function ConvertTo-AutoRunnerReleaseDescriptor {
    [CmdletBinding()]
    param([AllowEmptyString()][AllowNull()][string]$Tag = '')
    if ([string]::IsNullOrWhiteSpace($Tag)) { return $null }
    $value=$Tag.Trim()
    $match=[regex]::Match($value,'^(?i:v)?(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)(?:[- ]?(?<channel>RC|Beta|Alpha)(?:[.-]?(?<sequence>\d+))?)?$',[Text.RegularExpressions.RegexOptions]::IgnoreCase)
    if(-not $match.Success){return $null}
    $channel=if($match.Groups['channel'].Success){$match.Groups['channel'].Value}else{'Stable'}
    switch -Regex ($channel){
        '^(?i)rc$'{$channel='RC'}
        '^(?i)beta$'{$channel='Beta'}
        '^(?i)alpha$'{$channel='Alpha'}
        default{$channel='Stable'}
    }
    $sequence=0
    if($match.Groups['sequence'].Success){[void][int]::TryParse($match.Groups['sequence'].Value,[ref]$sequence)}
    $version=[version](('{0}.{1}.{2}' -f $match.Groups['major'].Value,$match.Groups['minor'].Value,$match.Groups['patch'].Value))
    $rank=switch($channel){'Stable'{4}'RC'{3}'Beta'{2}'Alpha'{1}default{0}}
    return [pscustomobject]@{Tag=$Tag;Version=$version;Channel=$channel;Sequence=$sequence;Rank=$rank;Display=($version.ToString(3)+$(if($channel -eq 'Stable'){''}else{' '+$channel+$(if($sequence -gt 0){$sequence}else{''})}))}
}

function Compare-AutoRunnerReleaseDescriptor {
    [CmdletBinding()]
    param([Parameter(Mandatory=$true)]$Left,[Parameter(Mandatory=$true)]$Right)
    $versionCompare=$Left.Version.CompareTo($Right.Version)
    if($versionCompare -ne 0){return $versionCompare}
    if([int]$Left.Rank -ne [int]$Right.Rank){return [Math]::Sign([int]$Left.Rank-[int]$Right.Rank)}
    return [Math]::Sign([int]$Left.Sequence-[int]$Right.Sequence)
}

function Get-AutoRunnerCurrentReleaseDescriptor {
    $tag=$script:AutoRunnerVersion
    if($script:AutoRunnerReleaseChannel -and $script:AutoRunnerReleaseChannel -ne 'Stable'){$tag+='-'+$script:AutoRunnerReleaseChannel}
    return ConvertTo-AutoRunnerReleaseDescriptor -Tag $tag
}

function Get-AutoRunnerRandomUpdateIntervalSeconds {
    [CmdletBinding()]
    param()
    $rng = New-Object Security.Cryptography.RNGCryptoServiceProvider
    try {
        $range = [uint64](21600 - 7200 + 1)
        $limit = [uint64]4294967296 - ([uint64]4294967296 % $range)
        $bytes = New-Object byte[] 4
        while ($true) {
            $rng.GetBytes($bytes)
            $value = [uint64][BitConverter]::ToUInt32($bytes, 0)
            if ($value -lt $limit) {
                return (7200 + [int]($value % $range))
            }
        }
    }
    finally { $rng.Dispose() }
}

function Get-AutoRunnerAutoUpdateStatePath {
    [CmdletBinding()]
    param([string]$SupportDir = $script:DefaultSupportDir)
    $targetSupport = if (-not [string]::IsNullOrWhiteSpace($SupportDir) -and (Test-AutoRunnerSupportPath -Path $SupportDir)) { $SupportDir } else { $script:DefaultSupportDir }
    return (Join-Path $targetSupport 'auto-update-state.json')
}

function Get-AutoRunnerAutoUpdateState {
    [CmdletBinding()]
    param([string]$SupportDir = $script:DefaultSupportDir)
    $defaults = [pscustomobject][ordered]@{
        ETag = ''
        CachedTag = ''
        CachedReleaseUrl = ''
        LastCheckUtc = ''
        NextCheckUtc = ''
        IntervalSeconds = 14400
        LastAppliedVersion = ''
        FailureCount = 0
        BackoffUntilUtc = ''
    }
    $candidates = [System.Collections.Generic.List[string]]::new()
    [void]$candidates.Add((Get-AutoRunnerAutoUpdateStatePath -SupportDir $SupportDir))
    if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
        [void]$candidates.Add((Join-Path $env:LOCALAPPDATA 'SQLBackupAndFTPAuto\auto-update-state.json'))
    }
    foreach ($candidate in $candidates) {
        try {
            if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }
            $raw = Read-AutoRunnerJson -Path $candidate
            foreach ($prop in @('ETag','CachedTag','CachedReleaseUrl','LastCheckUtc','NextCheckUtc','LastAppliedVersion','BackoffUntilUtc')) {
                $val = Get-AutoRunnerPropertyValue -InputObject $raw -Name $prop
                if ($null -ne $val) { $defaults.$prop = [string]$val }
            }
            $interval = Get-AutoRunnerPropertyValue -InputObject $raw -Name 'IntervalSeconds'
            if ($null -ne $interval) {
                $parsedInterval = 0
                if ([int]::TryParse([string]$interval, [ref]$parsedInterval) -and $parsedInterval -ge 60) { $defaults.IntervalSeconds = $parsedInterval }
            }
            $failures = Get-AutoRunnerPropertyValue -InputObject $raw -Name 'FailureCount'
            if ($null -ne $failures) {
                $parsedFailures = 0
                if ([int]::TryParse([string]$failures, [ref]$parsedFailures) -and $parsedFailures -ge 0) { $defaults.FailureCount = $parsedFailures }
            }
            return $defaults
        } catch {}
    }
    return $defaults
}

function Save-AutoRunnerAutoUpdateState {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]$State,
        [string]$SupportDir = $script:DefaultSupportDir
    )
    $primaryPath = Get-AutoRunnerAutoUpdateStatePath -SupportDir $SupportDir
    $primaryDir = Split-Path -Parent $primaryPath
    $targetPath = $null
    if (Test-Path -LiteralPath $primaryDir -PathType Container) {
        $targetPath = $primaryPath
    }
    elseif (Test-AutoRunnerAdministrator) {
        New-Item -ItemType Directory -Path $primaryDir -Force | Out-Null
        [void](Protect-AutoRunnerDirectory -Path $primaryDir)
        $targetPath = $primaryPath
    }
    elseif (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
        $targetPath = Join-Path $env:LOCALAPPDATA 'SQLBackupAndFTPAuto\auto-update-state.json'
    }
    if ([string]::IsNullOrWhiteSpace($targetPath)) { return }
    try { Write-AutoRunnerJsonAtomic -InputObject $State -Path $targetPath -Depth 8 } catch {}
}

function Test-AutoRunnerShouldCheckUpdates {
    [CmdletBinding()]
    param([int]$MinimumHours = 0, [string]$SupportDir = $script:DefaultSupportDir)
    $settings = Get-AutoRunnerUserSettings
    if (-not [bool]$settings.UpdateCheckEnabled) { return $false }
    $state = Get-AutoRunnerAutoUpdateState -SupportDir $SupportDir
    $now = [DateTime]::UtcNow
    if (-not [string]::IsNullOrWhiteSpace([string]$state.BackoffUntilUtc)) {
        try {
            $backoff = [DateTime]::Parse([string]$state.BackoffUntilUtc, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime()
            if ($now -lt $backoff) { return $false }
        } catch {}
    }
    if (-not [string]::IsNullOrWhiteSpace([string]$state.NextCheckUtc)) {
        try {
            $next = [DateTime]::Parse([string]$state.NextCheckUtc, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime()
            return ($now -ge $next)
        } catch {}
    }
    if ($MinimumHours -gt 0 -and -not [string]::IsNullOrWhiteSpace([string]$settings.LastUpdateCheckUtc)) {
        try {
            $last = [DateTime]::Parse([string]$settings.LastUpdateCheckUtc, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime()
            return (($now - $last).TotalHours -ge $MinimumHours)
        } catch { return $true }
    }
    return $true
}

function Resolve-AutoRunnerReleaseAssetNames {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$Tag)
    $label = $Tag.Trim()
    if ($label.StartsWith('v', [StringComparison]::OrdinalIgnoreCase)) { $label = $label.Substring(1) }
    $reg = Get-AutoRunnerApplicationRegistration
    $tech = if ($reg.IsRegistered -and $reg.InstallTechnology -eq 'MSI') { 'MSI' } else { 'EXE' }
    $assetName = if ($tech -eq 'MSI') { 'SQLBackupAndFTP-AutoRunner-v' + $label + '-x64.msi' } else { 'SQLBackupAndFTP-AutoRunner-Setup-v' + $label + '.exe' }
    return [pscustomobject]@{
        Technology = $tech
        AssetName = $assetName
        ChecksumName = 'SHA256SUMS.txt'
    }
}

function Get-AutoRunnerUpdateInfo {
    [CmdletBinding()]
    param(
        [switch]$IncludePrerelease,
        [int]$TimeoutSeconds = 8,
        [switch]$BypassCache,
        [string]$SupportDir = $script:DefaultSupportDir
    )
    if (-not (Test-AutoRunnerIsWindows)) { throw 'A verificação integrada de atualizações exige Windows.' }
    try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
    $state = Get-AutoRunnerAutoUpdateState -SupportDir $SupportDir
    $current = Get-AutoRunnerCurrentReleaseDescriptor
    $repo = $script:AutoRunnerRepository
    $uri = 'https://api.github.com/repos/' + $repo + '/releases?per_page=20'
    $userAgent = 'SQLBackupAndFTP-AutoRunner/' + $script:AutoRunnerVersion

    function New-UpdateResultObject {
        param($Descriptor, [string]$Tag, [string]$Name, [string]$PublishedAt, [string]$HtmlUrl, [string]$ReleaseNotes, [string]$SetupName, [string]$SetupUrl, [string]$SumUrl)
        return [pscustomobject]@{
            IsUpdateAvailable = $true
            Current = $current.Display
            Tag = $Tag
            Version = $Descriptor.Version.ToString(3)
            Channel = $Descriptor.Channel
            DisplayVersion = $Descriptor.Display
            Name = $Name
            PublishedAt = $PublishedAt
            HtmlUrl = $HtmlUrl
            SetupAssetName = $SetupName
            SetupDownloadUrl = $SetupUrl
            ChecksumDownloadUrl = $SumUrl
            ReleaseNotes = $ReleaseNotes
            Descriptor = $Descriptor
        }
    }

    function New-NoUpdateResultObject {
        return [pscustomobject]@{
            IsUpdateAvailable = $false; Current = $current.Display; Tag = ''; Version = $script:AutoRunnerVersion
            Channel = $script:AutoRunnerReleaseChannel; DisplayVersion = $current.Display; Name = ''; PublishedAt = ''
            HtmlUrl = ''; SetupAssetName = ''; SetupDownloadUrl = ''; ChecksumDownloadUrl = ''; ReleaseNotes = ''; Descriptor = $current
        }
    }

    $releases = $null
    $newEtag = [string]$state.ETag
    $notModified = $false
    $rateLimited = $false

    $req = [System.Net.HttpWebRequest]::Create($uri)
    $req.Method = 'GET'
    $req.UserAgent = $userAgent
    $req.Accept = 'application/vnd.github+json'
    $req.Timeout = [Math]::Max(2000, $TimeoutSeconds * 1000)
    $req.ReadWriteTimeout = [Math]::Max(2000, $TimeoutSeconds * 1000)
    if (-not $BypassCache -and -not [string]::IsNullOrWhiteSpace([string]$state.ETag)) {
        $req.Headers.Add('If-None-Match', [string]$state.ETag)
    }

    try {
        $resp = [System.Net.HttpWebResponse]$req.GetResponse()
        try {
            $respEtag = [string]$resp.Headers['ETag']
            if (-not [string]::IsNullOrWhiteSpace($respEtag)) { $newEtag = $respEtag }
            $reader = New-Object IO.StreamReader($resp.GetResponseStream(), [Text.Encoding]::UTF8)
            try { $body = $reader.ReadToEnd() } finally { $reader.Dispose() }
            if (-not [string]::IsNullOrWhiteSpace($body)) {
                $parsedReleases = $body | ConvertFrom-Json
                if ($null -eq $parsedReleases) { $releases = @() }
                elseif ($parsedReleases -is [System.Array]) { $releases = $parsedReleases }
                else { $releases = @($parsedReleases) }
            }
            else { $releases = @() }
        } finally { $resp.Dispose() }
    }
    catch [System.Net.WebException] {
        $webResp = $_.Exception.Response
        if ($webResp) {
            $statusCode = [int]$webResp.StatusCode
            if ($statusCode -eq 304) {
                $notModified = $true
            }
            elseif ($statusCode -in @(403, 429)) {
                $rateLimited = $true
            }
            else {
                $state.FailureCount = [int]$state.FailureCount + 1
                $backoffSec = [Math]::Min(21600, [int](300 * [Math]::Pow(2, [Math]::Min(6, $state.FailureCount - 1))))
                $state.BackoffUntilUtc = [DateTime]::UtcNow.AddSeconds($backoffSec).ToString('o')
                Save-AutoRunnerAutoUpdateState -State $state -SupportDir $SupportDir
                throw
            }
            try { $webResp.Dispose() } catch {}
        }
        else {
            $state.FailureCount = [int]$state.FailureCount + 1
            $backoffSec = [Math]::Min(21600, [int](300 * [Math]::Pow(2, [Math]::Min(6, $state.FailureCount - 1))))
            $state.BackoffUntilUtc = [DateTime]::UtcNow.AddSeconds($backoffSec).ToString('o')
            Save-AutoRunnerAutoUpdateState -State $state -SupportDir $SupportDir
            throw
        }
    }

    $intervalSec = Get-AutoRunnerRandomUpdateIntervalSeconds
    $nowUtc = [DateTime]::UtcNow

    if ($notModified) {
        $state.LastCheckUtc = $nowUtc.ToString('o')
        $state.IntervalSeconds = $intervalSec
        $state.NextCheckUtc = $nowUtc.AddSeconds($intervalSec).ToString('o')
        $state.FailureCount = 0
        $state.BackoffUntilUtc = ''
        Save-AutoRunnerAutoUpdateState -State $state -SupportDir $SupportDir
        try { Set-AutoRunnerUserSettings -LastUpdateCheckUtc $nowUtc.ToString('o') } catch {}
        if (-not [string]::IsNullOrWhiteSpace([string]$state.CachedTag)) {
            $cachedDesc = ConvertTo-AutoRunnerReleaseDescriptor -Tag ([string]$state.CachedTag)
            if ($cachedDesc -and ($IncludePrerelease -or $cachedDesc.Channel -eq 'Stable') -and (Compare-AutoRunnerReleaseDescriptor -Left $cachedDesc -Right $current) -gt 0) {
                $names = Resolve-AutoRunnerReleaseAssetNames -Tag ([string]$state.CachedTag)
                $dlBase = 'https://github.com/' + $repo + '/releases/download/' + [Uri]::EscapeDataString([string]$state.CachedTag) + '/'
                $html = if (-not [string]::IsNullOrWhiteSpace([string]$state.CachedReleaseUrl)) { [string]$state.CachedReleaseUrl } else { 'https://github.com/' + $repo + '/releases/tag/' + [Uri]::EscapeDataString([string]$state.CachedTag) }
                return (New-UpdateResultObject -Descriptor $cachedDesc -Tag ([string]$state.CachedTag) -Name ([string]$state.CachedTag) -PublishedAt '' -HtmlUrl $html -ReleaseNotes '' -SetupName $names.AssetName -SetupUrl ($dlBase + $names.AssetName) -SumUrl ($dlBase + 'SHA256SUMS.txt'))
            }
        }
        return (New-NoUpdateResultObject)
    }

    if ($rateLimited) {
        # Fallback without GitHub API token: follow redirect from releases/latest.
        $latestUrl = 'https://github.com/' + $repo + '/releases/latest'
        $redirectReq = [System.Net.HttpWebRequest]::Create($latestUrl)
        $redirectReq.Method = 'HEAD'
        $redirectReq.UserAgent = $userAgent
        $redirectReq.AllowAutoRedirect = $false
        $redirectReq.Timeout = [Math]::Max(2000, $TimeoutSeconds * 1000)
        $location = ''
        try {
            $redirectResp = [System.Net.HttpWebResponse]$redirectReq.GetResponse()
            try {
                $location = [string]$redirectResp.Headers['Location']
                if ([string]::IsNullOrWhiteSpace($location) -and $redirectResp.ResponseUri) { $location = [string]$redirectResp.ResponseUri.AbsoluteUri }
            } finally { $redirectResp.Dispose() }
        }
        catch [System.Net.WebException] {
            $errResp = $_.Exception.Response
            if ($errResp) {
                try { $location = [string]$errResp.Headers['Location'] } catch {}
                try { $errResp.Dispose() } catch {}
            }
        }
        $tagMatch = [regex]::Match($location, '/releases/tag/([^/?#]+)/?$')
        if (-not $tagMatch.Success) {
            $state.FailureCount = [int]$state.FailureCount + 1
            $backoffSec = [Math]::Min(21600, [int](300 * [Math]::Pow(2, [Math]::Min(6, $state.FailureCount - 1))))
            $state.BackoffUntilUtc = $nowUtc.AddSeconds($backoffSec).ToString('o')
            Save-AutoRunnerAutoUpdateState -State $state -SupportDir $SupportDir
            throw 'Limite da API do GitHub atingido e o fallback de releases/latest não retornou tag válida.'
        }
        $fallbackTag = [Uri]::UnescapeDataString($tagMatch.Groups[1].Value)
        $fallbackDesc = ConvertTo-AutoRunnerReleaseDescriptor -Tag $fallbackTag
        $state.LastCheckUtc = $nowUtc.ToString('o')
        $state.IntervalSeconds = $intervalSec
        $state.NextCheckUtc = $nowUtc.AddSeconds($intervalSec).ToString('o')
        $state.FailureCount = 0
        $state.BackoffUntilUtc = ''
        if ($fallbackDesc) {
            $state.CachedTag = $fallbackTag
            $state.CachedReleaseUrl = 'https://github.com/' + $repo + '/releases/tag/' + [Uri]::EscapeDataString($fallbackTag)
        }
        Save-AutoRunnerAutoUpdateState -State $state -SupportDir $SupportDir
        try { Set-AutoRunnerUserSettings -LastUpdateCheckUtc $nowUtc.ToString('o') } catch {}
        if ($fallbackDesc -and ($IncludePrerelease -or $fallbackDesc.Channel -eq 'Stable') -and (Compare-AutoRunnerReleaseDescriptor -Left $fallbackDesc -Right $current) -gt 0) {
            $names = Resolve-AutoRunnerReleaseAssetNames -Tag $fallbackTag
            $dlBase = 'https://github.com/' + $repo + '/releases/download/' + [Uri]::EscapeDataString($fallbackTag) + '/'
            return (New-UpdateResultObject -Descriptor $fallbackDesc -Tag $fallbackTag -Name $fallbackTag -PublishedAt '' -HtmlUrl $state.CachedReleaseUrl -ReleaseNotes '' -SetupName $names.AssetName -SetupUrl ($dlBase + $names.AssetName) -SumUrl ($dlBase + 'SHA256SUMS.txt'))
        }
        return (New-NoUpdateResultObject)
    }

    # Only advance the automatic-check timestamp after GitHub answered successfully.
    # Offline/proxy/DNS failures must not suppress the next startup check.
    try { Set-AutoRunnerUserSettings -LastUpdateCheckUtc $nowUtc.ToString('o') } catch {}
    $candidates = [System.Collections.Generic.List[object]]::new()
    $bestOverallTag = ''
    $bestOverallUrl = ''
    $bestOverallDescriptor = $null
    foreach ($release in @($releases)) {
        if ([bool](Get-AutoRunnerPropertyValue -InputObject $release -Name 'draft' -Default $false)) { continue }
        $prerelease = [bool](Get-AutoRunnerPropertyValue -InputObject $release -Name 'prerelease' -Default $false)
        if ($prerelease -and -not $IncludePrerelease) { continue }
        $tag = [string](Get-AutoRunnerPropertyValue -InputObject $release -Name 'tag_name' -Default '')
        if ([string]::IsNullOrWhiteSpace($tag)) { continue }
        $descriptor = ConvertTo-AutoRunnerReleaseDescriptor -Tag $tag
        if (-not $descriptor) { continue }
        $assets = @(Get-AutoRunnerPropertyValue -InputObject $release -Name 'assets' -Default @())
        $names = Resolve-AutoRunnerReleaseAssetNames -Tag $tag
        $setupAsset = $assets | Where-Object { [string](Get-AutoRunnerPropertyValue -InputObject $_ -Name 'name' -Default '') -ieq $names.AssetName } | Select-Object -First 1
        $sumAsset = $assets | Where-Object { [string](Get-AutoRunnerPropertyValue -InputObject $_ -Name 'name' -Default '') -ieq 'SHA256SUMS.txt' } | Select-Object -First 1
        if (-not $setupAsset -or -not $sumAsset) { continue }
        if ($null -eq $bestOverallDescriptor -or (Compare-AutoRunnerReleaseDescriptor -Left $descriptor -Right $bestOverallDescriptor) -gt 0) {
            $bestOverallDescriptor = $descriptor
            $bestOverallTag = $tag
            $bestOverallUrl = [string](Get-AutoRunnerPropertyValue -InputObject $release -Name 'html_url' -Default '')
        }
        if ((Compare-AutoRunnerReleaseDescriptor -Left $descriptor -Right $current) -le 0) { continue }
        $candidates.Add((New-UpdateResultObject -Descriptor $descriptor -Tag $tag -Name ([string](Get-AutoRunnerPropertyValue -InputObject $release -Name 'name' -Default $tag)) -PublishedAt ([string](Get-AutoRunnerPropertyValue -InputObject $release -Name 'published_at' -Default '')) -HtmlUrl ([string](Get-AutoRunnerPropertyValue -InputObject $release -Name 'html_url' -Default '')) -ReleaseNotes ([string](Get-AutoRunnerPropertyValue -InputObject $release -Name 'body' -Default '')) -SetupName $names.AssetName -SetupUrl ([string](Get-AutoRunnerPropertyValue -InputObject $setupAsset -Name 'browser_download_url' -Default '')) -SumUrl ([string](Get-AutoRunnerPropertyValue -InputObject $sumAsset -Name 'browser_download_url' -Default ''))))
    }

    $state.ETag = $newEtag
    $state.CachedTag = $bestOverallTag
    $state.CachedReleaseUrl = $bestOverallUrl
    $state.LastCheckUtc = $nowUtc.ToString('o')
    $state.IntervalSeconds = $intervalSec
    $state.NextCheckUtc = $nowUtc.AddSeconds($intervalSec).ToString('o')
    $state.FailureCount = 0
    $state.BackoffUntilUtc = ''
    Save-AutoRunnerAutoUpdateState -State $state -SupportDir $SupportDir

    $selected = $null
    foreach ($candidate in $candidates) { if ($null -eq $selected -or (Compare-AutoRunnerReleaseDescriptor -Left $candidate.Descriptor -Right $selected.Descriptor) -gt 0) { $selected = $candidate } }
    if ($selected) { return $selected }
    return (New-NoUpdateResultObject)
}

function Test-AutoRunnerBackupJobActive {
    [CmdletBinding()]
    param([string]$SupportDir = $script:DefaultSupportDir)
    $configPath = Join-Path $SupportDir 'config.json'
    try {
        if (Test-Path -LiteralPath $configPath -PathType Leaf) {
            $cfg = Read-AutoRunnerJson -Path $configPath -AllowMissing
            $installId = [string](Get-AutoRunnerPropertyValue -InputObject $cfg -Name 'InstallId' -Default '')
            if (-not [string]::IsNullOrWhiteSpace($installId)) {
                $mutexName = 'Global\SQLBackupAndFTPAutoRunner-' + ($installId -replace '[^A-Za-z0-9-]','')
                $existingMutex = $null
                try {
                    if ([Threading.Mutex]::TryOpenExisting($mutexName, [ref]$existingMutex)) {
                        try {
                            $acquired = $false
                            try { $acquired = $existingMutex.WaitOne(0) }
                            catch [Threading.AbandonedMutexException] { $acquired = $true }
                            if ($acquired) {
                                try { $existingMutex.ReleaseMutex() } catch {}
                            } else {
                                return $true
                            }
                        } finally { $existingMutex.Dispose() }
                    }
                }
                catch [UnauthorizedAccessException] {
                    return $true
                }
                catch {}
            }
        }
    } catch {}
    try {
        foreach ($proc in @(Get-CimInstance Win32_Process -Filter "Name='SqlBak.Job.Cli.exe' OR Name='powershell.exe'" -ErrorAction SilentlyContinue)) {
            $procId = [int]$proc.ProcessId
            if ($procId -eq $PID) { continue }
            $name = [string]$proc.Name
            if ($name -ieq 'SqlBak.Job.Cli.exe') { return $true }
            $cmd = [string]$proc.CommandLine
            if (-not [string]::IsNullOrWhiteSpace($cmd) -and $cmd.IndexOf('Run-SQLBackupAndFTPJob.ps1', [StringComparison]::OrdinalIgnoreCase) -ge 0) {
                return $true
            }
        }
    } catch {}
    return $false
}

function Register-AutoRunnerAutoUpdateTask {
    [CmdletBinding()]
    param(
        [string]$ApplicationDir,
        [string]$SupportDir = $script:DefaultSupportDir
    )
    if (-not (Test-AutoRunnerAdministrator)) { throw 'Administrador necessário para registrar tarefa de atualização automática.' }
    $checker = $null
    if (-not [string]::IsNullOrWhiteSpace($ApplicationDir)) {
        $candidate = Join-Path $ApplicationDir 'scripts\Check-Updates.ps1'
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { $checker = $candidate }
    }
    if (-not $checker) {
        $appDir = Get-AutoRunnerApplicationInstallDir
        if ($appDir) {
            $candidate = Join-Path $appDir 'scripts\Check-Updates.ps1'
            if (Test-Path -LiteralPath $candidate -PathType Leaf) { $checker = $candidate }
        }
    }
    if (-not $checker) {
        $candidate = Join-Path $SupportDir 'scripts\Check-Updates.ps1'
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { $checker = $candidate }
    }
    if (-not $checker) { return $null }

    $taskName = 'SQLBackupAndFTP AutoRunner AutoUpdate'
    $taskPath = '\Alpha Software\'
    $powershell = Get-AutoRunnerWindowsPowerShellPath
    $arguments = Join-AutoRunnerProcessArguments -Arguments @('-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-File',$checker,'-Silent','-AutoApply','-RelaunchGuiIfRunning','-SupportDir',$SupportDir)
    $action = New-ScheduledTaskAction -Execute $powershell -Argument $arguments -WorkingDirectory (Join-Path $env:SystemRoot 'System32')
    $bootTrigger = New-ScheduledTaskTrigger -AtStartup
    $bootTrigger.Delay = 'PT5M'
    $hourlyTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(15) -RepetitionInterval (New-TimeSpan -Hours 1)
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
    Ensure-AutoRunnerTaskFolder -TaskPath $taskPath
    $task = New-ScheduledTask -Action $action -Trigger @($bootTrigger, $hourlyTrigger) -Principal $principal -Settings $settings -Description ('Verifica e aplica atualizações silenciosas do AutoRunner {0}.' -f $script:AutoRunnerVersion)
    Register-ScheduledTask -TaskName $taskName -TaskPath $taskPath -InputObject $task -Force | Out-Null
    return Get-ScheduledTask -TaskName $taskName -TaskPath $taskPath
}

function Get-AutoRunnerPropertyValue {
    param(
        [Parameter(Mandatory = $true)][AllowNull()]$InputObject,
        [Parameter(Mandatory = $true)][string]$Name,
        $Default = $null
    )
    if ($null -eq $InputObject) { return $Default }
    if ($InputObject -is [System.Collections.IDictionary]) {
        if ($InputObject.Contains($Name)) { return $InputObject[$Name] }
        foreach ($k in $InputObject.Keys) {
            if ([string]$k -ieq $Name) { return $InputObject[$k] }
        }
        return $Default
    }
    $property = $InputObject.PSObject.Properties[$Name]
    if ($null -eq $property) { return $Default }
    return $property.Value
}

function ConvertTo-AutoRunnerBoolean {
    [CmdletBinding()]
    param(
        [AllowNull()]$Value,
        [bool]$Default = $false,
        [string]$Name = 'valor booleano'
    )
    if ($null -eq $Value) { return $Default }
    if ($Value -is [bool]) { return [bool]$Value }
    if ($Value -is [byte] -or $Value -is [int16] -or $Value -is [int32] -or $Value -is [int64]) {
        if ([int64]$Value -eq 0) { return $false }
        if ([int64]$Value -eq 1) { return $true }
    }
    $text = ([string]$Value).Trim()
    if ($text -match '^(?i:true|1|sim|s|yes|y)$') { return $true }
    if ($text -match '^(?i:false|0|nao|não|n|no)$') { return $false }
    throw "Valor inválido para ${Name}: '$Value'."
}

function Invoke-AutoRunnerFileReplaceWithRetry {
    param(
        [Parameter(Mandatory = $true)][string]$TempPath,
        [Parameter(Mandatory = $true)][string]$DestinationPath,
        [Parameter(Mandatory = $true)][string]$BackupPath
    )
    $lastError = $null
    for ($attempt = 1; $attempt -le 6; $attempt++) {
        try {
            [IO.File]::Replace($TempPath, $DestinationPath, $BackupPath, $true)
            return
        }
        catch [IO.IOException] {
            $lastError = $_.Exception
            if ($attempt -lt 6) { Start-Sleep -Milliseconds (50 * $attempt) }
        }
    }
    try {
        Copy-Item -LiteralPath $DestinationPath -Destination $BackupPath -Force
        Move-Item -LiteralPath $TempPath -Destination $DestinationPath -Force
    }
    catch {
        if ($lastError) { throw $lastError }
        throw
    }
}

function Copy-AutoRunnerFileAtomic {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$Source,
        [Parameter(Mandatory = $true)][string]$Destination
    )
    if (-not (Test-Path -LiteralPath $Source -PathType Leaf)) { throw "Arquivo de origem ausente: $Source" }
    $directory = Split-Path -Parent $Destination
    if (-not (Test-Path -LiteralPath $directory)) { New-Item -ItemType Directory -Path $directory -Force | Out-Null }
    $temp = Join-Path $directory ('.{0}.{1}.new' -f ([IO.Path]::GetFileName($Destination)), [Guid]::NewGuid().ToString('N'))
    $replaceBackup = Join-Path $directory ('.{0}.{1}.old' -f ([IO.Path]::GetFileName($Destination)), [Guid]::NewGuid().ToString('N'))
    try {
        Copy-Item -LiteralPath $Source -Destination $temp -Force
        if (Test-Path -LiteralPath $Destination -PathType Leaf) {
            Invoke-AutoRunnerFileReplaceWithRetry -TempPath $temp -DestinationPath $Destination -BackupPath $replaceBackup
        }
        else { Move-Item -LiteralPath $temp -Destination $Destination -Force }
    }
    catch {
        if ((Test-Path -LiteralPath $replaceBackup -PathType Leaf) -and -not (Test-Path -LiteralPath $Destination -PathType Leaf)) {
            Move-Item -LiteralPath $replaceBackup -Destination $Destination -Force -ErrorAction SilentlyContinue
        }
        throw
    }
    finally {
        Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $replaceBackup -Force -ErrorAction SilentlyContinue
    }
}

function Copy-AutoRunnerTreeSafe {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$Source,
        [Parameter(Mandatory = $true)][string]$Destination
    )
    if (-not (Test-Path -LiteralPath $Source -PathType Container)) { throw "Diretório de origem ausente: $Source" }
    if (Test-AutoRunnerTreeHasReparsePoint -Path $Source) { throw "Cópia recusada: a árvore contém junction ou link simbólico: $Source" }
    New-Item -ItemType Directory -Path $Destination -Force | Out-Null
    foreach ($item in @(Get-ChildItem -LiteralPath $Source -Force -ErrorAction Stop)) {
        $target = Join-Path $Destination $item.Name
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "Reparse point recusado: $($item.FullName)" }
        if ($item.PSIsContainer) { Copy-AutoRunnerTreeSafe -Source $item.FullName -Destination $target }
        else { Copy-Item -LiteralPath $item.FullName -Destination $target -Force }
    }
}

function ConvertTo-AutoRunnerProcessArgument {
    param([AllowNull()][string]$Value)
    if ($null -eq $Value -or $Value.Length -eq 0) { return '""' }
    if ($Value -notmatch '[\s"]') { return $Value }
    $builder = New-Object Text.StringBuilder
    [void]$builder.Append('"')
    $backslashes = 0
    foreach ($character in $Value.ToCharArray()) {
        if ($character -eq '\') { $backslashes++; continue }
        if ($character -eq '"') {
            [void]$builder.Append(('\' * (($backslashes * 2) + 1)))
            [void]$builder.Append('"')
            $backslashes = 0
            continue
        }
        if ($backslashes -gt 0) { [void]$builder.Append(('\' * $backslashes)); $backslashes = 0 }
        [void]$builder.Append($character)
    }
    if ($backslashes -gt 0) { [void]$builder.Append(('\' * ($backslashes * 2))) }
    [void]$builder.Append('"')
    return $builder.ToString()
}

function Join-AutoRunnerProcessArguments {
    param([Parameter(Mandatory = $true)][object[]]$Arguments)
    return (($Arguments | ForEach-Object { ConvertTo-AutoRunnerProcessArgument -Value ([string]$_) }) -join ' ')
}

function Invoke-AutoRunnerNativeProcess {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [string[]]$Arguments = @(),
        [int]$TimeoutMilliseconds = 0,
        [string]$WorkingDirectory = ''
    )
    if (-not (Test-Path -LiteralPath $FilePath -PathType Leaf)) { throw "Executável não encontrado: $FilePath" }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $FilePath
    $psi.Arguments = if ($Arguments.Count -gt 0) { Join-AutoRunnerProcessArguments -Arguments $Arguments } else { '' }
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    if (-not [string]::IsNullOrWhiteSpace($WorkingDirectory)) { $psi.WorkingDirectory = $WorkingDirectory }

    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $psi
    try {
        if (-not $process.Start()) { throw "Falha ao iniciar processo: $FilePath" }
        $stdoutTask = $process.StandardOutput.ReadToEndAsync()
        $stderrTask = $process.StandardError.ReadToEndAsync()
        if ($TimeoutMilliseconds -gt 0) {
            if (-not $process.WaitForExit($TimeoutMilliseconds)) {
                try { $process.Kill() } catch {}
                throw "Tempo limite excedido ao executar '$FilePath'."
            }
            $process.WaitForExit()
        }
        else {
            $process.WaitForExit()
        }
        $stdout = $stdoutTask.GetAwaiter().GetResult()
        $stderr = $stderrTask.GetAwaiter().GetResult()
        $exitCode = [int]$process.ExitCode
        $lines = [System.Collections.Generic.List[string]]::new()
        foreach ($chunk in @($stdout, $stderr)) {
            if ([string]::IsNullOrEmpty($chunk)) { continue }
            foreach ($line in @($chunk -split "`r?`n")) {
                $lines.Add([string]$line)
            }
        }
        return [pscustomobject]@{
            ExitCode = $exitCode
            StdOut = $stdout
            StdErr = $stderr
            Output = @($lines)
        }
    }
    finally {
        $process.Dispose()
    }
}

function New-AutoRunnerSharedMutex {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$Name
    )
    $authRights = [Security.AccessControl.MutexRights]::Synchronize -bor [Security.AccessControl.MutexRights]::Modify
    $existing = $null
    if ([Threading.Mutex]::TryOpenExisting($Name, $authRights, [ref]$existing)) {
        return [pscustomobject]@{
            Mutex = $existing
            CreatedNew = $false
        }
    }
    $security = New-Object Security.AccessControl.MutexSecurity
    $full = [Security.AccessControl.MutexRights]::FullControl
    $allow = [Security.AccessControl.AccessControlType]::Allow
    foreach ($sidText in @('S-1-5-18','S-1-5-32-544')) {
        $sid = New-Object Security.Principal.SecurityIdentifier($sidText)
        $security.AddAccessRule((New-Object Security.AccessControl.MutexAccessRule($sid, $full, $allow)))
    }
    $authSid = New-Object Security.Principal.SecurityIdentifier('S-1-5-11')
    $security.AddAccessRule((New-Object Security.AccessControl.MutexAccessRule($authSid, $authRights, $allow)))
    $createdNew = $false
    $mutex = New-Object Threading.Mutex($false, $Name, [ref]$createdNew, $security)
    return [pscustomobject]@{
        Mutex = $mutex
        CreatedNew = $createdNew
    }
}

function Test-AutoRunnerIsWindows {
    if ($PSVersionTable.PSVersion.Major -le 5) { return $true }
    return [bool]$IsWindows
}

function Test-AutoRunnerAdministrator {
    if (-not (Test-AutoRunnerIsWindows)) { return $false }
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-AutoRunnerWindowsPowerShellPath {
    $candidate = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    if (Test-Path -LiteralPath $candidate) { return $candidate }
    return 'powershell.exe'
}

function ConvertTo-AutoRunnerSafeFileName {
    param([Parameter(Mandatory = $true)][string]$Value)
    $invalid = [IO.Path]::GetInvalidFileNameChars()
    $chars = $Value.ToCharArray() | ForEach-Object {
        if ($invalid -contains $_) { '_' } else { $_ }
    }
    $result = (-join $chars).Trim().TrimEnd('.')
    if ([string]::IsNullOrWhiteSpace($result)) { return 'item' }
    if ($result.Length -gt 80) { $result = $result.Substring(0, 80).TrimEnd() }
    return $result
}

function Get-AutoRunnerStringHash {
    param([AllowNull()][string]$Value, [ValidateRange(4, 64)][int]$Length = 12)
    if ($null -eq $Value) { $Value = '' }
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes($Value)
        $hash = -join ($sha.ComputeHash($bytes) | ForEach-Object { $_.ToString('x2') })
        return $hash.Substring(0, [Math]::Min($Length, $hash.Length))
    }
    finally { $sha.Dispose() }
}

function Get-AutoRunnerJobArtifactName {
    param([Parameter(Mandatory = $true)][string]$JobName)
    $safe = ConvertTo-AutoRunnerSafeFileName -Value $JobName
    return ('{0}-{1}' -f $safe, (Get-AutoRunnerStringHash -Value $JobName -Length 10))
}

function Invoke-AutoRunnerLogRotation {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [ValidateRange(1, 1024)][int]$MaxSizeMB = 10,
        [ValidateRange(1, 50)][int]$KeepFiles = 5,
        [ValidateRange(1, 3650)][int]$RetentionDays = 90
    )

    try {
        $directory = Split-Path -Parent $Path
        if ([string]::IsNullOrWhiteSpace($directory)) { $directory = (Get-Location).Path }
        if (-not (Test-Path -LiteralPath $directory)) {
            New-Item -ItemType Directory -Path $directory -Force | Out-Null
        }

        $base = [IO.Path]::GetFileNameWithoutExtension($Path)
        $ext = [IO.Path]::GetExtension($Path)
        Get-ChildItem -LiteralPath $directory -File -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -like ($base + '.*' + $ext) -and $_.LastWriteTime -lt (Get-Date).AddDays(-$RetentionDays) } |
            Remove-Item -Force -ErrorAction SilentlyContinue

        if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return }
        $maxBytes = [int64]$MaxSizeMB * 1MB
        if ((Get-Item -LiteralPath $Path).Length -lt $maxBytes) { return }

        $oldest = '{0}.{1}{2}' -f (Join-Path $directory $base), $KeepFiles, $ext
        Remove-Item -LiteralPath $oldest -Force -ErrorAction SilentlyContinue
        for ($index = $KeepFiles - 1; $index -ge 1; $index--) {
            $source = '{0}.{1}{2}' -f (Join-Path $directory $base), $index, $ext
            $target = '{0}.{1}{2}' -f (Join-Path $directory $base), ($index + 1), $ext
            if (Test-Path -LiteralPath $source) { Move-Item -LiteralPath $source -Destination $target -Force }
        }
        $first = '{0}.1{1}' -f (Join-Path $directory $base), $ext
        Move-Item -LiteralPath $Path -Destination $first -Force
    }
    catch {
        # Falha de rotação nunca deve impedir um backup. O chamador ainda tentará escrever.
        return
    }
}

function Write-AutoRunnerLog {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][string]$Message,
        [ValidateSet('TRACE','INFO','WARN','ERROR','SUCCESS')][string]$Level = 'INFO',
        [string]$Component = 'AutoRunner',
        [switch]$NoConsole,
        [int]$MaxSizeMB = 10,
        [int]$KeepFiles = 5,
        [int]$RetentionDays = 90
    )

    $line = '{0} [{1}] [{2}] {3}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss.fff'), $Level, $Component, $Message
    $directory = Split-Path -Parent $Path
    if ([string]::IsNullOrWhiteSpace($directory)) { $directory = (Get-Location).Path }
    if (-not (Test-Path -LiteralPath $directory)) { New-Item -ItemType Directory -Path $directory -Force | Out-Null }

    $mutexName = 'Global\SQLBackupAndFTPAuto_Log_' + (Get-AutoRunnerStringHash -Value ([IO.Path]::GetFullPath($Path).ToLowerInvariant()) -Length 24)
    $mutex = $null
    $lockTaken = $false
    try {
        try {
            $mutex = (New-AutoRunnerSharedMutex -Name $mutexName).Mutex
        }
        catch [UnauthorizedAccessException] {
            $fallbackName = 'Local\SQLBackupAndFTPAuto_Log_' + (Get-AutoRunnerStringHash -Value ([IO.Path]::GetFullPath($Path).ToLowerInvariant()) -Length 24)
            $mutex = New-Object Threading.Mutex($false, $fallbackName)
        }
        try { $lockTaken = $mutex.WaitOne([TimeSpan]::FromSeconds(15)) }
        catch [Threading.AbandonedMutexException] { $lockTaken = $true }
        if (-not $lockTaken) { throw "Não foi possível obter bloqueio para o log '$Path'." }
        Invoke-AutoRunnerLogRotation -Path $Path -MaxSizeMB $MaxSizeMB -KeepFiles $KeepFiles -RetentionDays $RetentionDays
        Add-Content -LiteralPath $Path -Value $line -Encoding UTF8
    }
    finally {
        if ($lockTaken -and $mutex) { try { $mutex.ReleaseMutex() } catch {} }
        if ($mutex) { $mutex.Dispose() }
    }

    if (-not $NoConsole) {
        $color = 'Gray'
        switch ($Level) {
            'SUCCESS' { $color = 'Green' }
            'WARN' { $color = 'Yellow' }
            'ERROR' { $color = 'Red' }
            'TRACE' { $color = 'DarkGray' }
        }
        Write-Host $line -ForegroundColor $color
    }
}

function Write-AutoRunnerJsonAtomic {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]$InputObject,
        [Parameter(Mandatory = $true)][string]$Path,
        [ValidateRange(2, 100)][int]$Depth = 20,
        [switch]$CreateBackup
    )

    $directory = Split-Path -Parent $Path
    if ([string]::IsNullOrWhiteSpace($directory)) { $directory = (Get-Location).Path }
    if (-not (Test-Path -LiteralPath $directory)) { New-Item -ItemType Directory -Path $directory -Force | Out-Null }

    $json = $InputObject | ConvertTo-Json -Depth $Depth
    if ([string]::IsNullOrWhiteSpace($json)) { throw "Serialização JSON vazia para '$Path'." }
    # Valida o JSON serializado antes de tocar no arquivo de backup ou no destino.
    [void]($json | ConvertFrom-Json)

    $backup = $Path + '.bak'
    $temp = Join-Path $directory ('.{0}.{1}.tmp' -f ([IO.Path]::GetFileName($Path)), [Guid]::NewGuid().ToString('N'))
    $replaceBackup = Join-Path $directory ('.{0}.{1}.replace.bak' -f ([IO.Path]::GetFileName($Path)), [Guid]::NewGuid().ToString('N'))
    try {
        [IO.File]::WriteAllText($temp, $json, (New-Object Text.UTF8Encoding($false)))
        [void]((Get-Content -LiteralPath $temp -Raw -Encoding UTF8) | ConvertFrom-Json)
        if ($CreateBackup -and (Test-Path -LiteralPath $Path -PathType Leaf)) {
            Copy-Item -LiteralPath $Path -Destination $backup -Force
        }
        if (Test-Path -LiteralPath $Path -PathType Leaf) {
            Invoke-AutoRunnerFileReplaceWithRetry -TempPath $temp -DestinationPath $Path -BackupPath $replaceBackup
        }
        else { Move-Item -LiteralPath $temp -Destination $Path -Force }
    }
    catch {
        if ((Test-Path -LiteralPath $replaceBackup) -and -not (Test-Path -LiteralPath $Path)) {
            Move-Item -LiteralPath $replaceBackup -Destination $Path -Force -ErrorAction SilentlyContinue
        }
        throw
    }
    finally {
        Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $replaceBackup -Force -ErrorAction SilentlyContinue
    }
}

function Read-AutoRunnerJson {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$Path, [switch]$AllowMissing)
    if (-not (Test-Path -LiteralPath $Path)) {
        if ($AllowMissing) { return $null }
        throw "Arquivo JSON nao encontrado: $Path"
    }
    $raw = Get-Content -LiteralPath $Path -Raw -Encoding UTF8
    if ([string]::IsNullOrWhiteSpace($raw)) { throw "Arquivo JSON vazio: $Path" }
    try { return $raw | ConvertFrom-Json }
    catch { throw "JSON invalido em '$Path': $($_.Exception.Message)" }
}

function Get-AutoRunnerFileHash {
    param([Parameter(Mandatory = $true)][string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToUpperInvariant()
}

function New-AutoRunnerManifest {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$RootPath,
        [Parameter(Mandatory = $true)][string[]]$RelativePaths,
        [Parameter(Mandatory = $true)][string]$OutputPath
    )

    $items = [System.Collections.Generic.List[object]]::new()
    foreach ($relative in $RelativePaths | Sort-Object -Unique) {
        $full = Join-Path $RootPath $relative
        if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { throw "Arquivo do manifesto nao encontrado: $full" }
        $items.Add([pscustomobject][ordered]@{
            Path = $relative.Replace('\','/')
            Sha256 = Get-AutoRunnerFileHash -Path $full
            Length = (Get-Item -LiteralPath $full).Length
        })
    }
    $manifest = [pscustomobject][ordered]@{
        Product = 'SQLBackupAndFTP AutoRunner'
        Version = $script:AutoRunnerVersion
        CreatedAtUtc = [DateTime]::UtcNow.ToString('o')
        Files = @($items)
    }
    Write-AutoRunnerJsonAtomic -InputObject $manifest -Path $OutputPath -Depth 10
    return $manifest
}

function Test-AutoRunnerManifest {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$RootPath,
        [Parameter(Mandatory = $true)][string]$ManifestPath,
        [string[]]$RequiredPaths
    )
    $issues = [System.Collections.Generic.List[string]]::new()
    $defaultRequired = @(
        'modules/AutoRunner.Core.psm1',
        'scripts/Run-SQLBackupAndFTPJob.ps1',
        'scripts/Manager.ps1',
        'scripts/Install-SQLBackupAndFTP-Auto.ps1',
        'scripts/Uninstall-SQLBackupAndFTP-Auto.ps1',
        'scripts/Export-Diagnostics.ps1'
    )
    $required = if($PSBoundParameters.ContainsKey('RequiredPaths')){@($RequiredPaths)}else{@($defaultRequired)}
    if (Test-AutoRunnerPathHasReparsePoint -Path $ManifestPath -StopAtPath $RootPath) {
        $issues.Add('Manifesto ou diretório ancestral é um reparse point.')
        return [pscustomobject]@{ IsValid = $false; Issues = @($issues) }
    }
    $manifest = Read-AutoRunnerJson -Path $ManifestPath
    if ([string]$manifest.Product -ne 'SQLBackupAndFTP AutoRunner') { $issues.Add('Produto do manifesto inválido.') }
    if ([string]$manifest.Version -ne $script:AutoRunnerVersion) { $issues.Add("Versão do manifesto divergente: $($manifest.Version)") }
    $files = @($manifest.Files)
    if ($files.Count -eq 0) { $issues.Add('Manifesto sem arquivos.') }
    $seen = @{}
    foreach ($item in $files) {
        $declared = ([string](Get-AutoRunnerPropertyValue -InputObject $item -Name 'Path' -Default '')).Trim()
        if ([string]::IsNullOrWhiteSpace($declared)) { $issues.Add('Manifesto contém caminho vazio.'); continue }
        $normalized = $declared.Replace('\','/')
        while ($normalized.StartsWith('./', [StringComparison]::Ordinal)) { $normalized = $normalized.Substring(2) }
        $parts = @($normalized.Split('/') | Where-Object { $_ -ne '' })
        if ($declared -match '^[\\/]' -or $declared -match '^[A-Za-z]:' -or [string]::IsNullOrWhiteSpace($normalized) -or $parts -contains '..') {
            $issues.Add("Caminho absoluto, vazio ou traversal no manifesto: $declared")
            continue
        }
        $key = $normalized.ToLowerInvariant()
        if ($seen.ContainsKey($key)) { $issues.Add("Caminho duplicado no manifesto: $declared"); continue }
        $seen[$key] = $true
        $relative = $normalized.Replace('/','\')
        $full = Join-Path $RootPath $relative
        if (-not (Test-AutoRunnerPathIsWithin -ChildPath $full -ParentPath $RootPath)) {
            $issues.Add("Caminho inseguro no manifesto: $relative")
            continue
        }
        if (Test-AutoRunnerPathHasReparsePoint -Path $full -StopAtPath $RootPath) {
            $issues.Add("Reparse point detectado no caminho do manifesto: $relative")
            continue
        }
        if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
            $issues.Add("Arquivo ausente: $relative")
            continue
        }
        $file = Get-Item -LiteralPath $full -Force
        $expectedHash = [string](Get-AutoRunnerPropertyValue -InputObject $item -Name 'Sha256' -Default '')
        if ($expectedHash -notmatch '^[A-Fa-f0-9]{64}$') { $issues.Add("Hash inválido no manifesto: $relative"); continue }
        $hash = Get-AutoRunnerFileHash -Path $full
        if ($hash -ne $expectedHash.ToUpperInvariant()) { $issues.Add("Hash divergente: $relative") }
        $expectedLength = Get-AutoRunnerPropertyValue -InputObject $item -Name 'Length'
        if ($null -eq $expectedLength) { $issues.Add("Tamanho ausente no manifesto: $relative") }
        elseif ([int64]$expectedLength -ne [int64]$file.Length) { $issues.Add("Tamanho divergente: $relative") }
    }
    foreach ($requiredPath in $required) {
        if (-not $seen.ContainsKey($requiredPath.ToLowerInvariant())) { $issues.Add("Arquivo crítico não declarado no manifesto: $requiredPath") }
    }
    return [pscustomobject]@{ IsValid = ($issues.Count -eq 0); Issues = @($issues) }
}

function Test-AutoRunnerPackageChecksums {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$RootPath, [string]$ChecksumPath = (Join-Path $RootPath 'SHA256SUMS.txt'))
    $issues = [System.Collections.Generic.List[string]]::new()
    if (-not (Test-Path -LiteralPath $ChecksumPath -PathType Leaf)) {
        return [pscustomobject]@{ IsPresent=$false; IsValid=$false; Issues=@('SHA256SUMS.txt ausente.') }
    }
    if (Test-AutoRunnerTreeHasReparsePoint -Path $RootPath) {
        return [pscustomobject]@{ IsPresent=$true; IsValid=$false; Issues=@('O pacote contém junction ou link simbólico.') }
    }

    $seen=@{}
    foreach ($line in @(Get-Content -LiteralPath $ChecksumPath -Encoding UTF8)) {
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        if ($line -notmatch '^([A-Fa-f0-9]{64})\s+\*?(.+)$') { $issues.Add("Linha inválida em SHA256SUMS.txt: $line"); continue }
        $hash=$matches[1].ToUpperInvariant()
        $relative=$matches[2].Trim().Replace('/','\')
        if ($relative -match '^[\\/]' -or $relative -match '^[A-Za-z]:' -or $relative -match '(^|\\)\.\.(\\|$)') {
            $issues.Add("Caminho inseguro no checksum: $relative"); continue
        }
        if ([IO.Path]::GetFileName($relative) -ieq 'SHA256SUMS.txt') {
            $issues.Add('SHA256SUMS.txt não pode declarar o próprio hash.'); continue
        }
        $key=$relative.ToLowerInvariant()
        if($seen.ContainsKey($key)){$issues.Add("Caminho duplicado no checksum: $relative");continue}
        $seen[$key]=$true
        $full=Join-Path $RootPath $relative
        if(-not(Test-AutoRunnerPathIsWithin -ChildPath $full -ParentPath $RootPath)){$issues.Add("Caminho fora do pacote: $relative");continue}
        if(Test-AutoRunnerPathHasReparsePoint -Path $full -StopAtPath $RootPath){$issues.Add("Reparse point no pacote: $relative");continue}
        if(-not(Test-Path -LiteralPath $full -PathType Leaf)){$issues.Add("Arquivo ausente no pacote: $relative");continue}
        if((Get-AutoRunnerFileHash -Path $full) -ne $hash){$issues.Add("Hash divergente no pacote: $relative")}
    }
    if($seen.Count -eq 0){$issues.Add('Nenhum arquivo válido declarado no checksum.')}

    # Cada arquivo do pacote, sem exceções silenciosas, deve estar declarado.
    # O build de produção é responsável por excluir .git, resultados, logs e temporários.
    foreach($file in @(Get-ChildItem -LiteralPath $RootPath -File -Recurse -Force -ErrorAction Stop)) {
        if($file.FullName -ieq ([IO.Path]::GetFullPath($ChecksumPath))){continue}
        $relative=$file.FullName.Substring(([IO.Path]::GetFullPath($RootPath).TrimEnd('\')).Length).TrimStart('\')
        if(-not $seen.ContainsKey($relative.ToLowerInvariant())){$issues.Add("Arquivo não declarado no checksum: $relative")}
    }
    return [pscustomobject]@{IsPresent=$true;IsValid=($issues.Count -eq 0);Issues=@($issues)}
}

function Get-AutoRunnerExecutablePathFromCommandLine {
    param([string]$CommandLine)
    if ([string]::IsNullOrWhiteSpace($CommandLine)) { return $null }
    $trimmed = [Environment]::ExpandEnvironmentVariables($CommandLine.Trim())
    if ($trimmed -match '^"([^"]+)"') { return $matches[1] }
    if ($trimmed -match '^(.*?\.exe)(?:\s|$)') { return $matches[1].Trim() }
    return ($trimmed -split '\s+', 2)[0]
}

function Get-AutoRunnerFileVersion {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    try { return (Get-Item -LiteralPath $Path).VersionInfo.FileVersion }
    catch { return $null }
}

function Get-SqlBackupAndFTPServiceFast {
    [CmdletBinding()]
    param([string]$InstallDir)
    if (-not (Test-AutoRunnerIsWindows)) { return $null }
    $normalizedInstall = $null
    if (-not [string]::IsNullOrWhiteSpace($InstallDir)) {
        try { $normalizedInstall = [IO.Path]::GetFullPath($InstallDir).TrimEnd('\') } catch {}
    }
    $servicesKey = $null
    try {
        $servicesKey = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\CurrentControlSet\Services')
        if ($null -eq $servicesKey) { return $null }
        $subKeyNames = @($servicesKey.GetSubKeyNames())
        function Find-BestServiceMatch {
            param([string[]]$KeyNames)
            $matchBest = $null
            foreach ($serviceName in @($KeyNames)) {
                if ([string]::IsNullOrWhiteSpace($serviceName)) { continue }
                $sub = $null
                try {
                    $sub = $servicesKey.OpenSubKey($serviceName)
                    if ($null -eq $sub) { continue }
                    $rawImage = $sub.GetValue('ImagePath', '')
                    $pathName = if ($null -eq $rawImage) { '' } else { [string]$rawImage }
                    if ([string]::IsNullOrWhiteSpace($pathName)) { continue }
                    $path = Get-AutoRunnerExecutablePathFromCommandLine -CommandLine $pathName
                    if ([string]::IsNullOrWhiteSpace($path)) { continue }
                    $rawDisplay = $sub.GetValue('DisplayName', $serviceName)
                    $displayName = if ($null -eq $rawDisplay -or [string]::IsNullOrWhiteSpace([string]$rawDisplay)) { $serviceName } else { [string]$rawDisplay }
                    $fileName = [IO.Path]::GetFileName($path)
                    $parent = $null
                    try { $parent = [IO.Path]::GetFullPath((Split-Path -Parent $path)).TrimEnd('\') } catch {}
                    $exactExecutable = ($fileName -ieq 'SqlBak.Service.exe')
                    $sameInstall = ($normalizedInstall -and $parent -and $parent -ieq $normalizedInstall)
                    $named = ($serviceName -match '(?i)SqlBak|SQLBackupAndFTP') -or ($displayName -match '(?i)SqlBak|SQLBackupAndFTP')
                    if (-not $exactExecutable -and -not ($sameInstall -and $named)) { continue }
                    $score = 0
                    if ($exactExecutable) { $score += 100 }
                    if ($sameInstall) { $score += 80 }
                    if ($named) { $score += 20 }
                    if ($null -eq $matchBest -or $score -gt [int]$matchBest.Score) {
                        $startNum = $sub.GetValue('Start', $null)
                        $startMode = switch ([string]$startNum) {
                            '2' { 'Auto' }
                            '3' { 'Manual' }
                            '4' { 'Disabled' }
                            default { '' }
                        }
                        $matchBest = [pscustomobject]@{
                            Score = $score
                            Name = $serviceName
                            DisplayName = $displayName
                            State = ''
                            StartMode = $startMode
                            PathName = $pathName
                            ExecutablePath = $path
                        }
                    }
                } catch {}
                finally {
                    if ($null -ne $sub) { try { $sub.Dispose() } catch {} }
                }
            }
            return $matchBest
        }

        $targetedKeys = @($subKeyNames | Where-Object { $_ -match '(?i)SqlBak|SQLBackupAndFTP|Pranas' })
        $best = Find-BestServiceMatch -KeyNames $targetedKeys
        if ($null -eq $best) {
            $remainingKeys = @($subKeyNames | Where-Object { $_ -notmatch '(?i)SqlBak|SQLBackupAndFTP|Pranas' })
            $best = Find-BestServiceMatch -KeyNames $remainingKeys
        }
        if ($null -ne $best) {
            try {
                Add-Type -AssemblyName System.ServiceProcess -ErrorAction SilentlyContinue
                $sc = [System.ServiceProcess.ServiceController]::new([string]$best.Name)
                try { $best.State = [string]$sc.Status } finally { $sc.Dispose() }
            } catch {}
        }
        return $best
    } catch {
        return $null
    } finally {
        if ($null -ne $servicesKey) { try { $servicesKey.Dispose() } catch {} }
    }
}

function Get-SqlBackupAndFTPService {
    [CmdletBinding()]
    param([string]$InstallDir)
    $fast = Get-SqlBackupAndFTPServiceFast -InstallDir $InstallDir
    if ($fast) { return $fast }
    if (-not (Test-AutoRunnerIsWindows)) { return $null }
    $normalizedInstall = $null
    if (-not [string]::IsNullOrWhiteSpace($InstallDir)) {
        try { $normalizedInstall = [IO.Path]::GetFullPath($InstallDir).TrimEnd('\') } catch {}
    }
    $ranked = foreach ($service in @(Get-CimInstance Win32_Service -ErrorAction SilentlyContinue)) {
        $pathName = [string](Get-AutoRunnerPropertyValue -InputObject $service -Name 'PathName' -Default '')
        $path = Get-AutoRunnerExecutablePathFromCommandLine -CommandLine $pathName
        if ([string]::IsNullOrWhiteSpace($path)) { continue }
        $serviceName = [string](Get-AutoRunnerPropertyValue -InputObject $service -Name 'Name' -Default '')
        $displayName = [string](Get-AutoRunnerPropertyValue -InputObject $service -Name 'DisplayName' -Default '')
        $fileName = [IO.Path]::GetFileName($path)
        $parent = $null
        try { $parent = [IO.Path]::GetFullPath((Split-Path -Parent $path)).TrimEnd('\') } catch {}
        $exactExecutable = ($fileName -ieq 'SqlBak.Service.exe')
        $sameInstall = ($normalizedInstall -and $parent -and $parent -ieq $normalizedInstall)
        $named = ($serviceName -match '(?i)SqlBak|SQLBackupAndFTP') -or ($displayName -match '(?i)SqlBak|SQLBackupAndFTP')
        if (-not $exactExecutable -and -not ($sameInstall -and $named)) { continue }
        $score = 0
        if ($exactExecutable) { $score += 100 }
        if ($sameInstall) { $score += 80 }
        if ($named) { $score += 20 }
        [pscustomobject]@{
            Score=$score
            Name=$serviceName
            DisplayName=$displayName
            State=[string](Get-AutoRunnerPropertyValue -InputObject $service -Name 'State' -Default '')
            StartMode=[string](Get-AutoRunnerPropertyValue -InputObject $service -Name 'StartMode' -Default '')
            PathName=$pathName
            ExecutablePath=$path
        }
    }
    return $ranked | Sort-Object Score -Descending | Select-Object -First 1
}

function Resolve-SqlBackupAndFTPDirectory {
    [CmdletBinding()]
    param([AllowNull()][string]$Path)
    if ([string]::IsNullOrWhiteSpace($Path)) { return $null }
    try {
        $expanded = [Environment]::ExpandEnvironmentVariables($Path.Trim().Trim('"'))
        if ($expanded -match ',\s*\d+$') { $expanded = $expanded -replace ',\s*\d+$','' }
        if ([IO.Path]::GetExtension($expanded) -match '(?i)^\.(exe|dll)$') { $expanded = Split-Path -Parent $expanded }
        return [IO.Path]::GetFullPath($expanded).TrimEnd('\')
    }
    catch { return $null }
}

function Test-SqlBackupAndFTPDirectory {
    [CmdletBinding()]
    param([Parameter(Mandatory=$true)][string]$Path)
    $directory = Resolve-SqlBackupAndFTPDirectory -Path $Path
    if ([string]::IsNullOrWhiteSpace($directory) -or -not (Test-Path -LiteralPath $directory -PathType Container)) { return $null }
    $cliCandidates = @('SqlBak.Job.Cli.exe','SqlBak.Job.CLI.exe') | ForEach-Object { Join-Path $directory $_ }
    $cli = $cliCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if (-not $cli) { return $null }
    $appCandidates = @('SBF.Application.exe','SQLBackupAndFTP.exe','SqlBak.Application.exe') | ForEach-Object { Join-Path $directory $_ }
    $app = $appCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    $serviceExe = Join-Path $directory 'SqlBak.Service.exe'
    return [pscustomobject][ordered]@{
        InstallDir=$directory
        CliPath=$cli
        CliVersion=Get-AutoRunnerFileVersion -Path $cli
        AppPath=$app
        AppVersion=if($app){Get-AutoRunnerFileVersion -Path $app}else{$null}
        ServiceExecutable=if(Test-Path -LiteralPath $serviceExe -PathType Leaf){$serviceExe}else{$null}
    }
}


function Find-SqlBakCliLimited {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory=$true)][string]$Root,
        [ValidateRange(1,8)][int]$MaxDepth=5,
        [ValidateRange(100,50000)][int]$MaxDirectories=12000
    )
    $results=[System.Collections.Generic.List[string]]::new()
    if(-not(Test-Path -LiteralPath $Root -PathType Container)){return @()}
    $fullRoot=[IO.Path]::GetFullPath($Root)
    $queue=New-Object 'System.Collections.Generic.Queue[object]'
    $queue.Enqueue([pscustomobject]@{Path=$fullRoot;Depth=0})
    $visited=0
    $rootPath=[IO.Path]::GetPathRoot($fullRoot)
    while($queue.Count -gt 0 -and $visited -lt $MaxDirectories){
        $current=$queue.Dequeue();$visited++
        try{
            $cli=Join-Path $current.Path 'SqlBak.Job.Cli.exe'
            if(Test-Path -LiteralPath $cli -PathType Leaf){$results.Add($cli)}
            if($current.Depth -ge $MaxDepth){continue}
            foreach($dir in @(Get-ChildItem -LiteralPath $current.Path -Directory -Force -ErrorAction SilentlyContinue)){
                if(($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)-ne 0){continue}
                # Em busca iniciada na raiz do volume, nunca mergulhar em árvores de
                # sistema ou perfis. O objetivo é achar instalações customizadas em
                # D:\Apps, C:\Ferramentas, etc., não varrer o disco inteiro.
                if($current.Path.TrimEnd('\') -ieq $rootPath.TrimEnd('\')){
                    if($dir.Name -match '(?i)^(Windows|Users|ProgramData|System Volume Information|\$Recycle\.Bin|Recovery|PerfLogs|Documents and Settings)$'){continue}
                }
                if($dir.Name -match '(?i)^(WindowsApps|Windows Defender)$'){continue}
                $queue.Enqueue([pscustomobject]@{Path=$dir.FullName;Depth=([int]$current.Depth+1)})
            }
        }catch{}
    }
    return @($results|Select-Object -Unique)
}

function Get-AutoRunnerFixedDriveRoots {
    [CmdletBinding()]
    param()
    $roots=[System.Collections.Generic.List[string]]::new()
    try{
        foreach($drive in [IO.DriveInfo]::GetDrives()){
            try{
                if(-not $drive.IsReady){continue}
                if($drive.DriveType -ne [IO.DriveType]::Fixed){continue}
                if(Test-Path -LiteralPath $drive.RootDirectory.FullName -PathType Container){[void]$roots.Add($drive.RootDirectory.FullName)}
            }catch{}
        }
    }catch{}
    return @($roots|Select-Object -Unique)
}
function Find-SqlBackupAndFTPInstallations {
    [CmdletBinding()]
    param(
        [string]$PreferredPath,
        [switch]$DeepSearch,
        [switch]$Quick,
        [ValidateRange(1,8)][int]$SearchDepth = 4
    )
    if (-not (Test-AutoRunnerIsWindows)) { throw 'Detecção do SQLBackupAndFTP exige Windows.' }
    $candidateDirs = [System.Collections.Generic.List[object]]::new()
    function Add-SqlBakCandidate {
        param([AllowNull()][string]$Path,[string]$Source,[int]$Score)
        $full = Resolve-SqlBackupAndFTPDirectory -Path $Path
        if ([string]::IsNullOrWhiteSpace($full)) { return }
        $candidateDirs.Add([pscustomobject]@{Path=$full;Source=$Source;Score=$Score})
    }

    if (-not [string]::IsNullOrWhiteSpace($PreferredPath)) { Add-SqlBakCandidate -Path $PreferredPath -Source 'Caminho informado' -Score 1200 }
    $settings = Get-AutoRunnerUserSettings
    if (-not [string]::IsNullOrWhiteSpace($settings.PreferredSqlBackupPath)) { Add-SqlBakCandidate -Path $settings.PreferredSqlBackupPath -Source 'Preferência salva' -Score 1150 }

    $roots = @($env:ProgramFiles, ${env:ProgramFiles(x86)}) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -Unique
    foreach ($root in $roots) {
        foreach ($name in @('SQLBackupAndFTP','SQL Backup And FTP','Pranas.NET\SQLBackupAndFTP')) {
            Add-SqlBakCandidate -Path (Join-Path $root $name) -Source 'Pasta padrão' -Score 300
        }
    }

    if (-not $DeepSearch) {
        foreach ($fastCand in $candidateDirs) {
            $fastValidated = Test-SqlBackupAndFTPDirectory -Path ([string]$fastCand.Path)
            if (-not $fastValidated) { continue }
            $cliRoot = [IO.Path]::GetPathRoot([string]$fastValidated.CliPath)
            $hasReparse = $false
            try { $hasReparse = Test-AutoRunnerPathHasReparsePoint -Path ([string]$fastValidated.CliPath) -StopAtPath $cliRoot } catch { $hasReparse = $true }
            if ($hasReparse) { continue }
            $fastService = if ($Quick) { $null } else { Get-SqlBackupAndFTPServiceFast -InstallDir ([string]$fastValidated.InstallDir) }
            $fastScore = [int]$fastCand.Score
            if ($fastService) { $fastScore += 100 }
            if ($fastValidated.AppPath) { $fastScore += 25 }
            $fastVersion = [version]'0.0.0.0'
            try {
                $m = [regex]::Match([string]$fastValidated.CliVersion, '\d+(?:\.\d+){1,3}')
                if ($m.Success) { $fastVersion = [version]$m.Value }
            } catch {}
            return @([pscustomobject][ordered]@{
                Score = $fastScore
                SortableVersion = $fastVersion
                InstallDir = $fastValidated.InstallDir
                CliPath = $fastValidated.CliPath
                CliVersion = $fastValidated.CliVersion
                AppPath = $fastValidated.AppPath
                AppVersion = $fastValidated.AppVersion
                ServiceName = if ($fastService) { $fastService.Name } else { $null }
                ServiceDisplayName = if ($fastService) { $fastService.DisplayName } else { $null }
                ServiceState = if ($fastService) { $fastService.State } else { $null }
                ServicePath = if ($fastService) { $fastService.ExecutablePath } else { $fastValidated.ServiceExecutable }
                DetectionSources = @([string]$fastCand.Source)
            })
        }
    }

    $registryPaths = @(
        'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKCU:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
    )
    foreach ($registryPath in $registryPaths) {
        foreach ($item in @(Get-ItemProperty -Path $registryPath -ErrorAction SilentlyContinue)) {
            $displayName = [string](Get-AutoRunnerPropertyValue -InputObject $item -Name 'DisplayName' -Default '')
            $publisher = [string](Get-AutoRunnerPropertyValue -InputObject $item -Name 'Publisher' -Default '')
            if (($displayName + ' ' + $publisher) -notmatch '(?i)SQLBackupAndFTP|SQL Backup and FTP|Pranas') { continue }
            $installLocation = [string](Get-AutoRunnerPropertyValue -InputObject $item -Name 'InstallLocation' -Default '')
            $displayIcon = [string](Get-AutoRunnerPropertyValue -InputObject $item -Name 'DisplayIcon' -Default '')
            $uninstallString = [string](Get-AutoRunnerPropertyValue -InputObject $item -Name 'UninstallString' -Default '')
            if ($installLocation) { Add-SqlBakCandidate -Path $installLocation -Source ("Registro: $displayName") -Score 900 }
            if ($displayIcon) {
                $iconPath = Get-AutoRunnerExecutablePathFromCommandLine -CommandLine $displayIcon
                if ($iconPath) { Add-SqlBakCandidate -Path $iconPath -Source ("Ícone do registro: $displayName") -Score 850 }
            }
            if ($uninstallString) {
                $uninstallExe = Get-AutoRunnerExecutablePathFromCommandLine -CommandLine $uninstallString
                if ($uninstallExe) { Add-SqlBakCandidate -Path $uninstallExe -Source ("Desinstalador: $displayName") -Score 700 }
            }
        }
    }

    # O modo Quick é usado durante a primeira pintura das interfaces. Ele evita
    # consultas CIM/WMI, que podem bloquear por vários segundos em instalações
    # Windows danificadas ou com o provedor WMI ocupado. A busca completa continua
    # disponível quando o usuário clica em Procurar automaticamente.
    if (-not $Quick) {
        foreach ($service in @(Get-CimInstance Win32_Service -ErrorAction SilentlyContinue)) {
            $pathName = [string](Get-AutoRunnerPropertyValue -InputObject $service -Name 'PathName' -Default '')
            $exe = Get-AutoRunnerExecutablePathFromCommandLine -CommandLine $pathName
            if ([string]::IsNullOrWhiteSpace($exe)) { continue }
            $serviceName = [string](Get-AutoRunnerPropertyValue -InputObject $service -Name 'Name' -Default '')
            $displayName = [string](Get-AutoRunnerPropertyValue -InputObject $service -Name 'DisplayName' -Default '')
            $exact = [IO.Path]::GetFileName($exe) -ieq 'SqlBak.Service.exe'
            $named = ($serviceName + ' ' + $displayName) -match '(?i)SqlBak|SQLBackupAndFTP'
            if ($exact -or $named) { Add-SqlBakCandidate -Path $exe -Source ("Serviço: $serviceName") -Score $(if($exact){1100}else{800}) }
        }

        foreach ($process in @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)) {
            $exe = [string](Get-AutoRunnerPropertyValue -InputObject $process -Name 'ExecutablePath' -Default '')
            $name = [string](Get-AutoRunnerPropertyValue -InputObject $process -Name 'Name' -Default '')
            if ([string]::IsNullOrWhiteSpace($exe)) { continue }
            if ($name -match '(?i)^(SBF\.Application|SQLBackupAndFTP|SqlBak\.Service|SqlBak\.Job\.Cli)\.exe$') {
                Add-SqlBakCandidate -Path $exe -Source ("Processo: $name") -Score 980
            }
        }
    }

    foreach ($appPath in @(
        'HKLM:\Software\Microsoft\Windows\CurrentVersion\App Paths\SBF.Application.exe',
        'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\SBF.Application.exe',
        'HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths\SBF.Application.exe',
        'HKLM:\Software\Microsoft\Windows\CurrentVersion\App Paths\SQLBackupAndFTP.exe',
        'HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths\SQLBackupAndFTP.exe'
    )) {
        try {
            $item = Get-ItemProperty -LiteralPath $appPath -ErrorAction Stop
            $defaultValue = ''
            try {
                $registryKey = Get-Item -LiteralPath $appPath -ErrorAction Stop
                $defaultValue = [string]$registryKey.GetValue('', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
            } catch {}
            if ([string]::IsNullOrWhiteSpace($defaultValue)) { $defaultValue = [string](Get-AutoRunnerPropertyValue -InputObject $item -Name '(default)' -Default '') }
            if ([string]::IsNullOrWhiteSpace($defaultValue)) { $defaultValue = [string](Get-AutoRunnerPropertyValue -InputObject $item -Name '' -Default '') }
            $pathValue = [string](Get-AutoRunnerPropertyValue -InputObject $item -Name 'Path' -Default '')
            if ($defaultValue) { Add-SqlBakCandidate -Path $defaultValue -Source 'App Paths' -Score 850 }
            if ($pathValue) { Add-SqlBakCandidate -Path $pathValue -Source 'App Paths' -Score 820 }
        } catch {}
    }

    if (-not $Quick) {
        foreach ($startRoot in @(
            [Environment]::GetFolderPath('CommonStartMenu'),
            [Environment]::GetFolderPath('StartMenu'),
            [Environment]::GetFolderPath('CommonPrograms'),
            [Environment]::GetFolderPath('Programs')
        ) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) -and (Test-Path -LiteralPath $_) }) {
            $shell = $null
            try {
                $shell = New-Object -ComObject WScript.Shell
                foreach ($shortcut in @(Get-ChildItem -LiteralPath $startRoot -Filter '*.lnk' -File -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '(?i)SQLBackup|SqlBak' })) {
                    $shortcutCom=$null
                    try {
                        $shortcutCom=$shell.CreateShortcut($shortcut.FullName)
                        $target=[string]$shortcutCom.TargetPath
                        if ($target) { Add-SqlBakCandidate -Path $target -Source ("Atalho: $($shortcut.Name)") -Score 760 }
                    } catch {}
                    finally{if($shortcutCom){[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shortcutCom)}}
                }
            } catch {}
            finally{if($shell){[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell)}}
        }
    }

    $roots = @($env:ProgramFiles, ${env:ProgramFiles(x86)}) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -Unique
    foreach ($root in $roots) {
        foreach ($name in @('SQLBackupAndFTP','SQL Backup And FTP','Pranas.NET\SQLBackupAndFTP')) {
            Add-SqlBakCandidate -Path (Join-Path $root $name) -Source 'Pasta padrão' -Score 300
        }
    }

    if ($DeepSearch) {
        # Último recurso: busca limitada em todos os volumes locais fixos. Ela não
        # depende do caminho padrão, mas possui profundidade/quantidade máximas e
        # ignora árvores de sistema para não virar uma varredura irrestrita.
        foreach ($root in @(Get-AutoRunnerFixedDriveRoots)) {
            foreach ($cli in @(Find-SqlBakCliLimited -Root $root -MaxDepth ([Math]::Max(5,$SearchDepth)) -MaxDirectories 12000)) {
                Add-SqlBakCandidate -Path $cli -Source ('Busca limitada no volume '+$root) -Score 260
            }
        }
    }

    $valid = [System.Collections.Generic.List[object]]::new()
    foreach ($group in @($candidateDirs | Group-Object { $_.Path.ToLowerInvariant() })) {
        $validated = Test-SqlBackupAndFTPDirectory -Path ([string]$group.Group[0].Path)
        if (-not $validated) { continue }
        $score = [int](($group.Group | Measure-Object Score -Maximum).Maximum)
        $sources = @($group.Group | Sort-Object Score -Descending | ForEach-Object { $_.Source } | Select-Object -Unique)
        $service = if($Quick){$null}else{Get-SqlBackupAndFTPService -InstallDir $validated.InstallDir}
        if ($service) { $score += 100 }
        if ($validated.AppPath) { $score += 25 }
        $sortableVersion = [version]'0.0.0.0'
        try {
            $m=[regex]::Match([string]$validated.CliVersion,'\d+(?:\.\d+){1,3}')
            if($m.Success){$sortableVersion=[version]$m.Value}
        } catch {}
        $valid.Add([pscustomobject][ordered]@{
            Score=$score
            SortableVersion=$sortableVersion
            InstallDir=$validated.InstallDir
            CliPath=$validated.CliPath
            CliVersion=$validated.CliVersion
            AppPath=$validated.AppPath
            AppVersion=$validated.AppVersion
            ServiceName=if($service){$service.Name}else{$null}
            ServiceDisplayName=if($service){$service.DisplayName}else{$null}
            ServiceState=if($service){$service.State}else{$null}
            ServicePath=if($service){$service.ExecutablePath}else{$validated.ServiceExecutable}
            DetectionSources=$sources
        })
    }
    return @($valid | Sort-Object @{Expression='Score';Descending=$true}, @{Expression='SortableVersion';Descending=$true})
}

function Get-SqlBackupAndFTPInstall {
    [CmdletBinding()]
    param(
        [string]$PreferredPath,
        [switch]$DeepSearch,
        [switch]$Quick,
        [switch]$AllowNotFound,
        [switch]$SavePreference
    )
    $all = @(Find-SqlBackupAndFTPInstallations -PreferredPath $PreferredPath -DeepSearch:$DeepSearch -Quick:$Quick)
    $selected = $all | Select-Object -First 1
    if (-not $selected) {
        if ($AllowNotFound) { return $null }
        throw 'SQLBackupAndFTP não foi localizado. Use “Localizar SQLBackupAndFTP” e selecione a pasta que contém SqlBak.Job.Cli.exe.'
    }
    $result = [pscustomobject][ordered]@{
        InstallDir=$selected.InstallDir
        CliPath=$selected.CliPath
        CliVersion=$selected.CliVersion
        AppPath=$selected.AppPath
        AppVersion=$selected.AppVersion
        ServiceName=$selected.ServiceName
        ServiceDisplayName=$selected.ServiceDisplayName
        ServiceState=$selected.ServiceState
        ServicePath=$selected.ServicePath
        DetectionSources=@($selected.DetectionSources)
        DetectionScore=[int]$selected.Score
        Alternatives=@($all | Select-Object -Skip 1)
    }
    if ($SavePreference) {
        Set-AutoRunnerUserSettings -PreferredSqlBackupPath $result.InstallDir -PreferredSqlBackupCliPath $result.CliPath -PreferredSqlBackupAppPath $result.AppPath -DetectionSource ($result.DetectionSources -join '; ')
    }
    return $result
}

function Get-SqlBakConfigurationRoot {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$InstallDir)
    $candidates = [System.Collections.Generic.List[object]]::new()
    $seen = @{}
    function Test-IsPlausiblePathHint {
        param([AllowNull()][string]$KeyName, [AllowNull()][string]$Value)
        if ([string]::IsNullOrWhiteSpace($Value)) { return $false }
        $trimmed = $Value.Trim().Trim('"').Trim("'")
        if ($trimmed.StartsWith('\\')) { return $false }
        if ($trimmed -match '^[A-Za-z]:\\') { return $true }
        if ($trimmed -match '^%[^%]+%\\') { return $true }
        if ($trimmed -match '(?i)(?:\\|^)(?:Db\\)?context\.db$') { return $true }
        if (-not [string]::IsNullOrWhiteSpace($KeyName) -and $KeyName -match '(?i)(path|dir|folder|root|data|config|db|database|storage|home|location|work)') {
            return ($trimmed -match '[\\/]')
        }
        return $false
    }
    function Add-ConfigRootCandidate {
        param([AllowNull()][string]$Value,[string]$Source,[string]$BaseDirectory,[string]$KeyName = '')
        if ([string]::IsNullOrWhiteSpace($Value)) { return }
        try {
            $trimmed = $Value.Trim().Trim('"').Trim("'")
            if ($trimmed.StartsWith('\\')) { return }
            $expanded = [Environment]::ExpandEnvironmentVariables($trimmed)
            if ($expanded.StartsWith('\\')) { return }
            if (-not [IO.Path]::IsPathRooted($expanded)) { $expanded = Join-Path $BaseDirectory $expanded }
            $pathRoot = [IO.Path]::GetPathRoot($expanded)
            if ([string]::IsNullOrWhiteSpace($pathRoot) -or $pathRoot.StartsWith('\\')) { return }
            $expanded = [IO.Path]::GetFullPath($expanded).TrimEnd('\')
            $possibleRoots = [System.Collections.Generic.List[string]]::new()
            $possibleRoots.Add($expanded)
            if ([IO.Path]::GetFileName($expanded) -ieq 'context.db') { $possibleRoots.Add((Split-Path -Parent (Split-Path -Parent $expanded))) }
            elseif ([IO.Path]::GetFileName($expanded) -ieq 'Db') { $possibleRoots.Add((Split-Path -Parent $expanded)) }
            else { $possibleRoots.Add((Split-Path -Parent $expanded)) }
            foreach($root in @($possibleRoots | Where-Object {$_} | Select-Object -Unique)) {
                $db=Join-Path $root 'Db\context.db'
                if(Test-Path -LiteralPath $db -PathType Leaf){
                    $key=$root.ToLowerInvariant();if(-not $seen.ContainsKey($key)){$seen[$key]=$true;$candidates.Add([pscustomobject]@{Path=$root;Source=$Source})}
                }
            }
        } catch {}
    }

    $localConfigFiles = @(
        (Join-Path $InstallDir 'SqlBak.Local.config'),
        (Join-Path $InstallDir 'SBF.Application.exe.config'),
        (Join-Path $InstallDir 'SqlBak.Service.exe.config')
    ) | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf }

    foreach ($configFile in $localConfigFiles) {
        try {
            $text = Get-Content -LiteralPath $configFile -Raw -ErrorAction Stop
            $sourceName=[IO.Path]::GetFileName($configFile)
            foreach($line in @($text -split "`r?`n")){
                if($line -match '^\s*([^#;=]+?)\s*=\s*(.+?)\s*$'){
                    if (Test-IsPlausiblePathHint -KeyName $matches[1] -Value $matches[2]) {
                        Add-ConfigRootCandidate -Value $matches[2] -Source ($sourceName+':KeyValue') -BaseDirectory (Split-Path -Parent $configFile) -KeyName $matches[1]
                    }
                }
            }
            $pathMatches = [regex]::Matches($text, '(?i)([A-Z]:\\[^\r\n"''<>]+)')
            foreach ($match in $pathMatches) { Add-ConfigRootCandidate -Value $match.Value -Source ($sourceName+':Text') -BaseDirectory (Split-Path -Parent $configFile) }
            try {
                [xml]$xml = $text
                foreach ($node in @($xml.SelectNodes('//*'))) {
                    foreach($attribute in @($node.Attributes)){
                        if (Test-IsPlausiblePathHint -KeyName ([string]$attribute.Name) -Value ([string]$attribute.Value)) {
                            Add-ConfigRootCandidate -Value ([string]$attribute.Value) -Source ($sourceName+':XmlAttribute') -BaseDirectory (Split-Path -Parent $configFile) -KeyName ([string]$attribute.Name)
                        }
                    }
                    if (Test-IsPlausiblePathHint -KeyName ([string]$node.LocalName) -Value ([string]$node.InnerText)) {
                        Add-ConfigRootCandidate -Value ([string]$node.InnerText) -Source ($sourceName+':XmlText') -BaseDirectory (Split-Path -Parent $configFile) -KeyName ([string]$node.LocalName)
                    }
                }
            } catch {}
        } catch {}
    }

    $default = Join-Path $env:ProgramData 'Pranas.NET\SQLBackupAndFTP'
    Add-ConfigRootCandidate -Value $default -Source 'DefaultProgramData' -BaseDirectory $env:ProgramData
    $selected = $candidates | Select-Object -First 1
    if ($selected) { return $selected }
    return [pscustomobject]@{ Path = $default; Source = 'DefaultProgramDataNotFound' }
}


function Get-AutoRunnerProductFullControlSidList {
    [CmdletBinding()]
    param([switch]$IncludeCurrentUser)
    $list=[System.Collections.Generic.List[string]]::new()
    foreach($sid in @('S-1-5-18','S-1-5-32-544','S-1-5-32-545','S-1-5-11','S-1-1-0','S-1-15-2-1','S-1-15-2-2','S-1-3-0','S-1-3-4')){[void]$list.Add($sid)}
    if($IncludeCurrentUser){
        try{$current=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;if($current -and -not $list.Contains($current)){[void]$list.Add($current)}}catch{}
    }
    return $list.ToArray()
}

function Get-AutoRunnerProductEffectiveFullControlSidList {
    [CmdletBinding()]
    param()
    # CREATOR OWNER (S-1-3-0) é um placeholder de herança. Ele deve existir na
    # pasta raiz como ACE inherit-only; nos filhos o Windows materializa a
    # permissão para o SID do criador/owner, portanto não é correto exigir que
    # S-1-3-0 apareça como ACE efetiva em cada arquivo.
    return @((Get-AutoRunnerProductFullControlSidList) | Where-Object { $_ -ne 'S-1-3-0' })
}

function Invoke-AutoRunnerIcacls {
    [CmdletBinding()]
    param([Parameter(Mandatory=$true)][string[]]$Arguments)
    $icacls=Join-Path $env:SystemRoot 'System32\icacls.exe'
    if(-not(Test-Path -LiteralPath $icacls -PathType Leaf)){throw "icacls.exe não encontrado em $icacls"}
    $result=Invoke-AutoRunnerNativeProcess -FilePath $icacls -Arguments $Arguments
    if($result.ExitCode -ne 0){throw ('icacls falhou com código '+$result.ExitCode+': '+($result.Output -join ' | '))}
    return @($result.Output)
}

function Set-AutoRunnerProductFullControlAcl {
    [CmdletBinding()]
    param([Parameter(Mandatory=$true)][string]$Path)
    if (-not (Test-AutoRunnerAdministrator)) { throw 'Administrador necessário para aplicar a política FullControl 3.0.1.' }
    if (-not (Test-Path -LiteralPath $Path)) { New-Item -ItemType Directory -Path $Path -Force | Out-Null }
    if (-not (Test-Path -LiteralPath $Path -PathType Container)) { throw "A raiz da política ACL precisa ser uma pasta: $Path" }

    $inspection=Get-AutoRunnerTreeInspection -Path $Path
    if(-not $inspection.InspectionSucceeded){throw ('Falha ao inspecionar árvore antes da ACL: '+($inspection.Errors -join '; '))}
    if($inspection.HasReparsePoint){throw ('ACL recusada: a árvore contém junction/link simbólico: '+($inspection.ReparsePoints -join '; '))}

    $required=@(Get-AutoRunnerProductFullControlSidList)
    $creatorOwner='S-1-3-0'

    # Habilite herança primeiro e aplique cada SID em uma chamada separada.
    # Além de produzir erros por identidade (muito mais diagnosticáveis), isso
    # evita qualquer ambiguidade de parsing do icacls com vários SID:perm após
    # um único /grant:r. SIDs numéricos são prefixados por * conforme a sintaxe
    # oficial do icacls.
    [void](Invoke-AutoRunnerIcacls -Arguments @($Path,'/inheritance:e','/Q'))
    foreach($sidText in $required){
        $permission=if($sidText -eq $creatorOwner){
            # CREATOR OWNER é propositalmente inherit-only.
            ('*{0}:(OI)(CI)(IO)F' -f $sidText)
        }else{
            ('*{0}:(OI)(CI)F' -f $sidText)
        }
        [void](Invoke-AutoRunnerIcacls -Arguments @($Path,'/grant:r',$permission,'/Q'))
    }

    # O staging pode carregar ACLs protegidas herdadas do ZIP/cópia anterior.
    # Reseta cada filho direto para a ACL herdada da raiz já normalizada. O uso
    # de /T faz a propagação para toda a subárvore e /C apenas continua para
    # que o erro possa ser reportado pelo gate final com o caminho exato.
    foreach($child in @(Get-ChildItem -LiteralPath $Path -Force -ErrorAction Stop)){
        [void](Invoke-AutoRunnerIcacls -Arguments @($child.FullName,'/reset','/T','/C','/Q'))
    }

    # Garanta que a própria raiz continue com herança habilitada após a
    # normalização dos filhos.
    [void](Invoke-AutoRunnerIcacls -Arguments @($Path,'/inheritance:e','/Q'))

    $policy=Test-AutoRunnerProductFullControlAcl -Path $Path
    if(-not $policy.IsCompliant){
        $preview=@($policy.Issues | Select-Object -First 20)
        $suffix=if($policy.Issues.Count -gt $preview.Count){"; ... e $($policy.Issues.Count-$preview.Count) ocorrência(s) adicional(is)"}else{''}
        throw ('Política FullControl 3.0.1 não aplicada integralmente: '+($preview -join '; ')+$suffix)
    }
    return Get-Acl -LiteralPath $Path
}

function Test-AutoRunnerProductFullControlAcl {
    [CmdletBinding()]
    param([Parameter(Mandatory=$true)][string]$Path)
    $issues=[System.Collections.Generic.List[string]]::new()
    if(-not(Test-Path -LiteralPath $Path)){return [pscustomobject]@{IsCompliant=$false;Issues=@("Caminho ausente: $Path")}}
    try{
        $effectiveRequired=@(Get-AutoRunnerProductEffectiveFullControlSidList)
        $targets=[System.Collections.Generic.List[string]]::new();[void]$targets.Add($Path)
        $isDirectory=Test-Path -LiteralPath $Path -PathType Container
        if($isDirectory){foreach($item in @(Get-ChildItem -LiteralPath $Path -Force -Recurse -ErrorAction Stop)){[void]$targets.Add($item.FullName)}}

        foreach($target in $targets){
            $acl=Get-Acl -LiteralPath $target -ErrorAction Stop
            # Leia SIDs diretamente do descritor para evitar tradução por nomes locais.
            $entries=$acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
            if($acl.AreAccessRulesProtected){$issues.Add("$target | herança de ACL desabilitada")}
            foreach($sidText in $effectiveRequired){
                $found=$false
                foreach($entry in $entries){
                    $inheritOnly=($entry.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -ne 0
                    if(-not $inheritOnly -and $entry.IdentityReference.Value -eq $sidText -and $entry.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and (($entry.FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -eq [Security.AccessControl.FileSystemRights]::FullControl)){$found=$true;break}
                }
                if(-not$found){$issues.Add("$target | SID $sidText sem FullControl efetivo")}
            }
        }

        # Somente diretórios transmitem a ACE de herança de CREATOR OWNER.
        if($isDirectory){
            $rootAcl=Get-Acl -LiteralPath $Path -ErrorAction Stop
            $creatorFound=$false
            foreach($entry in $rootAcl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
                if($entry.IdentityReference.Value -ne 'S-1-3-0' -or $entry.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow){continue}
                $full=(($entry.FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -eq [Security.AccessControl.FileSystemRights]::FullControl)
                $oi=(($entry.InheritanceFlags -band [Security.AccessControl.InheritanceFlags]::ObjectInherit) -ne 0)
                $ci=(($entry.InheritanceFlags -band [Security.AccessControl.InheritanceFlags]::ContainerInherit) -ne 0)
                $io=(($entry.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -ne 0)
                if($full -and $oi -and $ci -and $io){$creatorFound=$true;break}
            }
            if(-not$creatorFound){$issues.Add("$Path | SID S-1-3-0 (CREATOR OWNER) sem FullControl inherit-only OI/CI")}
        }
    }catch{$issues.Add($_.Exception.Message)}
    return [pscustomobject]@{IsCompliant=($issues.Count -eq 0);Issues=$issues.ToArray()}
}

function Test-AutoRunnerExecutionPathSecurity {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$ExecutablePath,
        [switch]$AllowProductFullControlPolicy,
        [string]$ProductRootPath = ''
    )
    $issues=[System.Collections.Generic.List[string]]::new()
    if(-not(Test-Path -LiteralPath $ExecutablePath -PathType Leaf)){$issues.Add("Executável/DLL ausente: $ExecutablePath");return [pscustomobject]@{IsSafe=$false;Issues=@($issues)}}
    try{
        $full=[IO.Path]::GetFullPath($ExecutablePath)
        $directory=Split-Path -Parent $full
        $root=[IO.Path]::GetPathRoot($full)
        if(Test-AutoRunnerPathHasReparsePoint -Path $full -StopAtPath $root){$issues.Add("Caminho contém junction ou link simbólico: $full")}
        $policyRoot=$directory
        if($AllowProductFullControlPolicy -and -not [string]::IsNullOrWhiteSpace($ProductRootPath)){
            $candidateRoot=[IO.Path]::GetFullPath($ProductRootPath).TrimEnd('\')
            $dirTrimmed=$directory.TrimEnd('\')
            if($dirTrimmed -ieq $candidateRoot -or $dirTrimmed.StartsWith($candidateRoot+'\',[StringComparison]::OrdinalIgnoreCase)){
                $policyRoot=$candidateRoot
            }else{
                $issues.Add("Executável fora da raiz permitida do produto: $full")
            }
        }
        if(-not $AllowProductFullControlPolicy){
            foreach($unsafe in @(Get-AutoRunnerUnsafeAclEntries -Path $directory)){$issues.Add("ACL gravável por identidade ampla na árvore executável: $unsafe")}
        } else {
            $policy=Test-AutoRunnerProductFullControlAcl -Path $policyRoot
            if(-not $policy.IsCompliant){foreach($issue in @($policy.Issues)){$issues.Add("ACL 3.0.1 não conforme: $issue")}}
        }
        # Um pai gravável pode permitir troca/renomeação do diretório executável. Verifica
        # cada ancestral existente, sem percorrer recursivamente Program Files ou o volume.
        $ancestor=if($AllowProductFullControlPolicy){Split-Path -Parent $policyRoot}else{$directory}
        while(-not [string]::IsNullOrWhiteSpace($ancestor) -and $ancestor.TrimEnd('\') -ine $root.TrimEnd('\')){
            foreach($unsafe in @(Get-AutoRunnerUnsafeAclEntries -Path $ancestor -CurrentOnly)){$issues.Add("ACL gravável por identidade ampla em ancestral: $unsafe")}
            $parent=Split-Path -Parent $ancestor
            if([string]::IsNullOrWhiteSpace($parent) -or $parent -ieq $ancestor){break}
            $ancestor=$parent
        }
        $file=Get-Item -LiteralPath $full -Force
        if(($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){$issues.Add("Arquivo é reparse point: $full")}
    }catch{$issues.Add($_.Exception.Message)}
    return [pscustomobject]@{IsSafe=($issues.Count -eq 0);Issues=@($issues)}
}

function Copy-SqliteDatabaseSnapshot {
    param([Parameter(Mandatory = $true)][string]$DatabasePath)
    $isPrivileged = $false
    if (Test-AutoRunnerAdministrator) {
        $tempRoot = New-AutoRunnerPrivilegedScratchDirectory -Prefix 'AlphaAutoRunner-SQLite-'
        $isPrivileged = $true
    }
    else {
        $tempRoot = Join-Path $env:TEMP ('SQLBackupAndFTPAuto-SQLite-' + [Guid]::NewGuid().ToString('N'))
        $security = New-Object Security.AccessControl.DirectorySecurity
        $security.SetAccessRuleProtection($true, $false)
        $currentSid = [Security.Principal.WindowsIdentity]::GetCurrent().User
        $rule = New-Object Security.AccessControl.FileSystemAccessRule(
            $currentSid,
            [Security.AccessControl.FileSystemRights]::FullControl,
            ([Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit),
            [Security.AccessControl.PropagationFlags]::None,
            [Security.AccessControl.AccessControlType]::Allow
        )
        [void]$security.AddAccessRule($rule)
        [IO.Directory]::CreateDirectory($tempRoot, $security) | Out-Null
    }
    $target = Join-Path $tempRoot 'context.db'
    Copy-Item -LiteralPath $DatabasePath -Destination $target -Force
    foreach ($suffix in @('-wal','-shm','-journal')) {
        $sidecar = $DatabasePath + $suffix
        if (Test-Path -LiteralPath $sidecar) { Copy-Item -LiteralPath $sidecar -Destination ($target + $suffix) -Force }
    }
    return [pscustomobject]@{ Root = $tempRoot; DatabasePath = $target; IsPrivileged = $isPrivileged }
}

function Get-SqlBakJobsFromSqlite {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$InstallDir,
        [Parameter(Mandatory = $true)][string]$DatabasePath
    )
    $sqliteDll = Join-Path $InstallDir 'System.Data.SQLite.dll'
    if (-not (Test-Path -LiteralPath $sqliteDll)) { throw "System.Data.SQLite.dll nao encontrada: $sqliteDll" }
    if (-not (Test-Path -LiteralPath $DatabasePath)) { throw "Banco de configuracao nao encontrado: $DatabasePath" }
    $sqliteSecurity=Test-AutoRunnerExecutionPathSecurity -ExecutablePath $sqliteDll
    if(-not $sqliteSecurity.IsSafe){throw ('DLL SQLite recusada por segurança: '+($sqliteSecurity.Issues -join '; '))}

    $snapshot = Copy-SqliteDatabaseSnapshot -DatabasePath $DatabasePath
    try {
        if (-not ([System.Management.Automation.PSTypeName]'System.Data.SQLite.SQLiteConnection').Type) {
            Add-Type -Path $sqliteDll -ErrorAction Stop
        }
        $csb = New-Object System.Data.SQLite.SQLiteConnectionStringBuilder
        $csb.DataSource = [string]$snapshot.DatabasePath
        $csb.Version = 3
        $csb.ReadOnly = $true
        $csb.Pooling = $false
        $connection = New-Object System.Data.SQLite.SQLiteConnection($csb.ConnectionString)
        $connection.Open()
        try {
            $tables = [System.Collections.Generic.List[string]]::new()
            $tableCommand = $connection.CreateCommand()
            try {
                $tableCommand.CommandText = "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
                $reader = $tableCommand.ExecuteReader()
                try {
                    while ($reader.Read()) { $tables.Add([string]$reader['name']) }
                }
                finally { if ($reader) { $reader.Dispose() } }
            }
            finally { if ($tableCommand) { $tableCommand.Dispose() } }

            $selectedTable = $null
            $columns = @()
            foreach ($table in $tables) {
                $pragma = $connection.CreateCommand()
                $found = [System.Collections.Generic.List[string]]::new()
                try {
                    $safeTable = $table.Replace('"', '""')
                    $pragma.CommandText = ('PRAGMA table_info("{0}")' -f $safeTable)
                    $columnReader = $pragma.ExecuteReader()
                    try {
                        while ($columnReader.Read()) { $found.Add([string]$columnReader['name']) }
                    }
                    finally { if ($columnReader) { $columnReader.Dispose() } }
                }
                finally { if ($pragma) { $pragma.Dispose() } }
                $nameColumn = @('JobName','Name','Title') | Where-Object { $found -contains $_ } | Select-Object -First 1
                if ($nameColumn -and (($found -contains 'JobType') -or ($table -ieq 'Job'))) {
                    $selectedTable = $table
                    $columns = @($found)
                    break
                }
            }
            if (-not $selectedTable) { throw 'Esquema SQLite nao reconhecido com seguranca.' }

            $nameColumn = @('JobName','Name','Title') | Where-Object { $columns -contains $_ } | Select-Object -First 1
            $idColumn = @('JobId','Id','Oid') | Where-Object { $columns -contains $_ } | Select-Object -First 1
            $typeColumn = @('JobType','Type') | Where-Object { $columns -contains $_ } | Select-Object -First 1
            $infoColumn = @('JobInfo','Info','Xml','Settings') | Where-Object { $columns -contains $_ } | Select-Object -First 1
            $scheduledColumn = @('IsScheduled','Scheduled','ScheduleEnabled') | Where-Object { $columns -contains $_ } | Select-Object -First 1
            $lastRunColumn = @('LastRunAt','LastRun','LastRunDate') | Where-Object { $columns -contains $_ } | Select-Object -First 1

            $quotedName = '"{0}"' -f $nameColumn.Replace('"', '""')
            $selectParts = @("$quotedName AS JobName")
            if ($idColumn) { $selectParts += ('"{0}" AS JobId' -f $idColumn.Replace('"', '""')) } else { $selectParts += 'NULL AS JobId' }
            if ($typeColumn) { $selectParts += ('"{0}" AS JobType' -f $typeColumn.Replace('"', '""')) } else { $selectParts += 'NULL AS JobType' }
            if ($infoColumn) { $selectParts += ('"{0}" AS JobInfo' -f $infoColumn.Replace('"', '""')) } else { $selectParts += 'NULL AS JobInfo' }
            if ($scheduledColumn) { $selectParts += ('"{0}" AS IsScheduled' -f $scheduledColumn.Replace('"', '""')) } else { $selectParts += 'NULL AS IsScheduled' }
            if ($lastRunColumn) { $selectParts += ('"{0}" AS LastRunAt' -f $lastRunColumn.Replace('"', '""')) } else { $selectParts += 'NULL AS LastRunAt' }

            $query = $connection.CreateCommand()
            $jobs = [System.Collections.Generic.List[object]]::new()
            try {
                $query.CommandText = 'SELECT {0} FROM "{1}" ORDER BY "{2}"' -f ($selectParts -join ', '), $selectedTable.Replace('"', '""'), $nameColumn.Replace('"', '""')
                $jobReader = $query.ExecuteReader()
                try {
                    while ($jobReader.Read()) {
                        $name = [string]$jobReader['JobName']
                        if ([string]::IsNullOrWhiteSpace($name)) { continue }
                        $rawType = if ($jobReader['JobType'] -is [DBNull]) { $null } else { $jobReader['JobType'] }
                        $rawInfo = if ($jobReader['JobInfo'] -is [DBNull]) { '' } else { [string]$jobReader['JobInfo'] }
                        $xmlJobType = ''
                        if ($rawInfo -match 'JobType="([^"]+)"') { $xmlJobType = [string]$Matches[1] }
                        $isBackup = $false
                        $typeLabel = 'Desconhecido'
                        if ($xmlJobType -ieq 'Backup') { $isBackup = $true; $typeLabel = 'Backup' }
                        elseif ($xmlJobType -ieq 'Restore') { $typeLabel = 'Restore' }
                        elseif ($null -ne $rawType) {
                            $rt = [string]$rawType
                            if ($rt -eq '1' -or $rt -match '(?i)backup') { $isBackup = $true; $typeLabel = 'Backup' }
                            elseif ($rt -eq '3' -or $rt -match '(?i)restore') { $typeLabel = 'Restore' }
                            elseif ($rt -match '(?i)maintenance|manuten') { $typeLabel = 'Maintenance' }
                            elseif ($rt -match '(?i)shipping') { $typeLabel = 'Log Shipping' }
                            else { $typeLabel = 'Outro (' + $rt + ')' }
                        } elseif (-not [string]::IsNullOrWhiteSpace($xmlJobType)) {
                            $typeLabel = $xmlJobType
                        }
                        $scheduled = $null
                        if (-not ($jobReader['IsScheduled'] -is [DBNull])) {
                            try { $scheduled = [Convert]::ToBoolean($jobReader['IsScheduled']) }
                            catch { $scheduled = ([string]$jobReader['IsScheduled'] -in @('1','true','True','SIM','Sim')) }
                        }
                        $jobs.Add([pscustomobject][ordered]@{
                            Name = $name
                            Id = if ($jobReader['JobId'] -is [DBNull]) { $null } else { [string]$jobReader['JobId'] }
                            Type = $typeLabel
                            RawType = if ($null -eq $rawType) { $null } else { [string]$rawType }
                            IsBackup = $isBackup
                            IsScheduled = $scheduled
                            LastRunAt = if ($jobReader['LastRunAt'] -is [DBNull]) { $null } else { [string]$jobReader['LastRunAt'] }
                            Source = 'SQLiteValidated'
                            Confidence = if ($isBackup -and (($xmlJobType -ieq 'Backup') -or ([string]$rawType -match '(?i)backup'))) { 'High' } elseif ($isBackup) { 'Medium' } else { 'Medium' }
                            Selectable = $isBackup
                        })
                    }
                }
                finally { if ($jobReader) { $jobReader.Dispose() } }
            }
            finally { if ($query) { $query.Dispose() } }
            return @($jobs)
        }
        finally {
            if ($connection) { $connection.Dispose() }
            try { [System.Data.SQLite.SQLiteConnection]::ClearAllPools() } catch {}
        }
    }
    finally {
        if ($snapshot.IsPrivileged) {
            try { Remove-AutoRunnerPrivilegedScratchDirectory -Path $snapshot.Root -AllowedPrefixes @('AlphaAutoRunner-SQLite-') } catch {}
        }
        else {
            try { Remove-AutoRunnerTreeNoFollow -Path $snapshot.Root -IgnoreMissing } catch {}
        }
    }
}

function Get-SqlBakJobsFromCli {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$CliPath)
    if (-not (Test-Path -LiteralPath $CliPath)) { throw "CLI nao encontrada: $CliPath" }
    $procResult = Invoke-AutoRunnerNativeProcess -FilePath $CliPath -Arguments @('-listJobs')
    if ($procResult.ExitCode -ne 0) { throw "-listJobs retornou codigo $($procResult.ExitCode): $($procResult.Output -join ' ')" }
    $structured = [System.Collections.Generic.List[object]]::new()
    $names = [System.Collections.Generic.List[string]]::new()
    foreach ($line in @($procResult.Output)) {
        $rawLine = [string]$line
        if ($rawLine -match '(?i)^\s*Job-Id:\s*"(?<id>[^"]+)"\s*,\s*Job-Type:\s*"(?<type>[^"]+)"\s*,\s*Job-Name:\s*"(?<name>[^"]*)"(?:\s*,\s*Job-Status:\s*"(?<status>[^"]*)")?') {
            $jId = $Matches['id'].Trim()
            $jTypeRaw = $Matches['type'].Trim()
            $jName = $Matches['name']
            if ([string]::IsNullOrWhiteSpace($jName)) { continue }
            $jType = if ($jTypeRaw -ieq 'backup') { 'Backup' } elseif ($jTypeRaw -ieq 'restore') { 'Restore' } else { $jTypeRaw }
            $isBackup = ($jType -ieq 'Backup')
            $structured.Add([pscustomobject][ordered]@{
                Name = $jName
                Id = $jId
                Type = $jType
                RawType = $jTypeRaw
                IsBackup = $isBackup
                IsScheduled = $null
                LastRunAt = $null
                LastStatus = $Matches['status']
                Source = 'CliListJobsStructured'
                Confidence = 'High'
                Selectable = $isBackup
            })
            continue
        }
        $text = $rawLine.Trim()
        if ([string]::IsNullOrWhiteSpace($text)) { continue }
        if ($text -match '^[\-\*\d\.\)\s]+(.+)$') { $text = $matches[1].Trim() }
        if ($text -match '(?i)^(jobs?|lista|available|sqlbackupandftp|version|usage|uso)\b') { continue }
        if ($text.Length -gt 0 -and $text.Length -le 250) { $names.Add($text) }
    }
    if ($structured.Count -gt 0) {
        return @($structured.ToArray())
    }
    return @($names | Sort-Object -Unique | ForEach-Object {
        [pscustomobject][ordered]@{
            Name = $_; Id = $null; Type = 'Desconhecido'; RawType = $null; IsBackup = $null;
            IsScheduled = $null; LastRunAt = $null; Source = 'CliListJobsUndocumented';
            Confidence = 'Low'; Selectable = $true
        }
    })
}

function Get-SqlBakJobs {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)]$InstallInfo, [switch]$DisableCliFallback)
    $errors = [System.Collections.Generic.List[string]]::new()
    $jobs = @()
    $configuredRoot = [string](Get-AutoRunnerPropertyValue -InputObject $InstallInfo -Name 'ConfigRoot' -Default '')
    if (-not [string]::IsNullOrWhiteSpace($configuredRoot) -and (Test-Path -LiteralPath (Join-Path $configuredRoot 'Db\context.db') -PathType Leaf)) {
        $configRoot = [pscustomobject]@{ Path=[IO.Path]::GetFullPath($configuredRoot).TrimEnd('\'); Source='Configured' }
    }
    else { $configRoot = Get-SqlBakConfigurationRoot -InstallDir $InstallInfo.InstallDir }
    $db = Join-Path $configRoot.Path 'Db\context.db'
    if (Test-Path -LiteralPath $db) {
        try { $jobs = @(Get-SqlBakJobsFromSqlite -InstallDir $InstallInfo.InstallDir -DatabasePath $db) }
        catch { $errors.Add('SQLite: ' + $_.Exception.Message) }
    }
    else { $errors.Add("SQLite: context.db nao encontrado em $db") }

    if ($jobs.Count -eq 0 -and -not $DisableCliFallback) {
        try { $jobs = @(Get-SqlBakJobsFromCli -CliPath $InstallInfo.CliPath) }
        catch { $errors.Add('CLI -listJobs: ' + $_.Exception.Message) }
    }
    return [pscustomobject]@{
        Jobs = @($jobs)
        Errors = @($errors)
        ConfigRoot = $configRoot.Path
        ConfigRootSource = $configRoot.Source
        DiscoverySucceeded = ($jobs.Count -gt 0)
        ConfigRootExists = (Test-Path -LiteralPath $db -PathType Leaf)
    }
}

function New-AutoRunnerDefaultConfig {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)]$InstallInfo, [object[]]$Jobs)
    return [pscustomobject][ordered]@{
        SchemaVersion = $script:ConfigSchemaVersion
        Product = 'SQLBackupAndFTP AutoRunner'
        AppVersion = $script:AutoRunnerVersion
        InstallId = [Guid]::NewGuid().ToString()
        InstalledAtUtc = [DateTime]::UtcNow.ToString('o')
        UpdatedAtUtc = [DateTime]::UtcNow.ToString('o')
        SqlBackupAndFTP = [pscustomobject][ordered]@{
            InstallDir = $InstallInfo.InstallDir
            CliPath = $InstallInfo.CliPath
            CliVersion = $InstallInfo.CliVersion
            AppPath = $InstallInfo.AppPath
            AppVersion = $InstallInfo.AppVersion
            ServiceName = $InstallInfo.ServiceName
            ServiceDisplayName = $InstallInfo.ServiceDisplayName
            ConfigRoot = $null
        }
        Execution = [pscustomobject][ordered]@{
            StartupDelayMinutes = 5
            MinimumIntervalHours = 12
            RetryCount = 0
            RetryDelayMinutes = 2
            RetryOnCliError = $false
            StopOnFirstFailure = $false
            ServiceWaitSeconds = 300
            SqlServiceWaitSeconds = 300
            SqlServiceWaitMode = 'AnyAutomaticLocal'
            ExecutionTimeLimitHours = 24
            PostJobDelaySeconds = 5
            TaskRestartOnFailure = $false
            TaskRestartCount = 1
            TaskRestartIntervalMinutes = 5
        }
        Logging = [pscustomobject][ordered]@{
            MaxSizeMB = 10
            KeepFiles = 5
            RetentionDays = 90
        }
        Security = [pscustomobject][ordered]@{
            EnforceManifest = $true
            RunnerSha256 = $null
            CoreModuleSha256 = $null
            ManifestSha256 = $null
            SignatureStatus = 'NotChecked'
        }
        Jobs = @($Jobs)
    }
}

function ConvertTo-AutoRunnerCurrentConfig {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)]$Config, [Parameter(Mandatory = $true)]$InstallInfo)
    $schema = Get-AutoRunnerPropertyValue -InputObject $Config -Name 'SchemaVersion' -Default 0
    if([int]$schema -gt $script:ConfigSchemaVersion){throw "Schema de configuração $schema é mais novo que o suportado ($script:ConfigSchemaVersion)."}
    $sourceProduct=[string](Get-AutoRunnerPropertyValue -InputObject $Config -Name 'Product' -Default '')
    if(-not [string]::IsNullOrWhiteSpace($sourceProduct) -and $sourceProduct -ne 'SQLBackupAndFTP AutoRunner'){throw "Configuração pertence a outro produto: $sourceProduct"}
    # Mesmo no schema atual, normaliza propriedades ausentes e aplica valores padrão.

    $jobs = [System.Collections.Generic.List[object]]::new()
    # Somente schemas legados, anteriores à exigência de confirmação explícita,
    # recebem confirmação migrada. Um schema atual malformado nunca ganha confiança.
    $legacyConfirmationDefault = ([int]$schema -lt 3)
    $oldJobs = Get-AutoRunnerPropertyValue -InputObject $Config -Name 'Jobs' -Default @()
    foreach ($item in @($oldJobs)) {
        if ($item -is [string]) {
            if (-not [string]::IsNullOrWhiteSpace([string]$item)) {
                $jobs.Add([pscustomobject][ordered]@{
                    Name=[string]$item; BackupType='Default'; Source='Migrated'; Type='Desconhecido'; IsScheduled=$null; LastRunAt=$null
                    ConfirmedByTechnician=$legacyConfirmationDefault
                    ConfirmedAtUtc=$(if($legacyConfirmationDefault){[DateTime]::UtcNow.ToString('o')}else{$null})
                    ConfirmedBy=$(if($legacyConfirmationDefault){'Migração de schema legado'}else{$null})
                    ConfirmationReason=$(if($legacyConfirmationDefault){'Compatibilidade com configuração anterior à confirmação explícita'}else{'Confirmação ausente em schema atual'})
                })
            }
            continue
        }
        $name = Get-AutoRunnerPropertyValue -InputObject $item -Name 'Name'
        if (-not $name) { continue }
        $jobs.Add([pscustomobject][ordered]@{
            Name = [string]$name
            BackupType = [string](Get-AutoRunnerPropertyValue -InputObject $item -Name 'BackupType' -Default 'Default')
            Source = [string](Get-AutoRunnerPropertyValue -InputObject $item -Name 'Source' -Default 'Migrated')
            Type = [string](Get-AutoRunnerPropertyValue -InputObject $item -Name 'Type' -Default 'Desconhecido')
            IsScheduled = Get-AutoRunnerPropertyValue -InputObject $item -Name 'IsScheduled'
            LastRunAt = Get-AutoRunnerPropertyValue -InputObject $item -Name 'LastRunAt'
            ConfirmedByTechnician = ConvertTo-AutoRunnerBoolean -Value (Get-AutoRunnerPropertyValue -InputObject $item -Name 'ConfirmedByTechnician') -Default $legacyConfirmationDefault -Name 'ConfirmedByTechnician'
            ConfirmedAtUtc = Get-AutoRunnerPropertyValue -InputObject $item -Name 'ConfirmedAtUtc'
            ConfirmedBy = Get-AutoRunnerPropertyValue -InputObject $item -Name 'ConfirmedBy'
            ConfirmationReason = Get-AutoRunnerPropertyValue -InputObject $item -Name 'ConfirmationReason'
        })
    }
    foreach ($name in @(Get-AutoRunnerPropertyValue -InputObject $Config -Name 'JobNames' -Default @())) {
        if ($name) {
            $jobs.Add([pscustomobject][ordered]@{
                Name=[string]$name; BackupType='Default'; Source='Migrated'; Type='Desconhecido'; IsScheduled=$null; LastRunAt=$null
                ConfirmedByTechnician=$legacyConfirmationDefault
                ConfirmedAtUtc=$(if($legacyConfirmationDefault){[DateTime]::UtcNow.ToString('o')}else{$null})
                ConfirmedBy=$(if($legacyConfirmationDefault){'Migração de schema legado'}else{$null})
                ConfirmationReason=$(if($legacyConfirmationDefault){'Compatibilidade com configuração anterior à confirmação explícita'}else{'Confirmação ausente em schema atual'})
            })
        }
    }
    $uniqueJobs = @($jobs | Group-Object { ([string]$_.Name).Trim().ToLowerInvariant() } | ForEach-Object { $_.Group | Select-Object -First 1 })
    $new = New-AutoRunnerDefaultConfig -InstallInfo $InstallInfo -Jobs $uniqueJobs

    foreach ($property in @('InstallId','InstalledAtUtc')) {
        $value = Get-AutoRunnerPropertyValue -InputObject $Config -Name $property
        if ($value) { $new.$property = [string]$value }
    }
    $oldExecution = Get-AutoRunnerPropertyValue -InputObject $Config -Name 'Execution'
    foreach ($property in @('StartupDelayMinutes','MinimumIntervalHours','RetryCount','RetryDelayMinutes','RetryOnCliError','StopOnFirstFailure','ServiceWaitSeconds','SqlServiceWaitSeconds','SqlServiceWaitMode','ExecutionTimeLimitHours','PostJobDelaySeconds','TaskRestartOnFailure','TaskRestartCount','TaskRestartIntervalMinutes')) {
        $value = Get-AutoRunnerPropertyValue -InputObject $oldExecution -Name $property
        if ($null -eq $value) { $value = Get-AutoRunnerPropertyValue -InputObject $Config -Name $property }
        if ($null -ne $value) { $new.Execution.$property = $value }
    }
    foreach ($booleanProperty in @('RetryOnCliError','StopOnFirstFailure','TaskRestartOnFailure')) {
        $new.Execution.$booleanProperty = ConvertTo-AutoRunnerBoolean -Value $new.Execution.$booleanProperty -Default $false -Name $booleanProperty
    }
    if ([string]$new.Execution.SqlServiceWaitMode -notin @('None','AnyAutomaticLocal','AllAutomaticLocal')) {
        $new.Execution.SqlServiceWaitMode = 'AnyAutomaticLocal'
    }
    $oldLogging = Get-AutoRunnerPropertyValue -InputObject $Config -Name 'Logging'
    foreach ($property in @('MaxSizeMB','KeepFiles','RetentionDays')) {
        $value = Get-AutoRunnerPropertyValue -InputObject $oldLogging -Name $property
        if ($null -ne $value) { $new.Logging.$property = $value }
    }
    $oldSql = Get-AutoRunnerPropertyValue -InputObject $Config -Name 'SqlBackupAndFTP'
    $configRoot = Get-AutoRunnerPropertyValue -InputObject $InstallInfo -Name 'ConfigRoot'
    if ([string]::IsNullOrWhiteSpace([string]$configRoot)) { $configRoot = Get-AutoRunnerPropertyValue -InputObject $oldSql -Name 'ConfigRoot' }
    if (-not [string]::IsNullOrWhiteSpace([string]$configRoot)) { $new.SqlBackupAndFTP.ConfigRoot = [string]$configRoot }
    $oldSecurity = Get-AutoRunnerPropertyValue -InputObject $Config -Name 'Security'
    # Integridade é obrigatória no schema atual. Configurações antigas que a desativavam
    # são migradas para o modo seguro, pois o runner é executado como SYSTEM.
    $new.Security.EnforceManifest = $true
    foreach ($securityProperty in @('RunnerSha256','CoreModuleSha256','ManifestSha256','SignatureStatus')) {
        $securityValue = Get-AutoRunnerPropertyValue -InputObject $oldSecurity -Name $securityProperty
        if ($null -ne $securityValue) { $new.Security.$securityProperty = [string]$securityValue }
    }
    $new.UpdatedAtUtc = [DateTime]::UtcNow.ToString('o')
    return $new
}


function Test-AutoRunnerConfiguration {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]$Config,
        [switch]$RequireSecurityHashes,
        [switch]$RequireExistingCli
    )
    $issues = [System.Collections.Generic.List[string]]::new()
    if ([string](Get-AutoRunnerPropertyValue -InputObject $Config -Name 'Product' -Default '') -ne 'SQLBackupAndFTP AutoRunner') { $issues.Add('Produto da configuração inválido.') }
    $schema=0
    try{$schema=[int](Get-AutoRunnerPropertyValue -InputObject $Config -Name 'SchemaVersion' -Default 0)}catch{$issues.Add('Schema da configuração não é numérico.')}
    if($schema -ne $script:ConfigSchemaVersion){$issues.Add("Schema da configuração inválido: $schema; esperado $script:ConfigSchemaVersion.")}
    $installId=[string](Get-AutoRunnerPropertyValue -InputObject $Config -Name 'InstallId' -Default '')
    if([string]::IsNullOrWhiteSpace($installId) -or $installId.Length -gt 200 -or $installId -match '[\x00-\x1F\x7F]'){$issues.Add('InstallId ausente ou inválido.')}

    $sql=Get-AutoRunnerPropertyValue -InputObject $Config -Name 'SqlBackupAndFTP'
    $cliPath=[string](Get-AutoRunnerPropertyValue -InputObject $sql -Name 'CliPath' -Default '')
    if([string]::IsNullOrWhiteSpace($cliPath)){$issues.Add('Caminho da CLI não informado.')}
    elseif($RequireExistingCli -and -not(Test-Path -LiteralPath $cliPath -PathType Leaf)){$issues.Add("CLI não encontrada: $cliPath")}

    $jobs=@(Get-AutoRunnerPropertyValue -InputObject $Config -Name 'Jobs' -Default @())
    if($jobs.Count -eq 0){$issues.Add('Nenhum job configurado.')}
    $seen=@{}
    foreach($job in $jobs){
        $name=([string](Get-AutoRunnerPropertyValue -InputObject $job -Name 'Name' -Default '')).Trim()
        if([string]::IsNullOrWhiteSpace($name) -or $name.Length -gt 250 -or $name -match '[\x00-\x1F\x7F]'){$issues.Add("Nome de job inválido: '$name'.");continue}
        $key=$name.ToLowerInvariant();if($seen.ContainsKey($key)){$issues.Add("Job duplicado: '$name'.")}else{$seen[$key]=$true}
        $backupType=[string](Get-AutoRunnerPropertyValue -InputObject $job -Name 'BackupType' -Default 'Default')
        if($backupType -notin @('Default','Full','FullCopy','Diff','TranLog','TranLogCopy')){$issues.Add("Tipo de backup inválido em '$name': $backupType.")}
        try{if(-not(ConvertTo-AutoRunnerBoolean -Value (Get-AutoRunnerPropertyValue -InputObject $job -Name 'ConfirmedByTechnician') -Default $false -Name 'ConfirmedByTechnician')){$issues.Add("Job sem confirmação técnica: '$name'.")}}catch{$issues.Add("Confirmação inválida em '$name': $($_.Exception.Message)")}
        $scheduled=Get-AutoRunnerPropertyValue -InputObject $job -Name 'IsScheduled'
        if($null -ne $scheduled){try{[void](ConvertTo-AutoRunnerBoolean -Value $scheduled -Name 'IsScheduled')}catch{$issues.Add("IsScheduled inválido em '$name'.")}}
    }

    $execution=Get-AutoRunnerPropertyValue -InputObject $Config -Name 'Execution'
    $ranges=@(
        [pscustomobject]@{Name='StartupDelayMinutes';Min=0;Max=120},
        [pscustomobject]@{Name='MinimumIntervalHours';Min=0;Max=720},
        [pscustomobject]@{Name='RetryCount';Min=0;Max=10},
        [pscustomobject]@{Name='RetryDelayMinutes';Min=0;Max=60},
        [pscustomobject]@{Name='ServiceWaitSeconds';Min=0;Max=1800},
        [pscustomobject]@{Name='SqlServiceWaitSeconds';Min=0;Max=1800},
        [pscustomobject]@{Name='ExecutionTimeLimitHours';Min=1;Max=168},
        [pscustomobject]@{Name='PostJobDelaySeconds';Min=0;Max=600},
        [pscustomobject]@{Name='TaskRestartCount';Min=1;Max=10},
        [pscustomobject]@{Name='TaskRestartIntervalMinutes';Min=1;Max=1440}
    )
    foreach($range in $ranges){
        $name=[string]$range.Name;$value=Get-AutoRunnerPropertyValue -InputObject $execution -Name $name
        $number=0
        if($null -eq $value -or -not [int]::TryParse([string]$value,[ref]$number) -or $number -lt [int]$range.Min -or $number -gt [int]$range.Max){$issues.Add("$name fora da faixa $($range.Min)..$($range.Max).")}
    }
    foreach($name in @('RetryOnCliError','StopOnFirstFailure','TaskRestartOnFailure')){try{[void](ConvertTo-AutoRunnerBoolean -Value (Get-AutoRunnerPropertyValue -InputObject $execution -Name $name) -Name $name)}catch{$issues.Add($_.Exception.Message)}}
    $sqlMode=[string](Get-AutoRunnerPropertyValue -InputObject $execution -Name 'SqlServiceWaitMode' -Default '')
    if($sqlMode -notin @('None','AnyAutomaticLocal','AllAutomaticLocal')){$issues.Add("SqlServiceWaitMode inválido: $sqlMode.")}

    $logging=Get-AutoRunnerPropertyValue -InputObject $Config -Name 'Logging'
    foreach($range in @(
        [pscustomobject]@{Name='MaxSizeMB';Min=1;Max=1024},
        [pscustomobject]@{Name='KeepFiles';Min=1;Max=50},
        [pscustomobject]@{Name='RetentionDays';Min=1;Max=3650}
    )){
        $name=[string]$range.Name;$value=Get-AutoRunnerPropertyValue -InputObject $logging -Name $name;$number=0
        if($null -eq $value -or -not [int]::TryParse([string]$value,[ref]$number) -or $number -lt [int]$range.Min -or $number -gt [int]$range.Max){$issues.Add("Logging.$name fora da faixa $($range.Min)..$($range.Max).")}
    }

    $security=Get-AutoRunnerPropertyValue -InputObject $Config -Name 'Security'
    try{if(-not(ConvertTo-AutoRunnerBoolean -Value (Get-AutoRunnerPropertyValue -InputObject $security -Name 'EnforceManifest') -Default $false -Name 'EnforceManifest')){$issues.Add('EnforceManifest deve permanecer habilitado.')}}catch{$issues.Add($_.Exception.Message)}
    if($RequireSecurityHashes){
        foreach($name in @('RunnerSha256','CoreModuleSha256','ManifestSha256')){
            $value=[string](Get-AutoRunnerPropertyValue -InputObject $security -Name $name -Default '')
            if($value -notmatch '^[A-Fa-f0-9]{64}$'){$issues.Add("Security.$name ausente ou inválido.")}
        }
    }
    return [pscustomobject]@{IsValid=($issues.Count -eq 0);Issues=@($issues)}
}

function Format-AutoRunnerNormalizedPath {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$Path)
    $full = [IO.Path]::GetFullPath($Path)
    $root = [IO.Path]::GetPathRoot($full)
    if (-not [string]::IsNullOrEmpty($root) -and $full.Length -gt $root.Length) {
        return $full.TrimEnd('\')
    }
    return $full
}

function Test-AutoRunnerPathIsWithin {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$ChildPath, [Parameter(Mandatory = $true)][string]$ParentPath)
    try {
        $child = Format-AutoRunnerNormalizedPath -Path $ChildPath
        $parent = Format-AutoRunnerNormalizedPath -Path $ParentPath
        if ($child -ieq $parent) { return $true }
        $prefix = if ($parent.EndsWith('\')) { $parent } else { $parent + '\' }
        return $child.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
    }
    catch { return $false }
}

function Get-AutoRunnerReparseTag {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$Path)
    if (-not (Test-AutoRunnerIsWindows)) { return $null }
    if (-not ('AlphaSoftware.AutoRunner.ReparseTagInspector' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace AlphaSoftware.AutoRunner {
    public static class ReparseTagInspector {
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct WIN32_FIND_DATAW {
            public uint dwFileAttributes;
            public System.Runtime.InteropServices.ComTypes.FILETIME ftCreationTime;
            public System.Runtime.InteropServices.ComTypes.FILETIME ftLastAccessTime;
            public System.Runtime.InteropServices.ComTypes.FILETIME ftLastWriteTime;
            public uint nFileSizeHigh;
            public uint nFileSizeLow;
            public uint dwReserved0;
            public uint dwReserved1;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
            public string cFileName;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)]
            public string cAlternateFileName;
        }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr FindFirstFileW(string lpFileName, out WIN32_FIND_DATAW lpFindFileData);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool FindClose(IntPtr hFindFile);
        public static long GetTag(string path) {
            if (string.IsNullOrEmpty(path)) return -1;
            WIN32_FIND_DATAW data;
            IntPtr h = FindFirstFileW(path.TrimEnd('\\'), out data);
            if (h == new IntPtr(-1)) return -1;
            FindClose(h);
            if ((data.dwFileAttributes & 0x400u) == 0) return 0;
            return (long)data.dwReserved0;
        }
    }
}
'@ -ErrorAction Stop
    }
    try {
        $raw = [AlphaSoftware.AutoRunner.ReparseTagInspector]::GetTag($Path)
        if ($raw -le 0) { return $null }
        return [uint32]$raw
    } catch {
        return $null
    }
}

function Test-AutoRunnerIsCloudFilesReparseTag {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][uint32]$Tag)
    # Microsoft Cloud Files placeholder/directory tags (IO_REPARSE_TAG_CLOUD*): 0x9000001A..0x9000F01A
    # Never matches NTFS MountPoint/Junction (0xA0000003) or SymLink (0xA000000C).
    return (([int64]$Tag -band 0xFFFF0FFFL) -eq 0x9000001AL)
}

function Test-AutoRunnerPathHasReparsePoint {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [string]$StopAtPath = $env:ProgramData,
        [switch]$AllowCloudFilesReparsePoint
    )
    try {
        $current = Format-AutoRunnerNormalizedPath -Path $Path
        $stop = Format-AutoRunnerNormalizedPath -Path $StopAtPath
        while (Test-AutoRunnerPathIsWithin -ChildPath $current -ParentPath $stop) {
            if (Test-Path -LiteralPath $current) {
                $item = Get-Item -LiteralPath $current -Force -ErrorAction Stop
                if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                    if ($AllowCloudFilesReparsePoint) {
                        $tag = Get-AutoRunnerReparseTag -Path $current
                        if ($null -eq $tag -or -not (Test-AutoRunnerIsCloudFilesReparseTag -Tag $tag)) {
                            return $true
                        }
                    } else {
                        return $true
                    }
                }
            }
            if ($current -ieq $stop) { break }
            $parent = Split-Path -Parent $current
            if ([string]::IsNullOrWhiteSpace($parent)) { break }
            $next = Format-AutoRunnerNormalizedPath -Path $parent
            if ($next -ieq $current) { break }
            $current = $next
        }
        return $false
    }
    catch {
        throw ("Não foi possível inspecionar componentes do caminho para detectar reparse points: " + $_.Exception.Message)
    }
}

function New-AutoRunnerPrivilegedScratchDirectory {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$Prefix)
    if (-not (Test-AutoRunnerIsWindows)) { throw 'Diretório temporário privilegiado é suportado somente no Windows.' }
    if (-not (Test-AutoRunnerAdministrator)) { throw 'Administrador necessário para criar diretório temporário privilegiado.' }
    if ($Prefix -notmatch '^[A-Za-z0-9-]{3,64}$') { throw "Prefixo temporário privilegiado inválido: $Prefix" }
    if ([string]::IsNullOrWhiteSpace($env:ProgramFiles)) { throw 'Program Files não está disponível.' }
    $base = [IO.Path]::GetFullPath($env:ProgramFiles).TrimEnd('\')
    if (-not (Test-Path -LiteralPath $base -PathType Container)) { throw "Program Files não encontrado: $base" }
    if (Test-AutoRunnerPathHasReparsePoint -Path $base -StopAtPath ([IO.Path]::GetPathRoot($base))) { throw "Program Files contém junction ou link simbólico: $base" }

    for ($attempt = 0; $attempt -lt 16; $attempt++) {
        $leaf = $Prefix + [Guid]::NewGuid().ToString('N')
        $path = Join-Path $base $leaf
        if (Test-Path -LiteralPath $path) { continue }
        $security = New-Object Security.AccessControl.DirectorySecurity
        $security.SetAccessRuleProtection($true, $false)
        $administrators = New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544')
        try { $security.SetOwner($administrators) } catch {}
        $inheritance = [Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit
        $propagation = [Security.AccessControl.PropagationFlags]::None
        $allow = [Security.AccessControl.AccessControlType]::Allow
        foreach ($sidText in @('S-1-5-18','S-1-5-32-544')) {
            $sid = New-Object Security.Principal.SecurityIdentifier($sidText)
            $rule = New-Object Security.AccessControl.FileSystemAccessRule($sid,[Security.AccessControl.FileSystemRights]::FullControl,$inheritance,$propagation,$allow)
            [void]$security.AddAccessRule($rule)
        }
        try {
            [IO.Directory]::CreateDirectory($path, $security) | Out-Null
            $full = [IO.Path]::GetFullPath($path).TrimEnd('\')
            if (([IO.Path]::GetFullPath((Split-Path -Parent $full)).TrimEnd('\')) -ine $base) { throw "Diretório temporário saiu da raiz privilegiada: $full" }
            if (Test-AutoRunnerTreeHasReparsePoint -Path $full) { throw "Diretório temporário privilegiado contém reparse point: $full" }
            $unsafe = @(Get-AutoRunnerUnsafeAclEntries -Path $full -CurrentOnly)
            if ($unsafe.Count -gt 0) { throw ('Diretório temporário privilegiado permaneceu gravável por identidade ampla: ' + ($unsafe -join '; ')) }
            return $full
        }
        catch {
            try {
                if (Test-Path -LiteralPath $path -PathType Container) { [IO.Directory]::Delete($path, $true) }
            } catch {}
            throw
        }
    }
    throw 'Não foi possível criar um diretório temporário privilegiado.'
}

function Remove-AutoRunnerPrivilegedScratchDirectory {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$Path, [Parameter(Mandatory = $true)][string[]]$AllowedPrefixes)
    if ([string]::IsNullOrWhiteSpace($Path) -or -not (Test-Path -LiteralPath $Path)) { return }
    if ([string]::IsNullOrWhiteSpace($env:ProgramFiles)) { throw 'Program Files não está disponível para limpeza privilegiada.' }
    $base = [IO.Path]::GetFullPath($env:ProgramFiles).TrimEnd('\')
    $full = [IO.Path]::GetFullPath($Path).TrimEnd('\')
    $parent = [IO.Path]::GetFullPath((Split-Path -Parent $full)).TrimEnd('\')
    if ($parent -ine $base) { throw "Limpeza privilegiada recusada fora da raiz imediata de Program Files: $full" }
    $leaf = Split-Path -Leaf $full
    $matched = $false
    foreach ($prefix in @($AllowedPrefixes)) {
        if ([string]::IsNullOrWhiteSpace($prefix)) { continue }
        if ($leaf.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)) {
            $suffix = $leaf.Substring($prefix.Length)
            if ($suffix -match '^[A-Fa-f0-9]{32}$') { $matched = $true; break }
        }
    }
    if (-not $matched) { throw "Limpeza privilegiada recusada para nome inesperado: $leaf" }
    $inspection = Get-AutoRunnerTreeInspection -Path $full
    if (-not $inspection.InspectionSucceeded) { throw ('Limpeza privilegiada recusada porque a árvore não pôde ser inspecionada: ' + ($inspection.Errors -join '; ')) }
    if ($inspection.HasReparsePoint) { throw ('Limpeza privilegiada recusada: junction ou link simbólico em ' + ($inspection.ReparsePoints -join '; ')) }
    Remove-Item -LiteralPath $full -Recurse -Force
}

function Get-AutoRunnerTreeInspection {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$Path)
    $reparsePoints = [System.Collections.Generic.List[string]]::new()
    $errors = [System.Collections.Generic.List[string]]::new()
    try {
        $full = [IO.Path]::GetFullPath($Path).TrimEnd('\')
        if (-not (Test-Path -LiteralPath $full)) {
            return [pscustomobject]@{ Path=$full; Exists=$false; InspectionSucceeded=$true; HasReparsePoint=$false; ReparsePoints=@(); Errors=@() }
        }
        $queue = New-Object 'System.Collections.Generic.Queue[string]'
        $queue.Enqueue($full)
        while ($queue.Count -gt 0) {
            $current = $queue.Dequeue()
            try { $item = Get-Item -LiteralPath $current -Force -ErrorAction Stop }
            catch { $errors.Add($current + ': ' + $_.Exception.Message); continue }
            if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                $reparsePoints.Add($item.FullName)
                continue
            }
            if (-not $item.PSIsContainer) { continue }
            $children = @()
            try { $children = @(Get-ChildItem -LiteralPath $item.FullName -Force -ErrorAction Stop) }
            catch { $errors.Add($item.FullName + ': ' + $_.Exception.Message); continue }
            foreach ($child in $children) {
                if (($child.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                    $reparsePoints.Add($child.FullName)
                    continue
                }
                if ($child.PSIsContainer) { $queue.Enqueue($child.FullName) }
            }
        }
        return [pscustomobject]@{
            Path = $full
            Exists = $true
            InspectionSucceeded = ($errors.Count -eq 0)
            HasReparsePoint = ($reparsePoints.Count -gt 0)
            ReparsePoints = @($reparsePoints)
            Errors = @($errors)
        }
    }
    catch {
        $errors.Add($_.Exception.Message)
        return [pscustomobject]@{ Path=$Path; Exists=$false; InspectionSucceeded=$false; HasReparsePoint=$false; ReparsePoints=@(); Errors=@($errors) }
    }
}

function Test-AutoRunnerTreeHasReparsePoint {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$Path)
    $inspection = Get-AutoRunnerTreeInspection -Path $Path
    if (-not $inspection.InspectionSucceeded) {
        throw ('Não foi possível inspecionar a árvore com segurança: ' + ($inspection.Errors -join '; '))
    }
    return [bool]$inspection.HasReparsePoint
}

function Remove-AutoRunnerTreeNoFollow {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$Path, [switch]$IgnoreMissing)
    $full = [IO.Path]::GetFullPath($Path).TrimEnd('\')
    if (-not (Test-Path -LiteralPath $full)) {
        if ($IgnoreMissing) { return }
        throw "Caminho não encontrado: $full"
    }
    $item = Get-Item -LiteralPath $full -Force -ErrorAction Stop
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        if ($item.PSIsContainer) { [IO.Directory]::Delete($full, $false) }
        else { [IO.File]::Delete($full) }
        return
    }
    if ($item.PSIsContainer) {
        foreach ($child in @(Get-ChildItem -LiteralPath $full -Force -ErrorAction Stop)) {
            Remove-AutoRunnerTreeNoFollow -Path $child.FullName
        }
        [IO.Directory]::Delete($full, $false)
        return
    }
    try { [IO.File]::SetAttributes($full, [IO.FileAttributes]::Normal) } catch {}
    [IO.File]::Delete($full)
}

function Test-AutoRunnerSupportPath {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$Path, [switch]$RequireExactDefault)
    try {
        $full = [IO.Path]::GetFullPath($Path).TrimEnd('\')
        $programData = [IO.Path]::GetFullPath($env:ProgramData).TrimEnd('\')
        $default = [IO.Path]::GetFullPath($script:DefaultSupportDir).TrimEnd('\')
        if ($RequireExactDefault -and $full -ine $default) { return $false }
        if ($full -ieq $programData) { return $false }
        $prefix = $programData + '\'
        if (-not $full.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { return $false }
        if (Test-AutoRunnerPathHasReparsePoint -Path $full -StopAtPath $programData) { return $false }
        return $true
    }
    catch { return $false }
}

function Get-AutoRunnerUnsafeAclEntries {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$Path, [switch]$DenyAnyBroadRead, [switch]$CurrentOnly)
    $issues = [System.Collections.Generic.List[string]]::new()
    $broadSids = @('S-1-1-0', 'S-1-5-11', 'S-1-5-32-545', 'S-1-5-4', 'S-1-15-2-1', 'S-1-15-2-2')
    # Avalia por SID em SecurityIdentifier (independente de idioma do Windows) e
    # inclui GENERIC_ALL (0x10000000) e GENERIC_WRITE (0x40000000) junto aos
    # direitos atômicos de escrita, preservando ReadAndExecute legítimo.
    $writeMask = (([int64][int]([Security.AccessControl.FileSystemRights]::WriteData -bor
        [Security.AccessControl.FileSystemRights]::AppendData -bor
        [Security.AccessControl.FileSystemRights]::WriteExtendedAttributes -bor
        [Security.AccessControl.FileSystemRights]::WriteAttributes -bor
        [Security.AccessControl.FileSystemRights]::Delete -bor
        [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor
        [Security.AccessControl.FileSystemRights]::ChangePermissions -bor
        [Security.AccessControl.FileSystemRights]::TakeOwnership)) -band [int64]0xFFFFFFFF) -bor [int64]0x10000000 -bor [int64]0x40000000
    $targets = [System.Collections.Generic.List[string]]::new()
    $targets.Add($Path)
    if (-not $CurrentOnly -and (Test-Path -LiteralPath $Path -PathType Container)) {
        foreach ($item in @(Get-ChildItem -LiteralPath $Path -Force -Recurse -ErrorAction Stop)) { $targets.Add($item.FullName) }
    }
    foreach ($target in @($targets | Sort-Object -Unique)) {
        $acl = Get-Acl -LiteralPath $target -ErrorAction Stop
        foreach ($entry in @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))) {
            $sid = [string]$entry.IdentityReference.Value
            if ($sid -notin $broadSids -or $entry.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow) { continue }
            $rights = ([int64][int]$entry.FileSystemRights) -band [int64]0xFFFFFFFF
            if ($DenyAnyBroadRead -or (($rights -band $writeMask) -ne 0)) {
                $issues.Add("$target | $sid | $($entry.FileSystemRights) | herdado=$($entry.IsInherited)")
            }
        }
    }
    return @($issues)
}

function Protect-AutoRunnerDirectory {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$Path)
    if (-not (Test-AutoRunnerSupportPath -Path $Path)) { throw "Caminho de suporte inseguro: $Path" }
    # 3.0.1: requisito explícito de produto. A mesma política FullControl aplicada
    # ao diretório do aplicativo também se aplica a ProgramData e seus recursos.
    return Set-AutoRunnerProductFullControlAcl -Path $Path
}

function Get-AutoRunnerInstalledState {
    [CmdletBinding()]
    param(
        [string]$SupportDir = $script:DefaultSupportDir,
        [string]$TaskName = $script:DefaultTaskName,
        [string]$TaskPath = $script:DefaultTaskPath
    )
    $configPath = Join-Path $SupportDir 'config.json'
    $statePath = Join-Path $SupportDir 'state.json'
    $config = $null
    $state = $null
    $errors = [System.Collections.Generic.List[string]]::new()
    try { $config = Read-AutoRunnerJson -Path $configPath -AllowMissing } catch { $errors.Add('Configuração: ' + $_.Exception.Message) }
    try { if(Test-Path -LiteralPath $statePath -PathType Leaf){$state = Read-AutoRunnerState -Path $statePath} } catch { $errors.Add('Estado: ' + $_.Exception.Message) }
    $task = $null
    if (Test-AutoRunnerIsWindows) {
        try { $task = Get-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath -ErrorAction Stop }
        catch { $task = $null }
    }
    return [pscustomobject]@{
        HasConfiguration = ($null -ne $config)
        HasTask = ($null -ne $task)
        IsInstalled = ($null -ne $config -and $null -ne $task)
        IsComplete = ($null -ne $config -and $null -ne $task)
        SupportDir = $SupportDir
        Config = $config
        State = $state
        Task = $task
        ConfigPath = $configPath
        StatePath = $statePath
        Errors = @($errors)
    }
}

function Ensure-AutoRunnerTaskFolder {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$TaskPath)
    if ([string]::IsNullOrWhiteSpace($TaskPath) -or $TaskPath -eq '\') { return }
    $service = New-Object -ComObject 'Schedule.Service'
    $service.Connect()
    $currentFolder = $service.GetFolder('\')
    foreach ($segment in $TaskPath.Trim('\').Split('\')) {
        if ([string]::IsNullOrWhiteSpace($segment)) { continue }
        try { $currentFolder = $currentFolder.GetFolder($segment) }
        catch { $currentFolder = $currentFolder.CreateFolder($segment, $null) }
    }
}

function Register-AutoRunnerScheduledTask {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$SupportDir,
        [Parameter(Mandatory = $true)]$Config,
        [string]$TaskName = $script:DefaultTaskName,
        [string]$TaskPath = $script:DefaultTaskPath
    )
    if (-not (Test-AutoRunnerAdministrator)) { throw 'Administrador necessario para registrar tarefa.' }
    $runner = Join-Path $SupportDir 'scripts\Run-SQLBackupAndFTPJob.ps1'
    if (-not (Test-Path -LiteralPath $runner)) { throw "Runner nao encontrado: $runner" }
    $powershell = Get-AutoRunnerWindowsPowerShellPath
    $arguments = Join-AutoRunnerProcessArguments -Arguments @('-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',$runner,'-Trigger','Startup','-SupportDir',$SupportDir)
    $action = New-ScheduledTaskAction -Execute $powershell -Argument $arguments -WorkingDirectory $SupportDir
    $trigger = New-ScheduledTaskTrigger -AtStartup
    $delayMinutes = [int]$Config.Execution.StartupDelayMinutes
    if ($delayMinutes -gt 0) { $trigger.Delay = 'PT{0}M' -f $delayMinutes }
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $settingsParams = @{
        AllowStartIfOnBatteries = $true
        DontStopIfGoingOnBatteries = $true
        StartWhenAvailable = $true
        MultipleInstances = 'IgnoreNew'
        ExecutionTimeLimit = (New-TimeSpan -Hours ([int]$Config.Execution.ExecutionTimeLimitHours))
    }
    if ([bool]$Config.Execution.TaskRestartOnFailure) {
        $restartCount = [int]$Config.Execution.TaskRestartCount
        $restartInterval = [int]$Config.Execution.TaskRestartIntervalMinutes
        if ($restartCount -lt 1) { throw 'TaskRestartCount deve ser maior que zero quando o reinício da tarefa estiver habilitado.' }
        if ($restartInterval -lt 1) { throw 'TaskRestartIntervalMinutes deve ser maior que zero quando o reinício da tarefa estiver habilitado.' }
        $settingsParams.RestartCount = $restartCount
        $settingsParams.RestartInterval = (New-TimeSpan -Minutes $restartInterval)
    }
    $settings = New-ScheduledTaskSettingsSet @settingsParams
    Ensure-AutoRunnerTaskFolder -TaskPath $TaskPath
    $task = New-ScheduledTask -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description ('Executa jobs selecionados do SQLBackupAndFTP no boot. AutoRunner {0}.' -f $script:AutoRunnerVersion)
    Register-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath -InputObject $task -Force | Out-Null
    return Get-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath
}

# Uma instalação tem uma única entrada em Aplicativos instalados. SQLBackupAndFTPAuto só vale para a
# automação sem o aplicativo (pacote portátil); com o aplicativo instalado ela seria uma duplicata.
function Remove-AutoRunnerLegacyUninstallEntry {
    foreach ($root in @('HKLM:\Software', 'HKLM:\Software\WOW6432Node')) {
        $legacy = "$root\Microsoft\Windows\CurrentVersion\Uninstall\SQLBackupAndFTPAuto"
        if (Test-Path -LiteralPath $legacy) { Remove-Item -LiteralPath $legacy -Recurse -Force -ErrorAction Stop }
    }
}

function Register-AutoRunnerUninstallEntry {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$SupportDir)
    $applicationDir=Get-AutoRunnerApplicationInstallDir
    if($applicationDir){ Remove-AutoRunnerLegacyUninstallEntry; return }
    $key = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\SQLBackupAndFTPAuto'
    if (-not (Test-Path -LiteralPath $key)) { New-Item -Path $key -Force | Out-Null }
    $ps = Get-AutoRunnerWindowsPowerShellPath
    $manager = Join-Path $SupportDir 'scripts\Manager.ps1'
    $uninstall = (ConvertTo-AutoRunnerProcessArgument -Value $ps) + ' ' + (Join-AutoRunnerProcessArguments -Arguments @('-NoProfile','-ExecutionPolicy','Bypass','-File',$manager,'-Action','Uninstall','-SupportDir',$SupportDir))
    $quietUninstall = (ConvertTo-AutoRunnerProcessArgument -Value $ps) + ' ' + (Join-AutoRunnerProcessArguments -Arguments @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',(Join-Path $SupportDir 'scripts\Uninstall-SQLBackupAndFTP-Auto.ps1'),'-SupportDir',$SupportDir,'-KeepDiagnostics','-Quiet'))
    $repair = (ConvertTo-AutoRunnerProcessArgument -Value $ps) + ' ' + (Join-AutoRunnerProcessArguments -Arguments @('-NoProfile','-ExecutionPolicy','Bypass','-File',$manager,'-Action','Repair','-SupportDir',$SupportDir))
    New-ItemProperty -Path $key -Name DisplayName -Value 'SQLBackupAndFTP AutoRunner' -PropertyType String -Force | Out-Null
    New-ItemProperty -Path $key -Name DisplayVersion -Value $script:AutoRunnerVersion -PropertyType String -Force | Out-Null
    New-ItemProperty -Path $key -Name Publisher -Value 'Guilherme Gonçalves Dalanhol' -PropertyType String -Force | Out-Null
    New-ItemProperty -Path $key -Name InstallLocation -Value $SupportDir -PropertyType String -Force | Out-Null
    New-ItemProperty -Path $key -Name UninstallString -Value $uninstall -PropertyType String -Force | Out-Null
    New-ItemProperty -Path $key -Name QuietUninstallString -Value $quietUninstall -PropertyType String -Force | Out-Null
    New-ItemProperty -Path $key -Name ModifyPath -Value $repair -PropertyType String -Force | Out-Null
    New-ItemProperty -Path $key -Name InstallDate -Value (Get-Date -Format 'yyyyMMdd') -PropertyType String -Force | Out-Null
    $icon = Join-Path $SupportDir 'assets\AutoRunner.ico'
    if (Test-Path -LiteralPath $icon) { New-ItemProperty -Path $key -Name DisplayIcon -Value $icon -PropertyType String -Force | Out-Null }
    $sizeMeasure = Get-ChildItem -LiteralPath $SupportDir -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum
    $sizeBytes = if ($null -ne $sizeMeasure.Sum) { [int64]$sizeMeasure.Sum } else { 0 }
    $estimatedKB = [int]([math]::Ceiling($sizeBytes / 1KB))
    New-ItemProperty -Path $key -Name EstimatedSize -Value $estimatedKB -PropertyType DWord -Force | Out-Null
    New-ItemProperty -Path $key -Name NoModify -Value 0 -PropertyType DWord -Force | Out-Null
    New-ItemProperty -Path $key -Name NoRepair -Value 0 -PropertyType DWord -Force | Out-Null
}

function New-AutoRunnerShortcut {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$SupportDir)
    $startMenu = Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs\Alpha Software'
    New-Item -ItemType Directory -Path $startMenu -Force | Out-Null
    $shortcutPath = Join-Path $startMenu 'SQLBackupAndFTP AutoRunner.lnk'
    $shell = $null
    $shortcut = $null
    try {
        $shell = New-Object -ComObject WScript.Shell
        $shortcut = $shell.CreateShortcut($shortcutPath)
        $launcher=Get-AutoRunnerLauncherPath
        if($launcher){
            $shortcut.TargetPath=$launcher
            $shortcut.Arguments=''
            $shortcut.WorkingDirectory=Split-Path -Parent $launcher
        }
        else{
            $shortcut.TargetPath = Get-AutoRunnerWindowsPowerShellPath
            $shortcut.Arguments = Join-AutoRunnerProcessArguments -Arguments @('-NoProfile','-ExecutionPolicy','Bypass','-File',(Join-Path $SupportDir 'scripts\Manager.ps1'),'-SupportDir',$SupportDir)
            $shortcut.WorkingDirectory = $SupportDir
        }
        $shortcut.Description = 'Gerenciar SQLBackupAndFTP AutoRunner'
        $app = Join-Path $SupportDir 'assets\AutoRunner.ico'
        if (Test-Path -LiteralPath $app) { $shortcut.IconLocation = $app }
        $shortcut.Save()
    }
    finally {
        if ($shortcut) { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shortcut) }
        if ($shell) { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell) }
    }
    return $shortcutPath
}

function Remove-AutoRunnerIntegration {
    [CmdletBinding()]
    param(
        [string]$TaskName = $script:DefaultTaskName,
        [string]$TaskPath = $script:DefaultTaskPath
    )
    try { Stop-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath -ErrorAction SilentlyContinue } catch {}
    try { Unregister-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath -Confirm:$false -ErrorAction SilentlyContinue } catch {}
    if(-not (Get-AutoRunnerApplicationInstallDir)){
        Remove-Item -LiteralPath 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\SQLBackupAndFTPAuto' -Recurse -Force -ErrorAction SilentlyContinue
        $shortcut = Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs\Alpha Software\SQLBackupAndFTP AutoRunner.lnk'
        Remove-Item -LiteralPath $shortcut -Force -ErrorAction SilentlyContinue
        $shortcutFolder = Split-Path -Parent $shortcut
        if (Test-Path -LiteralPath $shortcutFolder) {
            if (@(Get-ChildItem -LiteralPath $shortcutFolder -Force -ErrorAction SilentlyContinue).Count -eq 0) { Remove-Item -LiteralPath $shortcutFolder -Force -ErrorAction SilentlyContinue }
        }
    }
    if ($TaskPath -ne '\') {
        try {
            $scheduler = New-Object -ComObject 'Schedule.Service'
            $scheduler.Connect()
            $normalized = $TaskPath.Trim('\')
            $separator = $normalized.LastIndexOf('\')
            if ($separator -ge 0) {
                $parentTaskPath = '\' + $normalized.Substring(0, $separator)
                $leaf = $normalized.Substring($separator + 1)
            }
            else {
                $parentTaskPath = '\'
                $leaf = $normalized
            }
            $parentFolder = $scheduler.GetFolder($parentTaskPath)
            $targetFolder = $parentFolder.GetFolder($leaf)
            if ($targetFolder.GetTasks(0).Count -eq 0 -and $targetFolder.GetFolders(0).Count -eq 0) {
                $parentFolder.DeleteFolder($leaf, 0)
            }
        } catch {}
    }
}

function Test-AutoRunnerInstallation {
    [CmdletBinding()]
    param(
        [string]$SupportDir = $script:DefaultSupportDir,
        [string]$TaskName = $script:DefaultTaskName,
        [string]$TaskPath = $script:DefaultTaskPath
    )
    $checks = [System.Collections.Generic.List[object]]::new()
    function Add-Check([string]$Name, [bool]$Ok, [string]$Detail) {
        $checks.Add([pscustomobject]@{ Name = $Name; Ok = $Ok; Detail = $Detail })
    }

    $supportExists = Test-Path -LiteralPath $SupportDir -PathType Container
    Add-Check 'Diretório de suporte' $supportExists $SupportDir
    if ($supportExists) {
        try {
            $supportItem = Get-Item -LiteralPath $SupportDir -Force
            Add-Check 'Diretório não é reparse point' (($supportItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) ([string]$supportItem.Attributes)
            Add-Check 'Árvore sem reparse points' (-not (Test-AutoRunnerTreeHasReparsePoint -Path $SupportDir)) 'Verificação recursiva de junctions e links simbólicos'
        } catch { Add-Check 'Diretório não é reparse point' $false $_.Exception.Message }
    }

    $configPath = Join-Path $SupportDir 'config.json'
    $config = $null
    try { $config = Read-AutoRunnerJson -Path $configPath; Add-Check 'Configuração JSON' $true $configPath }
    catch { Add-Check 'Configuração JSON' $false $_.Exception.Message }

    foreach ($relative in @(
        'scripts\Run-SQLBackupAndFTPJob.ps1',
        'scripts\Manager.ps1',
        'scripts\Install-SQLBackupAndFTP-Auto.ps1',
        'scripts\Uninstall-SQLBackupAndFTP-Auto.ps1',
        'modules\AutoRunner.Core.psm1',
        'manifest.json'
    )) {
        $full = Join-Path $SupportDir $relative
        Add-Check $relative (Test-Path -LiteralPath $full -PathType Leaf) $full
    }

    $manifestPath = Join-Path $SupportDir 'manifest.json'
    if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
        try {
            $manifestObject = Read-AutoRunnerJson -Path $manifestPath
            Add-Check 'Produto do manifesto' ([string]$manifestObject.Product -eq 'SQLBackupAndFTP AutoRunner') ([string]$manifestObject.Product)
            Add-Check 'Versão do manifesto' ([string]$manifestObject.Version -eq $script:AutoRunnerVersion) ([string]$manifestObject.Version)
            $manifest = Test-AutoRunnerManifest -RootPath $SupportDir -ManifestPath $manifestPath
            Add-Check 'Integridade do manifesto' $manifest.IsValid ($manifest.Issues -join '; ')
        } catch { Add-Check 'Integridade do manifesto' $false $_.Exception.Message }
    }

    try {
        $task = Get-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath -ErrorAction Stop
        Add-Check 'Tarefa agendada' $true ($TaskPath + $TaskName)
        $actionText = (@($task.Actions) | ForEach-Object { $_.Execute + ' ' + $_.Arguments }) -join '; '
        $actionOk = ($actionText -match [regex]::Escape('Run-SQLBackupAndFTPJob.ps1')) -and ($actionText -match [regex]::Escape($SupportDir))
        Add-Check 'Ação da tarefa' $actionOk $actionText
        try {
            [xml]$taskXml = Export-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath
            $ns = New-Object Xml.XmlNamespaceManager($taskXml.NameTable)
            $ns.AddNamespace('t', $taskXml.DocumentElement.NamespaceURI)
            $userId = [string]$taskXml.SelectSingleNode('//t:Principals/t:Principal/t:UserId', $ns).InnerText
            $runLevel = [string]$taskXml.SelectSingleNode('//t:Principals/t:Principal/t:RunLevel', $ns).InnerText
            $bootTrigger = $taskXml.SelectSingleNode('//t:Triggers/t:BootTrigger', $ns)
            $multipleInstances = [string]$taskXml.SelectSingleNode('//t:Settings/t:MultipleInstancesPolicy', $ns).InnerText
            $startWhenAvailable = [string]$taskXml.SelectSingleNode('//t:Settings/t:StartWhenAvailable', $ns).InnerText
            Add-Check 'Tarefa executa como SYSTEM' ($userId -match '(?i)^(SYSTEM|S-1-5-18)$') $userId
            Add-Check 'Tarefa com privilégio máximo' ($runLevel -eq 'HighestAvailable') $runLevel
            Add-Check 'Gatilho de inicialização' ($null -ne $bootTrigger) $(if ($bootTrigger) { 'BootTrigger presente' } else { 'BootTrigger ausente' })
            Add-Check 'Política de instância única' ($multipleInstances -eq 'IgnoreNew') $multipleInstances
            Add-Check 'Iniciar quando disponível' ($startWhenAvailable -match '(?i)^true$') $startWhenAvailable
        } catch { Add-Check 'XML da tarefa' $false $_.Exception.Message }
    } catch { Add-Check 'Tarefa agendada' $false $_.Exception.Message }

    if ($config) {
        try {
            $configValidation=Test-AutoRunnerConfiguration -Config $config -RequireSecurityHashes -RequireExistingCli
            Add-Check 'Validação estrutural da configuração' $configValidation.IsValid ($configValidation.Issues -join '; ')
        } catch { Add-Check 'Validação estrutural da configuração' $false $_.Exception.Message }
        Add-Check 'Produto da configuração' ([string]$config.Product -eq 'SQLBackupAndFTP AutoRunner') ([string]$config.Product)
        Add-Check 'Schema da configuração' ([int]$config.SchemaVersion -eq $script:ConfigSchemaVersion) ('Atual={0}; Esperado={1}' -f $config.SchemaVersion, $script:ConfigSchemaVersion)
        Add-Check 'CLI configurada' (Test-Path -LiteralPath ([string]$config.SqlBackupAndFTP.CliPath) -PathType Leaf) ([string]$config.SqlBackupAndFTP.CliPath)
        try{$cliSecurity=Test-AutoRunnerExecutionPathSecurity -ExecutablePath ([string]$config.SqlBackupAndFTP.CliPath);Add-Check 'Diretório da CLI protegido' $cliSecurity.IsSafe ($cliSecurity.Issues -join '; ')}catch{Add-Check 'Diretório da CLI protegido' $false $_.Exception.Message}
        Add-Check 'Jobs configurados' (@($config.Jobs).Count -gt 0) (('{0} job(s)' -f @($config.Jobs).Count))
        $duplicates = @($config.Jobs | Group-Object { ([string]$_.Name).Trim().ToLowerInvariant() } | Where-Object Count -gt 1)
        Add-Check 'Jobs sem duplicidade' ($duplicates.Count -eq 0) ((@($duplicates | ForEach-Object { $_.Name })) -join ', ')
        $unconfirmed=[System.Collections.Generic.List[string]]::new()
        foreach($job in @($config.Jobs)){
            try{if(-not(ConvertTo-AutoRunnerBoolean -Value (Get-AutoRunnerPropertyValue -InputObject $job -Name 'ConfirmedByTechnician') -Default $false -Name 'ConfirmedByTechnician')){$unconfirmed.Add([string]$job.Name)}}catch{$unconfirmed.Add(([string]$job.Name)+': '+$_.Exception.Message)}
        }
        Add-Check 'Jobs com confirmação técnica' ($unconfirmed.Count -eq 0) ($unconfirmed -join '; ')
        $mode=[string](Get-AutoRunnerPropertyValue -InputObject $config.Execution -Name 'SqlServiceWaitMode' -Default '')
        Add-Check 'Modo de espera SQL válido' ($mode -in @('None','AnyAutomaticLocal','AllAutomaticLocal')) $mode
        try{
            $retryCli=ConvertTo-AutoRunnerBoolean -Value (Get-AutoRunnerPropertyValue -InputObject $config.Execution -Name 'RetryOnCliError') -Default $false -Name 'RetryOnCliError'
            Add-Check 'Política de repetição da CLI válida' $true ([string]$retryCli)
        }catch{Add-Check 'Política de repetição da CLI válida' $false $_.Exception.Message}

        $security=Get-AutoRunnerPropertyValue -InputObject $config -Name 'Security'
        $hashChecks=@(
            [pscustomobject]@{Name='Hash do runner';Path=(Join-Path $SupportDir 'scripts\Run-SQLBackupAndFTPJob.ps1');Expected=[string](Get-AutoRunnerPropertyValue -InputObject $security -Name 'RunnerSha256' -Default '')},
            [pscustomobject]@{Name='Hash do módulo principal';Path=(Join-Path $SupportDir 'modules\AutoRunner.Core.psm1');Expected=[string](Get-AutoRunnerPropertyValue -InputObject $security -Name 'CoreModuleSha256' -Default '')},
            [pscustomobject]@{Name='Hash do manifesto';Path=(Join-Path $SupportDir 'manifest.json');Expected=[string](Get-AutoRunnerPropertyValue -InputObject $security -Name 'ManifestSha256' -Default '')}
        )
        foreach($hashCheck in $hashChecks){
            $expected=$hashCheck.Expected
            $ok=($expected -match '^[A-Fa-f0-9]{64}$') -and (Test-Path -LiteralPath $hashCheck.Path -PathType Leaf) -and ((Get-AutoRunnerFileHash -Path $hashCheck.Path) -eq $expected.ToUpperInvariant())
            Add-Check $hashCheck.Name $ok $(if($ok){'SHA-256 confere'}else{'Ausente, inválido ou divergente'})
        }
    }

    try {
        $policy=Test-AutoRunnerProductFullControlAcl -Path $SupportDir
        Add-Check 'ACL FullControl 3.0.1 no diretório operacional' $policy.IsCompliant ($policy.Issues -join '; ')
    } catch { Add-Check 'ACL FullControl 3.0.1 no diretório operacional' $false $_.Exception.Message }

    try {
        $resourceIssues = [System.Collections.Generic.List[string]]::new()
        foreach ($relative in @('config.json','state.json','manifest.json','logs','state')) {
            $resourcePath = Join-Path $SupportDir $relative
            if (-not (Test-Path -LiteralPath $resourcePath)) { continue }
            $resourcePolicy=Test-AutoRunnerProductFullControlAcl -Path $resourcePath
            foreach($issue in @($resourcePolicy.Issues)){$resourceIssues.Add("${relative}: $issue")}
        }
        Add-Check 'ACL FullControl em recursos operacionais' ($resourceIssues.Count -eq 0) ($resourceIssues -join '; ')
    } catch { Add-Check 'ACL FullControl em recursos operacionais' $false $_.Exception.Message }

    $appRegistration = Get-AutoRunnerApplicationRegistration
    try {
        if ($appRegistration.IsRegistered) {
            if ($appRegistration.InstallTechnology -eq 'MSI') {
                $msiCode = [string]$appRegistration.MsiProductCode
                $msiEntry = $null
                foreach ($uninstallBase in @(
                    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
                    'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
                )) {
                    $candidateKey = Join-Path $uninstallBase $msiCode
                    try { $msiEntry = Get-ItemProperty -LiteralPath $candidateKey -ErrorAction Stop; break } catch {}
                }
                $msiOk = ($null -ne $msiEntry) -and (-not [string]::IsNullOrWhiteSpace([string]$appRegistration.InstallDir)) -and (Test-Path -LiteralPath ([string]$appRegistration.InstallDir) -PathType Container)
                Add-Check 'Entrada em Aplicativos instalados' $msiOk ("MSI $msiCode | $($appRegistration.InstallDir)")
            }
            else {
                $appKey = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\SQLBackupAndFTPAutoRunner'
                $entry = Get-ItemProperty -LiteralPath $appKey -ErrorAction Stop
                $registeredLocation = [string](Get-AutoRunnerPropertyValue -InputObject $entry -Name 'InstallLocation' -Default '')
                $registeredUninstall = [string](Get-AutoRunnerPropertyValue -InputObject $entry -Name 'UninstallString' -Default '')
                $registryOk = -not [string]::IsNullOrWhiteSpace($registeredLocation)
                $registryOk = $registryOk -and (([IO.Path]::GetFullPath($registeredLocation).TrimEnd('\')) -ieq ([IO.Path]::GetFullPath([string]$appRegistration.InstallDir).TrimEnd('\')))
                $registryOk = $registryOk -and -not [string]::IsNullOrWhiteSpace($registeredUninstall)
                Add-Check 'Entrada em Aplicativos instalados' $registryOk $registeredUninstall
            }
        }
        else {
            $key = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\SQLBackupAndFTPAuto'
            $entry = Get-ItemProperty -LiteralPath $key -ErrorAction Stop
            $registeredLocation = [string](Get-AutoRunnerPropertyValue -InputObject $entry -Name 'InstallLocation' -Default '')
            $registeredUninstall = [string](Get-AutoRunnerPropertyValue -InputObject $entry -Name 'UninstallString' -Default '')
            $registryOk = -not [string]::IsNullOrWhiteSpace($registeredLocation)
            $registryOk = $registryOk -and (([IO.Path]::GetFullPath($registeredLocation).TrimEnd('\')) -ieq ([IO.Path]::GetFullPath($SupportDir).TrimEnd('\')))
            $registryOk = $registryOk -and -not [string]::IsNullOrWhiteSpace($registeredUninstall)
            $registryOk = $registryOk -and ($registeredUninstall -match [regex]::Escape($SupportDir))
            Add-Check 'Entrada em Aplicativos instalados' $registryOk $registeredUninstall
        }
    } catch { Add-Check 'Entrada em Aplicativos instalados' $false $_.Exception.Message }

    try {
        $shortcutPath = Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs\Alpha Software\SQLBackupAndFTP AutoRunner.lnk'
        if (-not (Test-Path -LiteralPath $shortcutPath -PathType Leaf)) { throw "Atalho ausente: $shortcutPath" }
        $shell = $null; $shortcut = $null
        try {
            $shell = New-Object -ComObject WScript.Shell
            $shortcut = $shell.CreateShortcut($shortcutPath)
            $targetPath = [string]$shortcut.TargetPath
            $targetExists = (-not [string]::IsNullOrWhiteSpace($targetPath)) -and (Test-Path -LiteralPath $targetPath -PathType Leaf)
            $launcher = Get-AutoRunnerLauncherPath
            $shortcutOk = if ($appRegistration.IsRegistered -and $launcher) {
                $targetExists -and (([IO.Path]::GetFullPath($targetPath).TrimEnd('\')) -ieq ([IO.Path]::GetFullPath($launcher).TrimEnd('\')))
            } else {
                $targetExists -and ([string]$shortcut.Arguments -match [regex]::Escape($SupportDir))
            }
            Add-Check 'Atalho do Menu Iniciar' $shortcutOk ($targetPath + ' ' + ([string]$shortcut.Arguments))
        }
        finally {
            if ($shortcut) { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shortcut) }
            if ($shell) { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell) }
        }
    } catch { Add-Check 'Atalho do Menu Iniciar' $false $_.Exception.Message }

    return [pscustomobject]@{ IsValid = (@($checks | Where-Object { -not $_.Ok }).Count -eq 0); Checks = @($checks) }
}

function Wait-AutoRunnerService {
    [CmdletBinding()]
    param([string]$Name, [int]$TimeoutSeconds = 300, [string]$LogPath)
    if ([string]::IsNullOrWhiteSpace($Name)) { return $true }
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    do {
        $service = Get-Service -Name $Name -ErrorAction SilentlyContinue
        if ($service -and $service.Status -eq 'Running') { return $true }
        if ($service -and $service.Status -eq 'Stopped') {
            try { Start-Service -Name $Name -ErrorAction SilentlyContinue } catch {}
        }
        if ((Get-Date) -ge $deadline) { break }
        Start-Sleep -Seconds ([Math]::Min(5, [Math]::Max(1, [int][Math]::Ceiling(($deadline-(Get-Date)).TotalSeconds))))
    } while ($true)
    return $false
}

function Wait-AutoRunnerSqlServices {
    [CmdletBinding()]
    param(
        [int]$TimeoutSeconds = 300,
        [ValidateSet('None','AnyAutomaticLocal','AllAutomaticLocal')][string]$Mode = 'AnyAutomaticLocal'
    )
    if ($Mode -eq 'None') { return $true }
    $services = @(Get-CimInstance Win32_Service -ErrorAction SilentlyContinue | Where-Object {
        $_.StartMode -eq 'Auto' -and ([string]$_.PathName -match '(?i)sqlservr\.exe')
    })
    if ($services.Count -eq 0) { return $true }
    $deadline = (Get-Date).AddSeconds([Math]::Max(0, $TimeoutSeconds))
    while ($true) {
        $running = 0
        foreach ($service in $services) {
            $current = Get-Service -Name $service.Name -ErrorAction SilentlyContinue
            if ($current -and $current.Status -eq 'Running') { $running++; continue }
            if ($current -and $current.Status -eq 'Stopped') { try { Start-Service -Name $service.Name -ErrorAction SilentlyContinue } catch {} }
        }
        if ($Mode -eq 'AnyAutomaticLocal' -and $running -gt 0) { return $true }
        if ($Mode -eq 'AllAutomaticLocal' -and $running -eq $services.Count) { return $true }
        if ((Get-Date) -ge $deadline) { break }
        Start-Sleep -Seconds ([Math]::Min(5, [Math]::Max(1, [int][Math]::Ceiling(($deadline-(Get-Date)).TotalSeconds))))
    }
    $finalRunning = 0
    foreach($service in $services){
        $current=Get-Service -Name $service.Name -ErrorAction SilentlyContinue
        if($current -and $current.Status -eq 'Running'){$finalRunning++}
    }
    if ($Mode -eq 'AnyAutomaticLocal') { return ($finalRunning -gt 0) }
    return ($finalRunning -eq $services.Count)
}

function Get-AutoRunnerStateTemplate {
    return [pscustomobject][ordered]@{
        SchemaVersion = 1
        LastRunStartedUtc = $null
        LastRunCompletedUtc = $null
        LastSuccessfulRunUtc = $null
        LastResult = 'Nunca executado'
        LastExitCode = $null
        LastTrigger = $null
        Jobs = @()
    }
}

function ConvertTo-AutoRunnerCurrentState {
    [CmdletBinding()]
    param([AllowNull()]$State)
    $normalized = Get-AutoRunnerStateTemplate
    if ($null -eq $State -or $State -is [string] -or $State -is [ValueType]) { return $normalized }
    foreach ($name in @('LastRunStartedUtc','LastRunCompletedUtc','LastSuccessfulRunUtc','LastResult','LastExitCode','LastTrigger')) {
        $value = Get-AutoRunnerPropertyValue -InputObject $State -Name $name
        if ($null -ne $value) { $normalized.$name = $value }
    }
    $jobs = Get-AutoRunnerPropertyValue -InputObject $State -Name 'Jobs' -Default @()
    if ($jobs -is [string] -or $jobs -is [ValueType]) { $jobs = @() }
    $normalized.Jobs = @($jobs)
    return $normalized
}

function Read-AutoRunnerState {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$Path)
    try {
        $state = Read-AutoRunnerJson -Path $Path -AllowMissing
        return ConvertTo-AutoRunnerCurrentState -State $state
    }
    catch {
        $backupPath = $Path + '.bak'
        if (Test-Path -LiteralPath $backupPath -PathType Leaf) {
            try {
                $backupState = ConvertTo-AutoRunnerCurrentState -State (Read-AutoRunnerJson -Path $backupPath)
                $corruptPath = $Path + '.corrupt.' + (Get-Date -Format 'yyyyMMdd_HHmmss')
                if (Test-Path -LiteralPath $Path -PathType Leaf) { Move-Item -LiteralPath $Path -Destination $corruptPath -Force -ErrorAction SilentlyContinue }
                Write-AutoRunnerJsonAtomic -InputObject $backupState -Path $Path -Depth 20
                return $backupState
            }
            catch {}
        }
        throw
    }
}

function Test-AutoRunnerMinimumInterval {
    [CmdletBinding()]
    param($State, [int]$MinimumIntervalHours)
    if ($MinimumIntervalHours -le 0) { return [pscustomobject]@{ ShouldRun = $true; Remaining = [TimeSpan]::Zero } }
    $lastSuccessful = Get-AutoRunnerPropertyValue -InputObject $State -Name 'LastSuccessfulRunUtc'
    if (-not $lastSuccessful) { return [pscustomobject]@{ ShouldRun = $true; Remaining = [TimeSpan]::Zero } }
    try { $last = [DateTime]::Parse([string]$lastSuccessful).ToUniversalTime() }
    catch { return [pscustomobject]@{ ShouldRun = $true; Remaining = [TimeSpan]::Zero } }
    $next = $last.AddHours($MinimumIntervalHours)
    $remaining = $next - [DateTime]::UtcNow
    if ($remaining.TotalSeconds -le 0) { $remaining = [TimeSpan]::Zero }
    return [pscustomobject]@{ ShouldRun = ($remaining.TotalSeconds -le 0); Remaining = $remaining }
}

function Invoke-SqlBakJobCli {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$CliPath,
        [Parameter(Mandatory = $true)][string]$JobName,
        [ValidateSet('Default','Full','FullCopy','Diff','TranLog','TranLogCopy')][string]$BackupType = 'Default'
    )
    if ($JobName -match '[\x00-\x1F\x7F]') { throw 'Nome de job contém caractere de controle inválido.' }
    $arguments = @('-runJob','-jobName',$JobName)
    if ($BackupType -ne 'Default') { $arguments += @('-backupType',$BackupType) }
    $started = Get-Date
    $procResult = Invoke-AutoRunnerNativeProcess -FilePath $CliPath -Arguments $arguments
    $completed = Get-Date
    return [pscustomobject]@{
        ExitCode = $procResult.ExitCode
        Output = @($procResult.Output)
        StartedAt = $started
        CompletedAt = $completed
        DurationSeconds = [math]::Round(($completed - $started).TotalSeconds, 2)
        Arguments = @($arguments)
    }
}

function Protect-AutoRunnerDiagnosticText {
    [CmdletBinding()]
    param([AllowNull()][string]$Content)
    if ([string]::IsNullOrEmpty($Content)) { return $Content }
    $redacted = $Content
    $redacted = [regex]::Replace($redacted, '\b(?:ar|arenr)_[A-Za-z0-9_-]{8,}\b', '[REDACTED_TOKEN]')
    $redacted = [regex]::Replace($redacted, '(?i)(Authorization\s*[:=]\s*Bearer\s+|Bearer\s+)[A-Za-z0-9._~+/=-]{8,}', '${1}[REDACTED]')
    $redacted = [regex]::Replace($redacted, '(?i)("(?:password|pwd|passphrase|secret|secretProtected|apiKey|accessKey|clientSecret|enrollmentToken|token|authorization|authToken|connectionString)"\s*:\s*")([^"]*)(")', '${1}[REDACTED]${3}')
    $redacted = [regex]::Replace($redacted, '(?i)(<(?:Password|Pwd|Passphrase|Secret|SecretProtected|ApiKey|AccessKey|ClientSecret|EnrollmentToken|ConnectionString|BearerToken|Token)[^>]*>)([^<]+)(</)', '${1}[REDACTED]${3}')
    $redacted = [regex]::Replace($redacted, '(?i)((?:Password|Pwd|Passphrase|User\s*ID|UID|Secret|SecretProtected|ApiKey|AccessKey|ClientSecret|EnrollmentToken|ConnectionString|BearerToken)\s*[=:]\s*)([^;\r\n"''\}\]]+)', '${1}[REDACTED]')
    return $redacted
}

function Export-AutoRunnerDiagnostics {
    [CmdletBinding()]
    param(
        [string]$SupportDir = $script:DefaultSupportDir,
        [string]$DestinationDirectory = ([Environment]::GetFolderPath('Desktop')),
        [string]$TaskName = $script:DefaultTaskName,
        [string]$TaskPath = $script:DefaultTaskPath
    )
    if ([string]::IsNullOrWhiteSpace($SupportDir)) { throw 'Diretório de suporte não informado.' }
    if ([string]::IsNullOrWhiteSpace($DestinationDirectory)) { throw 'Diretório de destino do diagnóstico não informado.' }
    if (-not [IO.Path]::IsPathRooted($DestinationDirectory)) { throw "Destino do diagnóstico deve ser um caminho absoluto: $DestinationDirectory" }
    $destFull = [IO.Path]::GetFullPath($DestinationDirectory)
    $destRoot = [IO.Path]::GetPathRoot($destFull)
    if ([string]::IsNullOrWhiteSpace($destRoot) -or $destRoot.StartsWith('\\')) { throw "Destino do diagnóstico em compartilhamento de rede não é permitido: $DestinationDirectory" }
    if (Test-AutoRunnerPathHasReparsePoint -Path $destFull -StopAtPath $destRoot -AllowCloudFilesReparsePoint) { throw "Destino do diagnóstico contém junction ou link simbólico: $DestinationDirectory" }

    $stamp = Get-Date -Format 'yyyyMMdd_HHmmss'
    if((Test-Path -LiteralPath $SupportDir -PathType Container) -and (Test-AutoRunnerTreeHasReparsePoint -Path $SupportDir)){throw "Diagnóstico recusado: a árvore contém junction ou link simbólico: $SupportDir"}
    if(Test-AutoRunnerPathIsWithin -ChildPath $destFull -ParentPath $SupportDir){throw 'O destino do diagnóstico não pode ficar dentro da instalação.'}

    $isPrivilegedWork = $false
    if (Test-AutoRunnerAdministrator) {
        $work = New-AutoRunnerPrivilegedScratchDirectory -Prefix 'AlphaAutoRunner-Diagnostico-'
        $isPrivilegedWork = $true
    }
    else {
        $work = Join-Path $env:TEMP ('SQLBackupAndFTPAuto-Diagnostico-' + [Guid]::NewGuid().ToString('N'))
        $security = New-Object Security.AccessControl.DirectorySecurity
        $security.SetAccessRuleProtection($true, $false)
        $currentSid = [Security.Principal.WindowsIdentity]::GetCurrent().User
        $rule = New-Object Security.AccessControl.FileSystemAccessRule(
            $currentSid,
            [Security.AccessControl.FileSystemRights]::FullControl,
            ([Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit),
            [Security.AccessControl.PropagationFlags]::None,
            [Security.AccessControl.AccessControlType]::Allow
        )
        [void]$security.AddAccessRule($rule)
        [IO.Directory]::CreateDirectory($work, $security) | Out-Null
    }
    try {
        $report = [System.Collections.Generic.List[string]]::new()
        $report.Add('SQLBackupAndFTP AutoRunner - Diagnostico')
        $report.Add('Gerado em: ' + (Get-Date).ToString('s'))
        $report.Add('Versao AutoRunner: ' + $script:AutoRunnerVersion)
        $report.Add('Windows: ' + [Environment]::OSVersion.VersionString)
        $report.Add('PowerShell: ' + $PSVersionTable.PSVersion.ToString())
        $report.Add('Computador: ' + $env:COMPUTERNAME)
        $report.Add('Usuario: ' + [Security.Principal.WindowsIdentity]::GetCurrent().Name)
        try {
            $install = Get-SqlBackupAndFTPInstall
            $report.Add('SQLBackupAndFTP: ' + ($install | ConvertTo-Json -Depth 5 -Compress))
            try {
                $discovery = Get-SqlBakJobs -InstallInfo $install
                $report.Add('Descoberta de jobs: ' + ($discovery | ConvertTo-Json -Depth 8 -Compress))
            } catch { $report.Add('Erro descoberta jobs: ' + $_.Exception.Message) }
        } catch { $report.Add('Erro deteccao SQLBackupAndFTP: ' + $_.Exception.Message) }
        try {
            $validation = Test-AutoRunnerInstallation -SupportDir $SupportDir -TaskName $TaskName -TaskPath $TaskPath
            $report.Add('Validacao: ' + ($validation | ConvertTo-Json -Depth 8 -Compress))
        } catch { $report.Add('Erro validacao: ' + $_.Exception.Message) }
        [IO.File]::WriteAllLines((Join-Path $work 'Relatorio.txt'), $report, (New-Object Text.UTF8Encoding($false)))

        foreach ($name in @('config.json','config.json.bak','state.json','manifest.json','auto-update-state.json','install.log','runner.log','manager.log','uninstall.log','autoupdate.log')) {
            $source = Join-Path $SupportDir $name
            if (Test-Path -LiteralPath $source -PathType Leaf) {
                $item = Get-Item -LiteralPath $source -Force
                if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "Reparse point recusado no diagnóstico: $source" }
                Copy-Item -LiteralPath $source -Destination (Join-Path $work $name) -Force
            }
        }
        foreach ($directoryName in @('logs','state')) {
            $sourceDirectory = Join-Path $SupportDir $directoryName
            if (Test-Path -LiteralPath $sourceDirectory -PathType Container) {
                Copy-AutoRunnerTreeSafe -Source $sourceDirectory -Destination (Join-Path $work $directoryName)
            }
        }
        try { Export-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath | Out-File -LiteralPath (Join-Path $work 'TarefaAgendada.xml') -Encoding UTF8 }
        catch { $_.Exception.ToString() | Out-File -LiteralPath (Join-Path $work 'TarefaAgendada_ERRO.txt') -Encoding UTF8 }
        try { (Get-Acl -LiteralPath $SupportDir | Format-List * | Out-String) | Out-File -LiteralPath (Join-Path $work 'ACL.txt') -Encoding UTF8 } catch {}
        try {
            Get-WinEvent -FilterHashtable @{ LogName='Microsoft-Windows-TaskScheduler/Operational'; StartTime=(Get-Date).AddDays(-7) } -ErrorAction Stop |
                Where-Object { $_.Message -match [regex]::Escape($TaskName) } | Select-Object -First 200 |
                Format-List TimeCreated,Id,LevelDisplayName,Message | Out-File -LiteralPath (Join-Path $work 'Eventos_Tarefa.txt') -Encoding UTF8
        } catch { $_.Exception.ToString() | Out-File -LiteralPath (Join-Path $work 'Eventos_Tarefa_ERRO.txt') -Encoding UTF8 }
        try {
            Get-WinEvent -FilterHashtable @{ LogName='Application'; StartTime=(Get-Date).AddDays(-7) } -ErrorAction Stop |
                Where-Object { $_.Message -match 'SQLBackupAndFTP|SqlBak|SQLBackupAndFTPAuto' } | Select-Object -First 200 |
                Format-List TimeCreated,Id,ProviderName,LevelDisplayName,Message | Out-File -LiteralPath (Join-Path $work 'Eventos_Aplicacao.txt') -Encoding UTF8
        } catch { $_.Exception.ToString() | Out-File -LiteralPath (Join-Path $work 'Eventos_Aplicacao_ERRO.txt') -Encoding UTF8 }

        foreach ($diagFile in @(Get-ChildItem -LiteralPath $work -Recurse -File -Force)) {
            if ($diagFile.Extension -match '(?i)^\.(txt|log|json|xml|bak)$' -or $diagFile.Name -match '(?i)\.log\.\d+$') {
                try {
                    $rawText = [IO.File]::ReadAllText($diagFile.FullName, [Text.Encoding]::UTF8)
                    $cleanText = Protect-AutoRunnerDiagnosticText -Content $rawText
                    if ($cleanText -cne $rawText) {
                        [IO.File]::WriteAllText($diagFile.FullName, $cleanText, (New-Object Text.UTF8Encoding($false)))
                    }
                } catch {}
            }
        }

        New-Item -ItemType Directory -Path $destFull -Force | Out-Null
        if (Test-AutoRunnerPathHasReparsePoint -Path $destFull -StopAtPath $destRoot -AllowCloudFilesReparsePoint) { throw "Destino do diagnóstico se tornou reparse point: $destFull" }
        $zip = Join-Path $destFull ('Diagnostico_SQLBackupAndFTP_AutoRunner_{0}.zip' -f $stamp)
        Compress-Archive -Path (Join-Path $work '*') -DestinationPath $zip -Force
        return $zip
    }
    finally {
        if ($isPrivilegedWork) {
            try { Remove-AutoRunnerPrivilegedScratchDirectory -Path $work -AllowedPrefixes @('AlphaAutoRunner-Diagnostico-') } catch {}
        }
        else {
            try { Remove-AutoRunnerTreeNoFollow -Path $work -IgnoreMissing } catch {}
        }
    }
}

function New-AutoRunnerJobScratchDirectory {
    [CmdletBinding()]
    param([string]$Prefix = 'AutoRunner-Job-')
    if (Test-AutoRunnerAdministrator) {
        $dir = New-AutoRunnerPrivilegedScratchDirectory -Prefix $Prefix
        return [pscustomobject]@{ Path = $dir; Privileged = $true; Prefix = $Prefix }
    }
    $leaf = $Prefix + [Guid]::NewGuid().ToString('N')
    $dir = Join-Path $env:TEMP $leaf
    $security = New-Object Security.AccessControl.DirectorySecurity
    $security.SetAccessRuleProtection($true, $false)
    $inheritance = [Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit
    $propagation = [Security.AccessControl.PropagationFlags]::None
    $allow = [Security.AccessControl.AccessControlType]::Allow
    $sids = [System.Collections.Generic.List[string]]::new()
    foreach ($sidText in @('S-1-5-18', 'S-1-5-32-544')) { [void]$sids.Add($sidText) }
    try {
        $current = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        if ($current -and -not $sids.Contains($current)) { [void]$sids.Add($current) }
    } catch {}
    foreach ($sidText in $sids) {
        $sid = New-Object Security.Principal.SecurityIdentifier($sidText)
        $rule = New-Object Security.AccessControl.FileSystemAccessRule($sid, [Security.AccessControl.FileSystemRights]::FullControl, $inheritance, $propagation, $allow)
        [void]$security.AddAccessRule($rule)
    }
    [IO.Directory]::CreateDirectory($dir, $security) | Out-Null
    return [pscustomobject]@{ Path = $dir; Privileged = $false; Prefix = $Prefix }
}

function Remove-AutoRunnerJobScratchDirectory {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)]$Scratch)
    if ($null -eq $Scratch -or [string]::IsNullOrWhiteSpace([string]$Scratch.Path)) { return }
    if ($Scratch.Privileged) {
        Remove-AutoRunnerPrivilegedScratchDirectory -Path $Scratch.Path -AllowedPrefixes @('AutoRunner-Job-', 'AutoRunner-Log-')
    } else {
        if (Test-Path -LiteralPath $Scratch.Path) {
            Remove-Item -LiteralPath $Scratch.Path -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

function Invoke-SqlBakCliProcess {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$CliPath,
        [Parameter(Mandatory = $true)][string[]]$Arguments,
        [int]$TimeoutMilliseconds = 120000
    )
    if (-not (Test-Path -LiteralPath $CliPath -PathType Leaf)) {
        throw "SqlBak.Job.Cli.exe não encontrado: $CliPath"
    }
    $security = Test-AutoRunnerExecutionPathSecurity -ExecutablePath $CliPath
    if (-not $security.IsSafe) {
        throw ('SqlBak.Job.Cli.exe recusado por segurança: ' + ($security.Issues -join '; '))
    }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $CliPath
    $psi.Arguments = (Join-AutoRunnerProcessArguments -Arguments $Arguments)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    $psi.StandardOutputEncoding = [Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [Text.Encoding]::UTF8

    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    try {
        if (-not $proc.Start()) { throw 'Falha ao iniciar SqlBak.Job.Cli.exe.' }
        $outTask = $proc.StandardOutput.ReadToEndAsync()
        $errTask = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit($TimeoutMilliseconds)) {
            try { $proc.Kill() } catch {}
            throw "Tempo limite excedido ao executar SqlBak.Job.Cli.exe (${TimeoutMilliseconds} ms)."
        }
        $proc.WaitForExit()
        $stdout = $outTask.GetAwaiter().GetResult()
        $stderr = $errTask.GetAwaiter().GetResult()
        $lines = @((($stdout -split "`r?`n") + ($stderr -split "`r?`n")) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
        return [pscustomobject]@{
            ExitCode = [int]$proc.ExitCode
            StdOut = [string]$stdout
            StdErr = [string]$stderr
            Output = @($lines)
        }
    } finally {
        $proc.Dispose()
    }
}

function Redact-AutoRunnerLogText {
    [CmdletBinding()]
    param([AllowNull()][string]$Text)
    if ([string]::IsNullOrEmpty($Text)) { return '' }
    $value = $Text
    $value = [regex]::Replace($value, '(?i)((?:password|passwd|pwd|secret|secretKey|accessKey|accountKey|applicationKey|token|api[-_]?key|encryptionPassword|archivePassword|sshPassword|sshPrivateKey)\s*[:=]\s*)([^;\r\n,"''\s]+)', '$1[REDACTED]')
    $value = [regex]::Replace($value, '(?i)(Bearer\s+)[A-Za-z0-9._~+\/-]+=*', '$1[REDACTED]')
    return $value
}

function ConvertTo-SqlBakHasSecretFlagName {
    param([string]$KeyName)
    if ([string]::IsNullOrWhiteSpace($KeyName)) { return 'hasSecret' }
    return ('has' + $KeyName.Substring(0, 1).ToUpperInvariant() + $KeyName.Substring(1))
}

function Test-SqlBakSecretKeyName {
    param([string]$KeyName)
    if ([string]::IsNullOrWhiteSpace($KeyName)) { return $false }
    if ($KeyName -match '^(?:has|keep|clear)[A-Z_]') { return $false }
    return ($KeyName -match '(?i)^(?:password|passwd|pwd|secret|secretKey|accessKey|accountKey|applicationKey|token|encryptionPassword|archivePassword|sshPassword|sshPrivateKey|passwordSetter|privateKey|apiKey|connectionString|credential)$') -or
           ($KeyName -match '(?i)(?:password|secretKey|accessKey|accountKey|applicationKey|privateKey|api[-_]?key|connectionString)')
}

function Redact-SqlBakConfigNode {
    param($Node, [int]$Depth = 0)
    if ($null -eq $Node -or $Depth -gt 20) { return $Node }
    if ($Node -is [string]) { return (Redact-AutoRunnerLogText -Text $Node) }
    if ($Node -is [ValueType]) { return $Node }
    if ($Node -is [System.Collections.IList]) {
        $arr = [System.Collections.Generic.List[object]]::new()
        foreach ($item in $Node) {
            [void]$arr.Add((Redact-SqlBakConfigNode -Node $item -Depth ($Depth + 1)))
        }
        return ,$arr.ToArray()
    }
    $out = [ordered]@{}
    if ($Node -is [System.Collections.IDictionary]) {
        foreach ($key in $Node.Keys) {
            $k = [string]$key
            $val = $Node[$key]
            if (Test-SqlBakSecretKeyName -KeyName $k) {
                $hasVal = -not [string]::IsNullOrEmpty([string]$val) -and ([string]$val -notin @('[REDACTED]', '***REDACTED***'))
                $out[$k] = ''
                $out[(ConvertTo-SqlBakHasSecretFlagName -KeyName $k)] = [bool]$hasVal
            } else {
                $out[$k] = Redact-SqlBakConfigNode -Node $val -Depth ($Depth + 1)
            }
        }
        return [pscustomobject]$out
    }
    foreach ($prop in $Node.PSObject.Properties) {
        $k = [string]$prop.Name
        $val = $prop.Value
        if (Test-SqlBakSecretKeyName -KeyName $k) {
            $hasVal = -not [string]::IsNullOrEmpty([string]$val) -and ([string]$val -notin @('[REDACTED]', '***REDACTED***'))
            $out[$k] = ''
            $out[(ConvertTo-SqlBakHasSecretFlagName -KeyName $k)] = [bool]$hasVal
        } else {
            $out[$k] = Redact-SqlBakConfigNode -Node $val -Depth ($Depth + 1)
        }
    }
    return [pscustomobject]$out
}

function Redact-SqlBakConfigSecrets {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)]$Config)
    $redacted = Redact-SqlBakConfigNode -Node $Config
    $backupProp = $redacted.PSObject.Properties['backup']
    $compProp = $redacted.PSObject.Properties['compression']
    if ($backupProp -and $compProp -and $null -ne $backupProp.Value -and $null -ne $compProp.Value) {
        $hasArch = [bool](Get-AutoRunnerPropertyValue -InputObject $backupProp.Value -Name 'hasArchivePassword' -Default $false)
        if ($null -eq $compProp.Value.PSObject.Properties['hasEncryptionPassword']) {
            $compProp.Value | Add-Member -NotePropertyName 'hasEncryptionPassword' -NotePropertyValue $hasArch -Force
        }
    }
    return $redacted
}

function Get-SqlBakJobConfigExport {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$CliPath,
        [Parameter(Mandatory = $true)][int]$JobId,
        [switch]$IncludeSecrets
    )
    if ($JobId -le 0) { throw "JobId inválido: $JobId" }
    $scratch = New-AutoRunnerJobScratchDirectory -Prefix 'AutoRunner-Job-'
    $exportFile = Join-Path $scratch.Path ("export-$JobId-" + [Guid]::NewGuid().ToString('N') + '.jobx')
    try {
        $res = Invoke-SqlBakCliProcess -CliPath $CliPath -Arguments @('--export-job', ("--job-id=$JobId"), ("--file=$exportFile"), '--code-page=utf-8')
        if ($res.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $exportFile -PathType Leaf)) {
            $detail = ($res.Output -join ' ')
            throw "Falha ao exportar configuração do job #$JobId (código $($res.ExitCode)): $detail"
        }
        $jsonText = [IO.File]::ReadAllText($exportFile, [Text.Encoding]::UTF8)
        $parsed = $jsonText | ConvertFrom-Json -ErrorAction Stop
        if ($IncludeSecrets) { return $parsed }
        return (Redact-SqlBakConfigSecrets -Config $parsed)
    } finally {
        if (Test-Path -LiteralPath $exportFile) { Remove-Item -LiteralPath $exportFile -Force -ErrorAction SilentlyContinue }
        Remove-AutoRunnerJobScratchDirectory -Scratch $scratch
    }
}

function ConvertFrom-SqlBakUiNode {
    param($Node)
    if ($null -eq $Node) { return $null }
    if ($Node -is [string] -or $Node -is [ValueType]) { return $Node }
    if ($Node -is [System.Collections.IList]) {
        $list = [System.Collections.Generic.List[object]]::new()
        foreach ($item in $Node) { [void]$list.Add((ConvertFrom-SqlBakUiNode -Node $item)) }
        return ,$list.ToArray()
    }
    $out = [ordered]@{}
    $keys = if ($Node -is [System.Collections.IDictionary]) { @($Node.Keys) } else { @($Node.PSObject.Properties | ForEach-Object { $_.Name }) }
    foreach ($k in $keys) {
        if ($k -match '^(?:has[A-Z_]|keepExisting|clear[A-Z_]|inheritSecretsFrom)') { continue }
        if ($k -in @('encryptionPassword', 'sourceJobName')) { continue }
        $v = if ($Node -is [System.Collections.IDictionary]) { $Node[$k] } else { $Node.PSObject.Properties[$k].Value }
        $out[$k] = ConvertFrom-SqlBakUiNode -Node $v
    }
    return [pscustomobject]$out
}

function ConvertTo-SqlBakStringList {
    param($Value)
    $list = [System.Collections.Generic.List[string]]::new()
    if ($null -eq $Value) { return @() }
    if ($Value -is [string]) {
        foreach ($item in ($Value -split '[\r\n,]+')) {
            $trimmed = $item.Trim()
            if (-not [string]::IsNullOrEmpty($trimmed) -and -not $list.Contains($trimmed)) { [void]$list.Add($trimmed) }
        }
        return @($list.ToArray())
    }
    foreach ($entry in @($Value)) {
        $trimmed = ([string]$entry).Trim()
        if (-not [string]::IsNullOrEmpty($trimmed) -and -not $list.Contains($trimmed)) { [void]$list.Add($trimmed) }
    }
    return @($list.ToArray())
}

function ConvertTo-SqlBakDbTimeoutSeconds {
    param($Value, [int]$Default = 0)
    if ($null -eq $Value) { return $Default }
    if ($Value -is [int] -or $Value -is [long] -or $Value -is [double] -or $Value -is [decimal]) {
        $num = [int]$Value
        if ($num -lt 0) { return 0 }
        return $num
    }
    $str = ([string]$Value).Trim()
    if ([string]::IsNullOrEmpty($str)) { return $Default }
    $parsedInt = 0
    if ([int]::TryParse($str, [ref]$parsedInt)) {
        return [Math]::Max(0, $parsedInt)
    }
    $ts = [TimeSpan]::Zero
    if ([TimeSpan]::TryParse($str, [ref]$ts)) {
        return [Math]::Max(0, [int][Math]::Round($ts.TotalSeconds))
    }
    return $Default
}

function ConvertTo-SqlBakNativeCompressionEnum {
    param($Value)
    if ($Value -is [bool]) {
        if ($Value) { return 'Compress' }
        return 'DoNotCompress'
    }
    $str = ([string]$Value).Trim()
    switch ($str.ToLowerInvariant()) {
        'compress' { return 'Compress' }
        'true' { return 'Compress' }
        'donotcompress' { return 'DoNotCompress' }
        'false' { return 'DoNotCompress' }
        'default' { return 'Default' }
        '' { return 'Default' }
        default { return $str }
    }
}

function Get-SqlBakDestinationSecretFallback {
    param($DestNode, [hashtable]$TemplateExports = @{})
    if ($null -eq $DestNode -or $null -eq $TemplateExports -or $TemplateExports.Count -eq 0) { return $null }
    $rawJobId = Get-AutoRunnerPropertyValue -InputObject $DestNode -Name 'inheritSecretsFromJobId' -Default $null
    $jobId = 0
    if ($null -eq $rawJobId -or -not [int]::TryParse([string]$rawJobId, [ref]$jobId) -or $jobId -le 0) { return $null }
    if (-not $TemplateExports.ContainsKey($jobId)) { return $null }
    $tpl = $TemplateExports[$jobId]
    $tplDestsRaw = Get-AutoRunnerPropertyValue -InputObject $tpl -Name 'destinations' -Default $null
    $tplDests = [System.Collections.Generic.List[object]]::new()
    if ($null -ne $tplDestsRaw) {
        foreach ($td in @($tplDestsRaw)) { [void]$tplDests.Add($td) }
    }
    if ($tplDests.Count -eq 0) { return $null }
    $dType = [string](Get-AutoRunnerPropertyValue -InputObject $DestNode -Name '$t' -Default '')
    $rawOrd = Get-AutoRunnerPropertyValue -InputObject $DestNode -Name 'inheritSecretsFromDestOrd' -Default $null
    $ord = -1
    if ($null -ne $rawOrd -and [int]::TryParse([string]$rawOrd, [ref]$ord)) {
        foreach ($cand in $tplDests) {
            $cOrd = Get-AutoRunnerPropertyValue -InputObject $cand -Name 'ord' -Default $null
            $cType = [string](Get-AutoRunnerPropertyValue -InputObject $cand -Name '$t' -Default '')
            if ($null -ne $cOrd -and [int]$cOrd -eq $ord -and (-not $dType -or $cType -eq $dType)) { return $cand }
        }
    }
    foreach ($cand in $tplDests) {
        if ($dType -and [string](Get-AutoRunnerPropertyValue -InputObject $cand -Name '$t' -Default '') -eq $dType) { return $cand }
    }
    return $null
}

function Merge-SqlBakSecretProperties {
    param($TargetObj, $ExistingObj, $IncomingObj, [string[]]$SecretKeys)
    $clearFlag = [bool](Get-AutoRunnerPropertyValue -InputObject $IncomingObj -Name 'clearPassword' -Default $false)
    foreach ($key in $SecretKeys) {
        $incHasProp = $null -ne $IncomingObj -and ($null -ne ($IncomingObj.PSObject.Properties[$key]) -or ($IncomingObj -is [System.Collections.IDictionary] -and $IncomingObj.Contains($key)))
        $incVal = if ($incHasProp) { [string](Get-AutoRunnerPropertyValue -InputObject $IncomingObj -Name $key -Default '') } else { '' }
        $exVal = if ($null -ne $ExistingObj) { [string](Get-AutoRunnerPropertyValue -InputObject $ExistingObj -Name $key -Default '') } else { '' }
        $isSentinel = $incVal -in @('[REDACTED]', '***REDACTED***')
        if (-not [string]::IsNullOrEmpty($incVal) -and -not $isSentinel) {
            $TargetObj[$key] = $incVal
        } elseif ($clearFlag) {
            $TargetObj[$key] = ''
        } elseif (-not [string]::IsNullOrEmpty($exVal)) {
            $TargetObj[$key] = $exVal
        } elseif ($incHasProp) {
            $TargetObj[$key] = ''
        }
    }
}

function ConvertTo-SqlBakArrayValue {
    param($Value)
    $list = [System.Collections.Generic.List[object]]::new()
    if ($null -ne $Value) {
        foreach ($entry in @($Value)) {
            if ($null -ne $entry) { [void]$list.Add($entry) }
        }
    }
    return ,$list.ToArray()
}

function ConvertTo-SqlBakServerName {
    param([string]$Server = '', [string]$ConnType = 'local-sql')
    $s = ([string]$Server).Trim()
    $t = ([string]$ConnType).Trim().ToLowerInvariant()
    if ($s -and $t -in @('', 'local-sql', 'remote-sql', 'sql-server', 'sql-server-local', 'mssql')) {
        $s = $s.Replace('/', '\')
    }
    return $s
}

function ConvertTo-SqlBakOrderedHashtable {
    param($Obj)
    $ht = [ordered]@{}
    if ($null -eq $Obj) { return $ht }
    if ($Obj -is [System.Collections.IDictionary]) {
        foreach ($k in $Obj.Keys) { $ht[[string]$k] = $Obj[$k] }
        return $ht
    }
    foreach ($p in $Obj.PSObject.Properties) { $ht[[string]$p.Name] = $p.Value }
    return $ht
}

function ConvertTo-SqlBakImportDocument {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)]$Config, $Existing = $null, [hashtable]$TemplateExports = @{})
    $incoming = ConvertFrom-SqlBakUiNode -Node $Config
    $doc = if ($null -ne $Existing) { ConvertTo-SqlBakOrderedHashtable (ConvertFrom-SqlBakUiNode -Node $Existing) } else { [ordered]@{} }
    if (-not $doc.Contains('version')) { $doc['version'] = 1 }
    if (-not $doc.Contains('jobType')) { $doc['jobType'] = 'backup' }

    foreach ($scalar in @('version', 'jobType', 'name', 'tempFolder', 'localStorageMethod', 'outputFileNameFormat', 'backupToSubFolders', 'publishWebLog')) {
        $val = Get-AutoRunnerPropertyValue -InputObject $incoming -Name $scalar -Default $null
        if ($null -ne $val) { $doc[$scalar] = $val }
    }
    if ([string]$doc['jobType'] -ieq 'restore') { throw 'Jobs do tipo Restore não podem ser criados ou alterados.' }
    $doc['jobType'] = 'backup'
    if ([string]::IsNullOrWhiteSpace([string]$doc['name'])) { throw 'Nome do job é obrigatório.' }
    if (-not $doc.Contains('localStorageMethod') -or [string]::IsNullOrWhiteSpace([string]$doc['localStorageMethod'])) { $doc['localStorageMethod'] = 'BackupAllAndSend' }
    if (-not $doc.Contains('outputFileNameFormat') -or [string]::IsNullOrWhiteSpace([string]$doc['outputFileNameFormat'])) { $doc['outputFileNameFormat'] = 'DateAndTime' }
    if (-not $doc.Contains('backupToSubFolders')) { $doc['backupToSubFolders'] = $false }
    if (-not $doc.Contains('publishWebLog')) { $doc['publishWebLog'] = $false }

    $rawIncConn = Get-AutoRunnerPropertyValue -InputObject $Config -Name 'connection' -Default $null
    $incConn = Get-AutoRunnerPropertyValue -InputObject $incoming -Name 'connection' -Default $null
    $exConn = if ($null -ne $Existing) { Get-AutoRunnerPropertyValue -InputObject $Existing -Name 'connection' -Default $null } else { $null }
    $connSecretFallback = $exConn
    if ($null -eq $connSecretFallback -and $null -ne $rawIncConn) {
        $tplIdRaw = Get-AutoRunnerPropertyValue -InputObject $rawIncConn -Name 'inheritSecretsFromJobId' -Default $null
        $tplId = 0
        if ($null -ne $tplIdRaw -and [int]::TryParse([string]$tplIdRaw, [ref]$tplId) -and $TemplateExports.ContainsKey($tplId)) {
            $connSecretFallback = Get-AutoRunnerPropertyValue -InputObject $TemplateExports[$tplId] -Name 'connection' -Default $null
        }
    }
    if ($null -ne $incConn) {
        $incType = [string](Get-AutoRunnerPropertyValue -InputObject $incConn -Name '$t' -Default '')
        $exType = if ($null -ne $exConn) { [string](Get-AutoRunnerPropertyValue -InputObject $exConn -Name '$t' -Default '') } else { '' }
        $connHt = if ($null -ne $exConn -and ($incType -eq '' -or $incType -eq $exType)) { ConvertTo-SqlBakOrderedHashtable $exConn } else { [ordered]@{} }
        foreach ($p in (ConvertTo-SqlBakOrderedHashtable $incConn).GetEnumerator()) {
            if ($p.Key -in @('password', 'sshPassword', 'sshPrivateKey', 'passwordSetter')) { continue }
            $connHt[$p.Key] = $p.Value
        }
        $effConnType = if ($connHt.Contains('$t')) { [string]$connHt['$t'] } else { 'local-sql' }
        $rawServer = if ($connHt.Contains('server')) { [string]$connHt['server'] } else { '' }
        $normServer = ConvertTo-SqlBakServerName -Server $rawServer -ConnType $effConnType
        if ($normServer) {
            $connHt['server'] = $normServer
            if (-not $connHt.Contains('name') -or [string]::IsNullOrWhiteSpace([string]$connHt['name']) -or ([string]$connHt['name']).Trim() -ceq $rawServer.Trim()) {
                $connHt['name'] = $normServer
            }
        }
        Merge-SqlBakSecretProperties -TargetObj $connHt -ExistingObj $connSecretFallback -IncomingObj $incConn -SecretKeys @('password', 'sshPassword', 'sshPrivateKey', 'passwordSetter')
        $doc['connection'] = [pscustomobject]$connHt
    }

    $rawIncDests = Get-AutoRunnerPropertyValue -InputObject $Config -Name 'destinations' -Default $null
    $rawIncDestList = [System.Collections.Generic.List[object]]::new()
    if ($null -ne $rawIncDests) {
        foreach ($rd in @($rawIncDests)) { [void]$rawIncDestList.Add($rd) }
    }
    $incDests = Get-AutoRunnerPropertyValue -InputObject $incoming -Name 'destinations' -Default $null
    $exDests = [System.Collections.Generic.List[object]]::new()
    if ($null -ne $Existing) {
        $rawExDests = Get-AutoRunnerPropertyValue -InputObject $Existing -Name 'destinations' -Default $null
        if ($null -ne $rawExDests) {
            foreach ($ed in @($rawExDests)) { [void]$exDests.Add($ed) }
        }
    }
    if ($null -ne $incDests) {
        $destList = [System.Collections.Generic.List[object]]::new()
        $idx = 0
        foreach ($d in @($incDests)) {
            $rawDest = if ($idx -lt $rawIncDestList.Count) { $rawIncDestList[$idx] } else { $null }
            $idx++
            $dType = [string](Get-AutoRunnerPropertyValue -InputObject $d -Name '$t' -Default '')
            $dOrd = Get-AutoRunnerPropertyValue -InputObject $d -Name 'ord' -Default ($idx - 1)
            $dName = [string](Get-AutoRunnerPropertyValue -InputObject $d -Name 'name' -Default '')
            $matchedEx = $null
            foreach ($exD in $exDests) {
                $exOrd = Get-AutoRunnerPropertyValue -InputObject $exD -Name 'ord' -Default $null
                $exName = [string](Get-AutoRunnerPropertyValue -InputObject $exD -Name 'name' -Default '')
                $exType = [string](Get-AutoRunnerPropertyValue -InputObject $exD -Name '$t' -Default '')
                if (($exType -eq $dType) -and (($null -ne $exOrd -and [int]$exOrd -eq [int]$dOrd) -or ($dName -and $exName -eq $dName))) {
                    $matchedEx = $exD
                    break
                }
            }
            if ($null -eq $matchedEx -and ($idx - 1) -lt $exDests.Count) {
                $candidate = $exDests[$idx - 1]
                if ([string](Get-AutoRunnerPropertyValue -InputObject $candidate -Name '$t' -Default '') -eq $dType) {
                    $matchedEx = $candidate
                }
            }
            $dSecretFallback = if ($null -ne $matchedEx) { $matchedEx } else { Get-SqlBakDestinationSecretFallback -DestNode $rawDest -TemplateExports $TemplateExports }
            $dHt = if ($null -ne $matchedEx) { ConvertTo-SqlBakOrderedHashtable $matchedEx } else { [ordered]@{} }
            foreach ($p in (ConvertTo-SqlBakOrderedHashtable $d).GetEnumerator()) {
                if ($p.Key -in @('password', 'accessKey', 'secretKey', 'accountKey', 'applicationKey', 'sshPrivateKey')) { continue }
                $dHt[$p.Key] = $p.Value
            }
            if (-not $dHt.Contains('ord')) { $dHt['ord'] = ($idx - 1) }
            Merge-SqlBakSecretProperties -TargetObj $dHt -ExistingObj $dSecretFallback -IncomingObj $d -SecretKeys @('password', 'accessKey', 'secretKey', 'accountKey', 'applicationKey', 'sshPrivateKey')
            [void]$destList.Add([pscustomobject]$dHt)
        }
        $doc['destinations'] = ConvertTo-SqlBakArrayValue -Value $destList
    }

    $rawIncComp = Get-AutoRunnerPropertyValue -InputObject $Config -Name 'compression' -Default $null
    $rawIncBackup = Get-AutoRunnerPropertyValue -InputObject $Config -Name 'backup' -Default $null
    $incBackup = Get-AutoRunnerPropertyValue -InputObject $incoming -Name 'backup' -Default $null
    $exBackup = if ($null -ne $Existing) { Get-AutoRunnerPropertyValue -InputObject $Existing -Name 'backup' -Default $null } else { $null }
    $backupSecretFallback = $exBackup
    if ($null -eq $backupSecretFallback) {
        $compTplRaw = if ($null -ne $rawIncComp) { Get-AutoRunnerPropertyValue -InputObject $rawIncComp -Name 'inheritSecretsFromJobId' -Default $null } else { $null }
        $bkpTplRaw = if ($null -ne $rawIncBackup) { Get-AutoRunnerPropertyValue -InputObject $rawIncBackup -Name 'inheritSecretsFromJobId' -Default $null } else { $null }
        $archTplRaw = if ($null -ne $compTplRaw) { $compTplRaw } else { $bkpTplRaw }
        $archTplId = 0
        if ($null -ne $archTplRaw -and [int]::TryParse([string]$archTplRaw, [ref]$archTplId) -and $TemplateExports.ContainsKey($archTplId)) {
            $backupSecretFallback = Get-AutoRunnerPropertyValue -InputObject $TemplateExports[$archTplId] -Name 'backup' -Default $null
        }
    }
    if ($null -ne $incBackup) {
        $bHt = if ($null -ne $exBackup) { ConvertTo-SqlBakOrderedHashtable $exBackup } else { [ordered]@{} }
        foreach ($p in (ConvertTo-SqlBakOrderedHashtable $incBackup).GetEnumerator()) {
            if ($p.Key -eq 'archivePassword') { continue }
            $bHt[$p.Key] = $p.Value
        }
        $dbArr = @(ConvertTo-SqlBakStringList -Value (Get-AutoRunnerPropertyValue -InputObject $bHt -Name 'databases' -Default @()))
        $exDbArr = @(ConvertTo-SqlBakStringList -Value (Get-AutoRunnerPropertyValue -InputObject $bHt -Name 'excludeDatabases' -Default @()))
        $bHt['databases'] = ConvertTo-SqlBakArrayValue -Value $dbArr
        $bHt['excludeDatabases'] = ConvertTo-SqlBakArrayValue -Value $exDbArr
        $bHt['allNonSystemDatabases'] = if ($bHt.Contains('allNonSystemDatabases')) { [bool]$bHt['allNonSystemDatabases'] } else { $false }
        if ($dbArr.Count -gt 0 -and -not [bool](Get-AutoRunnerPropertyValue -InputObject $incBackup -Name 'allNonSystemDatabases' -Default $false)) {
            $bHt['allNonSystemDatabases'] = $false
        }
        if ($bHt.Contains('dbTimeout')) {
            $bHt['dbTimeout'] = ConvertTo-SqlBakDbTimeoutSeconds -Value $bHt['dbTimeout'] -Default 0
        }
        if ($bHt.Contains('nativeBackupCompression')) {
            $bHt['nativeBackupCompression'] = ConvertTo-SqlBakNativeCompressionEnum -Value $bHt['nativeBackupCompression']
        }
        $bType = if ($bHt.Contains('$t')) { [string]$bHt['$t'] } else { 'mssql' }
        if ([string]::IsNullOrWhiteSpace($bType) -or $bType -ieq 'mssql') {
            if (-not $bHt.Contains('maxTransferSize') -or [string]::IsNullOrWhiteSpace([string]$bHt['maxTransferSize'])) { $bHt['maxTransferSize'] = 'Default' }
            if (-not $bHt.Contains('blockSize') -or [string]::IsNullOrWhiteSpace([string]$bHt['blockSize'])) { $bHt['blockSize'] = 'Default' }
            if (-not $bHt.Contains('enableBufferCount')) { $bHt['enableBufferCount'] = $false }
            if (-not $bHt.Contains('bufferCount')) { $bHt['bufferCount'] = 50 }
        }
        Merge-SqlBakSecretProperties -TargetObj $bHt -ExistingObj $backupSecretFallback -IncomingObj $incBackup -SecretKeys @('archivePassword')
        $rawEncPwd = [string](Get-AutoRunnerPropertyValue -InputObject $rawIncComp -Name 'encryptionPassword' -Default '')
        if (-not [string]::IsNullOrEmpty($rawEncPwd) -and $rawEncPwd -notin @('[REDACTED]', '***REDACTED***')) {
            $bHt['archivePassword'] = $rawEncPwd
        }
        $doc['backup'] = [pscustomobject]$bHt
    }

    foreach ($section in @('compression', 'folderBackup', 'schedule', 'scripts', 'notifications', 'email', 'systemCredentials', 'triggers')) {
        $incSec = Get-AutoRunnerPropertyValue -InputObject $incoming -Name $section -Default $null
        $exSec = if ($null -ne $Existing) { Get-AutoRunnerPropertyValue -InputObject $Existing -Name $section -Default $null } else { $null }
        if ($null -eq $incSec) { continue }
        if ($section -in @('scripts', 'notifications', 'triggers')) {
            $doc[$section] = ConvertTo-SqlBakArrayValue -Value $incSec
            continue
        }
        $sHt = if ($null -ne $exSec) { ConvertTo-SqlBakOrderedHashtable $exSec } else { [ordered]@{} }
        foreach ($p in (ConvertTo-SqlBakOrderedHashtable $incSec).GetEnumerator()) {
            if ($p.Key -eq 'password') { continue }
            if ($section -eq 'schedule' -and $p.Key -in @('full', 'differential', 'transactionLog', 'incremental') -and $null -ne $p.Value) {
                $subEx = if ($null -ne $exSec) { Get-AutoRunnerPropertyValue -InputObject $exSec -Name $p.Key -Default $null } else { $null }
                $subHt = if ($null -ne $subEx) { ConvertTo-SqlBakOrderedHashtable $subEx } else { [ordered]@{} }
                foreach ($sp in (ConvertTo-SqlBakOrderedHashtable $p.Value).GetEnumerator()) { $subHt[$sp.Key] = $sp.Value }
                $sHt[$p.Key] = [pscustomobject]$subHt
            } else {
                $sHt[$p.Key] = $p.Value
            }
        }
        if ($section -eq 'schedule' -and $sHt.Contains('weekdays')) {
            $sHt['weekdays'] = ConvertTo-SqlBakArrayValue -Value @(ConvertTo-SqlBakStringList -Value $sHt['weekdays'])
        }
        if ($section -eq 'folderBackup') {
            $sHt['folders'] = ConvertTo-SqlBakArrayValue -Value @(ConvertTo-SqlBakStringList -Value (Get-AutoRunnerPropertyValue -InputObject $sHt -Name 'folders' -Default @()))
            $sHt['includeMasks'] = ConvertTo-SqlBakArrayValue -Value @(ConvertTo-SqlBakStringList -Value (Get-AutoRunnerPropertyValue -InputObject $sHt -Name 'includeMasks' -Default @()))
            $sHt['excludeMasks'] = ConvertTo-SqlBakArrayValue -Value @(ConvertTo-SqlBakStringList -Value (Get-AutoRunnerPropertyValue -InputObject $sHt -Name 'excludeMasks' -Default @()))
            if ($sHt.Contains('backupTypes')) {
                $bt = @(@($sHt['backupTypes']) | ForEach-Object { [int]$_ })
                $sHt['backupTypes'] = ConvertTo-SqlBakArrayValue -Value $bt
            }
        }
        if ($section -in @('email', 'systemCredentials')) {
            Merge-SqlBakSecretProperties -TargetObj $sHt -ExistingObj $exSec -IncomingObj $incSec -SecretKeys @('password')
        }
        $doc[$section] = [pscustomobject]$sHt
    }
    return [pscustomobject]$doc
}

function Save-SqlBakJobConfig {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$CliPath,
        [Parameter(Mandatory = $true)]$Config,
        [Nullable[int]]$ExistingJobId = $null
    )
    $existing = $null
    if ($null -ne $ExistingJobId -and [int]$ExistingJobId -gt 0) {
        $existing = Get-SqlBakJobConfigExport -CliPath $CliPath -JobId ([int]$ExistingJobId) -IncludeSecrets
        $existingJobType = [string](Get-AutoRunnerPropertyValue -InputObject $existing -Name 'jobType' -Default 'backup')
        if ($existingJobType -ieq 'restore') {
            throw 'Jobs do tipo Restore são indisponíveis para alteração remota.'
        }
    }
    $templateIds = [System.Collections.Generic.HashSet[int]]::new()
    foreach ($holder in @(
        (Get-AutoRunnerPropertyValue -InputObject $Config -Name 'connection' -Default $null),
        (Get-AutoRunnerPropertyValue -InputObject $Config -Name 'compression' -Default $null),
        (Get-AutoRunnerPropertyValue -InputObject $Config -Name 'backup' -Default $null)
    )) {
        if ($null -eq $holder) { continue }
        $rawTplId = Get-AutoRunnerPropertyValue -InputObject $holder -Name 'inheritSecretsFromJobId' -Default $null
        $tid = 0
        if ($null -ne $rawTplId -and [int]::TryParse([string]$rawTplId, [ref]$tid) -and $tid -gt 0) {
            [void]$templateIds.Add($tid)
        }
    }
    foreach ($d in @(Get-AutoRunnerPropertyValue -InputObject $Config -Name 'destinations' -Default @())) {
        if ($null -eq $d) { continue }
        $rawTplId = Get-AutoRunnerPropertyValue -InputObject $d -Name 'inheritSecretsFromJobId' -Default $null
        $tid = 0
        if ($null -ne $rawTplId -and [int]::TryParse([string]$rawTplId, [ref]$tid) -and $tid -gt 0) {
            [void]$templateIds.Add($tid)
        }
    }
    $templateExports = @{}
    foreach ($tid in $templateIds) {
        if ($null -ne $ExistingJobId -and [int]$ExistingJobId -eq $tid -and $null -ne $existing) {
            $templateExports[$tid] = $existing
            continue
        }
        try {
            $templateExports[$tid] = Get-SqlBakJobConfigExport -CliPath $CliPath -JobId $tid -IncludeSecrets
        } catch {}
    }
    $document = ConvertTo-SqlBakImportDocument -Config $Config -Existing $existing -TemplateExports $templateExports
    $scratch = New-AutoRunnerJobScratchDirectory -Prefix 'AutoRunner-Job-'
    $importFile = Join-Path $scratch.Path ('import-' + [Guid]::NewGuid().ToString('N') + '.jobx')
    try {
        $jsonText = $document | ConvertTo-Json -Depth 15
        [IO.File]::WriteAllText($importFile, $jsonText, (New-Object Text.UTF8Encoding($false)))
        $res = Invoke-SqlBakCliProcess -CliPath $CliPath -Arguments @('--import-job', ("--file=$importFile"), '--code-page=utf-8')
        if ($res.ExitCode -ne 0) {
            $detail = ($res.Output -join ' ')
            throw "Falha ao salvar configuração do job no SQLBackupAndFTP (código $($res.ExitCode)): $detail"
        }
        return [pscustomobject]@{
            Success = $true
            JobName = [string]$document.name
            ExitCode = [int]$res.ExitCode
            Output = ($res.Output -join "`n")
        }
    } finally {
        if (Test-Path -LiteralPath $importFile) { Remove-Item -LiteralPath $importFile -Force -ErrorAction SilentlyContinue }
        Remove-AutoRunnerJobScratchDirectory -Scratch $scratch
    }
}

function Remove-SqlBakJob {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$CliPath,
        [Parameter(Mandatory = $true)][int]$JobId
    )
    if ($JobId -le 0) { throw "JobId inválido: $JobId" }
    $res = Invoke-SqlBakCliProcess -CliPath $CliPath -Arguments @('--delete-job', ("--job-id=$JobId"))
    if ($res.ExitCode -ne 0) {
        $detail = ($res.Output -join ' ')
        throw "Falha ao excluir job #$JobId no SQLBackupAndFTP (código $($res.ExitCode)): $detail"
    }
    return [pscustomobject]@{
        Success = $true
        JobId = $JobId
        ExitCode = [int]$res.ExitCode
        Output = ($res.Output -join "`n")
    }
}

function Get-LocalSqlServerInstances {
    [CmdletBinding()]
    param()
    $map = [ordered]@{}
    foreach ($view in @([Microsoft.Win32.RegistryView]::Registry64, [Microsoft.Win32.RegistryView]::Registry32)) {
        $baseKey = $null
        $subKey = $null
        try {
            $baseKey = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine, $view)
            $subKey = $baseKey.OpenSubKey('SOFTWARE\Microsoft\Microsoft SQL Server\Instance Names\SQL')
            if ($null -ne $subKey) {
                foreach ($instName in @($subKey.GetValueNames())) {
                    if ([string]::IsNullOrWhiteSpace($instName)) { continue }
                    $keyKey = $instName.ToUpperInvariant()
                    if (-not $map.Contains($keyKey)) {
                        $verTag = [string]$subKey.GetValue($instName, '')
                        $serverName = if ($instName -ieq 'MSSQLSERVER') { '.' } else { '.\' + $instName }
                        $svcName = if ($instName -ieq 'MSSQLSERVER') { 'MSSQLSERVER' } else { 'MSSQL$' + $instName }
                        $map[$keyKey] = [ordered]@{
                            instanceName = $instName
                            serverName = $serverName
                            serviceName = $svcName
                            status = 'Unknown'
                            versionTag = $verTag
                        }
                    }
                }
            }
        } catch {} finally {
            if ($null -ne $subKey) { try { $subKey.Dispose() } catch {} }
            if ($null -ne $baseKey) { try { $baseKey.Dispose() } catch {} }
        }
    }

    try {
        try { Add-Type -AssemblyName System.ServiceProcess -ErrorAction Stop } catch {}
        $services = [System.ServiceProcess.ServiceController]::GetServices()
        foreach ($svc in $services) {
            $sName = [string]$svc.ServiceName
            $instName = $null
            if ($sName -ieq 'MSSQLSERVER') {
                $instName = 'MSSQLSERVER'
            } elseif ($sName -match '^MSSQL\$(.+)$') {
                $instName = [string]$Matches[1]
            }
            if (-not $instName) { continue }
            $keyKey = $instName.ToUpperInvariant()
            $svcStatus = [string]$svc.Status
            if ($map.Contains($keyKey)) {
                $map[$keyKey]['status'] = $svcStatus
                $map[$keyKey]['serviceName'] = $sName
            } else {
                $serverName = if ($instName -ieq 'MSSQLSERVER') { '.' } else { '.\' + $instName }
                $map[$keyKey] = [ordered]@{
                    instanceName = $instName
                    serverName = $serverName
                    serviceName = $sName
                    status = $svcStatus
                    versionTag = ''
                }
            }
        }
    } catch {}

    $items = @($map.Values | Sort-Object @{ Expression = { if ($_.status -eq 'Running') { 0 } else { 1 } } }, @{ Expression = { [string]$_.serverName } } | ForEach-Object { [pscustomobject]$_ })
    return ,$items
}

function Test-SqlBakDatabaseConnection {
    [CmdletBinding()]
    param(
        [string]$CliPath = '',
        [Parameter(Mandatory = $true)]$Connection,
        [int]$ConnectTimeoutSeconds = 8
    )
    $connType = ([string](Get-AutoRunnerPropertyValue -InputObject $Connection -Name '$t' -Default 'local-sql')).Trim().ToLowerInvariant()
    if ($connType -notin @('', 'local-sql', 'remote-sql', 'sql-server', 'sql-server-local', 'mssql', 'azure-sql', 'amazon-rds')) {
        return [pscustomobject][ordered]@{
            ok = $false
            supported = $false
            server = [string](Get-AutoRunnerPropertyValue -InputObject $Connection -Name 'server' -Default '')
            serverName = ''
            productVersion = ''
            edition = ''
            authMode = $null
            note = $null
            latencyMs = 0
            error = 'Teste automático e listagem de bancos suportam apenas SQL Server; informe o banco manualmente.'
            databases = @()
        }
    }

    $server = ConvertTo-SqlBakServerName -Server ([string](Get-AutoRunnerPropertyValue -InputObject $Connection -Name 'server' -Default '')) -ConnType $connType
    if ([string]::IsNullOrWhiteSpace($server)) {
        return [pscustomobject][ordered]@{
            ok = $false
            supported = $true
            server = ''
            serverName = ''
            productVersion = ''
            edition = ''
            authMode = $null
            note = $null
            latencyMs = 0
            error = 'Informe o servidor ou instância do SQL Server.'
            databases = @()
        }
    }

    $integratedProp = Get-AutoRunnerPropertyValue -InputObject $Connection -Name 'integratedSecurity' -Default $true
    $integrated = if ($null -eq $integratedProp) { $true } else { [bool]$integratedProp }
    $userName = ([string](Get-AutoRunnerPropertyValue -InputObject $Connection -Name 'userName' -Default '')).Trim()
    $password = [string](Get-AutoRunnerPropertyValue -InputObject $Connection -Name 'password' -Default '')
    $encryptProp = Get-AutoRunnerPropertyValue -InputObject $Connection -Name 'encrypt' -Default $false
    $encrypt = [bool]$encryptProp
    $trustProp = Get-AutoRunnerPropertyValue -InputObject $Connection -Name 'trustServerCertificate' -Default $true
    $trustCert = if ($null -eq $trustProp) { $true } else { [bool]$trustProp }
    $portRaw = Get-AutoRunnerPropertyValue -InputObject $Connection -Name 'port' -Default $null
    $portNum = 0
    if ($null -ne $portRaw) { [void][int]::TryParse([string]$portRaw, [ref]$portNum) }

    $inheritJobRaw = Get-AutoRunnerPropertyValue -InputObject $Connection -Name 'inheritSecretsFromJobId' -Default $null
    $inheritJobId = 0
    if ($null -ne $inheritJobRaw) { [void][int]::TryParse([string]$inheritJobRaw, [ref]$inheritJobId) }

    $usedInheritedSecret = $false
    if (-not $integrated -and ($password -in @('', '[REDACTED]', '***REDACTED***')) -and $inheritJobId -gt 0 -and -not [string]::IsNullOrWhiteSpace($CliPath)) {
        try {
            $exported = Get-SqlBakJobConfigExport -CliPath $CliPath -JobId $inheritJobId -IncludeSecrets
            $expConn = Get-AutoRunnerPropertyValue -InputObject $exported -Name 'connection' -Default $null
            if ($null -ne $expConn) {
                $expPwd = [string](Get-AutoRunnerPropertyValue -InputObject $expConn -Name 'password' -Default '')
                if (-not [string]::IsNullOrEmpty($expPwd)) {
                    $password = $expPwd
                    $usedInheritedSecret = $true
                }
                if ([string]::IsNullOrWhiteSpace($userName)) {
                    $userName = ([string](Get-AutoRunnerPropertyValue -InputObject $expConn -Name 'userName' -Default '')).Trim()
                }
            }
        } catch {}
    }

    $dataSource = $server
    if ($portNum -gt 0 -and $dataSource -notmatch ',\d+$') {
        $dataSource = "$dataSource,$portNum"
    }

    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $sqlConn = $null
    $authMode = if ($integrated) { 'windows' } else { 'sql' }
    $connectionNote = $null
    try {
        $csb = New-Object System.Data.SqlClient.SqlConnectionStringBuilder
        $csb['Data Source'] = $dataSource
        $csb['Initial Catalog'] = 'master'
        $csb['Integrated Security'] = $integrated
        if (-not $integrated) {
            $csb['User ID'] = $userName
            $csb['Password'] = $password
        }
        $csb['Connect Timeout'] = [Math]::Max(3, [Math]::Min(15, $ConnectTimeoutSeconds))
        $csb['Encrypt'] = $encrypt
        $csb['TrustServerCertificate'] = $trustCert
        $csb['Pooling'] = $false
        $csb['Application Name'] = 'SQLBackupAndFTP-AutoRunner'

        $sqlConn = New-Object System.Data.SqlClient.SqlConnection($csb.ConnectionString)
        try {
            $sqlConn.Open()
        } catch {
            $canTryWindowsFallback = (-not $integrated) -and ($usedInheritedSecret -or (-not [string]::IsNullOrEmpty($CliPath) -and ($password -eq ''))) -and ($dataSource -match '^(?:\.|localhost|127\.0\.0\.1|\(local\))(?:\\|,|$)')
            if (-not $canTryWindowsFallback) { throw }
            try { $sqlConn.Dispose() } catch {}
            $sqlConn = $null
            $winCsb = New-Object System.Data.SqlClient.SqlConnectionStringBuilder
            $winCsb['Data Source'] = $dataSource
            $winCsb['Initial Catalog'] = 'master'
            $winCsb['Integrated Security'] = $true
            $winCsb['Connect Timeout'] = [Math]::Max(3, [Math]::Min(15, $ConnectTimeoutSeconds))
            $winCsb['Encrypt'] = $false
            $winCsb['TrustServerCertificate'] = $true
            $winCsb['Pooling'] = $false
            $winCsb['Application Name'] = 'SQLBackupAndFTP-AutoRunner'
            $sqlConn = New-Object System.Data.SqlClient.SqlConnection($winCsb.ConnectionString)
            $sqlConn.Open()
            $authMode = 'windowsFallback'
            $connectionNote = 'Bancos listados via autenticação Windows local (a credencial SQL salva no SQLBackupAndFTP permanece protegida no agente).'
        }

        $metaCmd = $sqlConn.CreateCommand()
        $productVersion = ''
        $edition = ''
        $serverName = $server
        try {
            $metaCmd.CommandTimeout = 8
            $metaCmd.CommandText = "SELECT CAST(SERVERPROPERTY('ProductVersion') AS NVARCHAR(128)) AS ProductVersion, CAST(SERVERPROPERTY('Edition') AS NVARCHAR(128)) AS Edition, @@SERVERNAME AS ServerName"
            $r = $metaCmd.ExecuteReader()
            try {
                if ($r.Read()) {
                    if (-not ($r['ProductVersion'] -is [DBNull])) { $productVersion = [string]$r['ProductVersion'] }
                    if (-not ($r['Edition'] -is [DBNull])) { $edition = [string]$r['Edition'] }
                    if (-not ($r['ServerName'] -is [DBNull])) { $serverName = [string]$r['ServerName'] }
                }
            } finally { $r.Dispose() }
        } finally { $metaCmd.Dispose() }

        $dbs = [System.Collections.Generic.List[object]]::new()
        $dbCmd = $sqlConn.CreateCommand()
        try {
            $dbCmd.CommandTimeout = 8
            $dbCmd.CommandText = 'SELECT name, database_id, state_desc FROM sys.databases ORDER BY CASE WHEN database_id <= 4 THEN 1 ELSE 0 END, name'
            $r2 = $dbCmd.ExecuteReader()
            try {
                while ($r2.Read()) {
                    $dbName = [string]$r2['name']
                    if ([string]::IsNullOrWhiteSpace($dbName)) { continue }
                    $dbId = if ($r2['database_id'] -is [DBNull]) { 999 } else { [int]$r2['database_id'] }
                    $stateDesc = if ($r2['state_desc'] -is [DBNull]) { 'ONLINE' } else { [string]$r2['state_desc'] }
                    $isSys = ($dbId -le 4) -or ($dbName -in @('master', 'tempdb', 'model', 'msdb'))
                    $dbs.Add([pscustomobject][ordered]@{
                        name = $dbName
                        isSystem = [bool]$isSys
                        state = $stateDesc
                    })
                }
            } finally { $r2.Dispose() }
        } finally { $dbCmd.Dispose() }

        $sw.Stop()
        return [pscustomobject][ordered]@{
            ok = $true
            supported = $true
            server = $server
            serverName = $serverName
            productVersion = $productVersion
            edition = $edition
            authMode = $authMode
            note = $connectionNote
            latencyMs = [int]$sw.ElapsedMilliseconds
            error = $null
            databases = @($dbs.ToArray())
        }
    } catch {
        $sw.Stop()
        $safeMsg = Redact-AutoRunnerLogText -Text $_.Exception.Message
        if ([string]::IsNullOrWhiteSpace($safeMsg)) { $safeMsg = 'Falha ao conectar ao SQL Server.' }
        return [pscustomobject][ordered]@{
            ok = $false
            supported = $true
            server = $server
            serverName = $server
            productVersion = ''
            edition = ''
            authMode = $authMode
            note = $connectionNote
            latencyMs = [int]$sw.ElapsedMilliseconds
            error = $safeMsg
            databases = @()
        }
    } finally {
        if ($null -ne $sqlConn) { try { $sqlConn.Dispose() } catch {} }
    }
}

function Get-SqlBakJobEnvironment {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$InstallDir,
        [string]$CliPath = '',
        [string]$ConfigRoot = ''
    )
    if ([string]::IsNullOrWhiteSpace($CliPath)) {
        $CliPath = Join-Path $InstallDir 'SqlBak.Job.Cli.exe'
    }
    $sqlInstances = @(Get-LocalSqlServerInstances)
    $installInfo = [pscustomobject]@{
        InstallDir = $InstallDir
        CliPath = $CliPath
        ConfigRoot = $ConfigRoot
    }
    $backupJobs = @()
    try {
        $discovery = Get-SqlBakJobs -InstallInfo $installInfo
        $backupJobs = @(
            @($discovery.Jobs) |
                Where-Object { ($_.IsBackup -eq $true) -and ([string]$_.Type -ieq 'Backup') -and (-not [string]::IsNullOrWhiteSpace([string]$_.Id)) } |
                Sort-Object {
                    $num = 0
                    if ([int]::TryParse([string]$_.Id, [ref]$num)) { -1 * $num } else { 0 }
                }
        )
    } catch {
        $backupJobs = @()
    }

    $exportedJobs = [System.Collections.Generic.List[object]]::new()
    if (-not [string]::IsNullOrWhiteSpace($CliPath) -and (Test-Path -LiteralPath $CliPath -PathType Leaf)) {
        $limit = [Math]::Min(12, $backupJobs.Count)
        for ($i = 0; $i -lt $limit; $i++) {
            $jb = $backupJobs[$i]
            $jid = 0
            if (-not [int]::TryParse([string]$jb.Id, [ref]$jid) -or $jid -le 0) { continue }
            try {
                $exp = Get-SqlBakJobConfigExport -CliPath $CliPath -JobId $jid -IncludeSecrets
                if ($null -ne $exp) {
                    $expType = [string](Get-AutoRunnerPropertyValue -InputObject $exp -Name 'jobType' -Default 'backup')
                    if ($expType -ieq 'restore') { continue }
                    [void]$exportedJobs.Add([pscustomobject]@{
                        JobId = $jid
                        JobName = [string]$jb.Name
                        Config = $exp
                    })
                }
            } catch {}
        }
    }

    $destinationPresets = [ordered]@{}
    $templateEntry = if ($exportedJobs.Count -gt 0) { $exportedJobs[0] } else { $null }

    foreach ($entry in $exportedJobs) {
        $rawDests = @(Get-AutoRunnerPropertyValue -InputObject $entry.Config -Name 'destinations' -Default @())
        $dIdx = 0
        foreach ($d in $rawDests) {
            $dType = ([string](Get-AutoRunnerPropertyValue -InputObject $d -Name '$t' -Default '')).Trim()
            if ([string]::IsNullOrWhiteSpace($dType)) { continue }
            if (-not $destinationPresets.Contains($dType)) {
                $red = Redact-SqlBakConfigNode -Node $d
                $ht = ConvertTo-SqlBakOrderedHashtable $red
                $ordVal = Get-AutoRunnerPropertyValue -InputObject $d -Name 'ord' -Default $dIdx
                $ht['inheritSecretsFromJobId'] = $entry.JobId
                $ht['inheritSecretsFromDestOrd'] = [int]$ordVal
                $ht['sourceJobName'] = $entry.JobName
                $destinationPresets[$dType] = [pscustomobject]$ht
            }
            $dIdx++
        }
    }

    $templateJobId = $null
    $templateJobName = $null
    $defaults = $null
    $initialDbResult = $null

    if ($null -ne $templateEntry) {
        $templateJobId = $templateEntry.JobId
        $templateJobName = $templateEntry.JobName
        $tplRaw = $templateEntry.Config
        $tplRedacted = Redact-SqlBakConfigSecrets -Config $tplRaw

        $redConn = Get-AutoRunnerPropertyValue -InputObject $tplRedacted -Name 'connection' -Default $null
        $connOut = $null
        if ($null -ne $redConn) {
            $cHt = ConvertTo-SqlBakOrderedHashtable $redConn
            $hasPwd = [bool](Get-AutoRunnerPropertyValue -InputObject $redConn -Name 'hasPassword' -Default $false)
            $hasSsh = [bool](Get-AutoRunnerPropertyValue -InputObject $redConn -Name 'hasSshPassword' -Default $false)
            if ($hasPwd -or $hasSsh) {
                $cHt['inheritSecretsFromJobId'] = $templateJobId
            }
            $cHt['sourceJobName'] = $templateJobName
            $connOut = [pscustomobject]$cHt
        }

        $redBackup = Get-AutoRunnerPropertyValue -InputObject $tplRedacted -Name 'backup' -Default $null
        $bkpOut = $null
        if ($null -ne $redBackup) {
            $bHt = ConvertTo-SqlBakOrderedHashtable $redBackup
            $bHt['databases'] = @()
            $bHt['excludeDatabases'] = @()
            $bHt['allNonSystemDatabases'] = $false
            if ($bHt.Contains('dbTimeout')) {
                $bHt['dbTimeout'] = ConvertTo-SqlBakDbTimeoutSeconds -Value $bHt['dbTimeout'] -Default 0
            }
            if ($bHt.Contains('nativeBackupCompression')) {
                $bHt['nativeBackupCompression'] = ConvertTo-SqlBakNativeCompressionEnum -Value $bHt['nativeBackupCompression']
            }
            $hasArch = [bool](Get-AutoRunnerPropertyValue -InputObject $redBackup -Name 'hasArchivePassword' -Default $false)
            if ($hasArch) { $bHt['inheritSecretsFromJobId'] = $templateJobId }
            $bkpOut = [pscustomobject]$bHt
        }

        $redComp = Get-AutoRunnerPropertyValue -InputObject $tplRedacted -Name 'compression' -Default $null
        $compOut = $null
        if ($null -ne $redComp) {
            $compHt = ConvertTo-SqlBakOrderedHashtable $redComp
            $hasEnc = [bool](Get-AutoRunnerPropertyValue -InputObject $redComp -Name 'hasEncryptionPassword' -Default $false)
            if ($hasEnc) { $compHt['inheritSecretsFromJobId'] = $templateJobId }
            $compOut = [pscustomobject]$compHt
        }

        $destList = [System.Collections.Generic.List[object]]::new()
        $dIdx = 0
        foreach ($d in @(Get-AutoRunnerPropertyValue -InputObject $tplRedacted -Name 'destinations' -Default @())) {
            $dHt = ConvertTo-SqlBakOrderedHashtable $d
            $ordVal = Get-AutoRunnerPropertyValue -InputObject $d -Name 'ord' -Default $dIdx
            $dHt['inheritSecretsFromJobId'] = $templateJobId
            $dHt['inheritSecretsFromDestOrd'] = [int]$ordVal
            $dHt['sourceJobName'] = $templateJobName
            [void]$destList.Add([pscustomobject]$dHt)
            $dIdx++
        }

        $schedTpl = Get-AutoRunnerPropertyValue -InputObject $tplRedacted -Name 'schedule' -Default $null
        $schedHt = if ($null -ne $schedTpl) { ConvertTo-SqlBakOrderedHashtable $schedTpl } else { [ordered]@{} }
        $schedHt['enabled'] = $false

        $defaults = [pscustomobject][ordered]@{
            localStorageMethod = [string](Get-AutoRunnerPropertyValue -InputObject $tplRedacted -Name 'localStorageMethod' -Default 'BackupAllAndSend')
            outputFileNameFormat = [string](Get-AutoRunnerPropertyValue -InputObject $tplRedacted -Name 'outputFileNameFormat' -Default 'DateAndTime')
            backupToSubFolders = [bool](Get-AutoRunnerPropertyValue -InputObject $tplRedacted -Name 'backupToSubFolders' -Default $false)
            publishWebLog = [bool](Get-AutoRunnerPropertyValue -InputObject $tplRedacted -Name 'publishWebLog' -Default $false)
            tempFolder = (Get-AutoRunnerPropertyValue -InputObject $tplRedacted -Name 'tempFolder' -Default $null)
            connection = $connOut
            backup = $bkpOut
            compression = $compOut
            folderBackup = (Get-AutoRunnerPropertyValue -InputObject $tplRedacted -Name 'folderBackup' -Default $null)
            scripts = @(Get-AutoRunnerPropertyValue -InputObject $tplRedacted -Name 'scripts' -Default @())
            destinations = @($destList.ToArray())
            schedule = [pscustomobject]$schedHt
        }

        $rawConn = Get-AutoRunnerPropertyValue -InputObject $tplRaw -Name 'connection' -Default $null
        if ($null -ne $rawConn) {
            $envConnHt = ConvertTo-SqlBakOrderedHashtable $rawConn
            $envConnHt['password'] = ''
            $envConnHt['inheritSecretsFromJobId'] = $templateJobId
            $initialDbResult = Test-SqlBakDatabaseConnection -CliPath $CliPath -Connection $envConnHt -ConnectTimeoutSeconds 6
        }
    } else {
        $runningInst = @($sqlInstances | Where-Object { $_.status -eq 'Running' } | Select-Object -First 1)
        if ($runningInst.Count -eq 0 -and $sqlInstances.Count -gt 0) {
            $runningInst = @($sqlInstances[0])
        }
        $defaultServer = if ($runningInst.Count -gt 0) { [string]$runningInst[0].serverName } else { '.\SQLEXPRESS' }
        $connFallback = [pscustomobject][ordered]@{
            '$t' = 'local-sql'
            server = $defaultServer
            timeout = 30
            encrypt = $false
            trustServerCertificate = $true
            integratedSecurity = $true
            userName = ''
            password = ''
        }
        if ($runningInst.Count -gt 0 -and $runningInst[0].status -eq 'Running') {
            $initialDbResult = Test-SqlBakDatabaseConnection -CliPath $CliPath -Connection $connFallback -ConnectTimeoutSeconds 4
        }
        $defaults = [pscustomobject][ordered]@{
            localStorageMethod = 'BackupAllAndSend'
            outputFileNameFormat = 'DateAndTime'
            backupToSubFolders = $false
            publishWebLog = $false
            tempFolder = $null
            connection = $connFallback
            backup = $null
            compression = $null
            folderBackup = $null
            scripts = @()
            destinations = @()
            schedule = [pscustomobject]@{ enabled = $false }
        }
    }

    return [pscustomobject][ordered]@{
        sqlInstances = @($sqlInstances)
        templateJobId = $templateJobId
        templateJobName = $templateJobName
        defaults = $defaults
        destinationPresets = [pscustomobject]$destinationPresets
        initialDatabases = $initialDbResult
    }
}

function ConvertTo-SqlBakBackupTypeLabel([string]$Code) {
    switch ($Code.ToLowerInvariant()) {
        'f' { return 'Full' }
        'd' { return 'Diff' }
        'l' { return 'TranLog' }
        't' { return 'TranLog' }
        'c' { return 'FullCopy' }
        default { return $Code }
    }
}

function ConvertTo-SqlBakSeverityLabel([int]$Severity) {
    switch ($Severity) {
        4 { return 'Error' }
        3 { return 'Warning' }
        2 { return 'Info' }
        1 { return 'Detail' }
        default { return [string]$Severity }
    }
}

function Get-SqlBakJobNativeLogs {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$InstallDir,
        [Parameter(Mandatory = $true)][int]$JobId,
        [int]$LimitRuns = 15,
        [int]$LimitLogEntriesPerRun = 100,
        [string]$ConfigRoot = ''
    )
    if ($JobId -le 0) { throw "JobId inválido: $JobId" }
    $sqliteDll = Join-Path $InstallDir 'System.Data.SQLite.dll'
    if (-not (Test-Path -LiteralPath $sqliteDll -PathType Leaf)) {
        throw "System.Data.SQLite.dll não encontrada: $sqliteDll"
    }
    $sqliteSecurity = Test-AutoRunnerExecutionPathSecurity -ExecutablePath $sqliteDll
    if (-not $sqliteSecurity.IsSafe) {
        throw ('DLL SQLite recusada por segurança: ' + ($sqliteSecurity.Issues -join '; '))
    }

    $resolvedRoot = if (-not [string]::IsNullOrWhiteSpace($ConfigRoot)) {
        [IO.Path]::GetFullPath($ConfigRoot).TrimEnd('\')
    } else {
        (Get-SqlBakConfigurationRoot -InstallDir $InstallDir).Path
    }
    $routinesDb = Join-Path $resolvedRoot 'Db\routines.db'
    if (-not (Test-Path -LiteralPath $routinesDb -PathType Leaf)) {
        return [pscustomobject]@{ jobId = $JobId; available = $false; runs = @() }
    }

    $safeLimitRuns = [Math]::Max(1, [Math]::Min(30, $LimitRuns))
    $safeLimitLogs = [Math]::Max(10, [Math]::Min(200, $LimitLogEntriesPerRun))
    $scratch = New-AutoRunnerJobScratchDirectory -Prefix 'AutoRunner-Log-'
    $snapshotDb = Join-Path $scratch.Path 'routines.db'
    try {
        Copy-Item -LiteralPath $routinesDb -Destination $snapshotDb -Force
        foreach ($suffix in @('-wal', '-shm', '-journal')) {
            $sidecar = $routinesDb + $suffix
            if (Test-Path -LiteralPath $sidecar -PathType Leaf) {
                Copy-Item -LiteralPath $sidecar -Destination ($snapshotDb + $suffix) -Force
            }
        }
        if (-not ([System.Management.Automation.PSTypeName]'System.Data.SQLite.SQLiteConnection').Type) {
            Add-Type -Path $sqliteDll -ErrorAction Stop
        }
        $csb = New-Object System.Data.SQLite.SQLiteConnectionStringBuilder
        $csb.DataSource = [string]$snapshotDb
        $csb.Version = 3
        $csb.ReadOnly = $true
        $csb.Pooling = $false

        $connection = New-Object System.Data.SQLite.SQLiteConnection($csb.ConnectionString)
        $connection.Open()
        try {
            $runs = [System.Collections.Generic.List[object]]::new()
            $runCmd = $connection.CreateCommand()
            try {
                $runCmd.CommandText = 'SELECT Id, JobId, BackupType, IsSuccess, Size, ArchiveSize, StartTime, EndTime, BackupStatus, Mode FROM Backup WHERE JobId = @jobId ORDER BY StartTime DESC, Id DESC LIMIT @limit'
                [void]$runCmd.Parameters.AddWithValue('@jobId', $JobId)
                [void]$runCmd.Parameters.AddWithValue('@limit', $safeLimitRuns)
                $runReader = $runCmd.ExecuteReader()
                try {
                    while ($runReader.Read()) {
                        $bType = if ($runReader['BackupType'] -is [DBNull]) { '' } else { [string]$runReader['BackupType'] }
                        $runs.Add([ordered]@{
                            id = [long]$runReader['Id']
                            jobId = [int]$runReader['JobId']
                            backupTypeCode = $bType
                            backupType = (ConvertTo-SqlBakBackupTypeLabel -Code $bType)
                            isSuccess = if ($runReader['IsSuccess'] -is [DBNull]) { $null } else { [Convert]::ToBoolean($runReader['IsSuccess']) }
                            size = if ($runReader['Size'] -is [DBNull]) { $null } else { [long]$runReader['Size'] }
                            archiveSize = if ($runReader['ArchiveSize'] -is [DBNull]) { $null } else { [long]$runReader['ArchiveSize'] }
                            startTime = if ($runReader['StartTime'] -is [DBNull]) { $null } else { [string]$runReader['StartTime'] }
                            endTime = if ($runReader['EndTime'] -is [DBNull]) { $null } else { [string]$runReader['EndTime'] }
                            backupStatus = if ($runReader['BackupStatus'] -is [DBNull]) { $null } else { [int]$runReader['BackupStatus'] }
                            mode = if ($runReader['Mode'] -is [DBNull]) { $null } else { [int]$runReader['Mode'] }
                            logs = @()
                            objectResults = @()
                            objects = @()
                        })
                    }
                } finally { $runReader.Dispose() }
            } finally { $runCmd.Dispose() }

            foreach ($run in $runs) {
                $backupId = [long]$run.id
                $logList = [System.Collections.Generic.List[object]]::new()
                $logIds = [System.Collections.Generic.List[long]]::new()
                $logCmd = $connection.CreateCommand()
                try {
                    $logCmd.CommandText = 'SELECT Id, ActionType, CreatedDate, Severity, IsForced FROM BackupLog WHERE BackupId = @backupId ORDER BY Id ASC LIMIT @limit'
                    [void]$logCmd.Parameters.AddWithValue('@backupId', $backupId)
                    [void]$logCmd.Parameters.AddWithValue('@limit', $safeLimitLogs)
                    $logReader = $logCmd.ExecuteReader()
                    try {
                        while ($logReader.Read()) {
                            $logId = [long]$logReader['Id']
                            $sev = if ($logReader['Severity'] -is [DBNull]) { 2 } else { [int]$logReader['Severity'] }
                            $act = if ($logReader['ActionType'] -is [DBNull]) { '' } else { Redact-AutoRunnerLogText -Text ([string]$logReader['ActionType']) }
                            [void]$logIds.Add($logId)
                            $logList.Add([ordered]@{
                                id = $logId
                                actionType = $act
                                createdDate = if ($logReader['CreatedDate'] -is [DBNull]) { $null } else { [string]$logReader['CreatedDate'] }
                                severityCode = $sev
                                severity = (ConvertTo-SqlBakSeverityLabel -Severity $sev)
                                isForced = if ($logReader['IsForced'] -is [DBNull]) { $false } else { [Convert]::ToBoolean($logReader['IsForced']) }
                                params = [ordered]@{}
                            })
                        }
                    } finally { $logReader.Dispose() }
                } finally { $logCmd.Dispose() }

                if ($logIds.Count -gt 0) {
                    $paramMap = @{}
                    $paramCmd = $connection.CreateCommand()
                    try {
                        $paramCmd.CommandText = 'SELECT p.BackupLogId, p.ParamName, p.ParamValue FROM BackupLogParam p INNER JOIN BackupLog l ON l.Id = p.BackupLogId WHERE l.BackupId = @backupId ORDER BY p.Id ASC'
                        [void]$paramCmd.Parameters.AddWithValue('@backupId', $backupId)
                        $paramReader = $paramCmd.ExecuteReader()
                        try {
                            while ($paramReader.Read()) {
                                $lid = [long]$paramReader['BackupLogId']
                                $pName = if ($paramReader['ParamName'] -is [DBNull]) { '' } else { [string]$paramReader['ParamName'] }
                                if ([string]::IsNullOrWhiteSpace($pName)) { continue }
                                $pValRaw = if ($paramReader['ParamValue'] -is [DBNull]) { '' } else { [string]$paramReader['ParamValue'] }
                                $pVal = if (Test-SqlBakSecretKeyName -KeyName $pName) { '[REDACTED]' } else { Redact-AutoRunnerLogText -Text $pValRaw }
                                if ($pVal.Length -gt 800) { $pVal = $pVal.Substring(0, 800) + '...' }
                                if (-not $paramMap.ContainsKey($lid)) { $paramMap[$lid] = [ordered]@{} }
                                $paramMap[$lid][$pName] = $pVal
                            }
                        } finally { $paramReader.Dispose() }
                    } finally { $paramCmd.Dispose() }
                    foreach ($entry in $logList) {
                        if ($paramMap.ContainsKey($entry.id)) { $entry.params = $paramMap[$entry.id] }
                    }
                }
                $run.logs = @($logList.ToArray())

                $resList = [System.Collections.Generic.List[object]]::new()
                $resCmd = $connection.CreateCommand()
                try {
                    $resCmd.CommandText = 'SELECT ObjectType, ObjectName, BackupAt, IsSuccess, ObjectStatus, DetailInfo, FullObjectName FROM BackupObjectResult WHERE BackupId = @backupId ORDER BY Id ASC LIMIT 200'
                    [void]$resCmd.Parameters.AddWithValue('@backupId', $backupId)
                    $resReader = $resCmd.ExecuteReader()
                    try {
                        while ($resReader.Read()) {
                            $detailRaw = if ($resReader['DetailInfo'] -is [DBNull]) { '' } else { [string]$resReader['DetailInfo'] }
                            $detailSafe = Redact-AutoRunnerLogText -Text $detailRaw
                            if ($detailSafe.Length -gt 1000) { $detailSafe = $detailSafe.Substring(0, 1000) + '...' }
                            $resList.Add([ordered]@{
                                objectType = if ($resReader['ObjectType'] -is [DBNull]) { $null } else { [int]$resReader['ObjectType'] }
                                objectName = if ($resReader['ObjectName'] -is [DBNull]) { '' } else { [string]$resReader['ObjectName'] }
                                fullObjectName = if ($resReader['FullObjectName'] -is [DBNull]) { '' } else { [string]$resReader['FullObjectName'] }
                                backupAt = if ($resReader['BackupAt'] -is [DBNull]) { $null } else { [string]$resReader['BackupAt'] }
                                isSuccess = if ($resReader['IsSuccess'] -is [DBNull]) { $null } else { [Convert]::ToBoolean($resReader['IsSuccess']) }
                                objectStatus = if ($resReader['ObjectStatus'] -is [DBNull]) { $null } else { [int]$resReader['ObjectStatus'] }
                                detailInfo = $detailSafe
                            })
                        }
                    } finally { $resReader.Dispose() }
                } finally { $resCmd.Dispose() }
                $run.objectResults = @($resList.ToArray())

                $objList = [System.Collections.Generic.List[object]]::new()
                $objCmd = $connection.CreateCommand()
                try {
                    $objCmd.CommandText = 'SELECT DestinationId, ObjectType, ObjectName, BackupDate, IsSuccess, Folder, Size, ArchiveSize FROM BackupObject WHERE BackupId = @backupId ORDER BY Id ASC LIMIT 200'
                    [void]$objCmd.Parameters.AddWithValue('@backupId', $backupId)
                    $objReader = $objCmd.ExecuteReader()
                    try {
                        while ($objReader.Read()) {
                            $objList.Add([ordered]@{
                                destinationId = if ($objReader['DestinationId'] -is [DBNull]) { $null } else { [int]$objReader['DestinationId'] }
                                objectType = if ($objReader['ObjectType'] -is [DBNull]) { $null } else { [int]$objReader['ObjectType'] }
                                objectName = if ($objReader['ObjectName'] -is [DBNull]) { '' } else { [string]$objReader['ObjectName'] }
                                backupDate = if ($objReader['BackupDate'] -is [DBNull]) { $null } else { [string]$objReader['BackupDate'] }
                                isSuccess = if ($objReader['IsSuccess'] -is [DBNull]) { $null } else { [Convert]::ToBoolean($objReader['IsSuccess']) }
                                folder = if ($objReader['Folder'] -is [DBNull]) { '' } else { [string]$objReader['Folder'] }
                                size = if ($objReader['Size'] -is [DBNull]) { $null } else { [long]$objReader['Size'] }
                                archiveSize = if ($objReader['ArchiveSize'] -is [DBNull]) { $null } else { [long]$objReader['ArchiveSize'] }
                            })
                        }
                    } finally { $objReader.Dispose() }
                } finally { $objCmd.Dispose() }
                $run.objects = @($objList.ToArray())
            }
            return [pscustomobject]@{
                jobId = $JobId
                available = $true
                runs = @($runs | ForEach-Object { [pscustomobject]$_ })
            }
        } finally {
            $connection.Close()
            $connection.Dispose()
            [System.Data.SQLite.SQLiteConnection]::ClearAllPools()
        }
    } finally {
        Remove-AutoRunnerJobScratchDirectory -Scratch $scratch
    }
}

Export-ModuleMember -Function *
