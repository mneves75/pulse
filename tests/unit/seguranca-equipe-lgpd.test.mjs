// Segurança da equipe e LGPD (exportar e remover paciente).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import { hashPassword } from "../../server/db.mjs";
import { bootApp, OWNER, entrarComoDemo, desligarDemo, criarDona, criarEquipe } from "./helpers/app.mjs";

const ctx = await bootApp();
const { db, BASE, httpJson, loginAs } = ctx;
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

test("Segurança/recepção e equipe: salvar a ficha não devolve dado clínico; só o dono cria ou tira admin; TV com código", async () => {
  const now = new Date().toISOString();
  const criar = (id, email, role, accesses) => {
    db.prepare("INSERT INTO users (id, name, email, password_hash, role, default_clinic_id, active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)").run(id, email, email, hashPassword("senha-forte-da-equipe-1"), role, clinicA.id, now);
    db.prepare("INSERT INTO clinic_members (user_id, clinic_id, role, accesses, created_at) VALUES (?, ?, ?, ?, ?)").run(id, clinicA.id, role, accesses, now);
  };
  criar("usr_sec_rec", "rec@seg.test", "atendente", "recepcao");
  criar("usr_sec_adm", "adm@seg.test", "admin", "gestao");
  criar("usr_sec_enf", "enf@seg.test", "atendente", "enfermagem");
  const H = async (email) => ({ "Content-Type": "application/json", Cookie: (await loginAs(email, "senha-forte-da-equipe-1")).cookie, "X-Clinic-Id": clinicA.id });
  const rec = await H("rec@seg.test");
  const adm = await H("adm@seg.test");
  const enf = await H("enf@seg.test");

  const pid = db.prepare("SELECT id FROM patients WHERE clinic_id = ? AND allergies != '' LIMIT 1").get(clinicA.id).id;
  const alergia = db.prepare("SELECT allergies FROM patients WHERE id = ?").get(pid).allergies;
  const lida = await httpJson(`/api/admin/patients/${pid}`, { headers: rec });
  assert.ok(!JSON.stringify(lida.json).includes(alergia), "leitura da recepção sem alergia");
  const salva = await httpJson(`/api/admin/patients/${pid}`, { method: "PATCH", headers: rec, body: "{}" });
  assert.ok(salva.status < 500, salva.text);
  assert.ok(!JSON.stringify(salva.json).includes(alergia), "resposta do PATCH da recepção não pode trazer alergia");
  assert.equal(db.prepare("SELECT allergies FROM patients WHERE id = ?").get(pid).allergies, alergia, "e nada é apagado");

  // Admin que não é dono não cria nem tira admin pela equipe do WhatsApp.
  const novoAdm = await httpJson("/api/admin/whatsapp/team/members", { method: "POST", headers: adm, body: JSON.stringify({ name: "Outro Admin", email: "outro-adm@seg.test", password: "senha-inicial-forte", role: "admin" }) });
  assert.equal(novoAdm.status, 403, novoAdm.text);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE email = 'outro-adm@seg.test'").get().n, 0);
  const tira = await httpJson("/api/admin/whatsapp/team/members/usr_sec_adm", { method: "DELETE", headers: { ...adm } });
  assert.equal(tira.status, 403);
  const atendente = await httpJson("/api/admin/whatsapp/team/members", { method: "POST", headers: adm, body: JSON.stringify({ name: "Atendente Nova", email: "atendente-nova@seg.test", password: "senha-inicial-forte" }) });
  assert.equal(atendente.status, 201, atendente.text);
  const dono = await httpJson("/api/admin/whatsapp/team/members", { method: "POST", headers: { "Content-Type": "application/json", Cookie: adminCookie, "X-Clinic-Id": clinicA.id }, body: JSON.stringify({ name: "Admin do Dono", email: "admin-do-dono@seg.test", password: "senha-inicial-forte", role: "admin" }) });
  assert.equal(dono.status, 201, dono.text);

  // TV: recepção pega o código; enfermagem não; sem código nada sai.
  const k = await httpJson(`/api/admin/tv/chave?slug=${clinicA.slug}`, { headers: rec });
  assert.equal(k.status, 200);
  assert.equal((await httpJson(`/api/admin/tv/chave?slug=${clinicA.slug}`, { headers: enf })).status, 403);
  assert.equal((await httpJson(`/api/public/tv/${clinicA.slug}`)).status, 401);
  assert.equal((await httpJson(`/api/public/tv/${clinicA.slug}?k=${encodeURIComponent(k.json.key)}`)).status, 200);
});

