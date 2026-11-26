# Homologação SQLBackupAndFTP AutoRunner 3.5.0

## Objetivo

Validar os gates locais automatizados e o roteiro de homologação em máquina Windows limpa para promover a **3.5.0 (Stable)**. A aprovação dos QAs automatizados não substitui a validação em VM Windows limpa com SQLBackupAndFTP real.

> **Responsabilidade nesta release:** os blocos de build nativo e QA automatizado abaixo são executados localmente neste host administrador; o bloco de **homologação real em VM Windows limpa (itens A a H)** fica explicitamente sob responsabilidade do mantenedor, conforme alinhado no planejamento da release.

## Build e QA automatizado local

Executado neste host Windows como **Administrador** usando LLVM (`clang-cl` / `lld-link` 22.1.8), Node.js 24 LTS e Python 3.14 (`.venv`):

- **Build nativo (`python build/Build-Native.py --root .`)**: Aprovado (`SQLBackupAndFTP-AutoRunner.exe`, `native/setup-base.exe`, `native/SQLBackupAndFTP-AutoRunner-MsiBridge.exe`), após correções de buffer estático (`g_probe`) contra `__chkstk` e `/O1` preservando literais UTF-16LE no `.rdata`, além da correção de cast `[uint32]` -> máscara 64-bit em `Get-AutoRunnerUnsafeAclEntries` (`modules/AutoRunner.Core.psm1`).
- **Pacotes em `dist\`**: `SQLBackupAndFTP-AutoRunner-Setup-v3.5.0.exe` (**não assinado**), `SQLBackupAndFTP-AutoRunner-v3.5.0-Portable.zip`, `SQLBackupAndFTP-AutoRunner-v3.5.0-Source.zip`, `SQLBackupAndFTP-AutoRunner-v3.5.0-ControlPlane.zip`, `RELEASE-MANIFEST.json`, `SHA256SUMS.txt` e arquivos `.sha256.txt` validados pelos gates de pacote (`Setup-Installer-QA.py`, `Release-Package-QA.py`, `Source-Package-QA.py`). MSI não gerado porque o WiX Toolset v4 não está instalado neste host.
- **Control Plane (`npm ci --ignore-scripts`, `npm test`, `npm run typecheck`)**:
  - `ControlPlane-Syntax-QA.py`: **6/6 PASS**
  - `ControlPlane-Contract-QA.py`: **69/69 PASS**
  - `node --test tests/control-plane.unit.test.mjs`: **13/13 PASS** (incluindo regressão de cursores `timestamptz::text`)
  - `tsc -p tsconfig.json`: **0 erros**
- **Suítes Python portáteis**:
  - `Static-QA.py`: **66/66 PASS** (após excluir `node_modules`/`.git`/`.venv`/`dist`/`test-results` da varredura)
  - `Deep-Review.py`: **64/64 PASS**
  - `Adversarial-Review.py`: **35/35 PASS**
  - `Behavioral-Model.py`: **9/9 PASS**
  - `Upgrade-Transaction-Model.py`: **18/18 casos determinísticos + 100.000 iterações de fuzz, 0 falhas**
  - `State-Machine-Fuzz.py` (`--iterations 100000 --seed 20260807`): **100.000 cenários + 6 testes direcionados, 0 falhas**
  - `V22-Regression-QA.py`: **58/58 PASS**
  - `V221-Regression-QA.py`: **11/11 PASS**
  - `V225-Regression-QA.py`: **16/16 PASS**
  - `V230-Regression-QA.py`: **39/39 PASS**
  - `V235-Regression-QA.py`: **58/58 PASS**
  - `V300-Regression-QA.py`: **10/10 PASS**
  - `V301-Regression-QA.py`: **41/41 PASS**
- **QA administrativo Windows**:
  - `scripts/Invoke-QA.ps1 -Integration`: **31 PASS, 0 FAIL, 1 SKIP** (`SKIP` esperado: módulo opcional `PSScriptAnalyzer` ausente neste host)
  - `scripts/Manager.ps1 -Action GuiSmoke`: **PASS (exit 0)**
  - `scripts/Manager.ps1 -Action TutorialSmoke`: **PASS (exit 0)**

## A. Instalação limpa e upgrade a partir da 3.0.3 (VM Windows limpa)

- [ ] Instalação limpa da `v3.5.0` conclui sem erro de ACL (`Política FullControl ... não aplicada integralmente`).
- [ ] Upgrade a partir de uma instalação **3.0.3** pelo próprio aplicativo instalado conclui e reinicia operacional.
- [ ] Upgrade a partir de uma instalação **3.0.3** via `SQLBackupAndFTP-AutoRunner-Setup-v3.5.0.exe /update` conclui com rollback seguro preservado.
- [ ] **Validar instalação** não acusa desvios de ACL ou integridade.
- [ ] Auto-update silencioso (2–6h / inicialização) descobre a release `v3.5.0`, valida `SHA256SUMS.txt` e aplica atualização quando habilitado em ambiente controlado.

## B. Descoberta e salvamento local de jobs

- [ ] Tela abre sem erros de descoberta SQLite (`Os tipos de argumento não correspondem`).
- [ ] Jobs são descobertos com a melhor fonte disponível (`SqlBak.Job.Cli.exe` / `routines.db`).
- [ ] Seleção de um ou múltiplos jobs em modo simples e modo avançado salva e preserva configuração após reabertura.
- [ ] **Testar backup agora** executa os jobs selecionados e gera arquivo/registro no destino.

## C. Automação no boot, backup e restauração real

- [ ] Instalar automação com tarefa agendada rodando como `SYSTEM`.
- [ ] Reiniciar a VM Windows e confirmar execução automática no boot.
- [ ] Confirmar geração do arquivo de backup no destino configurado.
- [ ] Executar restauração real a partir do backup gerado e validar integridade dos dados.

## D. Matrícula e gestão remota de jobs na Central Web

- [ ] Gerar token em **Matrículas** na Central e concluir **Conectar à Central** no aplicativo Windows.
- [ ] Confirmar proteção DPAPI `LocalMachine`, conexão WSS online e atualização de presença.
- [ ] Confirmar que os comandos da CLI instalada do SQLBackupAndFTP (`--export-job`, `--import-job`, `--delete-job`) existem e respondem conforme esperado na versão instalada na VM.
- [ ] Pela Central Web, visualizar jobs descobertos e confirmar separação e carregamento dos logs nativos individuais de cada job.
- [ ] Pela Central Web, **executar** um job existente e validar conclusão/log.
- [ ] Pela Central Web, **criar** um novo job com opções do SQLBackupAndFTP e confirmar criação via `--import-job` (sem escrita direta em `context.db`/`routines.db`).
- [ ] Pela Central Web, **editar** o job criado e confirmar aplicação das alterações.
- [ ] Pela Central Web, **excluir** o job e confirmar remoção via `--delete-job`.
- [ ] Confirmar carregamento normal do painel Central Web (organizações, clientes, máquinas e paginação GraphQL sem `CURSOR_INVALID`).

## E. Retrocompatibilidade e endpoint de download

- [ ] Confirmar que um agente **3.0.3** existente permanece online, enviando heartbeat e executando comandos compatíveis na Central atual.
- [ ] Confirmar `GET https://alpha-autorunner.vercel.app/download/windows` retornando `302` para `SQLBackupAndFTP-AutoRunner-Setup-v3.5.0.exe`.
- [ ] Confirmar `GET https://alpha-autorunner.vercel.app/api/v1/version` reportando `latestInstallerVersion: "3.5.0"`.

## F. Layout, DPI e uso geral

- [ ] Conferir ausência de sobreposição ou corte nos fluxos principais (100% / 125% / 150% DPI) em janela normal e maximizada.
- [ ] Conferir que reparar e desinstalar aplicativo funcionam normalmente.

## Critério

Para encerrar a homologação de campo da **3.5.0**, além dos gates automatizados locais aprovados 100%, todos os itens aplicáveis da VM limpa devem passar — especialmente upgrade a partir da 3.0.3, boot, backup no destino, restauração e validação end-to-end da CLI oficial (`--export-job`, `--import-job`, `--delete-job`) pela Central.
