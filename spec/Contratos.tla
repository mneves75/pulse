------------------------------ MODULE Contratos ------------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS
  Workers,          \* Requisicoes concorrentes (ex: {w1, w2})
  NumInstallments,  \* Numero de parcelas (ex: 3)
  TotalCents,       \* Valor total em centavos (ex: 301)
  AtomicContracts   \* TRUE: BEGIN IMMEDIATE + estados.mjs; FALSE: leitura fora da transacao

VARIABLES
  contractStatus,   \* "rascunho", "ativo", "encerrado", "cancelado"
  instState,        \* [1..NumInstallments -> {"none", "pending", "paid", "cancelled"}]
  instAmounts,      \* [1..NumInstallments -> Nat]
  instPixReady,     \* [1..NumInstallments -> BOOLEAN]
  everPaid,         \* [1..NumInstallments -> BOOLEAN]
  pc,               \* [Workers -> {"idle", "read_activate", "read_cancel", "awaiting_pix"}]
  pixTarget,        \* [Workers -> 0..NumInstallments]
  doubleActivated,  \* TRUE se parcelas foram geradas mais de uma vez
  stalePixCommit    \* TRUE se Pix sobrescreveu parcela ja paga ou cancelada

vars == <<contractStatus, instState, instAmounts, instPixReady, everPaid, pc, pixTarget, doubleActivated, stalePixCommit>>

Idx == 1..NumInstallments
ContractStatuses == {"rascunho", "ativo", "encerrado", "cancelado"}
InstStatuses == {"none", "pending", "paid", "cancelled"}

BaseAmt == TotalCents \div NumInstallments
FirstAmt == TotalCents - BaseAmt * (NumInstallments - 1)

RECURSIVE SumAmounts(_)
SumAmounts(S) ==
  IF S = {} THEN 0
  ELSE LET i == CHOOSE x \in S : TRUE
       IN instAmounts[i] + SumAmounts(S \ {i})

TypeOK ==
  /\ contractStatus \in ContractStatuses
  /\ instState \in [Idx -> InstStatuses]
  /\ instAmounts \in [Idx -> Nat]
  /\ instPixReady \in [Idx -> BOOLEAN]
  /\ everPaid \in [Idx -> BOOLEAN]
  /\ pc \in [Workers -> {"idle", "read_activate", "read_cancel", "awaiting_pix"}]
  /\ pixTarget \in [Workers -> 0..NumInstallments]
  /\ doubleActivated \in BOOLEAN
  /\ stalePixCommit \in BOOLEAN

Init ==
  /\ contractStatus = "rascunho"
  /\ instState = [i \in Idx |-> "none"]
  /\ instAmounts = [i \in Idx |-> 0]
  /\ instPixReady = [i \in Idx |-> FALSE]
  /\ everPaid = [i \in Idx |-> FALSE]
  /\ pc = [w \in Workers |-> "idle"]
  /\ pixTarget = [w \in Workers |-> 0]
  /\ doubleActivated = FALSE
  /\ stalePixCommit = FALSE

\* Inicio de POST /contracts/:id/status { status: "ativo" }.
StartActivate(w) ==
  /\ pc[w] = "idle"
  /\ contractStatus = "rascunho"
  /\ pc' = [pc EXCEPT ![w] = "read_activate"]
  /\ UNCHANGED <<contractStatus, instState, instAmounts, instPixReady, everPaid, pixTarget, doubleActivated, stalePixCommit>>

\* Gravacao da ativacao e criacao das parcelas.
CommitActivate(w) ==
  /\ pc[w] = "read_activate"
  /\ IF AtomicContracts
       THEN IF contractStatus = "rascunho"
              THEN /\ contractStatus' = "ativo"
                   /\ instState' = [i \in Idx |-> "pending"]
                   /\ instAmounts' = [i \in Idx |-> IF i = 1 THEN FirstAmt ELSE BaseAmt]
                   /\ doubleActivated' = doubleActivated
              ELSE /\ UNCHANGED <<contractStatus, instState, instAmounts, doubleActivated>>
       ELSE /\ contractStatus' = "ativo"
            /\ doubleActivated' = (doubleActivated \/ instState[1] # "none")
            /\ instState' = [i \in Idx |-> "pending"]
            /\ instAmounts' = [i \in Idx |-> IF i = 1 THEN FirstAmt ELSE BaseAmt]
  /\ pc' = [pc EXCEPT ![w] = "idle"]
  /\ UNCHANGED <<instPixReady, everPaid, pixTarget, stalePixCommit>>

