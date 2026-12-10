// Prontuário e documentos: selo, exame crítico, imutabilidade, odontograma, receita.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { bootApp, entrarComoDemo, desligarDemo, criarDona } from "./helpers/app.mjs";

const ctx = await bootApp();
const { db, httpJson } = ctx;
after(() => ctx.close());

let adminCookie = "";
let clinicA = null;
let adminProfessionalId = null;
let ownerCookie = "";

before(async () => {
  ({ adminCookie, clinicA, adminProfessionalId } = await entrarComoDemo(ctx));
  desligarDemo(ctx);
  ownerCookie = await criarDona(ctx, clinicA);
});

test("Fase 3 ICP-Brasil/Selo: gera selo SHA-256 de documento A4 e verifica publicamente sem vazar PII", async () => {
  const H = { "Content-Type": "application/json", Cookie: ownerCookie, "X-Clinic-Id": clinicA.id };
  const pat = db.prepare("SELECT id, name, cpf FROM patients WHERE clinic_id = ? LIMIT 1").get(clinicA.id);
  const noteRes = await httpJson(`/api/admin/patients/${pat.id}/notes`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ plan: "Receita de teste para selo SHA-256" }),
  });
  assert.equal(noteRes.status, 201);
  const seal = await httpJson(`/api/admin/patients/${pat.id}/notes/${noteRes.json.note.id}/documents`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ kind: "receita" }),
  });
  assert.equal(seal.status, 201, JSON.stringify(seal.json));
  assert.match(seal.json.document.verifyCode, /^PLS-[A-Z2-9]{5}-[A-Z2-9]{5}-[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  assert.equal(seal.json.document.sha256.length, 64);
  assert.equal(seal.json.document.icpStatus, "pendente_icp_brasil");

  // Verificação pública sem autenticação e sem vazar nome/CPF do paciente
  const pub = await httpJson(`/api/public/verify-document/${seal.json.document.verifyCode}`);
  assert.equal(pub.status, 200);
  assert.equal(pub.json.valid, true);
  assert.equal(pub.json.kind, "receita");
  assert.ok(!pub.text.includes(pat.name), "Verificação pública não pode vazar nome do paciente");
  if (pat.cpf) assert.ok(!pub.text.includes(pat.cpf), "Verificação pública não pode vazar CPF do paciente");
});

test("Fase 2 Einstein: exame crítico com read-back (oculto à recepção) e trilha de override CDS na prescrição", async () => {
  const H = { "Content-Type": "application/json", Cookie: ownerCookie, "X-Clinic-Id": clinicA.id };
  const patientId = db.prepare("SELECT id FROM patients WHERE clinic_id = ? LIMIT 1").get(clinicA.id).id;

  // 1. Exame crítico + read-back nominal
  const reqExm = await httpJson("/api/admin/exames", {
    method: "POST",
    headers: H,
    body: JSON.stringify({ patientId, name: "Troponina I Ultrassensível" }),
  });
  assert.equal(reqExm.status, 201);
  const examId = reqExm.json.exams[0].id;

  const evalExm = await httpJson(`/api/admin/exames/${examId}/avaliar`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({
      acao: "agendar_retorno",
      resultNote: "Troponina elevada",
      resultValue: "145",
      unit: "ng/L",
      refRange: "< 14 ng/L",
      isCritical: true,
    }),
  });
  assert.equal(evalExm.status, 200);
  assert.equal(evalExm.json.exam.isCritical, true);
  assert.equal(evalExm.json.exam.resultValue, "145");
  assert.equal(evalExm.json.exam.acknowledgedAt, null);

  const ackExm = await httpJson(`/api/admin/exames/${examId}/acknowledge`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ note: "Paciente orientado e encaminhado para protocolo SCA" }),
  });
  assert.equal(ackExm.status, 200);
  assert.ok(ackExm.json.exam.acknowledgedAt);
  assert.ok(ackExm.json.exam.acknowledgedBy);
  const ackAudit = db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'exam.critical_acknowledged'").get().n;
  assert.ok(ackAudit >= 1, "Read-back crítico deve gerar trilha em audit_log");

  // 2. Prescrição com overrideReason grava trilha clinical_note.cds_override
  const rxNote = await httpJson(`/api/admin/patients/${patientId}/notes`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({
      plan: "Prescrição sob monitorização",
      prescription: [
        {
          medication: "Amiodarona 200mg",
          dosage: "1 cp",
          route: "VO",
          frequency: "1x/dia",
          overrideReason: "Benefício supera risco; monitorando ECG/QTc semanalmente",
        },
      ],
    }),
  });
  assert.equal(rxNote.status, 201);
  assert.equal(rxNote.json.note.prescription[0].overrideReason, "Benefício supera risco; monitorando ECG/QTc semanalmente");
  const cdsAudit = db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'clinical_note.cds_override'").get().n;
  assert.ok(cdsAudit >= 1, "Override CDS deve gerar trilha em audit_log");
});

