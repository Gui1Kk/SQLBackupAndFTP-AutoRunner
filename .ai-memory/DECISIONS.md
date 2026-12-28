# Decisões

## 2026-12-09 — Download do Windows no domínio da Central

- A Central entrega o instalador Windows como anexo. O servidor consulta a API do GitHub e recorre à tag indicada pela página oficial de releases em caso de falha. A resposta pública usa `no-store` para evitar que o navegador reutilize um download antigo.

## 2026-11-27 — Service worker na Central Web

- **Escolha:** `sw.js` guarda em cache só a casca do painel (página, `app.js`, `app.css`, `docs-theme.js` e logo). API, GraphQL, downloads e WebSocket nunca são interceptados. O arquivo é servido com `no-cache`.
- **Consequência:** a `VERSION` do `sw.js` precisa acompanhar o `?v=central-web-N` dos HTMLs. Nenhum teste verifica isso hoje.
- **Evidência:** PR #71.

## 2026-11-27 — Senha mínima de 6 caracteres

- **Escolha:** o mínimo caiu de 12 para 6 a pedido do mantenedor. O limite de tentativas de login do Better Auth continua ativo.
- **Evidência:** PR #69.

## 2026-11-27 — Empresa (tenant) acima das organizações

- **Modelo:** `ar_tenants` (empresa, com `status` e `access_expires_at`), `ar_organizations.tenant_id` e `ar_tenant_members` (um usuário, uma empresa, um papel). As organizações viram filiais/agrupamentos de clientes dentro da empresa.
- **Escopo:** `resolveOrganizationScope` devolve sempre a lista de organizações da empresa (nunca `null`); o SQL usa `($n::uuid[] is null or organization_id = any($n::uuid[]))`, onde `null` fica só para chamadas internas. O dono recebe lista vazia: não vê dados de clientes.
- **Acesso:** data e inativação por empresa (também valem para chaves de API); inativação individual por usuário. `ar_account_profiles.access_expires_at` (migration 005) ficou sem uso.
- **Quem faz o quê:** dono = empresas + usuários de qualquer empresa; Administrador (`support_admin`) = organizações e usuários da própria empresa. `ar_user_roles` fica só como legado da migração.
- **Slugs de organização** levam sufixo da empresa para "Matriz" poder existir em várias empresas sem revelar nomes de outra empresa.

## 2026-11-27 — Administrador único fixado no código

- **Problema:** a conta criada pelo bootstrap (usada pela Alpha) tinha `platform_owner` em `ar_user_roles` e via o painel Administrador e todas as organizações.
- **Escolha:** `platform_owner` vem só de `isPlatformOwnerEmail` (SHA-256 do e-mail do dono em `services/shared/src/platform-owner.ts`). `getPrincipal`, criação de organização, isenção de bloqueio, Central de Contas, painel admin e gateway de tempo real usam o pin. Nenhuma linha do banco concede o papel, então nem uma escrita indevida no banco promove outra conta; trocar o dono exige mudança de código e deploy.
- **Hash em vez do e-mail em texto:** o repositório é público.
- **Migration 006** desativa linhas `platform_owner` de outras contas.

## 2026-11-26 — Titularidade: Guilherme Gonçalves Dalanhol é o dono; Alpha Software é cliente

