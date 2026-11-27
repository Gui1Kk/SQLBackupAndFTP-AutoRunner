#Requires -Version 5.1
[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'High')]
param(
    [string]$PublicBaseUrl = 'http://localhost',
    [string]$AdminEmail = 'admin@example.local',
    [switch]$Force
)
$ErrorActionPreference = 'Stop'

function Assert-NoControlChars {
    param(
        [Parameter(Mandatory = $true)][string]$Value,
        [Parameter(Mandatory = $true)][string]$ParameterName
    )
    if ($Value -match '[\x00-\x1F\x7F]') {
        throw "O parâmetro $ParameterName contém caracteres de controle inválidos."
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

function New-RandomSecret {
    param([int]$Bytes = 48)
    $b = New-Object byte[] $Bytes
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $rng.GetBytes($b)
    }
    finally {
        $rng.Dispose()
    }
    return [Convert]::ToBase64String($b).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

Assert-NoControlChars -Value $PublicBaseUrl -ParameterName 'PublicBaseUrl'
Assert-NoControlChars -Value $AdminEmail -ParameterName 'AdminEmail'

$normalizedBaseUrl = $PublicBaseUrl.Trim().TrimEnd('/')
[uri]$parsedUri = $null
if (-not [uri]::TryCreate($normalizedBaseUrl, [UriKind]::Absolute, [ref]$parsedUri) -or
    $parsedUri.Scheme -notin @('http', 'https') -or
    [string]::IsNullOrWhiteSpace($parsedUri.Host) -or
    -not [string]::IsNullOrEmpty($parsedUri.UserInfo) -or
    -not [string]::IsNullOrEmpty($parsedUri.Query) -or
    -not [string]::IsNullOrEmpty($parsedUri.Fragment) -or
    $normalizedBaseUrl -ne $parsedUri.GetLeftPart([UriPartial]::Authority)) {
    throw "PublicBaseUrl inválido: '$PublicBaseUrl'. Informe apenas esquema http/https, host e porta opcional (ex.: https://autorunner.exemplo.com)."
}

$trimmedEmail = $AdminEmail.Trim()
if ([string]::IsNullOrWhiteSpace($trimmedEmail) -or $trimmedEmail -match '\s') {
    throw "AdminEmail inválido: '$AdminEmail'."
}
try {
    $mailAddress = [System.Net.Mail.MailAddress]::new($trimmedEmail)
    if ($mailAddress.Address -ne $trimmedEmail -or $trimmedEmail -notmatch '^[^@\s]+@[^@\s]+\.[^@\s]+$') {
        throw "Formato de e-mail inválido."
    }
}
catch {
    throw "AdminEmail inválido: '$AdminEmail'."
}

$path = [IO.Path]::GetFullPath((Join-Path (Split-Path -Parent $PSScriptRoot) 'docker\.env'))
if (Test-Path -LiteralPath $path -PathType Leaf) {
    if (-not $Force) {
        throw "Arquivo .env já existe em '$path'. Use -Force para sobrescrever."
    }
    if (-not $PSCmdlet.ShouldProcess($path, 'Sobrescrever arquivo .env existente')) {
        return
    }
}
elseif ($WhatIfPreference) {
    [void]$PSCmdlet.ShouldProcess($path, 'Criar arquivo .env')
    return
}

$ws = if ($normalizedBaseUrl.StartsWith('https://')) {
    $normalizedBaseUrl -replace '^https://', 'wss://'
}
else {
    $normalizedBaseUrl -replace '^http://', 'ws://'
}
$site = $normalizedBaseUrl
$envText = @"
PUBLIC_BASE_URL=$normalizedBaseUrl
PUBLIC_WS_URL=$ws/ws/agent
AUTORUNNER_SITE_ADDRESS=$site
TRUSTED_ORIGINS=$normalizedBaseUrl
POSTGRES_DB=autorunner
POSTGRES_USER=autorunner
POSTGRES_PASSWORD=$(New-RandomSecret 36)
BETTER_AUTH_SECRET=$(New-RandomSecret 48)
AGENT_SECRET_PEPPER=$(New-RandomSecret 48)
REALTIME_SIGNING_SECRET=$(New-RandomSecret 48)
INTERNAL_SERVICE_SECRET=$(New-RandomSecret 48)
WEBHOOK_ENCRYPTION_KEY=$(New-RandomSecret 48)
BOOTSTRAP_ADMIN_EMAIL=$trimmedEmail
BOOTSTRAP_ADMIN_PASSWORD=$(New-RandomSecret 24)
BOOTSTRAP_ADMIN_NAME=Administrador
BOOTSTRAP_ORGANIZATION_NAME=Organização inicial
HTTP_PORT=80
HTTPS_PORT=443
COMMAND_DEFAULT_TTL_SECONDS=900
COMMAND_MAX_RUNNING_SECONDS=86400
MAX_AGENT_MESSAGE_BYTES=1048576
MAX_CLI_OUTPUT_BYTES=65536
GRAPHQL_MAX_DEPTH=10
GRAPHQL_MAX_FIELDS=250
GRAPHQL_MAX_BODY_BYTES=1048576
GRAPHQL_REQUESTS_PER_MINUTE=300
GRAPHQL_ALLOW_INTROSPECTION=false
WEBSOCKET_UPGRADES_PER_MINUTE=120
APPROVED_AGENT_VERSION=3.6.0
HEARTBEAT_INTERVAL_SECONDS=30
OFFLINE_AFTER_SECONDS=90
WEBHOOK_TIMEOUT_MS=8000
WEBHOOK_MAX_ATTEMPTS=8
EVENT_RETENTION_DAYS=90
RETENTION_CLEANUP_INTERVAL_SECONDS=3600
WEBHOOK_ALLOWED_HOSTS=
WEBHOOK_ALLOW_HTTP=false
"@

[IO.File]::Open($path, [IO.FileMode]::Create, [IO.FileAccess]::Write).Dispose()
Set-RestrictiveFileAcl -Path $path
[IO.File]::WriteAllText($path, $envText, (New-Object System.Text.UTF8Encoding($false)))
Write-Host "Arquivo criado: $path" -ForegroundColor Green
Write-Warning 'A senha bootstrap foi gerada no .env. Leia-a e guarde-a em cofre de senhas antes do primeiro deploy.'
