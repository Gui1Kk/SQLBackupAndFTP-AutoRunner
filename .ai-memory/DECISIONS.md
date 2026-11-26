# Decisões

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
