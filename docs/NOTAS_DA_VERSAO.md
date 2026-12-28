# SQLBackupAndFTP AutoRunner 3.8.0

## Canal

**Stable**. Instalador novo em Inno Setup, sem PowerShell, com atualização automática a partir da 3.x e MSI de volta à release.

- Novo instalador em **Inno Setup 6**: licença, pasta, opções, instalar e concluir, em português. O instalador não executa mais PowerShell; as tarefas são registradas pela API do Agendador do Windows.
- A atualização a partir da 3.x é automática e mantém a pasta, as configurações e a matrícula do agente. As entradas antigas em **Aplicativos instalados** são removidas e fica só a nova.
- O **pacote MSI** volta a ser publicado para implantação corporativa. O EXE e o MSI não podem ser instalados juntos: cada um avisa quando encontra o outro.
- Desinstalar mantém configurações e logs em `C:\ProgramData\SQLBackupAndFTPAuto`. Para apagar tudo, confirme na pergunta do desinstalador ou use `/purgedata`.
- O runtime da automação em `ProgramData` é alinhado à versão nova pela tarefa **AutoUpdate**, logo após a atualização, com o mesmo rollback do reparo.
- Parâmetros: `/SILENT`, `/VERYSILENT`, `/update`, `/nolaunch`, `/repair`, `/uninstall`, `/purgedata` e `/LOG=arquivo`.

---

# Histórico anterior — 3.7.0

## Canal

**Stable**. Reduz características que geram falso positivo de antivírus e garante uma única entrada em Aplicativos instalados.

- Executáveis nativos com o CRT padrão, `/GS`, Control Flow Guard e *load config*, sem `-WindowStyle Hidden` na linha de comando e com pasta temporária sem prefixo de ponto. O objetivo é reduzir falsos positivos de antivírus; o diagnóstico está em `docs/DIAGNOSTICO_ANTIVIRUS.md`.
- A restrição de carregamento de DLLs à pasta do sistema, antes ignorada pelo linker, passa a valer.
- Uma única entrada em **Aplicativos instalados** e no **Painel de Controle**: a chave `SQLBackupAndFTPAuto`, deixada pelo pacote portátil, é removida quando o aplicativo está instalado.
- Desinstalação silenciosa correta (`QuietUninstallString`) para quem usa somente o pacote portátil.
- `Sign-Release.ps1` pode assinar os arquivos internos antes de montar o pacote. A release continua sem assinatura.
- Dependências: `semver`, `minimatch` e `brace-expansion` atualizadas (`PR #79`).

---

# Histórico anterior — 3.6.2

## Canal

**Stable**. Hotfix de conectividade: o cliente Windows passa a usar o domínio atual da Central (`autorunner-sql.vercel.app`) e reaproveita as matrículas existentes, sem novo token.

Hotfix de conectividade: a Central mudou de `alpha-autorunner.vercel.app` para `autorunner-sql.vercel.app`, e o cliente Windows tinha o endereço antigo fixo no código.

- `Get-AutoRunnerControlPlaneUrl` (`modules/AutoRunner.Core.psm1`) aponta para o domínio atual.
- `Resolve-AutoRunnerControlPlaneUrl`: matrículas feitas até a 3.6.1 continuam válidas. A identidade, a chave e a máquina são as mesmas; não é preciso gerar outro token.
- Control Plane: variáveis de produção que ainda citam o domínio antigo são resolvidas para o atual, e o antigo deixa de ser origem confiável (`PR #80`).
- Segurança: `ws` 8.23.4, `cross-spawn` 7.1.2 e `minimatch` 11.0.21 (`PR #76`).

---

# Histórico anterior — 3.6.1

## Canal

**Stable**. Hotfix sobre a `3.6.0` corrigindo o erro `ACL gravável por identidade ampla na árvore executável` ao acionar ações remotas de automação (`configure`, `repair`, `remove`) ou auto-update via Remote Agent:

