# ADR-007 — GUI e instalador 100% Rust na 4.5.0

**Status:** Proposto
**Versão alvo:** 4.5.0
**Issue:** #40

> **Atualização (3.8.0):** o instalador deixou de ser PowerShell e C. O Setup usa Inno Setup e o MSI usa WiX 5, ambos sem PowerShell. As referências abaixo a `Setup-Wizard.ps1`, `setup.c` e `msi-bridge.c` são históricas.

## Contexto

Na 4.5 saem os últimos componentes PowerShell e C:

- `scripts/Manager.ps1` (2.247 linhas) e `scripts/Setup-Wizard.ps1` (1.246 linhas), em WinForms;
- `scripts/Install-SQLBackupAndFTP-Auto.ps1` (445 linhas);
- `native/setup.c` (504), `native/launcher.c` (234) e `native/msi-bridge.c` (109).

Restrições do produto:

- **Licença proprietária** (`LICENSE`, Guilherme Gonçalves Dalanhol): bibliotecas só GPL não servem.
- Roda em servidores de SQL Server, muitas vezes Windows Server acessado por RDP e sem GPU.
- O usuário pede abertura em menos de 150 ms e instalador de 10 a 15 MB sem runtime pesado.
- Acessibilidade (Narrador, teclado) e High-DPI.

## Comparação

Nenhum dos valores de tempo, memória ou tamanho foi medido nesta auditoria. A tabela compara propriedades documentadas; os números saem do protótipo do marco M4.

| Critério | Win32 nativo (`windows` 0.62.2) | Slint 1.19.1 | egui/eframe 0.37.0 | iced 0.14.0 | Tauri 2.12.7 (WebView2) |
|---|---|---|---|---|---|
| Licença para código proprietário | MIT/Apache | Royalty-free com atribuição (widget `AboutSlint` ou selo na página de download) ou licença comercial; GPLv3 não serve | MIT/Apache | MIT | MIT/Apache |
| Dependência de runtime | nenhuma | nenhuma | nenhuma | nenhuma | **WebView2**: vem no Windows 11; no Windows 10 e no Windows Server não é garantido. Exige bootstrapper (download na instalação) ou runtime fixo empacotado, que estoura o orçamento de 15 MB |
| Renderização em RDP ou VM sem GPU | GDI/controles do sistema | renderizador por software disponível | depende do backend (OpenGL ou wgpu); validar o fallback por software | `tiny-skia` como fallback por software | Chromium; funciona por software |
| Acessibilidade | UI Automation nativa dos controles comuns | AccessKit (confirmar Narrador no protótipo) | AccessKit | não confirmado nesta auditoria | a do Chromium |
| Aparência | nativa | própria, com estilo Fluent | própria, não nativa | própria | web |
| Custo de desenvolvimento | alto: layout e DPI na mão | médio: linguagem declarativa `.slint` | baixo para telas simples | médio | baixo para quem conhece web |

## Decisão

1. **Tauri/WebView2 fica de fora.** O WebView2 é o motor do navegador Edge (Chromium), com vários processos `msedgewebview2.exe` por janela; isso contradiz as metas de abertura, memória e "sem runtime pesado", e o runtime não é garantido no Windows Server, que é o alvo principal. Em 2026-11-26 o mantenedor chegou a escolher o Tauri, com o instalador garantindo o WebView2 (PR #41), e voltou atrás no mesmo dia por esse motivo.
2. **egui e iced ficam como reserva.** O egui tem aparência não nativa e redesenha a tela toda a cada interação. No iced, a acessibilidade não foi confirmada.
3. **Protótipo do M4 entre Slint (renderizador por software) e Win32 nativo.** Cada um implementa a tela principal do Manager: lista de jobs, status da tarefa e do serviço, conexão com a Central. Escolhe-se pelas medições, não por preferência.

Critérios de aceite do protótipo, medidos numa VM Windows Server 2016 por RDP e numa máquina Windows 11:

- abertura até a primeira janela utilizável < 150 ms (quente);
- working set < 40 MB;
- binário < 10 MB;
- Narrador lê todos os controles, e tudo funciona só com teclado;
- sem borrão em 100 %, 150 % e 200 % de escala, com PerMonitorV2;
- zero detecções no Windows Defender com o binário não assinado.

Se o Slint passar, o licenciamento royalty-free exige a atribuição. Isso é uma decisão de produto de Guilherme Gonçalves Dalanhol, que precisa ser registrada antes do primeiro release.

## GUI e serviço

A GUI roda como o usuário que a abriu (`asInvoker`, como o `launcher.manifest` de hoje) e chama `autorunner-cli.exe` para ler o estado. Ações de administrador pedem elevação por operação, como hoje.

O Named Pipe com o serviço (adiado no ADR-005) só entra se a GUI precisar de eventos ao vivo, com estas regras:

- DACL restrita a Administradores e `SYSTEM`;
- o serviço verifica o processo cliente;
- `FILE_FLAG_FIRST_PIPE_INSTANCE` contra squatting do nome.

## Instalador

- **EXE autoextraível em Rust** (`autorunner-setup.exe`):
  - substitui `native/setup.c` com `requireAdministrator`, como o `setup.manifest` de hoje;
  - payload num recurso PE, com o manifesto SHA-256 embutido e conferido antes de extrair;
  - extração para um diretório com ACL só de `SYSTEM` e Administradores, como o scratch privilegiado de hoje;
  - mantém as opções de linha de comando do `native/setup.c` (`/silent`, `/repair`, `/uninstall`, `/deferred`, `/purgedata`, `/nolaunch` e as demais), porque o updater e a documentação dependem delas.
- **Instalação:** registra o serviço (SCM), as tarefas de boot e AutoUpdate (Task Scheduler via COM, pelo crate `windows`) e as ACLs de `C:\ProgramData\SQLBackupAndFTPAuto`. Substitui `Install-SQLBackupAndFTP-Auto.ps1`.
- **Nomes dos assets da release não mudam** (`SQLBackupAndFTP-AutoRunner-Setup-vX.Y.Z.exe`, `SHA256SUMS.txt`). O updater da 4.0 precisa reconhecer o instalador da 4.5.
- **MSI:** continua escrito em WiX. "MSI em Rust puro" não é recomendado: o MSI é um banco de dados declarativo, e o WiX é a ferramenta que gera e valida esse banco (ICE). O `native/msi-bridge.c` vira uma ação personalizada ou um executável Rust pequeno.

## Consequências

- O fim do PowerShell no cliente depende do protótipo M4. Se nenhum candidato passar nos critérios, o Manager WinForms continua na 4.5, falando com a CLI Rust, e o "100% Rust" vai para depois.
- O instalador Rust precisa passar pelo QA atual de setup (`Setup-Installer-QA.py`), adaptado ao novo binário.

## Fontes

- WebView2: [distribuição do runtime](https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution), [instalação inesperada no Windows Server](https://learn.microsoft.com/en-my/troubleshoot/microsoft-edge/development/webview2-unexpected-install-windows-server), [Windows 10 sem runtime pré-instalado](https://blogs.windows.com/msedgedev/2022/12/14/delivering-microsoft-edge-webview2-runtime-to-managed-windows-10-devices/).
- Slint: [licença royalty-free](https://slint.dev/agreements/slint-royalty-free-license.pdf), [FAQ](https://raw.githubusercontent.com/slint-ui/slint/HEAD/FAQ.md).
