#Requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$CertificateThumbprint,
    [Alias('RootDirectory')][string]$Path = (Split-Path -Parent $PSScriptRoot),
    [string]$TimestampServer = 'https://timestamp.digicert.com'
)
Set-StrictMode -Version 2.0
$ErrorActionPreference='Stop'

if([string]::IsNullOrWhiteSpace($Path) -or -not (Test-Path -LiteralPath $Path)){
    throw "Caminho alvo não encontrado: $Path"
}
$targetPath=[IO.Path]::GetFullPath($Path).TrimEnd('\')
$volumeRoot=[IO.Path]::GetPathRoot($targetPath)
$ancestor=$targetPath
while($volumeRoot -and $ancestor.Length -ge $volumeRoot.TrimEnd('\').Length){
    if(Test-Path -LiteralPath $ancestor){
        $item=Get-Item -LiteralPath $ancestor -Force -ErrorAction Stop
        if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){
            throw "Reparse point recusado no caminho: $ancestor"
        }
    }
    if($ancestor -ieq $volumeRoot.TrimEnd('\')){break}
    $parent=Split-Path -Parent $ancestor
    if([string]::IsNullOrWhiteSpace($parent) -or $parent -ieq $ancestor){break}
    $ancestor=[IO.Path]::GetFullPath($parent).TrimEnd('\')
}
foreach($entry in @(Get-ChildItem -LiteralPath $targetPath -Recurse -Force -ErrorAction Stop)){
    if(($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){
        throw "Reparse point recusado na árvore de assinatura: $($entry.FullName)"
    }
}

$thumbprint=($CertificateThumbprint -replace '\s+','').ToUpperInvariant()
$storeLocation='CurrentUser'
$certificate=Get-Item -LiteralPath ('Cert:\CurrentUser\My\'+$thumbprint) -ErrorAction SilentlyContinue
if(-not $certificate){
    $storeLocation='LocalMachine'
    $certificate=Get-Item -LiteralPath ('Cert:\LocalMachine\My\'+$thumbprint) -ErrorAction SilentlyContinue
}
if(-not $certificate){throw 'Certificado de assinatura não encontrado.'}
if(-not $certificate.HasPrivateKey){throw 'O certificado não possui chave privada.'}

$hasCodeSigningEku=$false
foreach($extension in @($certificate.Extensions)){
    if($extension -is [System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]){
        foreach($oid in $extension.EnhancedKeyUsages){
            if($oid.Value -eq '1.3.6.1.5.5.7.3.3'){
                $hasCodeSigningEku=$true
                break
            }
        }
    }
    if($hasCodeSigningEku){break}
}
if(-not $hasCodeSigningEku){throw 'O certificado selecionado não possui EKU de Code Signing (1.3.6.1.5.5.7.3.3).'}

# setup-base.exe recebe o pacote no fim do arquivo e só pode ser assinado depois de montado.
$files=@(Get-ChildItem -LiteralPath $targetPath -Recurse -File -Force|Where-Object{$_.Extension -in @('.ps1','.psm1','.psd1','.exe','.msi') -and $_.Name -ine 'setup-base.exe'}|Sort-Object FullName)
if($files.Count -eq 0){throw "Nenhum arquivo assinável (.ps1, .psm1, .psd1, .exe, .msi) encontrado em $targetPath."}

$signtool=Get-Command signtool.exe -ErrorAction SilentlyContinue
$utf8NoBom=New-Object Text.UTF8Encoding($false)
$signedCount=0
foreach($file in $files){
    $ext=$file.Extension.ToLowerInvariant()
    if($ext -in @('.exe','.msi') -and $signtool){
        $signArgs=[System.Collections.Generic.List[string]]::new()
        $signArgs.Add('sign')
        $signArgs.Add('/sha1');$signArgs.Add($thumbprint)
        if($storeLocation -eq 'LocalMachine'){$signArgs.Add('/sm')}
        $signArgs.Add('/fd');$signArgs.Add('SHA256')
        if(-not [string]::IsNullOrWhiteSpace($TimestampServer)){
            $signArgs.Add('/tr');$signArgs.Add($TimestampServer)
            $signArgs.Add('/td');$signArgs.Add('SHA256')
        }
        $signArgs.Add($file.FullName)
        & $signtool.Source @signArgs
        if($LASTEXITCODE -ne 0){throw "signtool.exe falhou ao assinar $($file.FullName) com código $LASTEXITCODE"}
        $verified=Get-AuthenticodeSignature -LiteralPath $file.FullName
        if($verified.Status -ne 'Valid'){throw "Assinatura inválida após signtool em $($file.FullName): $($verified.StatusMessage)"}
    }else{
        $signature=Set-AuthenticodeSignature -LiteralPath $file.FullName -Certificate $certificate -HashAlgorithm SHA256 -TimestampServer $TimestampServer
        if($signature.Status -ne 'Valid'){throw "Falha ao assinar $($file.FullName): $($signature.StatusMessage)"}
    }
    $signedCount++
    Write-Host "Assinado: $($file.FullName)" -ForegroundColor Green
}
if($signedCount -eq 0){throw 'Nenhum arquivo foi assinado.'}

foreach($file in $files){
    $sidecar=$file.FullName+'.sha256.txt'
    if(Test-Path -LiteralPath $sidecar -PathType Leaf){
        $hash=(Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
        [IO.File]::WriteAllText($sidecar,("$hash *$($file.Name)`r`n"),$utf8NoBom)
    }
}

$manifestPath=Join-Path $targetPath 'RELEASE-MANIFEST.json'
$sumsPath=Join-Path $targetPath 'SHA256SUMS.txt'
if(Test-Path -LiteralPath $manifestPath -PathType Leaf){
    $manifest=Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8|ConvertFrom-Json
    if($null -ne $manifest.files){
        $sortedFiles=[ordered]@{}
        foreach($prop in @($manifest.files.PSObject.Properties|Sort-Object {$_.Name.ToLowerInvariant()})){
            $artifactPath=Join-Path $targetPath $prop.Name
            $entry=$prop.Value
            if(Test-Path -LiteralPath $artifactPath -PathType Leaf){
                $newHash=(Get-FileHash -LiteralPath $artifactPath -Algorithm SHA256).Hash
                $newSize=(Get-Item -LiteralPath $artifactPath).Length
                $entry.sha256=$newHash
                $entry.size=$newSize
                if($entry.PSObject.Properties['hashFile'] -and $entry.hashFile){
                    $hashFilePath=Join-Path $targetPath ([string]$entry.hashFile)
                    [IO.File]::WriteAllText($hashFilePath,("$newHash *$($prop.Name)`r`n"),$utf8NoBom)
                }
            }
            $sortedFiles[$prop.Name]=$entry
        }
        $manifest.files=[pscustomobject]$sortedFiles
        [IO.File]::WriteAllText($manifestPath,(($manifest|ConvertTo-Json -Depth 10)+"`n"),$utf8NoBom)
        $sumLines=@($sortedFiles.Keys|ForEach-Object{"$($sortedFiles[$_].sha256) *$_"})
        [IO.File]::WriteAllText($sumsPath,(($sumLines -join "`r`n")+"`r`n"),$utf8NoBom)
    }
}elseif(Test-Path -LiteralPath $sumsPath -PathType Leaf){
    $rebuilt=[System.Collections.Generic.List[string]]::new()
    foreach($line in @(Get-Content -LiteralPath $sumsPath -Encoding UTF8)){
        if([string]::IsNullOrWhiteSpace($line)){continue}
        if($line -notmatch '^([A-Fa-f0-9]{64})\s+\*?(.+)$'){throw "Linha inválida em SHA256SUMS.txt: $line"}
        $rel=$matches[2].Trim()
        $relNorm=$rel.Replace('/','\')
        $full=[IO.Path]::GetFullPath((Join-Path $targetPath $relNorm))
        if(-not $full.StartsWith($targetPath+'\',[StringComparison]::OrdinalIgnoreCase)){throw "Caminho inseguro em SHA256SUMS.txt: $rel"}
        if(Test-Path -LiteralPath $full -PathType Leaf){
            $newHash=(Get-FileHash -LiteralPath $full -Algorithm SHA256).Hash
            $rebuilt.Add("$newHash *$rel")
        }else{
            $rebuilt.Add("$($matches[1].ToUpperInvariant()) *$rel")
        }
    }
    [IO.File]::WriteAllText($sumsPath,(($rebuilt -join "`r`n")+"`r`n"),$utf8NoBom)
}

Write-Host "Assinatura concluída em $signedCount arquivo(s)." -ForegroundColor Green
