# Falsos positivos de antivírus: diagnóstico e medidas

Referência: issue #73. O AutoRunner não tenta se esconder de antivírus. As medidas abaixo removem características atípicas que modelos heurísticos associam a programas maliciosos.

## Situação medida em 2026-12-28

`MpCmdRun -Scan -ScanType 3` (motor 4.18.26110.10, assinaturas 1.469.1.0) não detectou ameaça nos três executáveis nativos, no Setup e no Portable da 3.6.2. O bloqueio relatado, portanto, não vem de uma assinatura estática atual: aparece em modelos de nuvem, em análise de comportamento ou por falta de reputação (SmartScreen), que variam por máquina.

## Gatilhos encontrados

| Característica até a 3.6.2 | Por que chama atenção | Situação na 3.7.0 |
|---|---|---|
| Executável sem CRT (`/nodefaultlib`), sem `/GS` e sem *load config* | PE mínimo é comum em *droppers* | CRT estático padrão, `/GS`, Control Flow Guard e *load config* |
| Timestamp do PE igual a zero | Metadado apagado | Derivado do conteúdo (`/Brepro`); o build continua reproduzível |
| `powershell.exe ... -WindowStyle Hidden` nos três executáveis | Padrão clássico de script malicioso | Removido; `CREATE_NO_WINDOW` já evita o console |
| Extração em `C:\Program Files\.AlphaAutoRunnerSetup-<hex>` | Prefixo de ponto parece pasta oculta | `AutoRunnerSetup-<hex>`, com a mesma ACL privada |
| ZIP anexado ao fim do `Setup.exe` e script longo em `-Command` | Autoextração artesanal | Sai na 3.8.0 com o Inno Setup |
| `-EncodedCommand` no MSI | Comando ofuscado | Sai na 3.8.0. O MSI não é publicado hoje |
| `-ExecutionPolicy Bypass` | Associado a execução de scripts não confiáveis | Mantido: o pacote portátil baixado da internet não abriria com `RemoteSigned`. Sai com a migração para Rust |
| Binários sem Authenticode | Sem reputação de editor | Depende de certificado (decisão do dono do projeto) |

Metadados (`VS_VERSION_INFO`, ícone, manifesto, compatibilidade declarada) já estavam completos.

O CRT padrão também corrigiu uma proteção inativa: sem *load config*, o linker ignorava `/dependentloadflag:0x800`, que restringe o carregamento de DLLs à pasta do sistema.

## O que ainda pode acontecer

Sem assinatura, o SmartScreen continua avisando em arquivos novos, e cada versão recomeça sem reputação. Se houver detecção:

1. confira o SHA-256 do arquivo com o `SHA256SUMS.txt` da release;
2. envie o arquivo em <https://www.microsoft.com/wdsi/filesubmission> como *falso positivo*;
3. registre na issue o nome da detecção, a versão do motor e a das assinaturas.

Não oriente clientes a desativar o antivírus.

## Assinatura, quando houver certificado

O `Setup.exe` contém os demais arquivos, por isso os internos são assinados antes. Use uma cópia limpa do repositório, porque a assinatura altera os `.ps1`:

```powershell
git worktree add --detach ..\AutoRunner-sign HEAD
python ..\AutoRunner-sign\build\Build-Native.py --root ..\AutoRunner-sign
.\build\Sign-Release.ps1 -Path ..\AutoRunner-sign -CertificateThumbprint SEU_THUMBPRINT
python ..\AutoRunner-sign\build\Build-Release.py --root ..\AutoRunner-sign --output ..\AutoRunner-sign\dist
.\build\Sign-Release.ps1 -Path ..\AutoRunner-sign\dist -CertificateThumbprint SEU_THUMBPRINT
```

Desde a 3.8, o Setup é gerado pelo Inno Setup e não executa PowerShell. Depois da primeira release assinada, o updater recusa versões sem assinatura da mesma cadeia.

## Entrada em Aplicativos instalados

| Chave em `HKLM\Software\Microsoft\Windows\CurrentVersion\Uninstall` | Quando existe |
|---|---|
| `{6B0D2B3E-5A0C-4C1B-9B55-0C9A6F0E7D31}_is1` | Aplicativo instalado pelo `Setup.exe` da 3.8 em diante |
| `SQLBackupAndFTPAutoRunner` | Aplicativo instalado pelo `Setup.exe` até a 3.7; removida na atualização |
| `SQLBackupAndFTPAuto` | Somente automação instalada pelo pacote portátil, sem o aplicativo |

A duplicidade ocorria quando o `Setup.exe` era usado depois do pacote portátil: a segunda chave ficava órfã. Agora ela é removida na instalação, no reparo, na atualização e na desinstalação.
