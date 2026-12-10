# Máquinas de Estado, Modelos TLA+ e Invariantes — Pulso Odonto

Documento de referência da trilha de estados explícitos (`server/estados.mjs`), verificação formal com TLA+ / `everystate` (`spec/`) e testes de propriedade (`fast-check`).

## 1. Máquinas de estado explícitas (`server/estados.mjs`)

Todas as transições passam por `transition(machine, from, event)`. Qualquer transição fora da tabela lança `TransitionError` com **HTTP 409** (`code: "INVALID_TRANSITION"`) e mensagem em pt-BR.

### 1.1 `appointment` (`appointments.status`)
Escritores: `server/routes-public.mjs`, `server/routes-admin.mjs`, `server/fila.mjs`, `server/routes-growth.mjs`.
Estados terminais: `completed`, `no_show`, `cancelled`, `blocked`.

| Estado atual | Evento | Próximo estado | Origem / uso |
| --- | --- | --- | --- |
| `scheduled` | `confirm` | `confirmed` | Portal `/confirm/:token`, `confirm-deposit`, API v1, Radar |
| `scheduled` | `reschedule` | `confirmed` | Reagendamento pelo portal `/confirm/:token` |
| `scheduled` | `checkin` | `waiting` | Recepção `/appointments/:id/checkin` |
| `scheduled` | `call` | `called` | TV `/call-tv`, fila `/chamar` |
| `scheduled` | `start` | `in_progress` | Fila `/iniciar`, agenda |
| `scheduled` | `complete` | `completed` | Fila `/finalizar`, agenda |
| `scheduled` | `no_show` | `no_show` | Agenda |
| `scheduled` | `cancel`, `public_cancel` | `cancelled` | Agenda `DELETE`/status, portal `/confirm/:token` |
| `confirmed` | `confirm`, `reschedule` | `confirmed` | Confirmação idempotente / reagendamento |
| `confirmed` | `checkin` | `waiting` | Recepção |
| `confirmed` | `call` | `called` | TV / fila |
| `confirmed` | `start` | `in_progress` | Fila / agenda |
| `confirmed` | `complete` | `completed` | Fila / agenda |
| `confirmed` | `no_show` | `no_show` | Agenda |
| `confirmed` | `cancel`, `public_cancel` | `cancelled` | Agenda / portal |
| `waiting` | `confirm` | `waiting` | Confirmação pelo portal quando já chegou |
| `waiting` | `call` | `called` | TV / fila |
| `waiting` | `start` | `in_progress` | Fila / agenda |
| `waiting` | `complete` | `completed` | Fila / agenda |
| `waiting` | `no_show` | `no_show` | Fila `/nao-aguardou`, agenda |
| `waiting` | `cancel` | `cancelled` | Agenda (admin) |
| `called` | `confirm`, `call` | `called` | Portal / rechamada na TV |
| `called` | `start` | `in_progress` | Fila / agenda |
| `called` | `complete` | `completed` | Fila / agenda |
| `called` | `no_show` | `no_show` | Fila `/nao-aguardou`, agenda |
| `called` | `cancel` | `cancelled` | Agenda (admin) |
| `in_progress` | `complete` | `completed` | Fila `/finalizar`, agenda |
| `in_progress` | `cancel` | `cancelled` | Agenda (admin) |
| `completed`, `no_show`, `cancelled`, `blocked` | *(qualquer)* | **409** | Terminais |

### 1.2 `deposit` (`appointments.deposit_status`)
Escritores: `server/routes-public.mjs`, `server/routes-admin.mjs`, `server/routes-growth.mjs`.
Estados terminais: `none`, `waived`, `paid`, `cancelled`.

| Estado atual | Evento | Próximo estado |
| --- | --- | --- |
| `pending` | `declare_pix` | `reported` |
| `pending` | `pay` | `paid` |
| `pending` | `cancel` | `cancelled` |
| `reported` | `declare_pix` | `reported` |
| `reported` | `pay` | `paid` |
| `reported` | `cancel` | `cancelled` |
| `none`, `waived`, `paid`, `cancelled` | *(qualquer)* | **409** |

### 1.3 `transaction` (`transactions.status`)
Escritores: `server/fila.mjs`, `server/routes-gestao.mjs`, `server/routes-growth.mjs`, `server/routes-admin.mjs`, `server/routes-public.mjs`.
Estados terminais: `paid`, `cancelled`.

