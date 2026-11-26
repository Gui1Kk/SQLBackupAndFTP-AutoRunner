# ADR-005 — Fronteira da migração parcial para Rust na 4.0.0

**Status:** Proposto
**Versão alvo:** 4.0.0
**Issue:** #39

## Contexto

O cliente Windows 3.5.1 é PowerShell 5.1 com três bootstraps em C. Linhas atuais (`wc -l` na `main`, commit `7205fbc`):

| Componente | Arquivo | Linhas |
|---|---|---:|
| Core | `modules/AutoRunner.Core.psm1` | 4.552 |
| Manager (WinForms) | `scripts/Manager.ps1` | 2.247 |
| Remote Agent | `agent/remote-control/AutoRunner.RemoteAgent.psm1` | 2.127 |
| Setup Wizard (WinForms) | `scripts/Setup-Wizard.ps1` | 1.246 |
| Runner de boot | `scripts/Run-SQLBackupAndFTPJob.ps1` | 470 |
| Instalador | `scripts/Install-SQLBackupAndFTP-Auto.ps1` | 445 |
| Updater | `scripts/Check-Updates.ps1` + `scripts/Update-AutoRunner.ps1` | 297 |
| Bootstraps C | `native/setup.c`, `launcher.c`, `msi-bridge.c` | 504 + 234 + 109 |

O que custa tempo hoje:

| Operação | Valor | Origem |
|---|---:|---|
| `powershell.exe` vazio (`-NoProfile -Command "exit 0"`) | 109–134 ms | **Medido**: 5 execuções, i5-14600KF, Windows 11 build 26300 |
| `powershell.exe` + `Import-Module AutoRunner.Core.psm1` | 190–193 ms quente, 312 ms na primeira | **Medido**: mesma máquina |
| `Get-SqlBackupAndFTPInstall` | ~7.555 ms | **Relatado** na issue |
| `Get-SqlBakJobs` (.NET SQLite) | ~2.341 ms | **Relatado** |
| `Get-SqlBakJobEnvironment` | ~5.348 ms | **Relatado** |

O código explica os números relatados: a descoberta enumera `Win32_Service` e `Win32_Process` inteiros via CIM (`AutoRunner.Core.psm1:1310`, `:1478`, `:1489`) e usa COM (`WScript.Shell`, `Schedule.Service`). O agente roda num único loop com `ClientWebSocket.ReceiveAsync` (`AutoRunner.RemoteAgent.psm1:514`) e executa comandos em runspaces (`:1165`), que custam o tempo de import do módulo.

Fatos que restringem a migração:

- A identidade matriculada **não** fica no `agent.json`. Ela fica em `HKLM:\SOFTWARE\Alpha Software\SQLBackupAndFTP AutoRunner\RemoteAgent` (`AgentId`, `InstallId`, `MachineId`, `BaseUrl`, `WsUrl` e `SecretProtected`). `SecretProtected` é `ProtectedData.Protect(UTF-8, entropy = null, LocalMachine)` em base64url (`AutoRunner.RemoteAgent.psm1:200-210`). A chave tem ACL só para `SYSTEM` e Administradores.
- O cache de deduplicação (`command-cache.json`, até 200 registros) guarda `commandId`, `type`, `completedPayload`, `executionPayload`, `extraEnvelope`, `pendingDelivery` e `completedAt`.
- O protocolo é o envelope `protocolVersion = 1` de `services/shared/src/agent-protocol.ts`. `validateEnvelope` recusa qualquer outra versão.
- A conexão com o SQL Server usa `System.Data.SqlClient` com `Integrated Security` como `SYSTEM` e cai para autenticação Windows em instâncias locais (`AutoRunner.Core.psm1:4009-4042`). O SqlClient conecta por memória compartilhada em instâncias locais.
- Existem dois agendadores de update independentes: o do agente e a tarefa `SQLBackupAndFTP AutoRunner AutoUpdate`.

## Decisão

### O que vai para Rust na 4.0.0

Um workspace Cargo em `crates/`, com três crates:

| Crate | Tipo | Substitui | Responsabilidade |
|---|---|---|---|
| `autorunner-core` | biblioteca | partes do `AutoRunner.Core.psm1` | descoberta do SQLBackupAndFTP (Registro, serviços via SCM), leitura read-only do `context.db` por snapshot, validação de caminho (AGT-04), execução da CLI oficial, DPAPI, config e estado, cache de comandos |
| `autorunner-agent` | binário, serviço Windows | `AutoRunner.RemoteAgent.psm1` e a tarefa "Remote Agent" | WSS outbound, heartbeats independentes da execução, fila de comandos com concorrência limitada e cancelamento |
| `autorunner-cli` | binário | `Run-SQLBackupAndFTPJob.ps1`, `Check-Updates.ps1`, `Update-AutoRunner.ps1` | `run-boot`, `update check`, `update apply`, `discover --json` e diagnóstico |

