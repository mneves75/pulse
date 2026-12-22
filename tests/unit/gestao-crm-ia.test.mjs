// Agentes de IA, recuperação (CRM), relatórios e contratos, fotos do site e custos de IA.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { hashPassword } from "../../server/db.mjs";
import { bootApp, OWNER, entrarComoDemo, criarClinicaB, criarIntruso, desligarDemo, criarDona, configurarWhatsAppMeta, criarEquipe } from "./helpers/app.mjs";

const ctx = await bootApp();
const { db, BASE, httpJson, loginAs } = ctx;
after(() => ctx.close());

const owner = OWNER;
let adminCookie = "";
let clinicA = null;
let clinicB = null;
let adminProfessionalId = null;
let intruder = null;
let ownerCookie = "";
let waToken = "";

before(async () => {
  ({ adminCookie, clinicA, adminProfessionalId } = await entrarComoDemo(ctx));
  clinicB = await criarClinicaB(ctx, { adminCookie, clinicA });
  intruder = criarIntruso(ctx);
  desligarDemo(ctx);
  ownerCookie = await criarDona(ctx, clinicA);
  waToken = await configurarWhatsAppMeta(ctx, ownerCookie);
  await criarEquipe(ctx, ownerCookie, clinicA);
});

test("Agentes de IA: triagem manda para o setor, agente do setor responde, passa para a equipe, pessoa assume", async () => {
  const H = { "Content-Type": "application/json", Cookie: ownerCookie };
  const http = await import("node:http");
  const prompts = [];
  const llm = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      const body = JSON.parse(b || "{}");
      const system = String(body.messages?.find((m) => m.role === "system")?.content || "");
      const last = String(body.messages?.at(-1)?.content || "").toLowerCase();
      prompts.push(system);
      let content = "Oi! Como posso ajudar?";
      if (system.includes('AGENTE "Lia"') && last.includes("boleto")) content = "Vou te passar para o setor de cobrança. [SETOR: Cobrança]";
      else if (system.includes('AGENTE "Fin"') && last.includes("humano")) content = "Claro, já te passo para a equipe. [ATENDENTE]";
      else if (system.includes('AGENTE "Fin"')) content = "Sou o Fin, te ajudo com o pagamento.";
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
    httpJson(hook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone, senderName: "Paula", text: { message: text }, messageId: id }) });
  const contact = (phone) => db.prepare("SELECT * FROM wa_contacts WHERE clinic_id = ? AND phone = ?").get(clinicA.id, phone);
  const aiMsgs = (id) => db.prepare("SELECT * FROM wa_messages WHERE contact_id = ? AND author = 'IA' ORDER BY created_at, rowid").all(id);
  const events = (id) => db.prepare("SELECT body FROM wa_messages WHERE contact_id = ? AND direction = 'event' ORDER BY created_at, rowid").all(id).map((m) => m.body);
  try {
    await httpJson("/api/admin/whatsapp/ai/provider", {
      method: "PUT",
      headers: H,
      body: JSON.stringify({ provider: "openai", apiKey: "sk-test-agentes", model: "gpt-4o-mini", baseUrl: `http://127.0.0.1:${llm.address().port}/v1` }),
    });
    await httpJson("/api/admin/whatsapp/ai/settings", { method: "PUT", headers: H, body: JSON.stringify({ autoReply: true, debounceSec: 0, keywords: [], welcome: { enabled: false }, away: { enabled: false } }) });
    const cob = (await httpJson("/api/admin/whatsapp/departments", { method: "POST", headers: H, body: JSON.stringify({ name: "Cobrança", memberIds: [] }) })).json.departments.find((d) => d.name === "Cobrança");

    // Só a gestão cria agente; agente pede nome; setor tem que ser da clínica.
    const rita = await loginAs("rita@clinica-a.com", "senha-inicial-forte");
    assert.equal((await httpJson("/api/admin/whatsapp/agents", { method: "POST", headers: { "Content-Type": "application/json", Cookie: rita.cookie }, body: JSON.stringify({ name: "X" }) })).status, 403);
    assert.equal((await httpJson("/api/admin/whatsapp/agents", { method: "POST", headers: H, body: JSON.stringify({ name: "" }) })).status, 400);
    assert.equal((await httpJson("/api/admin/whatsapp/agents", { method: "POST", headers: H, body: JSON.stringify({ name: "Y", departmentId: "dep_de_outra" }) })).status, 404);
    await httpJson("/api/admin/whatsapp/agents", { method: "POST", headers: H, body: JSON.stringify({ name: "Lia", instructions: "Faça a triagem com carinho." }) });
    const t = (await httpJson("/api/admin/whatsapp/agents", { method: "POST", headers: H, body: JSON.stringify({ name: "Fin", departmentId: cob.id, instructions: "Fale de boletos e Pix." }) })).json;
    const lia = t.agents.find((a) => a.name === "Lia");
    const fin = t.agents.find((a) => a.name === "Fin");
    assert.equal(lia.departmentId, null);
    assert.equal(fin.departmentId, cob.id);

    // 1) Paciente novo: a triagem (Lia) pega, manda para Cobrança, e o Fin já responde.
    await inbound("5511944440001", "Oi, quero pagar meu boleto", "AG-1");
    let c = contact("5511944440001");
    await waitFor(() => aiMsgs(c.id).length >= 2);
    c = contact("5511944440001");
    assert.equal(c.department_id, cob.id, "Triagem mandou para Cobrança");
    assert.equal(c.assigned_agent_id, fin.id, "Agente do setor assumiu");
    const sent = aiMsgs(c.id).map((m) => ({ body: m.body, agent: JSON.parse(m.meta_json || "{}").agentName }));
    assert.equal(sent[0].agent, "Lia");
    assert.ok(!sent[0].body.includes("[SETOR"), "Marcador nunca vai para o paciente");
    assert.equal(sent[1].agent, "Fin");
    assert.ok(events(c.id).some((e) => e.includes("Atendida pelo agente Lia")));
    assert.ok(events(c.id).some((e) => e.includes("Lia transferiu para setor Cobrança")));
    const liaPrompt = prompts.find((p) => p.includes('AGENTE "Lia"'));
    assert.ok(liaPrompt.includes("assistente virtual") && liaPrompt.includes("Faça a triagem com carinho.") && liaPrompt.includes("Cobrança"));
    assert.ok(liaPrompt.includes("Nunca dê diagnóstico"), "Regras de saúde continuam no agente");
    const list = (await httpJson("/api/admin/whatsapp/conversations", { headers: { Cookie: ownerCookie } })).json.conversations.find((x) => x.id === c.id);
    assert.equal(list.assignedAgentName, "Fin");

    // 2) Paciente pede humano: o Fin passa para a equipe e sai.
    await inbound("5511944440001", "Quero falar com um humano", "AG-2");
    await waitFor(() => !contact("5511944440001").assigned_agent_id);
    c = contact("5511944440001");
    assert.equal(c.assigned_agent_id, null);
    assert.equal(c.needs_human, 1);
    assert.ok(events(c.id).some((e) => e.includes("Fin passou para a equipe")));
    const n = aiMsgs(c.id).length;
    await inbound("5511944440001", "Alô?", "AG-3");
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(aiMsgs(c.id).length, n, "Depois de passar para a equipe, a IA não volta sozinha");

    // 3) A equipe devolve para o agente; depois a dona assume e o agente sai.
    const back = await httpJson(`/api/admin/whatsapp/conversations/${c.id}/assign`, { method: "POST", headers: H, body: JSON.stringify({ agentId: fin.id }) });
    assert.equal(back.status, 200);
    assert.equal(back.json.conversation.assignedAgentId, fin.id);
    assert.equal(contact("5511944440001").needs_human, 0);
    const ownerId = db.prepare("SELECT id FROM users WHERE email = ?").get(owner.email).id;
    const take = await httpJson(`/api/admin/whatsapp/conversations/${c.id}/assign`, { method: "POST", headers: H, body: JSON.stringify({ userId: ownerId }) });
    assert.equal(take.json.conversation.assignedAgentId, null);
    assert.equal(take.json.conversation.assignedUserId, ownerId);

    // 4) Agente desligado não pega conversa; apagar devolve as conversas dele.
    await httpJson(`/api/admin/whatsapp/agents/${lia.id}`, { method: "PUT", headers: H, body: JSON.stringify({ name: "Lia", active: false }) });
    await inbound("5511944440002", "Bom dia", "AG-4");
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(contact("5511944440002").assigned_agent_id, null, "Lia desligada");
    await httpJson(`/api/admin/whatsapp/conversations/${contact("5511944440002").id}/assign`, { method: "POST", headers: H, body: JSON.stringify({ departmentId: cob.id }) });
    assert.equal(contact("5511944440002").assigned_agent_id, fin.id, "Mandar para o setor entrega ao agente de lá");
    await httpJson(`/api/admin/whatsapp/agents/${fin.id}`, { method: "DELETE", headers: H });
    assert.equal(contact("5511944440002").assigned_agent_id, null);
  } finally {
    await httpJson("/api/admin/whatsapp/ai/settings", { method: "PUT", headers: H, body: JSON.stringify({ autoReply: false }) });
    for (const a of (await httpJson("/api/admin/whatsapp/team", { headers: { Cookie: ownerCookie } })).json.agents || []) {
      await httpJson(`/api/admin/whatsapp/agents/${a.id}`, { method: "DELETE", headers: H });
    }
    llm.close();
  }
});

