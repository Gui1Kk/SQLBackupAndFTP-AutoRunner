# Visão geral do projeto

## Objetivo e usuários

O SQLBackupAndFTP AutoRunner, de Guilherme Gonçalves Dalanhol (dono, administrador e desenvolvedor), garante que os jobs existentes do SQLBackupAndFTP rodem automaticamente após o boot do Windows. Ele também permite que a equipe de suporte (AlphaExpress) acompanhe e opere as máquinas dos clientes pela Central AutoRunner (https://alpha-autorunner.vercel.app).

Usuários:
- técnicos e clientes, que instalam o app Windows;
- operadores e suporte, que usam a Central (perfis `platform_owner`, `support_admin`, `support_operator`, `viewer` e `auditor`).

## Escopo

- Automação local: tarefa agendada como `SYSTEM`, runner, GUI de gestão (`Manager.ps1`), instalador e atualizador.
- Remote Agent: conexão outbound WSS, inventário, execução, criação, edição e exclusão de jobs via CLI oficial, logs nativos, diagnósticos e auto-update a cada 2–6h.
- Control Plane: REST, GraphQL, webhooks e WebSocket, com multi-tenancy por organização e cliente.

## Fora do escopo

- Escrever direto nos bancos internos do SQLBackupAndFTP (ADR-002).
- Expor portas na máquina do cliente: toda conexão é outbound.
- Assinatura Authenticode: as releases atuais não são assinadas.

## Linguagem do domínio

Organização → Cliente → Máquina → Agente → Job → Comando → Execução. Matrícula (enrollment) é o token temporário que vincula um agente a um cliente.

## Comandos e entradas principais

- Testes: `npm test`, `npm run typecheck` e as suítes Python listadas em `BUILDING.md`.
- Build: `python build/Build-Native.py --root .` seguido de `python build/Build-Release.py --root . --output dist`.
- QA nativo: `scripts/Invoke-QA.ps1 -Integration`, como administrador.
- Deploy independente: `deploy/windows/*.ps1` com `deploy/docker/docker-compose.yml`.

## Fontes canônicas

- Regras para agentes: `AGENTS.md`.
- Build e QA: `BUILDING.md` e `.github/workflows/qa.yml`.
- Arquitetura e ADRs: `docs/3.0.0-RC/` (`ARQUITETURA.md`, `CAPACIDADES_SQLBACKUPANDFTP.md`, `adr/`).
- Contratos: `contracts/openapi.yaml` e `contracts/schema.graphql`.
- Histórico: `CHANGELOG.md` e `docs/RELEASES.md`.
