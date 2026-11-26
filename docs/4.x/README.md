# Arquitetura 4.x — migração para Rust

Auditoria de arquitetura das versões 4.0.0 e 4.5.0, pedida nas issues #39 e #40. Os documentos estão em estado **Proposto**: nenhum código Rust existe ainda no repositório.

| Documento | Issue | Conteúdo |
|---|---|---|
| [ADR-005 — Fronteira da migração parcial (4.0.0)](ADR-005-V4-FRONTEIRA-RUST.md) | #39 | o que vai para Rust na 4.0 e o que fica para a 4.5, mapa de crates, metas de performance, Realtime na Vercel, migração e rollback |
| [ADR-006 — Conectividade: P2P x gateway persistente (4.5.0)](ADR-006-V45-CONECTIVIDADE.md) | #40 | WebRTC, iroh e gateway comparados por cenário de rede, modelo de ameaças, E2EE, RBAC e auditoria |
| [ADR-007 — GUI e instalador 100% Rust (4.5.0)](ADR-007-V45-GUI-INSTALADOR.md) | #40 | GUI em Tauri 2 com WebView2 garantido pelo instalador; comparação com Win32, Slint, egui e iced; instalador e MSI |
| [Roadmap 4.0.0 → 4.5.0](ROADMAP_4_0_A_4_5.md) | #39, #40 | marcos verificáveis, critérios de aceite e testes E2E |

Os ADRs continuam a numeração de `docs/3.0.0-RC/adr/` (ADR-001 a ADR-004), que segue em vigor.

## Como ler os números

- **Medido**: valor obtido numa máquina identificada, com o comando citado.
- **Relatado**: valor da issue, sem medição repetida nesta auditoria.
- **Meta**: valor-alvo. Vira compromisso só depois do protótipo do marco M0 do roadmap.

Versões de crates foram lidas na API do crates.io em 2026-11-26 (`max_stable_version`). Elas viram `Cargo.lock` no primeiro PR de código; até lá são referência, não pinagem.

## Invariantes herdadas

Tudo o que está em `AGENTS.md` ("Regras invariantes") continua valendo na 4.x, em especial:

- ADR-001: o agente só abre conexões de saída;
- ADR-002: nenhuma escrita em `context.db` ou `routines.db`; mutação de job só pela CLI oficial;
- AGT-04: validar o caminho da CLI antes de executá-la como `SYSTEM`;
- AGT-13: gravar o resultado no cache antes de enviá-lo;
- política de assinatura do updater: depois da primeira release assinada, todas as seguintes precisam ser assinadas pela mesma cadeia.
