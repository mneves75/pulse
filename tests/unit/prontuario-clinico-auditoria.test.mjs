// Prontuário clínico (CPF, teleatendimento, escopo do profissional, consentimentos, alergias, prescrição, cadastro) e trilha de auditoria.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { hashPassword, openDatabase } from "../../server/db.mjs";
import { verifyAuditChain, audit, auditFieldPaths } from "../../server/security.mjs";
import { bootApp, OWNER, entrarComoDemo, criarClinicaB, desligarDemo, criarDona } from "./helpers/app.mjs";

const ctx = await bootApp();
const { db, httpJson, loginAs } = ctx;
after(() => ctx.close());

const owner = OWNER;
let adminCookie = "";
let clinicA = null;
let clinicB = null;
let adminProfessionalId = null;
let clinicalCookie = "";
let clinicalProfessionalId = null;
let ownerCookie = "";

before(async () => {
  ({ adminCookie, clinicA, adminProfessionalId } = await entrarComoDemo(ctx));
  clinicB = await criarClinicaB(ctx, { adminCookie, clinicA });
  desligarDemo(ctx);
  ownerCookie = await criarDona(ctx, clinicA);
  {
    const dona = await loginAs(owner.email, owner.password);
    assert.equal(dona.status, 200, dona.text);
    adminCookie = dona.cookie;
  }
});

test("Prontuário: CPF repetido barrado, teleatendimento com ciência, CID odontológico e retificação por adendo só pelo profissional", async () => {
  const G = { "Content-Type": "application/json", Cookie: adminCookie, "X-Clinic-Id": clinicA.id };

  clinicalProfessionalId = adminProfessionalId || "prof_marina";
  const clinicalUserId = `usr_test_clinical_${crypto.randomUUID()}`;
  const clinicalEmail = `${clinicalUserId}@example.test`;
  const clinicalPassword = "Teste-clinico-2026!";
  const clinicalCreatedAt = new Date().toISOString();
  db.prepare(`INSERT INTO users (id, name, email, password_hash, role, default_clinic_id, active, created_at)
    VALUES (?, ?, ?, ?, 'atendente', ?, 1, ?)`)
    .run(clinicalUserId, "Profissional de Teste", clinicalEmail, hashPassword(clinicalPassword), clinicA.id, clinicalCreatedAt);
  db.prepare(`INSERT INTO clinic_members (user_id, clinic_id, role, accesses, professional_id, created_at)
    VALUES (?, ?, 'atendente', 'profissional', ?, ?)`)
    .run(clinicalUserId, clinicA.id, clinicalProfessionalId, clinicalCreatedAt);
  const clinicianLogin = await httpJson("/api/auth/login", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: clinicalEmail, password: clinicalPassword }),
  });
  assert.equal(clinicianLogin.status, 200, clinicianLogin.text);
  clinicalCookie = (clinicianLogin.headers.get("set-cookie") || "").split(";")[0];
  const C = { "Content-Type": "application/json", Cookie: clinicalCookie, "X-Clinic-Id": clinicA.id };

  // 1. CPF é único por clínica (com ou sem máscara, no cadastro e na edição); outra clínica pode repetir.
  const createPatient = (body) => httpJson("/api/admin/patients", {
    method: "POST", headers: G, body: JSON.stringify(body),
  });
  const patRes = await createPatient({ name: "Paciente Prontuário Teste", phone: "61912340099", cpf: "11144477735", sex: "F", birthDate: "1985-04-12" });
  assert.equal(patRes.status, 201, patRes.text);
  const patId = patRes.json.patient.id;
  const profRow = db.prepare("SELECT id FROM professionals WHERE id = ? AND clinic_id = ? LIMIT 1").get(clinicalProfessionalId, clinicA.id);
  assert.ok(profRow, "profissional existente na clínica");
  const duplicatedCpf = await createPatient({ name: "CPF repetido", phone: "61912340101", cpf: "111.444.777-35" });
  assert.equal(duplicatedCpf.status, 409, duplicatedCpf.text);
  assert.equal(duplicatedCpf.json.code, "DUPLICATE_PATIENT_IDENTIFIER");
  assert.ok(!duplicatedCpf.text.includes("Paciente Prontuário Teste"));
  const otherPatient = await createPatient({ name: "Outro paciente", phone: "61912340103" });
  assert.equal(otherPatient.status, 201, otherPatient.text);
  const duplicateUpdate = await httpJson("/api/admin/patients/" + otherPatient.json.patient.id, {
    method: "PATCH", headers: G, body: JSON.stringify({ cpf: "111 444 777 35" }),
  });
  assert.equal(duplicateUpdate.status, 409, duplicateUpdate.text);
  const testTime = new Date().toISOString();
  assert.equal(db.prepare(`
    INSERT INTO patients (id, clinic_id, name, phone, cpf, created_at, updated_at)
    VALUES ('pat_cpf_other_clinic', ?, 'Paciente em outra clínica', '61912340104', '11144477735', ?, ?)
  `).run(clinicB.id, testTime, testTime).changes, 1);

  // 2. Teleatendimento: exige ciência, data válida e a data não muda depois de assinada.
  const notesPath = `/api/admin/patients/${patId}/notes`;
  const saveNote = (payload, method = "POST", path = notesPath, headers = C) => httpJson(path, {
    method, headers, body: JSON.stringify(payload),
  });
  const encounterAt = "2026-06-30T23:15:00-03:00";
  const normalizedEncounterAt = "2026-07-01T02:15:00.000Z";
  const telemedicine = { content: "Registro de teleatendimento", encounterAt, encounterModality: "telemedicina" };
  const withoutAcknowledgment = await saveNote(telemedicine);
  assert.equal(withoutAcknowledgment.status, 400, withoutAcknowledgment.text);
  assert.equal(withoutAcknowledgment.json.code, "TELEMEDICINE_ACKNOWLEDGMENT_REQUIRED");
  const invalidDate = await saveNote({ ...telemedicine, encounterAt: "2026-02-30T09:15:00-03:00" });
  assert.equal(invalidDate.json.code, "INVALID_ENCOUNTER", invalidDate.text);
  const draft = await saveNote({ ...telemedicine, status: "draft", telemedicineAcknowledged: true });
  assert.equal(draft.status, 201, draft.text);
  const draftPath = notesPath + "/" + draft.json.note.id;
  assert.equal((await saveNote({ encounterAt: "2026-06-04T10:00:00-03:00" }, "PATCH", draftPath)).status, 400);
  const signed = await saveNote({ status: "signed" }, "PATCH", draftPath);
  assert.equal(signed.status, 200, signed.text);
  assert.equal(signed.json.note.encounterAt, normalizedEncounterAt);
  assert.equal(signed.json.note.telemedicineAcknowledgedAt, draft.json.note.telemedicineAcknowledgedAt);
  assert.ok(signed.json.note.telemedicineAcknowledgedAt);
  assert.notEqual(signed.json.note.createdAt, normalizedEncounterAt);
  const amendment = await saveNote({ reason: "Complemento", content: "Registro complementar." }, "POST", draftPath + "/amendments");
  assert.equal(amendment.status, 201, amendment.text);
  assert.equal(amendment.json.note.encounterAt, normalizedEncounterAt);

  // 3. Evolução assinada com CID odontológico e prescrição; sem campos do SUS.
  const noteRes = await saveNote({
    professionalId: profRow.id,
    subjective: "Dor espontânea no 36",
    assessment: "Pulpite irreversível",
    plan: "Tratamento de canal",
    cidCode: "K04.0",
    cidLabel: "Pulpite",
    encounterAt,
    encounterModality: "presencial",
    prescription: [{ drug: "Ibuprofeno 600mg", dosage: "1 cp VO 8/8h", instructions: "Por 3 dias" }],
  });
  assert.equal(noteRes.status, 201, `${noteRes.text} (profRow=${profRow?.id || "null"}; sessionProfessional=${adminProfessionalId || "null"}; clinic=${clinicA.id})`);
  assert.equal(noteRes.json.note.cidCode, "K04.0");
  for (const campo of ["ciap2Code", "sigtapCode", "bodyMarks"]) assert.ok(!(campo in noteRes.json.note), `${campo} saiu da evolução`);

  // 4. Retificação por adendo: CID inválido barrado, gestão não troca diagnóstico, original intocado.
  const amendPath = `${notesPath}/${noteRes.json.note.id}/amendments`;
  assert.equal((await saveNote({ reason: "CID errado", content: "Corrige o CID", cidCode: "XX" }, "POST", amendPath)).json.code, "INVALID_CID");
  const cidPelaGestao = await saveNote({ reason: "CID", content: "Troca o CID", cidCode: "K04.1" }, "POST", amendPath, G);
  assert.equal(cidPelaGestao.status, 403, "CID é diagnóstico: só o profissional retifica");
  assert.equal(cidPelaGestao.json.code, "CID_SO_PROFISSIONAL");
  const ret = await saveNote({ reason: "Diagnóstico revisto", content: "Polpa sem vitalidade no teste térmico", cidCode: "K04.1", cidLabel: "Necrose da polpa" }, "POST", amendPath);
  assert.equal(ret.status, 201, ret.text);
  assert.equal(db.prepare("SELECT cid_code FROM clinical_notes WHERE id = ?").get(noteRes.json.note.id).cid_code, "K04.0", "original não muda");
  const trilha = db.prepare("SELECT meta_json FROM audit_log WHERE action = 'clinical_note.amendment_created' ORDER BY rowid DESC LIMIT 1").get();
  assert.match(trilha?.meta_json || "", /"cidPara":"K041"/, "retificação fica na trilha de auditoria");

  // 5. As rotas do SUS saíram do Pulso.
  for (const rota of ["/api/admin/sus/ciap2?q=dente", "/api/admin/sus/bpa?competencia=202606", "/api/admin/sus/export/bpa-i?competencia=202606"]) {
    assert.equal((await httpJson(rota, { headers: G })).status, 404, rota);
  }
});

