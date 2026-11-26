#Requires -Version 5.1
[CmdletBinding()]
param(
    [string]$Destination = (Join-Path $env:ProgramData 'AlphaSoftware\AutoRunner-ControlPlane\backups'),
    [switch]$IncludeSecrets
)
$ErrorActionPreference = 'Stop'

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

$composeDir = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\docker'))
New-Item -ItemType Directory -Path $Destination -Force | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd_HHmmss'
$backupDir = Join-Path ([IO.Path]::GetFullPath($Destination)) ("autorunner-control-plane_$stamp")
New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
$remote = "/tmp/autorunner-control-plane-$stamp-$PID.dump"
$local = Join-Path $backupDir 'postgres.dump'

Push-Location $composeDir
try {
    & docker compose exec -T postgres sh -ec 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --compress=9 -f "$1"' sh $remote
    if ($LASTEXITCODE -ne 0) { throw "pg_dump falhou com código $LASTEXITCODE." }

    & docker compose cp ("postgres:" + $remote) $local
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $local -PathType Leaf)) {
        throw 'Não foi possível copiar o dump do PostgreSQL.'
    }

    if ($IncludeSecrets) {
        $envPath = Join-Path $composeDir '.env'
        if (-not (Test-Path -LiteralPath $envPath -PathType Leaf)) {
            throw '.env não encontrado para backup de desastre.'
        }
        $destEnv = Join-Path $backupDir '.env'
        [IO.File]::Open($destEnv, [IO.FileMode]::Create, [IO.FileAccess]::Write).Dispose()
        Set-RestrictiveFileAcl -Path $destEnv
        [IO.File]::WriteAllBytes($destEnv, [IO.File]::ReadAllBytes($envPath))
    }

    $files = @(Get-ChildItem -LiteralPath $backupDir -File)
    $manifest = @()
    foreach ($file in $files) {
        $hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToUpperInvariant()
        $manifest += ('{0} *{1}' -f $hash, $file.Name)
    }
    [IO.File]::WriteAllLines((Join-Path $backupDir 'SHA256SUMS.txt'), $manifest, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "Backup concluído: $backupDir" -ForegroundColor Green
    if (-not $IncludeSecrets) {
        Write-Warning 'O dump foi criado sem o .env. Para recuperação completa de desastre, guarde também os segredos usando -IncludeSecrets em armazenamento protegido.'
    }
}
finally {
    try { & docker compose exec -T postgres rm -f $remote 2>$null | Out-Null } catch {}
    Pop-Location
}
