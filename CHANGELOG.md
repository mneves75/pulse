# Changelog — Pulso Odonto

Todas as mudanças relevantes deste fork odontológico ficam documentadas aqui.

## [2.0.0] — 2026-12-10

### Especialização odontológica
- Remoção completa de fluxos não odontológicos: SUS/BPA/DATASUS, CNES, prefeituras, CIAP-2, SIGTAP, cardiologia (coração 3D/ECG), fisioterapia, corpo/vasos 3D, NEWS2, Agência e tour "novidades".
- Catálogo fechado de CID-10 odontológico (`K00`–`K14`, `S02.5`, `S03.2`) e 25 especialidades reconhecidas pelo CFO + validação de CRO.
- Clínica de demonstração odontológica fictícia (**Clínica Sorriso Demo**, 4 dentistas, odontopediatria, ortodontia e contratos mensais), marca branca e rótulo de papel **Auxiliar (ASB/TSB)**.
- `public/` reduzido de 13 MB para 1,9 MB.

### Plataforma, testes e CI
- Runtime atualizado para **Node.js 26 LTS** (`engines >= 26`, `Dockerfile` `node:26-alpine`), TypeScript 7.0.2 (`typecheck` em ~0,9 s), Vite 8.4.1 (`build` em ~0,8 s), React 19.3.1, Express 5.3.0, `@whiskeysockets/baileys` 7.0.1, Pino 10.4.0 e `lucide-react` 1.87.0.
- Suíte monolítica dividida em `tests/unit/*.test.mjs` paralela via `node --test` (81 testes aprovados) e suíte E2E no Chrome real em `tests/e2e/` (31 fluxos em desktop e celular).
- Poda de testes redundantes e de baixa complexidade cognitiva (`cccc <= 5` sem regex), mantendo cobertura integral de segurança, concorrência e invariantes.
- Workflow paralelo `.github/workflows/ci.yml` com jobs `typecheck`, `build`, `unit`, `spec` e `e2e`.

### Segurança
- Triagem e verificação dos 28 vetores de segurança (`docs/seguranca-triagem.md`):
  - Agrupamento IPv6 `/64` e teto por clínica nos limitadores públicos, login e falhas do webhook do WhatsApp.
  - Limite por IP(`/64`) em consultas inválidas (`404`/`401`) de tokens públicos e elevação da entropia de tokens/códigos públicos (`>= 96` bits).
  - Endurecimento do fallback SPA (404 para extensões/dotfiles e tratamento de `%` malformado) e `res.sendFile` com `root` explícito.
  - Isolamento de cadastro em reservas públicas (`public_booking` + rejeição de triagem > 2.000 caracteres), aplicação de escopo profissional (`own`) nas rotas clínicas (prontuário, fila, exames em SQL, anexos, criação/edição de propostas, break-glass sem persistência via evolução e auditoria em endpoints por paciente; consentimentos restritos à gestão) e normalização de caixa/barras/`HEAD` nos limitadores públicos.
  - Cabeçalhos `Content-Security-Policy: sandbox` e `X-Content-Type-Options: nosniff` em arquivos servidos, rejeição `400` para type confusion em JSON, cota de disco por clínica para mídias do WhatsApp e isolamento por `clinic_id` no histórico da IA.
  - Varredura de dependências (`npm audit`: 0 vulnerabilidades) e revisão cross-model independente.

### Máquinas de estado, TLA+ e propriedades
- Módulo `server/estados.mjs` com 13 máquinas de estado explícitas e erro HTTP `409` em transições ilegais (`docs/estados.md`).
- Correções de condições de corrida com transações `BEGIN IMMEDIATE` em agendamentos (`/admin`, `/api/v1`, `/public`), geração de Pix da fila, aceite de propostas, ativação de contratos e cancelamento de cobranças pendentes.
- 3 especificações TLA+ em `spec/` verificadas pelo `everystate` (`Agenda.tla`, `Pagamento.tla`, `Contratos.tla`, com configurações `*Broken.cfg` provando detecção de violações com código de saída `12`).
- Testes baseados em propriedades (`fast-check`) para transições, valores monetários em centavos/parcelas, Pix EMVCo + CRC16, ICS RFC 5545 e geração de horários livres.

### Performance e interface
- Otimização empírica (`docs/performance.md`): pré-compressão `.br`/`.gz` em `dist/`, compressão `node:zlib` na API/HTML com negociação de `q`/`q=0`, cache imutável em assets, lazy-loading de componentes pesados (`PatientDrawer360`, `Mouth3D`, `html2pdf.js`, `ClinicLandingPage`), otimização de imagens e eliminação de requisições redundantes.
  - Medição Slow 4G sem cache (14 páginas, mediana de 3): bytes transferidos reduzidos em **84,7%** (`18.538 KB → 2.840 KB` mobile; `18.748 KB → 2.867 KB` desktop) e soma dos tempos `pronto` reduzida em **68,5%**.
- Novo sistema visual OKLCH claro/escuro com fonte variável única (`Manrope Variable`), `tabular-nums`, adoção de `@ui-sdk/react` (`Tabs`, `Dialog`, `Switch`), CSS consolidado de 18.294 linhas (31 arquivos) para 6.588 linhas (6 arquivos, `-64,0%`), correção de quebra de valores monetários, abas da ficha e achados de layout (`impeccable detect`: 0 achados).
- Eliminação de layout shifts (`docs/layout-shift.md`): CLS máximo reduzido de `0,6003` para **`0,0003`** no desktop e de `0,1738` para **`0,0009`** no celular.
- Correção de bug do upstream onde o QR do Pix sumia imediatamente após agendar pelo site (`BookingDrawer.tsx`).
