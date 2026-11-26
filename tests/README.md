# Suítes de QA

Execute na raiz do projeto (exemplos considerando a versão atual em `VERSION`, `3.5.0`):

```bash
python build/Build-Native.py --root .
python tests/Static-QA.py
python tests/Deep-Review.py
python tests/Adversarial-Review.py
python tests/Behavioral-Model.py
python tests/Upgrade-Transaction-Model.py
python tests/State-Machine-Fuzz.py --iterations 100000 --seed 20260807
python tests/V22-Regression-QA.py
python tests/V221-Regression-QA.py
python tests/V225-Regression-QA.py
python tests/V230-Regression-QA.py
python tests/V235-Regression-QA.py
python tests/V300-Regression-QA.py
python tests/V301-Regression-QA.py
python tests/ControlPlane-Syntax-QA.py
python tests/ControlPlane-Contract-QA.py
node --test tests/control-plane.unit.test.mjs
python build/Build-Release.py --root . --output dist
python tests/Setup-Installer-QA.py dist/SQLBackupAndFTP-AutoRunner-Setup-v3.5.0.exe
python tests/Release-Package-QA.py \
  dist/SQLBackupAndFTP-AutoRunner-v3.5.0-Portable.zip \
  dist/SQLBackupAndFTP-AutoRunner-v3.5.0-Portable.zip.sha256.txt
python tests/Source-Package-QA.py \
  dist/SQLBackupAndFTP-AutoRunner-v3.5.0-Source.zip \
  dist/SQLBackupAndFTP-AutoRunner-v3.5.0-Source.zip.sha256.txt
```

Ou via `npm test` (executa `ControlPlane-Syntax-QA.py`, `ControlPlane-Contract-QA.py` e `tests/control-plane.unit.test.mjs`).

Em Windows, como administrador (incluindo AST PowerShell, integração, matrícula e gateway WebSocket do agente):

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\Invoke-QA.ps1 -Integration
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tests\Agent-Enrollment-QA.ps1
node tests/Agent-WebSocket-QA.mjs
```

As suítes portáveis não substituem testes de Windows Forms, UAC, Registro, ACL NTFS, Agendador, SQLBackupAndFTP, backup ou restauração reais.
