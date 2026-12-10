# Progresso — Pulso Odonto v2

Plano: `docs/PLANO.md`. Estado dos checks: `tests.json`.

| Trilha | Estado | PR |
| --- | --- | --- |
| 0. Linha de base e controle (AGENTS.md, plano, init.sh) | feito | — |
| 1. Especialização odontológica | feito (95.982 → 75.917 linhas; public 13 MB → 2,5 MB) | #1 |
| 2. Fundação (dependências, suíte paralela, CI, E2E) | E2E feito (31/31); resto em andamento | — |
| 3a. Segurança (28 vetores) | pendente | — |
| 3b. Bytes e latência (hillclimb) | pendente | — |
| 3c. Máquinas de estado, TLA+, propriedades | pendente | — |
| 3d. Interface e layout shift | pendente | — |
| 4. Integração, docs, versão, merge, tag | pendente | — |

## Diário

- 2026-12-10 03:45 — clone de `mneves75/pulse` (= upstream `37129cc`); linha de base medida; Pulso original no ar em 127.0.0.1:4320 como fallback.
- 2026-12-10 04:30 — referência de bytes/latência do original (`scripts/perf/measure.mjs`, Slow 4G, cache desligado, 14 páginas, mediana de 2): celular 18.538 KB / 324 req / 112,4 s somados; desktop 18.748 KB / 113,1 s; pior CLS 0,600 (Financeiro desktop), 0,173 (Atendimentos celular).
- 2026-12-10 11:30 — PR #1 integrado. E2E no Chrome real (`tests/e2e`, desktop + Pixel 7): 31/31. Bug do upstream corrigido: o Pix do sinal sumia logo após agendar pelo site (efeito de reinício dependia de `services`/`professionals`). Campos SOAP ganharam rótulo.