test("Fase 3 — Escopo de visibilidade profissional (own) + break-glass auditado", async () => {
  const G = { "Content-Type": "application/json", Cookie: adminCookie };
  const memberEmail = "escopo.prof@clinica-a.com";
  const mkProf = await httpJson("/api/admin/whatsapp/team/members", {
    method: "POST",
    headers: G,
    body: JSON.stringify({ name: "Dra. Escopo Teste", email: memberEmail, password: "senha-escopo-segura" }),
  });
  assert.equal(mkProf.status, 201, mkProf.text);
  const profUser = db.prepare("SELECT id FROM users WHERE email = ?").get(memberEmail);
  const profId = "prof_escopo_teste";
  db.prepare(`
    INSERT OR IGNORE INTO professionals (id, clinic_id, name, role, specialty_key, registry, room_name, created_at)
    VALUES (?, ?, 'Dra. Escopo Teste', 'Cirurgião-dentista', 'clinico_geral', 'CRO-SP 77777', 'Sala 9', ?)
  `).run(profId, clinicA.id, new Date().toISOString());
  db.prepare("UPDATE clinic_members SET accesses = 'profissional', professional_id = ? WHERE user_id = ? AND clinic_id = ?").run(profId, profUser.id, clinicA.id);
  const profLogin = await httpJson("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: memberEmail, password: "senha-escopo-segura" }),
  });
  assert.equal(profLogin.status, 200, profLogin.text);
  const P = { "Content-Type": "application/json", Cookie: (profLogin.headers.get("set-cookie") || "").split(";")[0] };

  // Profissional não altera política da clínica (403)
  const denyVis = await httpJson("/api/admin/clinic/visibility", {
    method: "PATCH",
    headers: P,
    body: JSON.stringify({ professionalScope: "own" }),
  });
  assert.equal(denyVis.status, 403);

  // Cria paciente isolado sem vínculo com a dentista + proposta + atendimento na fila do dia + paciente para break-glass expirado
  const created = await httpJson("/api/admin/patients", {
    method: "POST",
    headers: G,
    body: JSON.stringify({ name: "Paciente Escopo Restrito", phone: "11999110022" }),
  });
  assert.equal(created.status, 201, created.text);
  const patId = created.json.patient.id;

  const createdDraftBg = await httpJson("/api/admin/patients", {
    method: "POST",
    headers: G,
    body: JSON.stringify({ name: "Paciente Rascunho Expirado", phone: "11999110044" }),
  });
  assert.equal(createdDraftBg.status, 201, createdDraftBg.text);
  const patDraftBg = createdDraftBg.json.patient.id;

  const propRes = await httpJson(`/api/admin/patients/${patId}/proposals`, {
    method: "POST",
    headers: G,
    body: JSON.stringify({ title: "Plano Escopo", items: [{ name: "Profilaxia", qty: 1, unitCents: 25000 }] }),
  });
  assert.equal(propRes.status, 201, propRes.text);
  const propId = propRes.json.proposal.id;

  const outroProf = db.prepare("SELECT id FROM professionals WHERE clinic_id = ? AND id != ? LIMIT 1").get(clinicA.id, profId);
  assert.ok(outroProf?.id, "clinica precisa de outro profissional para testar fila");
  const queueRes = await httpJson("/api/admin/fila", {
    method: "POST",
    headers: G,
    body: JSON.stringify({ patientId: patId, professionalId: outroProf.id, queixa: "Dor isolada" }),
  });
  assert.equal(queueRes.status, 201, queueRes.text);
  const queueAptId = queueRes.json.item.id;

  // Garante paciente na carteira própria da dentista + exames para provar que SQL filtra antes do LIMIT 300
  const ownPatRes = await httpJson("/api/admin/patients", {
    method: "POST",
    headers: G,
    body: JSON.stringify({ name: "Paciente Da Dentista", phone: "11999110055" }),
  });
  assert.equal(ownPatRes.status, 201, ownPatRes.text);
  const ownPatId = ownPatRes.json.patient.id;
  const ownApptId = `apt_own_scope_${Date.now()}`;
  const ownExamId = `exm_own_scope_${Date.now()}`;
  const dummyExamIds = [];
  db.prepare(`
    INSERT INTO appointments (id, clinic_id, patient_id, professional_id, kind, title, starts_at, ends_at, duration_min, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'consultation', 'Consulta Carteira', '2026-12-01T10:00:00-03:00', '2026-12-01T10:30:00-03:00', 30, 'completed', '2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z')
  `).run(ownApptId, clinicA.id, ownPatId, profId);
  db.prepare(`
    INSERT INTO exames (id, clinic_id, patient_id, appointment_id, name, status, requested_by, requested_at)
    VALUES (?, ?, ?, ?, 'Radiografia Panorâmica Própria', 'pedido', 'Dra. Escopo Teste', '2020-01-01T10:00:00Z')
  `).run(ownExamId, clinicA.id, ownPatId, ownApptId);
  for (let i = 0; i < 305; i++) {
    const dId = `exm_dummy_scope_${Date.now()}_${i}`;
    dummyExamIds.push(dId);
    db.prepare(`
      INSERT INTO exames (id, clinic_id, patient_id, name, status, requested_by, requested_at)
      VALUES (?, ?, ?, ?, 'pedido', 'Gestão', ?)
    `).run(dId, clinicA.id, patId, `Exame Outro ${i}`, new Date(Date.now() + i * 1000).toISOString());
  }

  // Gestão ativa escopo estrito por profissional
  const setOwn = await httpJson("/api/admin/clinic/visibility", {
    method: "PATCH",
    headers: G,
    body: JSON.stringify({ professionalScope: "own" }),
  });
  assert.equal(setOwn.status, 200, setOwn.text);
  assert.equal(setOwn.json.professionalScope, "own");

  try {
    // Dentista não lista nem abre paciente, fila, proposta ou rotas clínicas fora da sua carteira
    const listOwn = await httpJson("/api/admin/patients", { headers: P });
    assert.equal(listOwn.status, 200);
    assert.ok(!(listOwn.json.patients || []).some((p) => p.id === patId), "paciente sem vínculo não deve aparecer");

    const filaWithoutMine = await httpJson("/api/admin/fila", { headers: P });
    assert.equal(filaWithoutMine.status, 200);
    assert.ok(!(filaWithoutMine.json.items || []).some((item) => item.id === queueAptId), "fila sem mine=1 não pode vazar paciente de outro profissional");

    // Filtro own em /exames deve ocorrer no SQL antes do LIMIT 300
    const ownExams = await httpJson("/api/admin/exames", { headers: P });
    assert.equal(ownExams.status, 200);
    assert.ok((ownExams.json.exams || []).some((ex) => ex.id === ownExamId), "exame da própria carteira não pode sumir atrás de LIMIT 300");

    for (const [method, url, body] of [
      ["GET", `/api/admin/patients/${patId}`],
      ["PATCH", `/api/admin/patients/${patId}`, { email: "bloqueado@teste.com" }],
      ["POST", `/api/admin/fila/${queueAptId}/chamar`, {}],
      ["PATCH", `/api/admin/proposals/${propId}`, { status: "viewed" }],
      ["GET", `/api/admin/exames?patientId=${patId}`],
      ["GET", `/api/admin/anexos?patientId=${patId}`],
      ["GET", `/api/admin/patients/${patId}/problemas`],
      ["POST", `/api/admin/patients/${patId}/allergies`, { substance: "Dipirona" }],
      ["POST", `/api/admin/patients/${patId}/medications`, { name: "Amoxicilina" }],
    ]) {
      const denied = await httpJson(url, {
        method,
        headers: P,
        body: body ? JSON.stringify(body) : undefined,
      });
      assert.equal(denied.status, 403, `${method} ${url}: ${denied.text}`);
      assert.equal(denied.json.code, "PROFESSIONAL_SCOPE_RESTRICTED");
      assert.equal(denied.json.breakGlassAvailable, true);
    }

    // Break-glass exige justificativa >= 10 chars
    const shortReason = await httpJson(`/api/admin/patients/${patId}/break-glass`, {
      method: "POST",
      headers: P,
      body: JSON.stringify({ reason: "urgente" }),
    });
    assert.equal(shortReason.status, 400);

    // Break-glass válido libera leitura e escrita clínica temporária e grava auditoria com path
    const bg = await httpJson(`/api/admin/patients/${patId}/break-glass`, {
      method: "POST",
      headers: P,
      body: JSON.stringify({ reason: "Intercorrência odontológica de urgência durante plantão", durationHours: 2 }),
    });
    assert.equal(bg.status, 201, bg.text);
    assert.ok(bg.json.breakGlass?.expiresAt);

    const allowed = await httpJson(`/api/admin/patients/${patId}`, { headers: P });
    assert.equal(allowed.status, 200, allowed.text);
    assert.equal(allowed.json.breakGlass?.active, true);
    assert.equal((await httpJson(`/api/admin/exames?patientId=${patId}`, { headers: P })).status, 200);
    assert.equal((await httpJson(`/api/admin/anexos?patientId=${patId}`, { headers: P })).status, 200);
    assert.equal((await httpJson(`/api/admin/patients/${patId}/problemas`, { headers: P })).status, 200);
    assert.equal((await httpJson(`/api/admin/proposals/${propId}`, { method: "PATCH", headers: P, body: JSON.stringify({ status: "viewed" }) })).status, 200);
    assert.equal(
      (await httpJson(`/api/admin/patients/${patId}/allergies`, {
        method: "POST",
        headers: P,
        body: JSON.stringify({ substance: "Dipirona" }),
      })).status,
      201,
    );
    assert.equal(
      (await httpJson(`/api/admin/patients/${patId}/medications`, {
        method: "POST",
        headers: P,
        body: JSON.stringify({ name: "Amoxicilina" }),
      })).status,
      201,
    );

    const bgAuditMeta = db
      .prepare("SELECT meta_json FROM audit_log WHERE action = 'patient.read_break_glass' ORDER BY rowid DESC LIMIT 10")
      .all()
      .map((r) => String(r.meta_json || ""));
    assert.ok(bgAuditMeta.some((m) => m.includes("/exames")), "acesso via break-glass em rotas clínicas deve ser auditado com path");

    // Evolução (inclusive rascunho) criada sob break-glass não vira acesso permanente após expiração
    const bgDraft = await httpJson(`/api/admin/patients/${patDraftBg}/break-glass`, {
      method: "POST",
      headers: P,
      body: JSON.stringify({ reason: "Atendimento de intercorrência para validar expiração do acesso", durationHours: 1 }),
    });
    assert.equal(bgDraft.status, 201, bgDraft.text);
    const draftViaBg = await httpJson(`/api/admin/patients/${patDraftBg}/notes`, {
      method: "POST",
      headers: P,
      body: JSON.stringify({ status: "draft", content: "Avaliação emergencial provisória" }),
    });
    assert.equal(draftViaBg.status, 201, draftViaBg.text);
    assert.equal(
      db.prepare("SELECT via_break_glass FROM clinical_notes WHERE id = ?").get(draftViaBg.json.note.id).via_break_glass,
      1,
    );
    db.prepare("UPDATE break_glass_access SET expires_at = '2020-01-01T00:00:00.000Z' WHERE patient_id = ?").run(patDraftBg);
    const deniedAfterExpiry = await httpJson(`/api/admin/patients/${patDraftBg}`, { headers: P });
    assert.equal(deniedAfterExpiry.status, 403);
    assert.equal(deniedAfterExpiry.json.code, "PROFESSIONAL_SCOPE_RESTRICTED");
    const listAfterExpiry = await httpJson("/api/admin/patients", { headers: P });
    assert.ok(!(listAfterExpiry.json.patients || []).some((p) => p.id === patDraftBg), "paciente com nota via break-glass expirado não pode permanecer na carteira");

    const auditActions = db
      .prepare("SELECT action FROM audit_log WHERE action IN ('clinic.visibility.updated', 'patient.read_denied_scope', 'patient.break_glass', 'patient.read_break_glass')")
      .all()
      .map((r) => r.action);
    for (const act of ["clinic.visibility.updated", "patient.read_denied_scope", "patient.break_glass", "patient.read_break_glass"]) {
      assert.ok(auditActions.includes(act), `auditoria sem ${act}`);
    }
  } finally {
    for (const dId of dummyExamIds) {
      db.prepare("DELETE FROM exames WHERE id = ?").run(dId);
    }
    await httpJson("/api/admin/clinic/visibility", {
      method: "PATCH",
      headers: G,
      body: JSON.stringify({ professionalScope: "clinic" }),
    });
  }
});