test("Recuperação: manda pelo WhatsApp do Pulso, fica na conversa e no histórico; recuperado e dispensado gravam certo", async () => {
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
  try {
    await httpJson("/api/admin/whatsapp/config", { method: "PUT", headers: H, body: JSON.stringify({ provider: "waha", fields: { url: `http://127.0.0.1:${gw.address().port}`, apiKey: "k" } }) });
    await httpJson("/api/admin/whatsapp/provider", { method: "POST", headers: H, body: JSON.stringify({ provider: "waha" }) });
    const pat = db.prepare("SELECT id, name, phone FROM patients WHERE clinic_id = ? AND length(phone) >= 10 LIMIT 1").get(clinicA.id);
    const payload = { patientId: pat.id, queueType: "overdue_return", potentialCents: 35000, scriptTitle: "Retorno", text: "Oi! Já faz um tempo da sua última consulta. Vamos marcar o retorno?" };

    // Só a gestão (quem vê o Radar).
    const rita = await loginAs("rita@clinica-a.com", "senha-inicial-forte");
    assert.equal((await httpJson("/api/admin/whatsapp/recovery-send", { method: "POST", headers: { "Content-Type": "application/json", Cookie: rita.cookie }, body: JSON.stringify(payload) })).status, 403);
    assert.equal((await httpJson("/api/admin/whatsapp/recovery-send", { method: "POST", headers: H, body: JSON.stringify({ ...payload, queueType: "x" }) })).status, 400);

    const antes = db.prepare("SELECT COUNT(*) AS n FROM recovery_actions WHERE clinic_id = ?").get(clinicA.id).n;
    const ok = await httpJson("/api/admin/whatsapp/recovery-send", { method: "POST", headers: H, body: JSON.stringify(payload) });
    assert.equal(ok.status, 201, JSON.stringify(ok.json));
    assert.ok(gwSent.some((g) => JSON.stringify(g).includes("marcar o retorno")), "Saiu pelo WhatsApp da clínica");
    const conv = db.prepare("SELECT * FROM wa_contacts WHERE id = ?").get(ok.json.conversationId);
    assert.equal(conv.patient_id, pat.id, "Conversa ligada à ficha");
    assert.ok(db.prepare("SELECT 1 FROM wa_messages WHERE contact_id = ? AND direction = 'out' AND body LIKE '%marcar o retorno%'").get(conv.id), "Fica na conversa");
    assert.equal(ok.json.action.status, "contacted");
    assert.equal(ok.json.action.channel, "whatsapp");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM recovery_actions WHERE clinic_id = ?").get(clinicA.id).n, antes + 1);

    // Recuperado e dispensado (a tela manda "outcome"): antes viravam "contatado".
    const rec = await httpJson("/api/admin/recovery/actions", { method: "POST", headers: H, body: JSON.stringify({ patientId: pat.id, queueType: "overdue_return", outcome: "recovered", potentialCents: 35000 }) });
    assert.equal(rec.json.action.status, "recovered");
    assert.equal(rec.json.action.recoveredCents, 35000);
    const dis = await httpJson("/api/admin/recovery/actions", { method: "POST", headers: H, body: JSON.stringify({ patientId: pat.id, queueType: "overdue_return", outcome: "dismissed" }) });
    assert.equal(dis.json.action.status, "dismissed");

    // WhatsApp fora do ar: a mensagem fica na conversa como não enviada e não conta como contato.
    gw.close();
    await new Promise((r) => setTimeout(r, 50));
    const n = db.prepare("SELECT COUNT(*) AS n FROM recovery_actions WHERE clinic_id = ?").get(clinicA.id).n;
    const off = await httpJson("/api/admin/whatsapp/recovery-send", { method: "POST", headers: H, body: JSON.stringify({ ...payload, text: "Tentativa com o WhatsApp fora" }) });
    assert.equal(off.status, 502);
    assert.equal(off.json.code, "NOT_SENT");
    assert.equal(off.json.message.status, "failed");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM recovery_actions WHERE clinic_id = ?").get(clinicA.id).n, n);
  } finally {
    gw.close();
  }
});

