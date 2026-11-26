#Requires -Version 5.1
[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'High')]
param(
    [switch]$RemoveVolumes,
    [switch]$Force
)
$ErrorActionPreference = 'Stop'
$composeDir = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\docker'))
Push-Location $composeDir
try {
    $composeArgs = @('compose', 'down')
    if ($RemoveVolumes) {
        Write-Warning 'RemoveVolumes apaga os volumes persistentes do PostgreSQL e Caddy. Use apenas após backup confirmado.'
        if ($WhatIfPreference) {
            [void]$PSCmdlet.ShouldProcess('Volumes persistentes do PostgreSQL e Caddy', 'APAGAR permanentemente (--volumes)')
            return
        }
        if (-not ($Force -or $PSCmdlet.ShouldProcess('Volumes persistentes do PostgreSQL e Caddy', 'APAGAR permanentemente (--volumes)'))) {
            return
        }
        $composeArgs += '--volumes'
    }
    elseif ($WhatIfPreference) {
        [void]$PSCmdlet.ShouldProcess('Serviços do AutoRunner Control Plane', 'Parar containers (docker compose down)')
        return
    }
    & docker @composeArgs
    if ($LASTEXITCODE -ne 0) { throw "docker compose down falhou com código $LASTEXITCODE." }
}
finally {
    Pop-Location
}
