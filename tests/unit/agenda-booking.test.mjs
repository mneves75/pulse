// Agendamento público ponta a ponta, isolamento multi-clínica e API v1.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { verifyPixPayload } from "../../server/pix.mjs";
import { bootApp, entrarComoDemo } from "./helpers/app.mjs";

const ctx = await bootApp();
const { db, httpJson } = ctx;
after(() => ctx.close());

let adminCookie = "";
let clinicA = null;
let clinicB = null;
let adminProfessionalId = null;

before(async () => {
  ({ adminCookie, clinicA, adminProfessionalId } = await entrarComoDemo(ctx));
});

test("Fluxo E2E completo: Agendamento Publico -> Double-Booking 409 -> Confirmacao -> Triagem -> ICS -> Proposta -> Pix -> Metricas do Raio-X", async () => {
  const pub = await httpJson(`/api/public/clinic/${clinicA.slug}`);
  assert.equal(pub.status, 200);
  assert.ok(pub.json.services.length > 0);
  assert.ok(pub.json.professionals.length > 0);

  const svc = pub.json.services[0];
  const prof = pub.json.professionals[0];
  const slotsRes = await httpJson(
    `/api/public/clinic/${clinicA.slug}/slots?serviceId=${svc.id}&professionalId=${prof.id}&days=14`,
  );
  assert.equal(slotsRes.status, 200);
  const freeSlot = (slotsRes.json.slots || []).find((s) => s.available !== false);
  assert.ok(freeSlot, "Deveria existir ao menos 1 horario livre nos proximos 14 dias");

  const bookRes = await httpJson(`/api/public/clinic/${clinicA.slug}/book`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      serviceId: svc.id,
      professionalId: prof.id,
      startsAt: freeSlot.startsAt,
      patientName: "Paciente Teste E2E",
      patientPhone: "11988776655",
      patientEmail: "e2e@pulso.test",
      chiefComplaint: "Dor lombar ha 3 dias",
    }),
  });
  assert.equal(bookRes.status, 201, JSON.stringify(bookRes.json));
  assert.equal(bookRes.json.ok, true);
  const aptId = bookRes.json.appointment.id;
  const patientId = bookRes.json.patient.id;
  const confirmToken = bookRes.json.appointment.confirmToken;
  const triageToken = bookRes.json.appointment.triageToken;
  if (svc.depositCents > 0) {
    assert.ok(bookRes.json.pix?.payload, "Deveria gerar payload Pix EMVCo");
    assert.equal(verifyPixPayload(bookRes.json.pix.payload), true);
  }

  const dupRes = await httpJson(`/api/public/clinic/${clinicA.slug}/book`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      serviceId: svc.id,
      professionalId: prof.id,
      startsAt: freeSlot.startsAt,
      patientName: "Outro Paciente Conflito",
      patientPhone: "11977665544",
    }),
  });
  assert.equal(dupRes.status, 409, "Double-booking precisa retornar 409");

  // "Pago tudo na clínica": a clínica deixa, o paciente escolhe, e não sai sinal nem Pix.
  const comSinal = pub.json.services.find((x) => x.depositCents > 0);
  if (comSinal && pub.json.clinic.depositRequired) {
    assert.equal(pub.json.clinic.payAtClinic, true);
    const sl = await httpJson(`/api/public/clinic/${clinicA.slug}/slots?serviceId=${comSinal.id}&professionalId=${prof.id}&days=14`);
    const livre = (sl.json.slots || []).filter((x) => x.available !== false && x.startsAt !== freeSlot.startsAt)[0];
    const naClinica = await httpJson(`/api/public/clinic/${clinicA.slug}/book`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serviceId: comSinal.id, professionalId: prof.id, startsAt: livre.startsAt, patientName: "Paga Na Clinica", patientPhone: "11966554433", pagarNaClinica: true }),
    });
    assert.equal(naClinica.status, 201, JSON.stringify(naClinica.json));
    assert.equal(db.prepare("SELECT deposit_cents FROM appointments WHERE id = ?").get(naClinica.json.appointment.id).deposit_cents, 0);
    assert.ok(!naClinica.json.pix?.payload, "sem sinal, sem Pix");
  }

  const conf = await httpJson(`/api/public/confirm/${confirmToken}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "confirm" }),
  });
  assert.equal(conf.status, 200);
  assert.equal(conf.json.ok, true);

  const tri = await httpJson(`/api/public/triage/${triageToken}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chiefComplaint: "Dor lombar intensa",
      allergies: "Dipirona",
      medications: "Nenhum",
      consentLgpd: true,
    }),
  });
  assert.equal(tri.status, 200);
  assert.equal(tri.json.ok, true);

  const icsRes = await httpJson(`/api/public/appointment/${confirmToken}/ics`);
  assert.equal(icsRes.status, 200);
  assert.ok(icsRes.text.includes("BEGIN:VCALENDAR"));

  const propCreate = await httpJson(`/api/admin/patients/${patientId}/proposals`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: adminCookie, "X-Clinic-Id": clinicA.id },
    body: JSON.stringify({
      title: "Plano Completo E2E",
      totalCents: 120000,
      depositCents: 20000,
      items: [{ name: svc.name, qty: 2, unitPriceCents: 60000 }],
    }),
  });
  assert.equal(propCreate.status, 201, JSON.stringify(propCreate.json));
  const propToken = propCreate.json.proposal?.token || propCreate.json.proposal?.publicToken;
  assert.ok(propToken, `Proposal sem token: ${JSON.stringify(propCreate.json.proposal)}`);

  const propAccept = await httpJson(`/api/public/proposal/${propToken}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "accept" }),
  });
  assert.equal(propAccept.status, 200);
  assert.equal(propAccept.json.ok, true);

  const beforeOv = await httpJson("/api/admin/overview", {
    headers: { Cookie: adminCookie, "X-Clinic-Id": clinicA.id },
  });
  assert.equal(beforeOv.status, 200);

  const depConf = await httpJson(`/api/admin/appointments/${aptId}/confirm-deposit`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: adminCookie, "X-Clinic-Id": clinicA.id },
    body: "{}",
  });
  assert.equal(depConf.status, 200);

  const afterOv = await httpJson("/api/admin/overview", {
    headers: { Cookie: adminCookie, "X-Clinic-Id": clinicA.id },
  });
  assert.equal(afterOv.status, 200);
  assert.ok(
    afterOv.json.kpis.received30dCents >= beforeOv.json.kpis.received30dCents,
    "Receita recebida deve refletir baixa do Pix",
  );

  // TV: sem o código não mostra a fila; com o código que o painel entrega, mostra.
  assert.equal((await httpJson(`/api/public/tv/${clinicA.slug}`)).status, 401);
  const chave = await httpJson(`/api/admin/tv/chave?slug=${clinicA.slug}`, { headers: { Cookie: adminCookie, "X-Clinic-Id": clinicA.id } });
  assert.equal(chave.status, 200, JSON.stringify(chave.json));
  const tvRes = await httpJson(`/api/public/tv/${clinicA.slug}?k=${encodeURIComponent(chave.json.key)}`);
  assert.equal(tvRes.status, 200);
  assert.equal(tvRes.json.clinic.slug, clinicA.slug);
  assert.equal((await httpJson(`/api/public/tv/${clinicA.slug}?k=${"x".repeat(chave.json.key.length)}`)).status, 401);
});

test("Isolamento Multi-Clinica: criar clinica B nao vaza pacientes da clinica A", async () => {
  const createRes = await httpJson("/api/admin/clinics", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: adminCookie, "X-Clinic-Id": clinicA.id },
    body: JSON.stringify({
      name: "Clinica Isolamento Sul",
      city: "Curitiba",
      state: "PR",
    }),
  });
  assert.equal(createRes.status, 201, JSON.stringify(createRes.json));
  clinicB = createRes.json.clinic;
  assert.equal(clinicB.specialty, "Odontologia");
  assert.ok(clinicB && clinicB.id !== clinicA.id);

  const listB = await httpJson("/api/admin/patients", {
    headers: { Cookie: adminCookie, "X-Clinic-Id": clinicB.id },
  });
  assert.equal(listB.status, 200);
  const leaked = (listB.json.patients || []).some((p) => p.name === "Paciente Teste E2E");
  assert.equal(leaked, false, "Paciente da Clinica A jamais pode aparecer na Clinica B");
});

test("API v1: cria chave pls_live_, autentica via Bearer e executa endpoints v1", async () => {
  const keyRes = await httpJson("/api/admin/api-keys", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: adminCookie, "X-Clinic-Id": clinicA.id },
    body: JSON.stringify({ name: "Teste Integracao", scopes: ["read", "write"] }),
  });
  assert.equal(keyRes.status, 201, JSON.stringify(keyRes.json));
  const apiKeySecret = typeof keyRes.json.apiKey === "string" ? keyRes.json.apiKey : keyRes.json.secret;
  assert.ok(apiKeySecret && apiKeySecret.startsWith("pls_live_"), JSON.stringify(keyRes.json));

  const v1Clinic = await httpJson("/api/v1/clinic", {
    headers: { Authorization: `Bearer ${apiKeySecret}` },
  });
  assert.equal(v1Clinic.status, 200);
  assert.equal(v1Clinic.json.clinic.id, clinicA.id);

  const v1Pix = await httpJson("/api/v1/pix/charge", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKeySecret}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ description: "Cobranca API v1", amountCents: 9900 }),
  });
  assert.equal(v1Pix.status, 201, JSON.stringify(v1Pix.json));
  assert.equal(verifyPixPayload(v1Pix.json.pix.payload), true);

  const v1Rec = await httpJson("/api/v1/recovery", {
    headers: { Authorization: `Bearer ${apiKeySecret}` },
  });
  assert.equal(v1Rec.status, 200);

  const v1Fin = await httpJson("/api/v1/finance/summary", {
    headers: { Authorization: `Bearer ${apiKeySecret}` },
  });
  assert.equal(v1Fin.status, 200);
});
