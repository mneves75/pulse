------------------------------ MODULE Pagamento ------------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS
  Charges,             \* Cobrancas possiveis (ex: {c1, c2})
  Amount,              \* Valor em centavos por cobranca (ex: 100)
  EnforceStateGuards   \* TRUE: codigo corrigido com estados.mjs; FALSE: bug pre-fix

VARIABLES
  apptStatus,          \* Status do atendimento
  depositStatus,       \* Status do sinal Pix
  depositPaidCount,    \* Quantas vezes o sinal foi baixado
  txState,             \* [Charges -> {"none", "pending", "paid", "cancelled"}]
  txPaidCount,         \* [Charges -> 0..2]
  pixWorker,           \* [Charges -> {"idle", "awaiting_qr"}]
  cashTotal,           \* Total do caixa do dia (caixa/hoje)
  paidWhileCancelled   \* TRUE se algum pagamento entrou com consulta cancelada/no_show

vars == <<apptStatus, depositStatus, depositPaidCount, txState, txPaidCount, pixWorker, cashTotal, paidWhileCancelled>>

ApptStatuses == {"scheduled", "confirmed", "waiting", "completed", "cancelled", "no_show"}
DepositStatuses == {"pending", "reported", "paid", "cancelled"}
TxStatuses == {"none", "pending", "paid", "cancelled"}
ActiveAppt == apptStatus \notin {"cancelled", "no_show"}

RECURSIVE SumPaid(_)
SumPaid(S) ==
  IF S = {} THEN 0
  ELSE LET c == CHOOSE x \in S : TRUE
       IN (IF txState[c] = "paid" THEN Amount ELSE 0) + SumPaid(S \ {c})

TypeOK ==
  /\ apptStatus \in ApptStatuses
  /\ depositStatus \in DepositStatuses
  /\ depositPaidCount \in 0..2
  /\ txState \in [Charges -> TxStatuses]
  /\ txPaidCount \in [Charges -> 0..2]
  /\ pixWorker \in [Charges -> {"idle", "awaiting_qr"}]
  /\ cashTotal \in Nat
  /\ paidWhileCancelled \in BOOLEAN

Init ==
  /\ apptStatus = "scheduled"
  /\ depositStatus = "pending"
  /\ depositPaidCount = 0
  /\ txState = [c \in Charges |-> "none"]
  /\ txPaidCount = [c \in Charges |-> 0]
  /\ pixWorker = [c \in Charges |-> "idle"]
  /\ cashTotal = 0
  /\ paidWhileCancelled = FALSE

ConfirmAppt ==
  /\ apptStatus = "scheduled"
  /\ apptStatus' = "confirmed"
  /\ UNCHANGED <<depositStatus, depositPaidCount, txState, txPaidCount, pixWorker, cashTotal, paidWhileCancelled>>

CheckInAppt ==
  /\ apptStatus \in {"scheduled", "confirmed"}
  /\ apptStatus' = "waiting"
  /\ UNCHANGED <<depositStatus, depositPaidCount, txState, txPaidCount, pixWorker, cashTotal, paidWhileCancelled>>

CompleteAppt ==
  /\ apptStatus = "waiting"
  /\ apptStatus' = "completed"
  /\ UNCHANGED <<depositStatus, depositPaidCount, txState, txPaidCount, pixWorker, cashTotal, paidWhileCancelled>>

CancelAppt ==
  /\ apptStatus \in {"scheduled", "confirmed", "waiting"}
  /\ apptStatus' = "cancelled"
  /\ UNCHANGED <<depositStatus, depositPaidCount, txState, txPaidCount, pixWorker, cashTotal, paidWhileCancelled>>

\* Paciente declara pagamento do sinal no portal (/confirm/:token declare_pix).
DeclarePix ==
  /\ IF EnforceStateGuards
       THEN ActiveAppt /\ depositStatus \in {"pending", "reported"}
       ELSE depositStatus \in {"pending", "reported"}
  /\ depositStatus' = "reported"
  /\ UNCHANGED <<apptStatus, depositPaidCount, txState, txPaidCount, pixWorker, cashTotal, paidWhileCancelled>>