- `Test-AutoRunnerExecutionPathSecurity` (`modules/AutoRunner.Core.psm1`) recebe `-ProductRootPath` quando usado com `-AllowProductFullControlPolicy`, validando a política ADR-003 a partir da raiz instalada do produto (cobrindo subpastas como `scripts\`) e auditando ancestrais acima dessa raiz (`C:\Program Files\Alpha Software` → `C:\Program Files`) com manutenção integral do bloqueio a junctions/reparse points e binários fora do produto.
- `AutoRunner.RemoteAgent.psm1` passa `-AllowProductFullControlPolicy -ProductRootPath` nas chamadas internas de `Install-SQLBackupAndFTP-Auto.ps1`, `Uninstall-SQLBackupAndFTP-Auto.ps1` e `Update-AutoRunner.ps1`.

---

# Histórico anterior — 3.6.0

## Canal

**Stable**. A 3.6.0 sucede a 3.5.4 entregando a gestão remota completa da automação no boot, download de pacotes de diagnóstico e gerenciador de logs locais (`#47`, `PR #65`), animações e Central de Contas/Admin (`#50`, `#51`), além das correções definitivas para o OneDrive Desktop e atualização in-place:

- **Automação remota no boot**: instale, reconfigure (modo simples ou avançado opt-in), repare, valide e remova a automação agendada na máquina diretamente pela Central Web como `SYSTEM`, sem permitir jobs `Restore`.
- **Diagnóstico remoto em ZIP e Logs locais (`?v=central-web-15`)**: gere e baixe o `.zip` de diagnóstico pela Central Web (`GET /api/v1/commands/:commandId/diagnostic-download`) e gerencie arquivos em `C:\ProgramData\SQLBackupAndFTPAuto\logs` (incluindo `logs\jobs\`) com filtro, download múltiplo e exclusão remota segura.
- **Diagnóstico no OneDrive Desktop e Upgrade in-place confiável**: validada a tag Cloud Files (`0x9000001A`) na checagem final do destino e eliminado bloqueio de handle/CWD na pasta de instalação com suspensão preventiva de tarefas e fallback transacional preservando configurações e chave `RemoteAgent`.
- **Central de Contas, Administração e UI animada**: perfis PF/PJ com foto sanitizada, tela de administração para `platform_owner` e animações responsivas em toda a Central Web com `prefers-reduced-motion`.

---

# Histórico anterior — 3.5.4

## Canal

**Stable**. A 3.5.4 sucede a 3.5.3 com correções de execução remota do agente, exportação de diagnósticos, criação/edição de jobs, fluxo de atualização e melhorias na Central Web (`PR #52`):

- **Remote Agent & Edição/Criação de Jobs**: eliminada a falha `$script:JobsCache` em runspaces assíncronos (`Start-AsyncJobCommandTask`), restaurando pré-preenchimento (`getJobEnvironment`), logs nativos (`getJobLogs`), criação, edição e exclusão de jobs; normalização de `/` → `\`, preservação de arrays de 1 item no `.jobx` (`weekdays`, `databases`) e conversão UTC ↔ horário local na Central Web.
- **Exportar diagnóstico no OneDrive Desktop**: `Export-AutoRunnerDiagnostics` aceita placeholders Cloud Files (`0x9000001A`) somente no caminho de destino, mantendo bloqueio estrito contra junctions e links simbólicos.
- **Updater & Setup-Wizard**: janela oculta ao iniciar atualização manual, passagem de `/update`, validação de `VERSION` pós-upgrade e reabertura confiável do Manager.
- **Central Web (`?v=central-web-8`)**: modo **Selecionar** (ocultando **Ações**) com exclusão em lote em **Máquinas** e **Clientes**, e proteção de modais contra arraste acidental (2 cliques fora do cartão).

---

# Histórico anterior — 3.5.3

## Canal

**Stable**. A 3.5.3 sucede a 3.5.2 corrigindo três falhas críticas observadas após atualização em ambiente real (`PR #48`):

- **Preservação da conexão com a Central após atualização**: corrigido `New-Item -Force` no Registro para não apagar a subchave `RemoteAgent` durante upgrades, com reparo/reinício automático da tarefa do agente em qualquer atualização (manual ou silenciosa) e na abertura administrativa do aplicativo quando necessário.
- **Diagnóstico e reparo honestos do agente**: `Install-RemoteAgentTask` valida a identidade HKLM antes de tentar iniciar a tarefa, e `Start-RemoteAgentLoop` registra erro explícito no `agent.log`.
- **Correção definitiva de Instalar automação**: `Test-AutoRunnerManifest` deixa de exigir `scripts/Invoke-QA.ps1` nos pacotes de produção.

---

# Histórico anterior — 3.5.2

## Canal

**Stable**. A 3.5.2 sucede a 3.5.1 entregando todas as correções da issue `#38` (`PRs #43`, `#44` e `#45`): despacho ativo de comandos na Vercel, aceleração significativa da descoberta local e dos comandos remotos, refinamento da visualização de logs e resumo em **Visão geral**, **Execuções** e **Máquinas → Logs**, além do gate ativo do `PSScriptAnalyzer`.

## Principais melhorias da 3.5.2

- **Despacho e conectividade na Vercel**: inicialização lazy do dispatcher WSS (`ensureCommandDispatcher`), redespacho a cada heartbeat e fechamento gracioso de conexões aos `270 s` antes do limite `maxDuration` (`300 s`).
- **Performance no cliente Windows e agente**: correção de StrictMode 2.0 em `Test-AutoRunnerInstallation`, fast-path de descoberta no Registro (`Get-SqlBackupAndFTPServiceFast`), abertura não bloqueante da configuração no Manager (`-Quick` + Runspace) e execução assíncrona com cache em memória (TTL `60 s`) e compactação do `command-cache.json` no Remote Agent.
- **Execuções, logs estruturados e exclusão remota**: rota sob demanda `GET /api/v1/executions/:executionId/log` com `redactText`, `POST /api/v1/executions/delete` para remoção exclusiva de logs remotos (`source='remote'`), resumo objetivo com identificação do job nas tabelas, modal estruturado em **Ver log** e filtros em cascata na Central Web (`?v=central-web-7`).
- **Qualidade PowerShell**: `PSScriptAnalyzer` validado localmente sem SKIP no `Invoke-QA.ps1 -Integration`.

---

# Histórico anterior — 3.5.1

## Canal

**Stable**. A 3.5.1 sucede a 3.5.0 corrigindo a descoberta real de jobs (SQLite e `--list-jobs`), filtrando e bloqueando jobs de `Restore` em toda a stack e entregando a experiência assistida de criação/edição de jobs na Central Web (`PR #34`).

## Principais melhorias da 3.5.1

- **Descoberta real de jobs corrigida**: corrige a conversão `PSObject -> String` em `Get-SqlBakJobsFromSqlite`, passa a ler `JobInfo` XML/`JobType=3` e interpreta a saída estruturada de `SqlBak.Job.Cli.exe -listJobs` preservando nomes exatos (incluindo espaços ao final).
- **Exclusão e bloqueio de `Restore`**: jobs `Restore` deixam de ser listados em **Instalar automação**, no inventário do agente, no REST/GraphQL e na Central Web; outros jobs não-backup ficam marcados como `Indisponível` com bloqueio em execução e alteração (`409 JOB_UNAVAILABLE`).
- **Editor inteligente na Central Web**: descobre instâncias SQL Server locais, oferece **Testar conexão e listar bancos** com checklist interativo, pré-preenche conexão, opções avançadas e presets de destino a partir dos jobs de backup existentes (mantendo o agendamento desligado por padrão e herdando senhas localmente no agente sem trafegá-las em claro) e alinha o schema enviado ao `--import-job` real.

---

# Histórico anterior — 3.5.0

## Principais novidades da 3.5.0

### Gestão remota de jobs do SQLBackupAndFTP

A Central Web passa a permitir visualizar, executar, criar, editar e excluir jobs do SQLBackupAndFTP configurados nas máquinas conectadas, além de consultar os logs individuais de cada job:

- leitura segura de inventário e histórico diretamente de snapshots read-only do `routines.db`, com mascaramento de credenciais;
- alterações enviadas em envelope assinado com payload selado por AES-GCM no banco e executadas pelo agente via CLI oficial (`SqlBak.Job.Cli.exe` com `--export-job`, `--import-job` e `--delete-job`);
- manutenção integral da invariante ADR-002: nenhuma escrita direta em `context.db` ou `routines.db`.

### Auto-update silencioso e download dinâmico

- verificação automática de novas releases no GitHub Releases na inicialização e em intervalo criptograficamente aleatório de 2 a 6 horas, sem exigir ação do operador;
- download e aplicação silenciosa após validar o arquivo contra `SHA256SUMS.txt`;
- `/download/windows` na Central redireciona dinamicamente com `302` para o Setup mais recente no GitHub Releases, e `/api/v1/version` publica `latestInstallerVersion`.

### Hardening e confiabilidade

- isolamento por organização antes de queries no REST, validação estrita de UUID e schemas Fastify;
- segredos de webhook no formato `v2.` (HKDF + AES-GCM AAD, com compatibilidade de leitura `v1.`), DNS pinning atualizado para Node 24 e defesa SSRF ampliada;
- GraphQL com limites de profundidade/campos/taxa e suporte ao formato `timestamptz::text` nos cursores keyset;
- TypeScript `strict`/`noEmit` sem erros (`tsc`) e suíte unitária em `tests/control-plane.unit.test.mjs`.

## Validação necessária

Os gates automatizados locais validam sintaxe, contratos, modelagem/fuzzing, integração administrativa e pacotes. Para fechar a validação completa de campo desta release, execute também o roteiro de VM limpa em `docs/HOMOLOGACAO_3_5_0.md`.

---

# Histórico anterior — 3.0.1

## Canal

**Stable**. A 3.0.1 substitui a 3.0.0-RC depois da primeira homologação real da linha 3.x.

## Correções após a 3.0.0-RC

### Política FullControl

A RC validava incorretamente `CREATOR OWNER` como se `S-1-3-0` precisasse aparecer como ACE efetiva em cada arquivo. Na 3.0.1:

- SIDs numéricos são aplicados via `icacls` com o prefixo `*`;
- cada identidade é concedida separadamente para gerar falha/diagnóstico por SID;
- `SYSTEM`, Administrators, owner/installer, Users, Authenticated Users, Everyone, ALL APPLICATION PACKAGES, ALL RESTRICTED APPLICATION PACKAGES e OWNER RIGHTS continuam obrigatoriamente com FullControl efetivo;
- `CREATOR OWNER` usa FullControl `OI/CI/IO` na raiz, ou seja, uma ACE de herança;
- ACLs dos filhos do staging são resetadas para herdar a política normalizada;
- o gate Windows cria subpastas/arquivos reais e valida a política antes de liberar o build.

A política continua sendo um risco deliberadamente aceito de produto porque concede escrita ampla em recursos locais. Scratch de elevação continua restrito a SYSTEM/Administradores.

### Erro “Os tipos de argumento não correspondem”

O defeito vinha de uma interação do PowerShell com `System.Collections.Generic.List<T>` criado por `New-Object` e posteriormente convertido com `@(...)`. A 3.0.1 remove esse padrão de todos os scripts, usa construtores `.new()` e conversões `.ToArray()` onde necessário. Isso corrige tanto o salvamento dos jobs quanto a descoberta SQLite que estava caindo para o fallback CLI.

### Interface e escala

- painel principal usa host rolável e altura mínima para a área de ações;
- janelas continuam DPI-aware;
- configuração usa conteúdo vertical rolável;
- redimensionar ou maximizar não deve reduzir os controles abaixo da altura mínima;
- a tela de configuração foi simplificada.

### Configuração simples

Por padrão aparecem somente os jobs e a situação de cada item. O operador marca o que deve rodar e salva.

A caixa **Usar configurações avançadas** revela:

- tipo de backup;
- atraso e intervalo;
- retentativas;
- espera por serviços;
- limite/reinício da tarefa;
- comportamento após falha;
- rotação/retenção dos logs;
- adição manual por nome.

Quando o modo avançado está desabilitado, o tipo de backup é `Default`, o intervalo mínimo entre boots é zero, retentativas automáticas ficam desligadas e os demais parâmetros internos validados são usados sem exigir conhecimento técnico. Jobs cuja classificação/agendamento não pôde ser confirmada geram apenas uma confirmação agregada antes de salvar.

## Control Plane

A arquitetura da 3.0.0-RC é preservada: MS-A REST/OpenAPI/Better Auth, MS-B GraphQL/Webhooks, MS-C WebSocket, PostgreSQL, dashboard central e Remote Agent outbound-only. Contratos e identificadores de versão passam a informar `3.0.1`.

## Validação necessária

Os gates automatizados não substituem o Windows/SQLBackupAndFTP real. Para fechar a homologação desta Stable, execute `docs/HOMOLOGACAO_3_0_1.md`.