test("P1 #5 — Trilha de auditoria paginada e eventos break-glass (só gestão, sem expor segredos)", async () => {
  const H = { "Content-Type": "application/json", Cookie: adminCookie };
  const all = await httpJson("/api/admin/audit-logs?limit=10&offset=0", { headers: H });
  assert.equal(all.status, 200, JSON.stringify(all.json));
  assert.ok(Array.isArray(all.json.items) && all.json.items.length > 0, "deve retornar eventos de auditoria");
  assert.ok(Number(all.json.total) >= all.json.items.length, "total deve ser coerente");
  for (const ev of all.json.items) {
    const metaKeys = Object.keys(ev.meta || {});
    for (const k of metaKeys) {
      assert.ok(!/token|secret|password|hash|apikey|api_key|authorization/i.test(k), `chave sensível vazada no meta: ${k}`);
    }
  }

  const bgOnly = await httpJson("/api/admin/audit-logs?onlyBreakGlass=1&limit=20", { headers: H });
  assert.equal(bgOnly.status, 200, JSON.stringify(bgOnly.json));
  assert.ok(bgOnly.json.items.some((e) => e.action === "patient.break_glass"), "deve listar evento patient.break_glass");
  assert.ok(Array.isArray(bgOnly.json.activeBreakGlass) && bgOnly.json.activeBreakGlass.length > 0, "deve listar break-glass ativo");

  // Recepção (sem gestão) não pode consultar trilha de auditoria
  const recEmail = `rec_audit_${Date.now()}@clinica.test`;
  const recPass = "SenhaForteAudit123";
  const mk = await httpJson("/api/admin/acessos", {
    method: "POST",
    headers: H,
    body: JSON.stringify({ name: "Recepção Auditoria", email: recEmail, password: recPass, accesses: ["recepcao"] }),
  });
  assert.equal(mk.status, 201, JSON.stringify(mk.json));
  const recLogin = await httpJson("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: recEmail, password: recPass }),
  });
  assert.equal(recLogin.status, 200, JSON.stringify(recLogin.json));
  const recCookie = (recLogin.headers.get("set-cookie") || "").split(";")[0];
  const denied = await httpJson("/api/admin/audit-logs", { headers: { Cookie: recCookie } });
  assert.equal(denied.status, 403, "recepção não deve ler audit-logs");
});