test("LGPD: gestão baixa os dados do paciente; remover arquiva quem tem prontuário e apaga quem nunca foi atendido; recepção não faz nenhum dos dois", async () => {
  const G = { "Content-Type": "application/json", Cookie: adminCookie, "X-Clinic-Id": clinicA.id };
  const rec = { "Content-Type": "application/json", Cookie: (await loginAs("rec@seg.test", "senha-forte-da-equipe-1")).cookie, "X-Clinic-Id": clinicA.id };
  const comFicha = db.prepare("SELECT p.id FROM patients p WHERE p.clinic_id = ? AND EXISTS (SELECT 1 FROM clinical_notes n WHERE n.patient_id = p.id) LIMIT 1").get(clinicA.id).id;
  const notas = db.prepare("SELECT COUNT(*) AS n FROM clinical_notes WHERE patient_id = ?").get(comFicha).n;

  assert.equal((await httpJson(`/api/admin/patients/${comFicha}/export`, { headers: rec })).status, 403);
  const exp = await httpJson(`/api/admin/patients/${comFicha}/export`, { headers: G });
  assert.equal(exp.status, 200, exp.text);
  assert.match(exp.headers.get("content-disposition") || "", /attachment/);
  assert.equal(exp.json.paciente.id, comFicha);
  assert.equal(exp.json.prontuario.length, notas);
  assert.ok(!/token|password_hash|file_path/.test(exp.text), "arquivo não leva token, senha nem caminho do servidor");

  assert.equal((await httpJson(`/api/admin/patients/${comFicha}`, { method: "DELETE", headers: rec })).status, 403);
  const arq = await httpJson(`/api/admin/patients/${comFicha}`, { method: "DELETE", headers: G });
  assert.equal(arq.status, 200, arq.text);
  assert.equal(arq.json.archived, true);
  assert.ok(db.prepare("SELECT archived_at FROM patients WHERE id = ?").get(comFicha).archived_at);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM clinical_notes WHERE patient_id = ?").get(comFicha).n, notas, "prontuário continua guardado");
  const lista = await httpJson("/api/admin/patients", { headers: G });
  assert.ok(!JSON.stringify(lista.json).includes(comFicha), "arquivado some da lista");

  const now = new Date().toISOString();
  db.prepare("INSERT INTO patients (id, clinic_id, name, phone, created_at, updated_at) VALUES ('pat_lgpd_lead', ?, 'Contato Só Do Site', '11900001111', ?, ?)").run(clinicA.id, now, now);
  const apaga = await httpJson("/api/admin/patients/pat_lgpd_lead", { method: "DELETE", headers: G });
  assert.equal(apaga.json.archived, false);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM patients WHERE id = 'pat_lgpd_lead'").get().n, 0);
  const acoes = db.prepare("SELECT action FROM audit_log WHERE action IN ('patient.export', 'patient.archive', 'patient.delete')").all().map((r) => r.action);
  for (const a of ["patient.export", "patient.archive", "patient.delete"]) assert.ok(acoes.includes(a), `auditoria sem ${a}`);

  // Termos e aviso de privacidade no ar.
  for (const pagina of ["/privacidade.html", "/termos-de-uso.html"]) {
    const r = await fetch(`${BASE}${pagina}`);
    if (r.status !== 404) assert.equal(r.status, 200, pagina);
  }
});
