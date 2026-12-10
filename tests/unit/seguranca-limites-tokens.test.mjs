// Segurança: limites de taxa IPv6 /64, teto por clínica, enumeração de tokens, entropia (>=96 bits) e webhook do WhatsApp.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { getSetupToken } from "../../server/security.mjs";
import { tvChaveDe } from "../../server/fila.mjs";
import { bootApp, OWNER, entrarComoDemo, desligarDemo, criarDona, configurarWhatsAppMeta } from "./helpers/app.mjs";

const ctx = await bootApp();
const { db, httpJson, loginAs, createUserWithClinic } = ctx;
after(() => ctx.close());

let adminCookie = "";
let clinicA = null;
let clinicB = null;
let validConfirmToken = "";
let validTriageToken = "";
let validProposalToken = "";
let validVerifyCode = "";
let validTvKey = "";

before(async () => {
  ({ clinicA } = await entrarComoDemo(ctx));
  desligarDemo(ctx);
  await criarDona(ctx, clinicA);
  await configurarWhatsAppMeta(ctx, (await loginAs(OWNER.email, OWNER.password)).cookie);
  adminCookie = (await loginAs(OWNER.email, OWNER.password)).cookie;

  const clinicBUser = createUserWithClinic("dona-b@teste.com", "senha-forte-clinica-b");
  clinicB = db.prepare("SELECT * FROM clinics WHERE id = ?").get(clinicBUser.clinicId);

  const H = { "Content-Type": "application/json", Cookie: adminCookie, "X-Clinic-Id": clinicA.id };
  const ap = db.prepare("SELECT id, confirm_token, triage_token, starts_at FROM appointments WHERE clinic_id = ? AND confirm_token IS NOT NULL LIMIT 1").get(clinicA.id);
  assert.ok(ap);
  db.prepare("UPDATE appointments SET starts_at = ? WHERE id = ?").run(new Date(Date.now() + 86400000).toISOString(), ap.id);
  validConfirmToken = ap.confirm_token;
  validTriageToken = ap.triage_token;

  const pat = db.prepare("SELECT id FROM patients WHERE clinic_id = ? LIMIT 1").get(clinicA.id);
  const prop = await httpJson(`/api/admin/patients/${pat.id}/proposals`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ title: "Plano Clareamento", items: [{ name: "Clareamento", qty: 1, unitCents: 90000 }], totalCents: 90000 }),
  });
  assert.equal(prop.status, 201, prop.text);
  validProposalToken = prop.json.proposal.token;

  const note = await httpJson(`/api/admin/patients/${pat.id}/notes`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ plan: "Plano para selo" }),
  });
  assert.equal(note.status, 201, note.text);
  const doc = await httpJson(`/api/admin/patients/${pat.id}/notes/${note.json.note.id}/documents`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ kind: "receita" }),
  });
  assert.equal(doc.status, 201, doc.text);
  validVerifyCode = doc.json.document.verifyCode;
  validTvKey = tvChaveDe(db, clinicA.id);
});

