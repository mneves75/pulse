# Progresso — Pulso Odonto v2.0.0

Plano: `docs/PLANO.md`. Estado dos checks: `tests.json`. Histórico: `CHANGELOG.md`.

| Trilha | Estado | PR |
| --- | --- | --- |
| 0. Linha de base e controle (`AGENTS.md`, plano, `init.sh`) | feito | — |
| 1. Especialização odontológica | feito (95.982 → 61.396 linhas `server+src`; `public/` 13 MB → 1,9 MB) | #1 |
| 2. Fundação (Node 26 LTS, TS 7, Vite 8, suíte paralela, CI, E2E) | feito | #2 |
| 3a. Segurança (28 vetores) | feito (`docs/seguranca-triagem.md`, gate `mneves-security`) | #3 |
| 3b. Bytes e latência (hillclimb) | feito (-84,7% bytes, -68,5% tempo pronto; `docs/performance.md`) | #5 |
| 3c. Máquinas de estado, TLA+, propriedades | feito (13 máquinas em `server/estados.mjs`, 3 TLA+ `everystate`, `fast-check`) | #4 |
| 3d. Interface e layout shift | feito (CSS 18.294 → 6.588 linhas / -64,0%; `@ui-sdk/react`; CLS ≤ 0,0009; `impeccable` = 0) | #6 |
| 4. Poda (`cccc`), revisão cross-model, gate, release `v2.0.0` | feito | #7 |

## Diário

- 2026-12-10 03:45 — clone de `mneves75/pulse` (= upstream `37129cc`); linha de base medida.
- 2026-12-10 04:30 — referência de bytes/latência do original (`scripts/perf/measure.mjs`, Slow 4G, cache desligado, 14 páginas, mediana de 2): celular 18.538 KB / 324 req / 112,4 s somados; desktop 18.748 KB / 113,1 s; pior CLS 0,600 (Financeiro desktop), 0,173 (Atendimentos celular).
- 2026-12-10 11:30 — PR #1 integrado. Especialização odontológica e E2E 31/31. Bug do upstream corrigido no `BookingDrawer` (Pix sumia após agendar).
- 2026-12-10 14:31 — PR #2 integrado. Node 26 LTS, TS 7.0.2, Vite 8.4.1, Baileys 7.0.1, Lucide 1.87.0, suíte `node:test` paralela e CI.
- 2026-12-10 14:52 — PR #3 integrado. Endurecimento dos 28 vetores de segurança (`docs/seguranca-triagem.md`).
- 2026-12-10 14:59 — PR #4 integrado. `server/estados.mjs` (13 máquinas), 3 modelos TLA+ (`Agenda`, `Pagamento`, `Contratos`) + `*Broken.cfg` (exit 12), `fast-check` e job `spec` na CI.
- 2026-12-10 16:09 — PR #5 integrado. Hillclimb de performance (`docs/performance.md`).
- 2026-12-10 16:12 — PR #6 integrado. Consolidação CSS OKLCH, Manrope Variable única, `@ui-sdk/react`, CLS ≤ 0,0009 (`docs/layout-shift.md`), `impeccable` = 0.
- 2026-12-10 17:24 — Medição combinada integrada (`final-v2.json`): -84,7% bytes, -68,5% tempo pronto, max CLS 0,0009 (mobile) / 0,0003 (desktop), 0 erros. Poda `cccc` (82 → 79 → 81 testes após regressões da revisão Codex `gpt-6.2-sol`), 0 P0/P1 e 8 P2/P3 corrigidos. Versão congelada em `2.0.0`.
- 2026-12-10 17:53 — Rodada 2 do gate `mneves-security`: isolamento de cadastro em reservas públicas, aplicação de `enforcePatientScope` no modo `own` em prontuário/exames/anexos/propostas e normalização de caixa/barras nos limitadores públicos. Revalidado (`spec`, 81/81 unit, `typecheck`, `build`, 31/31 E2E, `impeccable` 0, `npm audit` 0).
- 2026-12-10 19:33 — Rodada 3 do gate `mneves-security` (autorizada): escopo `own` na fila clínica (`GET /fila` + `chamar`/`iniciar`/`finalizar`), `PATCH /proposals/:id`, `GET /exames` em SQL antes do `LIMIT 300`, `via_break_glass` em evoluções/adendos impedindo persistência pós-expiração, auditoria padrão de break-glass, `source = 'public_booking'` fora do match por telefone, contagem de `HEAD` no limitador de tokens e rejeição `400` de triagem > 2.000 chars. Revalidado (`spec`, 81/81 unit, `typecheck`, `build`, 31/31 E2E sem corrida, `impeccable` 0).
- 2026-12-10 20:05 — Fechamento da `v2.0.0` (Opção B): `POST /fila` excluindo `public_booking`/arquivados por telefone, redação fiel no changelog/docs e registro formal dos 2 waivers (`BG-PUBLIC-LINKS` e `BG-LIST-AUDIT`, válidos até `2027-01-10`) no evidenciário `.scratch/security-gate/`.
