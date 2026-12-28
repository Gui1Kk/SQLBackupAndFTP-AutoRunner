# Compilação do AutoRunner

## Plataformas

Os artefatos finais são exclusivamente Windows x64. Os PE nativos usam o CRT estático do Visual C++ e são gerados em Windows; os ZIPs podem ser montados em qualquer sistema com os PE prontos. Os testes de PowerShell, WinForms, ACL, Agendador e SQLBackupAndFTP exigem Windows x64.

## Dependências

- Python 3.11 ou superior;
- Node.js 24 LTS e `npm` (validação de sintaxe, testes unitários do Control Plane e scripts de deploy/migração);
- `clang-cl` e `lld-link` no `PATH`, com as bibliotecas do Visual C++ (Build Tools 2022) e do Windows SDK instaladas;
- Windows PowerShell 5.1 para QA nativo;
- Inno Setup 6.7.3 (`winget install JRSoftware.InnoSetup`) para o Setup. `ISCC.exe` é procurado na variável `ISCC`, no `PATH` e em `Program Files`;
- WiX Toolset 5.0.2 (`dotnet tool install --global wix --version 5.0.2`) para o MSI;
- certificado de Code Signing somente para assinatura.

Nenhum host é compilado na máquina do cliente. Os executáveis nativos são gerados durante o build oficial.

## Build completo

```powershell
python .\build\Build-Native.py --root .
python .\build\Build-Release.py --root . --output .\dist
```

Artefatos:

```text
dist\SQLBackupAndFTP-AutoRunner-Setup-v3.8.0.exe
dist\SQLBackupAndFTP-AutoRunner-v3.8.0-x64.msi
dist\SQLBackupAndFTP-AutoRunner-v3.8.0-Portable.zip
dist\SQLBackupAndFTP-AutoRunner-v3.8.0-Source.zip
dist\SQLBackupAndFTP-AutoRunner-v3.8.0-ControlPlane.zip
dist\RELEASE-MANIFEST.json
dist\SHA256SUMS.txt
```

Cada artefato possui um `.sha256.txt` próprio.

## QA portátil

```powershell
python .\tests\Static-QA.py
python .\tests\Deep-Review.py
python .\tests\Adversarial-Review.py
python .\tests\V22-Regression-QA.py
python .\tests\V221-Regression-QA.py
python .\tests\V225-Regression-QA.py
python .\tests\V230-Regression-QA.py
python .\tests\V235-Regression-QA.py
python .\tests\V300-Regression-QA.py
python .\tests\V301-Regression-QA.py
python .\tests\ControlPlane-Syntax-QA.py
python .\tests\ControlPlane-Contract-QA.py
node --test .\tests\control-plane.unit.test.mjs
python .\tests\Behavioral-Model.py
python .\tests\State-Machine-Fuzz.py --iterations 100000 --seed 20260807
```

## QA dos pacotes

```powershell
python .\tests\Setup-Installer-QA.py .\dist\SQLBackupAndFTP-AutoRunner-Setup-v3.8.0.exe
python .\tests\Release-Package-QA.py .\dist\SQLBackupAndFTP-AutoRunner-v3.8.0-Portable.zip .\dist\SQLBackupAndFTP-AutoRunner-v3.8.0-Portable.zip.sha256.txt
python .\tests\Source-Package-QA.py .\dist\SQLBackupAndFTP-AutoRunner-v3.8.0-Source.zip .\dist\SQLBackupAndFTP-AutoRunner-v3.8.0-Source.zip.sha256.txt
```

## QA no Windows

Execute em Windows PowerShell 5.1 como administrador:

```powershell
powershell.exe -NoLogo -NoProfile -STA -ExecutionPolicy Bypass -File .\scripts\Invoke-QA.ps1 -Integration
powershell.exe -NoLogo -NoProfile -STA -ExecutionPolicy Bypass -File .\scripts\Manager.ps1 -Action GuiSmoke
powershell.exe -NoLogo -NoProfile -STA -ExecutionPolicy Bypass -File .\scripts\Manager.ps1 -Action TutorialSmoke
```

Numa máquina **descartável** (Windows Sandbox ou VM), valide o ciclo do instalador contra a versão anterior:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tests\Setup-Lifecycle-QA.ps1 -Setup NOVO.exe -PreviousSetup ANTERIOR.exe -Version 3.8.0 -Msi NOVO.msi -TimeoutSeconds 900 -IUnderstandThisMachineIsDisposable
```

O teste instala, atualiza com uma matrícula sintética, repara, desinstala e apaga os dados do AutoRunner. No Windows Sandbox, o serviço do Windows Installer é lento: rode a parte do MSI separada, com `-MsiOnly`.

## Reprodutibilidade

`Build-Native.py` usa `/Brepro`, que deriva o timestamp PE do conteúdo. O resultado depende da versão do LLVM e do Visual C++. `Build-Release.py` ordena entradas, fixa timestamps ZIP e usa uma allowlist de produção. Duas execuções sobre a mesma árvore devem produzir bytes idênticos para Setup, Portable, Source e ControlPlane. O MSI muda a cada build porque o WiX gera um código de pacote novo; publique o arquivo cujo hash foi registrado.

## Instaladores

`Build-Release.py` compila `installer/AutoRunner.iss` (Setup) e `installer/AutoRunner.wxs` (MSI). Nenhum dos dois executa PowerShell. O `AppId` do Inno e o `UpgradeCode` do MSI são permanentes: mudar qualquer um deles quebra a atualização.

## Assinatura

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build\Sign-Release.ps1 -Path .\dist\SQLBackupAndFTP-AutoRunner-Setup-v3.8.0.exe -CertificateThumbprint SEU_THUMBPRINT
```

Para assinar também os arquivos internos, siga `docs/DIAGNOSTICO_ANTIVIRUS.md`.

Nunca versione PFX, senha, certificado privado ou chave privada.

## Gate de publicação

O GitHub Actions (`.github/workflows/qa.yml`) executa o gate de QA a cada push na `main` e em cada pull request: o job `control-plane` (Ubuntu) roda `npm test` e `npm run typecheck`, e o job `windows-native` (Windows Server 2022) compila os executáveis nativos, roda todas as suítes Python, `Invoke-QA.ps1 -Integration` e valida os pacotes gerados. O CI não substitui a homologação manual: a release só pode ser promovida após aprovação completa das suítes portáteis e nativas locais, instalação limpa, upgrade de versões anteriores, reparo, desinstalação, ACL, Agendador, reinicialização, backup no destino e restauração real.
