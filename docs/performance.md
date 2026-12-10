# Performance — Pulso Odonto

Medição congelada em Chrome real via `scripts/perf/measure.mjs` (cache desligado, perfil Slow 4G: 150 ms RTT, 1,6 Mbps descida, mediana de 3 execuções por página em 14 rotas × 2 viewports = 84 carregamentos por iteração).

## Resumo Geral (Baseline vs Final)

| Viewport | Métrica | Baseline | Final | Delta |
| --- | --- | ---: | ---: | ---: |
| **Mobile** | Total KB (14 pág.) | 17.309 KB | 2.681 KB | **-84,5%** |
| **Mobile** | Soma `settledMs` (pronto) | 103.168 ms | 33.308 ms | **-67,7%** |
| **Mobile** | Requisições totais | 324 | 239 | **-26,2%** |
| **Mobile** | Max CLS | 0,1738 | 0,1738 | 0,0% |
| **Mobile** | Erros | 0 | 0 | — |
| **Desktop** | Total KB (14 pág.) | 17.518 KB | 2.891 KB | **-83,5%** |
| **Desktop** | Soma `settledMs` (pronto) | 103.757 ms | 34.007 ms | **-67,2%** |
| **Desktop** | Requisições totais | 338 | 253 | **-25,1%** |
| **Desktop** | Max CLS | 0,6003 | 0,0757 | **-87,4%** |
| **Desktop** | Erros | 0 | 0 | — |

## Comparativo por Página

### Mobile (390×844)

| Página | Bytes (Base → Final) | Req | Pronto (Base → Final) | LCP | CLS |
| --- | --- | ---: | --- | --- | --- |
| `/` | 745 KB → 187 KB (-74,9%) | 8 → 11 | 4.859 → 2.269 ms (-53,3%) | 4.388 → 1.800 ms | 0,001 → 0,001 |
| `/admin/dashboard` | 952 KB → 212 KB (-77,7%) | 14 → 14 | 6.128 → 2.405 ms (-60,8%) | 5.192 → 1.688 ms | 0,000 → 0,000 |
| `/admin/agenda` | 934 KB → 179 KB (-80,8%) | 20 → 13 | 5.837 → 2.306 ms (-60,5%) | 4.976 → 1.632 ms | 0,000 → 0,000 |
| `/admin/atendimentos` | 2.012 KB → 197 KB (-90,2%) | 34 → 20 | 11.333 → 2.329 ms (-79,4%) | 10.644 → 1.192 ms | 0,174 → 0,174 |
| `/admin/pacientes` | 2.082 KB → 191 KB (-90,8%) | 35 → 17 | 11.530 → 2.271 ms (-80,3%) | 10.824 → 1.608 ms | 0,000 → 0,000 |
| `/admin/financeiro` | 1.035 KB → 202 KB (-80,5%) | 27 → 21 | 6.329 → 2.561 ms (-59,5%) | 5.156 → 1.668 ms | 0,000 → 0,000 |
| `/admin/conversas` | 2.061 KB → 195 KB (-90,5%) | 35 → 20 | 11.439 → 2.315 ms (-79,8%) | 10.896 → 1.788 ms | 0,078 → 0,078 |
| `/admin/crm` | 1.973 KB → 168 KB (-91,5%) | 26 → 12 | 10.989 → 2.255 ms (-79,5%) | 10.284 → 1.588 ms | 0,138 → 0,138 |
| `/admin/recuperacao` | 905 KB → 186 KB (-79,4%) | 18 → 16 | 5.665 → 2.275 ms (-59,8%) | 4.936 → 1.600 ms | 0,097 → 0,097 |
| `/admin/relatorios` | 912 KB → 188 KB (-79,4%) | 17 → 16 | 5.709 → 2.269 ms (-60,3%) | 5.240 → 1.796 ms | 0,000 → 0,000 |
| `/admin/contratos` | 906 KB → 189 KB (-79,1%) | 24 → 21 | 5.701 → 2.371 ms (-58,4%) | 5.004 → 1.700 ms | 0,000 → 0,000 |
| `/admin/servicos` | 873 KB → 173 KB (-80,2%) | 16 → 14 | 5.486 → 2.269 ms (-58,6%) | 4.832 → 1.612 ms | 0,000 → 0,000 |
| `/admin/site` | 955 KB → 214 KB (-77,6%) | 26 → 25 | 6.219 → 3.048 ms (-51,0%) | 5.080 → 1.800 ms | 0,000 → 0,000 |
| `/admin/configuracoes` | 964 KB → 199 KB (-79,4%) | 24 → 19 | 5.944 → 2.365 ms (-60,2%) | 5.264 → 1.688 ms | 0,021 → 0,021 |

