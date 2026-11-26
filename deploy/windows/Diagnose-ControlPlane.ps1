#Requires -Version 5.1
[CmdletBinding()]
param()

$ErrorActionPreference = 'Continue'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Redact-SensitiveText {
    param([Parameter(Mandatory = $true)][AllowEmptyString()][string]$Text)

    if ([string]::IsNullOrEmpty($Text)) {
        return $Text
    }

    $secretKeys = 'POSTGRES_PASSWORD|PGPASSWORD|BETTER_AUTH_SECRET|AGENT_SECRET_PEPPER|REALTIME_SIGNING_SECRET|INTERNAL_SERVICE_SECRET|WEBHOOK_ENCRYPTION_KEY|BOOTSTRAP_ADMIN_PASSWORD'
    $result = $Text
    $result = [regex]::Replace(
        $result,
        "(?im)(`"?(?<![A-Z0-9_{])(?:$secretKeys)`"?[ \t]*[:=][ \t]*[`"'])(?!\$\{)[^`"'\r\n]+([`"'])",
        '$1[REDACTED]$2'
    )
    $result = [regex]::Replace(
        $result,
        "(?im)(?<![A-Z0-9_{])($secretKeys)([ \t]*[:=][ \t]*)(?!\$\{)([^\r\n`"'\s,}]+)",
        '$1$2[REDACTED]'
    )
    $result = [regex]::Replace(
        $result,
        '(?i)(postgres(?:ql)?:\/\/[^:\s/@"''$]+:)(?!\$\{)([^@\s"'']+)(@)',
        '$1[REDACTED]$3'
    )
    $result = [regex]::Replace(
        $result,
        '(?im)(["'']?authorization["'']?[ \t]*[:=][ \t]*["'']?bearer[ \t]+)([^\s"'',;\r\n]+)',
        '$1[REDACTED]'
    )
    $result = [regex]::Replace(
        $result,
        '(?im)\b(bearer[ \t]+)([A-Za-z0-9._~+\/-]{12,}=*)',
        '$1[REDACTED]'
    )
    $result = [regex]::Replace(
        $result,
        '(?im)(["'']?x-api-key["'']?[ \t]*[:=][ \t]*["'']?)([^\s"'',;\r\n]+)',
        '$1[REDACTED]'
    )
    $result = [regex]::Replace(
        $result,
        '\barenr_[A-Za-z0-9_-]{8,}\b',
        'arenr_[REDACTED]',
        [System.Text.RegularExpressions.RegexOptions]::IgnoreCase
    )
    $result = [regex]::Replace(
        $result,
        '\bar_(?=[A-Za-z0-9_-]{12,})(?:[A-Za-z0-9_-]*[A-Z0-9-][A-Za-z0-9_-]*|[A-Za-z0-9_-]{26,})\b',
        'ar_[REDACTED]'
    )
    return $result
}

$dest = Join-Path $env:TEMP ('AutoRunner-ControlPlane-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $dest -Force | Out-Null

try {
    Push-Location (Join-Path $PSScriptRoot '..\docker')
    try {
        docker version *> (Join-Path $dest 'docker-version.txt')
        docker compose version *> (Join-Path $dest 'compose-version.txt')
        docker compose ps -a *> (Join-Path $dest 'compose-ps.txt')
        docker compose logs --no-color --tail=1000 *> (Join-Path $dest 'compose-logs.txt')
        docker compose config --no-interpolate *> (Join-Path $dest 'compose-config.txt')
    }
    finally {
        Pop-Location
    }

    foreach ($fileName in @('compose-logs.txt', 'compose-config.txt')) {
        $filePath = Join-Path $dest $fileName
        if (Test-Path -LiteralPath $filePath -PathType Leaf) {
            $raw = [IO.File]::ReadAllText($filePath)
            $redacted = Redact-SensitiveText -Text $raw
            [IO.File]::WriteAllText($filePath, $redacted, $utf8NoBom)
        }
    }

    $zip = Join-Path ([Environment]::GetFolderPath('Desktop')) ('AutoRunner-ControlPlane-Diagnostico-' + (Get-Date -Format 'yyyyMMdd_HHmmss') + '.zip')
    Compress-Archive -Path (Join-Path $dest '*') -DestinationPath $zip -Force
    Write-Host "Diagnóstico gerado: $zip" -ForegroundColor Green
    Write-Warning 'ATENÇÃO: Inspecione o conteúdo do arquivo ZIP antes de compartilhá-lo externamente para garantir que nenhum dado sensível permaneça exposto.'
}
finally {
    if (Test-Path -LiteralPath $dest) {
        Remove-Item -LiteralPath $dest -Recurse -Force -ErrorAction SilentlyContinue
    }
}
