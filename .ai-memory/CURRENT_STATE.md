# Estado atual

Atualizado em 2026-11-26.

## Marco

- `main` em `359d6da` (merge do PR #29) mais os commits deste PR de documentação.
- Versão no código: **3.0.3** Stable. A última release publicada é a v3.0.3.
- As issues #5 a #19 estão todas fechadas pelos PRs #20 a #29.

## Confirmado

- `npm test`: 13/13. `npm run typecheck`: 0 erros, e o passo é bloqueante no CI.
- Suítes Python portáteis: sem falhas além da ausência dos `.exe`, que não foram compilados na máquina da revisão por falta de LLVM.
- `Invoke-QA.ps1` sem `-Integration`: 16 PASS; a única falha é a ausência do launcher `.exe`.
- O preview da Vercel do PR #29 foi publicado (`DEPLOYED`) e o code review do Codex não encontrou problemas.

## Bloqueios

- **GitHub Actions não inicia jobs**: "account is locked due to a billing issue". Só o dono da conta resolve. Enquanto isso, o job `windows-native` (build clang-cl, `Invoke-QA -Integration`, QA dos pacotes) nunca rodou no CI.

## Não verificado

- Build nativo e QA dos pacotes, que exigem clang-cl/lld-link.
- A migration 003 aplicada em Postgres real.
- A CLI real do SQLBackupAndFTP para os comandos de gestão de jobs.
- O drain de webhooks via `waitUntil` num deploy real.

## Próximo passo

Release **v3.5.0**:
1. bump de versão em todos os arquivos listados em `AGENTS.md`;
2. atualização do README, `CHANGELOG.md`, `docs/RELEASES.md`, `docs/NOTAS_DA_VERSAO.md`, `BUILDING.md` e `downloads/`;
3. build e QA completos no Windows com LLVM;
4. GitHub Release `v3.5.0` com os assets nos nomes exigidos pelo updater.