test("P1 #11 — Consentimentos e preferências versionados (append-only, validação e exportação LGPD)", async () => {
  const H = { "Content-Type": "application/json", Cookie: adminCookie };
  const listP = await httpJson("/api/admin/patients", { headers: H });
  assert.equal(listP.status, 200);
  const pat = listP.json.patients?.[0];
  assert.ok(pat?.id, "precisa de paciente para teste de consentimento");

  // Validações
  const badCat = await httpJson(`/api/admin/patients/${pat.id}/consents`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ category: "qualquer_coisa", status: "granted" }),
  });
  assert.equal(badCat.status, 400, "categoria inválida deve retornar 400");

  const badProc = await httpJson(`/api/admin/patients/${pat.id}/consents`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ category: "procedure", status: "granted", scopeDetail: "" }),
  });
  assert.equal(badProc.status, 400, "procedimento sem detalhe deve retornar 400");

  // Concessão WhatsApp + Procedimento
  const gWa = await httpJson(`/api/admin/patients/${pat.id}/consents`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({
      category: "communication_whatsapp",
      status: "granted",
      legalBasis: "consent",
      termVersion: "2026-12-06",
      evidenceChannel: "presencial",
      scopeDetail: "Lembretes de consulta",
    }),
  });
  assert.equal(gWa.status, 201, JSON.stringify(gWa.json));

  const gProc = await httpJson(`/api/admin/patients/${pat.id}/consents`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({
      category: "procedure",
      status: "granted",
      legalBasis: "consent",
      scopeDetail: "Biópsia ambulatorial",
      guardianName: "Responsável Teste",
    }),
  });
  assert.equal(gProc.status, 201, JSON.stringify(gProc.json));

  // Revogação WhatsApp (mantém histórico imutável)
  const rWa = await httpJson(`/api/admin/patients/${pat.id}/consents`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({
      category: "communication_whatsapp",
      status: "revoked",
      legalBasis: "consent",
      revocationReason: "Titular solicitou cancelamento",
    }),
  });
  assert.equal(rWa.status, 201, JSON.stringify(rWa.json));

  const listC = await httpJson(`/api/admin/patients/${pat.id}/consents`, { headers: H });
  assert.equal(listC.status, 200, JSON.stringify(listC.json));
  assert.ok(listC.json.items.length >= 3, "histórico append-only deve manter concessões e revogações");
  assert.equal(listC.json.latestByCategory.communication_whatsapp?.status, "revoked", "estado vigente do WhatsApp deve ser revoked");
  assert.equal(listC.json.latestByCategory.procedure?.status, "granted", "estado vigente do procedimento deve ser granted");

  // Exportação LGPD inclui consentimentos
  const exp = await httpJson(`/api/admin/patients/${pat.id}/export`, { headers: H });
  assert.equal(exp.status, 200);
  assert.ok(Array.isArray(exp.json.consentimentos) && exp.json.consentimentos.length >= 3, "exportação LGPD deve incluir consentimentos");
});

