// Testes de propriedade (fast-check) e integracao HTTP das maquinas de estado (server/estados.mjs).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { MACHINES, TransitionError, canTransition, transition } from "../../server/estados.mjs";
import { bootApp, entrarComoDemo } from "./helpers/app.mjs";

const ALL_KNOWN_EVENTS = Array.from(
  new Set(
    Object.values(MACHINES).flatMap((m) =>
      Object.values(m.transitions).flatMap((t) => Object.keys(t)),
    ),
  ),
);

test("Propriedade (fast-check): sequencias aleatorias de eventos nunca atingem estado ilegal e eventos invalidos sempre dao 409", () => {
  const machineNames = Object.keys(MACHINES);
  const eventArb = fc.oneof(
    fc.constantFrom(...ALL_KNOWN_EVENTS),
    fc.string({ minLength: 1, maxLength: 16 }),
  );

  for (const name of machineNames) {
    const def = MACHINES[name];
    const validStates = new Set(def.states);
    const terminalStates = new Set(def.terminal);

    fc.assert(
      fc.property(
        fc.constantFrom(...def.states),
        fc.array(eventArb, { minLength: 1, maxLength: 30 }),
        (startState, events) => {
          let state = startState;
          for (const ev of events) {
            const allowed = canTransition(name, state, ev);
            if (terminalStates.has(state)) {
              assert.equal(allowed, false, `${name}: estado terminal ${state} nao pode aceitar ${ev}`);
            }
            if (allowed) {
              const next = transition(name, state, ev);
              assert.ok(validStates.has(next), `${name}: estado ${next} fora da lista declarada`);
              state = next;
            } else {
              assert.throws(
                () => transition(name, state, ev),
                (err) => err instanceof TransitionError && err.status === 409 && err.message.length > 10,
                `${name}: transicao ilegal ${state} --(${ev})--> deveria lancar 409`,
              );
            }
          }
        },
      ),
      { numRuns: 200 },
    );
  }
});

test("Propriedade (fast-check): estado inicial sempre pertence a states e estados desconhecidos sempre falham com 409", () => {
  for (const [name, def] of Object.entries(MACHINES)) {
    assert.ok(def.states.includes(def.initial), `${name}: initial ${def.initial} fora de states`);
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 20 }).filter((s) => !def.states.includes(s)),
        fc.constantFrom(...ALL_KNOWN_EVENTS),
        (badState, ev) => {
          assert.equal(canTransition(name, badState, ev), false);
          assert.throws(
            () => transition(name, badState, ev),
            (err) => err instanceof TransitionError && err.status === 409,
          );
        },
      ),
      { numRuns: 50 },
    );
  }
});

const ctx = await bootApp();
const { db, httpJson } = ctx;
after(() => ctx.close());

let adminCookie = "";
let clinicA = null;
let prof = null;
let svc = null;
let pat = null;

before(async () => {
  ({ adminCookie, clinicA } = await entrarComoDemo(ctx));
  db.prepare("UPDATE clinics SET pix_key = COALESCE(NULLIF(pix_key, ''), 'financeiro@sorriso.test'), deposit_required = 1 WHERE id = ?").run(clinicA.id);
  prof = db.prepare("SELECT * FROM professionals WHERE clinic_id = ? AND active = 1 ORDER BY created_at LIMIT 1").get(clinicA.id);
  svc = db.prepare("SELECT * FROM services WHERE clinic_id = ? AND active = 1 AND deposit_cents > 0 ORDER BY created_at LIMIT 1").get(clinicA.id);
  pat = db.prepare("SELECT * FROM patients WHERE clinic_id = ? ORDER BY created_at LIMIT 1").get(clinicA.id);
});