test("Relatórios e contratos: números do mês, pacote com parcelas e sessões, convênio com teto e cobrança, só a gestão", async () => {
  const H = { "Content-Type": "application/json", Cookie: ownerCookie };
  const now = new Date().toISOString();
  const prof = db.prepare("SELECT id, commission_pct FROM professionals WHERE clinic_id = ? AND active = 1 ORDER BY created_at LIMIT 1").get(clinicA.id);
  const svc = db.prepare("SELECT id, price_cents FROM services WHERE clinic_id = ? AND price_cents > 0 ORDER BY created_at LIMIT 1").get(clinicA.id);
  const pats = db.prepare("SELECT id FROM patients WHERE clinic_id = ? ORDER BY created_at LIMIT 2").all(clinicA.id);
  const ap = (id, patient, day, status, price = svc.price_cents) =>
    db.prepare(`INSERT INTO appointments (id, clinic_id, patient_id, professional_id, service_id, kind, title, starts_at, ends_at, duration_min, status, price_cents, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'consultation', 'Teste', ?, ?, 30, ?, ?, ?, ?)`).run(id, clinicA.id, patient, prof.id, svc.id, `2030-03-${day}T10:00:00-03:00`, `2030-03-${day}T10:30:00-03:00`, status, price, now, now);
  ap("apt_rel_1", pats[0].id, "04", "completed");
  ap("apt_rel_2", pats[1].id, "05", "completed");
  ap("apt_rel_3", pats[1].id, "06", "no_show");
  ap("apt_rel_4", pats[1].id, "07", "cancelled");
  db.prepare(`INSERT INTO appointments (id, clinic_id, patient_id, professional_id, service_id, kind, title, starts_at, ends_at, duration_min, status, price_cents, created_at, updated_at)
    VALUES ('apt_rel_prev', ?, ?, ?, ?, 'consultation', 'Teste', '2030-02-10T10:00:00-03:00', '2030-02-10T10:30:00-03:00', 30, 'completed', 100, ?, ?)`).run(clinicA.id, pats[0].id, prof.id, svc.id, now, now);
  const tx = (id, type, amount, status, due, paid) =>
    db.prepare(`INSERT INTO transactions (id, clinic_id, professional_id, type, category, description, amount_cents, method, status, due_date, paid_at, created_at)
      VALUES (?, ?, ?, ?, 'consulta', 'Teste', ?, 'pix', ?, ?, ?, ?)`).run(id, clinicA.id, type === "income" ? prof.id : null, type, amount, status, due, paid, now);
  tx("tx_rel_1", "income", 50000, "paid", "2030-03-04", "2030-03-04T12:00:00-03:00");
  tx("tx_rel_2", "expense", 20000, "paid", "2030-03-10", "2030-03-10T12:00:00-03:00");
  tx("tx_rel_3", "income", 7000, "pending", "2030-03-20", null);

  const rep = await httpJson("/api/admin/reports/month?month=2030-03", { headers: H });
  assert.equal(rep.status, 200, JSON.stringify(rep.json));
  const s = rep.json.summary;
  assert.equal(s.completed, 2);
  assert.equal(s.noShow, 1);
  assert.equal(s.cancelled, 1);
  assert.equal(s.noShowRate, 33.3);
  assert.equal(s.producedCents, svc.price_cents * 2);
  assert.equal(s.receivedCents, 50000);
  assert.equal(s.expensesCents, 20000);
  assert.equal(s.receivablePendingCents, 7000);
  const payout = Math.round((50000 * prof.commission_pct) / 100);
  assert.equal(s.payoutCents, payout);
  assert.equal(s.resultCents, 50000 - 20000 - payout);
  assert.equal(rep.json.previous.summary.completed, 1, "Compara com o mês anterior");
  assert.equal(rep.json.byProfessional.find((x) => x.professionalId === prof.id).completed, 2);
  assert.equal((await httpJson("/api/admin/reports/month?month=2030-13", { headers: H })).json.month.length, 7, "Mês inválido cai no mês atual");

  // Relatório é da gestão. A recepção fecha contrato com paciente; convênio continua com a gestão.
  const rita = await loginAs("rita@clinica-a.com", "senha-inicial-forte");
  const RH = { "Content-Type": "application/json", Cookie: rita.cookie };
  assert.equal((await httpJson("/api/admin/reports/month", { headers: RH })).status, 403);
  const ritaList = await httpJson("/api/admin/contracts?kind=convenio", { headers: RH });
  assert.equal(ritaList.status, 200, "Recepção lista contratos");
  assert.ok(ritaList.json.contracts.every((c) => c.kind === "paciente"), "Recepção só vê contrato de paciente");
  assert.equal((await httpJson("/api/admin/contracts", { method: "POST", headers: RH, body: JSON.stringify({ kind: "convenio", title: "X" }) })).status, 403, "Recepção não cria convênio");
  assert.equal((await httpJson("/api/admin/contracts", { method: "POST", headers: RH, body: JSON.stringify({ kind: "paciente", title: "Pacote", items: [] }) })).json.code, "INVALID_PATIENT", "Recepção cria contrato de paciente");
  assert.equal((await httpJson("/api/admin/contracts/payers", { headers: RH })).status, 200);

  // Contrato de paciente: rascunho -> ativo gera parcelas; valor travado; cancelar cancela o que falta.
  assert.equal((await httpJson("/api/admin/contracts", { method: "POST", headers: H, body: JSON.stringify({ kind: "paciente", title: "Pacote", items: [] }) })).json.code, "INVALID_PATIENT");
  const pc = await httpJson("/api/admin/contracts", {
    method: "POST",
    headers: H,
    body: JSON.stringify({ kind: "paciente", title: "Pacote 3 consultas", patientId: pats[0].id, items: [{ serviceId: svc.id, qty: 3, unitCents: 10000 }], totalCents: 30001, installments: 3, firstDueDate: "2030-03-01", startsOn: "2030-03-01" }),
  });
  assert.equal(pc.status, 201, JSON.stringify(pc.json));
  const c1 = pc.json.contract;
  assert.match(c1.number, /^CT-\d{4}-\d{3}$/);
  assert.equal(c1.status, "rascunho");
  assert.equal(c1.sessions.total, 3);
  assert.equal(c1.sessions.used, 1, "Atendimento feito do paciente no serviço conta como sessão");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE contract_id = ?").get(c1.id).n, 0, "Rascunho não lança nada");
  const act = await httpJson(`/api/admin/contracts/${c1.id}/status`, { method: "POST", headers: H, body: JSON.stringify({ status: "ativo" }) });
  assert.equal(act.status, 200, JSON.stringify(act.json));
  assert.equal(act.json.installmentsCreated, 3);
  const sched = act.json.contract.schedule;
  assert.equal(sched.reduce((n, t) => n + t.amountCents, 0), 30001, "Parcelas somam o total");
  assert.deepEqual(sched.map((t) => t.dueDate), ["2030-03-01", "2030-04-01", "2030-05-01"]);
  assert.equal((await httpJson(`/api/admin/contracts/${c1.id}/status`, { method: "POST", headers: H, body: JSON.stringify({ status: "ativo" }) })).status, 409);
  assert.equal((await httpJson(`/api/admin/contracts/${c1.id}`, { method: "PUT", headers: H, body: JSON.stringify({ totalCents: 100 }) })).json.code, "CONTRACT_LOCKED");
  assert.equal((await httpJson(`/api/admin/contracts/${c1.id}`, { method: "DELETE", headers: H })).status, 409, "Ativo não se apaga");
  await httpJson(`/api/admin/finance/transactions/${sched[0].id}/pay`, { method: "POST", headers: H, body: "{}" });

  // Recepção cobra a parcela no Pix (copia e cola + WhatsApp) e marca como recebida.
  const ctClinic = db.prepare("SELECT clinic_id FROM contracts WHERE id = ?").get(c1.id).clinic_id;
  const oldKey = db.prepare("SELECT pix_key FROM clinics WHERE id = ?").get(ctClinic).pix_key;
  db.prepare("UPDATE clinics SET pix_key = '' WHERE id = ?").run(ctClinic);
  assert.equal((await httpJson(`/api/admin/contracts/${c1.id}/parcelas/${sched[1].id}/pix`, { method: "POST", headers: RH, body: "{}" })).json.code, "NO_PIX_KEY", "Sem chave Pix avisa");
  db.prepare("UPDATE clinics SET pix_key = 'financeiro@clinica-a.com', pix_key_type = 'email' WHERE id = ?").run(ctClinic);
  const ppix = await httpJson(`/api/admin/contracts/${c1.id}/parcelas/${sched[1].id}/pix`, { method: "POST", headers: RH, body: "{}" });
  assert.equal(ppix.status, 200, JSON.stringify(ppix.json));
  assert.match(ppix.json.payload, /^000201/, "Pix copia e cola no padrão do Banco Central");
  assert.ok(ppix.json.qrDataUrl.startsWith("data:image/png"), "QR do Pix");
  assert.equal(ppix.json.amountCents, sched[1].amountCents);
  assert.equal((await httpJson(`/api/admin/contracts/${c1.id}/parcelas/${sched[0].id}/pix`, { method: "POST", headers: RH, body: "{}" })).json.code, "NOT_PENDING", "Parcela paga não gera Pix");
  const rec = await httpJson(`/api/admin/contracts/${c1.id}/parcelas/${sched[1].id}/recebido`, { method: "POST", headers: RH, body: JSON.stringify({ method: "dinheiro" }) });
  assert.equal(rec.status, 200, JSON.stringify(rec.json));
  assert.equal(db.prepare("SELECT status, method FROM transactions WHERE id = ?").get(sched[1].id).method, "dinheiro");
  db.prepare("UPDATE clinics SET pix_key = ? WHERE id = ?").run(oldKey, ctClinic);
  const cancel = await httpJson(`/api/admin/contracts/${c1.id}/status`, { method: "POST", headers: H, body: JSON.stringify({ status: "cancelado" }) });
  assert.equal(cancel.json.installmentsCancelled, 1);
  assert.equal(db.prepare("SELECT status FROM transactions WHERE id = ?").get(sched[0].id).status, "paid", "Parcela paga continua paga");

  // Contrato a partir de proposta já cobrada: a cobrança da proposta entra no contrato, sem cobrar duas vezes.
  const prop = await httpJson(`/api/admin/patients/${pats[1].id}/proposals`, { method: "POST", headers: H, body: JSON.stringify({ title: "Plano teste", items: [{ name: "Item", qty: 1, unitCents: 40000 }], depositCents: 10000 }) });
  await httpJson(`/api/admin/proposals/${prop.json.proposal.id}`, { method: "PATCH", headers: H, body: JSON.stringify({ status: "accepted" }) });
  const pc2 = await httpJson("/api/admin/contracts", {
    method: "POST",
    headers: H,
    body: JSON.stringify({ kind: "paciente", title: "Plano teste", patientId: pats[1].id, proposalId: prop.json.proposal.id, totalCents: 40000, installments: 2 }),
  });
  const act2 = await httpJson(`/api/admin/contracts/${pc2.json.contract.id}/status`, { method: "POST", headers: H, body: JSON.stringify({ status: "ativo" }) });
  assert.equal(act2.json.contract.schedule.reduce((n, t) => n + t.amountCents, 0), 40000, "Sinal da proposta + parcelas = total");
  assert.equal(act2.json.contract.schedule.length, 3);
  assert.equal((await httpJson("/api/admin/contracts", { method: "POST", headers: H, body: JSON.stringify({ kind: "paciente", title: "Outro", patientId: pats[0].id, proposalId: prop.json.proposal.id, totalCents: 100 }) })).json.code, "INVALID_PROPOSAL");

  // Convênio: tabela, teto, atendimento "pago por", produção e cobrança do mês.
  assert.equal((await httpJson("/api/admin/contracts", { method: "POST", headers: H, body: JSON.stringify({ kind: "convenio", title: "Sem nome", items: [{ serviceId: svc.id, unitCents: 1 }] }) })).json.code, "INVALID_CLIENT");
  const cv = await httpJson("/api/admin/contracts", {
    method: "POST",
    headers: H,
    body: JSON.stringify({ kind: "convenio", clientType: "convenio", clientName: "Convênio Teste", title: "Consultas", items: [{ serviceId: svc.id, unitCents: 15000 }], monthlyCapCents: 20000, billingDay: 10, startsOn: "2030-03-01", endsOn: "2030-12-31" }),
  });
  assert.equal(cv.status, 201, JSON.stringify(cv.json));
  const cid = cv.json.contract.id;
  assert.equal((await httpJson(`/api/admin/appointments/apt_rel_1/payer`, { method: "PUT", headers: RH, body: JSON.stringify({ contractId: cid }) })).json.code, "INVALID_PAYER", "Rascunho não paga");
  await httpJson(`/api/admin/contracts/${cid}/status`, { method: "POST", headers: H, body: JSON.stringify({ status: "ativo" }) });
  assert.ok((await httpJson("/api/admin/contracts/payers", { headers: RH })).json.payers.some((p) => p.id === cid));
  assert.equal((await httpJson(`/api/admin/appointments/apt_rel_1/payer`, { method: "PUT", headers: RH, body: JSON.stringify({ contractId: cid }) })).status, 200, "Recepção marca na agenda");
  assert.equal((await httpJson(`/api/admin/appointments/apt_rel_2/payer`, { method: "PUT", headers: H, body: JSON.stringify({ contractId: cid }) })).status, 200);
  assert.equal((await httpJson(`/api/admin/appointments/apt_rel_prev/payer`, { method: "PUT", headers: H, body: JSON.stringify({ contractId: cid }) })).json.code, "OUT_OF_TERM");
  const det = await httpJson(`/api/admin/contracts/${cid}?month=2030-03`, { headers: H });
  assert.equal(det.json.contract.production.completed, 2);
  assert.equal(det.json.contract.production.totalCents, 30000, "Vale o preço da tabela");
  assert.equal(det.json.contract.production.billableCents, 20000, "Limitado ao teto");
  const bill = await httpJson(`/api/admin/contracts/${cid}/bill`, { method: "POST", headers: H, body: JSON.stringify({ month: "2030-03" }) });
  assert.equal(bill.status, 201, JSON.stringify(bill.json));
  assert.equal(bill.json.amountCents, 20000);
  assert.equal(bill.json.dueDate, "2030-04-10");
  assert.equal((await httpJson(`/api/admin/contracts/${cid}/bill`, { method: "POST", headers: H, body: JSON.stringify({ month: "2030-03" }) })).json.code, "ALREADY_BILLED");
  const rep2 = await httpJson("/api/admin/reports/month?month=2030-03", { headers: H });
  const pref = rep2.json.byPayer.find((x) => x.contractId === cid);
  assert.equal(pref.name, "Convênio Teste");
  assert.equal(pref.completed, 2);
  assert.equal(rep2.json.summary.producedCents, 30000, "Produção usa o preço do convênio");
  assert.equal((await httpJson(`/api/admin/appointments/apt_rel_2/payer`, { method: "PUT", headers: H, body: JSON.stringify({ contractId: null }) })).json.payerName, "Particular");

  // Outra clínica não enxerga: dona só da clínica B.
  const donoB = `usr_${crypto.randomBytes(6).toString("hex")}`;
  db.prepare("INSERT INTO users (id, name, email, password_hash, role, default_clinic_id, active, created_at) VALUES (?, 'Dono B', 'dono@clinica-b.com', ?, 'owner', ?, 1, ?)").run(donoB, hashPassword("senha-do-dono-b-1"), clinicB.id, now);
  db.prepare("INSERT INTO clinic_members (user_id, clinic_id, role, created_at) VALUES (?, ?, 'owner', ?)").run(donoB, clinicB.id, now);
  const BH = { "Content-Type": "application/json", Cookie: (await loginAs("dono@clinica-b.com", "senha-do-dono-b-1")).cookie };
  assert.equal((await httpJson(`/api/admin/contracts/${cid}`, { headers: BH })).status, 404);
  assert.equal((await httpJson(`/api/admin/contracts/${cid}/bill`, { method: "POST", headers: BH, body: JSON.stringify({ month: "2030-04" }) })).status, 404);
  assert.equal((await httpJson(`/api/admin/appointments/apt_rel_1/payer`, { method: "PUT", headers: BH, body: JSON.stringify({ contractId: null }) })).status, 404);
  assert.equal((await httpJson("/api/admin/contracts", { headers: BH })).json.contracts.length, 0);
  assert.equal((await httpJson("/api/admin/reports/month?month=2030-03", { headers: BH })).json.summary.completed, 0);
});

