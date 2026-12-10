// Reproducao concorrente dos contraexemplos encontrados na modelagem TLA+ e bloqueio de transicoes ilegais.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { bootApp, entrarComoDemo } from "./helpers/app.mjs";

const ctx = await bootApp();
const { db, httpJson } = ctx;
after(() => ctx.close());

let adminCookie = "";
let clinicA = null;
let prof = null;
let svc = null;
let pat = null;
let apiKey = "";

before(async () => {
  ({ adminCookie, clinicA } = await entrarComoDemo(ctx));
  db.prepare("UPDATE clinics SET pix_key = COALESCE(NULLIF(pix_key, ''), 'financeiro@sorriso.test'), deposit_required = 1 WHERE id = ?").run(clinicA.id);
  prof = db.prepare("SELECT * FROM professionals WHERE clinic_id = ? AND active = 1 ORDER BY created_at LIMIT 1").get(clinicA.id);
  svc = db.prepare("SELECT * FROM services WHERE clinic_id = ? AND active = 1 AND deposit_cents > 0 ORDER BY created_at LIMIT 1").get(clinicA.id);
  pat = db.prepare("SELECT * FROM patients WHERE clinic_id = ? ORDER BY created_at LIMIT 1").get(clinicA.id);
  const k = await httpJson("/api/admin/api-keys", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: adminCookie, "X-Clinic-Id": clinicA.id },
    body: JSON.stringify({ name: "Concorrencia", scopes: ["read", "write"] }),
  });
  apiKey = k.json.apiKey || k.json.secret;
});