| Estado atual | Evento | Próximo estado |
| --- | --- | --- |
| `pending` | `pay` | `paid` |
| `pending` | `cancel` | `cancelled` |
| `paid`, `cancelled` | *(qualquer)* | **409** |

### 1.4 `proposal` (`proposals.status`)
Escritores: `server/routes-public.mjs`, `server/routes-admin.mjs`.
Estados terminais: `accepted`, `declined`, `expired`.

| Estado atual | Evento | Próximo estado |
| --- | --- | --- |
| `draft` | `send` | `sent` |
| `draft` | `decline` | `declined` |
| `draft` | `expire` | `expired` |
| `sent` | `view` | `viewed` |
| `sent` | `accept` | `accepted` |
| `sent` | `decline` | `declined` |
| `sent` | `expire` | `expired` |
| `viewed` | `view` | `viewed` |
| `viewed` | `accept` | `accepted` |
| `viewed` | `decline` | `declined` |
| `viewed` | `expire` | `expired` |
| `accepted`, `declined`, `expired` | *(qualquer)* | **409** |

### 1.5 `contract` (`contracts.status`)
Escritores: `server/routes-gestao.mjs`.
Estados terminais: `encerrado`, `cancelado`.

| Estado atual | Evento | Próximo estado |
| --- | --- | --- |
| `rascunho` | `activate` | `ativo` |
| `rascunho` | `cancel` | `cancelado` |
| `ativo` | `close` | `encerrado` |
| `ativo` | `cancel` | `cancelado` |
| `encerrado`, `cancelado` | *(qualquer)* | **409** |

### 1.6 `exam` (`exames.status`)
Escritores: `server/fila.mjs`.
Estado terminal: `entregue`.

| Estado atual | Evento | Próximo estado |
| --- | --- | --- |
| `pedido` | `arrive` | `chegou` |
| `pedido` | `evaluate` | `avaliado` |
| `chegou` | `arrive` | `chegou` |
| `chegou` | `evaluate` | `avaliado` |
| `avaliado` | `arrive`, `evaluate` | `avaliado` |
| `avaliado` | `deliver` | `entregue` |
| `entregue` | *(qualquer)* | **409** |

### 1.7 `conversation` (`wa_contacts.conv_status`) e `whatsapp_handoff` (`queue` / `ai` / `human`)
Escritores: `server/atendimento.mjs`, `server/routes-whatsapp.mjs`.

| Máquina | Estado atual | Evento | Próximo estado |
| --- | --- | --- | --- |
| `conversation` | `open` | `resolve` | `resolved` |
| `conversation` | `resolved` | `reopen` | `open` |
| `whatsapp_handoff` | `queue`, `ai`, `human` | `assign_ai` | `ai` |
| `whatsapp_handoff` | `queue`, `ai`, `human` | `assign_human`, `handoff` | `human` |
| `whatsapp_handoff` | `queue`, `ai`, `human` | `return_queue` | `queue` |

### 1.8 `session` (`sessions.locked_at`) e `totp` (`users.totp_enabled`)
Escritores: `server/auth.mjs`.

| Máquina | Estado atual | Evento | Próximo estado |
| --- | --- | --- | --- |
| `session` | `active` | `lock` | `locked` |
| `session` | `locked` | `unlock` | `active` |
| `totp` | `disabled` | `setup` | `pending` |
| `totp` | `pending` | `setup` | `pending` |
| `totp` | `pending` | `enable` | `enabled` |
| `totp` | `enabled` | `disable` | `disabled` |

### 1.9 `recovery`, `clinical_note` e `problem`
Escritores: `server/routes-growth.mjs` (`recovery`), `server/routes-admin.mjs` (`clinical_note`), `server/problemas.mjs` (`problem`).

| Máquina | Estado atual | Evento | Próximo estado |
| --- | --- | --- | --- |
| `recovery` | `contacted` | `contact` | `contacted` |
| `recovery` | `contacted` | `recover` | `recovered` |
| `recovery` | `contacted` | `dismiss` | `dismissed` |
| `recovery` | `dismissed` | `contact` | `contacted` |
| `recovery` | `dismissed` | `recover` | `recovered` |
| `recovery` | `recovered` | *(qualquer)* | **409** |
| `clinical_note` | `draft` | `save_draft` | `draft` |
| `clinical_note` | `draft` | `finalize` | `finalized` |
| `clinical_note` | `finalized` | *(qualquer)* | **409** |
| `problem` | `pendente` | `note` | `pendente` |
| `problem` | `pendente` | `resolve` | `resolvido` |
| `problem` | `resolvido` | `note` | `resolvido` |
| `problem` | `resolvido` | `reopen` | `pendente` |

