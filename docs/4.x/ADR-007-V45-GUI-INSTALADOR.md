# ADR-007 — GUI e instalador 100% Rust na 4.5.0

**Status:** Proposto. A stack da GUI (Tauri 2 com WebView2) foi decidida pelo mantenedor em 2026-11-26.
**Versão alvo:** 4.5.0
**Issue:** #40

## Contexto

Na 4.5 saem os últimos componentes PowerShell e C:

- `scripts/Manager.ps1` (2.247 linhas) e `scripts/Setup-Wizard.ps1` (1.246 linhas), em WinForms;
- `scripts/Install-SQLBackupAndFTP-Auto.ps1` (445 linhas);
- `native/setup.c` (504), `native/launcher.c` (234) e `native/msi-bridge.c` (109).

Restrições do produto:

- **Licença proprietária** (`LICENSE`, Alpha Software): bibliotecas só GPL não servem.
- Roda em servidores de SQL Server, muitas vezes Windows Server acessado por RDP e sem GPU.
- O usuário pede abertura em menos de 150 ms e instalador de 10 a 15 MB.
- Acessibilidade (Narrador, teclado) e High-DPI.

## Comparação

Nenhum dos valores de tempo, memória ou tamanho foi medido nesta auditoria; a tabela compara propriedades documentadas.

| Critério | Win32 nativo (`windows` 0.62.2) | Slint 1.19.1 | egui/eframe 0.37.0 | iced 0.14.0 | Tauri 2.12.7 (WebView2) |
|---|---|---|---|---|---|
| Licença para código proprietário | MIT/Apache | Royalty-free com atribuição ou licença comercial; GPLv3 não serve | MIT/Apache | MIT | MIT/Apache |
| Dependência de runtime | nenhuma | nenhuma | nenhuma | nenhuma | **WebView2 Runtime**: vem no Windows 11; no Windows 10 e no Windows Server não é garantido |
| Renderização em RDP ou VM sem GPU | GDI/controles do sistema | renderizador por software disponível | depende do backend; validar fallback | `tiny-skia` por software | Chromium; funciona por software |
| Acessibilidade | UI Automation nativa | AccessKit (a confirmar) | AccessKit | não confirmado | a do Chromium |
| Processos e memória | um processo | um processo | um processo | um processo | o app mais os processos `msedgewebview2.exe` |
| Custo de desenvolvimento | alto | médio | baixo para telas simples | médio | baixo: HTML/CSS/JS, a mesma base da Central Web |

## Decisão

**A GUI da 4.5 (Manager e assistente de instalação) usa Tauri 2 com WebView2.** O instalador do AutoRunner garante o WebView2 Runtime: instala se estiver faltando e segue em frente se já estiver instalado.

O argumento contra o Tauri na primeira versão deste ADR era a falta de garantia do WebView2 no Windows Server. Ele é resolvido pelo próprio instalador, como descrito abaixo. O que o Tauri traz: interface em HTML/CSS/JS, a mesma tecnologia da Central Web, com backend Rust compartilhando o `autorunner-core`.

### WebView2 no instalador e no update

O mesmo fluxo roda na instalação limpa, no reparo (`/repair`) e em cada atualização (`/update`, disparado pelo updater):

1. **Detectar.** O runtime está instalado se o valor `pv` (REG_SZ) existir, não estiver vazio e for diferente de `0.0.0.0` numa destas chaves:
   - `HKLM\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}` (instalação por máquina no Windows 64 bits);
   - `HKCU\Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}` (instalação por usuário).

   Se o Registro for inconclusivo, a confirmação é a API `GetAvailableCoreWebView2BrowserVersionString`.
2. **Se já estiver instalado, seguir.** O canal Evergreen se atualiza sozinho pelo Microsoft Edge Update. O instalador não força reinstalação nem downgrade.
3. **Se faltar, instalar.** O setup leva embutido o **Evergreen Bootstrapper** da Microsoft (`MicrosoftEdgeWebview2Setup.exe`), que é pequeno e baixa a versão mais recente do runtime no momento da instalação. Ele roda com `/silent /install`. Como o setup já roda elevado (`requireAdministrator`), a instalação é por máquina e cria a chave em HKLM.
4. **Conferir.** Depois de instalar, repetir a detecção. O código de saída e o log do bootstrapper vão para o log de instalação.
5. **Se falhar** (sem internet, proxy bloqueando ou política de grupo que impede a instalação), o setup **não aborta**:
   - serviço, CLI, tarefa de boot e updater são instalados normalmente, porque nenhum deles depende do WebView2;
   - backups no boot e a conexão com a Central continuam funcionando;
   - só a GUI fica indisponível. O atalho abre uma mensagem nativa (`MessageBox`) explicando o problema e o comando para tentar de novo (`setup /repair`);
   - a falha vai para o inventário do agente (capacidade `gui=false`), para aparecer na Central.

### Build

- O `Build-Release.py` baixa o Evergreen Bootstrapper do link oficial da Microsoft a cada build. Antes de embuti-lo, valida a assinatura Authenticode (assinante Microsoft Corporation, cadeia válida). O SHA-256 dele entra no `RELEASE-MANIFEST.json`.
- Como o bootstrapper sempre busca o runtime mais recente, cada instalação recebe a versão atual. Não é preciso refazer o build quando a Microsoft publica um runtime novo.
- O empacotador do Tauri (NSIS/MSI) **não é usado**. O instalador continua sendo o nosso, para manter os nomes dos assets e as opções de linha de comando de que o updater depende.

