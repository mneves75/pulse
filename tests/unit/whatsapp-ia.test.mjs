// WhatsApp (credenciais, webhook, isolamento, gateway), IA nas conversas e multiatendimento.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { verifyPixPayload } from "../../server/pix.mjs";
import { hashPassword } from "../../server/db.mjs";
import { bootApp, OWNER, entrarComoDemo, criarIntruso, desligarDemo } from "./helpers/app.mjs";

const ctx = await bootApp();
const { db, httpJson, loginAs, tmpWaDir } = ctx;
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
});

test("WhatsApp: credenciais criptografadas no banco e segredo nunca volta para a tela", async () => {
  const ownerId = `usr_${crypto.randomBytes(6).toString("hex")}`;
  db.prepare(
    "INSERT INTO users (id, name, email, password_hash, role, default_clinic_id, active, created_at) VALUES (?, 'Dona A', ?, ?, 'owner', ?, 1, ?)",
  ).run(ownerId, owner.email, hashPassword(owner.password), clinicA.id, new Date().toISOString());
  db.prepare("INSERT INTO clinic_members (user_id, clinic_id, role, created_at) VALUES (?, ?, 'owner', ?)").run(
    ownerId,
    clinicA.id,
    new Date().toISOString(),
  );
  ownerCookie = (await loginAs(owner.email, owner.password)).cookie;
  const H = { "Content-Type": "application/json", Cookie: ownerCookie };

  const bad = await httpJson("/api/admin/whatsapp/config", {
    method: "PUT",
    headers: H,
    body: JSON.stringify({ provider: "meta", fields: { phoneNumberId: "123" } }),
  });
  assert.equal(bad.status, 400, "Token obrigatorio");

  const save = await httpJson("/api/admin/whatsapp/config", {
    method: "PUT",
    headers: H,
    body: JSON.stringify({
      provider: "meta",
      fields: { phoneNumberId: "998877", token: "EAAG-SEGREDO-META", verifyToken: "verifica-123", appSecret: "app-secret-xyz" },
    }),
  });
  assert.equal(save.status, 200, JSON.stringify(save.json));
  const meta = save.json.providers.meta.fields;
  assert.equal(meta.find((f) => f.key === "token").value, "", "Segredo nao pode voltar para a tela");
  assert.equal(meta.find((f) => f.key === "token").configured, true);
  assert.equal(meta.find((f) => f.key === "phoneNumberId").value, "998877");

  const raw = db.prepare("SELECT config_enc FROM wa_connections WHERE clinic_id = ?").get(clinicA.id).config_enc;
  assert.ok(raw.startsWith("enc1:") && !raw.includes("SEGREDO") && !raw.includes("998877"), "Banco so guarda cifrado");

  // Salvar de novo sem o token mantem o token antigo.
  const keep = await httpJson("/api/admin/whatsapp/config", {
    method: "PUT",
    headers: H,
    body: JSON.stringify({ provider: "meta", fields: { phoneNumberId: "998877", token: "" } }),
  });
  assert.equal(keep.status, 200);
  assert.equal(keep.json.providers.meta.fields.find((f) => f.key === "token").configured, true);

  const cfg = await httpJson("/api/admin/whatsapp/config", { headers: { Cookie: ownerCookie } });
  waToken = new URL(cfg.json.webhook.url).searchParams.get("token");
  assert.ok(waToken.startsWith("pwh_"));
});

test("WhatsApp: webhook exige token/assinatura, aceita Meta e gateways, ignora grupo e repeticao", async () => {
  const hook = `/api/public/whatsapp/${clinicA.id}/webhook`;
  const J = { "Content-Type": "application/json" };

  const noAuth = await httpJson(hook, { method: "POST", headers: J, body: JSON.stringify({ phone: "5511900000001", text: { message: "oi" } }) });
  assert.equal(noAuth.status, 401);

  const verify = await httpJson(`${hook}?hub.mode=subscribe&hub.verify_token=verifica-123&hub.challenge=777`);
  assert.equal(verify.status, 200);
  assert.equal(verify.text, "777");
  const verifyBad = await httpJson(`${hook}?hub.mode=subscribe&hub.verify_token=errado&hub.challenge=777`);
  assert.equal(verifyBad.status, 403);

  // Paciente do seed (5561900000101) escreve pela API oficial, com assinatura HMAC da Meta.
  const metaBody = JSON.stringify({
    entry: [{ changes: [{ value: {
      contacts: [{ wa_id: "5561900000101", profile: { name: "Paciente Seed" } }],
      messages: [{ from: "5561900000101", id: "wamid.META1", text: { body: "Bom dia, quero remarcar" } }],
    } }] }],
  });
  const sig = "sha256=" + crypto.createHmac("sha256", "app-secret-xyz").update(metaBody).digest("hex");
  const metaOk = await httpJson(hook, { method: "POST", headers: { ...J, "X-Hub-Signature-256": sig }, body: metaBody });
  assert.equal(metaOk.status, 200, JSON.stringify(metaOk.json));
  assert.equal(metaOk.json.received, 1);
  const metaForged = await httpJson(hook, {
    method: "POST",
    headers: { ...J, "X-Hub-Signature-256": "sha256=" + "0".repeat(64) },
    body: metaBody,
  });
  assert.equal(metaForged.status, 401, "Assinatura falsa e recusada");
  // Formato da Meta sem assinatura não entra só com o token da URL (que vaza em log de proxy).
  const semAssinatura = await httpJson(`${hook}?token=${waToken}`, { method: "POST", headers: J, body: metaBody.replace("wamid.META1", "wamid.META2") });
  assert.equal(semAssinatura.status, 401, "payload da Meta sem HMAC é recusado mesmo com o token");

  // Mesmo paciente, sem o 9o digito (formato que o WhatsApp as vezes manda), via Evolution.
  const evo = await httpJson(`${hook}?token=${waToken}`, {
    method: "POST",
    headers: J,
    body: JSON.stringify({ data: { key: { remoteJid: "556100000101@s.whatsapp.net", id: "EVO1" }, message: { conversation: "Pode ser quinta?" } } }),
  });
  assert.equal(evo.json.received, 1);
  const dup = await httpJson(`${hook}?token=${waToken}`, {
    method: "POST",
    headers: J,
    body: JSON.stringify({ data: { key: { remoteJid: "556100000101@s.whatsapp.net", id: "EVO1" }, message: { conversation: "Pode ser quinta?" } } }),
  });
  assert.equal(dup.json.received, 0, "Reentrega nao duplica");
  const group = await httpJson(`${hook}?token=${waToken}`, {
    method: "POST",
    headers: J,
    body: JSON.stringify({ data: { key: { remoteJid: "120363@g.us", id: "G1" }, message: { conversation: "grupo" } } }),
  });
  assert.equal(group.json.received, 0, "Grupo nao vira conversa");

  const list = await httpJson("/api/admin/whatsapp/conversations", { headers: { Cookie: ownerCookie } });
  const conv = list.json.conversations.filter((c) => c.phone.endsWith("00000101"));
  assert.equal(conv.length, 1, "Com e sem 9o digito e a mesma conversa");
  assert.equal(conv[0].unreadCount, 2);
  assert.ok(conv[0].patientId, "Vinculou sozinho ao paciente pelo telefone");

  const msgs = await httpJson(`/api/admin/whatsapp/conversations/${conv[0].id}/messages`, { headers: { Cookie: ownerCookie } });
  assert.deepEqual(msgs.json.messages.map((m) => m.body), ["Bom dia, quero remarcar", "Pode ser quinta?"]);
  const after = await httpJson("/api/admin/whatsapp/conversations", { headers: { Cookie: ownerCookie } });
  assert.equal(after.json.conversations.find((c) => c.id === conv[0].id).unreadCount, 0, "Abrir marca como lida");
});

