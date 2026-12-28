# Histórico de versões

## 3.8.0 — Stable

Instalador novo em Inno Setup, sem PowerShell, com atualização automática a partir da 3.x e MSI de volta à release.

## 3.7.0 — Stable

Reduz características que geram falso positivo de antivírus e garante uma única entrada em Aplicativos instalados.

## 3.6.2 — Stable

Hotfix de conectividade: o cliente Windows passa a usar o domínio atual da Central (`autorunner-sql.vercel.app`) e reaproveita as matrículas existentes, sem novo token.

## 3.6.1 — Stable

Hotfix corrigindo o bloqueio por ACL ao executar scripts internos em subpastas (`scripts\Install-SQLBackupAndFTP-Auto.ps1`, `scripts\Uninstall-SQLBackupAndFTP-Auto.ps1`, `scripts\Update-AutoRunner.ps1`) pelo Remote Agent: `Test-AutoRunnerExecutionPathSecurity` passa a aceitar `-ProductRootPath` com `-AllowProductFullControlPolicy`, validando conformidade ADR-003 desde a raiz do produto e mantendo verificação estrita nos ancestrais acima dela e proteção contra reparse points.

## 3.6.0 — Stable

Entrega completa da issue `#47` (`PR #65`) — instalação/reconfiguração/reparo/validação/remoção remota da automação no boot, download direto de diagnóstico `.zip` via Central Web e listagem/download/exclusão de logs locais (`ProgramData\logs` + `logs\jobs`) — junto à correção final do `Exportar diagnóstico` no OneDrive Desktop, endurecimento do upgrade in-place preservando configurações e chave da Central, animações (`#50`) e Central de Contas/Admin (`#51`, `?v=central-web-15`).

## 3.5.4 — Stable

Corrige `$script:JobsCache` em runspaces remotos do agente (`getJobEnvironment`, `getJobLogs`, `createJob`, `updateJob`, `deleteJob`), normaliza `/` → `\` e arrays `.jobx` (`weekdays`/`databases`), libera apenas Cloud Files (`0x9000001A`) no destino do `Export-AutoRunnerDiagnostics` (Desktop em OneDrive), endurece updater/Setup (`-WindowStyle Hidden`, `/update`, validação `VERSION`), converte `schedule.startAt` entre UTC e horário local no editor de jobs e adiciona seleção em lote + confirmação por duplo clique em modais na Central Web (`?v=central-web-8`, `PR #52`).

## 3.5.3 — Stable

Preserva a subchave `RemoteAgent` no Registro durante upgrades/reparos (`Test-Path` antes de `New-Item -Force`), repara e reinicia a tarefa do Remote Agent automaticamente em toda atualização/abertura administrativa, valida identidade HKLM em `Install-RemoteAgentTask` e remove `scripts/Invoke-QA.ps1` dos caminhos obrigatórios de `Test-AutoRunnerManifest` em pacotes de produção (`PR #48`).

## 3.5.2 — Stable

Despacho confiável de comandos em produção na Vercel, fast-path de descoberta local, interface não bloqueante no Manager, fila assíncrona com cache em Runspaces no Remote Agent, consultas sob demanda de logs (`/api/v1/executions/:executionId/log`), filtros e resumo conciso por job em Execuções/Visão geral/Máquinas, exclusão em lote exclusiva de execuções remotas (`POST /api/v1/executions/delete`) e ativação do gate `PSScriptAnalyzer` no QA Windows (`PRs #43`, `#44`, `#45`).

## 3.5.1 — Stable

Correção da descoberta de jobs SQLite/CLI no SQLBackupAndFTP real, exclusão e bloqueio de jobs `Restore` no aplicativo Windows e na Central Web, e criação/edição inteligente de jobs pela Central Web (descoberta de instâncias SQL Server, teste de conexão e listagem de bancos, presets por destino, herança local de segredos e agendamento desligado por padrão).

## 3.5.0 — Stable

Release Stable com gestão remota de jobs do SQLBackupAndFTP pela Central Web (criar, editar, excluir e consultar logs via CLI oficial e leitura controlada sem mutação de SQLite), auto-update silencioso no boot e em intervalo aleatório de 2–6 horas pelo GitHub Releases, download dinâmico em `/download/windows`, correção de cursores PostgreSQL `timestamptz::text` no GraphQL e hardening completo de segurança, contratos e TypeScript (`PRs #20` a `#31`).

## 3.0.3 — Stable

Correção da matrícula no PowerShell 5.1, repetição de matrícula após falha de rede, exibição de organização/cliente em **Detalhes de ambiente** e preservação de nome/host após sincronização.

## 3.0.2 — Stable

Exibição contínua de **Instalar automação**, estabilização da leitura WebSocket no agente, busca/ordenação/modo escuro na Central, edição/exclusão segura no painel, renovação de segredos/API keys e documentação Scalar/webhooks.

## 3.0.1 — Stable

Primeira Stable da linha 3.x após homologação da 3.0.0-RC. Mantém o Control Plane, agente outbound e política FullControl da linha 3, corrigindo aplicação/validação de ACL, binder de `List<T>` no PowerShell, descoberta SQLite, layout responsivo e simplificação da configuração local.

## 3.0.0-RC

Release Candidate que introduziu o Control Plane com REST/OpenAPI/Better Auth, GraphQL/Webhooks, WebSocket, PostgreSQL, dashboard e Remote Agent. A homologação Windows encontrou defeitos de ACL, layout e salvamento de jobs que foram corrigidos na 3.0.1.

## 2.3.5 RC

Corrige os defeitos encontrados em Windows na 2.3.0: ACL excessivamente restritiva para execução/Shell, ícones e AppUserModelID, layout/DPI, falso `-1` na remoção. Adiciona detecção multi-origem do SQLBackupAndFTP, fluxo amigável quando o produto não está instalado e atualização integrada com confirmação e SHA-256.

## 2.3.0

Reestruturação de estabilidade que removeu o host .NET local e introduziu upgrade transacional. Testes reais encontraram problemas adicionais de ACL, abertura, identidade visual, DPI/layout e remoção; substituída pela 2.3.5 RC.

## 2.2.6

Tentou corrigir a atualização por renomeação atômica e melhorar o diagnóstico do Portable. Testes reais revelaram acesso negado ao mover a instalação e falha de inicialização do host .NET. Substituída pela linha 2.3.x.

## 2.2.5

Corrigiu manifesto do launcher, mutação do payload e barra lateral. Substituída após falhas reais de atualização.

## 2.2.4

Introduziu host .NET x64 e interface responsiva. Substituída após falhas de manifesto, integridade e layout.

## 2.2.3

Corrigiu falso positivo de ACL e reorganizou a interface.

## 2.2.2

Corrigiu ciclo de vida e primeira pintura da GUI.

## 2.2.1

Corrigiu sintaxe PowerShell 5.1 e navegação do tutorial.

## 2.2.0

Introduziu aplicativo instalado, Setup autoextraível e detecção multicamada.

## 2.1.0 RC

Primeira reestruturação ampla do runner.

## Política

Versões substituídas permanecem apenas para auditoria. Uma release só recebe status estável após os gates locais aplicáveis, Windows x64, instalação, atualização, ACL, tarefa, boot, backup e restauração reais. GitHub-hosted runners não são utilizados; o sentinel de workflow não possui gatilho autônomo e mantém todos os jobs desabilitados.
