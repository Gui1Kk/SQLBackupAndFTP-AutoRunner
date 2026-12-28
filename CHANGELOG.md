# Changelog

## 3.8.0

- Novo instalador em **Inno Setup 6**: licença, pasta, opções, instalar e concluir, em português. O instalador não executa mais PowerShell; as tarefas são registradas pela API do Agendador do Windows.
- A atualização a partir da 3.x é automática e mantém a pasta, as configurações e a matrícula do agente. As entradas antigas em **Aplicativos instalados** são removidas e fica só a nova.
- O **pacote MSI** volta a ser publicado para implantação corporativa. O EXE e o MSI não podem ser instalados juntos: cada um avisa quando encontra o outro.
- Desinstalar mantém configurações e logs em `C:\ProgramData\SQLBackupAndFTPAuto`. Para apagar tudo, confirme na pergunta do desinstalador ou use `/purgedata`.
- O runtime da automação em `ProgramData` é alinhado à versão nova pela tarefa **AutoUpdate**, logo após a atualização, com o mesmo rollback do reparo.
- Parâmetros: `/SILENT`, `/VERYSILENT`, `/update`, `/nolaunch`, `/repair`, `/uninstall`, `/purgedata` e `/LOG=arquivo`.

## 3.7.0

- Executáveis nativos com o CRT padrão, `/GS`, Control Flow Guard e *load config*, sem `-WindowStyle Hidden` na linha de comando e com pasta temporária sem prefixo de ponto. O objetivo é reduzir falsos positivos de antivírus; o diagnóstico está em `docs/DIAGNOSTICO_ANTIVIRUS.md`.
- A restrição de carregamento de DLLs à pasta do sistema, antes ignorada pelo linker, passa a valer.
- Uma única entrada em **Aplicativos instalados** e no **Painel de Controle**: a chave `SQLBackupAndFTPAuto`, deixada pelo pacote portátil, é removida quando o aplicativo está instalado.
- Desinstalação silenciosa correta (`QuietUninstallString`) para quem usa somente o pacote portátil.
- `Sign-Release.ps1` pode assinar os arquivos internos antes de montar o pacote. A release continua sem assinatura.
- Dependências: `semver`, `minimatch` e `brace-expansion` atualizadas (`PR #79`).

## 3.6.2

Hotfix de conectividade: a Central mudou de `alpha-autorunner.vercel.app` para `autorunner-sql.vercel.app`, e o cliente Windows tinha o endereço antigo fixo no código.

- `Get-AutoRunnerControlPlaneUrl` (`modules/AutoRunner.Core.psm1`) aponta para o domínio atual.
- `Resolve-AutoRunnerControlPlaneUrl`: matrículas feitas até a 3.6.1 continuam válidas. A identidade, a chave e a máquina são as mesmas; não é preciso gerar outro token.
- Control Plane: variáveis de produção que ainda citam o domínio antigo são resolvidas para o atual, e o antigo deixa de ser origem confiável (`PR #80`).
- Segurança: `ws` 8.23.4, `cross-spawn` 7.1.2 e `minimatch` 11.0.21 (`PR #76`).

## 3.6.1

Hotfix de segurança de caminho para scripts internos em subpastas sob a política ADR-003 (`FullControl`):