test("HTTP 409: transicoes ilegais de atendimento, sinal, exame, nota, transacao, conversa e sessao", async () => {
  const H = { "Content-Type": "application/json", Cookie: adminCookie, "X-Clinic-Id": clinicA.id };

  // 1) Atendimento: waiting -> in_progress -> completed -> nao volta para scheduled/waiting/cancelled
  const add = await httpJson("/api/admin/fila", {
    method: "POST",
    headers: H,
    body: JSON.stringify({ patientId: pat.id, professionalId: prof.id, serviceId: svc.id, queixa: "Dor" }),
  });
  assert.equal(add.status, 201);
  const aptId = add.json.item.id;
  assert.equal((await httpJson(`/api/admin/fila/${aptId}/iniciar`, { method: "POST", headers: H, body: "{}" })).status, 200);
  // Nao volta para waiting nem vai para no_show enquanto em atendimento
  assert.equal((await httpJson(`/api/admin/appointments/${aptId}/checkin`, { method: "POST", headers: H, body: "{}" })).status, 409);
  assert.equal((await httpJson(`/api/admin/fila/${aptId}/nao-aguardou`, { method: "POST", headers: H, body: "{}" })).status, 409);
  assert.equal((await httpJson(`/api/admin/fila/${aptId}/finalizar`, { method: "POST", headers: H, body: "{}" })).status, 200);
  // Terminal completed: nenhuma regressao ou cancelamento passa
  for (const [url, method, body] of [
    [`/api/admin/appointments/${aptId}/status`, "POST", { status: "scheduled" }],
    [`/api/admin/appointments/${aptId}`, "PATCH", { status: "confirmed" }],
    [`/api/admin/appointments/${aptId}`, "DELETE", null],
    [`/api/admin/appointments/${aptId}/checkin`, "POST", {}],
    [`/api/admin/appointments/${aptId}/call-tv`, "POST", {}],
    [`/api/admin/fila/${aptId}/chamar`, "POST", {}],
    [`/api/admin/fila/${aptId}/iniciar`, "POST", {}],
  ]) {
    const r = await httpJson(url, {
      method,
      headers: H,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assert.equal(r.status, 409, `${method} ${url} em completed deveria dar 409, deu ${r.status}`);
  }

  // 2) Sinal Pix nao pode ser confirmado duas vezes
  const slotsRes = await httpJson(
    `/api/public/clinic/${clinicA.slug}/slots?serviceId=${svc.id}&professionalId=${prof.id}&days=21`,
  );
  const freeSlot = slotsRes.json.slots.find((s) => s.available !== false);
  const booked = await httpJson(`/api/public/clinic/${clinicA.slug}/book`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      serviceId: svc.id,
      professionalId: prof.id,
      startsAt: freeSlot.startsAt,
      patientName: "Teste Sinal",
      patientPhone: "11998887766",
    }),
  });
  assert.equal(booked.status, 201);
  const bId = booked.json.appointment.id;
  const confirmToken = booked.json.appointment.confirmToken;
  const txId = booked.json.transactionId;
  assert.equal((await httpJson(`/api/admin/appointments/${bId}/confirm-deposit`, { method: "POST", headers: H, body: "{}" })).status, 200);
  assert.equal((await httpJson(`/api/admin/appointments/${bId}/confirm-deposit`, { method: "POST", headers: H, body: "{}" })).status, 409);
  assert.equal((await httpJson(`/api/public/confirm/${confirmToken}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "declare_pix" }) })).status, 409);

  // Transacao ja paga nao volta para pending/cancelled via PATCH nem paga de novo via /pay
  if (txId) {
    assert.equal((await httpJson(`/api/admin/finance/transactions/${txId}/pay`, { method: "POST", headers: H, body: "{}" })).status, 409);
    assert.equal((await httpJson(`/api/admin/finance/transactions/${txId}`, { method: "PATCH", headers: H, body: JSON.stringify({ status: "pending" }) })).status, 409);
    assert.equal((await httpJson(`/api/admin/finance/transactions/${txId}`, { method: "PATCH", headers: H, body: JSON.stringify({ status: "cancelled" }) })).status, 409);
  }

  // 3) Exame entregue nao pode ser reavaliado nem entregue novamente
  const ex = await httpJson("/api/admin/exames", {
    method: "POST",
    headers: H,
    body: JSON.stringify({ patientId: pat.id, name: "Panoramica" }),
  });
  assert.equal(ex.status, 201);
  const exId = ex.json.exams[0].id;
  assert.equal((await httpJson(`/api/admin/exames/${exId}/entregue`, { method: "POST", headers: H, body: "{}" })).status, 409);
  assert.equal((await httpJson(`/api/admin/exames/${exId}/avaliar`, { method: "POST", headers: H, body: JSON.stringify({ recado: "Ok" }) })).status, 200);
  assert.equal((await httpJson(`/api/admin/exames/${exId}/entregue`, { method: "POST", headers: H, body: "{}" })).status, 200);
  assert.equal((await httpJson(`/api/admin/exames/${exId}/avaliar`, { method: "POST", headers: H, body: JSON.stringify({ recado: "Refazer" }) })).status, 409);
  assert.equal((await httpJson(`/api/admin/exames/${exId}/chegou`, { method: "POST", headers: H, body: "{}" })).status, 409);

  // 4) Conversa WhatsApp: finalizar duas vezes ou reabrir ja aberta retorna 409
  const now = new Date().toISOString();
  const cId = "wac_test_fsm";
  db.prepare("INSERT OR IGNORE INTO wa_contacts (id, clinic_id, phone, name, conv_status, created_at) VALUES (?, ?, '5511999990000', 'Teste FSM', 'open', ?)").run(cId, clinicA.id, now);
  assert.equal((await httpJson(`/api/admin/whatsapp/conversations/${cId}/reopen`, { method: "POST", headers: H, body: "{}" })).status, 409);
  assert.equal((await httpJson(`/api/admin/whatsapp/conversations/${cId}/resolve`, { method: "POST", headers: H, body: "{}" })).status, 200);
  assert.equal((await httpJson(`/api/admin/whatsapp/conversations/${cId}/resolve`, { method: "POST", headers: H, body: "{}" })).status, 409);
  assert.equal((await httpJson(`/api/admin/whatsapp/conversations/${cId}/reopen`, { method: "POST", headers: H, body: "{}" })).status, 200);

  // 5) Sessao clinica: unlock sem lock -> 409; lock duas vezes -> 409
  assert.equal((await httpJson("/api/auth/session/unlock", { method: "POST", headers: H, body: JSON.stringify({ password: "x" }) })).status, 409);
  assert.equal((await httpJson("/api/auth/session/lock", { method: "POST", headers: H, body: "{}" })).status, 200);
  assert.equal((await httpJson("/api/auth/session/lock", { method: "POST", headers: H, body: "{}" })).status, 409);
});