test("WhatsApp: outra clinica nao le conversas nem injeta mensagem com o proprio token", async () => {
  const intruderNow = (await loginAs("intruso@teste.com", "nova-senha-bem-forte")).cookie;
  const read = await httpJson("/api/admin/whatsapp/conversations", { headers: { Cookie: intruderNow, "X-Clinic-Id": clinicA.id } });
  assert.equal(read.status, 403);
  const mine = await httpJson("/api/admin/whatsapp/conversations", { headers: { Cookie: intruderNow } });
  assert.equal(mine.status, 200);
  assert.equal(mine.json.conversations.length, 0);
  const convA = db.prepare("SELECT id FROM wa_contacts WHERE clinic_id = ? LIMIT 1").get(clinicA.id);
  const peek = await httpJson(`/api/admin/whatsapp/conversations/${convA.id}/messages`, { headers: { Cookie: intruderNow } });
  assert.equal(peek.status, 404, "Id de conversa alheia nao abre");

  const cfgB = await httpJson("/api/admin/whatsapp/config", { headers: { Cookie: intruderNow } });
  const tokenB = new URL(cfgB.json.webhook.url).searchParams.get("token");
  const inject = await httpJson(`/api/public/whatsapp/${clinicA.id}/webhook?token=${tokenB}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: "5511900000009", text: { message: "injetada" } }),
  });
  assert.equal(inject.status, 401, "Token de uma clinica nao vale na outra");

  const traversal = await httpJson("/api/admin/whatsapp/media/..%2F..%2Fpulso.sqlite", { headers: { Cookie: ownerCookie } });
  assert.equal(traversal.status, 404);
});

test("WhatsApp: envio via gateway (WAHA), falha fica registrada e Pix sai com copia e cola valido", async () => {
  const H = { "Content-Type": "application/json", Cookie: ownerCookie };
  const http = await import("node:http");
  const received = [];
  const gw = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      received.push({ url: req.url, key: req.headers["x-api-key"], body: JSON.parse(b || "{}") });
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end("{}");
    });
  });
  gw.listen(0, "127.0.0.1");
  await new Promise((r) => gw.once("listening", r));
  try {
    const created = await httpJson("/api/admin/whatsapp/conversations", {
      method: "POST",
      headers: H,
      body: JSON.stringify({ phone: "(11) 97777-6666", name: "Lead Novo" }),
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const convId = created.json.conversation.id;
    assert.equal(created.json.conversation.phone, "5511977776666");

    // Meta configurada mas sem rede real: a mensagem fica salva como "nao enviada" com motivo.
    await httpJson("/api/admin/whatsapp/config", {
      method: "PUT",
      headers: H,
      body: JSON.stringify({ provider: "waha", fields: { url: "notaurl" } }),
    }).then((r) => assert.equal(r.status, 400, "URL invalida e recusada"));

    await httpJson("/api/admin/whatsapp/provider", { method: "POST", headers: H, body: JSON.stringify({ provider: "baileys" }) });
    const offline = await httpJson(`/api/admin/whatsapp/conversations/${convId}/messages`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({ text: "Oi! Tudo bem?" }),
    });
    assert.equal(offline.status, 201);
    assert.equal(offline.json.message.status, "failed");
    assert.ok(offline.json.message.error.includes("QR"));

    const saveWaha = await httpJson("/api/admin/whatsapp/config", {
      method: "PUT",
      headers: H,
      body: JSON.stringify({ provider: "waha", fields: { url: `http://127.0.0.1:${gw.address().port}`, apiKey: "waha-key" } }),
    });
    assert.equal(saveWaha.status, 200);
    const status = await httpJson("/api/admin/whatsapp/status", { headers: { Cookie: ownerCookie } });
    assert.equal(status.json.provider, "waha");
    assert.equal(status.json.status, "connected");

    const sent = await httpJson(`/api/admin/whatsapp/conversations/${convId}/messages`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({ text: "Sua consulta está confirmada." }),
    });
    assert.equal(sent.json.message.status, "sent", JSON.stringify(sent.json));
    assert.equal(sent.json.message.author, "Dona A");
    assert.equal(received.at(-1).url, "/api/sendText");
    assert.equal(received.at(-1).key, "waha-key");
    assert.equal(received.at(-1).body.chatId, "5511977776666@c.us");

    const pix = await httpJson(`/api/admin/whatsapp/conversations/${convId}/pix`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({ amountCents: 15000, description: "Sinal da consulta" }),
    });
    assert.equal(pix.status, 201, JSON.stringify(pix.json));
    assert.equal(verifyPixPayload(pix.json.message.pix.payload), true);
    assert.ok(received.at(-1).body.text.includes(pix.json.message.pix.payload));
  } finally {
    gw.close();
  }
});