test("Testar atendimento: IA responde sozinha, manda para o setor certo e passa para a equipe em assunto de saúde", async () => {
  const H = { "Content-Type": "application/json", Cookie: ownerCookie };
  const me = (await httpJson("/api/admin/whatsapp/team", { headers: H })).json;
  for (const nome of ["Recepção", "Agendamento", "Financeiro", "Pós-consulta"]) {
    if (!me.departments.some((d) => d.name === nome)) await httpJson("/api/admin/whatsapp/departments", { method: "POST", headers: H, body: JSON.stringify({ name: nome }) });
  }
  const r0 = await httpJson("/api/admin/whatsapp/simulador", { method: "POST", headers: H, body: JSON.stringify({ reset: true }) });
  assert.equal(r0.status, 200, JSON.stringify(r0.json));
  const r1 = await httpJson("/api/admin/whatsapp/simulador", { method: "POST", headers: H, body: JSON.stringify({ text: "Quero marcar uma consulta" }) });
  assert.equal(r1.status, 200, JSON.stringify(r1.json));
  assert.ok(r1.json.passos.some((p) => p.tipo === "setor" && /Agendamento/.test(p.texto)), JSON.stringify(r1.json.passos));
  assert.ok(r1.json.passos.some((p) => p.tipo === "ia"));
  const id = r1.json.conversation.id;
  const msgs = (await httpJson(`/api/admin/whatsapp/conversations/${id}/messages`, { headers: H })).json.messages;
  assert.ok(msgs.some((m) => m.direction === "out" && m.author === "IA"), "IA respondeu");
  const r2 = await httpJson("/api/admin/whatsapp/simulador", { method: "POST", headers: H, body: JSON.stringify({ text: "Quanto custa? Posso pagar no pix?" }) });
  assert.ok(r2.json.passos.some((p) => /Financeiro/.test(p.texto)));
  const r3 = await httpJson("/api/admin/whatsapp/simulador", { method: "POST", headers: H, body: JSON.stringify({ text: "Estou com muita dor depois do procedimento" }) });
  assert.ok(r3.json.passos.some((p) => p.tipo === "equipe"), "Saúde vai para pessoa");
  assert.equal(db.prepare("SELECT needs_human FROM wa_contacts WHERE id = ?").get(id).needs_human, 1);
});