### O que fica para a 4.5.0

- `Manager.ps1` e `Setup-Wizard.ps1` (WinForms), os bootstraps em C e o MSI. Ver ADR-007.
- Mudança de host do Realtime (ver "Realtime na Vercel" abaixo).

### Por que essa fronteira

O ganho medido está no agente e na descoberta, que rodam o tempo todo como `SYSTEM`. A GUI abre raramente e custa ~190 ms de import, o que é aceitável. Migrar GUI e agente juntos dobra a superfície de regressão de uma release que já troca o processo que roda como `SYSTEM`.

Na 4.0, o Manager continua em PowerShell e chama `autorunner-cli.exe discover --json` em vez de importar o Core para descoberta. Isso já elimina o caminho lento (CIM/COM) da GUI.

**Named Pipe JSON-RPC entre GUI e serviço fica fora da 4.0.** Um pipe servido por um serviço `SYSTEM` é uma fronteira de privilégio nova: exige DACL só para Administradores, verificação do cliente (`GetNamedPipeClientProcessId`) e proteção contra squatting do nome. A CLI resolve o mesmo problema sem abrir essa superfície. O pipe volta a ser avaliado na 4.5, se a GUI Rust precisar de eventos ao vivo do serviço.

### Agendamento e updater

- O runner de boot continua sendo a tarefa agendada atual (`AtStartup`, `SYSTEM`); só a ação muda para `autorunner-cli.exe run-boot`. O comportamento no boot e o rollback ficam iguais.
- O agente vira serviço Windows (`windows-service`), com recuperação automática configurada no SCM.
- **Um único código de update** (`autorunner-cli update`) e **um único agendador** (a tarefa AutoUpdate). O comando remoto `updateAgent` só dispara essa tarefa. Assim, um serviço quebrado não impede a própria correção, e a fragilidade dos dois agendadores some.
- O updater Rust repete exatamente a política atual de `Update-AutoRunner.ps1:134-153`: aceitar release sem assinatura só se a instalação atual também não for assinada; depois disso, exigir a mesma impressão digital ou o mesmo Subject com cadeia válida (verificação via `WinVerifyTrust`).

### Leitura de banco

- `context.db`: `rusqlite` com SQLite embutido (`bundled`), aberto com `SQLITE_OPEN_READ_ONLY` sobre o snapshot copiado, como hoje. Nenhuma escrita (ADR-002).
- SQL Server: **risco conhecido**. O `tiberius` só fala TDS por TCP; a própria documentação diz que Express e Developer vêm com TCP desligado e que nenhum crate Rust implementa memória compartilhada. O SqlClient atual funciona nessas instâncias sem TCP. Na 4.0:
  1. o protótipo M0 testa `odbc-api` com o driver ODBC que já vem no Windows e com o "ODBC Driver 17/18 for SQL Server", quando instalado, em instâncias Express sem TCP;
  2. se nenhum funcionar sem TCP, `getJobEnvironment` e `testJobConnection` continuam num helper PowerShell chamado pela CLI só nesse caso, com o mesmo contrato JSON. É o único spawn de PowerShell aceito na 4.0.

### Rede e proxy

O agente atual não configura proxy: depende do padrão do .NET. Um serviço `SYSTEM` não tem as configurações de proxy do usuário. O `reqwest` lê variáveis de ambiente e, no Windows, o `Internet Settings` do usuário corrente. Na 4.0, o agente resolve o proxy nesta ordem: valor explícito em `config.json`, depois `WinHttpGetDefaultProxyConfiguration` (`netsh winhttp`), depois conexão direta. O WebSocket por proxy exige `CONNECT` próprio, porque o `tokio-tungstenite` não traz suporte a proxy.

### Realtime na Vercel

O `/ws/agent` e o `/ws/ui` já rodam na Vercel (`api/realtime.ts`, `maxDuration: 300`). A Vercel passou a suportar WebSocket em Functions (beta em 2026-06-22; GA relatado em 2026-10-20 por fonte de terceiros). A documentação diz que a conexão cai quando a função atinge a duração máxima e que o cliente pode reconectar em outra instância. O despacho entre instâncias já passa pelo `LISTEN/NOTIFY` do PostgreSQL (`services/shared/src/events.ts`).

Consequências medíveis: cada agente reconecta pelo menos a cada 300 s, e um comando pode esperar a reconexão. O plano Pro permite até 800 s e um máximo estendido de 1800 s em beta; não sei em qual plano o projeto está.

