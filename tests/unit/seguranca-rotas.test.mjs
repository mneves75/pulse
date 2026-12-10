// Segurança das rotas: chave de API, limites, CORS, maiúsculas, SSRF, webhook e agendamento público.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import { origemPublica } from "../../server/security.mjs";
import { bootApp, OWNER, entrarComoDemo, criarIntruso, desligarDemo, criarDona, configurarWhatsAppMeta, criarEquipe } from "./helpers/app.mjs";

const ctx = await bootApp();
const { db, BASE, httpJson, loginAs } = ctx;
after(() => ctx.close());

const owner = OWNER;
let adminCookie = "";
let clinicA = null;
let adminProfessionalId = null;
let intruder = null;
let ownerCookie = "";
let waToken = "";

before(async () => {
  ({ adminCookie, clinicA, adminProfessionalId } = await entrarComoDemo(ctx));
  intruder = criarIntruso(ctx);
  desligarDemo(ctx);
  ownerCookie = await criarDona(ctx, clinicA);
  waToken = await configurarWhatsAppMeta(ctx, ownerCookie);
  await criarEquipe(ctx, ownerCookie, clinicA);
  {
    const dona = await loginAs(owner.email, owner.password);
    assert.equal(dona.status, 200, dona.text);
    adminCookie = dona.cookie;
  }
});

test("Segurança: chave de API nasce só leitura e link de confirmação vence depois da consulta", async () => {
  const H = { "Content-Type": "application/json", Cookie: adminCookie, "X-Clinic-Id": clinicA.id };
  const k = await httpJson("/api/admin/api-keys", { method: "POST", headers: H, body: JSON.stringify({ name: "Sem escopo" }) });
  assert.equal(k.status, 201);
  assert.deepEqual(k.json.record?.scopes, ["read"], JSON.stringify(k.json));
  const ap = db.prepare("SELECT id, confirm_token, starts_at FROM appointments WHERE clinic_id = ? AND confirm_token IS NOT NULL LIMIT 1").get(clinicA.id);
  assert.ok(ap, "há agendamento com link");
  const original = ap.starts_at;
  try {
    db.prepare("UPDATE appointments SET starts_at = ? WHERE id = ?").run(new Date(Date.now() + 86400000).toISOString(), ap.id);
    const vale = await httpJson(`/api/public/confirm/${ap.confirm_token}`);
    assert.equal(vale.status, 200, "link de consulta futura abre");
    db.prepare("UPDATE appointments SET starts_at = ? WHERE id = ?").run(new Date(Date.now() - 10 * 86400000).toISOString(), ap.id);
    const venceu = await httpJson(`/api/public/confirm/${ap.confirm_token}`);
    assert.equal(venceu.status, 404, "link de consulta de 10 dias atrás não abre mais");
  } finally {
    db.prepare("UPDATE appointments SET starts_at = ? WHERE id = ?").run(original, ap.id);
  }
});

