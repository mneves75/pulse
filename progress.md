# Progresso — Pulso Odonto v2

Plano: `docs/PLANO.md`. Estado dos checks: `tests.json`.

| Trilha | Estado | PR |
| --- | --- | --- |
| 0. Linha de base e controle (AGENTS.md, plano, init.sh) | feito | — |
| 1. Especialização odontológica | feito (95.982 → 75.917 linhas; public 13 MB → 2,5 MB) | #1 |
| 2. Fundação (dependências Node 26 LTS, suíte paralela, CI, E2E) | feito (typecheck 0,85s; build 0,88s; unit 60/60 em 18,4s; E2E 31/31) | #2 |
| 3a. Segurança (28 vetores) | feito (71/71 unit; 31/31 E2E; `docs/seguranca-triagem.md`) | #3 |
| 3b. Bytes e latência (hillclimb) | feito (-84,5% bytes mobile / -83,5% desktop; -67% tempo pronto; `docs/performance.md`) | #5 |
| 3c. Máquinas de estado, TLA+, propriedades | feito (13 máquinas em `server/estados.mjs`; 3 TLA+ `everystate`; `fast-check`; 82/82 unit; 31/31 E2E) | #4 |
| 3d. Interface e layout shift | em integração | — |
| 4. Integração, poda, revisão, gate, docs, versão, merge, tag | pendente | — |

## Diário

- 2026-12-10 03:45 — clone de `mneves75/pulse` (= upstream `37129cc`); linha de base medida; Pulso original no ar em 127.0.0.1:4320 como fallback.
- 2026-12-10 04:30 — referência de bytes/latência do original (`scripts/perf/measure.mjs`, Slow 4G, cache desligado, 14 páginas, mediana de 2): celular 18.538 KB / 324 req / 112,4 s somados; desktop 18.748 KB / 113,1 s; pior CLS 0,600 (Financeiro desktop), 0,173 (Atendimentos celular).
- 2026-12-10 11:30 — PR #1 integrado. E2E no Chrome real (`tests/e2e`, desktop + Pixel 7): 31/31. Bug do upstream corrigido: o Pix do sinal sumia logo após agendar pelo site (efeito de reinício dependia de `services`/`professionals`). Campos SOAP ganharam rótulo.
- 2026-12-10 14:31 — PR #2 integrado. Node 26 LTS, TypeScript 7.0.2 (`typecheck` 0,85s), Vite 8.4.1 (`build` 0,88s), Express 5.3.0, Baileys 7.0.1, Lucide 1.87.0; `scripts/run-tests.mjs` substituído por 18 arquivos `tests/unit/*.test.mjs` em paralelo (`npm test` 60/60 em 18,4s); CI `.github/workflows/ci.yml`; `res.sendFile` com `root` explícito para worktrees; E2E 31/31.
- 2026-12-10 14:52 — PR #3 integrado. Endurecimento dos 28 vetores de segurança (`docs/seguranca-triagem.md`): agrupamento IPv6 `/64` e teto por clínica, limite de 404 em tokens públicos e entropia >= 96 bits, SPA fallback (404 em extensões e `%` malformado), `sandbox` + `nosniff` em arquivos servidos, rejeição 400 para type confusion JSON, cota de disco por clínica na mídia WhatsApp e isolamento por `clinic_id` na IA. Unit 71/71; E2E 31/31.
- 2026-12-10 14:59 — PR #4 integrado. `server/estados.mjs` (13 máquinas explícitas com HTTP 409), transações `BEGIN IMMEDIATE` contra double-booking e dupla criação de Pix/ativação de contrato, 3 modelos TLA+ em `spec/` (`Agenda`, `Pagamento`, `Contratos` + `*Broken.cfg` código 12 no `everystate`), `fast-check` (`tests/unit/estados-*.test.mjs`, `propriedades-dominio.test.mjs`) e `docs/estados.md`. Unit 82/82; E2E 31/31.
- 2026-12-10 16:09 — PR #5 integrado (`docs/performance.md`). Pré-compressão `.br`/`.gz` no build + `node:zlib` na API/HTML, cache imutável em `dist/assets`, lazy-loading de `PatientDrawer360`/`ClinicLandingPage`/`BookingDrawer`/`PrimeiroAcesso`/`html2pdf`/`Mouth3D`, otimização de imagens em `public/`, consolidação de ícones lucide no Rolldown e eliminação de fetches redundantes: -84,5% bytes mobile (17.309 → 2.681 KB), -83,5% desktop (17.518 → 2.891 KB), -67% tempo pronto. Unit 82/82; `spec` OK; E2E 31/31 em 26,5s.