\* Inicio de POST /contracts/:id/status { status: "cancelado" }.
StartCancel(w) ==
  /\ pc[w] = "idle"
  /\ contractStatus \in {"rascunho", "ativo"}
  /\ pc' = [pc EXCEPT ![w] = "read_cancel"]
  /\ UNCHANGED <<contractStatus, instState, instAmounts, instPixReady, everPaid, pixTarget, doubleActivated, stalePixCommit>>

\* Gravacao do cancelamento e baixa das parcelas pendentes.
CommitCancel(w) ==
  /\ pc[w] = "read_cancel"
  /\ IF AtomicContracts
       THEN IF contractStatus \in {"rascunho", "ativo"}
              THEN /\ contractStatus' = "cancelado"
                   /\ instState' = [i \in Idx |-> IF instState[i] = "pending" THEN "cancelled" ELSE instState[i]]
              ELSE /\ UNCHANGED <<contractStatus, instState>>
       ELSE /\ contractStatus' = "cancelado"
            /\ instState' = [i \in Idx |-> IF instState[i] = "pending" THEN "cancelled" ELSE instState[i]]
  /\ pc' = [pc EXCEPT ![w] = "idle"]
  /\ UNCHANGED <<instAmounts, instPixReady, everPaid, pixTarget, doubleActivated, stalePixCommit>>

\* Encerramento de contrato ativo (POST /contracts/:id/status { status: "encerrado" }).
CloseContract(w) ==
  /\ pc[w] = "idle"
  /\ contractStatus = "ativo"
  /\ contractStatus' = "encerrado"
  /\ UNCHANGED <<instState, instAmounts, instPixReady, everPaid, pc, pixTarget, doubleActivated, stalePixCommit>>

\* Inicio de POST /contracts/:id/parcelas/:txId/pix antes do `await generatePixQr`.
StartParcelaPix(w, i) ==
  /\ pc[w] = "idle"
  /\ instState[i] = "pending"
  /\ pc' = [pc EXCEPT ![w] = "awaiting_pix"]
  /\ pixTarget' = [pixTarget EXCEPT ![w] = i]
  /\ UNCHANGED <<contractStatus, instState, instAmounts, instPixReady, everPaid, doubleActivated, stalePixCommit>>

\* Gravacao do Pix da parcela apos `await generatePixQr`.
FinishParcelaPix(w) ==
  /\ pc[w] = "awaiting_pix"
  /\ LET i == pixTarget[w] IN
     IF AtomicContracts
       THEN IF instState[i] = "pending"
              THEN /\ instPixReady' = [instPixReady EXCEPT ![i] = TRUE]
                   /\ stalePixCommit' = stalePixCommit
              ELSE /\ instPixReady' = instPixReady
                   /\ stalePixCommit' = stalePixCommit
       ELSE /\ instPixReady' = [instPixReady EXCEPT ![i] = TRUE]
            /\ stalePixCommit' = (stalePixCommit \/ instState[i] # "pending")
  /\ pc' = [pc EXCEPT ![w] = "idle"]
  /\ pixTarget' = [pixTarget EXCEPT ![w] = 0]
  /\ UNCHANGED <<contractStatus, instState, instAmounts, everPaid, doubleActivated>>

\* Recebimento de parcela (POST /contracts/:id/parcelas/:txId/recebido).
ReceiveInstallment(i) ==
  /\ instState[i] = "pending"
  /\ instState' = [instState EXCEPT ![i] = "paid"]
  /\ everPaid' = [everPaid EXCEPT ![i] = TRUE]
  /\ UNCHANGED <<contractStatus, instAmounts, instPixReady, pc, pixTarget, doubleActivated, stalePixCommit>>

Next ==
  \E w \in Workers :
    \/ StartActivate(w)
    \/ CommitActivate(w)
    \/ StartCancel(w)
    \/ CommitCancel(w)
    \/ CloseContract(w)
    \/ \E i \in Idx : StartParcelaPix(w, i)
    \/ FinishParcelaPix(w)
    \/ \E i \in Idx : ReceiveInstallment(i)

Spec == Init /\ [][Next]_vars

NoDoubleActivation == ~doubleActivated

CancelledContractHasNoPending ==
  contractStatus = "cancelado" => (\A i \in Idx : instState[i] # "pending")

PaidInstallmentNeverCancelled ==
  \A i \in Idx : everPaid[i] => instState[i] = "paid"

NoDraftInstallments ==
  contractStatus = "rascunho" => (\A i \in Idx : instState[i] = "none")

InstallmentsSumMatchesTotal ==
  (contractStatus # "rascunho" /\ instState[1] # "none") => (SumAmounts(Idx) = TotalCents)

NoStalePixWrite == ~stalePixCommit

=============================================================================