**Decisão para a 4.0:** não trocar o host do Realtime na mesma release que troca o agente. O agente Rust:

- trata o fechamento por duração máxima como evento normal, com reconexão imediata e jitter;
- reenvia os resultados com `pendingDelivery = true` ao reconectar (AGT-13);
- expõe métricas de reconexões por hora e latência de despacho.

Com essas métricas em produção, o marco M3 decide entre subir o `maxDuration` ou mover só o Realtime para o deploy persistente que já existe em `deploy/` (Docker com Caddy). REST e painel ficam na Vercel nos dois casos.

### Protocolo

A 4.0 fala exatamente o envelope `protocolVersion = 1`. Não haverá v2 na 4.0. Um teste de contrato compara envelopes gerados pelo Rust com `validateEnvelope` do TypeScript, com fixtures JSON compartilhadas. Se um v2 for necessário depois, o servidor passa a aceitar v1 e v2 antes de qualquer agente enviar v2.

## Mapa de crates

Versões lidas no crates.io em 2026-11-26. A pinagem real fica no `Cargo.lock`.

| Crate | Versão | Uso | Observação |
|---|---|---|---|
| `tokio` | 1.54.1 | runtime assíncrono | features mínimas (`rt-multi-thread`, `net`, `time`, `process`, `sync`, `macros`) |
| `tokio-tungstenite` | 0.30.0 | cliente WSS | sem compressão, como o servidor (`perMessageDeflate: false`) |
| `rustls` | 0.23.46 | TLS | |
| `rustls-platform-verifier` | 0.7.1 | validação pelo repositório de certificados do Windows | necessário com inspeção SSL corporativa |
| `reqwest` | 0.13.5 | HTTPS (matrícula, releases, download) | `rustls`, sem `native-tls` |
| `rusqlite` | 0.43.0 | leitura do snapshot do `context.db` | `bundled` |
| `windows` | 0.62.2 | Registro, SCM, DPAPI, WinTrust, WinHTTP proxy, ACL | |
| `windows-service` | 0.8.1 | serviço Windows | |
| `odbc-api` | 30.1.0 | candidato para SQL Server sem TCP | depende do protótipo M0 |
| `tiberius` | 0.13.0 | alternativa TCP-only | feature `sspi-rs` para autenticação integrada |
| `serde` / `serde_json` | 1.0.229 / 1.0.154 | JSON | |
| `sha2` | 0.11.2 | SHA-256 em streaming do instalador | |
| `tracing` / `tracing-subscriber` | 0.1.44 / 0.3.23 | logs com rotação | mantém o limite atual de 10 MB × 5 arquivos |
| `thiserror` / `anyhow` | 2.0.21 / 1.0.105 | erros | |

Compatibilidade de plataforma:

- Alvo `x86_64-pc-windows-msvc`, CRT estático (`-C target-feature=+crt-static`), sem runtime externo.
- O Rust estável atual exige Windows 10 ou Server 2016 ou mais novo; isso cobre o suporte pedido (Win10/11, Server 2016+). Confirmar no M0 a versão mínima do compilador escolhido.
- O build precisa do MSVC Build Tools (as bibliotecas do CRT), além do LLVM já usado. O runner `windows-2022` do GitHub tem MSVC.

## Build, tamanho e antivírus

- `rust-toolchain.toml` fixa a versão do compilador (a máquina desta auditoria tem 1.94.0). O build usa `cargo build --locked --release` e as dependências ficam versionadas no `Cargo.lock`.
- Perfil de release: `lto = "fat"`, `codegen-units = 1`, `panic = "abort"`, `strip = true`.
- Orçamento de tamanho (**meta**, sem medição): agente ≤ 8 MB e CLI ≤ 6 MB. O M0 mede e o QA passa a falhar se o binário passar do orçamento.
- Falsos positivos: binários Rust não assinados e instaladores autoextraíveis são marcados com frequência. Desde agosto de 2024 a Microsoft não dá reputação automática do SmartScreen a certificados EV; a reputação é por hash de arquivo. Mitigações: assinatura Authenticode (decisão de produto, irreversível pela política do updater), envio de cada release ao portal de análise da Microsoft e nenhuma técnica de empacotamento que pareça ofuscação (UPX, payload cifrado).

## Metas de performance

Baseline = 3.5.x. A coluna "Meta 4.0" é hipótese até o M0.

