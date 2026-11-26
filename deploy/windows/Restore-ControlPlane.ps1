#Requires -Version 5.1
[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'High')]
param(
    [Parameter(Mandatory = $true)][string]$BackupDirectory,
    [switch]$RestoreSecrets,
    [switch]$Force
)
$ErrorActionPreference = 'Stop'

function Assert-NotReparsePoint {
    param([Parameter(Mandatory = $true)][string]$Path)
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Caminho inválido (reparse point não permitido): $Path"
    }
}

function Set-RestrictiveFileAcl {
    param([Parameter(Mandatory = $true)][string]$Path)
    $acl = New-Object System.Security.AccessControl.FileSecurity
    $acl.SetAccessRuleProtection($true, $false)
    $sids = [System.Collections.Generic.List[System.Security.Principal.IdentityReference]]::new()
    $sids.Add((New-Object System.Security.Principal.SecurityIdentifier([System.Security.Principal.WellKnownSidType]::LocalSystemSid, $null)))
    $sids.Add((New-Object System.Security.Principal.SecurityIdentifier([System.Security.Principal.WellKnownSidType]::BuiltinAdministratorsSid, $null)))
    $currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    if ($null -ne $currentUser -and -not ($sids -contains $currentUser)) {
        $sids.Add($currentUser)
    }
    foreach ($sid in $sids) {
        $rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
            $sid,
            [System.Security.AccessControl.FileSystemRights]::FullControl,
            [System.Security.AccessControl.AccessControlType]::Allow
        )
        $acl.AddAccessRule($rule)
    }
    Set-Acl -LiteralPath $Path -AclObject $acl
}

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
$backup = [IO.Path]::GetFullPath($BackupDirectory)
if (-not (Test-Path -LiteralPath $backup -PathType Container)) {
    throw "Diretório de backup não encontrado: $backup"
}
Assert-NotReparsePoint -Path $backup

$dump = Join-Path $backup 'postgres.dump'
$sums = Join-Path $backup 'SHA256SUMS.txt'
if (-not (Test-Path -LiteralPath $dump -PathType Leaf)) { throw 'postgres.dump não encontrado.' }
if (-not (Test-Path -LiteralPath $sums -PathType Leaf)) { throw 'SHA256SUMS.txt não encontrado.' }
Assert-NotReparsePoint -Path $sums

$backupPrefix = $backup.TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
$verifiedFiles = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)

foreach ($line in [IO.File]::ReadAllLines($sums)) {
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    if ($line -notmatch '^([A-Fa-f0-9]{64})\s+\*(.+)$') {
        throw "Linha de hash inválida: $line"
    }
    $expectedHash = $matches[1]
    $relName = $matches[2]
    if ([string]::IsNullOrWhiteSpace($relName) -or
        [IO.Path]::IsPathRooted($relName) -or
        $relName -match '^[\\/]' -or
        $relName -match '(^|[\\/])\.\.([\\/]|$)' -or
        $relName.IndexOfAny([IO.Path]::GetInvalidPathChars()) -ge 0) {
        throw "Caminho inválido no manifesto SHA256SUMS.txt: $relName"
    }

    $candidate = [IO.Path]::GetFullPath((Join-Path $backup $relName))
    if (-not $candidate.StartsWith($backupPrefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Caminho fora do diretório de backup no manifesto SHA256SUMS.txt: $relName"
    }
    if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) {
        throw "Arquivo do backup ausente: $relName"
    }
    Assert-NotReparsePoint -Path $candidate

    $actual = (Get-FileHash -LiteralPath $candidate -Algorithm SHA256).Hash
    if ($actual -ine $expectedHash) {
        throw "Hash divergente: $relName"
    }
    [void]$verifiedFiles.Add(($relName -replace '\\', '/'))
}

if ($verifiedFiles.Count -eq 0) {
    throw 'Manifesto SHA256SUMS.txt está vazio.'
}
if (-not $verifiedFiles.Contains('postgres.dump')) {
    throw 'Manifesto SHA256SUMS.txt não contém postgres.dump.'
}
if ($RestoreSecrets -and -not $verifiedFiles.Contains('.env')) {
    throw 'Manifesto SHA256SUMS.txt não contém .env para -RestoreSecrets.'
}

if ($WhatIfPreference) {
    [void]$PSCmdlet.ShouldProcess('Banco PostgreSQL do AutoRunner Control Plane', 'SUBSTITUIR pelo backup')
    return
}
if (-not $Force -and -not $PSCmdlet.ShouldProcess('Banco PostgreSQL do AutoRunner Control Plane', 'SUBSTITUIR pelo backup')) {
    return
}

