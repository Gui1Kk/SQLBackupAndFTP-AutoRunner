#Requires -Version 5.1
[CmdletBinding()]
param()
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

function Assert-ControlPlaneEnv {
    param([Parameter(Mandatory = $true)][hashtable]$Vars)

    $pgPass = $Vars['POSTGRES_PASSWORD']
    if ([string]::IsNullOrWhiteSpace($pgPass) -or $pgPass -match '(?i)CHANGE_ME') {
        throw 'Defina uma POSTGRES_PASSWORD real em deploy/docker/.env (ou gere com New-ControlPlaneEnv.ps1).'
    }
    if ($pgPass -notmatch '^[A-Za-z0-9._~-]+$') {
        throw 'POSTGRES_PASSWORD contém caracteres incompatíveis com URI em DATABASE_URL. Use apenas [A-Za-z0-9._~-] ou gere via New-ControlPlaneEnv.ps1.'
    }

    foreach ($secretKey in @('BETTER_AUTH_SECRET', 'AGENT_SECRET_PEPPER', 'REALTIME_SIGNING_SECRET', 'INTERNAL_SERVICE_SECRET', 'WEBHOOK_ENCRYPTION_KEY')) {
        $val = $Vars[$secretKey]
        if ([string]::IsNullOrWhiteSpace($val) -or $val -match '(?i)CHANGE_ME') {
            throw "Substitua $secretKey em deploy/docker/.env por um segredo real antes de iniciar."
        }
    }

    $bootstrapPass = $Vars['BOOTSTRAP_ADMIN_PASSWORD']
    if (-not [string]::IsNullOrWhiteSpace($bootstrapPass)) {
        if ($bootstrapPass -match '(?i)CHANGE_ME') {
            throw 'Substitua BOOTSTRAP_ADMIN_PASSWORD em deploy/docker/.env por uma senha real (mínimo 16 caracteres).'
        }
        if ($bootstrapPass.Length -lt 16) {
            throw 'BOOTSTRAP_ADMIN_PASSWORD deve ter no mínimo 16 caracteres.'
        }
    }
}

$composeDir = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\docker'))
$envPath = Join-Path $composeDir '.env'
if (-not (Test-Path -LiteralPath $envPath -PathType Leaf)) {
    throw 'Arquivo deploy/docker/.env ausente. Rode New-ControlPlaneEnv.ps1 primeiro.'
}

$envVars = Read-DotEnv -Path $envPath
Assert-ControlPlaneEnv -Vars $envVars

Push-Location $composeDir
try {
    & docker compose config --quiet
    if ($LASTEXITCODE -ne 0) { throw "docker compose config falhou com código $LASTEXITCODE." }

    & docker compose build --pull
    if ($LASTEXITCODE -ne 0) { throw "Build das imagens falhou com código $LASTEXITCODE." }

    & docker compose --profile bootstrap run --rm bootstrap-admin
    if ($LASTEXITCODE -ne 0) { throw "Etapa bootstrap-admin falhou com código $LASTEXITCODE." }

    & docker compose up -d --remove-orphans
    if ($LASTEXITCODE -ne 0) { throw "Inicialização dos serviços falhou com código $LASTEXITCODE." }

    & docker compose ps
    if ($LASTEXITCODE -ne 0) { throw "Não foi possível consultar o estado do Compose. Código $LASTEXITCODE." }

    Write-Host 'Control Plane iniciado. Aguarde os healthchecks e execute Status-ControlPlane.ps1.' -ForegroundColor Green
    if (-not [string]::IsNullOrWhiteSpace($envVars['BOOTSTRAP_ADMIN_PASSWORD'])) {
        Write-Warning 'Após confirmar o login inicial no painel, você pode remover BOOTSTRAP_ADMIN_PASSWORD de deploy/docker/.env.'
    }
}
finally {
    Pop-Location
}