test("Vetor 12: IPv6 agrupado por /64 em rotas públicas e teto por clínica; login agrupa IPv6 por /64", async () => {
  const prevPub = process.env.PULSO_PUBLIC_RATE_MAX;
  const prevClinic = process.env.PULSO_PUBLIC_CLINIC_RATE_MAX;
  process.env.PULSO_PUBLIC_RATE_MAX = "3";
  process.env.PULSO_PUBLIC_CLINIC_RATE_MAX = "100";
  try {
    // 4 endereços IPv6 diferentes no mesmo /64 devem compartilhar o mesmo balde
    const statuses = [];
    for (let i = 1; i <= 4; i++) {
      const r = await httpJson("/api/public/confirm/token-inexistente-v6", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-For": `2001:db8:1111:2222::${i}` },
        body: JSON.stringify({ action: "confirm" }),
      });
      statuses.push(r.status);
    }
    assert.equal(statuses[3], 429, `Mesmo /64 IPv6 precisa travar na 4a tentativa (${statuses.join(",")})`);

    // Outro /64 não é afetado
    const otherSubnet = await httpJson("/api/public/confirm/token-inexistente-v6", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "2001:db8:1111:3333::1" },
      body: JSON.stringify({ action: "confirm" }),
    });
    assert.equal(otherSubnet.status, 404, "Outro /64 IPv6 continua passando");

    // Teto por clínica com IPs distintos e variação de caixa na rota
    process.env.PULSO_PUBLIC_RATE_MAX = "50";
    process.env.PULSO_PUBLIC_CLINIC_RATE_MAX = "3";
    const clinicStatuses = [];
    for (let i = 1; i <= 4; i++) {
      const targetUrl = i === 4 ? `/api/public/CLINIC/${clinicA.slug}/BOOK` : `/api/public/clinic/${clinicA.slug}/book`;
      const r = await httpJson(targetUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-For": `198.51.100.${i}` },
        body: JSON.stringify({ patientName: "A" }),
      });
      clinicStatuses.push(r.status);
    }
    assert.equal(clinicStatuses[3], 429, `Teto por clínica deve travar mesmo rodando IPv4 e maiúsculas (${clinicStatuses.join(",")})`);

    // Outra clínica continua livre
    const clinicBOk = await httpJson(`/api/public/clinic/${clinicB.slug}/book`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.99" },
      body: JSON.stringify({ patientName: "B" }),
    });
    assert.notEqual(clinicBOk.status, 429, "Teto da clínica A não bloqueia a clínica B");
  } finally {
    process.env.PULSO_PUBLIC_RATE_MAX = prevPub;
    if (prevClinic === undefined) delete process.env.PULSO_PUBLIC_CLINIC_RATE_MAX;
    else process.env.PULSO_PUBLIC_CLINIC_RATE_MAX = prevClinic;
  }

  // Login por IP agrupa IPv6 por /64 (30 falhas em emails distintos no mesmo /64 -> 31a dá 429)
  const loginStatuses = [];
  for (let i = 1; i <= 31; i++) {
    const r = await httpJson("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": `2001:db8:cafe:0001::${i.toString(16)}` },
      body: JSON.stringify({ email: `ghost-${i}@teste.com` }),
    });
    loginStatuses.push(r.status);
  }
  assert.equal(loginStatuses[30], 429, `Login no mesmo /64 IPv6 deve travar após 30 falhas (${loginStatuses.slice(-5).join(",")})`);
});

