------------------------------ MODULE Agenda ------------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS
  Workers,        \* Requisicoes concorrentes de agendamento (ex: {w1, w2, w3})
  Slots,          \* Horarios disponiveis (ex: {s1, s2})
  AtomicBooking   \* TRUE: checagem+gravacao em BEGIN IMMEDIATE; FALSE: checa antes do await

VARIABLES
  bookings,       \* [Workers -> [slot: Slots \cup {NoSlot}, status: Statuses]]
  pc,             \* [Workers -> {"idle", "awaiting_pix", "rescheduling"}]
  targetSlot,     \* [Workers -> Slots \cup {NoSlot}]
  checkedFree     \* [Workers -> BOOLEAN]

vars == <<bookings, pc, targetSlot, checkedFree>>

NoSlot == "no_slot"
ActiveStatuses == {"scheduled", "confirmed", "waiting", "called", "in_progress"}
AllStatuses == {"none"} \cup ActiveStatuses \cup {"completed", "no_show", "cancelled"}

SlotIsFree(sl) ==
  ~\E w \in Workers : bookings[w].status \in ActiveStatuses /\ bookings[w].slot = sl

TypeOK ==
  /\ bookings \in [Workers -> [slot: Slots \cup {NoSlot}, status: AllStatuses]]
  /\ pc \in [Workers -> {"idle", "awaiting_pix", "rescheduling"}]
  /\ targetSlot \in [Workers -> Slots \cup {NoSlot}]
  /\ checkedFree \in [Workers -> BOOLEAN]

Init ==
  /\ bookings = [w \in Workers |-> [slot |-> NoSlot, status |-> "none"]]
  /\ pc = [w \in Workers |-> "idle"]
  /\ targetSlot = [w \in Workers |-> NoSlot]
  /\ checkedFree = [w \in Workers |-> FALSE]

\* Representa o inicio de POST /clinic/:slug/book, POST /api/admin/appointments ou POST /api/v1/appointments
\* antes do `await generatePixQr(...)`.
StartBook(w, sl) ==
  /\ pc[w] = "idle"
  /\ bookings[w].status = "none"
  /\ IF AtomicBooking
       THEN /\ checkedFree' = [checkedFree EXCEPT ![w] = FALSE]
       ELSE /\ SlotIsFree(sl)
            /\ checkedFree' = [checkedFree EXCEPT ![w] = TRUE]
  /\ targetSlot' = [targetSlot EXCEPT ![w] = sl]
  /\ pc' = [pc EXCEPT ![w] = "awaiting_pix"]
  /\ UNCHANGED bookings

\* Representa o INSERT apos `await generatePixQr(...)`.
CommitBook(w) ==
  /\ pc[w] = "awaiting_pix"
  /\ IF AtomicBooking
       THEN IF SlotIsFree(targetSlot[w])
              THEN bookings' = [bookings EXCEPT ![w] = [slot |-> targetSlot[w], status |-> "scheduled"]]
              ELSE bookings' = bookings
       ELSE /\ checkedFree[w]
            /\ bookings' = [bookings EXCEPT ![w] = [slot |-> targetSlot[w], status |-> "scheduled"]]
  /\ pc' = [pc EXCEPT ![w] = "idle"]
  /\ targetSlot' = [targetSlot EXCEPT ![w] = NoSlot]
  /\ checkedFree' = [checkedFree EXCEPT ![w] = FALSE]

\* Representa confirmacao (POST /confirm/:token confirm, confirm-deposit ou API v1 confirm).
Confirm(w) ==
  /\ pc[w] = "idle"
  /\ bookings[w].status \in {"scheduled", "confirmed"}
  /\ bookings' = [bookings EXCEPT ![w].status = "confirmed"]
  /\ UNCHANGED <<pc, targetSlot, checkedFree>>

\* Representa inicio do reagendamento (POST /confirm/:token reschedule ou PATCH /appointments/:id).
StartReschedule(w, sl) ==
  /\ pc[w] = "idle"
  /\ bookings[w].status \in {"scheduled", "confirmed"}
  /\ sl # bookings[w].slot
  /\ IF AtomicBooking
       THEN checkedFree' = [checkedFree EXCEPT ![w] = FALSE]
       ELSE /\ SlotIsFree(sl)
            /\ checkedFree' = [checkedFree EXCEPT ![w] = TRUE]
  /\ targetSlot' = [targetSlot EXCEPT ![w] = sl]
  /\ pc' = [pc EXCEPT ![w] = "rescheduling"]
  /\ UNCHANGED bookings