// ======================================================================
// IA NAS CONVERSAS
// ======================================================================
test("IA: responde sozinha com dados da clinica, respeita regras de saude, passa para a equipe e pausa quando humano assume", async () => {
  const H = { "Content-Type": "application/json", Cookie: ownerCookie };
  const http = await import("node:http");
  const calls = [];
  const llm = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      const body = JSON.parse(b || "{}");
      calls.push({ auth: req.headers.authorization, body });
      const last = String(body.messages?.at(-1)?.content || "").toLowerCase();
      const content = last.includes("peito")
        ? "Isso pode ser grave. Ligue agora para o 192 (SAMU) ou vá ao pronto-socorro. [ATENDENTE]"
        : last.includes("teste de conex")
          ? "OK"
          : "Claro! A consulta custa R$ 380. Quer o link para escolher o horário?";
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    });
  });
  llm.listen(0, "127.0.0.1");
  await new Promise((r) => llm.once("listening", r));
  const waitFor = async (fn, ms = 3000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const v = fn();
      if (v) return v;
      await new Promise((r) => setTimeout(r, 30));
    }
    return fn();
  };
  const hook = `/api/public/whatsapp/${clinicA.id}/webhook?token=${waToken}`;
  const inbound = (phone, text, id) =>
    httpJson(hook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: { key: { remoteJid: `${phone}@s.whatsapp.net`, id } }, pushName: "Mariana", message: {}, text: { message: text } , phone }),
    });
  const iaMsgs = (contactId) =>
    db.prepare("SELECT * FROM wa_messages WHERE contact_id = ? AND author = 'IA' ORDER BY created_at, rowid").all(contactId);

  try {
    await httpJson("/api/admin/whatsapp/provider", { method: "POST", headers: H, body: JSON.stringify({ provider: "baileys" }) });

    const noKey = await httpJson("/api/admin/whatsapp/ai/provider", {
      method: "PUT",
      headers: H,
      body: JSON.stringify({ provider: "openai" }),
    });
    assert.equal(noKey.status, 400, "Sem chave nao salva");

    const save = await httpJson("/api/admin/whatsapp/ai/provider", {
      method: "PUT",
      headers: H,
      body: JSON.stringify({ provider: "openai", apiKey: "sk-test-SEGREDO-IA", model: "gpt-4o-mini", baseUrl: `http://127.0.0.1:${llm.address().port}/v1` }),
    });
    assert.equal(save.status, 200, JSON.stringify(save.json));
    assert.equal(save.json.hasApiKey, true);
    assert.ok(!JSON.stringify(save.json).includes("SEGREDO"), "Chave nao volta para a tela");
    const rawAi = db.prepare("SELECT config_enc FROM clinic_ai WHERE clinic_id = ?").get(clinicA.id).config_enc;
    assert.ok(rawAi.startsWith("enc1:") && !rawAi.includes("SEGREDO"), "Chave da IA criptografada no banco");

    const t = await httpJson("/api/admin/whatsapp/ai/test", { method: "POST", headers: H, body: "{}" });
    assert.equal(t.json.ok, true, JSON.stringify(t.json));
    assert.equal(calls.at(-1).auth, "Bearer sk-test-SEGREDO-IA");

    const settings = await httpJson("/api/admin/whatsapp/ai/settings", {
      method: "PUT",
      headers: H,
      body: JSON.stringify({
        autoReply: true,
        debounceSec: 0,
        keywords: [{ words: "endereço, onde fica", reply: "Oi, {nome}! A {clinica} fica no endereço do nosso site." }],
      }),
    });
    assert.equal(settings.json.autoReply, true);

    const conv = db.prepare("SELECT * FROM wa_contacts WHERE clinic_id = ? AND phone LIKE '%00000101'").get(clinicA.id);
    db.prepare("UPDATE wa_contacts SET ai_paused_until = NULL, needs_human = 0 WHERE id = ?").run(conv.id);

    // 1) Pergunta de preco: a IA responde sozinha.
    await inbound("5561900000101", "Quanto custa a consulta?", "IA-1");
    const r1 = await waitFor(() => iaMsgs(conv.id).length >= 1 && iaMsgs(conv.id));
    assert.ok(r1, "IA tinha que responder");
    assert.ok(r1[0].body.includes("R$ 380"));
    assert.ok(!r1[0].body.startsWith("Claro"), "Humanizador tira o 'Claro!' de robo");
    const prompt = calls.at(-1).body.messages[0].content;
    assert.ok(prompt.includes("192 (SAMU)") && prompt.includes("Nunca dê diagnóstico"), "Regras de saude no prompt");
    assert.ok(prompt.includes(`/c/${clinicA.slug}`), "Link de agendamento da clinica no prompt");
    assert.ok(prompt.includes("Mariana Albuquerque"), "Sabe quem e o paciente vinculado");
    const pat = db.prepare("SELECT allergies, medications FROM patients WHERE id = ?").get(conv.patient_id);
    for (const sensitive of [pat.allergies, pat.medications].filter((v) => v && v.length > 3)) {
      assert.ok(!prompt.includes(sensitive), "Dado clinico do prontuario nao vai para a IA");
    }

    // 2) Palavra-chave responde por regra, sem gastar IA.
    const before = calls.length;
    await inbound("5561900000101", "Qual o endereço de vocês?", "IA-2");
    const r2 = await waitFor(() => iaMsgs(conv.id).length >= 2 && iaMsgs(conv.id));
    assert.ok(r2[1].body.includes("Mariana") && r2[1].body.includes(clinicA.name), r2[1].body);
    assert.equal(calls.length, before, "Regra nao chama a IA");

    // 3) Emergencia: manda para o SAMU, marca 'precisa de atendente' e pausa a IA.
    await inbound("5561900000101", "Estou com dor no peito forte", "IA-3");
    const r3 = await waitFor(() => iaMsgs(conv.id).length >= 3 && iaMsgs(conv.id));
    assert.ok(r3[2].body.includes("192") && !r3[2].body.includes("[ATENDENTE]"), r3[2].body);
    const flagged = await httpJson("/api/admin/whatsapp/conversations", { headers: { Cookie: ownerCookie } });
    const fc = flagged.json.conversations.find((c) => c.id === conv.id);
    assert.equal(fc.needsHuman, true);
    assert.ok(fc.aiPausedUntil, "IA pausada depois de passar para a equipe");

    const callsBefore = calls.length;
    await inbound("5561900000101", "alo?", "IA-4");
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(iaMsgs(conv.id).length, 3, "Pausada: IA nao responde por cima da equipe");
    assert.equal(calls.length, callsBefore);

    // 4) Retomar a IA e depois o atendente responder: pausa de novo.
    const resumed = await httpJson(`/api/admin/whatsapp/conversations/${conv.id}/ai`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({ paused: false }),
    });
    assert.equal(resumed.json.conversation.aiPausedUntil, null);
    assert.equal(resumed.json.conversation.needsHuman, false);
    await httpJson(`/api/admin/whatsapp/conversations/${conv.id}/messages`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({ text: "Oi Mariana, aqui é a Dra. Marina." }),
    });
    const afterHuman = db.prepare("SELECT ai_paused_until FROM wa_contacts WHERE id = ?").get(conv.id);
    assert.ok(afterHuman.ai_paused_until && Date.parse(afterHuman.ai_paused_until) > Date.now(), "Humano respondeu: IA pausa");

    // 5) Sugestao de resposta: gera texto mas nao envia.
    const countBefore = db.prepare("SELECT COUNT(*) AS n FROM wa_messages WHERE contact_id = ?").get(conv.id).n;
    const draft = await httpJson(`/api/admin/whatsapp/conversations/${conv.id}/ai-draft`, { method: "POST", headers: H, body: "{}" });
    assert.equal(draft.status, 200, JSON.stringify(draft.json));
    assert.ok(draft.json.text.length > 5);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM wa_messages WHERE contact_id = ?").get(conv.id).n, countBefore);

    // 6) Lista de pacientes mostra a conversa do WhatsApp.
    const pts = await httpJson("/api/admin/patients", { headers: { Cookie: ownerCookie } });
    const mariana = pts.json.patients.find((p) => p.id === conv.patient_id);
    assert.equal(mariana.waContactId, conv.id);
    assert.ok(mariana.waLastMessageAt);
  } finally {
    llm.close();
  }
});