test("Fotos: logo, capa, galeria e foto do profissional pela gestão; cada um troca a própria; só imagem de verdade; aparece no site", async () => {
  const H = { "Content-Type": "application/json", Cookie: ownerCookie };
  // PNG de 1x1 de verdade.
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const file = { name: "logo.png", mime: "image/png", dataBase64: png };
  const logo = await httpJson("/api/admin/midia", { method: "POST", headers: H, body: JSON.stringify({ alvo: "logo", file }) });
  assert.equal(logo.status, 201, JSON.stringify(logo.json));
  assert.match(logo.json.logoUrl, /^\/midia\/[\w-]+\/img_[\w-]+\.png$/);
  const served = await fetch(`${BASE}${logo.json.logoUrl}`);
  assert.equal(served.status, 200, "Foto servida em /midia");
  assert.equal(served.headers.get("x-content-type-options"), "nosniff");
  const fora = await fetch(`${BASE}/midia/%2e%2e/%2e%2e/pulso.sqlite`);
  assert.ok(!(await fora.text()).startsWith("SQLite format"), "Nada fora das fotos");
  assert.equal((await fetch(`${BASE}/midia/x/img_a.html`)).status, 404, "Só imagem");
  // Um "PNG" que é HTML não entra.
  const fake = Buffer.from("<script>alert(1)</script>").toString("base64");
  assert.equal((await httpJson("/api/admin/midia", { method: "POST", headers: H, body: JSON.stringify({ alvo: "galeria", file: { name: "x.png", mime: "image/png", dataBase64: fake } }) })).json.code, "INVALID_FILE");
  assert.equal((await httpJson("/api/admin/midia", { method: "POST", headers: H, body: JSON.stringify({ alvo: "galeria", file: { name: "x.svg", mime: "image/svg+xml", dataBase64: fake } }) })).json.code, "INVALID_FILE", "SVG não entra");
  const gal = await httpJson("/api/admin/midia", { method: "POST", headers: H, body: JSON.stringify({ alvo: "galeria", file }) });
  assert.equal(gal.status, 201);
  assert.ok(gal.json.gallery.some((g) => g.url === gal.json.url));
  const capa = await httpJson("/api/admin/midia", { method: "POST", headers: H, body: JSON.stringify({ alvo: "capa", file }) });
  assert.equal(capa.json.heroImage, capa.json.url);
  const prof = capa.json.professionals[0];
  const pf = await httpJson("/api/admin/midia", { method: "POST", headers: H, body: JSON.stringify({ alvo: "profissional", professionalId: prof.id, file }) });
  assert.equal(pf.json.professionals.find((p) => p.id === prof.id).avatarUrl, pf.json.url);
  // O site público mostra logo, capa e a foto do profissional.
  const clinicRow = db.prepare("SELECT slug FROM clinics WHERE logo_url = ?").get(logo.json.logoUrl);
  const pub = await httpJson(`/api/public/clinic/${clinicRow.slug}`);
  assert.equal(pub.json.clinic.logoUrl, logo.json.logoUrl);
  assert.equal(pub.json.clinic.heroImage, capa.json.url);
  // Tirar da galeria apaga o arquivo.
  const del = await httpJson("/api/admin/midia", { method: "DELETE", headers: H, body: JSON.stringify({ alvo: "galeria", url: gal.json.url }) });
  assert.ok(!del.json.gallery.some((g) => g.url === gal.json.url));
  assert.equal((await fetch(`${BASE}${gal.json.url}`)).status, 404);
  // Recepção não troca foto da clínica, mas troca a própria.
  const rita = await loginAs("rita@clinica-a.com", "senha-inicial-forte");
  const RH = { "Content-Type": "application/json", Cookie: rita.cookie };
  assert.equal((await httpJson("/api/admin/midia", { method: "POST", headers: RH, body: JSON.stringify({ alvo: "logo", file }) })).status, 403);
  const mine = await httpJson("/api/admin/midia/minha-foto", { method: "POST", headers: RH, body: JSON.stringify({ file }) });
  assert.equal(mine.status, 201, JSON.stringify(mine.json));
  assert.equal((await httpJson("/api/admin/me/perfil", { headers: RH })).json.user.avatarUrl, mine.json.avatarUrl);
});