test("SBIS/CFM NGS2 — Trilha de auditoria Hash Chain SHA-256, triggers append-only e detecção de adulteração", async () => {
  const fieldPaths = auditFieldPaths({
    patient: { name: "não registrar valor", address: { city: "não registrar valor" } },
    credentials: { password: "não registrar", nested: { accessToken: "não registrar" } },
    passphrase: "não registrar",
    prescription: [{ medication: "não registrar valor", dose: "não registrar valor" }],
  });
  assert.deepEqual(fieldPaths, ["patient", "patient.name", "patient.address", "patient.address.city", "prescription", "prescription.0", "prescription.0.medication", "prescription.0.dose"]);

  const H = { "Content-Type": "application/json", Cookie: adminCookie };

  // 1. Leitura paginada inclui seq, entryHash e chainHead
  const listRes = await httpJson("/api/admin/audit-logs?limit=10", { headers: H });
  assert.equal(listRes.status, 200, JSON.stringify(listRes.json));
  assert.ok(listRes.json.items.length > 0, "deve haver eventos na trilha");
  assert.ok(listRes.json.items[0].seq >= 1, "item deve carregar seq");
  assert.equal(listRes.json.items[0].entryHash.length, 64, "entryHash deve ser SHA-256 hex de 64 caracteres");
  assert.ok(listRes.json.chainHead?.seq >= listRes.json.items[0].seq, "chainHead deve apontar para o topo da cadeia");

  // 2. Verificador de integridade via HTTP confirma cadeia válida e triggers ativos
  const verRes = await httpJson("/api/admin/audit-logs/verify", { headers: H });
  assert.equal(verRes.status, 200, JSON.stringify(verRes.json));
  assert.equal(verRes.json.valid, true, JSON.stringify(verRes.json));
  assert.equal(verRes.json.immutableTriggersActive, true, "triggers append-only devem estar ativos");
  assert.equal(verRes.json.brokenAt, null, "não deve haver violação");
  assert.equal(verRes.json.headSeq, verRes.json.totalEntries, "headSeq deve bater com totalEntries");

  // 3. Triggers SQLite bloqueiam UPDATE e DELETE diretos em audit_log
  const sampleRow = db.prepare("SELECT id FROM audit_log LIMIT 1").get();
  assert.ok(sampleRow?.id, "deve existir registro em audit_log");
  assert.throws(
    () => db.prepare("UPDATE audit_log SET action = 'tampered' WHERE id = ?").run(sampleRow.id),
    /AUDIT_LOG_IMMUTABLE/,
    "UPDATE em audit_log deve ser bloqueado pelo trigger"
  );
  assert.throws(
    () => db.prepare("DELETE FROM audit_log WHERE id = ?").run(sampleRow.id),
    /AUDIT_LOG_IMMUTABLE/,
    "DELETE em audit_log deve ser bloqueado pelo trigger"
  );

  // 4. Simulação isolada de invasão direta ao arquivo SQLite (adulteração e exclusão de linha)
  const memDb = openDatabase(":memory:");
  try {
    audit(memDb, null, "test.event_1", { clinicId: "cli_1", status: 200, meta: { ok: true } });
    audit(memDb, null, "test.event_2", { clinicId: "cli_1", status: 200, meta: { step: 2 } });
    audit(memDb, null, "test.event_3", { clinicId: "cli_1", status: 200, meta: { step: 3 } });
    const okReport = verifyAuditChain(memDb);
    assert.equal(okReport.valid, true, "cadeia inicial em memória deve ser íntegra");
    assert.equal(okReport.totalEntries, 3);

    // Atacante remove triggers e altera payload do registro #2
    memDb.exec("DROP TRIGGER IF EXISTS trg_audit_log_no_update; DROP TRIGGER IF EXISTS trg_audit_log_no_delete;");
    memDb.prepare("UPDATE audit_log SET action = 'forged.action' WHERE seq = 2").run();
    const tampered = verifyAuditChain(memDb);
    assert.equal(tampered.valid, false, "adulteração deve invalidar a cadeia");
    assert.equal(tampered.brokenAt?.seq, 2, "deve apontar exatamente o registro #2 adulterado");
    assert.equal(tampered.brokenAt?.reason, "ENTRY_HASH_MISMATCH", JSON.stringify(tampered.brokenAt));
    assert.equal(tampered.immutableTriggersActive, false, "deve sinalizar triggers removidos");

    // Atacante apaga registro #2
    memDb.prepare("DELETE FROM audit_log WHERE seq = 2").run();
    const deleted = verifyAuditChain(memDb);
    assert.equal(deleted.valid, false, "exclusão de linha deve invalidar a cadeia");
    assert.equal(deleted.brokenAt?.reason, "SEQ_GAP", JSON.stringify(deleted.brokenAt));
  } finally {
    memDb.close();
  }
});