test("Segurança/rotas públicas: limite de gravações por IP (429) e lista de clínicas fechada sem demo", async () => {
  const antes = process.env.PULSO_PUBLIC_RATE_MAX;
  process.env.PULSO_PUBLIC_RATE_MAX = "3";
  try {
    const st = [];
    for (let k = 0; k < 5; k++) {
      const r = await httpJson("/api/public/confirm/token-que-nao-existe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "confirm" }) });
      st.push(r.status);
    }
    assert.equal(st[st.length - 1], 429, `depois do limite vem 429 (${st.join(",")})`);
    // Leitura pública não conta no limite.
    const leitura = await httpJson("/api/public/clinics");
    assert.equal(leitura.status, 200);
  } finally {
    process.env.PULSO_PUBLIC_RATE_MAX = antes;
  }
  const comDemo = await httpJson("/api/public/clinics");
  assert.ok(comDemo.json.clinics.length > 0, "com demo ligada a lista aparece");
  const demoAntes = process.env.PULSO_DEMO;
  process.env.PULSO_DEMO = "0";
  try {
    const fechada = await httpJson("/api/public/clinics");
    assert.equal(fechada.status, 200);
    assert.deepEqual(fechada.json.clinics, [], "sem demo, nenhuma clínica é listada");
    process.env.PULSO_PUBLIC_CLINIC_LIST = "1";
    const liberada = await httpJson("/api/public/clinics");
    assert.ok(liberada.json.clinics.length > 0, "PULSO_PUBLIC_CLINIC_LIST=1 libera");
  } finally {
    process.env.PULSO_DEMO = demoAntes;
    delete process.env.PULSO_PUBLIC_CLINIC_LIST;
  }
});

test("Segurança/CORS: outra origem (até outra porta do próprio PC) não lê a API nem grava com a sessão", async () => {
  const H = { Cookie: adminCookie };
  for (const origem of ["http://localhost:9999", "http://127.0.0.1:5555", "http://192.168.0.10", "https://site-malicioso.test"]) {
    const leitura = await fetch(`${BASE}/api/admin/overview`, { headers: { ...H, Origin: origem } });
    assert.equal(leitura.headers.get("access-control-allow-origin"), null, `${origem} não recebe CORS`);
    const post = await fetch(`${BASE}/api/admin/whatsapp/ai/settings`, { method: "PUT", headers: { ...H, Origin: origem, "Content-Type": "application/json" }, body: "{}" });
    assert.equal(post.status, 403, `gravar vindo de ${origem} é bloqueado (CSRF)`);
  }
  const mesma = await fetch(`${BASE}/api/admin/whatsapp/ai/settings`, { method: "PUT", headers: { ...H, Origin: BASE, "Content-Type": "application/json" }, body: "{}" });
  assert.equal(mesma.status, 200, "a própria interface continua funcionando");
});

test("Segurança/maiúsculas: /API/Admin sem sessão é 401 e a recepção não lê prontuário trocando a caixa da URL", async () => {
  for (const p of ["/API/admin/overview", "/Api/Admin/patients", "/api/ADMIN/fila", "/API/ADMIN/WHATSAPP/AI"]) {
    assert.equal((await fetch(BASE + p)).status, 401, `${p} precisa de login`);
  }
  const rita = await loginAs("rita@clinica-a.com", "senha-inicial-forte");
  const RH = { Cookie: rita.cookie };
  const pac = db.prepare("SELECT id FROM patients WHERE clinic_id = ? AND allergies != '' LIMIT 1").get(clinicA.id) || db.prepare("SELECT id FROM patients WHERE clinic_id = ? LIMIT 1").get(clinicA.id);
  for (const base of ["/api/admin", "/API/ADMIN", "/Api/Admin"]) {
    const notas = await fetch(`${BASE}${base}/patients/${pac.id}/notes`, { headers: RH });
    assert.notEqual(notas.status, 200, `${base}/patients/:id/notes não abre para a recepção`);
    const ficha = await fetch(`${BASE}${base}/patients/${pac.id}`, { headers: RH });
    if (ficha.status === 200) {
      const j = await ficha.json();
      assert.ok(!j.patient?.allergies, `${base}/patients/:id não mostra alergia para a recepção`);
    }
    assert.notEqual((await fetch(`${BASE}${base}/whatsapp/ai`, { headers: RH })).status, 200, `${base}/whatsapp/ai é só da gestão`);
  }
});

test("Segurança/SSRF: porteiro barra a rede interna em todos os jeitos de escrever; webhook de clínica não lê a rede interna", async () => {
  const { isPrivateAddress, safeFetch } = await import("../../server/net-guard.mjs");
  for (const ip of ["127.0.0.1", "10.0.0.5", "172.16.3.4", "192.168.1.1", "169.254.169.254", "0.0.0.0", "100.64.0.1", "::1", "::ffff:7f00:1", "::ffff:127.0.0.1", "fe80::1", "fc00::1", "64:ff9b::7f00:1", "2002:7f00:1::"]) {
    assert.equal(isPrivateAddress(ip), true, `${ip} é interno`);
  }
  for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) assert.equal(isPrivateAddress(ip), false, `${ip} é público`);

  // Serviço "interno" na própria máquina: conta quantas requisições chegaram.
  const http = await import("node:http");
  const interno = { hits: 0 };
  const srv = http.createServer((req, res) => {
    interno.hits += 1;
    res.end("segredo-da-nuvem");
  });
  srv.listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  const pi = srv.address().port;
  try {
    for (const u of [`http://127.0.0.1:${pi}/`, `http://[::ffff:7f00:1]:${pi}/`, `http://localhost:${pi}/`, `http://user:senha@example.com/`, "http://169.254.169.254/latest/meta-data/", "file:///etc/passwd"]) {
      await assert.rejects(() => safeFetch(u, { timeoutMs: 2000 }), `porteiro recusa ${u}`);
    }
    assert.equal(interno.hits, 0, "nenhuma requisição chegou no serviço interno");

    // Webhook da clínica em produção: recusado ao salvar e na hora de entregar.
    const H = { "Content-Type": "application/json", Cookie: adminCookie };
    const antes = process.env.PULSO_ALLOW_PRIVATE_GATEWAYS;
    process.env.PULSO_ALLOW_PRIVATE_GATEWAYS = "0";
    try {
      for (const url of [`http://127.0.0.1:${pi}/hook`, "http://169.254.169.254/latest/meta-data/iam/", `http://[::ffff:7f00:1]:${pi}/`]) {
        const r = await httpJson("/api/admin/webhooks", { method: "POST", headers: H, body: JSON.stringify({ name: "Teste SSRF", url, events: ["appointment.created"] }) });
        assert.equal(r.status, 400, `webhook para ${url} é recusado: ${JSON.stringify(r.json)}`);
      }
    } finally {
      if (antes === undefined) delete process.env.PULSO_ALLOW_PRIVATE_GATEWAYS;
      else process.env.PULSO_ALLOW_PRIVATE_GATEWAYS = antes;
    }
    // Cadastrado quando era permitido (no PC da clínica) e entregue em produção: não chega.
    const criado = await httpJson("/api/admin/webhooks", { method: "POST", headers: H, body: JSON.stringify({ name: "n8n local", url: `http://127.0.0.1:${pi}/hook`, events: ["appointment.created"] }) });
    assert.equal(criado.status, 201, JSON.stringify(criado.json));
    const wid = criado.json.webhook?.id || criado.json.id;
    process.env.PULSO_ALLOW_PRIVATE_GATEWAYS = "0";
    try {
      const t = await httpJson(`/api/admin/webhooks/${wid}/test`, { method: "POST", headers: H, body: "{}" });
      assert.ok(!JSON.stringify(t.json || {}).includes("segredo-da-nuvem"), "a resposta interna não volta para a clínica");
    } finally {
      if (antes === undefined) delete process.env.PULSO_ALLOW_PRIVATE_GATEWAYS;
      else process.env.PULSO_ALLOW_PRIVATE_GATEWAYS = antes;
    }
    assert.equal(interno.hits, 0, "a entrega em produção não chegou no serviço interno");
    await httpJson(`/api/admin/webhooks/${wid}`, { method: "DELETE", headers: H });
  } finally {
    srv.close();
  }
});

