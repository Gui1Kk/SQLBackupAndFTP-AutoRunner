#Requires -Version 5.1
[CmdletBinding()]
param([switch]$SkipBackup)
$ErrorActionPreference = 'Stop'

function Read-DotEnv {
    param([Parameter(Mandatory = $true)][string]$Path)
    $vars = @{}
    foreach ($rawLine in [IO.File]::ReadAllLines($Path, (New-Object System.Text.UTF8Encoding($false)))) {
        $line = $rawLine.Trim()
        if ([string]::IsNullOrWhiteSpace($line) -or $line.StartsWith('#')) { continue }
        $idx = $line.IndexOf('=')
        if ($idx -le 0) { continue }
        $key = $line.Substring(0, $idx).Trim()
        $val = $line.Substring($idx + 1).Trim()
        if (($val.StartsWith('"') -and $val.EndsWith('"') -and $val.Length -ge 2) -or
            ($val.StartsWith("'") -and $val.EndsWith("'") -and $val.Length -ge 2)) {
            $val = $val.Substring(1, $val.Length - 2)
        }
        $vars[$key] = $val
    }
    return $vars
}

$composeDir = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\docker'))
$envPath = Join-Path $composeDir '.env'
if (-not (Test-Path -LiteralPath $envPath -PathType Leaf)) {
    throw 'Arquivo deploy/docker/.env ausente. Rode New-ControlPlaneEnv.ps1 primeiro.'
}

$envVars = Read-DotEnv -Path $envPath
$pgPass = $envVars['POSTGRES_PASSWORD']
if ([string]::IsNullOrWhiteSpace($pgPass) -or $pgPass -match '(?i)CHANGE_ME') {
    throw 'Defina uma POSTGRES_PASSWORD real em deploy/docker/.env.'
}
if ($pgPass -notmatch '^[A-Za-z0-9._~-]+$') {
    throw 'POSTGRES_PASSWORD contém caracteres incompatíveis com URI em DATABASE_URL. Use apenas [A-Za-z0-9._~-].'
}
foreach ($secretKey in @('BETTER_AUTH_SECRET', 'AGENT_SECRET_PEPPER', 'REALTIME_SIGNING_SECRET', 'INTERNAL_SERVICE_SECRET', 'WEBHOOK_ENCRYPTION_KEY')) {
    $val = $envVars[$secretKey]
    if ([string]::IsNullOrWhiteSpace($val) -or $val -match '(?i)CHANGE_ME') {
        throw "Substitua $secretKey em deploy/docker/.env por um segredo real antes de atualizar."
    }
}

if (-not $SkipBackup) {
    & (Join-Path $PSScriptRoot 'Backup-ControlPlane.ps1')
    if ($LASTEXITCODE -ne 0) { throw 'Backup pré-atualização falhou.' }
}

Push-Location $composeDir
try {
    & docker compose config --quiet
    if ($LASTEXITCODE -ne 0) { throw 'docker compose config falhou.' }

    & docker compose build --pull
    if ($LASTEXITCODE -ne 0) { throw 'Build das imagens falhou.' }

    & docker compose up -d --remove-orphans
    if ($LASTEXITCODE -ne 0) { throw 'Atualização dos serviços falhou.' }

    & docker compose ps
}
finally {
    Pop-Location
}