test("Bloco 3 SBIS/CFM (P1 #7): alergias e medicamentos estruturados com proveniência, status sem exclusão, sync CDS e bloqueio à recepção", async () => {
  const medH = { "Content-Type": "application/json", Cookie: adminCookie };
  const recH = { "Content-Type": "application/json", Cookie: adminCookie, "X-Pulso-Ver-Como": "recepcao" };

  // Cria paciente de teste dedicado
  const created = await httpJson("/api/admin/patients", {
    method: "POST",
    headers: medH,
    body: JSON.stringify({
      name: "Paciente Proveniencia Bloco3",
      phone: "11977665544",
    }),
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const pid = created.json.patient.id;

  // 1. Médico registra alergia estruturada
  const addA = await httpJson(`/api/admin/patients/${pid}/allergies`, {
    method: "POST",
    headers: medH,
    body: JSON.stringify({
      substance: "Dipirona",
      reaction: "Angioedema",
      severity: "grave",
    }),
  });
  assert.equal(addA.status, 201, JSON.stringify(addA.json));
  assert.equal(addA.json.allergy.substance, "Dipirona");
  assert.equal(addA.json.allergy.severity, "grave");
  assert.equal(addA.json.allergy.status, "ativo");
  assert.ok(addA.json.allergy.recordedBy, "proveniência: autor registrado");
  assert.ok(addA.json.allergy.verifiedAt, "proveniência: data de verificação");
  const allergyId = addA.json.allergy.id;

  // 2. Médico registra medicamento contínuo estruturado
  const addM = await httpJson(`/api/admin/patients/${pid}/medications`, {
    method: "POST",
    headers: medH,
    body: JSON.stringify({
      name: "Varfarina",
      dosage: "5 mg",
      route: "VO",
      frequency: "1x/dia",
    }),
  });
  assert.equal(addM.status, 201, JSON.stringify(addM.json));
  assert.equal(addM.json.medication.name, "Varfarina");
  assert.equal(addM.json.medication.status, "ativo");
  const medId = addM.json.medication.id;

  // 3. GET /patients/:id pelo médico retorna estruturados + sincronizados no resumo (CDS)
  const detailMed = await httpJson(`/api/admin/patients/${pid}`, { headers: medH });
  assert.equal(detailMed.status, 200);
  assert.equal(detailMed.json.structuredAllergies.length, 1);
  assert.equal(detailMed.json.structuredMedications.length, 1);
  assert.ok(String(detailMed.json.patient.allergies || "").includes("Dipirona"));
  assert.ok(String(detailMed.json.patient.medications || "").includes("Varfarina"));

  // 4. Inativação sem exclusão + revalidação + suspensão de medicamento
  const updA = await httpJson(`/api/admin/patients/${pid}/allergies/${allergyId}`, {
    method: "PATCH",
    headers: medH,
    body: JSON.stringify({ status: "inativo", verify: true }),
  });
  assert.equal(updA.status, 200, JSON.stringify(updA.json));

  const updM = await httpJson(`/api/admin/patients/${pid}/medications/${medId}`, {
    method: "PATCH",
    headers: medH,
    body: JSON.stringify({ status: "suspenso", verify: true }),
  });
  assert.equal(updM.status, 200, JSON.stringify(updM.json));

  // Registro continua no histórico (não é apagado)
  const detailAfter = await httpJson(`/api/admin/patients/${pid}`, { headers: medH });
  assert.equal(detailAfter.json.structuredAllergies.length, 1);
  assert.equal(detailAfter.json.structuredAllergies[0].status, "inativo");
  assert.equal(detailAfter.json.structuredMedications.length, 1);
  assert.equal(detailAfter.json.structuredMedications[0].status, "suspenso");
  assert.equal(String(detailAfter.json.patient.allergies || ""), "", "alergia inativa sai do resumo ativo do CDS");
  assert.equal(String(detailAfter.json.patient.medications || ""), "", "medicamento suspenso sai do resumo ativo do CDS");

  // 5. Recepção não pode escrever (403) e não vê structuredAllergies/structuredMedications
  const recPostA = await httpJson(`/api/admin/patients/${pid}/allergies`, {
    method: "POST",
    headers: recH,
    body: JSON.stringify({ substance: "Penicilina" }),
  });
  assert.equal(recPostA.status, 403, "recepção bloqueada de registrar alergia");

  const recPostM = await httpJson(`/api/admin/patients/${pid}/medications`, {
    method: "POST",
    headers: recH,
    body: JSON.stringify({ name: "Losartana" }),
  });
  assert.equal(recPostM.status, 403, "recepção bloqueada de registrar medicamento");

  const detailRec = await httpJson(`/api/admin/patients/${pid}`, { headers: recH });
  assert.equal(detailRec.status, 200);
  assert.deepEqual(detailRec.json.structuredAllergies || [], [], "alergias estruturadas ocultas da recepção");
  assert.deepEqual(detailRec.json.structuredMedications || [], [], "medicamentos estruturados ocultos da recepção");

  // 6. Auditoria gravada no audit_log
  const auditActions = db
    .prepare("SELECT action FROM audit_log WHERE meta_json LIKE ?")
    .all(`%${pid}%`)
    .map((r) => r.action);
  assert.ok(auditActions.includes("patient.allergy_recorded"), `audit allergy_recorded: ${auditActions}`);
  assert.ok(auditActions.includes("patient.allergy_updated"), `audit allergy_updated: ${auditActions}`);
  assert.ok(auditActions.includes("patient.medication_recorded"), `audit medication_recorded: ${auditActions}`);
  assert.ok(auditActions.includes("patient.medication_updated"), `audit medication_updated: ${auditActions}`);
});

test("Bloco 5: Prescrição estruturada DCB/ANVISA e receitas controladas (C1, Antimicrobiano e Notificação A/B)", async () => {
  const H = { "Content-Type": "application/json", Cookie: adminCookie };

  // 1. Busca DCB por sinônimo comercial ("rivotril" -> Clonazepam, Notificação B)
  const dcbB = await httpJson("/api/admin/dcb/search?q=rivotril", { headers: H });
  assert.equal(dcbB.status, 200);
  assert.ok(Array.isArray(dcbB.json.items) && dcbB.json.items.length >= 1);
  assert.equal(dcbB.json.items[0].dcbCode, "02581");
  assert.equal(dcbB.json.items[0].prescriptionType, "notificacao_b");

  // 2. Busca DCB para antimicrobiano e C1
  const dcbAtb = await httpJson("/api/admin/dcb/search?q=amoxicilina", { headers: H });
  assert.equal(dcbAtb.status, 200);
  assert.equal(dcbAtb.json.items[0].prescriptionType, "antimicrobiano");

  const dcbC1 = await httpJson("/api/admin/dcb/search?q=sertralina", { headers: H });
  assert.equal(dcbC1.status, 200);
  assert.equal(dcbC1.json.items[0].prescriptionType, "controle_especial_c1");

  // 3. Criar paciente e salvar prescrição estruturada controlada (Notificação B sem nº -> aviso regulatório + auditoria)
  const pat = await httpJson("/api/admin/patients", {
    method: "POST",
    headers: H,
    body: JSON.stringify({ name: "Paciente Receita Controlada", phone: "11988887766" }),
  });
  assert.equal(pat.status, 201);
  const pid = pat.json.patient.id;

  const noteB = await httpJson(`/api/admin/patients/${pid}/notes`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({
      type: "prescription",
      plan: "Prescrição controlada",
      prescription: [
        {
          medication: "Clonazepam",
          dcbCode: "02581",
          activeIngredient: "Clonazepam",
          concentration: "2 mg",
          pharmaceuticalForm: "Comprimido",
          route: "Oral",
          dosage: "1 comprimido",
          frequency: "à noite",
          duration: "30 dias",
          quantity: "1 caixa (30 cp)",
          continuousUse: true,
          prescriptionType: "notificacao_b",
          anvisaList: "B1 (Port. 344/98)",
          instructions: "Evitar dirigir após uso.",
        },
      ],
    }),
  });
  assert.equal(noteB.status, 201);
  assert.equal(noteB.json.note.prescription.length, 1);
  const rxSaved = noteB.json.note.prescription[0];
  assert.equal(rxSaved.dcbCode, "02581");
  assert.equal(rxSaved.activeIngredient, "Clonazepam");
  assert.equal(rxSaved.concentration, "2 mg");
  assert.equal(rxSaved.pharmaceuticalForm, "Comprimido");
  assert.equal(rxSaved.continuousUse, true);
  assert.equal(rxSaved.prescriptionType, "notificacao_b");
  assert.equal(noteB.json.regulatory.primaryType, "notificacao_b");
  assert.ok(noteB.json.regulatory.missingFields.includes("notificationNumber"), "deve sinalizar falta de nº da Notificação B");

  // 4. Salvar receita C1 completa e selar documento
  const noteC1 = await httpJson(`/api/admin/patients/${pid}/notes`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({
      type: "prescription",
      plan: "Controle Especial C1",
      patientAddress: "Av. Paulista, 1000 - São Paulo/SP",
      prescription: [
        {
          medication: "Cloridrato de sertralina",
          dcbCode: "07921",
          activeIngredient: "Cloridrato de sertralina",
          concentration: "50 mg",
          pharmaceuticalForm: "Comprimido",
          route: "Oral",
          dosage: "1 comprimido",
          frequency: "1x ao dia pela manhã",
          duration: "60 dias",
          quantity: "2 caixas",
          continuousUse: true,
          prescriptionType: "controle_especial_c1",
          anvisaList: "C1 (Port. 344/98)",
        },
      ],
    }),
  });
  assert.equal(noteC1.status, 201);
  assert.equal(noteC1.json.regulatory.primaryType, "controle_especial_c1");
  assert.equal(noteC1.json.regulatory.meta.copies, 2);

  const sealC1 = await httpJson(`/api/admin/patients/${pid}/notes/${noteC1.json.note.id}/documents`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ kind: "receita" }),
  });
  assert.equal(sealC1.status, 201);
  assert.ok(sealC1.json.document.verifyCode.startsWith("PLS-"));
});