test("Segurança/webhook do WhatsApp: sem token ou com token errado nada entra; mídia não escapa da pasta; outra clínica não abre a conversa", async () => {
  const hook = `/api/public/whatsapp/${clinicA.id}/webhook`;
  const falsa = { phone: "5566900000999", body: "mensagem forjada", pushName: "Forjado" };
  for (const q of ["", "?token=errado", "?token=" + "a".repeat(40)]) {
    const r = await httpJson(hook + q, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(falsa) });
    assert.equal(r.status, 401, `webhook${q || " sem token"} é recusado`);
  }
  assert.equal(db.prepare("SELECT 1 FROM wa_contacts WHERE clinic_id = ? AND phone LIKE '%900000999%'").get(clinicA.id), undefined, "nada foi salvo");
  const H = { Cookie: adminCookie };
  for (const f of ["..%2F..%2Fpulso.sqlite", "..%2Fsecrets.json", "wa_x.sqlite", "%2Fetc%2Fpasswd"]) {
    const r = await fetch(`${BASE}/api/admin/whatsapp/media/${f}`, { headers: H });
    assert.ok(r.status === 404 || r.status === 400, `mídia ${f} não abre (${r.status})`);
    const txt = await r.text();
    assert.ok(!txt.includes("SQLite format"), "o banco nunca sai pela mídia");
  }
  const conversa = db.prepare("SELECT id FROM wa_contacts WHERE clinic_id = ? LIMIT 1").get(clinicA.id);
  if (conversa) {
    const intruso = (await loginAs("intruso@teste.com", "nova-senha-bem-forte")).cookie;
    const r = await httpJson(`/api/admin/whatsapp/conversations/${conversa.id}`, { headers: { Cookie: intruso } });
    assert.ok(r.status === 404 || r.status === 403, `outra clínica não abre a conversa (${r.status})`);
    const env = await httpJson(`/api/admin/whatsapp/conversations/${conversa.id}/messages`, { method: "POST", headers: { Cookie: intruso, "Content-Type": "application/json" }, body: JSON.stringify({ text: "oi" }) });
    assert.ok(env.status === 404 || env.status === 403, `outra clínica não manda mensagem na conversa (${env.status})`);
  }
});