$remoteDump = "/tmp/autorunner-restore-$PID-$([Guid]::NewGuid().ToString('N')).dump"
$restoredPgUser = $null
$restoredPgPass = $null

Push-Location $composeDir
try {
    if ($RestoreSecrets) {
        $savedEnv = Join-Path $backup '.env'
        if (-not (Test-Path -LiteralPath $savedEnv -PathType Leaf)) {
            throw 'O backup não contém .env.'
        }
        Assert-NotReparsePoint -Path $savedEnv
        $envVars = Read-DotEnv -Path $savedEnv
        $restoredPgUser = if ($envVars.ContainsKey('POSTGRES_USER') -and -not [string]::IsNullOrWhiteSpace($envVars['POSTGRES_USER'])) {
            $envVars['POSTGRES_USER']
        }
        else {
            'autorunner'
        }
        $restoredPgPass = $envVars['POSTGRES_PASSWORD']
        if ([string]::IsNullOrWhiteSpace($restoredPgPass)) {
            throw 'O arquivo .env do backup não define POSTGRES_PASSWORD.'
        }

        $targetEnv = Join-Path $composeDir '.env'
        [IO.File]::Open($targetEnv, [IO.FileMode]::Create, [IO.FileAccess]::Write).Dispose()
        Set-RestrictiveFileAcl -Path $targetEnv
        [IO.File]::WriteAllBytes($targetEnv, [IO.File]::ReadAllBytes($savedEnv))
    }

    & docker compose up -d postgres
    if ($LASTEXITCODE -ne 0) { throw "Falha ao iniciar o container postgres (código $LASTEXITCODE)." }

    $pgReady = $false
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        & docker compose exec -T postgres sh -ec 'pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"' 2>$null | Out-Null
        if ($LASTEXITCODE -eq 0) {
            $pgReady = $true
            break
        }
        Start-Sleep -Seconds 2
    }
    if (-not $pgReady) {
        throw 'PostgreSQL não ficou saudável dentro do tempo limite antes da restauração.'
    }

    & docker compose cp $dump ("postgres:" + $remoteDump)
    if ($LASTEXITCODE -ne 0) { throw 'Falha ao copiar dump para PostgreSQL.' }

    & docker compose exec -T postgres sh -ec 'pg_restore --list "$1" > /dev/null' sh $remoteDump
    if ($LASTEXITCODE -ne 0) {
        throw "Validação do dump falhou (pg_restore --list retornou código $LASTEXITCODE). Restauração abortada sem alterar o banco."
    }

    Write-Host 'Criando backup de segurança automático antes da restauração...' -ForegroundColor Cyan
    & (Join-Path $PSScriptRoot 'Backup-ControlPlane.ps1')
    if ($LASTEXITCODE -ne 0) {
        throw 'Falha ao criar backup de segurança pré-restauração. Restauração abortada.'
    }

    & docker compose stop caddy ms-a ms-b ms-c
    if ($LASTEXITCODE -ne 0) { throw 'Falha ao parar serviços da aplicação.' }

    $restoreCmd = 'set -eu; dropdb -U "$POSTGRES_USER" --if-exists --force "$POSTGRES_DB"; createdb -U "$POSTGRES_USER" "$POSTGRES_DB"; pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --exit-on-error "$1"'
    & docker compose exec -T postgres sh -ec $restoreCmd sh $remoteDump
    if ($LASTEXITCODE -ne 0) { throw "pg_restore falhou com código $LASTEXITCODE." }

    if ($RestoreSecrets) {
        $alterSql = 'ALTER USER :"usr" WITH PASSWORD :''pw'';'
        $alterSql | & docker compose exec -T -e "TARGET_PG_USER=$restoredPgUser" -e "TARGET_PG_PASSWORD=$restoredPgPass" postgres sh -ec 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -v usr="$TARGET_PG_USER" -v pw="$TARGET_PG_PASSWORD"'
        if ($LASTEXITCODE -ne 0) {
            throw "Falha ao sincronizar a senha do PostgreSQL com o .env restaurado (código $LASTEXITCODE)."
        }
    }

    & docker compose up -d ms-a ms-b ms-c caddy
    if ($LASTEXITCODE -ne 0) { throw 'Banco restaurado, mas os serviços não subiram corretamente.' }

    Write-Host 'Restauração concluída. Execute Status-ControlPlane.ps1 e valide login, agentes e histórico.' -ForegroundColor Green
}
finally {
    try { & docker compose exec -T postgres rm -f $remoteDump 2>$null | Out-Null } catch {}
    Pop-Location
}