test("Bloco 6: endereço estruturado e responsável legal no cadastro, integrados à Receita Controlada; sem CNS, raça/cor e nacionalidade", async () => {
  const H = { "Content-Type": "application/json", Cookie: adminCookie };
  const created = await httpJson("/api/admin/patients", {
    method: "POST",
    headers: H,
    body: JSON.stringify({
      name: "Paciente Cadastro Completo",
      phone: "61966554433",
      email: "Paciente.Exemplo@example.test",
      cpf: "39053344705",
      cns: "898001160660761",
      sex: "F",
      birthDate: "1992-05-14",
      motherName: "Ana Demografica",
      socialName: "Paci Demo",
      raceColor: "03",
      nationality: "010",
      address: {
        cep: "70040-010",
        street: "Rua Exemplo",
        number: "100",
        complement: "Sala 1",
        neighborhood: "Asa Norte",
        city: "Brasília",
        cityIbge: "5300108",
        state: "df",
      },
      emergencyContact: {
        name: "Ana Demografica",
        relationship: "Mãe",
        phone: "61900007777",
        isLegalGuardian: true,
      },
    }),
  });
  assert.equal(created.status, 201, created.text);
  const pid = created.json.patient.id;
  for (const campo of ["cns", "raceColor", "nationality"]) assert.ok(!(campo in created.json.patient), `${campo} saiu com o SUS`);
  assert.equal(created.json.patient.address.cep, "70040010");
  assert.equal(created.json.patient.address.state, "DF");
  assert.ok(!("cityIbge" in created.json.patient.address), "código IBGE do município saiu com o BPA");
  assert.ok(created.json.patient.addressLine.includes("Rua Exemplo, 100"), "addressLine formatado");
  assert.equal(created.json.patient.emergencyContact.isLegalGuardian, true);

  // PATCH deve atualizar e sanitizar valores inválidos
  const patched = await httpJson(`/api/admin/patients/${pid}`, {
    method: "PATCH",
    headers: H,
    body: JSON.stringify({
      address: {
        cep: "70040010",
        street: "Rua Exemplo",
        number: "100",
        neighborhood: "Asa Norte",
        city: "Brasília",
        state: "DF",
      },
    }),
  });
  assert.equal(patched.status, 200, patched.text);
  assert.equal(patched.json.patient.address.city, "Brasília");

  // GET /patients/:id retorna estrutura completa
  const detail = await httpJson(`/api/admin/patients/${pid}`, { headers: H });
  assert.equal(detail.status, 200, detail.text);
  assert.equal(detail.json.patient.emergencyContact.name, "Ana Demografica");

  // Receita Controlada C1 sem body.patientAddress deve herdar endereço do cadastro do paciente
  const C = { "Content-Type": "application/json", Cookie: clinicalCookie, "X-Clinic-Id": clinicA.id };
  const rxNote = await httpJson(`/api/admin/patients/${pid}/notes`, {
    method: "POST",
    headers: C,
    body: JSON.stringify({
      type: "prescription",
      professionalId: clinicalProfessionalId || undefined,
      status: "signed",
      cidCode: "K07.6",
      encounterAt: "2026-06-10T09:15:00-03:00",
      encounterModality: "presencial",
      plan: "Receita C1 herdando endereço do cadastro",
      prescription: [
        {
          medication: "Cloridrato de sertralina",
          dcbCode: "07921",
          activeIngredient: "Cloridrato de sertralina",
          concentration: "50 mg",
          pharmaceuticalForm: "Comprimido",
          route: "Oral",
          dosage: "1 comprimido",
          frequency: "1x ao dia",
          duration: "30 dias",
          quantity: "1 caixa",
          prescriptionType: "controle_especial_c1",
        },
      ],
    }),
  });
  assert.equal(rxNote.status, 201, rxNote.text);
  assert.equal(rxNote.json.regulatory.primaryType, "controle_especial_c1");
  assert.ok(!rxNote.json.regulatory.missingFields.includes("patientAddress"), "endereço do cadastro deve suprir obrigatoriedade C1");
});