### Desktop (1440×900)

| Página | Bytes (Base → Final) | Req | Pronto (Base → Final) | LCP | CLS |
| --- | --- | ---: | --- | --- | --- |
| `/` | 745 KB → 187 KB (-74,9%) | 8 → 11 | 4.770 → 2.393 ms (-49,8%) | 4.300 → 1.904 ms | 0,001 → 0,001 |
| `/admin/dashboard` | 968 KB → 228 KB (-76,4%) | 15 → 15 | 5.970 → 2.448 ms (-59,0%) | 5.052 → 1.712 ms | 0,000 → 0,000 |
| `/admin/agenda` | 950 KB → 195 KB (-79,5%) | 21 → 14 | 5.894 → 2.533 ms (-57,0%) | 5.036 → 1.856 ms | 0,053 → 0,053 |
| `/admin/atendimentos` | 2.028 KB → 213 KB (-89,5%) | 35 → 21 | 11.354 → 2.320 ms (-79,6%) | 10.628 → 1.636 ms | 0,035 → 0,035 |
| `/admin/pacientes` | 2.098 KB → 207 KB (-90,1%) | 36 → 18 | 11.619 → 2.333 ms (-79,9%) | 10.952 → 1.672 ms | 0,000 → 0,000 |
| `/admin/financeiro` | 1.051 KB → 219 KB (-79,2%) | 28 → 22 | 6.451 → 2.600 ms (-59,7%) | 5.276 → 1.704 ms | 0,600 → 0,000 |
| `/admin/conversas` | 2.077 KB → 211 KB (-89,8%) | 36 → 21 | 11.520 → 2.318 ms (-79,9%) | 11.032 → 1.828 ms | 0,076 → 0,076 |
| `/admin/crm` | 1.989 KB → 184 KB (-90,7%) | 27 → 13 | 11.053 → 2.255 ms (-79,6%) | 10.444 → 1.600 ms | 0,001 → 0,001 |
| `/admin/recuperacao` | 921 KB → 203 KB (-78,0%) | 19 → 17 | 5.740 → 2.327 ms (-59,5%) | 5.264 → 1.840 ms | 0,025 → 0,025 |
| `/admin/relatorios` | 928 KB → 204 KB (-78,0%) | 18 → 17 | 5.768 → 2.321 ms (-59,8%) | 5.084 → 1.652 ms | 0,000 → 0,000 |
| `/admin/contratos` | 922 KB → 205 KB (-77,8%) | 25 → 22 | 5.756 → 2.386 ms (-58,5%) | 5.060 → 1.696 ms | 0,000 → 0,000 |
| `/admin/servicos` | 890 KB → 189 KB (-78,8%) | 17 → 15 | 5.571 → 2.269 ms (-59,3%) | 4.896 → 1.612 ms | 0,000 → 0,000 |
| `/admin/site` | 971 KB → 230 KB (-76,3%) | 28 → 27 | 6.266 → 3.071 ms (-51,0%) | 4.892 → 1.628 ms | 0,000 → 0,000 |
| `/admin/configuracoes` | 980 KB → 215 KB (-78,1%) | 25 → 20 | 6.025 → 2.433 ms (-59,6%) | 5.340 → 1.760 ms | 0,000 → 0,000 |

## Iterações (`decision.tsv`)

