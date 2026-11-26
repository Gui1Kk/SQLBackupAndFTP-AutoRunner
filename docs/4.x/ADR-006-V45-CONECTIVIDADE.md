# ADR-006 — Conectividade da 4.5.0: P2P x gateway persistente

**Status:** Proposto
**Versão alvo:** 4.5.0
**Issue:** #40

## Contexto

Hoje o operador usa a Central no navegador. A Central fala REST/GraphQL com o Control Plane, e o Control Plane fala com o agente por um WSS que o próprio agente abre (ADR-001). A issue pede o transporte de menor latência possível entre operador e máquina cliente, comparando três arquiteturas, sem suposições otimistas.

## O que o navegador consegue fazer

Estes limites decidem a comparação:

- O navegador não abre sockets TCP ou UDP arbitrários. As opções são WebSocket, WebTransport e WebRTC.
- **WebTransport** é cliente → servidor (HTTP/3). O `serverCertificateHashes` dispensa um certificado público, mas o servidor continua precisando estar alcançável. Não atravessa NAT: um agente atrás de NAT não pode ser servidor WebTransport.
- **WebRTC DataChannel** é o único caminho P2P do navegador. Usa ICE com STUN para tentar conexão direta e TURN como relay quando não dá.
- **iroh no navegador é só relay.** A documentação do iroh diz que o build wasm não faz hole punching, porque o navegador não envia UDP para IPs arbitrários; todo o tráfego passa pelo relay, com criptografia ponta a ponta. Conexão direta por WebTransport ou WebRTC está listada como possibilidade futura, não suportada.

Consequência: com o operador no navegador, o iroh não oferece caminho direto. Ele vira um relay com E2EE, o que é equivalente à opção 3 com uma camada de criptografia a mais.

## As três opções

### 1. WebRTC DataChannel (navegador ↔ agente), com a Central como sinalização e TURN de reserva

- A Central troca as ofertas SDP e os candidatos ICE pelo WSS que já existe com o agente.
- Lado do agente em Rust: o `str0m` 0.26.0 é sans-IO e não traz cliente TURN; a coleta de candidatos e o TURN ficam por conta da aplicação. O `webrtc` (webrtc-rs) 0.21.1 traz um relayer TURN.
- Precisa de um servidor TURN operado pelo projeto ou contratado, com TURN sobre TLS na porta 443 para firewalls que só liberam HTTPS.
- O agente é um serviço `SYSTEM` atrás do proxy do cliente. TURN sobre TCP/TLS via `CONNECT` no proxy precisa ser implementado no agente.

### 2. iroh / QUIC P2P com relay

- Direto entre dois binários Rust (app desktop do operador ↔ agente), com hole punching e relay de reserva.
- Com o operador no navegador, é só relay (ver acima).
- Só traz ganho real se o produto passar a ter um app desktop de operador, o que não está no escopo.

### 3. Gateway Rust persistente (baseline)

- Um processo persistente (`axum` + `tokio-tungstenite`) recebe o WSS do agente e o WSS da Central, roteando por `agentId`.
- É a arquitetura de hoje, com duas mudanças: host persistente em vez de Functions com duração máxima, e uma única instância ou roteamento por agente, em vez de `LISTEN/NOTIFY` entre instâncias.
- Hosts possíveis: o deploy Docker com Caddy que já existe em `deploy/`, ou um container gerenciado.

## Matriz por cenário de rede

Lado do agente, que é o que importa: o navegador do operador costuma estar numa rede mais aberta que o servidor SQL do cliente.

| Cenário no agente | 1. WebRTC | 2. iroh (operador no navegador) | 3. Gateway WSS |
|---|---|---|---|
| (a) LAN direta com o operador | direto, menor latência | relay | via gateway |
| NAT cone | direto em geral | relay | via gateway |
| (b) NAT simétrico ou CGNAT | TURN | relay | via gateway |
| (c) UDP bloqueado | TURN sobre TCP/TLS 443 | relay (o relay do iroh usa HTTPS) | via gateway |
| (d) proxy HTTPS com inspeção SSL | **provável falha**: o proxy termina o TLS, e o tráfego TURN não é HTTP. Precisa de teste real | depende do proxy aceitar o upgrade WebSocket do relay | funciona se o proxy aceitar WebSocket; é o caminho de hoje (ADR-001) |

O que "direto" economiza: duas pernas de rede (navegador → gateway → agente) viram uma. Num gateway na mesma região do operador, a diferença fica na faixa de dezenas de milissegundos (**estimativa**, não medida). As operações do produto são executar job, ler logs, ler e gravar a config de job e testar conexão; cada uma leva de centenas de milissegundos a minutos no SQLBackupAndFTP e no SQL Server. O ganho do P2P fica abaixo do ruído dessas operações.

## Decisão

**Gateway persistente (opção 3) como arquitetura da 4.5.0.** P2P (opções 1 e 2) não entra na 4.5.

Motivos:

1. Funciona nos quatro cenários de rede, inclusive no proxy com inspeção SSL, onde o WebRTC provavelmente falha.
2. O ganho de latência do P2P é pequeno perto da duração das operações.
3. Com P2P, RBAC, auditoria, webhooks e histórico continuariam precisando do servidor. Seriam dois caminhos de comando para proteger em vez de um.
4. Operar TURN (ou relays iroh) é infraestrutura nova, com custo de banda, sem caso de uso que a pague.

**A exigência de que o relay não leia segredos é resolvida com E2EE no nível de campo, não com P2P** (ver abaixo).