---

## 2. Modelos TLA+ (`spec/`, executados com `npm run spec`)

### 2.1 `spec/Agenda.tla` (`Agenda.cfg` vs `AgendaBroken.cfg`)
- **Promessa (`NoDoubleBooking`):** nunca existem dois agendamentos ativos distintos no mesmo horário do profissional.
- **Passos modelados:** `StartBook` (antes do `await generatePixQr`), `CommitBook` (INSERT no SQLite), `StartReschedule` / `CommitReschedule`, `Confirm`, `CheckIn`, `CallTV`, `StartVisit`, `CompleteVisit`, `MarkNoShow`, `Cancel`.
- **Limites (`Agenda.cfg`):** `Workers = {w1, w2, w3}`, `Slots = {s1, s2}`, `AtomicBooking = TRUE` (42.433 estados gerados, 6.777 distintos, saída 0).
- **Mutação (`AgendaBroken.cfg`):** `AtomicBooking = FALSE` (checagem antes do `await`, como ocorria em `POST /api/admin/appointments` e `POST /api/v1/appointments`) → viola `NoDoubleBooking` em 5 passos (217 estados, 137 distintos, saída 12).
- **Fora dos limites do modelo:** múltiplos profissionais, durações fracionadas com sobreposição parcial e `allowOverlap = true` (encaixe explícito do admin).

### 2.2 `spec/Pagamento.tla` (`Pagamento.cfg` vs `PagamentoBroken.cfg`)
- **Promessas:**
  - `PaidAtMostOnce`: cada sinal e cada cobrança é baixado no máximo 1 vez.
  - `CancelledNeverPaid`: consulta cancelada/falta nunca recebe pagamento novo.
  - `CashTotalMatchesRecorded`: `cashTotal` do caixa do dia é exatamente a soma do sinal pago e das transações pagas.
- **Limites (`Pagamento.cfg`):** `Charges = {c1, c2}`, `Amount = 100`, `EnforceStateGuards = TRUE` (1.735 estados gerados, 406 distintos, saída 0).
- **Mutação (`PagamentoBroken.cfg`):** `EnforceStateGuards = FALSE` → viola `CancelledNeverPaid` em 3 passos (28 estados, 24 distintos, saída 12).
- **Fora dos limites do modelo:** estornos/reembolsos parciais (não existem no schema atual) e múltiplas clínicas simultâneas.

### 2.3 `spec/Contratos.tla` (`Contratos.cfg` vs `ContratosBroken.cfg`)
- **Promessas:**
  - `NoDoubleActivation`: contrato `rascunho` é ativado no máximo uma vez.
  - `CancelledContractHasNoPending`: contrato `cancelado` nunca mantém parcelas `pending`.
  - `PaidInstallmentNeverCancelled`: parcela já paga (`paid`) permanece paga após cancelamento do contrato.
  - `NoDraftInstallments`: contrato em `rascunho` não tem parcelas geradas.
  - `InstallmentsSumMatchesTotal`: soma das parcelas geradas == `TotalCents`.
  - `NoStalePixWrite`: geração assíncrona de Pix (`await generatePixQr`) nunca sobrescreve parcela já paga ou cancelada.
- **Limites (`Contratos.cfg`):** `Workers = {w1, w2}`, `NumInstallments = 3`, `TotalCents = 301`, `AtomicContracts = TRUE` (24.413 estados gerados, 5.006 distintos, saída 0).
- **Mutação (`ContratosBroken.cfg`):** `AtomicContracts = FALSE` → viola `NoDoubleActivation` em 5 passos (194 estados, 96 distintos, saída 12).
- **Fora dos limites do modelo:** contratos de convênio com faturamento mensal (`POST /contracts/:id/bill`) e vínculo parcial com proposta aceita.

---

## 3. Correções de código decorrentes da modelagem e auditoria

