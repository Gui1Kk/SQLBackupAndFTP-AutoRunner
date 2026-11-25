# SQLBackupAndFTP AutoRunner

<p align="center"><img src="assets/AutoRunner.png" width="96" alt="SQLBackupAndFTP AutoRunner"></p>
<p align="center"><strong>Automação local de backups + Control Plane para observabilidade e execução remota de jobs do SQLBackupAndFTP.</strong></p>
<p align="center">
  <img alt="Windows Agent" src="https://img.shields.io/badge/Agent-Windows%20x64-0078D4">
  <img alt="Control Plane" src="https://img.shields.io/badge/Control%20Plane-Docker-2496ED">
  <img alt="Node" src="https://img.shields.io/badge/Node-24%20LTS-339933">
  <img alt="Version" src="https://img.shields.io/badge/version-3.0.1-1F6FEB">
</p>

> [!IMPORTANT]
> **3.0.1 é a linha Stable.** Ela incorpora as correções encontradas na homologação real da 3.0.0-RC. Os gates automatizados continuam obrigatórios e cada ambiente deve validar instalação, boot, backup e restauração reais antes de uso crítico.

## O que é a 3.0

A versão Windows usa o endereço fixo [Central AutoRunner](https://alpha-autorunner.vercel.app). Gere o token em **Matrículas** e cole-o em **Conectar à Central** no cliente.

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

## Artefatos 3.0.1

- `SQLBackupAndFTP-AutoRunner-Setup-v3.0.1.exe`: instalação/update/reparo do aplicativo Windows.
- `SQLBackupAndFTP-AutoRunner-v3.0.1-Portable.zip`: execução portátil.
- `SQLBackupAndFTP-AutoRunner-v3.0.1-Source.zip`: fonte auditável completa.
- `SQLBackupAndFTP-AutoRunner-v3.0.1-ControlPlane.zip`: pacote focado no deploy Docker da central.
- `SQLBackupAndFTP-AutoRunner-v3.0.1-QA-Evidence.zip`: relatórios e evidências automatizadas.

## Control Plane

### MS-A: REST / OpenAPI / Better Auth

Responsável por autenticação, RBAC, organizações, clientes, máquinas, enrollment, inventário, comandos, execuções, webhooks, API keys e tokens de realtime. Swagger/OpenAPI fica em `/docs`.

### MS-B: GraphQL / Webhooks

Read model flexível para fleet/jobs/execuções/comandos/auditoria, subscriptions SSE e entrega de webhooks HMAC com retries, dead-letter e proteção SSRF.

### MS-C: WebSocket

Gateway realtime. Agentes abrem conexão WSS de saída. Comandos duráveis podem ser redespachados, enquanto o agente mantém dedupe local para não repetir uma execução já aceita/concluída.

## Aplicativo central

O dashboard web está em `apps/central-web`. É servido pela Vercel em produção e pelo Caddy no deploy com Docker. Inclui login, resumo da frota, organizações, clientes, máquinas, jobs, execução remota, histórico, matrícula, webhooks, chaves de API e atualizações em tempo real.

## SQLBackupAndFTP

A detecção local continua dinâmica por Registro 32/64, serviço, processo, App Paths, atalhos, caminhos conhecidos, busca limitada em volumes fixos e seleção manual. O AutoRunner pode ser instalado antes do SQLBackupAndFTP e oferece link oficial de download mediante confirmação.

A 3.0 executa remotamente **jobs existentes** usando a CLI suportada pelo produto. Criar/editar/excluir job permanece capability-gated e não é simulado alterando `context.db` diretamente.

### Configuração local simples por padrão

A tela de automação da 3.0.1 mostra por padrão apenas a seleção dos jobs e a situação de cada item. Tipo de backup, retentativas, esperas, reinícios e política de logs ficam ocultos atrás de **Usar configurações avançadas**. No modo simples o AutoRunner executa os jobs em cada boot, sem retentativas automáticas, usando o tipo `Default` da CLI e parâmetros internos seguros sem exigir conhecimento técnico do operador.

## ACL 3.0.1

> [!WARNING]
> Por decisão explícita de produto, a 3.0.1 mantém **FullControl** na árvore instalada e nos dados operacionais para SYSTEM, Administradores, proprietário/instalador, Users, Authenticated Users, Everyone/Todos, ALL APPLICATION PACKAGES, ALL RESTRICTED APPLICATION PACKAGES, CREATOR OWNER e OWNER RIGHTS. `CREATOR OWNER` é aplicado como ACE inherit-only na raiz, conforme a semântica do Windows, e não é exigido como SID efetivo em cada arquivo filho. Isso reduz isolamento local e aumenta o impacto de um processo local comprometido, especialmente porque componentes podem executar como SYSTEM. O requisito e o risco aceito estão em `docs/3.0.0-RC/adr/ADR-003-ACL-FULL-CONTROL.md`.

Diretórios **transitórios de bootstrap/manutenção elevada** continuam restritos a SYSTEM/Administradores, pois são fronteiras de elevação e não recursos permanentes do produto.

## Central de produção na Vercel

O mesmo projeto serve painel, API REST, GraphQL e WebSocket em `alpha-autorunner.vercel.app`.
As funções usam o PostgreSQL gerenciado pela Neon. Vincule o banco a Production para
fornecer `DATABASE_URL` e `DATABASE_URL_UNPOOLED`. Configure `NODE_OPTIONS` como
`--experimental-require-module` para a compatibilidade do Swagger UI com as dependências ESM.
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
python tests/V230-Regression-QA.py
python tests/V235-Regression-QA.py
python tests/V300-Regression-QA.py
python tests/V301-Regression-QA.py
python tests/ControlPlane-Syntax-QA.py
python tests/ControlPlane-Contract-QA.py
python tests/Behavioral-Model.py
python tests/Upgrade-Transaction-Model.py
python tests/State-Machine-Fuzz.py --iterations 100000 --seed 20260807
python build/Build-Release.py --root . --output dist
```

O gate nativo Windows continua em `scripts/Invoke-QA.ps1`.

## Documentação 3.x

A arquitetura nasceu na documentação de design [`docs/3.0.0-RC/README.md`](docs/3.0.0-RC/README.md). Para a Stable atual use [`docs/HOMOLOGACAO_3_0_1.md`](docs/HOMOLOGACAO_3_0_1.md) e [`docs/NOTAS_DA_VERSAO.md`](docs/NOTAS_DA_VERSAO.md).

## Nota sobre 2.3.5 RC

A 2.3.5 RC introduziu correções de ícones/taskbar, DPI/layout, updater, uninstall e detecção, mas permanece candidata até passar por homologação real. Os gates da 3.0 preservam esses comportamentos e acrescentam a nova arquitetura remota.

## Licença

Uso interno e distribuição autorizada pela Alpha Software. Consulte `LICENSE`, `SECURITY.md` e `SUPPORT.md`.


> **Limite operacional:** Código zero da CLI não comprova que o backup foi criado, enviado ou restaurável.