\* Representa gravacao do reagendamento.
CommitReschedule(w) ==
  /\ pc[w] = "rescheduling"
  /\ IF AtomicBooking
       THEN IF bookings[w].status \in {"scheduled", "confirmed"} /\ SlotIsFree(targetSlot[w])
              THEN bookings' = [bookings EXCEPT ![w] = [slot |-> targetSlot[w], status |-> "confirmed"]]
              ELSE bookings' = bookings
       ELSE /\ checkedFree[w]
            /\ bookings' = [bookings EXCEPT ![w] = [slot |-> targetSlot[w], status |-> "confirmed"]]
  /\ pc' = [pc EXCEPT ![w] = "idle"]
  /\ targetSlot' = [targetSlot EXCEPT ![w] = NoSlot]
  /\ checkedFree' = [checkedFree EXCEPT ![w] = FALSE]

\* Check-in na recepcao (POST /appointments/:id/checkin).
CheckIn(w) ==
  /\ pc[w] = "idle"
  /\ bookings[w].status \in {"scheduled", "confirmed"}
  /\ bookings' = [bookings EXCEPT ![w].status = "waiting"]
  /\ UNCHANGED <<pc, targetSlot, checkedFree>>

\* Chamada na TV (POST /fila/:id/chamar ou POST /appointments/:id/call-tv).
CallTV(w) ==
  /\ pc[w] = "idle"
  /\ bookings[w].status \in {"scheduled", "confirmed", "waiting", "called"}
  /\ bookings' = [bookings EXCEPT ![w].status = "called"]
  /\ UNCHANGED <<pc, targetSlot, checkedFree>>

\* Inicio do atendimento (POST /fila/:id/iniciar).
StartVisit(w) ==
  /\ pc[w] = "idle"
  /\ bookings[w].status \in {"scheduled", "confirmed", "waiting", "called"}
  /\ bookings' = [bookings EXCEPT ![w].status = "in_progress"]
  /\ UNCHANGED <<pc, targetSlot, checkedFree>>

\* Conclusao do atendimento (POST /fila/:id/finalizar).
CompleteVisit(w) ==
  /\ pc[w] = "idle"
  /\ bookings[w].status \in {"scheduled", "confirmed", "waiting", "called", "in_progress"}
  /\ bookings' = [bookings EXCEPT ![w].status = "completed"]
  /\ UNCHANGED <<pc, targetSlot, checkedFree>>

\* Falta / nao aguardou (POST /fila/:id/nao-aguardou ou POST /appointments/:id/status).
MarkNoShow(w) ==
  /\ pc[w] = "idle"
  /\ bookings[w].status \in {"scheduled", "confirmed", "waiting", "called"}
  /\ bookings' = [bookings EXCEPT ![w].status = "no_show"]
  /\ UNCHANGED <<pc, targetSlot, checkedFree>>

\* Cancelamento (DELETE /appointments/:id ou POST /confirm/:token cancel).
Cancel(w) ==
  /\ pc[w] = "idle"
  /\ bookings[w].status \in ActiveStatuses
  /\ bookings' = [bookings EXCEPT ![w].status = "cancelled"]
  /\ UNCHANGED <<pc, targetSlot, checkedFree>>

Next ==
  \E w \in Workers :
    \/ \E sl \in Slots : StartBook(w, sl)
    \/ CommitBook(w)
    \/ Confirm(w)
    \/ \E sl \in Slots : StartReschedule(w, sl)
    \/ CommitReschedule(w)
    \/ CheckIn(w)
    \/ CallTV(w)
    \/ StartVisit(w)
    \/ CompleteVisit(w)
    \/ MarkNoShow(w)
    \/ Cancel(w)

Spec == Init /\ [][Next]_vars

\* Promessa principal: dois agendamentos ativos nao ocupam o mesmo horario do profissional.
NoDoubleBooking ==
  \A w1, w2 \in Workers :
    (w1 # w2 /\ bookings[w1].status \in ActiveStatuses /\ bookings[w2].status \in ActiveStatuses)
      => bookings[w1].slot # bookings[w2].slot

=============================================================================