\* Confirmacao do sinal Pix (POST /appointments/:id/confirm-deposit).
ConfirmDeposit ==
  /\ depositPaidCount < 2
  /\ IF EnforceStateGuards
       THEN ActiveAppt /\ depositStatus \in {"pending", "reported"}
       ELSE TRUE
  /\ depositStatus' = "paid"
  /\ depositPaidCount' = depositPaidCount + 1
  /\ cashTotal' = cashTotal + Amount
  /\ apptStatus' = IF apptStatus = "scheduled" THEN "confirmed" ELSE apptStatus
  /\ paidWhileCancelled' = (paidWhileCancelled \/ ~ActiveAppt)
  /\ UNCHANGED <<txState, txPaidCount, pixWorker>>

\* Recepcao inicia geracao de Pix na fila (POST /fila/:id/pix antes do await).
StartPixCharge(c) ==
  /\ pixWorker[c] = "idle"
  /\ txState[c] = "none"
  /\ IF EnforceStateGuards THEN ActiveAppt ELSE TRUE
  /\ pixWorker' = [pixWorker EXCEPT ![c] = "awaiting_qr"]
  /\ UNCHANGED <<apptStatus, depositStatus, depositPaidCount, txState, txPaidCount, cashTotal, paidWhileCancelled>>

\* Recepcao conclui geracao de Pix apos await.
FinishPixCharge(c) ==
  /\ pixWorker[c] = "awaiting_qr"
  /\ IF EnforceStateGuards
       THEN IF ActiveAppt /\ txState[c] = "none"
              THEN txState' = [txState EXCEPT ![c] = "pending"]
              ELSE txState' = txState
       ELSE txState' = [txState EXCEPT ![c] = "pending"]
  /\ pixWorker' = [pixWorker EXCEPT ![c] = "idle"]
  /\ UNCHANGED <<apptStatus, depositStatus, depositPaidCount, txPaidCount, cashTotal, paidWhileCancelled>>

\* Baixa de Pix gerado na fila ou lancamento financeiro (POST /fila/:id/pagamento ou /finance/transactions/:id/pay).
PayPixTx(c) ==
  /\ txPaidCount[c] < 2
  /\ IF EnforceStateGuards
       THEN ActiveAppt /\ txState[c] = "pending"
       ELSE txState[c] \in {"pending", "paid"}
  /\ txState' = [c2 \in Charges |->
       IF c2 = c THEN "paid"
       ELSE IF txState[c2] = "pending" THEN "cancelled"
       ELSE txState[c2]]
  /\ txPaidCount' = [txPaidCount EXCEPT ![c] = txPaidCount[c] + 1]
  /\ cashTotal' = cashTotal + Amount
  /\ paidWhileCancelled' = (paidWhileCancelled \/ ~ActiveAppt)
  /\ UNCHANGED <<apptStatus, depositStatus, depositPaidCount, pixWorker>>

\* Recebimento direto em dinheiro/cartao na recepcao (POST /fila/:id/pagamento sem transactionId).
PayDirect(c) ==
  /\ txPaidCount[c] < 2
  /\ txState[c] = "none"
  /\ IF EnforceStateGuards THEN ActiveAppt ELSE TRUE
  /\ txState' = [c2 \in Charges |->
       IF c2 = c THEN "paid"
       ELSE IF txState[c2] = "pending" THEN "cancelled"
       ELSE txState[c2]]
  /\ txPaidCount' = [txPaidCount EXCEPT ![c] = txPaidCount[c] + 1]
  /\ cashTotal' = cashTotal + Amount
  /\ paidWhileCancelled' = (paidWhileCancelled \/ ~ActiveAppt)
  /\ UNCHANGED <<apptStatus, depositStatus, depositPaidCount, pixWorker>>

Next ==
  \/ ConfirmAppt
  \/ CheckInAppt
  \/ CompleteAppt
  \/ CancelAppt
  \/ DeclarePix
  \/ ConfirmDeposit
  \/ \E c \in Charges :
       \/ StartPixCharge(c)
       \/ FinishPixCharge(c)
       \/ PayPixTx(c)
       \/ PayDirect(c)

Spec == Init /\ [][Next]_vars

\* Promessa 1: cada cobranca e cada sinal e baixado no maximo uma vez.
PaidAtMostOnce ==
  /\ depositPaidCount <= 1
  /\ \A c \in Charges : txPaidCount[c] <= 1

\* Promessa 2: consulta cancelada nunca recebe novo pagamento.
CancelledNeverPaid == ~paidWhileCancelled

\* Promessa 3: o total do caixa do dia bate com a soma dos pagamentos registrados.
CashTotalMatchesRecorded ==
  cashTotal = (IF depositStatus = "paid" THEN Amount ELSE 0) + SumPaid(Charges)

=============================================================================