test("Agenda: requisicoes concorrentes de admin e API v1 no mesmo horario nao causam double-booking", async () => {
  const H = { "Content-Type": "application/json", Cookie: adminCookie, "X-Clinic-Id": clinicA.id };
  const slotsRes = await httpJson(
    `/api/public/clinic/${clinicA.slug}/slots?serviceId=${svc.id}&professionalId=${prof.id}&days=21`,
  );
  const free = slotsRes.json.slots.filter((s) => s.available !== false);
  assert.ok(free.length >= 2);

  // 1) 4 requisicoes simultaneas no POST /api/admin/appointments para o mesmo slot
  const slot1 = free[0];
  const adminReqs = Array.from({ length: 4 }, (_, i) =>
    httpJson("/api/admin/appointments", {
      method: "POST",
      headers: H,
      body: JSON.stringify({
        patientId: pat.id,
        professionalId: prof.id,
        serviceId: svc.id,
        startsAt: slot1.startsAt,
        notes: `concorrente-admin-${i}`,
      }),
    }),
  );
  const adminRes = await Promise.all(adminReqs);
  const adminCreated = adminRes.filter((r) => r.status === 201);
  const adminRejected = adminRes.filter((r) => r.status === 409);
  assert.equal(adminCreated.length, 1, `Esperava 1 criacao no admin, vieram ${adminCreated.length}: ${adminRes.map((r) => r.status).join(",")}`);
  assert.equal(adminRejected.length, 3);

  // 2) 4 requisicoes simultaneas no POST /api/v1/appointments para o mesmo slot
  const slot2 = free[1];
  const v1Reqs = Array.from({ length: 4 }, (_, i) =>
    httpJson("/api/v1/appointments", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        patientId: pat.id,
        professionalId: prof.id,
        serviceId: svc.id,
        startsAt: slot2.startsAt,
        notes: `concorrente-v1-${i}`,
      }),
    }),
  );
  const v1Res = await Promise.all(v1Reqs);
  const v1Created = v1Res.filter((r) => r.status === 201);
  const v1Rejected = v1Res.filter((r) => r.status === 409);
  assert.equal(v1Created.length, 1, `Esperava 1 criacao na API v1, vieram ${v1Created.length}: ${v1Res.map((r) => r.status).join(",")}`);
  assert.equal(v1Rejected.length, 3);

  // 3) Reagendamento concorrente (/confirm/:token reschedule) com outro /book no mesmo slot
  const slotA = free[2];
  const slotB = free[3];
  if (slotA && slotB) {
    const b1 = await httpJson(`/api/public/clinic/${clinicA.slug}/book`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        serviceId: svc.id,
        professionalId: prof.id,
        startsAt: slotA.startsAt,
        patientName: "Paciente Reagenda",
        patientPhone: "11993334455",
      }),
    });
    assert.equal(b1.status, 201);
    const [resch, raceBook] = await Promise.all([
      httpJson(`/api/public/confirm/${b1.json.appointment.confirmToken}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reschedule", startsAt: slotB.startsAt, professionalId: prof.id }),
      }),
      httpJson(`/api/public/clinic/${clinicA.slug}/book`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serviceId: svc.id,
          professionalId: prof.id,
          startsAt: slotB.startsAt,
          patientName: "Paciente Corrida",
          patientPhone: "11994445566",
        }),
      }),
    ]);
    const okCount = [resch.status === 200, raceBook.status === 201].filter(Boolean).length;
    const conflictCount = [resch.status === 409, raceBook.status === 409].filter(Boolean).length;
    assert.equal(okCount, 1, `Esperava exatamente 1 vencedor no slotB, veio resch=${resch.status} book=${raceBook.status}`);
    assert.equal(conflictCount, 1);
  }
});

test("Pagamento & Fila: Pix concorrente reaproveita mesma cobranca; baixa dupla e consulta cancelada retornam 409", async () => {
  const H = { "Content-Type": "application/json", Cookie: adminCookie, "X-Clinic-Id": clinicA.id };

  // Cria atendimento na fila
  const add = await httpJson("/api/admin/fila", {
    method: "POST",
    headers: H,
    body: JSON.stringify({ patientId: pat.id, professionalId: prof.id, serviceId: svc.id, queixa: "Teste Pix" }),
  });
  assert.equal(add.status, 201);
  const aptId = add.json.item.id;

  // 3 chamadas concorrentes para gerar Pix de mesmo valor: apenas 1 transacao pendente deve existir
  const pixRes = await Promise.all(
    Array.from({ length: 3 }, () =>
      httpJson(`/api/admin/fila/${aptId}/pix`, {
        method: "POST",
        headers: H,
        body: JSON.stringify({ amountCents: 12000 }),
      }),
    ),
  );
  for (const r of pixRes) assert.equal(r.status, 201);
  const pendingIds = new Set(pixRes.map((r) => r.json.transactionId));
  assert.equal(pendingIds.size, 1, `Gerou ${pendingIds.size} transacoes Pix distintas em concorrencia`);

  const txId = pixRes[0].json.transactionId;
  // Baixa dupla do mesmo transactionId: segunda precisa dar 409 (nao lancar nova transacao!)
  const p1 = await httpJson(`/api/admin/fila/${aptId}/pagamento`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ method: "pix", transactionId: txId, amountCents: 12000 }),
  });
  assert.equal(p1.status, 201);
  const p2 = await httpJson(`/api/admin/fila/${aptId}/pagamento`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ method: "pix", transactionId: txId, amountCents: 12000 }),
  });
  assert.equal(p2.status, 409, `Segunda baixa do mesmo transactionId deveria dar 409, deu ${p2.status}`);

  // Consulta cancelada nunca pode receber confirmacao de sinal nem pagamento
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
      patientName: "Cancelado Nao Paga",
      patientPhone: "11991112233",
    }),
  });
  assert.equal(booked.status, 201);
  const cancelledId = booked.json.appointment.id;
  const sinalTxId = booked.json.transactionId;
  const del = await httpJson(`/api/admin/appointments/${cancelledId}`, { method: "DELETE", headers: H });
  assert.equal(del.status, 200);

  const depOnCancelled = await httpJson(`/api/admin/appointments/${cancelledId}/confirm-deposit`, {
    method: "POST",
    headers: H,
    body: "{}",
  });
  assert.equal(depOnCancelled.status, 409, `confirm-deposit em cancelado deu ${depOnCancelled.status}`);

  const payOnCancelled = await httpJson(`/api/admin/fila/${cancelledId}/pagamento`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ method: "dinheiro", amountCents: 5000 }),
  });
  assert.equal(payOnCancelled.status, 409, `fila pagamento em cancelado deu ${payOnCancelled.status}`);

  if (sinalTxId) {
    const txOnCancelled = await httpJson(`/api/admin/finance/transactions/${sinalTxId}/pay`, {
      method: "POST",
      headers: H,
      body: "{}",
    });
    assert.equal(txOnCancelled.status, 409, `finance pay em sinal de consulta cancelada deu ${txOnCancelled.status}`);
  }
});

test("Propostas e Contratos: aceite concorrente/expirado e ativacao concorrente sao bloqueados (409)", async () => {
  const H = { "Content-Type": "application/json", Cookie: adminCookie, "X-Clinic-Id": clinicA.id };

  // Proposta expirada nao pode ser aceita; aceite concorrente so passa uma vez
  const pExp = await httpJson(`/api/admin/patients/${pat.id}/proposals`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({
      title: "Proposta Expirada",
      totalCents: 50000,
      depositCents: 10000,
      validUntil: "2020-01-01",
      items: [{ name: svc.name, qty: 1, unitPriceCents: 50000 }],
    }),
  });
  assert.equal(pExp.status, 201);
  const rExp = await httpJson(`/api/public/proposal/${pExp.json.proposal.token}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "accept" }),
  });
  assert.equal(rExp.status, 409, `Proposta expirada aceita com status ${rExp.status}`);

  const pOk = await httpJson(`/api/admin/patients/${pat.id}/proposals`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({
      title: "Proposta Concorrente",
      totalCents: 60000,
      depositCents: 10000,
      items: [{ name: svc.name, qty: 1, unitPriceCents: 60000 }],
    }),
  });
  assert.equal(pOk.status, 201);
  const acceptRes = await Promise.all(
    Array.from({ length: 3 }, () =>
      httpJson(`/api/public/proposal/${pOk.json.proposal.token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "accept" }),
      }),
    ),
  );
  assert.equal(acceptRes.filter((r) => r.status === 200).length, 1, `Aceites 200: ${acceptRes.map((r) => r.status).join(",")}`);
  assert.equal(acceptRes.filter((r) => r.status === 409).length, 2);

  // Contrato: ativacao concorrente so passa uma vez
  const ct = await httpJson("/api/admin/contracts", {
    method: "POST",
    headers: H,
    body: JSON.stringify({
      kind: "paciente",
      title: "Contrato Concorrente",
      patientId: pat.id,
      totalCents: 30001,
      installments: 3,
      items: [{ serviceId: svc.id, qty: 1, unitCents: 30001 }],
    }),
  });
  assert.equal(ct.status, 201);
  const actRes = await Promise.all(
    Array.from({ length: 3 }, () =>
      httpJson(`/api/admin/contracts/${ct.json.contract.id}/status`, {
        method: "POST",
        headers: H,
        body: JSON.stringify({ status: "ativo" }),
      }),
    ),
  );
  assert.equal(actRes.filter((r) => r.status === 200).length, 1);
  assert.equal(actRes.filter((r) => r.status === 409).length, 2);
});

test("Cancelamento e no_show: cancelar consulta com sinal pago cancela cobrancas pendentes e no_show oculta Pix no portal", async () => {
  const H = { "Content-Type": "application/json", Cookie: adminCookie, "X-Clinic-Id": clinicA.id };
  const slots = await httpJson(`/api/public/clinic/${clinicA.slug}/slots?serviceId=${svc.id}&professionalId=${prof.id}&days=21`);
  const livre = slots.json.slots.filter((s) => s.available !== false).slice(-4);
  assert.ok(livre.length >= 2);

  // 1) Consulta com sinal já pago e cobrança complementar pendente -> cancelar via Agenda deve cancelar a transação pendente
  const cr = await httpJson("/api/admin/appointments", {
    method: "POST",
    headers: H,
    body: JSON.stringify({
      patientId: pat.id,
      professionalId: prof.id,
      serviceId: svc.id,
      startsAt: livre[0].startsAt,
      depositCents: 10000,
    }),
  });
  assert.equal(cr.status, 201);
  const aptId = cr.json.appointment.id;
  assert.equal((await httpJson(`/api/admin/appointments/${aptId}`, { method: "PATCH", headers: H, body: JSON.stringify({ depositStatus: "paid" }) })).status, 200);
  const pixRest = await httpJson(`/api/admin/fila/${aptId}/pix`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ amountCents: 20000 }),
  });
  assert.equal(pixRest.status, 201);
  const cancelRes = await httpJson(`/api/admin/appointments/${aptId}/status`, { method: "POST", headers: H, body: JSON.stringify({ status: "cancelled" }) });
  assert.equal(cancelRes.status, 200);
  const txAfter = db.prepare("SELECT status FROM transactions WHERE id = ?").get(pixRest.json.transactionId);
  assert.equal(txAfter?.status, "cancelled");

  // 2) Consulta com falta (no_show) e sinal pendente -> GET /confirm/:token nao oferece Pix pagavel
  const cr2 = await httpJson("/api/admin/appointments", {
    method: "POST",
    headers: H,
    body: JSON.stringify({
      patientId: pat.id,
      professionalId: prof.id,
      serviceId: svc.id,
      startsAt: livre[1].startsAt,
      depositCents: 10000,
    }),
  });
  assert.equal(cr2.status, 201);
  const apt2 = cr2.json.appointment;
  db.prepare("UPDATE clinics SET pix_key = 'pix@clinica.test', pix_key_type = 'email' WHERE id = ?").run(clinicA.id);
  assert.equal((await httpJson(`/api/admin/appointments/${apt2.id}/status`, { method: "POST", headers: H, body: JSON.stringify({ status: "no_show" }) })).status, 200);
  const portal = await httpJson(`/api/public/confirm/${apt2.confirmToken}`);
  assert.equal(portal.status, 200);
  assert.equal(portal.json.pix, null);
});