| Métrica | 3.5.x | Meta 4.0 | Como medir |
|---|---:|---:|---|
| Inicialização do processo da CLI | 109–134 ms só o `powershell.exe` (**medido**) | < 20 ms | `hyperfine` com `autorunner-cli --version` |
| Descoberta do SQLBackupAndFTP | ~7.555 ms (**relatado**) | < 50 ms | `discover --json --timings` na mesma máquina |
| Leitura dos jobs no `context.db` | ~2.341 ms (**relatado**) | < 30 ms, incluindo a cópia do snapshot | idem |
| `getJobEnvironment` | ~5.348 ms (**relatado**) | < 500 ms | domina a conexão ao SQL Server, não o processo |
| Heartbeat durante execução de job | bloqueado pelo loop (**relatado**) | nunca atrasa mais que 1 s | teste com job longo e heartbeat medido no servidor |
| Memória ociosa do agente | não medida | < 30 MB de working set | contador de desempenho após 1 h ocioso |

As metas da issue (`< 5 ms` para o `context.db` e `< 2 ms` para o Registro) excluem a cópia do snapshot e a primeira abertura de chave. Elas só são realistas como medição a quente, sem a cópia.

## Plano de migração 3.5.x → 4.0.0

1. O updater 3.5.x baixa `SQLBackupAndFTP-AutoRunner-Setup-v4.0.0.exe` e roda `/update`, como hoje. O nome do asset e o `SHA256SUMS.txt` não mudam.
2. O setup 4.0 para e remove a tarefa "Remote Agent", instala o serviço e troca a ação das tarefas de boot e de AutoUpdate para `autorunner-cli.exe`.
3. O serviço lê a identidade da mesma chave de Registro, com `CryptUnprotectData`. **Não há migração de dados nem nova matrícula.** O formato fica igual para permitir rollback.
4. O serviço lê o `command-cache.json` existente e reenvia os itens com `pendingDelivery = true`.
5. O `config.json` é lido no formato atual. Campos novos (por exemplo, `proxy`) são opcionais.

### Rollback

- Os arquivos 3.5.x ficam numa pasta `previous` dentro do diretório de instalação (em `Program Files`, com a mesma ACL) até a primeira atualização bem-sucedida para a versão seguinte. Esse mecanismo não existe hoje; é parte do escopo da 4.0.
- Se o serviço não conectar à Central em 10 minutos após o upgrade, a tarefa AutoUpdate reinstala a 3.5.x a partir dessa cópia. Isso funciona porque a identidade, o cache e a config continuam no formato 3.5.x.
- Na Central, `APPROVED_AGENT_VERSION` volta para 3.5.x e o `updateAgent` remoto passa a recusar a 4.0.

## Plano de testes

- **Contrato:** fixtures JSON compartilhadas entre `tests/control-plane.unit.test.mjs` e `cargo test` (envelopes, `COMMAND_TYPES`, `SERVER_MESSAGE_TYPES`).
- **Paridade:** o Core PowerShell e o `autorunner-core` rodam a descoberta na mesma máquina; o QA compara o JSON (`Get-SqlBakJobs` contra `discover --json`).
- **E2E numa VM limpa:** instalação limpa, upgrade a partir da 3.5.1 sem nova matrícula, backup no boot, execução, criação, edição e exclusão de job pela Central, auto-update e rollback forçado.
- **Rede:** proxy explícito, proxy WinHTTP e queda do WebSocket a cada 300 s.
- **Invariantes:** testes de que nenhum caminho abre o `context.db` com escrita e de que a CLI recusa um executável com ACL insegura.

## Consequências

- A 4.0 entrega o ganho no agente e na descoberta com um único processo novo rodando como `SYSTEM`.
- A conexão com SQL Server Express sem TCP é o principal risco técnico. Ela pode manter um helper PowerShell na 4.0.
- Fica pendente para a 4.5: GUI, instalador, MSI e, se as métricas pedirem, o host do Realtime.

## Fontes

- Vercel: [WebSockets em Functions](https://vercel.com/docs/functions/websockets), [beta público](https://vercel.com/changelog/websocket-support-is-now-in-public-beta), [limites de duração](https://vercel.com/docs/functions/limitations); GA relatado por [createwith.com](https://createwith.com/tool/vercel/updates/vercel-makes-websocket-support-generally-available).
- tiberius: [README no docs.rs](https://docs.rs/crate/tiberius/^0.12) (TCP obrigatório, sem memória compartilhada).
- reqwest: [suporte a `ProxyOverride` no Windows](https://redirect.github.com/seanmonstar/reqwest/compare/v0.12.14...v0.12.15).
- SmartScreen: [documentação da Microsoft](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation), [requisitos do Trusted Root Program](https://learn.microsoft.com/en-us/answers/questions/1846647/program-requirements-microsoft-trusted-root-progra).