test("Segurança/agendamento público: quem sabe o telefone não lê nem troca a ficha; triagem só soma alergia; link não usa Host forjado", async () => {
  const pac = db.prepare("SELECT id, phone FROM patients WHERE clinic_id = ? AND phone != '' ORDER BY id LIMIT 1").get(clinicA.id);
  db.prepare("UPDATE patients SET name = 'Maria Original', cpf = '111.111.111-11', email = 'maria@real.test', allergies = 'Dipirona', medications = 'Losartana', blood_type = 'O+' WHERE id = ?").run(pac.id);
  const pub = await httpJson(`/api/public/clinic/${clinicA.slug}`);
  const svc = pub.json.services[0];
  const prof = pub.json.professionals[0];
  const slots = await httpJson(`/api/public/clinic/${clinicA.slug}/slots?serviceId=${svc.id}&professionalId=${prof.id}&days=21`);
  const livre = slots.json.slots.filter((x) => x.available !== false).at(-1);
  const book = await httpJson(`/api/public/clinic/${clinicA.slug}/book`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-Host": "site-falso.test", Host: "site-falso.test" },
    body: JSON.stringify({ serviceId: svc.id, professionalId: prof.id, startsAt: livre.startsAt, patientName: "Invasor Trocando Nome", patientPhone: pac.phone, patientEmail: "invasor@x.test", cpf: "999.999.999-99", chiefComplaint: "Teste" }),
  });
  assert.equal(book.status, 201, JSON.stringify(book.json));
  assert.ok(!JSON.stringify(book.json).includes("site-falso"), "link não pode usar o Host do pedido");
  assert.ok(!origemPublica(db).includes("site-falso"));
  const ficha = { ...db.prepare("SELECT name, cpf, email, allergies, medications, blood_type FROM patients WHERE id = ?").get(pac.id) };
  assert.deepEqual(ficha, {
    name: "Maria Original",
    cpf: "111.111.111-11",
    email: "maria@real.test",
    allergies: "Dipirona",
    medications: "Losartana",
    blood_type: "O+",
  });
  const bookApt = db.prepare("SELECT patient_id FROM appointments WHERE id = ?").get(book.json.appointment.id);
  assert.notEqual(bookApt.patient_id, pac.id, "agendamento público não vincula ficha existente pelo telefone");
  assert.equal(db.prepare("SELECT source FROM patients WHERE id = ?").get(bookApt.patient_id).source, "public_booking");
  // Agendamento interno pelo telefone continua vinculando à ficha principal e não à provisória do site.
  const livreAdmin = slots.json.slots.filter((x) => x.available !== false).at(-2);
  const admBook = await httpJson("/api/admin/appointments", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: adminCookie },
    body: JSON.stringify({ serviceId: svc.id, professionalId: prof.id, startsAt: livreAdmin.startsAt, patientName: "Qualquer", patientPhone: pac.phone }),
  });
  assert.equal(admBook.status, 201, JSON.stringify(admBook.json));
  assert.equal(admBook.json.appointment.patientId, pac.id, "agenda interna deve ignorar ficha public_booking ao buscar telefone");
  const admFila = await httpJson("/api/admin/fila", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: adminCookie },
    body: JSON.stringify({ name: "Demanda Espontânea", phone: pac.phone, professionalId: prof.id }),
  });
  assert.equal(admFila.status, 201, JSON.stringify(admFila.json));
  assert.equal(admFila.json.item.patient.id, pac.id, "demanda na fila deve ignorar ficha public_booking ao buscar telefone");
  // Nem /confirm nem /triage vazam dados da ficha existente com o mesmo telefone.
  const cfm = await httpJson(`/api/public/confirm/${book.json.appointment.confirmToken}`);
  assert.equal(cfm.status, 200);
  assert.ok(!JSON.stringify(cfm.json).includes("Maria Original"), "confirm não pode vazar nome de outra ficha");
  const tok = book.json.appointment.triageToken;
  const tri = await httpJson(`/api/public/triage/${tok}`);
  assert.equal(tri.status, 200);
  const dump = JSON.stringify(tri.json);
  for (const segredo of ["Dipirona", "Losartana", "111.111.111-11", "Maria", "Original", "O+"]) {
    assert.ok(!dump.includes(segredo), `triagem vazou ${segredo}`);
  }
  // Formulário vazio não apaga; alergia nova soma apenas na ficha isolada; excesso > 2000 retorna 400 sem truncar silenciosamente.
  await httpJson(`/api/public/triage/${tok}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chiefComplaint: "Dor de cabeça", allergies: "Penicilina", medications: "Ibuprofeno", consentLgpd: true }),
  });
  await httpJson(`/api/public/triage/${tok}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chiefComplaint: "Dor de cabeça", allergies: "Dipirona", medications: "", consentLgpd: true }),
  });
  const tooLong = await httpJson(`/api/public/triage/${tok}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chiefComplaint: "Dor de cabeça", allergies: "A".repeat(2005), medications: "", consentLgpd: true }),
  });
  assert.equal(tooLong.status, 400);
  assert.equal(tooLong.json.code, "TRIAGE_TEXT_TOO_LONG");
  const fichaOriginalDepois = { ...db.prepare("SELECT allergies, medications, cpf, blood_type FROM patients WHERE id = ?").get(pac.id) };
  assert.deepEqual(fichaOriginalDepois, { allergies: "Dipirona", medications: "Losartana", cpf: "111.111.111-11", blood_type: "O+" });
  const fichaReserva = db.prepare("SELECT allergies, medications FROM patients WHERE id = ?").get(bookApt.patient_id);
  assert.equal(fichaReserva.allergies, "Penicilina; Dipirona");
  assert.equal(fichaReserva.medications, "Ibuprofeno");
});