Reabrir esta decisão se surgir um caso de uso que precise de banda alta ou interatividade contínua, por exemplo streaming de logs longos ou transferência de arquivos de backup. Nesse caso, o primeiro candidato é WebRTC com TURN, mantendo o gateway como caminho de controle.

## Segurança

### Identidade do agente

- Na matrícula, o agente gera um par de chaves Ed25519 (assinatura) e X25519 (cifragem) e envia só as públicas. A Central grava as chaves públicas junto do agente.
- A chave privada fica protegida por DPAPI `LocalMachine` na chave de Registro do agente, com a mesma ACL de hoje (`SYSTEM` e Administradores).
- Agentes 4.0 matriculados antes disso geram as chaves no primeiro `hello` da 4.5 e as registram pelo canal já autenticado pelo segredo atual.

### E2EE dos segredos

Hoje o servidor cifra o payload em repouso (`sealCommandPayload`), mas o decifra para enviar ao agente. Ele vê senhas de SQL e FTP em memória.

Na 4.5:

- o navegador cifra só os campos secretos (senha de SQL, senha de FTP, chaves de destino) para a chave X25519 do agente (HPKE, RFC 9180);
- o servidor recebe e guarda o texto cifrado; tipo de comando, máquina, job e operador continuam em claro;
- o agente decifra com a chave privada dele.

O que isso preserva:

- **RBAC:** a autorização usa os metadados, que o servidor continua vendo. `requirePrincipal` e `resolveOrganizationScope` rodam antes de qualquer consulta (API-05).
- **Auditoria:** `ar_audit_events` registra quem pediu o quê, sem os segredos; a redaction de hoje continua valendo para os campos não secretos.
- **Idempotência:** o hash continua sendo calculado sobre o payload redigido.

O que deixa de ser possível: o servidor validar o conteúdo dos segredos. A validação de formato passa a ser feita no navegador e no agente.

### Autorização assinada pelo servidor

- O servidor assina cada comando (Ed25519) com `commandId`, `agentId`, `type`, `expiresAt` e o hash dos campos.
- O agente verifica a assinatura com a chave pública do servidor, recebida na matrícula e fixada localmente.
- Mesmo um gateway comprometido não consegue forjar ou alterar comandos.

### Replay, revogação e rotação

- **Replay:** o agente recusa comandos expirados ou com `commandId` já presente no cache (a deduplicação de hoje, AGT-13). Ele também recusa comandos cuja assinatura não cubra o `agentId` dele.
- **Revogação:** `session.revoke`, que já existe, fecha a sessão. Com comandos assinados e de vida curta, revogar um operador tem efeito no próximo comando, sem depender do agente.
- **Rotação da chave do agente:** comando `rotateKeys` assinado; o agente gera um par novo, envia a pública e só descarta a antiga depois da confirmação do servidor.
- **Rotação da chave do servidor:** o agente aceita duas chaves públicas durante a janela de troca, e a nova chega assinada pela antiga.

### Modelo de ameaças

| Ameaça | Mitigação |
|---|---|
| Gateway ou relay comprometido lê segredos | E2EE dos campos secretos para a chave do agente |
| Gateway comprometido forja comando | assinatura do servidor verificada pelo agente |
| Replay de comando capturado | `expiresAt` curto e cache de `commandId` |
| MITM no TLS (proxy corporativo) | o TLS pode ser inspecionado, mas o conteúdo secreto continua cifrado e o comando continua assinado |
| SSRF por destino de webhook | proteção de hoje mantida (`services/shared/src/ssrf.ts`, DNS fixado) |
| Chave privada do agente roubada por um administrador local | fora do modelo: quem é administrador da máquina já controla o SQLBackupAndFTP |
| Operador revogado continua operando | comandos de vida curta, assinados por pedido |

### Operação sem operador conectado

Nada disso depende de um operador conectado:

- o backup no boot é local (tarefa agendada);
- `execution.completed`, `agent.offline` e o inventário chegam ao servidor pelo canal do agente;
- os webhooks saem do servidor.

Esse é mais um motivo contra o P2P como canal principal.

## Control Plane em Rust

Hoje são cerca de 6.600 linhas de TypeScript em `services/` e `api/` (`wc -l`), com 13 testes unitários, typecheck sem erros e deploy na Vercel funcionando.

**Decisão:** não reescrever REST e GraphQL em Rust na 4.5. Escrever em Rust só o **gateway Realtime**, que já vai mudar de host, compartilhando com o agente um crate `crates/protocol` (`serde`). O TypeScript valida os mesmos envelopes por JSON Schema gerado a partir desse crate, e os testes de contrato rodam dos dois lados.

Reescrever o REST (Better Auth, RBAC, OpenAPI e GraphQL com orçamento de fragments) troca código revisado e testado por código novo sem ganho para o usuário. Reavaliar só se o Node virar gargalo medido.

## Fontes

- iroh: [suporte a WebAssembly e navegador](https://docs.iroh.computer/deployment/wasm-browser-support).
- str0m: [ICE e TURN fora da biblioteca](https://docs.rs/crate/str0m/0.6.3/source/docs/ice.md); webrtc-rs: [documentação](https://docsearch.algolia.com/mcp/docs/repo/webrtc-rs/webrtc).
- HPKE: [RFC 9180](https://www.rfc-editor.org/rfc/rfc9180).
- Vercel: [limites de Functions](https://vercel.com/docs/functions/limitations).