| # | Hipótese | Alteração | Antes (mob / desk) | Depois (mob / desk) | Veredito |
| --- | --- | --- | --- | --- | --- |
| 1 | Pré-compressão `.br`/`.gz` em `dist/` + `node:zlib` para JSON/HTML | `scripts/precompress.mjs`, `package.json`, `server/index.mjs` | 17309KB/103168ms · 17518KB/103757ms | 5483KB/43494ms · 5693KB/44440ms | **kept** (-68,3% / -67,5% KB) |
| 2 | `Cache-Control: immutable` em `/assets/*` e `no-cache` em `index.html` | `server/index.mjs` | 5483KB/43494ms · 5693KB/44440ms | 5486KB/42683ms · 5696KB/43810ms | **kept** (política validada via `curl`) |
| 3 | Adiar `PatientDrawer360` nas 4 telas, `html2pdf.js` sob demanda e extrair `formatPhoneBr` | `AdminAtendimentos/Pacientes/Conversas/Crm`, `DocumentoClinico`, `src/lib/phone.ts` | 5486KB/42683ms · 5696KB/43810ms | 4418KB/36994ms · 4628KB/38459ms | **kept** (-19,5% / -18,8% KB) |
| 4 | Lazy-load simultâneo de `AdminShell`/`AuthGate`/`SessionLock`/`ClinicLandingPage` | `src/App.tsx`, `ClinicLandingPage.tsx` | 4418KB/36994ms · 4628KB/38459ms | 4456KB/45057ms · 4666KB/46136ms | **reverted** (+310 reqs em micro-chunks de ícones) |
| 5 | Converter `pulsinho.png` → `pulsinho.webp` (7,3 KB) e recomprimir `clinica/*.webp` (<=960px) | `public/pulsinho.*`, `public/clinica/*.webp`, `PulsoLogo.tsx`, `PrimeiroAcesso.tsx` | 4418KB/36994ms · 4628KB/38459ms | 3108KB/34892ms · 3318KB/35512ms | **kept** (-29,7% / -28,3% KB) |
| 6 | Consolidar ícones `lucide-react` no Rolldown + lazy-load `ClinicLandingPage`, `BookingDrawer`, `PrimeiroAcesso` | `vite.config.ts`, `src/App.tsx`, `ClinicLandingPage.tsx` | 3108KB/34892ms · 3318KB/35512ms | 2876KB/33825ms · 3086KB/34032ms | **kept** (-7,5% / -7,0% KB, -12 reqs) |
| 7 | Buscar `/api/admin/overview` só no dashboard e embutir `primeiroAcesso` em `/api/admin/context` | `server/routes-admin.mjs`, `src/lib/api.ts`, `src/App.tsx` | 2876KB/33825ms · 3086KB/34032ms | 2785KB/33176ms · 2994KB/33377ms | **kept** (-25 reqs/viewport) |
| 8 | Remover fetch duplicado de transações/studio no Financeiro e adiar `payers` na Agenda | `routes-growth.mjs`, `PixDaClinica`, `AdminFinance`, `AdminAgenda` | 2785KB/33176ms · 2994KB/33377ms | 2776KB/33100ms · 2986KB/33313ms | **kept** (-3 reqs, -9 KB) |
| 9 | Quantizar `public/favicon-64.png` (8.030 B → 1.500 B) | `public/favicon-64.png` | 2776KB/33100ms · 2986KB/33313ms | 2687KB/32943ms · 2897KB/33533ms | **kept** (-89 KB/viewport) |
| 10 | Desacoplar `EXAME_STATUS_LABEL`/`fileToBase64` de `ExamesPanel` e sincronizar carga inicial do Financeiro | `src/lib/exames-utils.ts`, `ExamesPanel`, `AdminFinance` e chamadores | 2687KB/32943ms · 2897KB/33533ms | 2681KB/33308ms · 2891KB/34007ms | **kept** (CLS desktop 0,600 → 0,076) |

## Medição Combinada Pós-Integração (`frame/v2`, todas as trilhas)

Comparado à linha de base original (`37129cc`, antes da especialização odontológica e otimizações):

| Viewport | Original (`37129cc`) | Integrado (`frame/v2`) | Redução | Max CLS | Erros |
| --- | --- | --- | ---: | ---: | ---: |
| **Mobile (390×844)** | `18.538 KB` / `324 req` / `112.445 ms` | `2.840 KB` / `251 req` / `35.455 ms` | **-84,7% bytes / -68,5% tempo** | `0,0009` | `0` |
| **Desktop (1440×900)** | `18.748 KB` / `338 req` / `113.096 ms` | `2.867 KB` / `252 req` / `35.599 ms` | **-84,7% bytes / -68,5% tempo** | `0,0003` | `0` |