- **Escolha:** licença, README, SECURITY, metadados dos executáveis (`CompanyName`, `LegalCopyright`), `Manufacturer` do MSI, `Publisher` em Programas e Recursos, rodapé do Manager e documentos de produto passam a indicar Guilherme Gonçalves Dalanhol como dono, administrador e desenvolvedor. A Alpha Software passa a ser cliente licenciada.
- **Mantido por compatibilidade:** o texto `Alpha Software` em caminhos (`Program Files`, `HKLM/HKCU\Software\Alpha Software\...`, `\Alpha Software\` no Agendador), nomes de mutex, namespaces .NET, AppUserModelID e na semente do `UpgradeCode` do MSI. Trocar exige migração de registro, tarefas e identidade dos agentes; sem ela, upgrades e agentes matriculados quebram.
- **Fora do repositório:** o domínio `alpha-autorunner.vercel.app` (Vercel) e o nome da organização "Alpha Software" já gravada no banco de produção, que agora representa o cliente.

## 2026-11-26 — Contas criadas pelo administrador da plataforma

- **Escolha:** sem cadastro público; o cliente fala com o dono pelo WhatsApp (QR Code e link `wa.me/qr` fixos no card de contato; sem variável de ambiente e sem o número no repositório público) e o `platform_owner` cria a conta no painel **Administrador**.
- **Acesso por usuário:** `ar_account_profiles.access_status` (`active`/`inactive`) e `access_expires_at` (fim do dia escolhido, horário de Brasília). O hook `databaseHooks.session.create.before` do Better Auth recusa o login; `getPrincipal`, `requireAccount` e o gateway de tempo real derrubam sessões já abertas.
- **Sem plugin `admin` do Better Auth:** ele exigiria novas colunas em `"user"`/`"session"` via `auth migrate`; usamos `auth.$context.internalAdapter` (`createUser`, `linkAccount`, `updatePassword`), o mesmo caminho do plugin.
- **Uma organização por conta de cliente** (`ar_user_roles`), coerente com a resolução do papel em `getPrincipal`.
- **O `platform_owner` nunca é bloqueado**, para o dono não se trancar fora.

## 2026-11-26 — Central de Contas (#51): escopo e armazenamento

- **Escolha:** perfil PF/PJ em `ar_account_profiles` e avatar sanitizado em `ar_account_avatars` (`bytea` no PostgreSQL), sem FK para a tabela `"user"` do Better Auth porque o `auth migrate` roda depois dos scripts de init no Docker.
- **Sanitização sem dependência nova:** o avatar não é re-encodado; o arquivo é reconstruído com allowlist de chunks/segmentos (PNG, JPEG, WebP), limite de 512 KB e 4096 px, e bytes após o fim da imagem descartados.
- **Sessões:** listagem e revogação próprias (`/api/v1/account/sessions`) direto na tabela `"session"`, para nunca devolver tokens do Better Auth ao navegador.
- **CNPJ:** aceita o formato alfanumérico (IN RFB 2.229/2024, emitido desde julho de 2026).
- **Adiado:** redefinição de senha por e-mail, verificação de e-mail e convites dependem de um provedor de e-mail (decisão de produto pendente); 2FA/TOTP e gestão de usuários por organização ficaram para a parte 2 da issue.
- **Evidência:** 20 checks de integração contra PostgreSQL 17 local, fluxo completo no navegador e testes unitários.

## 2026-11-26 — Religar o GitHub Actions

- **Contexto:** o `qa.yml` estava desligado de propósito (`if: false`, apenas `workflow_call`), e os testes V301 exigiam isso.
- **Escolha:** CI em push na `main` e em PRs, com permissão `contents: read`, um job Ubuntu (Control Plane) e um job Windows (nativo e pacotes); o exit code de cada comando nativo é verificado. O V301 passou a exigir o CI ligado.
- **Motivo:** ambiente Windows limpo e menos QA manual.
- **Consequência:** depende de a conta GitHub não estar bloqueada por cobrança, o que hoje está.
- **Evidência:** PR #26.

## 2026-11-26 — Typecheck real e bloqueante

- **Escolha:** `typescript` 7.0.2 e `@types/node` 24 como devDependencies, `npm run typecheck` com `tsc`, sem `noCheck` e com `strict: false`. O passo é bloqueante desde que o número de erros chegou a zero.
- **Evidência:** PRs #26 e #29.

## 2026-11-26 — `@vercel/functions` como dependência

- **Contexto:** a REST e o GraphQL importavam `waitUntil` dinamicamente, mas o pacote não estava instalado, então o import sempre falhava em silêncio.
- **Escolha:** adicionar o pacote com versão exata (3.11.4).
- **Consequência:** o drain de webhooks pós-resposta é entregue ao `waitUntil` em vez de segurar a função.
- **Evidência:** PR #29.

## 2026-11-26 — Segredos de comandos de job

- **Contexto:** o #24 gravava o payload redigido, o que impediria o agente de receber as senhas dos jobs; o #28 gravava cifrado, mas calculava o hash sobre o texto puro.
- **Escolha:** gravar o payload cifrado (`sealCommandPayload`) e calcular o hash de idempotência sobre o payload redigido. O gateway decifra no envio e apaga os segredos ao concluir, expirar ou falhar.
- **Evidência:** merge do PR #28.

## 2026-11-26 — Formato `v2` dos segredos de webhook

- **Escolha:** AES-256-GCM com chave derivada por HKDF e AAD fixa; o `v1` (SHA-256 da chave, sem AAD) continua legível para os registros antigos.
- **Evidência:** PR #24 (commit `06ec53d`).

## 2026-11-26 — Fluxo Git

- **Escolha:** uma branch por tarefa, PR e merge commit; apagar a branch após o merge e manter só a `main`.
- **Motivo:** pedido explícito do usuário.

## 2026-11-26 — Proposta da arquitetura 4.x (status: Proposto)

- **Escolha:** 4.0 migra só agente (serviço Windows), descoberta e CLI (boot e updater) para Rust; GUI, instalador e MSI ficam para a 4.5. Um único updater e um único agendador (tarefa AutoUpdate). Protocolo continua `protocolVersion = 1`.
- **Conectividade 4.5:** gateway persistente em vez de P2P; a exigência de o relay não ler segredos é resolvida com E2EE por campo (HPKE para a chave do agente) e comandos assinados pelo servidor.
- **Riscos registrados:** `tiberius` não conecta sem TCP (SQL Express padrão); WebView2 não é garantido no Windows Server; proxy do serviço `SYSTEM` precisa de WinHTTP.
- **Evidência:** `docs/4.x/`, issues #39 e #40.

## 2026-11-26 — Tauri descartado para a GUI da 4.5 (revoga a decisão anterior)

- **Escolha:** a GUI da 4.5 não usa Tauri/WebView2. Volta o protótipo do M4 entre Slint (renderizador por software) e Win32 nativo.
- **Motivo:** o WebView2 é o motor do navegador (Chromium, vários processos), incompatível com as metas de abertura, memória e "sem runtime pesado".
- **Evidência:** `docs/4.x/ADR-007-V45-GUI-INSTALADOR.md`.

## 2026-12-28 — Instalador em Inno Setup e MSI em WiX 5

- **Contexto:** o Setup em C com ZIP anexado executava PowerShell elevado, o que gerava falsos positivos de antivírus e um assistente difícil de manter.
- **Escolha:** Inno Setup 6.7.3 (`installer/AutoRunner.iss`) e WiX 5.0.2 (`installer/AutoRunner.wxs`), compilados por `Build-Release.py`. O instalador não executa PowerShell; as tarefas são registradas pela API COM do Agendador.
- **Identidade:** `AppId` `{6B0D2B3E-5A0C-4C1B-9B55-0C9A6F0E7D31}` e `UpgradeCode` `{2F689305-39C8-4D21-9AA0-E0BE43D3FA4B}` são permanentes.
- **Automação em `ProgramData`:** passa a ser alinhada pela tarefa AutoUpdate (`Check-Updates.ps1`), que chama o reparo com rollback. O instalador só dispara a tarefa.
- **Modo silencioso:** os updaters 3.x usam só `/silent`, como `SYSTEM`. O Inno proíbe o Setup de se reabrir com outros parâmetros, então o script registra no log e sai com código de erro em vez de abrir mensagens.
- **Consequências:** o build nativo só existe no Windows; o MSI não é reproduzível byte a byte; `Upgrade-Transaction-Model.py` saiu junto com a transação de pastas do assistente antigo e deu lugar a `tests/Setup-Lifecycle-QA.ps1`.
- **Evidência:** issue #74, release v3.8.0.