### Consequências do WebView2 nas metas

- **Abertura < 150 ms:** em risco. A primeira criação do WebView2 inicia processos do navegador. O protótipo do M4 mede a abertura fria e a quente; se a meta não fechar, o M4 registra o valor medido como nova meta.
- **Memória:** a medida passa a ser a soma do app com os processos `msedgewebview2.exe` dele. A meta de 40 MB de um processo único não vale para o Tauri.
- **Instalador:** o bootstrapper é pequeno, então a meta de < 15 MB continua possível. O runtime em si não entra no instalador.

### Segurança da GUI

- O frontend vai empacotado no binário. Nenhuma URL remota é carregada, e a CSP é restrita como a da Central Web.
- As capabilities do Tauri liberam só os comandos IPC necessários. Os comandos chamam o `autorunner-core` ou a `autorunner-cli`, nunca um shell.
- A GUI roda como o usuário que a abriu (`asInvoker`, como o `launcher.manifest` de hoje). Ações de administrador pedem elevação por operação.
- O Named Pipe com o serviço (adiado no ADR-005) só entra se a GUI precisar de eventos ao vivo, com estas regras: DACL só para Administradores e `SYSTEM`, verificação do processo cliente e `FILE_FLAG_FIRST_PIPE_INSTANCE`.

## Instalador

- **EXE autoextraível em Rust** (`autorunner-setup.exe`):
  - substitui `native/setup.c` com `requireAdministrator`, como o `setup.manifest` de hoje;
  - payload num recurso PE, com manifesto SHA-256 embutido e conferido antes de extrair;
  - extração para um diretório com ACL só de `SYSTEM` e Administradores, como o scratch privilegiado de hoje;
  - mantém as opções de linha de comando do `native/setup.c` (`/silent`, `/repair`, `/uninstall`, `/deferred`, `/purgedata`, `/nolaunch` e as demais).
- **Instalação:** registra o serviço (SCM), as tarefas de boot e AutoUpdate (Task Scheduler via COM, pelo crate `windows`) e as ACLs de `C:\ProgramData\SQLBackupAndFTPAuto`, e garante o WebView2 conforme acima. Substitui `Install-SQLBackupAndFTP-Auto.ps1`.
- **Nomes dos assets da release não mudam** (`SQLBackupAndFTP-AutoRunner-Setup-vX.Y.Z.exe`, `SHA256SUMS.txt`). O bootstrapper vai dentro do Setup, não como asset separado, para não quebrar a regra de uma linha por instalador no `SHA256SUMS.txt`.
- **MSI:** continua escrito em WiX. "MSI em Rust puro" não é recomendado: o MSI é um banco de dados declarativo, e o WiX gera e valida esse banco (ICE). O MSI executa o mesmo passo de WebView2, e o `native/msi-bridge.c` vira um executável Rust pequeno.
- **Desinstalação:** não remove o WebView2 Runtime, que é componente compartilhado do Windows.

## Critérios de aceite do M4

O protótipo implementa a tela principal do Manager em Tauri e é medido numa VM Windows Server 2016 por RDP, sem WebView2 instalado, e numa máquina Windows 11:

- o setup detecta a ausência, instala o WebView2 e abre a GUI; numa segunda execução, detecta e segue sem reinstalar;
- com a rede bloqueada, o setup conclui, o serviço conecta assim que a rede volta e a GUI mostra a mensagem de WebView2 indisponível;
- abertura fria e quente, memória total e tamanho do Setup medidos e registrados;
- Narrador lê todos os controles, e tudo funciona só com teclado;
- sem borrão em 100 %, 150 % e 200 % de escala;
- zero detecções no Windows Defender com os binários não assinados.

## Consequências

- O fim do PowerShell no cliente depende do M4. Se o Tauri não passar nos critérios de acessibilidade ou de funcionamento por RDP, o Slint é o plano B, pela comparação acima.
- O instalador Rust precisa passar pelo QA de setup (`Setup-Installer-QA.py`), adaptado ao novo binário e com um caso de WebView2 ausente.

## Fontes

- WebView2: [distribuição e detecção do runtime](https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution), [Evergreen x versão fixa](https://learn.microsoft.com/microsoft-edge/webview2/concepts/evergreen-vs-fixed-version), [instalação no Windows Server](https://learn.microsoft.com/en-my/troubleshoot/microsoft-edge/development/webview2-unexpected-install-windows-server), [chave ausente em instalação por usuário](https://github.com/MicrosoftEdge/WebView2Feedback/issues/2019).
- `/silent /install`: [guia da Microsoft para Intune](https://techcommunity.microsoft.com/t5/intune-customer-success/support-tip-bulk-installing-webview2-runtime-on-windows-10/ba-p/3678202). Não está na documentação de referência; o M4 confirma com o bootstrapper atual.
- Slint: [licença royalty-free](https://slint.dev/agreements/slint-royalty-free-license.pdf).