1. **`POST /api/admin/appointments` (`server/routes-admin.mjs`) e `POST /api/v1/appointments` (`server/routes-growth.mjs`):** checavam conflito de horário antes de `await generatePixQr(...)` e inseriam depois sem `BEGIN IMMEDIATE`. Reproduzido concorrentemente (2/4 requisições passavam com 201 no mesmo slot). Corrigido movendo a checagem de conflito + inserção para `withImmediateTx(db, ...)` após o `await`.
2. **`POST /api/public/confirm/:token` (`server/routes-public.mjs`):** `reschedule`, `confirm`, `declare_pix` e `cancel` liam e gravavam fora de transação e sem máquina de estados. Envolvidos em `withImmediateTx` + `transition(...)`.
3. **`POST /api/admin/fila/:id/pix` (`server/fila.mjs`):** verificava transação Pix pendente antes de `await generatePixQr` e inseria depois sem transação; 3 chamadas concorrentes criavam 3 cobranças distintas. Corrigido re-verificando e inserindo dentro de `withImmediateTx`.
4. **`POST /api/admin/fila/:id/pagamento` (`server/fila.mjs`):** quando `transactionId` já estava `paid` ou `cancelled`, a query filtrava `status = 'pending'`, retornava `null` e caía no ramo `else` lançando uma segunda transação paga; também aceitava pagamento em consulta cancelada. Corrigido buscando por `id` sem filtro de status e aplicando `transition("transaction", ...)` e bloqueio para consulta cancelada/no_show.
5. **`POST /api/admin/appointments/:id/confirm-deposit` (`server/routes-admin.mjs`), `POST /api/admin/finance/transactions/:id/pay` (`server/routes-growth.mjs`), `PATCH /api/admin/finance/transactions/:id` (`server/routes-growth.mjs`) e `POST /api/v1/appointments/:id/confirm` (`server/routes-growth.mjs`):** permitiam pagar duas vezes, reverter `paid -> pending/cancelled` ou baixar pagamento de consulta cancelada. Migrados para `withImmediateTx` + `transition(...)`.
6. **`GET`/`POST /api/public/proposal/:token` (`server/routes-public.mjs`):** permitiam aceitar proposta expirada, recusada ou já aceita (inclusive em concorrência). Corrigido verificando `valid_until`, re-lendo em `withImmediateTx` e aplicando `transition("proposal", ...)`.
7. **`POST /contracts/:id/status`, `/parcelas/:txId/pix`, `/parcelas/:txId/recebido` e `/bill` (`server/routes-gestao.mjs`):** migrados para `withImmediateTx` com re-leitura e `transition("contract" | "transaction", ...)`.

---

## 4. Invariantes verificadas com `fast-check` (`tests/unit/`)

- `tests/unit/estados-transicoes.test.mjs`: sequências aleatórias de eventos em todas as 13 máquinas nunca alcançam estado não declarado; estados terminais e eventos inválidos sempre lançam `TransitionError` (409); consistência entre `canTransition` e `transition`; testes HTTP 409 em rotas reais.
- `tests/unit/estados-concorrencia.test.mjs`: reprodução concorrente real (admin booking, API v1 booking, fila Pix duplicado, baixa dupla com `transactionId`, consulta cancelada, proposta expirada/concorrente, ativação concorrente de contrato).
- `tests/unit/propriedades-dominio.test.mjs`:
  - `reaisToCents` e `formatCurrency`: round-trip em centavos inteiros sem ponto flutuante; `splitInstallments` preserva soma exata (`sum == totalCents`) para `1..48` parcelas.
  - `server/pix.mjs`: payloads EMVCo com chaves CPF/CNPJ/email/telefone/EVP sempre passam `verifyPixPayload`, codificam campo `54` corretamente e falham CRC16 em adulteração.
  - `server/ics.mjs`: linhas RFC 5545 sempre `<= 75` octetos UTF-8 com `\r\n` e escaping de `,`, `;`, `\`.
  - `computeAvailableSlots` & `isProfessionalSlotFree`: nenhum slot livre sobrepõe consultas ativas, bloqueios ou horário de almoço, e todos respeitam o expediente.
  - Regressões de segurança (05/12 e 09/12): nascimento/CPF/nome/e-mail existentes preservados no agendamento público, links de triagem/ICS expiram após `PULSO_PUBLIC_LINK_DAYS`, e `PULSO_PUBLIC_URL` vence cabeçalho `Host` forjado.
