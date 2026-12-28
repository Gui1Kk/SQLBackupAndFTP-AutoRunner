# SQLBackupAndFTP AutoRunner

<p align="center"><img src="assets/AutoRunner.png" width="96" alt="SQLBackupAndFTP AutoRunner"></p>
<p align="center"><strong>Automação local de backups + Control Plane para observabilidade e execução remota de jobs do SQLBackupAndFTP.</strong></p>
<p align="center">
  <img alt="Windows Agent" src="https://img.shields.io/badge/Agent-Windows%20x64-0078D4">
  <img alt="Control Plane" src="https://img.shields.io/badge/Control%20Plane-Docker-2496ED">
  <img alt="Node" src="https://img.shields.io/badge/Node-24%20LTS-339933">
  <img alt="Version" src="https://img.shields.io/badge/version-3.8.0-1F6FEB">
</p>

## Instalar no Windows

Baixe o [instalador para Windows x64](https://autorunner-sql.vercel.app/download/windows). A Central entrega diretamente o executável da release estável mais recente. Os demais pacotes e checksums estão na [relação de releases](https://github.com/Gui1Kk/SQLBackupAndFTP-AutoRunner/releases/latest).

1. Execute o instalador e abra o AutoRunner.
2. Use **Instalar automação** para selecionar os jobs existentes do SQLBackupAndFTP que devem rodar na inicialização do Windows.
3. Para monitorar uma máquina na [Central AutoRunner](https://autorunner-sql.vercel.app), gere um token em **Matrículas** e use **Conectar à Central** no aplicativo Windows.

> [!IMPORTANT]
> O instalador distribuído nesta release não tem assinatura Authenticode. Em cada ambiente, valide instalação, reinicialização, backup no destino e restauração antes de uso crítico.

## O que há na 3.8

- **Instalador novo** (Inno Setup), em português, sem PowerShell e com uma única entrada em **Aplicativos instalados**. A atualização a partir da 3.x é automática e mantém configurações e matrícula.
- **MSI** de volta à release, para implantação corporativa. Não instale o EXE e o MSI na mesma máquina.

## O que há na 3.7

- **Menos falsos positivos de antivírus**: executáveis com o CRT padrão e proteções do compilador, sem janela oculta na linha de comando. Veja [o diagnóstico](docs/DIAGNOSTICO_ANTIVIRUS.md).
- **Uma única entrada em Aplicativos instalados**, com reparo e desinstalação pelo Painel de Controle.
- **Domínio atual da Central** (`3.6.2`): máquinas já matriculadas reconectam sem novo token.

## O que há na 3.6

- **Hotfix de segurança de caminho em subpastas ADR-003 (`3.6.1`)**: `Test-AutoRunnerExecutionPathSecurity` aceita `-ProductRootPath` quando `-AllowProductFullControlPolicy` está ativo, validando conformidade ADR-003 a partir da raiz do produto (inclusive para scripts em `scripts\`) e iniciando a auditoria estrita de ancestrais acima dela (`C:\Program Files\Alpha Software` → `C:\Program Files`), desbloqueando automação remota e auto-update sem relaxar a proteção contra terceiros ou *reparse points*.
- **Gestão remota completa pela Central Web (`3.6.0` / `#47` / `PR #65`)**: instale, reconfigure, repare, valide e remova a automação agendada no boot diretamente pela aba **Máquinas** (como `SYSTEM`, bloqueando jobs `Restore`), baixe diagnósticos `.zip` pela Central e liste/baixe/apague logs locais em `ProgramData\SQLBackupAndFTPAuto\logs` (`?v=central-web-15`).
- **Correções OneDrive Desktop e Upgrade in-place**: `-AllowCloudFilesReparsePoint` também na checagem final do destino em `Export-AutoRunnerDiagnostics`, liberação de locks/CWD no updater e tarefas agendadas, suspensão preventiva de tarefas e fallback transacional preservando `HKLM\...\RemoteAgent` e configurações.
- **Central de Contas, Administração e UI animada (`#50`, `#51`)**: animações curtas com suporte a `prefers-reduced-motion`, tela de login renovada, perfis PF/PJ com foto sanitizada e painel de usuários para `platform_owner`.

- **Correções Remote Agent, `.jobx`, OneDrive e Updater (`3.5.4` / `PR #52`)**: helpers de cache no escopo do módulo em `Start-AsyncJobCommandTask`, conversão UTC ↔ horário local no agendamento e normalização `/` → `\` na Central e em `AutoRunner.Core.psm1`, permissão exclusiva para Cloud Files (`0x9000001A`) no destino de `Export-AutoRunnerDiagnostics` (mantendo bloqueio a junctions/symlinks), seleção em lote em **Máquinas** e **Clientes** (`?v=central-web-8`) e confirmação em 2 cliques para fechar modais no backdrop.

- **Preservação do Remote Agent e manifesto de produção (`3.5.3` / `PR #48`)**: corrige `New-Item -Force` no Registro para não apagar a subchave `RemoteAgent` durante upgrades, re-registra e inicia automaticamente o Remote Agent em toda atualização (manual ou silenciosa) e na abertura administrativa quando necessário, valida identidade HKLM em `Install-RemoteAgentTask` e remove `scripts/Invoke-QA.ps1` dos caminhos obrigatórios de `Test-AutoRunnerManifest` em pacotes de produção.

- **Agente remoto e Control Plane sem bloqueios (`#38` / `PRs #43` e `#44`)**: dispatcher sob demanda no servidor WebSocket da Vercel (`ensureCommandDispatcher`), redespacho a cada heartbeat e fechamento gracioso do socket aos `270 s` antes do `maxDuration` de `300 s`; execução em background via Runspaces para comandos de job com cache em memória (TTL `60 s`), compactação e skip por SHA-256 no `command-cache.json`, e fallback de resolução de `jobName` em `Resolve-AgentNativeJobId`.
- **Descoberta rápida e Manager responsivo**: fast-path de descoberta (`Get-SqlBackupAndFTPServiceFast` via `HKLM\SYSTEM\CurrentControlSet\Services` e validação de reparse point) e carregamento assíncrono em **Instalar automação** (`-Quick` + Runspace + `Timer`) evitando congelamentos da interface WinForms, além da correção de StrictMode 2.0 em `Test-AutoRunnerInstallation` e no timer de atualização.
- **Execuções, logs sob demanda e exclusão seletiva (`PRs #44` e `#45`)**: endpoint `GET /api/v1/executions/:executionId/log` sob demanda com `redactText`, endpoint `POST /api/v1/executions/delete` com escopo de organização para remoção em lote exclusiva de logs remotos (`source='remote'`), filtros em cascata (**Organização**, **Cliente**, **Status**), resumo conciso por job em **Visão geral**, **Execuções** e **Máquinas → Logs**, e modal estruturado em **Ver log** sem alterar o histórico nativo local do SQLBackupAndFTP.
- **Gestão remota de jobs, auto-update silencioso e hardening (`3.5.0`–`3.5.1`)**: criação/edição inteligente de jobs (`getJobEnvironment`, `testJobConnection`), exclusão/bloqueio de jobs `Restore` (`409 JOB_UNAVAILABLE`), leitura segura de `routines.db` / `--import-job` / `--delete-job`, auto-update silencioso a cada 2–6 horas validado via `SHA256SUMS.txt`, download dinâmico em `/download/windows` e blindagem de REST, GraphQL, webhooks `v2.` e CSP.

## O que é a 3.0

A versão Windows usa o endereço fixo [Central AutoRunner](https://autorunner-sql.vercel.app). Gere o token em **Matrículas** e cole-o em **Conectar à Central** no cliente.

Depois da matrícula, **Detalhes de ambiente** mostra a organização e o cliente vinculados. Em **Máquinas**, acompanhe se o agente está online, quando fez o último contato e quais jobs o SQLBackupAndFTP publicou no inventário. O painel permite atualizar o inventário, disparar um job existente quando o agente está online e editar o nome ou o host cadastrado.

A linha 3 transforma o AutoRunner em duas partes complementares:

1. **AutoRunner Windows + Remote Agent**: continua executando a automação local após boot e, opcionalmente, abre conexão outbound HTTPS/WSS para a central. Nenhuma porta precisa ser exposta na máquina do cliente.
2. **AutoRunner Control Plane**: painel central, REST, GraphQL, webhooks e WebSocket, publicados em um projeto da Vercel. O Compose é usado no deploy independente.

Arquitetura:

```text
Operador / AlphaExpress
        |
      Caddy
   /     |      \
MS-A    MS-B    MS-C
REST   GraphQL   WSS
   \      |      /
      PostgreSQL
          |
       Internet
          |
 AutoRunner Agent -> SQLBackupAndFTP
```

PostgreSQL é a fonte de verdade de comandos, inventário, auditoria e outbox. A entrega ao agente é assíncrona e tolera reconexão.

## Artefatos 3.8.0

- `SQLBackupAndFTP-AutoRunner-Setup-v3.8.0.exe` para instalação, atualização e reparo no Windows x64.
- `SQLBackupAndFTP-AutoRunner-v3.8.0-x64.msi` para implantação corporativa (`msiexec /i arquivo.msi /qn`).
- `SQLBackupAndFTP-AutoRunner-v3.8.0-Portable.zip` para uso portátil.
- `SQLBackupAndFTP-AutoRunner-v3.8.0-Source.zip` com o código-fonte empacotado (incluindo `deploy/docker` e `deploy/windows` para deploy independente com Docker).
- `SQLBackupAndFTP-AutoRunner-v3.8.0-ControlPlane.zip` com o pacote pronto de deploy do Control Plane e da Central Web.
- `RELEASE-MANIFEST.json`, `SHA256SUMS.txt` e arquivos `*.sha256.txt` para conferir a integridade dos binários antes de executá-los.

## Control Plane

### MS-A: REST / OpenAPI / Better Auth

Responsável por autenticação, RBAC, organizações, clientes, máquinas, matrícula, inventário, comandos, execuções, webhooks, chaves de API e tokens de tempo real. O contrato OpenAPI está em `/docs/json` e a referência Scalar em `/documentacaoapi`.

### MS-B: GraphQL / Webhooks

Read model flexível para fleet/jobs/execuções/comandos/auditoria, subscriptions SSE e entrega de webhooks HMAC com retries, dead-letter e proteção SSRF.

### MS-C: WebSocket

Gateway realtime. Agentes abrem conexão WSS de saída. Comandos duráveis podem ser redespachados, enquanto o agente mantém dedupe local para não repetir uma execução já aceita/concluída.

## Aplicativo central

O painel web está em `apps/central-web`. É servido pela Vercel em produção e pelo Caddy no deploy com Docker.

- **Clientes, Máquinas e Execuções** têm busca e ordenação pelos cabeçalhos das tabelas. O painel também tem modo escuro e atualizações em tempo real.
- **Organizações, Clientes e Máquinas** podem ser editados ou excluídos conforme as permissões da conta. A Central bloqueia a exclusão de organizações com clientes e de clientes com máquinas. A exclusão de uma máquina revoga seu agente e remove o inventário e o histórico associados.
- **Integrações** permite renomear, renovar e remover webhooks e chaves de API, além de revogar chaves. A renovação troca o segredo. O painel exibe o novo valor uma vez.

Consulte a [documentação da API em Scalar](https://autorunner-sql.vercel.app/documentacaoapi) e o [guia de integrações e webhooks](https://autorunner-sql.vercel.app/documentacaowebhooks) para exemplos de autenticação, verificação de assinatura HMAC e tratamento de entregas repetidas.

## SQLBackupAndFTP

A detecção local continua dinâmica por Registro 32/64, serviço, processo, App Paths, atalhos, caminhos conhecidos, busca limitada em volumes fixos e seleção manual. O AutoRunner pode ser instalado antes do SQLBackupAndFTP e oferece link oficial de download mediante confirmação.

A versão 3.5 passa a suportar, além da execução remota de **jobs existentes**, a leitura sanitizada, criação, edição e exclusão de jobs e a consulta de logs por job via CLI oficial do produto (`SqlBak.Job.Cli.exe` com `--export-job`, `--import-job` e `--delete-job`) e leitura read-only controlada, mantendo proibida qualquer escrita direta em `context.db` ou `routines.db`.

### Configuração local simples por padrão

A tela de automação mostra por padrão a seleção dos jobs e a situação de cada item. Tipo de backup, retentativas, esperas, reinícios e política de logs ficam em **Usar configurações avançadas**. No modo simples, o AutoRunner executa os jobs a cada inicialização do Windows, sem retentativas automáticas e com o tipo `Default` da CLI.

## Política de permissões do Windows

> [!WARNING]
> A política do produto concede **Controle Total** na instalação e nos dados operacionais a grupos locais amplos, incluindo **Todos**. Como a tarefa agendada pode rodar como SYSTEM, isso reduz o isolamento do Windows. Consulte a [política de ACL](docs/3.0.0-RC/adr/ADR-003-ACL-FULL-CONTROL.md) ao decidir onde instalar o aplicativo.

Diretórios **transitórios de bootstrap/manutenção elevada** continuam restritos a SYSTEM/Administradores, pois são fronteiras de elevação e não recursos permanentes do produto.

## Central de produção na Vercel

O mesmo projeto serve painel, API REST, GraphQL e WebSocket em `autorunner-sql.vercel.app` (Node.js 24 LTS).
As funções usam o PostgreSQL gerenciado pela Neon. Vincule o banco a Production para
fornecer `DATABASE_URL` e `DATABASE_URL_UNPOOLED`.
O build de produção aplica as migrações. Na configuração inicial, o build cria o primeiro
administrador com `BOOTSTRAP_ADMIN_EMAIL` e `BOOTSTRAP_ADMIN_PASSWORD`. Remova essas duas
variáveis de bootstrap após verificar o login.

## Subir a central com Docker

Na VM Windows com Docker Desktop/WSL2:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\deploy\windows\Test-ControlPlanePrerequisites.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\deploy\windows\New-ControlPlaneEnv.ps1 -PublicBaseUrl 'http://IP_DA_VM'
notepad .\deploy\docker\.env
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\deploy\windows\Start-ControlPlane.ps1
```

Para HTTPS/WSS no deploy independente, configure DNS e use `https://host` em `PUBLIC_BASE_URL` e `wss://host/ws/agent` em `PUBLIC_WS_URL`. O instalador Windows distribuído aponta sempre para a Central de produção.

Guia completo: [`docs/3.0.0-RC/DEPLOY_WINDOWS_DOCKER.md`](docs/3.0.0-RC/DEPLOY_WINDOWS_DOCKER.md).

## Segurança do Control Plane

- somente Caddy publica portas do host;
- containers Node com filesystem read-only, `cap_drop: ALL` e `no-new-privileges`;
- PostgreSQL em named volume;
- sessões/API keys por Better Auth;
- RBAC e escopo por organização;
- enrollment temporário + segredo individual por agente;
- segredo do agente protegido por DPAPI `LocalMachine`;
- HTTPS/WSS obrigatório no cliente Windows;
- GraphQL com depth/field/body/rate limits e introspection desabilitada em produção;
- WebSocket com limite de payload, Origin para UI, rate limit e compressão desabilitada;
- webhooks HMAC, timeout, retries, dead-letter e defesa SSRF/DNS rebinding;
- auditoria e redaction;
- comandos com TTL, timeout, cancelamento e idempotência.

## Backup/restore da central

```powershell
.\deploy\windows\Backup-ControlPlane.ps1 -IncludeSecrets
.\deploy\windows\Restore-ControlPlane.ps1 -BackupDirectory C:\caminho\autorunner-control-plane_YYYYMMDD_HHMMSS
```

Guarde dumps e `.env` em armazenamento protegido e teste restore periodicamente.

## Build e QA

```bash
python build/Build-Native.py --root .
python tests/Static-QA.py
python tests/Deep-Review.py
python tests/Adversarial-Review.py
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
python tests/Behavioral-Model.py
python tests/State-Machine-Fuzz.py --iterations 100000 --seed 20260807
python build/Build-Release.py --root . --output dist
```

O gate nativo Windows continua em `scripts/Invoke-QA.ps1`. O ciclo do instalador é validado por `tests/Setup-Lifecycle-QA.ps1`, numa máquina descartável.

## Documentação 3.x

A arquitetura está descrita na [documentação de design](docs/3.0.0-RC/README.md). A proposta de migração para Rust (4.0 e 4.5) está em [`docs/4.x/`](docs/4.x/README.md). Consulte o [histórico de versões](CHANGELOG.md), os [roteiros de homologação Windows](docs/HOMOLOGACAO_3_5_0.md) e o [registro de releases](docs/RELEASES.md).

## Nota sobre 2.3.5 RC

A 2.3.5 RC introduziu correções de ícones/taskbar, DPI/layout, updater, uninstall e detecção, mas permanece candidata até passar por homologação real. Os gates da 3.0 preservam esses comportamentos e acrescentam a nova arquitetura remota.

## Licença

Software proprietário de **Guilherme Gonçalves Dalanhol** (dono, administrador e desenvolvedor). A Alpha Software é cliente licenciada. Uso e distribuição só com autorização do titular. Consulte `LICENSE`, `SECURITY.md` e `SUPPORT.md`.

Os nomes técnicos `Alpha Software` que ainda aparecem na pasta de instalação, no registro do Windows e no Agendador de Tarefas são identificadores legados mantidos por compatibilidade com as instalações e matrículas existentes; não indicam titularidade.


> **Limite operacional:** Código zero da CLI não comprova que o backup foi criado, enviado ou restaurável.