test("IA: intruso nao le nem troca a configuracao de IA de outra clinica", async () => {
  const intruderNow = (await loginAs("intruso@teste.com", "nova-senha-bem-forte")).cookie;
  const read = await httpJson("/api/admin/whatsapp/ai", { headers: { Cookie: intruderNow, "X-Clinic-Id": clinicA.id } });
  assert.equal(read.status, 403);
  const own = await httpJson("/api/admin/whatsapp/ai", { headers: { Cookie: intruderNow } });
  assert.equal(own.status, 200);
  assert.equal(own.json.provider.hasApiKey, false, "Chave da clinica A nao aparece para a clinica B");
  assert.equal(own.json.settings.autoReply, false, "IA comeca desligada");
});

// ======================================================================
// IA: licoes da issue #51 do ZapFlow (conferidas na doc da Anthropic)
// ======================================================================
test("IA (Claude 5.x): boas-vindas antes da IA nao vira prefill, max_tokens com folga, data no prompt, falha vai para a equipe", async () => {
  const H = { "Content-Type": "application/json", Cookie: ownerCookie };
  const http = await import("node:http");
  const gwSent = [];
  const gw = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      gwSent.push(JSON.parse(b || "{}"));
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end("{}");
    });
  });
  gw.listen(0, "127.0.0.1");
  await new Promise((r) => gw.once("listening", r));
  const realFetch = globalThis.fetch;
  const calls = [];
  let anthropicMode = "ok";
  // Imita as regras da API: comeca e termina com user, sem temperature, conta raciocinio no max_tokens.
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith("https://api.anthropic.com/")) return realFetch(url, init);
    const body = JSON.parse(init.body);
    calls.push(body);
    const msgs = body.messages;
    const bad =
      msgs[0]?.role !== "user" ||
      msgs.at(-1)?.role !== "user" ||
      msgs.some((m, i) => i > 0 && msgs[i - 1].role === m.role) ||
      "temperature" in body;
    if (bad) return new Response(JSON.stringify({ error: { message: "prefill not supported" } }), { status: 400 });
    if (anthropicMode === "fail") return new Response(JSON.stringify({ error: { message: "credit balance too low" } }), { status: 400 });
    return new Response(JSON.stringify({ content: [{ type: "thinking", thinking: "" }, { type: "text", text: "A consulta clínica custa R$ 380. Quer o link para escolher o horário?" }] }), { status: 200 });
  };
  const waitFor = async (fn, ms = 3000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const v = fn();
      if (v) return v;
      await new Promise((r) => setTimeout(r, 30));
    }
    return fn();
  };
  try {
    await httpJson("/api/admin/whatsapp/config", {
      method: "PUT",
      headers: H,
      body: JSON.stringify({ provider: "waha", fields: { url: `http://127.0.0.1:${gw.address().port}`, apiKey: "k" } }),
    });
    const sp = await httpJson("/api/admin/whatsapp/ai/provider", {
      method: "PUT",
      headers: H,
      body: JSON.stringify({ provider: "anthropic", apiKey: "sk-ant-test", model: "claude-haiku-5-5" }),
    });
    assert.equal(sp.status, 200, JSON.stringify(sp.json));
    await httpJson("/api/admin/whatsapp/ai/settings", {
      method: "PUT",
      headers: H,
      body: JSON.stringify({ autoReply: true, debounceSec: 0, keywords: [], welcome: { enabled: true }, away: { enabled: false } }),
    });

    const hook = `/api/public/whatsapp/${clinicA.id}/webhook?token=${waToken}`;
    await httpJson(hook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "5511955554444", senderName: "Joana Prado", text: { message: "Oi! Quanto custa a consulta?" }, messageId: "C5-1" }),
    });
    const contact = await waitFor(() => db.prepare("SELECT * FROM wa_contacts WHERE clinic_id = ? AND phone = '5511955554444'").get(clinicA.id));
    assert.ok(contact, "Contato criado");
    const outs = await waitFor(() => {
      const r = db.prepare("SELECT * FROM wa_messages WHERE contact_id = ? AND direction = 'out' ORDER BY created_at, rowid").all(contact.id);
      return r.length >= 2 && r;
    });
    assert.ok(outs, "Boas-vindas + resposta da IA");
    assert.ok(outs[1].body.includes("R$ 380"), outs[1].body);
    const call = calls.at(-1);
    assert.equal(call.messages.at(-1).role, "user", "Termina com o paciente (sem prefill)");
    assert.ok(call.messages.at(-1).content.includes("Quanto custa"));
    assert.ok(call.system.includes("A CLÍNICA JÁ ENVIOU") && call.system.includes("Já vamos te atender"), "Boas-vindas vai no system");
    assert.ok(call.max_tokens >= 4096, "Folga para o raciocinio do Claude 5.x");
    assert.ok(/Agora é .*\d{4}/.test(call.system), "Data e hora no prompt");

    // A IA falha: nada de resposta pronta para o paciente; a conversa vai para a equipe com o motivo.
    anthropicMode = "fail";
    const before = gwSent.length;
    await httpJson(hook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "5511955554444", senderName: "Joana Prado", text: { message: "E tem horário amanhã?" }, messageId: "C5-2" }),
    });
    const flagged = await waitFor(() => {
      const c = db.prepare("SELECT * FROM wa_contacts WHERE id = ?").get(contact.id);
      return c.ai_error && c;
    });
    assert.ok(flagged, "Falha da IA marcada");
    assert.equal(flagged.needs_human, 1);
    assert.ok(flagged.ai_error.includes("credit"));
    assert.equal(gwSent.length, before, "Nada foi enviado ao paciente");
    const list = await httpJson("/api/admin/whatsapp/conversations", { headers: { Cookie: ownerCookie } });
    assert.ok(list.json.conversations.find((c) => c.id === contact.id).aiError);
  } finally {
    globalThis.fetch = realFetch;
    gw.close();
    await httpJson("/api/admin/whatsapp/ai/settings", {
      method: "PUT",
      headers: H,
      body: JSON.stringify({ autoReply: false, welcome: { enabled: false } }),
    });
  }
});