test("IA: todo modelo Claude sugerido usa o preço oficial dele", async () => {
  const { MODELOS_SUGERIDOS, precoDoModelo } = await import("../../server/ia-custos.mjs");
  // Tabela oficial de 2026-12-22, em dólar por milhão de tokens (entrada, saída).
  const oficial = {
    "claude-haiku-5-5": [0.1, 0.5],
    "claude-sonnet-5-5": [2, 10],
    "claude-opus-5-6": [4, 20],
    "claude-fable-5-2": [8, 40],
  };
  assert.deepEqual(MODELOS_SUGERIDOS.anthropic, Object.keys(oficial));
  for (const [modelo, [entrada, saida]] of Object.entries(oficial)) {
    assert.deepEqual(precoDoModelo(modelo), { in: entrada, out: saida, fonte: "oficial" }, modelo);
    // O OpenRouter escreve a versão com ponto.
    const noOpenRouter = `anthropic/${modelo.replace(/-(\d)$/, ".$1")}`;
    assert.deepEqual(precoDoModelo(noOpenRouter), { in: entrada, out: saida, fonte: "oficial" }, noOpenRouter);
  }
});

test("IA: grava tokens e custo, respeita o teto do mês e o modelo de cada uso; recepção não usa o assistente", async () => {
  const { createAiService } = await import("../../server/ai.mjs");
  const clinicId = db.prepare("SELECT id FROM clinics ORDER BY created_at LIMIT 1").get().id;
  let ultimoModelo = "";
  const fetchFalso = async (_url, init) => {
    ultimoModelo = JSON.parse(init.body).model;
    return new Response(JSON.stringify({ content: [{ type: "text", text: "Hipóteses: A, B." }], usage: { input_tokens: 1000, output_tokens: 500 } }), { status: 200 });
  };
  const ai = createAiService(db, { setHooks() {} }, { log: {}, fetchImpl: fetchFalso });
  ai.saveProviderConfig(clinicId, { provider: "anthropic", apiKey: "chave-de-teste", model: "claude-sonnet-5-5" });
  ai.saveSettings(clinicId, { modelos: { medico: "claude-haiku-5-5" }, custos: { dolar: 5, tetoMensalReais: 0 } });
  const r = await ai.assistenteMedico(clinicId, { contexto: "Idade: 40 anos", messages: [{ role: "user", content: "Diferenciais?" }], who: "Dra. Teste" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(ultimoModelo, "claude-haiku-5-5", "o assistente usa o modelo escolhido para ele");
  const u = db.prepare("SELECT * FROM ai_usage WHERE clinic_id = ? AND feature = 'medico' ORDER BY created_at DESC LIMIT 1").get(clinicId);
  assert.equal(u.input_tokens, 1000);
  assert.equal(u.output_tokens, 500);
  // Haiku 5.5: US$ 0,10 entrada e US$ 0,50 saída por milhão -> 0,0001 + 0,00025 = US$ 0,00035
  assert.equal(u.cost_usd_micros, 350);
  const g = ai.gastos(clinicId);
  assert.ok(g.chamadas >= 1 && g.porUso.some((x) => x.id === "medico"));
  // Teto atingido: a IA para.
  db.prepare("INSERT INTO ai_usage (id, clinic_id, feature, provider, model, cost_usd_micros, created_at) VALUES ('aiu_teto', ?, 'whatsapp', 'anthropic', 'x', 10000000, ?)").run(clinicId, new Date().toISOString());
  ai.saveSettings(clinicId, { custos: { tetoMensalReais: 10 } });
  const bloqueada = await ai.assistenteMedico(clinicId, { messages: [{ role: "user", content: "De novo?" }] });
  assert.equal(bloqueada.ok, false);
  assert.equal(bloqueada.limite, true);
  db.prepare("DELETE FROM ai_usage WHERE clinic_id = ?").run(clinicId);
  // Recepção nunca chega no assistente.
  const rita = await loginAs("rita@clinica-a.com", "senha-inicial-forte");
  const resp = await httpJson("/api/admin/fila/qualquer/ia", { method: "POST", headers: { "Content-Type": "application/json", Cookie: rita.cookie }, body: JSON.stringify({ messages: [{ role: "user", content: "oi" }] }) });
  assert.equal(resp.status, 403);
});
