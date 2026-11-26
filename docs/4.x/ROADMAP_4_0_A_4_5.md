# Roadmap 4.0.0 → 4.5.0

**Status:** Proposto
**Issues:** #39 e #40

Cada marco termina num PR com QA local registrado (o CI continua bloqueado por cobrança) e só começa depois que o anterior estiver na `main`. Os números são metas até serem medidos no marco indicado.

| Marco | Entrega | Critério de aceite |
|---|---|---|
| **M0 — Protótipos** | workspace `crates/` com `rust-toolchain.toml` e `Cargo.lock`; protótipos de descoberta, DPAPI e SQL Server | a descoberta no Rust devolve o mesmo JSON que `Get-SqlBakJobs` na máquina `SUPORTE-05`; `CryptUnprotectData` lê o `SecretProtected` gravado pela 3.5.1; o ODBC conecta, ou não, numa instância Express sem TCP (resultado registrado em ADR); tamanho e tempo de início medidos e as metas do ADR-005 confirmadas ou corrigidas |
| **M1 — `autorunner-core` e `autorunner-cli`** | `discover --json`, `run-boot`, `update check/apply` | teste de paridade com o Core PowerShell; a política de assinatura do updater coberta por testes (sem assinatura → sem assinatura, mesma impressão digital, rollover por Subject); nenhuma abertura do `context.db` com escrita (teste) |
| **M2 — `autorunner-agent`** | serviço Windows, protocolo v1, fila e cancelamento, cache com `pendingDelivery` | fixtures de contrato aprovadas pelo Rust e pelo `validateEnvelope`; heartbeat nunca atrasa mais que 1 s durante um job longo; queda forçada do WSS a cada 300 s sem perder resultados |
| **M3 — Release 4.0.0** | setup 4.0 (ainda o `setup.c`) migra da 3.5.x; Manager PowerShell chama a CLI | homologação em VM limpa: instalação, upgrade a partir da 3.5.1 sem nova matrícula, backup no boot, CRUD de job pela Central, auto-update e rollback forçado para a 3.5.1. Com as métricas de reconexão e latência de despacho de 2 semanas em produção, decidir se o Realtime muda de host |
| **M4 — Protótipo de GUI em Tauri** | tela principal do Manager em Tauri 2; setup que instala o WebView2 quando falta e segue quando já existe | critérios do ADR-007 medidos em Windows Server 2016 via RDP, sem WebView2, e em Windows 11; metas de abertura e memória recalibradas com os valores medidos |
| **M5 — Gateway Realtime Rust** | `crates/protocol` compartilhado; gateway `axum` no deploy persistente | latência de despacho p95 menor que a da Vercel medida no M3; reconexões por hora próximas de zero; agentes 4.0 conectam sem mudança |
| **M6 — E2EE e comandos assinados** | chaves Ed25519/X25519 por agente, HPKE nos campos secretos, assinatura do servidor | o servidor não tem senha de SQL ou FTP em claro em memória, banco ou log (teste com segredos marcados); replay e comando forjado recusados pelo agente (teste); agentes 4.0 sem chave continuam funcionando até atualizar |
| **M7 — Release 4.5.0** | GUI Tauri e instalador Rust com WebView2, MSI via WiX, fim do PowerShell no cliente | instalador < 15 MB; WebView2 instalado quando falta e preservado quando existe, na instalação e no update; zero `powershell.exe` iniciado pelo produto (monitorado durante a homologação); upgrade a partir da 4.0.x e da 3.5.x; mesma homologação do M3 |

## Compatibilidade de protocolo

- A 4.0 e a 4.5 falam `protocolVersion = 1`. Os campos novos da 4.5 (chaves, assinatura, segredos cifrados) entram como campos opcionais do payload, e os agentes 4.0 os ignoram.
- Se um v2 for necessário, o servidor aceita v1 e v2 antes de qualquer agente enviar v2, e o v1 só é removido quando nenhum agente ativo o usar.

## Pontos de decisão do produto

São decisões da Alpha Software, não técnicas:

1. **Assinar os binários a partir da 4.0?** Reduz falsos positivos, mas é irreversível: pela política do updater, todas as releases seguintes precisam ser assinadas pela mesma cadeia.
2. **GUI:** decidido em 2026-11-26 que será Tauri 2 com WebView2 (ADR-007). O Slint é o plano B se o Tauri falhar no M4; nesse caso, decidir entre a atribuição do Slint e a licença comercial.
3. **Plano da Vercel e host do Realtime**, depois das métricas do M3.