// ======================================================================
// MULTIATENDIMENTO
// ======================================================================
test("Multiatendimento: equipe, setores, distribuicao, assumir, transferir, nota interna, finalizar e reabrir", async () => {
  const H = { "Content-Type": "application/json", Cookie: ownerCookie };
  const http = await import("node:http");
  const gwSent = [];
  const gw = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      gwSent.push(JSON.parse(b || "{}"));
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end("{}");
    });
  });
  gw.listen(0, "127.0.0.1");
  await new Promise((r) => gw.once("listening", r));
  const hook = `/api/public/whatsapp/${clinicA.id}/webhook?token=${waToken}`;
  const inbound = (phone, text, id) =>
    httpJson(hook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone, senderName: "Paciente Fila", text: { message: text }, messageId: id }),
    });
  const contactByPhone = (phone) => db.prepare("SELECT * FROM wa_contacts WHERE clinic_id = ? AND phone = ?").get(clinicA.id, phone);
  const timeline = (id) => db.prepare("SELECT * FROM wa_messages WHERE contact_id = ? ORDER BY created_at, rowid").all(id);
  try {
    await httpJson("/api/admin/whatsapp/config", {
      method: "PUT",
      headers: H,
      body: JSON.stringify({ provider: "waha", fields: { url: `http://127.0.0.1:${gw.address().port}`, apiKey: "k" } }),
    });

    // 1) Dona cria atendentes (senha fraca recusada).
    const weak = await httpJson("/api/admin/whatsapp/team/members", {
      method: "POST",
      headers: H,
      body: JSON.stringify({ name: "Ana Recepção", email: "ana@clinica-a.com", password: "123" }),
    });
    assert.equal(weak.status, 400);
    for (const [name, email] of [["Ana Recepção", "ana@clinica-a.com"], ["Bruno Financeiro", "bruno@clinica-a.com"]]) {
      const r = await httpJson("/api/admin/whatsapp/team/members", {
        method: "POST",
        headers: H,
        body: JSON.stringify({ name, email, password: "senha-inicial-forte" }),
      });
      assert.equal(r.status, 201, JSON.stringify(r.json));
    }
    const team = (await httpJson("/api/admin/whatsapp/team", { headers: { Cookie: ownerCookie } })).json;
    assert.equal(team.canManage, true);
    const ana = team.members.find((m) => m.email === "ana@clinica-a.com");
    const bruno = team.members.find((m) => m.email === "bruno@clinica-a.com");
    assert.equal(ana.role, "atendente");

    const anaCookie = (await loginAs("ana@clinica-a.com", "senha-inicial-forte")).cookie;
    const brunoCookie = (await loginAs("bruno@clinica-a.com", "senha-inicial-forte")).cookie;
    const HA = { "Content-Type": "application/json", Cookie: anaCookie };
    const HB = { "Content-Type": "application/json", Cookie: brunoCookie };

    // Atendente nao mexe na configuracao da equipe.
    const forbidden = await httpJson("/api/admin/whatsapp/team/settings", { method: "PUT", headers: HA, body: JSON.stringify({ autoAssign: "balanced" }) });
    assert.equal(forbidden.status, 403);
    const forbiddenDep = await httpJson("/api/admin/whatsapp/departments", { method: "POST", headers: HA, body: JSON.stringify({ name: "X" }) });
    assert.equal(forbiddenDep.status, 403);

    // 2) Setores e distribuicao automatica (so Ana e Bruno disponiveis).
    const deps = await httpJson("/api/admin/whatsapp/departments", {
      method: "POST",
      headers: H,
      body: JSON.stringify({ name: "Financeiro", memberIds: [bruno.id] }),
    });
    assert.equal(deps.status, 201, JSON.stringify(deps.json));
    const fin = deps.json.departments.find((d) => d.name === "Financeiro");
    assert.deepEqual(fin.memberIds, [bruno.id]);
    assert.ok(["menta", "azul", "coral", "sol", "mineral"].includes(fin.color), "Setor ganha uma cor");
    const renamed = await httpJson(`/api/admin/whatsapp/departments/${fin.id}`, {
      method: "PUT",
      headers: H,
      body: JSON.stringify({ name: "Financeiro", memberIds: [bruno.id], color: "<script>" }),
    });
    assert.equal(renamed.json.departments.find((d) => d.id === fin.id).color, fin.color, "Cor invalida nao troca a cor");
    await httpJson("/api/admin/whatsapp/team/settings", {
      method: "PUT",
      headers: H,
      body: JSON.stringify({ autoAssign: "balanced", signature: true, reopenKeepsAttendant: true }),
    });
    for (const m of team.members) {
      if (m.id !== ana.id && m.id !== bruno.id) {
        db.prepare("INSERT OR REPLACE INTO wa_agent_status (clinic_id, user_id, available, updated_at) VALUES (?, ?, 0, ?)").run(
          clinicA.id,
          m.id,
          new Date().toISOString(),
        );
      }
    }
    await httpJson("/api/admin/whatsapp/team/me", { method: "PUT", headers: HB, body: JSON.stringify({ available: false }) });
    await inbound("5511933332222", "Oi, quero marcar consulta", "MA-1");
    let c1 = contactByPhone("5511933332222");
    assert.equal(c1.assigned_user_id, ana.id, "Bruno indisponivel: vai para a Ana");
    assert.ok(timeline(c1.id).some((m) => m.direction === "event" && m.body.includes("Distribuída automaticamente")));
    await httpJson("/api/admin/whatsapp/team/me", { method: "PUT", headers: HB, body: JSON.stringify({ available: true }) });
    await inbound("5511933331111", "Boa tarde", "MA-2");
    assert.equal(contactByPhone("5511933331111").assigned_user_id, bruno.id, "Vai para quem tem menos conversas");

    // 2b) Atendente nao entra em prontuario, financeiro, resumo, configuracoes nem integracoes.
    const patientId = db.prepare("SELECT id FROM patients WHERE clinic_id = ? LIMIT 1").get(clinicA.id).id;
    for (const url of [
      "/api/admin/overview",
      `/api/admin/patients/${patientId}/notes`,
      "/api/admin/finance/summary",
      "/api/admin/finance/transactions",
      "/api/admin/api-keys",
      "/api/admin/acessos",
    ]) {
      const r = await httpJson(url, { headers: { Cookie: anaCookie } });
      assert.equal(r.status, 403, `atendente em ${url} deveria dar 403 (deu ${r.status})`);
    }
    // Recepcao abre a ficha (cadastro, agenda, planos), mas sem nenhum dado clinico.
    db.prepare("UPDATE patients SET allergies = 'Dipirona', medications = 'Losartana', chief_complaint = 'Dor no peito' WHERE id = ?").run(patientId);
    const fichaAna = await httpJson(`/api/admin/patients/${patientId}`, { headers: { Cookie: anaCookie } });
    assert.equal(fichaAna.status, 200);
    assert.equal(fichaAna.json.redacted, true);
    const fichaTxt = JSON.stringify(fichaAna.json);
    for (const leak of ["Dipirona", "Losartana", "Dor no peito"]) assert.ok(!fichaTxt.includes(leak), `ficha da recepcao vazou "${leak}"`);
    assert.deepEqual(fichaAna.json.clinicalNotes, []);
    const agTxt = JSON.stringify((await httpJson("/api/admin/appointments", { headers: { Cookie: anaCookie } })).json);
    assert.ok(!agTxt.includes("Dipirona"), "agenda da recepcao sem alergia");
    const patchAna = await httpJson(`/api/admin/patients/${patientId}`, { method: "PATCH", headers: HA, body: JSON.stringify({ allergies: "Nenhuma", name: "Paciente Renomeado" }) });
    assert.equal(patchAna.status, 200);
    const after = db.prepare("SELECT name, allergies FROM patients WHERE id = ?").get(patientId);
    assert.equal(after.allergies, "Dipirona", "recepcao nao grava campo clinico");
    assert.equal(after.name, "Paciente Renomeado");
    const delPatient = await httpJson(`/api/admin/patients/${patientId}`, { method: "DELETE", headers: HA });
    assert.equal(delPatient.status, 403);
    const listAsAna = await httpJson("/api/admin/patients", { headers: { Cookie: anaCookie } });
    assert.equal(listAsAna.status, 200, "Lista de pacientes liberada (recepcao)");
    assert.ok(listAsAna.json.patients.every((p) => !p.allergies && !p.medications && !p.chiefComplaint && !p.notes && !p.cpf), "Sem dado clinico");
    const agendaAsAna = await httpJson("/api/admin/appointments", { headers: { Cookie: anaCookie } });
    assert.equal(agendaAsAna.status, 200, "Agenda liberada (recepcao)");
    const ownerList = await httpJson("/api/admin/patients", { headers: { Cookie: ownerCookie } });
    assert.ok(ownerList.json.patients.some((p) => p.allergies), "Dona continua vendo tudo");

    // 3) Ana transfere a 1a conversa para o setor Financeiro (cai com o Bruno), com nota interna.
    const tr = await httpJson(`/api/admin/whatsapp/conversations/${c1.id}/assign`, {
      method: "POST",
      headers: HA,
      body: JSON.stringify({ departmentId: fin.id, note: "Quer parcelar o check-up em 3x." }),
    });
    assert.equal(tr.status, 200, JSON.stringify(tr.json));
    assert.equal(tr.json.conversation.departmentName, "Financeiro");
    assert.equal(tr.json.conversation.assignedUserId, bruno.id);
    assert.equal(tr.json.visible, false, "Ana nao e do Financeiro: a conversa sai da lista dela");
    const tl = timeline(c1.id);
    assert.ok(tl.some((m) => m.direction === "event" && m.body.includes("transferiu para setor Financeiro")));
    const note = tl.find((m) => m.direction === "note");
    assert.ok(note && note.body.includes("parcelar"));
    assert.ok(!gwSent.some((g) => JSON.stringify(g).includes("parcelar")), "Nota interna nunca vai para o paciente");

    // 4) Bruno responde: assinatura com o nome dele; a IA pausa nessa conversa.
    const sent = await httpJson(`/api/admin/whatsapp/conversations/${c1.id}/messages`, {
      method: "POST",
      headers: HB,
      body: JSON.stringify({ text: "Consigo sim, em até 3x no cartão." }),
    });
    assert.equal(sent.status, 201);
    assert.ok(sent.json.message.body.startsWith("*Bruno:*\n"), sent.json.message.body);

    // 4b) De quem e a vez e ha quanto tempo o paciente espera (Central dos setores).
    const convList = async () => (await httpJson("/api/admin/whatsapp/conversations", { headers: { Cookie: ownerCookie } })).json.conversations;
    let row = (await convList()).find((c) => c.id === c1.id);
    assert.equal(row.turn, "patient", "Bruno respondeu: a vez e do paciente");
    assert.equal(row.waitingSince, null);
    assert.equal(row.departmentColor, fin.color);
    await inbound("5511933332222", "Pode ser no débito?", "MA-1b");
    row = (await convList()).find((c) => c.id === c1.id);
    assert.equal(row.turn, "clinic", "Paciente escreveu: a vez e da clinica");
    assert.ok(row.waitingSince && Date.parse(row.waitingSince) <= Date.now());

    // 5) Setor com acesso: Ana nao abre conversa do Financeiro; quem esta la ve, e a dona tambem.
    const anaBlocked = await httpJson(`/api/admin/whatsapp/conversations/${c1.id}/messages`, { headers: { Cookie: anaCookie } });
    assert.equal(anaBlocked.status, 404, "Conversa de outro setor nao existe para a Ana");
    const anaList = (await httpJson("/api/admin/whatsapp/conversations", { headers: { Cookie: anaCookie } })).json.conversations;
    assert.ok(!anaList.some((c) => c.id === c1.id), "Nem aparece na lista da Ana");
    const anaSend = await httpJson(`/api/admin/whatsapp/conversations/${c1.id}/messages`, { method: "POST", headers: HA, body: JSON.stringify({ text: "oi" }) });
    assert.equal(anaSend.status, 404, "Nem manda mensagem");
    const anaTeam = (await httpJson("/api/admin/whatsapp/team", { headers: { Cookie: anaCookie } })).json;
    assert.equal(anaTeam.seesAll, false);
    assert.ok(!anaTeam.visibleDepartmentIds.includes(fin.id));
    // Foto mandada numa conversa do Financeiro: Ana nao baixa; a dona sim.
    const mediaDirA = path.join(tmpWaDir, "media", clinicA.id.replace(/[^\w-]/g, ""));
    fs.mkdirSync(mediaDirA, { recursive: true });
    fs.writeFileSync(path.join(mediaDirA, "wa_setor-teste.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    db.prepare("INSERT INTO wa_messages (id, clinic_id, contact_id, direction, author, body, meta_json, status, created_at) VALUES (?, ?, ?, 'in', '', '📷 Imagem', ?, 'received', ?)").run(
      "wam_setor_foto",
      clinicA.id,
      c1.id,
      JSON.stringify({ media: { kind: "image", file: "wa_setor-teste.jpg", mimetype: "image/jpeg" } }),
      new Date().toISOString(),
    );
    assert.equal((await httpJson("/api/admin/whatsapp/media/wa_setor-teste.jpg", { headers: { Cookie: anaCookie } })).status, 404, "Arquivo de outro setor");
    assert.equal((await httpJson("/api/admin/whatsapp/media/wa_setor-teste.jpg", { headers: { Cookie: ownerCookie } })).status, 200);
    // Setor sem ninguem fixo: toda a recepcao ve. Conversa que esta com a Ana: ela ve em qualquer setor.
    const pos = (await httpJson("/api/admin/whatsapp/departments", { method: "POST", headers: H, body: JSON.stringify({ name: "Pós-consulta", memberIds: [] }) })).json.departments.find((d) => d.name === "Pós-consulta");
    const c2 = contactByPhone("5511933331111");
    await httpJson(`/api/admin/whatsapp/conversations/${c2.id}/assign`, { method: "POST", headers: H, body: JSON.stringify({ departmentId: pos.id, userId: null }) });
    assert.equal((await httpJson(`/api/admin/whatsapp/conversations/${c2.id}/messages`, { headers: { Cookie: anaCookie } })).status, 200, "Setor aberto: Ana ve");
    await httpJson(`/api/admin/whatsapp/departments/${pos.id}`, { method: "PUT", headers: H, body: JSON.stringify({ name: "Pós-consulta", memberIds: [bruno.id] }) });
    assert.equal((await httpJson(`/api/admin/whatsapp/conversations/${c2.id}/messages`, { headers: { Cookie: anaCookie } })).status, 404, "Setor fechado: Ana nao ve");
    await httpJson(`/api/admin/whatsapp/conversations/${c2.id}/assign`, { method: "POST", headers: H, body: JSON.stringify({ userId: ana.id }) });
    assert.equal((await httpJson(`/api/admin/whatsapp/conversations/${c2.id}/messages`, { headers: { Cookie: anaCookie } })).status, 200, "Esta com ela: ve");
    // Medico nao atende WhatsApp: nao recebe conversa nem entra em setor.
    await httpJson("/api/admin/whatsapp/team/members", { method: "POST", headers: H, body: JSON.stringify({ name: "Dr. Caio", email: "caio@clinica-a.com", password: "senha-inicial-forte" }) });
    const caioId = db.prepare("SELECT id FROM users WHERE email = 'caio@clinica-a.com'").get().id;
    db.prepare("UPDATE clinic_members SET accesses = 'profissional' WHERE clinic_id = ? AND user_id = ?").run(clinicA.id, caioId);
    const toDoctor = await httpJson(`/api/admin/whatsapp/conversations/${c2.id}/assign`, { method: "POST", headers: H, body: JSON.stringify({ userId: caioId }) });
    assert.equal(toDoctor.status, 400, "Conversa nao vai para quem nao abre as Conversas");
    const depDoctor = await httpJson(`/api/admin/whatsapp/departments/${pos.id}`, { method: "PUT", headers: H, body: JSON.stringify({ name: "Pós-consulta", memberIds: [caioId, bruno.id] }) });
    assert.deepEqual(depDoctor.json.departments.find((d) => d.id === pos.id).memberIds, [bruno.id], "Medico fica fora do setor");
    await httpJson(`/api/admin/whatsapp/team/members/${caioId}`, { method: "DELETE", headers: H });
    await httpJson(`/api/admin/whatsapp/departments/${pos.id}`, { method: "DELETE", headers: H });
    await httpJson(`/api/admin/whatsapp/conversations/${c2.id}/assign`, { method: "POST", headers: H, body: JSON.stringify({ userId: bruno.id }) });

    // Dois com a conversa aberta (Bruno e a dona): cada um ve o outro.
    await httpJson(`/api/admin/whatsapp/conversations/${c1.id}/messages`, { headers: { Cookie: brunoCookie } });
    const ownerView = await httpJson(`/api/admin/whatsapp/conversations/${c1.id}/messages`, { headers: { Cookie: ownerCookie } });
    assert.ok(ownerView.json.viewers.some((v) => v.id === bruno.id));
    assert.ok(ownerView.json.messages.some((m) => m.direction === "note"), "Equipe do setor ve a nota");

    // 6) Finalizar com mensagem de encerramento; paciente volta e reabre com o mesmo atendente.
    const done = await httpJson(`/api/admin/whatsapp/conversations/${c1.id}/resolve`, {
      method: "POST",
      headers: HB,
      body: JSON.stringify({ sendClosing: true }),
    });
    assert.equal(done.json.conversation.status, "resolved");
    assert.ok(gwSent.some((g) => JSON.stringify(g).includes("Atendimento finalizado")));
    await inbound("5511933332222", "Esqueci de perguntar uma coisa", "MA-3");
    c1 = contactByPhone("5511933332222");
    assert.equal(c1.conv_status, "open");
    assert.equal(c1.assigned_user_id, bruno.id, "Volta para quem atendia");
    assert.ok(timeline(c1.id).some((m) => m.direction === "event" && m.body.includes("reaberta")));

    // 7) Devolver para a fila e quem responder primeiro assume.
    await httpJson("/api/admin/whatsapp/team/settings", { method: "PUT", headers: H, body: JSON.stringify({ autoAssign: "off" }) });
    const back = await httpJson(`/api/admin/whatsapp/conversations/${c1.id}/assign`, {
      method: "POST",
      headers: HB,
      body: JSON.stringify({ userId: null, departmentId: null }),
    });
    assert.equal(back.json.conversation.assignedUserId, null);
    assert.equal(back.json.conversation.departmentId, null, "Sem setor: volta para a triagem de todos");
    await httpJson(`/api/admin/whatsapp/conversations/${c1.id}/messages`, {
      method: "POST",
      headers: HA,
      body: JSON.stringify({ text: "Oi! Eu te ajudo." }),
    });
    assert.equal(contactByPhone("5511933332222").assigned_user_id, ana.id);
    assert.ok(timeline(c1.id).some((m) => m.direction === "event" && m.body.includes("Ana assumiu ao responder")));

    // 8) IA nunca ve nota nem evento.
    const draftCalls = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (!String(url).startsWith("https://api.anthropic.com/")) return realFetch(url, init);
      draftCalls.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ content: [{ type: "text", text: "Certo!" }] }), { status: 200 });
    };
    try {
      await httpJson(`/api/admin/whatsapp/conversations/${c1.id}/ai-draft`, { method: "POST", headers: HA, body: "{}" });
    } finally {
      globalThis.fetch = realFetch;
    }
    const sentToAi = JSON.stringify(draftCalls.at(-1).messages);
    assert.ok(!sentToAi.includes("parcelar") && !sentToAi.includes("transferiu"), "Nota/evento fora da IA");

    // 9) Nao da para atribuir a quem nao e da clinica, nem mexer em conversa de outra clinica.
    const stranger = await httpJson(`/api/admin/whatsapp/conversations/${c1.id}/assign`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({ userId: intruder.userId }),
    });
    assert.equal(stranger.status, 404);
    const intruderNow = (await loginAs("intruso@teste.com", "nova-senha-bem-forte")).cookie;
    const cross = await httpJson(`/api/admin/whatsapp/conversations/${c1.id}/assign`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: intruderNow },
      body: JSON.stringify({ userId: intruder.userId }),
    });
    assert.equal(cross.status, 404, "Conversa de outra clinica nao existe para o intruso");
    const crossTeam = await httpJson("/api/admin/whatsapp/team", { headers: { Cookie: intruderNow, "X-Clinic-Id": clinicA.id } });
    assert.equal(crossTeam.status, 403);

    // 10) Remover atendente devolve as conversas dela para a fila.
    const rm = await httpJson(`/api/admin/whatsapp/team/members/${ana.id}`, { method: "DELETE", headers: H });
    assert.equal(rm.status, 200);
    assert.equal(contactByPhone("5511933332222").assigned_user_id, null);
    const anaAfter = await httpJson("/api/admin/whatsapp/conversations", { headers: { Cookie: anaCookie } });
    assert.ok([403, 404].includes(anaAfter.status), "Quem saiu da equipe perde o acesso na hora");
  } finally {
    gw.close();
  }
});