test("Vetor 4: limite por IP(/64) em falhas 404/401 de tokens públicos sem afetar consultas válidas + entropia >= 96 bits", async () => {
  const prev = process.env.PULSO_PUBLIC_TOKEN_FAIL_MAX;
  process.env.PULSO_PUBLIC_TOKEN_FAIL_MAX = "5";
  try {
    const ipBase = "2001:db8:dead:beef";
    // Consultas válidas em sequência não contam no limite de falhas
    for (let i = 0; i < 3; i++) {
      assert.equal((await httpJson(`/api/public/verify-document/${validVerifyCode}`, { headers: { "X-Forwarded-For": `${ipBase}::1` } })).status, 200);
      assert.equal((await httpJson(`/api/public/confirm/${validConfirmToken}`, { headers: { "X-Forwarded-For": `${ipBase}::1` } })).status, 200);
      assert.equal((await httpJson(`/api/public/triage/${validTriageToken}`, { headers: { "X-Forwarded-For": `${ipBase}::1` } })).status, 200);
      assert.equal((await httpJson(`/api/public/proposal/${validProposalToken}`, { headers: { "X-Forwarded-For": `${ipBase}::1` } })).status, 200);
      assert.equal((await httpJson(`/api/public/tv/${clinicA.slug}?k=${encodeURIComponent(validTvKey)}`, { headers: { "X-Forwarded-For": `${ipBase}::1` } })).status, 200);
    }

    // 5 falhas em IPs distintos no mesmo /64 (incluindo HEAD) -> 6a tentativa cai em 429 (inclusive caixa mista)
    const badReqs = [
      { url: "/api/public/verify-document/PLS-AAAAA-BBBBB-CCCCC-DDDDD", method: "GET" },
      { url: "/api/public/confirm/cfm_inexistente", method: "HEAD" },
      { url: "/api/public/triage/trg_inexistente", method: "GET" },
      { url: "/api/public/proposal/prop_inexistente", method: "GET" },
      { url: `/api/public/tv/${clinicA.slug}?k=chave-errada`, method: "GET" },
      { url: "/api/public/CONFIRM/cfm_inexistente", method: "HEAD" },
    ];
    const failStatuses = [];
    for (let i = 0; i < badReqs.length; i++) {
      const r = await httpJson(badReqs[i].url, {
        method: badReqs[i].method,
        headers: { "X-Forwarded-For": `${ipBase}::${i + 10}` },
      });
      failStatuses.push(r.status);
    }
    assert.equal(failStatuses[5], 429, `6a tentativa inválida (HEAD/GET) no mesmo /64 deve retornar 429 (${failStatuses.join(",")})`);

    // Outro /64 continua consultando normalmente
    const okOther = await httpJson(`/api/public/verify-document/${validVerifyCode}`, {
      headers: { "X-Forwarded-For": "2001:db8:dead:cafe::1" },
    });
    assert.equal(okOther.status, 200);
  } finally {
    if (prev === undefined) delete process.env.PULSO_PUBLIC_TOKEN_FAIL_MAX;
    else process.env.PULSO_PUBLIC_TOKEN_FAIL_MAX = prev;
  }

  // Entropia >= 96 bits em todos os tokens públicos gerados em runtime
  const svc = db.prepare("SELECT id FROM services WHERE clinic_id = ? AND active = 1 LIMIT 1").get(clinicA.id);
  const prof = db.prepare("SELECT id FROM professionals WHERE clinic_id = ? AND active = 1 LIMIT 1").get(clinicA.id);
  const slots = await httpJson(`/api/public/clinic/${clinicA.slug}/slots?serviceId=${svc.id}&professionalId=${prof.id}&days=21`);
  const freeSlot = slots.json.slots.filter((x) => x.available !== false).at(-1);
  const book = await httpJson(`/api/public/clinic/${clinicA.slug}/book`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ serviceId: svc.id, professionalId: prof.id, startsAt: freeSlot.startsAt, patientName: "Paciente Entropia", patientPhone: "11988881111" }),
  });
  assert.equal(book.status, 201, book.text);
  const genConfirmToken = book.json.appointment.confirmToken;
  const genTriageToken = book.json.appointment.triageToken;

  assert.match(validVerifyCode, /^PLS-[A-Z2-9]{5}-[A-Z2-9]{5}-[A-Z2-9]{5}-[A-Z2-9]{5}$/, `Código de verificação deve ter grupos base32 com >= 96 bits (${validVerifyCode})`);
  const propTokenBody = validProposalToken.replace(/^prop_/, "");
  assert.ok(Buffer.from(propTokenBody, "base64url").length >= 12, `Token de proposta < 96 bits: ${validProposalToken}`);
  const cfmBody = genConfirmToken.replace(/^cfm_/, "");
  assert.ok(Buffer.from(cfmBody, "base64url").length >= 12, `Token de confirmação < 96 bits: ${genConfirmToken}`);
  const trgBody = genTriageToken.replace(/^trg_/, "");
  assert.ok(Buffer.from(trgBody, "base64url").length >= 12, `Token de triagem < 96 bits: ${genTriageToken}`);
  assert.ok(Buffer.from(validTvKey, "base64url").length >= 12, `Chave da TV < 96 bits: ${validTvKey}`);
  const prevSetup = process.env.PULSO_SETUP_TOKEN;
  delete process.env.PULSO_SETUP_TOKEN;
  try {
    const setupTok = getSetupToken();
    assert.ok(Buffer.from(setupTok, "base64url").length >= 12, `Setup token < 96 bits: ${setupTok}`);
  } finally {
    if (prevSetup !== undefined) process.env.PULSO_SETUP_TOKEN = prevSetup;
  }
});

test("Vetor 10: falhas de autenticação no webhook do WhatsApp são limitadas por IP(/64)", async () => {
  const prev = process.env.PULSO_WA_WEBHOOK_FAIL_MAX;
  process.env.PULSO_WA_WEBHOOK_FAIL_MAX = "4";
  try {
    const hook = `/api/public/whatsapp/${clinicA.id}/webhook`;
    const statuses = [];
    for (let i = 1; i <= 5; i++) {
      const r = await httpJson(`${hook}?token=errado-${i}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-For": `2001:db8:bad1:0001::${i}` },
        body: JSON.stringify({ phone: "5511999999999", body: "oi" }),
      });
      statuses.push(r.status);
    }
    assert.equal(statuses[4], 429, `Falhas de webhook no mesmo /64 devem dar 429 (${statuses.join(",")})`);

    // GET challenge inválido também respeita limite
    const challengeBlocked = await httpJson(`${hook}?hub.mode=subscribe&hub.verify_token=errado&hub.challenge=123`, {
      headers: { "X-Forwarded-For": "2001:db8:bad1:0001::99" },
    });
    assert.equal(challengeBlocked.status, 429);

    // Outro /64 com challenge válido continua funcionando
    const okChallenge = await httpJson(`${hook}?hub.mode=subscribe&hub.verify_token=verifica-123&hub.challenge=ok-999`, {
      headers: { "X-Forwarded-For": "2001:db8:bad1:0002::1" },
    });
    assert.equal(okChallenge.status, 200);
    assert.equal(okChallenge.text, "ok-999");
  } finally {
    if (prev === undefined) delete process.env.PULSO_WA_WEBHOOK_FAIL_MAX;
    else process.env.PULSO_WA_WEBHOOK_FAIL_MAX = prev;
  }
});
