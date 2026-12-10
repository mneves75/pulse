// Primeiro acesso do dono.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { hashPassword } from "../../server/db.mjs";
import { bootApp, OWNER, entrarComoDemo, desligarDemo, criarDona, criarEquipe } from "./helpers/app.mjs";

const ctx = await bootApp();
const { db, httpJson, loginAs } = ctx;
after(() => ctx.close());

const owner = OWNER;
let adminCookie = "";
let clinicA = null;
let adminProfessionalId = null;
let ownerCookie = "";

before(async () => {
  ({ adminCookie, clinicA, adminProfessionalId } = await entrarComoDemo(ctx));
  desligarDemo(ctx);
  ownerCookie = await criarDona(ctx, clinicA);
  await criarEquipe(ctx, ownerCookie, clinicA);
  {
    const dona = await loginAs(owner.email, owner.password);
    assert.equal(dona.status, 200, dona.text);
    adminCookie = dona.cookie;
  }
});

test("Primeiro acesso: dono só com a clínica de exemplo cria a dele; demo e equipe nunca veem; exemplo não é alterado", async () => {
  const { hashPassword: hp } = await import("../../server/db.mjs");
  const novoId = `usr_${crypto.randomBytes(6).toString("hex")}`;
  db.prepare("UPDATE clinics SET exemplo = 1 WHERE id = ?").run(clinicA.id);
  try {
    db.prepare("INSERT INTO users (id, name, email, password_hash, role, default_clinic_id, active, created_at) VALUES (?, 'Joana Lima', 'joana@nova.com', ?, 'owner', ?, 1, ?)").run(novoId, hp("senha-da-joana-123"), clinicA.id, new Date().toISOString());
    db.prepare("INSERT INTO clinic_members (user_id, clinic_id, role, created_at) VALUES (?, ?, 'owner', ?)").run(novoId, clinicA.id, new Date().toISOString());
    const joana = await loginAs("joana@nova.com", "senha-da-joana-123");
    const J = { "Content-Type": "application/json", Cookie: joana.cookie };
    const st = await httpJson("/api/admin/primeiro-acesso", { headers: J });
    assert.equal(st.status, 200, st.text);
    assert.equal(st.json.mostrar, true);
    assert.equal(st.json.modo, "criar");
    // Não dá para "concluir" nem virar profissional na clínica de exemplo.
    assert.equal((await httpJson("/api/admin/primeiro-acesso/eu-atendo", { method: "POST", headers: J, body: "{}" })).status, 409);
    assert.equal((await httpJson("/api/admin/primeiro-acesso/concluir", { method: "POST", headers: J, body: "{}" })).status, 409);
    // Recepção da clínica não vê o assistente.
    const rita = await loginAs("rita@clinica-a.com", "senha-inicial-forte");
    const rst = await httpJson("/api/admin/primeiro-acesso", { headers: { Cookie: rita.cookie } });
    assert.ok(rst.status === 403 || rst.json?.mostrar === false, `recepção não vê (${rst.status})`);

    // Cria a clínica dela e segue no modo "completar".
    const nova = await httpJson("/api/admin/clinics", { method: "POST", headers: J, body: JSON.stringify({ name: "Clínica Bem Viver", city: "Campinas", state: "SP", whatsapp: "19999990000", depositRequired: false }) });
    assert.equal(nova.status, 201, nova.text);
    const cid = nova.json.clinic.id;
    const JC = { ...J, "X-Clinic-Id": cid };
    assert.equal(db.prepare("SELECT google_rating, google_reviews_count FROM clinics WHERE id = ?").get(cid).google_rating, 0, "clínica nova sem nota inventada");
    const st2 = await httpJson("/api/admin/primeiro-acesso", { headers: JC });
    assert.equal(st2.json.modo, "completar", JSON.stringify(st2.json));
    assert.equal(st2.json.clinica.nome, "Clínica Bem Viver");
    const euRuim = await httpJson("/api/admin/primeiro-acesso/eu-atendo", { method: "POST", headers: JC, body: JSON.stringify({ funcao: "Pediatra", specialtyKey: "pediatria" }) });
    assert.equal(euRuim.status, 400, euRuim.text);
    assert.equal(euRuim.json.code, "INVALID_SPECIALTY");
    const eu = await httpJson("/api/admin/primeiro-acesso/eu-atendo", { method: "POST", headers: JC, body: JSON.stringify({ funcao: "Odontopediatra", registro: "CRO-SP 1234", specialtyKey: "odontopediatria" }) });
    assert.equal(eu.status, 200, eu.text);
    const m = db.prepare("SELECT accesses, professional_id FROM clinic_members WHERE user_id = ? AND clinic_id = ?").get(novoId, cid);
    assert.ok(m.professional_id && m.accesses.includes("gestao") && m.accesses.includes("profissional"), JSON.stringify(m));
    assert.equal(db.prepare("SELECT specialty_key FROM professionals WHERE id = ?").get(m.professional_id).specialty_key, "odontopediatria");
    // De novo não duplica o cadastro.
    await httpJson("/api/admin/primeiro-acesso/eu-atendo", { method: "POST", headers: JC, body: JSON.stringify({ funcao: "Odontopediatra", registro: "", specialtyKey: "odontopediatria" }) });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM professionals WHERE clinic_id = ?").get(cid).n, 1);
    const fim = await httpJson("/api/admin/primeiro-acesso/concluir", { method: "POST", headers: JC, body: "{}" });
    assert.equal(fim.status, 200);
    const st3 = await httpJson("/api/admin/primeiro-acesso", { headers: JC });
    assert.equal(st3.json.mostrar, false, "terminou: não aparece mais");
    // A clínica de exemplo continua igual para ela (não pede de novo "criar").
    const st4 = await httpJson("/api/admin/primeiro-acesso", { headers: { ...J, "X-Clinic-Id": clinicA.id } });
    assert.equal(st4.json.mostrar, false);

    // Depois do assistente: CRO do profissional, serviço e um convênio ativo que aparece em "Pago por".
    const dados = await httpJson(`/api/admin/profissionais/${m.professional_id}/dados`, { method: "PUT", headers: JC, body: JSON.stringify({ councilUf: "SP", councilNumber: "1234" }) });
    assert.equal(dados.status, 200, dados.text);
    assert.equal(dados.json.professional.registry, "CRO-SP 1234");
    const st5 = await httpJson("/api/admin/primeiro-acesso", { headers: JC });
    assert.equal(st5.json.mostrar, false);
    const srv = await httpJson("/api/admin/studio/services", { method: "POST", headers: JC, body: JSON.stringify({ name: "Avaliação", durationMin: 30, priceCents: 15000 }) });
    assert.equal(srv.status, 201, srv.text);
    const ct = await httpJson("/api/admin/contracts", { method: "POST", headers: JC, body: JSON.stringify({ kind: "convenio", clientType: "convenio", clientName: "Convênio Odonto Exemplo", title: "Tabela 2026", items: [{ serviceId: srv.json.service.id, unitCents: 9000 }] }) });
    assert.equal(ct.status, 201, ct.text);
    const ativo = await httpJson(`/api/admin/contracts/${ct.json.contract.id}/status`, { method: "POST", headers: JC, body: JSON.stringify({ status: "ativo" }) });
    assert.equal(ativo.status, 200, ativo.text);
    const itens = JSON.parse(db.prepare("SELECT items_json FROM contracts WHERE id = ?").get(ct.json.contract.id).items_json);
    assert.equal(itens[0].unitCents, 9000, "o convênio paga o valor da tabela dele, não o preço particular");
    assert.ok(!("sigtapCode" in itens[0]), "item do contrato não leva código SUS");
    const payers = await httpJson("/api/admin/contracts/payers", { headers: JC });
    assert.equal(payers.status, 200, payers.text);
    assert.ok(JSON.stringify(payers.json).includes("Convênio Odonto Exemplo"), "convênio aparece em Pago por");
    assert.equal((await httpJson("/api/admin/contracts", { method: "POST", headers: JC, body: JSON.stringify({ kind: "convenio", clientType: "prefeitura", clientName: "Prefeitura X", title: "SUS", items: [{ serviceId: srv.json.service.id, unitCents: 1000 }] }) })).json.code, "INVALID_CLIENT_TYPE", "prefeitura saiu com o SUS");

    // Quem acabou de atualizar: clínica de verdade que já tinha terminado não vê o assistente de novo.
    db.prepare("UPDATE clinics SET onboarding_done_at = '2025-01-10T12:00:00.000Z' WHERE id = ?").run(cid);
    const st6 = await httpJson("/api/admin/primeiro-acesso", { headers: JC });
    assert.equal(st6.json.mostrar, false, "atualizou: não repete o primeiro acesso");
    // E clínica de verdade que nunca terminou ainda vê, no modo completar.
    db.prepare("UPDATE clinics SET onboarding_done_at = NULL WHERE id = ?").run(cid);
    const st7 = await httpJson("/api/admin/primeiro-acesso", { headers: JC });
    assert.equal(st7.json.modo, "completar");
    assert.equal(st7.json.clinica.nome, "Clínica Bem Viver");
    assert.ok(!("cnes" in st7.json.clinica), "CNES saiu com o SUS");
  } finally {
    db.prepare("UPDATE clinics SET exemplo = 0 WHERE id = ?").run(clinicA.id);
  }
});