- `Test-AutoRunnerExecutionPathSecurity` (`modules/AutoRunner.Core.psm1`): adicionado o parâmetro opcional `[string]$ProductRootPath`, permitindo validar conformidade ADR-003 a partir da raiz do produto (`Test-AutoRunnerProductFullControlAcl -Path $policyRoot`) e iniciar a auditoria estrita de ancestrais em `Split-Path -Parent $policyRoot` quando o executável/script reside em subpasta do produto (ex.: `scripts\`). Executáveis fora de `$ProductRootPath` ou caminhos com reparse point continuam bloqueados; chamadas de binários de terceiros (`SqlBak.Job.Cli.exe`, `System.Data.SQLite.dll`) permanecem inalteradas.
- `AutoRunner.RemoteAgent` (`agent/remote-control/AutoRunner.RemoteAgent.psm1`): as 4 validações internas de scripts do próprio AutoRunner em `Start-AsyncAutomationCommandTask` (`configureAutomation`, `repairAutomation`, `removeAutomation`) e `Start-AgentDetachedSelfUpdate` (`Update-AutoRunner.ps1`) passam `-AllowProductFullControlPolicy -ProductRootPath`, corrigindo o erro `SECURITY_ERROR` / `UPDATER_SECURITY_ERROR` ao executar automação remota ou atualização autônoma.
- `tests/V301-Regression-QA.py`: adicionada asserção de regressão cobrindo `$ProductRootPath`, `Split-Path -Parent $policyRoot` e os 4 pontos de chamada no Remote Agent.

## 3.6.0

Gestão remota completa da automação no boot, download de diagnósticos `.zip`, gerenciador de logs locais (`#47`, `PR #65`), correções de OneDrive/upgrade in-place, animações (`#50`) e Central de Contas/Admin (`#51`):

### Windows / Core, Updater & Setup
- `Export-AutoRunnerDiagnostics` (`modules/AutoRunner.Core.psm1`): adicionado `-AllowCloudFilesReparsePoint` também na validação final do destino (linha 3454), liberando Desktop sincronizado no OneDrive (`0x9000001A`) sem abrir mão do bloqueio estrito contra junctions e links simbólicos.
- Upgrade in-place transacional (`Setup-Wizard.ps1`, `Update-AutoRunner.ps1`, `Manager.ps1`, `AutoRunner.Core.psm1`, `AutoRunner.RemoteAgent.psm1`): `-WorkingDirectory` das tarefas agendadas e updater movido para `System32`/`$env:ProgramFiles`, lançamento destacado no fluxo interativo e silencioso do updater, suspensão preventiva das tarefas `Remote Agent` e `AutoUpdate`, encerramento em árvore no `Stop-ApplicationProcessesUnderPath`, captura explícita de exceções em `-Silent` com log `WORKER_EXIT`/`WORKER_FATAL`, e fallback transacional `Sync-ApplicationDirectoryInPlace` preservando `HKLM\...\RemoteAgent`, `ProgramData` e configurações.

### Remote Agent, Control Plane & Central Web (`#47`)
- **Automação remota no boot**: novas capabilities (`automationManage`, `diagnosticsDownload`, `localLogs`); publicação de `metadata.automation` no inventário e GraphQL (`Machine.metadata`); execução assíncrona como `SYSTEM` de `configureAutomation`, `repairAutomation`, `removeAutomation` e `validateAutomation` (bloqueando `Restore`); endpoints `POST /api/v1/machines/:machineId/automation/(configure|repair|remove|validate)` e configurador completo na aba **Máquinas**.
- **Diagnóstico remoto (.zip)**: `Start-AsyncDiagnosticsTask` envia pacote `.zip` em base64 respeitando o limite WS de 1 MiB (compactando logs longos automaticamente se necessário), armazenado em `ar_diagnostics.payload` e servido autenticado em `GET /api/v1/commands/:commandId/diagnostic-download`.
- **Gerenciador de logs locais**: comandos `listLocalLogs`, `readLocalLogs` e `deleteLocalLogs` sobre `C:\ProgramData\SQLBackupAndFTPAuto\logs` (incluindo `logs\jobs\`) com validação anti-traversal/anti-reparse (`Resolve-AgentLocalLogPath`), rotas `/api/v1/machines/:machineId/local-logs/(list|read|delete)` e seleção múltipla para download/exclusão na Central Web (`?v=central-web-15`).

### Central Web: animações e tela de acesso (#50, PR #54)
- Animações curtas (120–220 ms) em botões, campos, navegação, views, abas, cards, toasts e modais (entrada, saída e troca de conteúdo), spinner em ações assíncronas e destaque das linhas que mudam em tempo real. `prefers-reduced-motion` desliga tudo.
- Tela de acesso com gradientes em camadas, grade em CSS, lista de recursos e prévia decorativa da frota, responsiva e sem estilo ou script inline.

### Central de Contas (#51)
- Cadastro público opcional (`ALLOW_PUBLIC_SIGNUP=true`) com escolha de conta Pessoal (PF) ou Empresarial (PJ). A conta nasce sem acesso a dados até um administrador vinculá-la a uma organização.
- **Minha conta** (clique no nome no topo): perfil PF (nome, CPF, telefone, cargo) ou PJ (razão social, nome fantasia, CNPJ inclusive alfanumérico, e-mails financeiro/técnico, endereço, UF, telefone, organização vinculada), foto de perfil, troca de senha e sessões ativas com encerramento individual ou em massa.
- Foto de perfil: PNG, JPEG ou WebP até 512 KB e 4096 px; assinatura conferida com o tipo declarado, metadados (EXIF/XMP/texto) e bytes após o fim da imagem removidos, SVG recusado; servida autenticada com `nosniff` e CSP `sandbox`.
- Novas rotas `/api/v1/account*` e `/api/v1/auth/options`; migration `004_account_center` (aplicada automaticamente no deploy de produção da Vercel e no Docker).
- `?v=central-web-10`.

### Correções: documentação da API e Integrações
- A documentação da API voltava a carregar para sempre: `docs-theme.js` e `scalar-init.js` declaravam `let theme` no mesmo escopo global, e o navegador abortava o segundo script. Os dois agora ficam em blocos próprios, com teste de regressão.
- A página da documentação da API fica sempre no tema escuro (cabeçalho e Scalar).
- Integrações: "Guia de webhooks" foi para o painel de Webhooks e "Documentação da API" para o de Chaves de API, como botões com ícone; espaço entre o seletor de organização e a lista de chaves; títulos de painel não quebram mais. `?v=central-web-19`.

### Central Web: abertura instantânea, tema e ícones
- **Service worker** (`sw.js`) grava o site inteiro (página, `app.js`, `app.css`, tema e logo) no primeiro acesso; as visitas seguintes abrem do cache, e a página é atualizada em segundo plano. API, GraphQL, downloads e WebSocket nunca são cacheados. Depois de um deploy, a nova versão assume e a página recarrega uma vez (se nenhuma janela estiver aberta).
- **Sem piscar a tela de login:** um navegador que já estava logado abre direto no painel enquanto a sessão é confirmada. O último painel (por usuário, até 7 dias) aparece na hora e é atualizado em seguida; a última tela visitada é lembrada. Sair apaga esses dados do navegador.
- **Ícones no topo:** sol/lua no lugar de "Modo claro/escuro", com animação ao clicar e ao passar o mouse, e troca de tema suave (≈280 ms); seta circular no lugar de "Atualizar painel", que ensaia um giro ao passar o mouse.
- **Modo claro é o padrão**; a última escolha fica salva no navegador. `?v=central-web-18`.

### Senha mínima de 6 caracteres
- A exigência mínima de senha caiu de 12 para 6 caracteres (Better Auth, criação de usuários, troca de senha e telas). `?v=central-web-17`.

### Empresas, organizações e usuários
- Novo nível **Empresa** (cliente da plataforma) acima das organizações: Empresa → Organizações (filiais/agrupamentos) → Clientes → Máquinas. Cada usuário pertence a uma empresa e vê todas as organizações dela.
- O dono da plataforma não pertence a nenhuma empresa: os painéis dele ficam vazios. Em **Administrador → Empresas** ele cria empresas (com o primeiro Administrador), define a data de acesso e inativa empresas.
- Menu **Usuários** para o dono (todas as empresas, com seletor) e para o **Administrador** da empresa (só a própria). Papéis: Administrador, Operador, Somente leitura e Auditor. O Administrador não muda o próprio papel nem se inativa.
- A data de acesso passou a ser **por empresa**: venceu ou foi inativada, todos os usuários e chaves de API dela param. A inativação individual de usuário continua.
- Organizações são criadas e editadas pelo Administrador da empresa. Saiu o campo "Organização vinculada" do perfil (Minha conta), que agora mostra a empresa, o papel e a data de acesso.
- Migration `007_companies`: cria a empresa **Alpha Software** (acesso até 26/11/2027) com todas as organizações existentes e coloca nela os usuários atuais; a conta que tinha o antigo `platform_owner` vira Administrador.
- Rotas novas: `/api/v1/admin/companies*` e `/api/v1/users*` (substituem `/api/v1/admin/users*`). `?v=central-web-16`.

### Segurança: administrador único fixado no código
- O papel de administrador da plataforma (`platform_owner`) passa a valer **somente** para a conta do dono, fixada em `services/shared/src/platform-owner.ts` pelo SHA-256 do e-mail. Linhas em `ar_user_roles`, chaves de API e ações do painel não concedem mais esse papel a nenhuma outra conta. Antes, a conta criada pelo bootstrap e usada pela Alpha via o painel Administrador e os dados de todas as organizações.
- O e-mail do dono é reservado (não pode ser usado por outra conta) e imutável pelo painel. A conta do dono não pode ser inativada nem expirar.
- Migration `006_pin_platform_owner` desativa no banco o `platform_owner` das outras contas.

### Administração da plataforma (ajuste do #51)
- Cadastro público continua desligado. Em **Criar conta**, a tela de login mostra **Fale com o administrador**, com o QR Code e o botão do WhatsApp do dono (link `wa.me/qr`, sem expor o número no código). O mesmo contato vale para renovar o acesso e redefinir a senha.
- Botão **Administrador** no topo (somente `platform_owner`): lista de usuários com busca e filtro por situação (ativos, expiram em 7 dias, expirados, inativos); criação de contas PF/PJ com senha inicial gerada, organização e papel; edição; **Inativar/Reativar**; data **Acesso liberado até** com atalhos +30 dias, +1 ano e sem limite; redefinição de senha.
- Login recusado (`ACCOUNT_INACTIVE` / `ACCOUNT_EXPIRED`) quando a conta está inativa ou a data passou. Sessões abertas caem na próxima requisição (REST, GraphQL e tempo real). O administrador da plataforma nunca é bloqueado.
- Novas rotas `/api/v1/admin/users*`; migration `005_platform_admin`; **Minha conta** mostra "Acesso até".
- `?v=central-web-14`.

## 3.5.4

Correções no Remote Agent, geração `.jobx`, exportação de diagnóstico no OneDrive, fluxo de atualização e UX da Central Web (`PR #52`):

### Remote Agent & Core Windows
- Corrigida falha `$script:JobsCache` em comandos remotos assíncronos (`Start-AsyncJobCommandTask` em `agent/remote-control/AutoRunner.RemoteAgent.psm1`), usando helpers exportados (`Set-AgentDiscoveryCacheState` / `Get-AgentDiscoveryCacheState`) dentro do módulo importado no Runspace.
- `ConvertTo-SqlBakImportDocument` e `Test-SqlBakDatabaseConnection` (`modules/AutoRunner.Core.psm1`) normalizam `/` → `\` em instâncias SQL Server, preservam arrays JSON de 1 item (`weekdays`, `databases`, `excludeDatabases`, `folderBackup`), preenchem padrões nativos `mssql` e mantêm exclusividade entre "Todos os bancos" e lista explícita.
- `Export-AutoRunnerDiagnostics` (`modules/AutoRunner.Core.psm1`) passa a aceitar exclusivamente reparse points Microsoft Cloud Files (`0x9000001A`) no diretório de destino (Desktop sincronizado no OneDrive) via `-AllowCloudFilesReparsePoint`, mantendo rejeição estrita a junctions (`0xA0000003`), links simbólicos (`0xA000000C`) e à árvore `SupportDir`.
- `ConvertTo-AutoRunnerReleaseDescriptor` (`modules/AutoRunner.Core.psm1`) aceita `[AllowEmptyString()]` evitando falhas no `Check-Updates.ps1` quando a tag em cache está vazia.
- Fluxo de atualização (`Manager.ps1`, `Update-AutoRunner.ps1`, `Setup-Wizard.ps1`): execução oculta (`-WindowStyle Hidden`), passagem de `/update` no fluxo interativo, validação da gravação de `VERSION` no destino após promoção e proteção contra falso positivo de PID anterior na reabertura.

### Central Web
- Conversão UTC ↔ horário local em `schedule.startAt` (`utcIsoToLocalInput` / `localInputToUtcIso`), normalização `/` → `\` na instância e exclusividade entre "Todos os bancos" e seleção específica no editor de jobs.
- Botão **Selecionar** com ocultação da coluna **Ações** e exclusão em lote em **Máquinas** e **Clientes** (preservando bloqueio de clientes com máquinas vinculadas).
- Fechamento de modal ao clicar no backdrop restrito a **2 cliques** iniciados fora do cartão (`?v=central-web-8`).

## 3.5.3

Hotfix crítico preservando a conexão do Remote Agent entre atualizações e destravando **Instalar automação** em pacotes de produção (`PR #48`):

### Windows / Instalador & Remote Agent
- Corrigidas chamadas `New-Item -Path ... -Force` sem `Test-Path` em `Write-ApplicationRegistry` (`scripts/Setup-Wizard.ps1`), `Set-AutoRunnerUserSettings` e `Register-AutoRunnerUninstallEntry` (`modules/AutoRunner.Core.psm1`), que recriavam a chave pai no Registro e apagavam a subchave `RemoteAgent` (`AgentId` + `SecretProtected` DPAPI) durante upgrades.
- Estendido o reparo/reinício automático da tarefa `\Alpha Software\SQLBackupAndFTP AutoRunner Remote Agent` em `Install-Application` (`scripts/Setup-Wizard.ps1`) para todo upgrade/reparo (não apenas auto-update), além de parada preventiva antes de mover a pasta em `Move-ApplicationDirectoryForUpgrade`.
- `Install-RemoteAgentTask` (`agent/remote-control/AutoRunner.RemoteAgent.psm1`) agora valida `Get-RemoteAgentIdentity` antes de registrar e verifica se a tarefa permaneceu em execução; `Start-RemoteAgentLoop` grava erro explícito em `agent.log` quando a identidade estiver ausente.
- `scripts/Manager.ps1` detecta divergência entre `agent.json` e a identidade `HKLM` quando elevado e dispara reparo silencioso em segundo plano na abertura quando o agente matriculado estiver parado.
- Removido `scripts/Invoke-QA.ps1` dos caminhos obrigatórios de `Test-AutoRunnerManifest` (`modules/AutoRunner.Core.psm1`), corrigindo a falha código `1` (`Arquivo crítico não declarado no manifesto`) em **Instalar automação** nos pacotes de produção.

### QA & CI
- Novas asserções estáticas em `tests/V301-Regression-QA.py` e novo caso integrado `Manifesto de produção aceita ausência de Invoke-QA.ps1` em `scripts/Invoke-QA.ps1` (`33 PASS / 0 FAIL / 0 SKIP`).

## 3.5.2

Entrega das correções da issue `#38` (`PRs #43` e `#44`), melhorias de UX/limpeza de execuções na Central Web (`PR #45`) e ativação do gate `PSScriptAnalyzer` no QA Windows:

### Windows / Instalador
- Corrigido `PropertyNotFound` sob `Set-StrictMode -Version 2.0` em `Test-AutoRunnerInstallation` (`modules/AutoRunner.Core.psm1`) quando não há jobs duplicados (causa do erro código `1` ao instalar automação).
- Otimizada a descoberta local (`Find-SqlBackupAndFTPInstallations` e `Get-SqlBackupAndFTPServiceFast`) acessando `HKLM\SYSTEM\CurrentControlSet\Services` diretamente em duas passadas (chaves alvo `SqlBak|SQLBackupAndFTP|Pranas` antes do fallback) com verificação de reparse point antes de CIM/WMI.
- `scripts/Manager.ps1` usa `-Quick` na abertura de configuração e carrega `Get-SqlBakJobs` de forma não bloqueante em Runspace + `Timer` WinForms, além de preservar estado e evitar spam no `manager.log` no timer de atualização.

### Remote Agent
- Cache em memória (TTL `60 s`) para instalação, jobs e ambiente + prewarm assíncrono pós-`welcome`.
- Comandos de job (`getJobConfig`, `getJobEnvironment`, `testJobConnection`, `createJob`, `updateJob`, `deleteJob`, `getJobLogs`) executados em Runspaces assíncronos sem bloquear o loop de heartbeat/WebSocket, mantendo persistência AGT-13 antes do envio e invalidação em mutações.
- Compactação de registros entregues (`Optimize-AgentCacheRecord`), limite de 50 entradas concluídas, skip de gravação por hash SHA-256 e fallback por `jobName` com `JOB_NOT_FOUND` em `Resolve-AgentNativeJobId`.

### Control Plane (REST, GraphQL, Realtime e Contratos)
- Despacho ativo de comandos na Vercel (`ensureCommandDispatcher` no gateway WSS e redespacho a cada heartbeat) e fechamento gracioso de socket aos `270 s` (`1012 max-lifetime`) antes do `maxDuration` de `300 s`.
- `GET /api/v1/executions/:executionId/log` sob demanda com escopo de organização, UUID estrito e `redactText`; listagens e GraphQL `executions` passam a expor `completedAt`, `durationSeconds`, `errorCategory`, `clientId`, `organizationId` e `hasCliOutput` sem `cliOutput` inline.
- Novo endpoint `POST /api/v1/executions/delete` restrito a `executions:delete` (`support_admin`/chaves autorizadas) e `e.source = 'remote'` com auditoria em `ar_audit_events`; `contracts/openapi.yaml` e `contracts/schema.graphql` atualizados.

### Central Web
- Filtros em cascata em **Execuções** (`#executionOrgFilter`, `#executionClientFilter`, `#executionStatusFilter`), novas colunas **Organização**, **Cliente** e **Duração**, resumo conciso com ellipsis e modal **Ver log** com cabeçalho e linhas estruturadas por severidade.
- Resumo curto por job em **Visão geral → Falhas recentes**, **Execuções** e **Máquinas → Logs → Execuções remotas** (com **Ver log** e duração formatada), além de modo de seleção múltipla para exclusão exclusiva de execuções remotas em **Execuções** mantendo o histórico nativo do SQLBackupAndFTP intacto (`?v=central-web-7`).

### QA & CI
- `PSScriptAnalyzer 1.25.0` ativado em `scripts/Invoke-QA.ps1` (corrigido uso da variável automática `$error` na linha 55; 0 erros e 0 avisos de segurança/corretude).
- Cobertura ampliada em `tests/V301-Regression-QA.py` e `tests/control-plane.unit.test.mjs` (`17/17`).

## 3.5.1

Correção da descoberta real de jobs, exclusão/bloqueio de jobs `Restore` e experiência assistida de criação/edição de jobs pela Central Web:

### Windows / Instalador
- Corrigida falha de cast `PSObject` -> `String` em `Get-SqlBakJobsFromSqlite` (`modules/AutoRunner.Core.psm1`), adicionada leitura de `JobInfo` XML e mapeamento de `RawType = 3` para `Restore`.
- Corrigido o parser de `Get-SqlBakJobsFromCli` para interpretar linhas estruturadas `Job-Id`/`Job-Type`/`Job-Name`/`Job-Status` antes do filtro de cabeçalho, preservando espaços exatos nos nomes dos jobs e mantendo fallback de baixa confiança para saídas não estruturadas.
- Filtrados jobs `Restore` na tela **Instalar automação** (`scripts/Manager.ps1`), mantendo o bloqueio defensivo para qualquer outro job não-backup (`IsBackup -eq $false`).
- Adicionadas as funções `Get-LocalSqlServerInstances`, `Test-SqlBakDatabaseConnection` e `Get-SqlBakJobEnvironment` em `modules/AutoRunner.Core.psm1`, com herança local de segredos em `Save-SqlBakJobConfig`/`ConvertTo-SqlBakImportDocument`, arrays de bancos (`databases`/`excludeDatabases`), `dbTimeout` inteiro e enum `nativeBackupCompression`.

### Remote Agent
- Anunciadas as capacidades `jobEnvironment` e `jobTestConnection` em `Get-AgentCapabilities`.
- Excluídos jobs `Restore` de `Get-RemoteAgentInventory`, marcando outros não-backup com `metadata.selectable = false` e guardando `executeJob`, `updateJob`, `deleteJob` e `getJobConfig` contra `JOB_UNAVAILABLE`.
- Adicionados os comandos `command.getJobEnvironment` e `command.testJobConnection` com cache durável e redaction estrita de credenciais.

### Control Plane (REST, GraphQL e Contratos)
- Adicionados `getJobEnvironment` / `testJobConnection` ao protocolo e gateway WSS (`services/shared/src/agent-protocol.ts`, `services/ms-c-realtime/src/agent-gateway.ts`) e os endpoints `POST /api/v1/machines/:machineId/jobs/environment` e `/test-connection` em `services/ms-a-rest/src/routes.ts` com `contracts/openapi.yaml` e `contracts/schema.graphql` (`Job.metadata`) atualizados.
- Adicionado `assertJobAvailable` (`409 JOB_UNAVAILABLE`), filtro `<> 'restore'` em REST/GraphQL, validação `validateTestConnectionPayload` e normalização de `databases`/`dbTimeout`/`nativeBackupCompression` em `validateJobSpec`.

### Central Web
- Filtragem de jobs `Restore` e badge `Indisponível` com ações desabilitadas para jobs não-backup.
- Criação/edição inteligente de jobs (`apps/central-web/app.js`, `app.css`): seletor de instâncias SQL Server da máquina, botão **Testar conexão e listar bancos**, seletor interativo de bancos por checkbox, presets de destino por tipo (`folder`, `ftp`, nuvem) e pré-preenchimento a partir de jobs de backup existentes mantendo o agendamento desligado por padrão; cache-bust atualizado para `?v=central-web-4`.

## 3.5.0

Release **Stable** com gestão remota de jobs do SQLBackupAndFTP pela Central, auto-update silencioso autônomo e hardening completo de segurança, escalabilidade e QA:

### Windows / Instalador
- Adicionado ciclo autônomo e silencioso de atualização na inicialização do aplicativo e do agendador, com intervalo aleatório de 2 a 6 horas, ETag + validação de hash pelo `SHA256SUMS.txt` e aplicação transacional sem intervenção do usuário.
- Reforçados os executáveis nativos em C (`launcher`, `setup-base`, bridge MSI) com validação estrita de caminhos, tratamento de erro/UAC e empacotamento determinístico em `Build-Native.py` e `Build-Release.py`.
- Melhorias de responsividade da GUI WinForms, fluxo simplificado e diagnóstico de ambiente.
- Adicionadas funções seguras em `modules/AutoRunner.Core.psm1` para leitura read-only de `routines.db`/`context.db`, redaction de credenciais e invocação validada do `SqlBak.Job.Cli.exe` (`--export-job`, `--import-job`, `--delete-job`) sem escrita direta nos bancos do SQLBackupAndFTP.
- Corrigida conversão de máscara ACE em `Get-AutoRunnerUnsafeAclEntries` (`modules/AutoRunner.Core.psm1`) para evitar `OverflowException` em ACEs genéricas (`0x80000000`/`0xA0000000`) de `Program Files`, corrigido o desempacotamento de array JSON no `ConvertFrom-Json` em PowerShell 5.1 durante a descoberta de releases no GitHub (`AutoRunner.Core.psm1` e `AutoRunner.RemoteAgent.psm1`), e ajustado o build CRT-free em C (`g_probe` estático contra `__chkstk` e `/O1` preservando literais UTF-16LE).

### Remote Agent
- Novas capacidades anunciadas no handshake e suportadas pelo agente: `jobConfigRead`, `jobCreate`, `jobUpdate`, `jobDelete` e `jobLogs`, todas executadas com caminho validado (`Test-AutoRunnerExecutionPathSecurity`), guarda de concorrência, cache durável (`PendingDelivery`) e preservação/redaction de segredos.
- Auto-update autônomo no boot e a cada 2–6 horas via `RNGCryptoServiceProvider` com fallback de redirect `releases/latest` e disparo desacoplado por tarefa transitória `SYSTEM` quando ocioso.
- Correção do acionamento de `Update-AutoRunner.ps1` removendo flag inexistente (`-AutoApply`).

### Control Plane (REST, GraphQL, Webhooks, Realtime e Banco)
- **REST (`ms-a`)**: novos endpoints e contratos estritos para ler, criar, editar, excluir jobs e consultar logs remotos por máquina/job, com autenticação e `resolveOrganizationScope` obrigatórios antes de qualquer acesso ao banco e payloads de comando selados por AES-GCM.
- **Download dinâmico**: `/download/windows` redireciona (`302`) dinamicamente para o Setup mais recente no GitHub Releases com cache e ETag; `/api/v1/version` publica `latestInstallerVersion`.
- **GraphQL (`ms-b`)**: hardening de profundidade/campos/body/rate limit, teste de orçamento contra explosão de fragmentos, e hotfix em `services/shared/src/pagination.ts` + `resolvers.ts` para aceitar o formato `timestamptz::text` do PostgreSQL em cursores keyset (`CURSOR_INVALID`).
- **Webhooks & Realtime (`ms-b` / `ms-c`)**: criptografia de segredos `v2.` com HKDF + AES-GCM AAD mantendo leitura legada `v1.`, DNS pinning compatível com `{ all: true }` no Node 24, proteção SSRF IPv4/IPv6/NAT64, `perMessageDeflate: false` e rate limit no gateway WS.
- **Banco**: adicionada migration `003` (índices/hardening operacional e suporte às novas capacidades/auditoria).

### Central Web
- Novo módulo de gestão remota de jobs no painel (`apps/central-web`): criação, edição e exclusão de jobs no padrão de configuração do SQLBackupAndFTP e visualização separada de logs nativos por job.
- Link de download sempre apontando para `/download/windows` (última release automática).
- Hardening de CSP (`connect-src` restrito a `'self'` e `wss://alpha-autorunner.vercel.app`), headers de segurança na Vercel, acessibilidade e feedback de erros.

### Infraestrutura & Deploy
- Endurecimento da stack Docker/Caddy (`read_only`, `cap_drop: ALL`, `no-new-privileges`, limites de corpo no edge) e scripts operacionais Windows (`New-ControlPlaneEnv.ps1`, backup/restore).
- Atualização de `APPROVED_AGENT_VERSION`, tags de imagem (`3.5.0`), contrato `openapi.yaml` e `User-Agent` do entregador de webhooks para `3.5.0`.

### QA & CI
- `npm run typecheck` (`tsc -p tsconfig.json`) zerado (0 erros) e tornado bloqueante na pipeline e nos testes unitários.
- Nova suíte unitária Node (`tests/control-plane.unit.test.mjs`) cobrindo SSRF, criptografia v1/v2, cursores ISO e `timestamptz::text`, orçamento GraphQL, permissões de API key, resolver de download dinâmico e validação de spec de jobs.
- Suíte `V225-Regression-QA.py` alinhada ao carregamento em memória do logotipo e cobertura atualizada em `ControlPlane-Contract-QA.py`.

## 3.0.3

- Corrige a matrícula no Windows PowerShell 5.1 e exibe o motivo quando a conexão não pode ser concluída.
- Permite repetir uma matrícula após falha de rede, repara a tarefa do agente e reconecta automaticamente à Central.
- Exibe organização e cliente em **Detalhes de ambiente**. A Central mostra o último contato do agente e preserva as edições de nome e host após a sincronização.

## 3.0.2

- Exibe **Instalar automação** na janela principal, inclusive no tamanho mínimo, e corrige a desinstalação iniciada a partir da pasta instalada.
- Fixa a Central de produção no aplicativo Windows e estabiliza a leitura de mensagens na conexão WebSocket do agente.
- Corrige a atualização e a paginação do painel. Acrescenta busca, ordenação e modo escuro.
- Permite editar e excluir organizações, clientes e máquinas com verificações de dependência, confirmação e auditoria.
- Preenche códigos de clientes importados a partir do prefixo do nome e preserva códigos compartilhados por instalações distintas.
- Adiciona renovação de segredos HMAC, rotação e revogação de chaves de API, documentação Scalar e guia de integração.

## 3.0.1

Stable posterior à homologação real da 3.0.0-RC:

- corrige a aplicação/validação da política FullControl no staging e na árvore instalada;
- passa a aplicar SIDs numéricos pelo `icacls` com `*SID`, uma identidade por operação, e normaliza a herança dos filhos;
- trata `CREATOR OWNER` (`S-1-3-0`) como ACE `OI/CI/IO` de herança na raiz, em vez de exigir um SID efetivo impossível em cada arquivo;
- corrige `Os tipos de argumento não correspondem` ao remover construções `New-Object System.Collections.Generic.List<T>` do código PowerShell e usar construtores .NET/`ToArray()` seguros;
- corrige a descoberta SQLite afetada pelo mesmo defeito de binder, evitando fallback desnecessário para a listagem CLI de baixa confiança;
- reconstrói o layout principal com área de ações de altura estável e conteúdo rolável, evitando botões achatados ou invisíveis em DPI/redimensionamento;
- reconstrói a janela de configuração com DPI, scroll e altura mínima de conteúdo;
- simplifica a configuração: seleção de jobs é o fluxo padrão e opções técnicas só aparecem com **Usar configurações avançadas**;
- mantém uma confirmação agregada para jobs cuja classificação/agendamento não pôde ser confirmado;
- verifica que todos os parâmetros avançados expostos possuem caminho real no runner, tarefa agendada ou rotação de logs;
- adiciona `V301-Regression-QA.py` e amplia o QA integrado Windows para testar a ACL FullControl real;
- promove o canal para `Stable` e atualiza contratos, Control Plane, CI e nomes de artefato para `3.0.1`.

> A marca Stable não substitui validação do ambiente: antes de uso crítico, confirme instalação, reinicialização, execução do job, arquivo no destino e restauração real.

## 3.0.0-RC

- adiciona Control Plane com MS-A REST/OpenAPI/Better Auth, MS-B GraphQL/Webhooks e MS-C WebSocket;
- adiciona dashboard central web;
- transforma a instalação Windows em agente outbound-only opcional;
- adiciona enrollment, inventário, presença online/offline, comandos duráveis, execução remota de jobs existentes e diagnósticos;
- adiciona API keys por organização e webhooks HMAC;
- adiciona PostgreSQL como fonte de verdade, outbox transacional e LISTEN/NOTIFY para wake-up realtime;
- adiciona Docker Compose, Caddy, migrações, bootstrap de administrador e scripts Windows de deploy/backup/restore;
- adiciona OpenAPI e schema GraphQL preenchidos;
- adiciona limites de GraphQL/WebSocket, SSRF protection, auditoria, redaction e idempotência;
- aplica a política FullControl 3.0 definida pelo produto e documenta seu risco aceito;
- preserva a automação local e as correções 2.3.5;
- mantém criação/edição/exclusão de jobs como capability-gated enquanto não existir mecanismo upstream suportado.

> Release Candidate: Docker/Windows/SQLBackupAndFTP reais ainda precisam de homologação antes de produção.

## 2.3.5 RC

Candidata de estabilização após homologação real da 2.3.0:

- corrigida a ACL da aplicação: `SYSTEM` e Administradores permanecem com controle total, enquanto usuário instalador, Users, Authenticated Users, Everyone e AppContainer recebem somente leitura/execução;
- arquivos copiados são normalizados para herdar a ACL validada e escrita ampla continua bloqueada;
- atalhos usam o ícone incorporado no launcher;
- corrigido o namespace do P/Invoke de DPI/AppUserModelID que anteriormente falhava silenciosamente;
- identidade AppUserModelID é aplicada diretamente ao HWND hospedado pelo PowerShell com interface COM/HRESULT explícita;
- propriedades `RelaunchCommand`, `RelaunchDisplayNameResource` e `RelaunchIconResource` são gravadas no HWND antes do AppUserModelID para que a taskbar use launcher/ícone próprios em vez do host PowerShell;
- painel principal e Setup passam a usar layouts responsivos, docking e scroll para evitar controles cortados em DPI alto;
- diálogos recebem `AutoScaleMode=Dpi` e posicionamento compatível com o monitor ativo;
- remoção trata o falso `ExitCode -1` somente quando a pós-condição comprova que tarefa e configuração desapareceram;
- detecção do SQLBackupAndFTP passa a agregar Registro, serviços, processos, App Paths, atalhos, caminhos conhecidos, volumes locais limitados e seleção manual;
- AutoRunner pode ser instalado sem SQLBackupAndFTP e oferece download oficial somente após confirmação;
- adicionada checagem integrada de releases e atualização opt-in validada por SHA-256;
- falha de rede não adia a próxima checagem automática;
- bootstrap elevado deixa de extrair payload no TEMP do usuário e usa diretório privado aleatório sob `Program Files`;
- reparo, desinstalação diferida, staging/rollback da automação e autocópia do desinstalador usam scratch privilegiado sob `Program Files`, com ACL exclusiva de `SYSTEM`/Administradores, GUID obrigatório e limpeza após inspeção completa da árvore;
- solicitação de instalação que atravessa o UAC é vinculada por SHA-256 à linha de comando e interpretada a partir dos mesmos bytes já validados, fechando troca TOCTOU do JSON;
- updater elevado passa a baixar artefatos em `ProgramData` protegido;
- novo gate `V235-Regression-QA.py` cobre ACL, ícones, taskbar, DPI/layout, update, detecção e remoção.

> A 2.3.5 RC só pode ser promovida após `docs/HOMOLOGACAO_2_3_5_RC.md`, incluindo boot, backup e restauração reais.

## 2.3.0

Reestruturação de estabilidade e do pipeline de release:

- removido o host .NET compilado na primeira execução;
- launcher nativo passa a iniciar diretamente o Windows PowerShell 5.1 em STA;
- reparo, atualização e desinstalação são relançados fora da pasta instalada;
- eliminada a janela TOCTOU de executar cópia elevada em pasta gravável pelo usuário;
- detecção de processos inclui linhas de comando que referenciam a instalação;
- mutex global impede manutenções concorrentes;
- upgrade usa staging e rollback em diretórios irmãos, com renomeação atômica;
- resíduos de interrupções anteriores são recuperados de forma determinística;
- erros de inspeção são separados de junctions ou links reais;
- switches nativos são reconhecidos como argumentos exatos, não por substring;
- Build-Native recompila launcher, Setup e bridge MSI com warnings como erro;
- Setup, Portable e Source são produzidos do mesmo `VERSION`;
- Source recebe inventário interno e exclui binários históricos e segredos;
- adicionados QA 2.3.0, modelo transacional, fault injection e 100.000 iterações de fuzz;
- CI passa a executar build, QA de pacotes e testes nativos no Windows.

> A 2.3.0 foi substituída pela 2.3.5 RC após testes reais revelarem problemas de ACL, abertura, ícones, DPI/layout e remoção.
## 2.2.6

Correção da atualização sobre instalações anteriores e melhoria de diagnóstico do Portable:

- removida a cópia recursiva da instalação anterior, que podia transformar uma falha de enumeração em falso aviso de junction;
- a instalação antiga agora é renomeada no mesmo volume para um diretório de rollback e restaurada por movimento em caso de falha;
- processos do AutoRunner carregados a partir da pasta antiga são encerrados antes da troca;
- a inspeção de reparse points retorna relatório estruturado e diferencia link real de erro de acesso ou enumeração;
- limpeza do backup usa remoção que não segue junctions ou links simbólicos;
- o Portable registra a saída do compilador em `%TEMP%\SQLBackupAndFTPAuto\portable-host-build.log`;
- mensagens do Portable passam a exibir código de falha e caminho do log;
- adicionada a suíte `V226-Regression-QA.py`.

> A 2.2.6 permanece candidata de homologação até passar em instalação, atualização, Portable, automação, reinicialização e backup reais no Windows x64.

## 2.2.5

Correção de integridade, ativação do Portable e acabamento visual do Setup:

- corrigido o manifesto incorporado do launcher x64 para declarar `requestedExecutionLevel level="asInvoker"`;
- o build nativo passa a usar `/manifestuac:no`, impedindo o linker de reescrever o atributo `level` em um namespace incompatível com o Side-by-Side do Windows;
- corrigido o erro do Visualizador de Eventos que impedia o Portable de iniciar;
- o host gráfico temporário do Setup agora é compilado fora do payload validado por `SHA256SUMS.txt`;
- preservada a regra rígida que rejeita arquivos realmente injetados ou não declarados no pacote;
- diretórios temporários separados em `payload` e `runtime`, com limpeza recursiva ao final;
- barra lateral do Setup reconstruída com layout responsivo;
- logo carregado diretamente do PNG validado, sem conversão defeituosa de ícone;
- título, versão e etapas separados em controles próprios, com elipse e dimensionamento previsível;
- removidas sequências literais `\r\n` exibidas na interface;
- construtores de `Icon`, `Point` e `Size` usam sobrecargas explícitas;
- build nativo passa a fixar o timestamp PE e habilitar `/Brepro`, permitindo comparar builds byte a byte;
- todas as import libraries são reconstruídas a partir dos arquivos `.def`, removendo dependência de `.lib` versionado;
- adicionada a suíte `V225-Regression-QA.py` para impedir regressão dos manifestos, da imutabilidade do payload e da barra lateral.

> A 2.2.5 é uma candidata de homologação. Ela precisa ser executada no mesmo Windows x64 que revelou os defeitos antes de ser promovida a estável.

## 2.2.4

Migração visual e de processo gráfico:

- tutorial reconstruído com `TableLayoutPanel` e `FlowLayoutPanel` para suportar DPI e redimensionamento;
- Setup, janela principal e tutorial posicionados na área útil do monitor ativo;
- removida a animação por `Opacity` das janelas normais;
- removidos construtores ambíguos `New-Object Drawing.Point(...)` e `New-Object Drawing.Size(...)`;
- introduzido host .NET Framework x64 com runspace STA para a interface principal;
- PowerShell mantido como backend interno, sem ser o aplicativo visível na barra de tarefas;
- novo ícone original multirresolução incorporado no launcher, Setup e atalhos;
- adicionada a suíte `V224-Regression-QA.py`.

> O teste em Windows revelou posteriormente um manifesto inválido no launcher, mutação do payload pelo host temporário e defeitos na barra lateral. Esses pontos são corrigidos na 2.2.5.

## 2.2.3

Correção de instalação e reformulação visual:

- corrigido falso positivo de ACL que classificava `ReadAndExecute` como escrita por usar `Modify` e `FullControl` em uma máscara composta;
- a verificação agora usa somente direitos atômicos de escrita e continua bloqueando `Write`, `Modify` e `FullControl`;
- preservadas as correções da 2.2.2 para `Application.Run()`, primeira pintura, foco, logs precoces e detecção rápida;
- painel principal reorganizado com navegação lateral, cartões de status, ações rápidas, manutenção e detalhes técnicos;
- Setup reorganizado em etapas, cartões e mensagens de estado diretas;
- tutorial redesenhado com barra de progresso e visual consistente;
- animação leve de abertura e estados de carregamento sem bloquear a interface;
- nova suíte de regressão específica da ACL e da interface 2.2.3.

> A 2.2.2 abriu corretamente no computador de homologação, mas falhou ao validar a ACL após aplicar `Users: RX`. A 2.2.3 corrige exatamente esse erro sem reduzir a proteção da pasta.

## 2.2.2

Correção do ciclo de vida e da abertura das interfaces em Windows real:

- substituído o `ShowDialog()` usado como loop principal por `Application.Run()` no aplicativo e no Setup;
- detecção inicial movida para timers disparados depois do evento `Shown`;
- adicionado modo rápido de detecção;
- restauração explícita da janela principal após o tutorial;
- abertura pós-instalação via `Shell.Application.ShellExecute`;
- logs precoces de inicialização e mensagens de falha visíveis.

## 2.2.1

Correção emergencial da instalação e do tutorial:

- corrigida incompatibilidade de sintaxe do Windows PowerShell 5.1 ao enumerar hashtables `[ordered]` no registro da aplicação;
- corrigida navegação do tutorial que podia congelar após avançar páginas;
- o estado do tutorial agora fica em um objeto compartilhado pelo formulário, sem depender de escopo de callbacks;
- tutorial inicial é aberto por temporizador após a interface principal estar pronta;
- falhas do tutorial são registradas em `manager.log` e não encerram silenciosamente a interface principal;
- incluído smoke test automatizado de avançar, voltar e concluir todas as páginas;
- ampliados os testes de regressão para impedir retorno dos dois defeitos.

## 2.2.0

### Correções

- corrigida a falha de detecção causada por entradas do Registro sem `DisplayName`;
- removido o falso status “SQLBackupAndFTP não detectado” provocado por exceções ocultadas;
- propriedades opcionais de Registro, serviços e processos agora usam acesso tolerante ao `Set-StrictMode`;
- imports do módulo usam `-DisableNameChecking`, eliminando o aviso amarelo de verbos não aprovados;
- corrigida a separação entre desinstalação do aplicativo e remoção da automação;
- a desinstalação remove os arquivos antes de atalhos e Registro, evitando instalação órfã quando um arquivo está bloqueado;
- a cópia temporária usada na desinstalação é revalidada antes da execução;
- corrigido o pacote autoextraível para remover o ZIP temporário antes da validação de integridade.

### Aplicativo e instalação

- novo launcher nativo x64 sem console;
- novo instalador gráfico autoextraível com elevação UAC;
- instalação independente em `Program Files\Alpha Software`;
- Menu Iniciar, atalho opcional na Área de Trabalho e registro em Aplicativos instalados;
- atualização, reparo, rollback e desinstalação;
- reparo não move silenciosamente a pasta instalada;
- instalador local preservado para manutenção posterior somente após validação estrutural;
- execução opcional e sem herdar o token elevado após a instalação;
- removidos launchers BAT e CMD.

### Detecção e interface

- detecção por caminho salvo, Registro, serviço, processo, App Paths, atalhos e pastas padrão;
- busca profunda limitada, sem varredura irrestrita do disco;
- seleção manual da pasta com validação de `SqlBak.Job.Cli.exe`;
- persistência e revalidação do caminho selecionado;
- exibição de caminho, versão, fonte da detecção e serviço;
- tutorial inicial com opção de pular e não mostrar novamente;
- botão permanente de ajuda;
- distinção entre localizar o SQLBackupAndFTP, instalar/reparar/remover automação e manter o aplicativo.

### Segurança nativa e transacional

- buffers nativos com capacidade explícita e limite de 32.768 caracteres;
- falha controlada se a linha de comando ultrapassar o limite seguro;
- RNG criptográfico do Windows sem fallback previsível;
- diretórios temporários exclusivos para extração, staging, backup, integrações e desinstalação;
- ACL temporária restrita a `SYSTEM` e Administradores;
- rollback condicionado ao ponto real de mutação;
- restauração da instalação anterior com reaplicação das ACLs;
- resíduos de desinstalação são consolidados e informados ao operador.

### Robustez mantida e ampliada

- seleção explícita dos jobs;
- jobs não agendados ou de baixa confiança exigem confirmação;
- mutex com recuperação de abandono;
- continuidade após falha individual;
- retentativas controladas;
- intervalo mínimo individual por job;
- logs rotativos, estado individual e JSON atômico;
- ACL, manifesto, hashes, validação de CLI e proteção contra reparse points;
- diagnóstico em ZIP;
- suíte de QA estático, comportamental, adversarial, regressão e fuzzing.

## 2.1.0 RC

Reestruturação inicial do runner, segurança, configuração, reparo, logs e QA. Substituída pela 2.2.0 devido à correção do detector e à nova distribuição como aplicativo instalado.