test("Fase 1 P0: imutabilidade + adendo CFM, consentimento triagem backend, sexo/CNPJ e auditoria /fila", async () => {
  const H = { "Content-Type": "application/json", Cookie: ownerCookie, "X-Clinic-Id": clinicA.id };
  const patientId = db.prepare("SELECT id FROM patients WHERE clinic_id = ? LIMIT 1").get(clinicA.id).id;

  // 1. Evolução finalizada é imutável; não é chamada de assinatura digital.
  const created = await httpJson(`/api/admin/patients/${patientId}/notes`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ status: "signed", subjective: "Avaliação inicial", plan: "Conduta inicial" }),
  });
  assert.equal(created.status, 201);
  const signedId = created.json.note.id;
  assert.equal(created.json.note.status, "finalized");
  assert.ok(created.json.note.finalizedAt);
  assert.equal(created.json.note.signedAt, undefined);
  assert.ok(created.json.note.finalizedByUserId);

  const patchSigned = await httpJson(`/api/admin/patients/${patientId}/notes/${signedId}`, {
    method: "PATCH",
    headers: H,
    body: JSON.stringify({ plan: "Tentativa de adulterar" }),
  });
  assert.equal(patchSigned.status, 409);
  assert.equal(patchSigned.json.code, "NOTE_SIGNED_IMMUTABLE");

  const delSigned = await httpJson(`/api/admin/patients/${patientId}/notes/${signedId}`, {
    method: "DELETE",
    headers: H,
  });
  assert.equal(delSigned.status, 409);
  assert.equal(delSigned.json.code, "NOTE_SIGNED_IMMUTABLE");

  // 2. Adendo vinculado funciona e fica registrado como amendment
  const amend = await httpJson(`/api/admin/patients/${patientId}/notes/${signedId}/amendments`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ reason: "Resultado de troponina recebido", content: "Troponina negativa seriada; alta ambulatorial mantida." }),
  });
  assert.equal(amend.status, 201, JSON.stringify(amend.json));
  assert.equal(amend.json.note.parentNoteId, signedId);
  assert.equal(amend.json.note.amendmentReason, "Resultado de troponina recebido");
  assert.equal(amend.json.note.status, "finalized");
  assert.equal(amend.json.note.signedAt, undefined);

  // 3. Rascunho pode ser editado e depois assinado (e então trava)
  const draft = await httpJson(`/api/admin/patients/${patientId}/notes`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ status: "draft", subjective: "Rascunho inicial" }),
  });
  assert.equal(draft.status, 201);
  assert.equal(draft.json.note.status, "draft");
  const finalize = await httpJson(`/api/admin/patients/${patientId}/notes/${draft.json.note.id}`, {
    method: "PATCH",
    headers: H,
    body: JSON.stringify({ subjective: "Rascunho revisado", status: "signed" }),
  });
  assert.equal(finalize.status, 200);
  assert.equal(finalize.json.note.status, "finalized");
  const patchAfterSign = await httpJson(`/api/admin/patients/${patientId}/notes/${draft.json.note.id}`, {
    method: "PATCH",
    headers: H,
    body: JSON.stringify({ subjective: "Nao pode" }),
  });
  assert.equal(patchAfterSign.status, 409);

  // 4. Cadastro paciente salva sex, motherName, socialName (sem CNS: saiu com o SUS)
  const updPat = await httpJson(`/api/admin/patients/${patientId}`, {
    method: "PATCH",
    headers: H,
    body: JSON.stringify({ sex: "F", cns: "700001234567890", motherName: "Maria Silva", socialName: "Ana" }),
  });
  assert.equal(updPat.status, 200);
  assert.equal(updPat.json.patient.sex, "F");
  assert.equal(updPat.json.patient.motherName, "Maria Silva");
  assert.ok(!("cns" in updPat.json.patient), "CNS não é mais guardado nem devolvido");

  // 5. Consentimento na pré-triagem obrigatório no backend
  // CNPJ da unidade é editável e validado no backend.
  const clinicIds = await httpJson("/api/admin/studio/clinic", {
    method: "PATCH", headers: H, body: JSON.stringify({ cnpj: "11.222.333/0001-81" }),
  });
  assert.equal(clinicIds.status, 200, JSON.stringify(clinicIds.json));
  assert.equal(clinicIds.json.clinic.cnpj, "11222333000181");
  const invalidClinicIds = await httpJson("/api/admin/studio/clinic", {
    method: "PATCH", headers: H, body: JSON.stringify({ cnpj: "11222333000180" }),
  });
  assert.equal(invalidClinicIds.status, 400);
  assert.equal(invalidClinicIds.json.code, "INVALID_CNPJ");
  assert.equal(db.prepare("SELECT cnpj FROM clinics WHERE id = ?").get(clinicA.id).cnpj, "11222333000181");

  const apptRow = db.prepare("SELECT triage_token FROM appointments WHERE clinic_id = ? AND triage_token != '' AND starts_at >= ? ORDER BY starts_at LIMIT 1").get(clinicA.id, new Date().toISOString());
  if (apptRow?.triage_token) {
    const noConsent = await httpJson(`/api/public/triage/${apptRow.triage_token}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chiefComplaint: "Dor no peito", consentLgpd: false }),
    });
    assert.equal(noConsent.status, 400);
    assert.equal(noConsent.json.code, "CONSENT_REQUIRED");
  }

  // 6. Auditoria cobre leitura de /fila
  const beforeAudit = db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'admin.read_patient' AND path LIKE '%fila%'").get().n;
  const filaRes = await httpJson("/api/admin/fila", { headers: H });
  assert.equal(filaRes.status, 200);
  const afterAudit = db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'admin.read_patient' AND path LIKE '%fila%'").get().n;
  assert.ok(afterAudit > beforeAudit, "GET /api/admin/fila deve registrar auditoria");
});

test("Odontograma e especialidade: evolução guarda dentes e faces; profissional só aceita especialidade do CFO e CRO válido", async () => {
  const H = { "Content-Type": "application/json", Cookie: ownerCookie, "X-Clinic-Id": clinicA.id };
  const patientId = db.prepare("SELECT id FROM patients WHERE clinic_id = ? LIMIT 1").get(clinicA.id).id;
  const rOd = await httpJson(`/api/admin/patients/${patientId}/notes`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({
      subjective: "Sensibilidade ao frio",
      specialtyData: { dentition: "permanente", teeth: { "16": { status: "carie", faces: ["O", "M"], procedure: "Restauração resina" } } },
    }),
  });
  assert.equal(rOd.status, 201, JSON.stringify(rOd.json));
  assert.equal(rOd.json.note.specialtyData.teeth["16"].status, "carie");
  assert.deepEqual(rOd.json.note.specialtyData.teeth["16"].faces, ["O", "M"]);
  assert.ok(!("specialtyKey" in rOd.json.note), "toda evolução é odontológica: não há mais especialidade por evolução");

  // Criança: dentição decídua.
  const rKid = await httpJson(`/api/admin/patients/${patientId}/notes`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ specialtyData: { dentition: "decidua", teeth: { "55": { status: "restaurado", faces: ["O"] } } } }),
  });
  assert.equal(rKid.status, 201, JSON.stringify(rKid.json));
  assert.equal(rKid.json.note.specialtyData.dentition, "decidua");

  // Especialidade (lista do CFO) e inscrição no CRO do profissional: só valor válido entra.
  const prof = db.prepare("SELECT id FROM professionals WHERE clinic_id = ? AND active = 1 ORDER BY created_at LIMIT 1").get(clinicA.id);
  const dadosPath = `/api/admin/profissionais/${prof.id}/dados`;
  for (const [body, code] of [
    [{ specialtyKey: "cardiologia" }, "INVALID_SPECIALTY"],
    [{ specialtyKey: "fisioterapia" }, "INVALID_SPECIALTY"],
    [{ councilUf: "XX" }, "INVALID_UF"],
    [{ councilNumber: "12 34<script>" }, "INVALID_COUNCIL_NUMBER"],
  ]) {
    const r = await httpJson(dadosPath, { method: "PUT", headers: H, body: JSON.stringify(body) });
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.json.code, code);
  }
  const ok = await httpJson(dadosPath, { method: "PUT", headers: H, body: JSON.stringify({ specialtyKey: "ortodontia", councilUf: "df", councilNumber: "12345" }) });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.professional.specialtyKey, "ortodontia");
  assert.equal(ok.json.professional.registry, "CRO-DF 12345");
});

test("Prontuario: evolucao guarda a receita (campo drug do painel) e não guarda mais mapa do corpo", async () => {
  const H = { "Content-Type": "application/json", Cookie: ownerCookie, "X-Clinic-Id": clinicA.id };
  const patientId = db.prepare("SELECT id FROM patients WHERE clinic_id = ? LIMIT 1").get(clinicA.id).id;
  const r = await httpJson(`/api/admin/patients/${patientId}/notes`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({
      subjective: "Dor após extração do 38",
      prescription: [{ medication: "Dipirona 500mg", dosage: "1 cp", instructions: "6/6h se dor" }, { drug: "Compressa fria" }],
      bodyMarks: [{ region: "joelho_d", label: "Joelho direito", view: "front", kind: "dor", intensity: 5 }],
    }),
  });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  const note = r.json.note || r.json;
  assert.deepEqual(note.prescription.map((p) => p.medication), ["Dipirona 500mg", "Compressa fria"], "Receita nao perde itens");
  assert.ok(!("bodyMarks" in note), "mapa do corpo saiu do prontuário");
});
