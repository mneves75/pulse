# Auditoria e eliminação de Layout Shift (CLS) — Pulso Odonto

Medição realizada com `scripts/perf/measure.mjs` em Chromium real (`390×844` mobile e `1440×900` desktop) sobre o build de produção com banco demo isolado, além de verificação pós-interação (abertura e navegação no `BookingDrawer`, `Receber pela consulta` e abas do `PatientDrawer360`).

## Resumo antes → depois

| Métrica | Antes | Depois | Variação |
| --- | --- | --- | --- |
| CLS máximo desktop (14 páginas) | `0.6003` (`/admin/financeiro`) | `0.0003` | `-99.95%` |
| CLS máximo mobile (14 páginas) | `0.1738` (`/admin/atendimentos`) | `0.0009` (`/admin/agenda` `0.001`, demais `0.000`) | `-99.48%` |
| CLS interativo (`BookingDrawer`) | — | `0.0000` | — |
| CLS interativo (`Receber` modal) | — | `0.0003` | — |
| Peso total transferido integrado (desktop / mobile vs `37129cc`) | `18.748 KB` / `18.538 KB` | `2.867 KB` / `2.840 KB` | `-84.7%` |
| CSS (`src/styles/*.css`) | `18.294` linhas em 31 arquivos | `6.564` linhas em 6 arquivos | `-64.1%` |

## Achados, causa raiz e correção por tela

| Tela | CLS antes (M / D) | Causa raiz | Correção aplicada | CLS depois (M / D) |
| --- | --- | --- | --- | --- |
| `/admin/financeiro` | `0.000 / 0.6003` | `FinancePainelView`, `PixDaClinica` e `GastosIaCard` eram montados assincronamente acima de `.split-8-4`, empurrando extrato e formulário lateral (~545 ms após paint). | Busca unificada em `Promise.all` + estado único de esqueleto enquanto `!painel` em `AdminFinance.tsx`, além de reserva explícita (`minHeight`) em `PixDaClinica.tsx` e `GastosIaCard.tsx`. | `0.000 / 0.000` |
| `/admin/atendimentos` | `0.1738 / 0.0352` | `at-kpis`, `.at-list` e o bloco `.at-caixa` na coluna lateral montavam depois da carga da fila, deslocando ações de cabeçalho e o painel de tarefas. Import estático de `PatientDrawer360` também atrasava o bundle inicial. | Esqueleto dimensional para linhas da fila e bloco `.at-caixa` em `AdminAtendimentos.tsx`; `PatientDrawer360` carregado via `React.lazy`. | `0.000 / 0.000` |
| `/admin/crm` | `0.1379 / 0.0009` | Estado de carregamento exibia texto curto antes das colunas do Kanban; em 390 px, `.crm-pipeline-bar` quebrava o badge de contagem para uma segunda linha quando `totalPipelineCents` carregava. | Esqueleto de 5 colunas com `minHeight: 420` em `AdminCrm.tsx`; `.crm-pipeline-total` estruturado em coluna fixa (`gap: 2px`) sem wrap tardio do badge em `admin-ops.css`; `PatientDrawer360` lazy. | `0.000 / 0.000` |
| `/admin/recuperacao` | `0.0967 / 0.0246` | Banner de WhatsApp desconectado e ação extra no cabeçalho eram inseridos acima de `.radar-impact-grid` e `.seg-tabs` após resposta assíncrona. | Remoção de inserções tardias acima da dobra em `AdminRadar.tsx`; abas e cartões renderizados em estrutura estável desde o primeiro frame. | `0.000 / 0.000` |
| `/admin/conversas` | `0.0778 / 0.0757` | Banner `.wa-banner-slim` e botões condicionais em `.wa-conv-actions` surgiam após fetch de `status`; `.sx-rail` e `.has-rail` alteravam o grid horizontal/vertical de `.wa-shell` quando `team` chegava. | Ações de cabeçalho estáveis (sem botão inserido tardiamente), esqueleto de `.wa-shell` mantido até `!team \|\| loadingList` resolver e `.sx-rail` mobile com altura fixa (`78px`, `overflow-y: hidden`) em `clinical-care.css`. | `0.000 / 0.000` |
| `/admin/agenda` | `0.000 / 0.0529` | `.ag-waiting-panel` crescia de altura quando a lista da sala de espera carregava acima de `.ag-toolbar`; no mobile, `.ag-subline` adicionava trecho condicional de risco e quebrava `.ag-header-actions`. | `.ag-toolbar` movido para cima de `.ag-waiting-panel`, `.ag-subline` mantido em resumo conciso de uma linha e `.ag-waiting-empty`/`.ag-waiting-strip` fixados na mesma altura (`176px`) em `AdminAgenda.tsx` + `admin-ops.css`. | `0.001 / 0.000` |
| `/admin/configuracoes` | `0.0213 / 0.000` | Pílula assíncrona `.cfg-pill` era inserida em `.cfg-bloco-head` após leitura do status do WhatsApp e crescia com `"Aguardando leitura do QR"`, re-quebrando a descrição em 390 px. | Pílula presente desde o estado inicial (`"Verificando"`) em `AdminConexoes.tsx` e grid responsivo em `admin-ops.css` colocando `.cfg-bloco-status` em linha dedicada abaixo de `640px`. | `0.000 / 0.000` |
| `/` (Site público) | `0.0007 / 0.0010` | Troca de fonte entre `@fontsource-variable/plus-jakarta-sans`, `Manrope` e `IBM Plex Mono`, além de cartões flutuantes `.cl-flutua` no hero. | Fonte variável única (`Manrope Variable` auto-hospedada em `woff2`, subset latin, `font-display: swap`), `@font-face` fallback ajustado (`Manrope Fallback` com `size-adjust: 100.4%`, `ascent-override: 103.5%`, `descent-override: 28%`, `line-gap-override: 0%`), `font-size-adjust: from-font`, `tabular-nums`, dimensões explícitas em imagens e remoção de `.cl-flutua`. | `0.000 / 0.000` |

## Garantias transversais aplicadas

- `html { scrollbar-gutter: stable; overflow-x: clip; font-size: 100%; }` em `src/styles/base.css` evita saltos por aparecimento de barra de rolagem entre rotas e mantém o piso legível (`>= 12px`) em toda a UI.
- Números, valores em R$, horários e contadores usam `font-variant-numeric: tabular-nums` + `white-space: nowrap` (`.num`, `.mono`, `.cstat-value strong`, `.rel-kpi-val`), eliminando quebra no meio de valores monetários.
- `PatientDrawer360` isolado com `React.lazy` nos pontos de entrada (`AdminAtendimentos`, `AdminPacientes`, `AdminCrm`, `AdminConversas`), reduzindo o carregamento inicial e mantendo `.p360-tabs` sem recorte via `@ui-sdk/react/tabs` com `flex-wrap: wrap`.
