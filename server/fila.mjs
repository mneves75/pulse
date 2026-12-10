/*
 * Atendimento do dia:
 * - Fila do dia em cima das consultas (aguardando -> chamado -> em atendimento -> atendido / nao aguardou).
 * - Desfecho do atendimento vira tarefa da recepcao (agendar retorno, cobrar, encaminhamento).
 * - Exames: pedido pelo profissional, recepcao registra a chegada, profissional avalia e deixa
 *   um recado para a recepcao; a recepcao ve a situacao e o recado, nunca o resultado.
 */
import crypto from "node:crypto";
import express from "express";
import { ESPECIALIDADE_PADRAO, especialidadeOdonto } from "./especialidades-odonto.mjs";
import fs from "node:fs";
import path from "node:path";
import {
  ACCESSES,
  enforcePatientScope,
  getActiveBreakGlass,
  hasAccess,
  hasClinicalAccess,
  isRestrictedToOwnProfessional,
  parseAccesses,
  professionalCanAccessPatient,
} from "./auth.mjs";
import { hashPassword, makeId, normalizePhoneDigits, safeJsonParse } from "./db.mjs";
import { audit, hasNonStringField, isPlainObject } from "./security.mjs";
import { generatePixQr, makePixTxid } from "./pix.mjs";
import { addDaysToDateStr, getSaoPauloTodayDateStr, toSaoPauloIso } from "./routes-public.mjs";
import { transition, withImmediateTx } from "./estados.mjs";

const EXAM_STATUSES = ["pedido", "chegou", "avaliado", "entregue"];
const TASK_KINDS = new Set(["agendar_retorno", "cobrar", "encaminhamento", "exame_entregar", "exame_retorno"]);
const ALLOWED_FILE = {
  "application/pdf": ".pdf",
  "image/jpeg": ".jpg",
  "image/png": ".png",
};
const MAX_FILE_BYTES = 8 * 1024 * 1024;

/** O conteudo bate com o tipo declarado? (um "PDF" que e HTML nao entra). */
function fileLooksRight(mime, buf) {
  return (
    (mime === "application/pdf" && buf.subarray(0, 4).toString() === "%PDF") ||
    (mime === "image/png" && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) ||
    (mime === "image/jpeg" && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)
  );
}

/** Arquivo de paciente servido sem poder rodar nada: caixa de areia e sem adivinhar tipo. */
function sendPatientFile(res, fp, mime, name) {
  res.setHeader("Content-Type", mime || "application/octet-stream");
  res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(name || "arquivo")}"`);
  res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, no-store");
  return res.sendFile(path.basename(fp), { root: path.dirname(fp), dotfiles: "deny" });
}

/** Campos que so a equipe clinica (e a gestao) enxerga. */
const CLINICAL_KEYS = new Set([
  "allergies",
  "medications",
  "bloodType",
  "chiefComplaint",
  "triage",
  "clinicalNotes",
  "specialtyData",
  "structuredAllergies",
  "structuredMedications",
  "resultNote",
]);
export const CLINICAL_PATIENT_BODY_FIELDS = [
  "allergies",
  "medications",
  "bloodType",
  "chiefComplaint",
  "notes",
  "triage",
];

function redactDeep(value, depth = 0) {
  if (depth > 6 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    for (const v of value) redactDeep(v, depth + 1);
    return value;
  }
  for (const key of Object.keys(value)) {
    if (CLINICAL_KEYS.has(key)) {
      const v = value[key];
      value[key] = Array.isArray(v) ? [] : v && typeof v === "object" ? {} : v === null || v === undefined ? v : "";
    } else {
      redactDeep(value[key], depth + 1);
    }
  }
  return value;
}

/**
 * Montado antes dos roteadores de /api/admin: quando a resposta sai, se quem pediu nao tem acesso
 * clinico, os campos clinicos sao esvaziados (ficha, agenda, listas). Defesa unica, em um lugar so.
 */
export function createClinicalRedactor() {
  // Vale para toda resposta (ler, salvar, criar): a recepção nunca recebe dado clínico, nem de volta de um PATCH.
  return function clinicalRedactor(req, res, next) {
    const original = res.json.bind(res);
    res.json = (body) => {
      if (req.clinicAccesses && !hasClinicalAccess(req) && body && typeof body === "object") {
        redactDeep(body);
        if (body.patient && typeof body.patient === "object") {
          body.patient.notes = "";
          body.redacted = true;
        }
      }
      return original(body);
    };
    return next();
  };
}

function nowIso() {
  return new Date().toISOString();
}

function cleanText(v, max = 240) {
  return String(v ?? "").trim().slice(0, max);
}

function formatFila(row, req) {
  const clinical = hasClinicalAccess(req);
  const money = hasAccess(req, "recepcao");
  const desfecho = safeJsonParse(row.desfecho_json, {});
  return {
    id: row.id,
    time: String(row.starts_at || "").slice(11, 16),
    startsAt: row.starts_at,
    status: row.status,
    channel: row.channel || "",
    arrivedAt: row.checked_in_at || null,
    calledAt: row.called_at || null,
    calledRoom: row.called_room || "",
    startedAt: row.started_at || null,
    finishedAt: row.finished_at || null,
    patient: row.patient_id ? { id: row.patient_id, name: row.patient_name || "", phone: row.patient_phone || "" } : null,
    professional: { id: row.professional_id, name: row.professional_name || "", room: row.professional_room || "" },
    service: row.service_name || row.title || "Consulta",
    chiefComplaint: clinical ? row.chief_complaint || "" : "",
    allergies: clinical ? row.patient_allergies || "" : "",
    triageDone: Boolean(row.triage_completed_at),
    priceCents: money ? row.price_cents : null,
    depositCents: money ? row.deposit_cents : null,
    depositStatus: money ? row.deposit_status : null,
    /** Quanto já entrou por este atendimento (sinal + o que a recepção recebeu). */
    paidCents: money ? Number(row.paid_cents || 0) : null,
    desfecho: desfecho.tipo ? { tipo: desfecho.tipo, retornoDias: desfecho.retornoDias || null } : null,
  };
}

const FILA_SELECT = `
  SELECT a.*, p.name AS patient_name, p.phone AS patient_phone, p.allergies AS patient_allergies,
         pr.name AS professional_name, pr.room_name AS professional_room, s.name AS service_name,
         (SELECT COALESCE(SUM(t.amount_cents), 0) FROM transactions t
           WHERE t.appointment_id = a.id AND t.type = 'income' AND t.status = 'paid') AS paid_cents
  FROM appointments a
  LEFT JOIN patients p ON p.id = a.patient_id
  LEFT JOIN professionals pr ON pr.id = a.professional_id
  LEFT JOIN services s ON s.id = a.service_id
`;

function formatTask(t) {
  return {
    id: t.id,
    kind: t.kind,
    title: t.title,
    detail: t.detail,
    dueDate: t.due_date || null,
    patient: t.patient_id ? { id: t.patient_id, name: t.patient_name || "", phone: t.patient_phone || "" } : null,
    appointmentId: t.appointment_id || null,
    examId: t.exam_id || null,
    amountCents: t.amount_cents || 0,
    createdAt: t.created_at,
    doneAt: t.done_at || null,
    doneBy: t.done_by || "",
  };
}

function formatExam(e, req) {
  const clinical = hasClinicalAccess(req);
  return {
    id: e.id,
    patient: { id: e.patient_id, name: e.patient_name || "" },
    name: e.name,
    status: e.status,
    requestedBy: e.requested_by || "",
    requestedAt: e.requested_at,
    arrivedAt: e.arrived_at || null,
    evaluatedAt: e.evaluated_at || null,
    deliveredAt: e.delivered_at || null,
    hasFile: Boolean(e.file_name),
    fileName: clinical ? e.file_name || "" : "",
    resultNote: clinical ? e.result_note || "" : "",
    resultValue: clinical ? e.result_value || "" : "",
    unit: clinical ? e.unit || "" : "",
    refRange: clinical ? e.ref_range || "" : "",
    isCritical: clinical ? Boolean(e.is_critical) : false,
    acknowledgedBy: clinical ? e.acknowledged_by || "" : "",
    acknowledgedAt: clinical ? e.acknowledged_at || null : null,
    ackNote: clinical ? e.ack_note || "" : "",
    recado: e.recado || "",
    acao: e.acao || "",
  };
}

/** Código secreto da TV da recepção: sem ele, /tv/<clínica> não mostra a fila (nome e horário são dado pessoal). */
export function tvChaveDe(db, clinicId) {
  const row = db.prepare("SELECT tv_token FROM clinics WHERE id = ?").get(clinicId);
  if (!row) return null;
  if (row.tv_token) return row.tv_token;
  const k = crypto.randomBytes(12).toString("base64url");
  db.prepare("UPDATE clinics SET tv_token = ? WHERE id = ? AND (tv_token IS NULL OR tv_token = '')").run(k, clinicId);
  return db.prepare("SELECT tv_token FROM clinics WHERE id = ?").get(clinicId).tv_token;
}

export function ensureFilaTables(db) {
  if (!db.prepare("PRAGMA table_info(clinics)").all().some((c) => c.name === "tv_token")) {
    db.exec("ALTER TABLE clinics ADD COLUMN tv_token TEXT DEFAULT NULL");
  }
  // Paciente arquivado (pediu para sair): some das listas, o prontuário fica guardado.
  if (!db.prepare("PRAGMA table_info(patients)").all().some((c) => c.name === "archived_at")) {
    db.exec("ALTER TABLE patients ADD COLUMN archived_at TEXT DEFAULT NULL");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS recepcao_tarefas (
      id TEXT PRIMARY KEY,
      clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      patient_id TEXT DEFAULT NULL REFERENCES patients(id) ON DELETE SET NULL,
      appointment_id TEXT DEFAULT NULL REFERENCES appointments(id) ON DELETE SET NULL,
      exam_id TEXT DEFAULT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      due_date TEXT DEFAULT NULL,
      amount_cents INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      done_at TEXT DEFAULT NULL,
      done_by TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_tarefas_open ON recepcao_tarefas(clinic_id, done_at);
    CREATE TABLE IF NOT EXISTS exames (
      id TEXT PRIMARY KEY,
      clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      appointment_id TEXT DEFAULT NULL REFERENCES appointments(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pedido',
      requested_by TEXT NOT NULL DEFAULT '',
      requested_at TEXT NOT NULL,
      arrived_at TEXT DEFAULT NULL,
      evaluated_at TEXT DEFAULT NULL,
      delivered_at TEXT DEFAULT NULL,
      file_name TEXT NOT NULL DEFAULT '',
      file_path TEXT NOT NULL DEFAULT '',
      file_mime TEXT NOT NULL DEFAULT '',
      result_note TEXT NOT NULL DEFAULT '',
      recado TEXT NOT NULL DEFAULT '',
      acao TEXT NOT NULL DEFAULT ''
    );
  `);
  const addExmCol = (col, def) => {
    try { db.exec("ALTER TABLE exames ADD COLUMN " + col + " " + def); } catch {}
  };
  addExmCol("result_value", "TEXT NOT NULL DEFAULT ''");
  addExmCol("unit", "TEXT NOT NULL DEFAULT ''");
  addExmCol("ref_range", "TEXT NOT NULL DEFAULT ''");
  addExmCol("is_critical", "INTEGER NOT NULL DEFAULT 0");
  addExmCol("acknowledged_by", "TEXT NOT NULL DEFAULT ''");
  addExmCol("acknowledged_at", "TEXT DEFAULT NULL");
  addExmCol("ack_note", "TEXT NOT NULL DEFAULT ''");
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_exames_patient ON exames(clinic_id, patient_id);
    CREATE TABLE IF NOT EXISTS anexos (
      id TEXT PRIMARY KEY,
      clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      appointment_id TEXT DEFAULT NULL REFERENCES appointments(id) ON DELETE SET NULL,
      title TEXT NOT NULL DEFAULT '',
      file_name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      file_mime TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      created_by_user TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_anexos_patient ON anexos(clinic_id, patient_id);
  `);
}

export function createFilaRouter(db, { requireAuth, activeClinic, examesDir, ai = null }) {
  ensureFilaTables(db);
  const router = express.Router();
  router.use(requireAuth, activeClinic);

  const deny = (res, msg = "Seu acesso nesta clínica não inclui esta ação.") =>
    res.status(403).json({ error: msg, code: "ROLE_FORBIDDEN" });
  const who = (req) => req.user?.name || req.user?.email || "equipe";

  const enforceQueueApptScope = (req, res, appt) => {
    if (!isRestrictedToOwnProfessional(req)) return true;
    if (appt.professional_id && appt.professional_id === req.professionalId) return true;
    if (appt.patient_id) return enforcePatientScope(db, req, res, appt.patient_id);
    res.status(403).json({
      error: "Paciente fora da sua carteira profissional. Utilize o acesso emergencial (break-glass) com justificativa auditada se necessário.",
      code: "PROFESSIONAL_SCOPE_RESTRICTED",
      breakGlassAvailable: false,
    });
    return false;
  };

  function getAppt(req) {
    return db.prepare("SELECT * FROM appointments WHERE id = ? AND clinic_id = ? AND kind != 'block' LIMIT 1").get(req.params.id, req.clinic.id);
  }

  function filaRow(id) {
    return db.prepare(`${FILA_SELECT} WHERE a.id = ?`).get(id);
  }

  function addTask(clinicId, t) {
    const id = makeId("tsk");
    db.prepare(`
      INSERT INTO recepcao_tarefas (id, clinic_id, patient_id, appointment_id, exam_id, kind, title, detail, due_date, amount_cents, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, clinicId, t.patientId || null, t.appointmentId || null, t.examId || null, t.kind, cleanText(t.title, 160), cleanText(t.detail, 600), t.dueDate || null, Math.max(0, Math.round(t.amountCents || 0)), t.by || "", nowIso());
    return id;
  }

  // ------------------------------------------------------------------ Fila do dia

  router.get("/fila", (req, res) => {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || "")) ? String(req.query.date) : getSaoPauloTodayDateStr();
    let rows = db
      .prepare(`${FILA_SELECT} WHERE a.clinic_id = ? AND a.kind != 'block' AND a.status != 'cancelled' AND substr(a.starts_at, 1, 10) = ? ORDER BY a.starts_at ASC`)
      .all(req.clinic.id, date);
    if (isRestrictedToOwnProfessional(req)) {
      rows = rows.filter(
        (r) =>
          r.professional_id === req.professionalId ||
          (r.patient_id &&
            (professionalCanAccessPatient(db, req.clinic.id, req.professionalId, r.patient_id) ||
              getActiveBreakGlass(db, req.clinic.id, req.user?.id, r.patient_id))),
      );
    }
    if (req.query.mine === "1" && req.professionalId) rows = rows.filter((r) => r.professional_id === req.professionalId);
    const items = rows.map((r) => formatFila(r, req));
    // Quem esta na clinica vem primeiro, por ordem de chegada.
    const live = new Set(["waiting", "called", "in_progress"]);
    items.sort((a, b) => {
      const la = live.has(a.status) ? 0 : 1;
      const lb = live.has(b.status) ? 0 : 1;
      if (la !== lb) return la - lb;
      return String(a.arrivedAt || a.startsAt).localeCompare(String(b.arrivedAt || b.startsAt));
    });
    return res.json({
      date,
      items,
      me: { accesses: [...req.clinicAccesses], professionalId: req.professionalId },
    });
  });

  /** Recepcao coloca na fila quem chegou sem hora marcada (demanda espontanea). */
  router.post("/fila", (req, res) => {
    if (!hasAccess(req, "recepcao")) return deny(res);
    const body = req.body || {};
    const prof = db.prepare("SELECT * FROM professionals WHERE id = ? AND clinic_id = ? LIMIT 1").get(String(body.professionalId || ""), req.clinic.id);
    if (!prof) return res.status(400).json({ error: "Escolha o profissional.", code: "INVALID_PROFESSIONAL" });

    let patientId = null;
    if (body.patientId) {
      const p = db.prepare("SELECT id FROM patients WHERE id = ? AND clinic_id = ?").get(String(body.patientId), req.clinic.id);
      if (!p) return res.status(404).json({ error: "Paciente não encontrado.", code: "NOT_FOUND" });
      patientId = p.id;
    } else {
      const name = cleanText(body.name, 140);
      const phone = normalizePhoneDigits(body.phone || "");
      if (name.length < 2) return res.status(400).json({ error: "Informe o nome do paciente.", code: "INVALID_NAME" });
      if (phone.length < 10) return res.status(400).json({ error: "Informe o telefone com DDD.", code: "INVALID_PHONE" });
      const existing = db
        .prepare("SELECT id FROM patients WHERE clinic_id = ? AND phone = ? AND source != 'public_booking' AND archived_at IS NULL ORDER BY created_at ASC LIMIT 1")
        .get(req.clinic.id, phone);
      if (existing) patientId = existing.id;
      else {
        patientId = makeId("pat");
        const ts = nowIso();
        db.prepare(`
          INSERT INTO patients (id, clinic_id, name, phone, stage, source, created_at, updated_at)
          VALUES (?, ?, ?, ?, 'confirmado', 'recepcao', ?, ?)
        `).run(patientId, req.clinic.id, name, phone, ts, ts);
      }
    }

    const service = body.serviceId
      ? db.prepare("SELECT * FROM services WHERE id = ? AND clinic_id = ? LIMIT 1").get(String(body.serviceId), req.clinic.id)
      : null;
    const now = new Date();
    const duration = service?.duration_min || 30;
    const id = makeId("apt");
    const ts = nowIso();
    db.prepare(`
      INSERT INTO appointments (id, clinic_id, patient_id, professional_id, service_id, kind, title, starts_at, ends_at, duration_min,
        status, price_cents, deposit_cents, deposit_status, checked_in_at, confirmed_at, channel, chief_complaint, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'consultation', ?, ?, ?, ?, 'waiting', ?, 0, 'waived', ?, ?, 'demanda', ?, ?, ?)
    `).run(
      id,
      req.clinic.id,
      patientId,
      prof.id,
      service?.id || null,
      service?.name || "Demanda espontânea",
      toSaoPauloIso(now),
      toSaoPauloIso(new Date(now.getTime() + duration * 60000)),
      duration,
      service?.price_cents || 0,
      ts,
      ts,
      cleanText(body.queixa, 600),
      ts,
      ts,
    );
    return res.status(201).json({ item: formatFila(filaRow(id), req) });
  });

  router.post("/fila/:id/nao-aguardou", (req, res) => {
    if (!hasAccess(req, "recepcao")) return deny(res);
    const ts = nowIso();
    const resTx = withImmediateTx(db, () => {
      const a = getAppt(req);
      if (!a) return { notFound: true };
      if (!["waiting", "called"].includes(a.status)) {
        return { invalidWait: true };
      }
      const nextStatus = transition("appointment", a.status, "no_show");
      db.prepare("UPDATE appointments SET status = ?, desfecho_json = ?, updated_at = ? WHERE id = ?").run(
        nextStatus,
        JSON.stringify({ tipo: "nao_aguardou", por: who(req) }),
        ts,
        a.id,
      );
      return { id: a.id };
    });
    if (resTx.notFound) return res.status(404).json({ error: "Atendimento não encontrado.", code: "NOT_FOUND" });
    if (resTx.invalidWait) return res.status(409).json({ error: "Só quem está aguardando pode sair da fila.", code: "INVALID_STATE" });
    return res.json({ item: formatFila(filaRow(resTx.id), req) });
  });

  // ------------------------------------------------------------------ IA do dentista (id interno "medico")
  /** Quem pode usar o assistente nesta clínica (a gestão decide em IA da clínica). Recepção nunca. */
  function podeUsarIa(req) {
    if (!ai) return false;
    const p = ai.getSettings(req.clinic.id).permissoes.medico;
    if (!p.ativo) return false;
    const a = req.clinicAccesses || new Set();
    return (p.profissional && (a.has("profissional") || a.has("gestao"))) || (p.enfermagem && a.has("enfermagem"));
  }

  router.get("/fila/ia-medico", (req, res) => {
    const configurada = Boolean(ai?.getProviderModel(req.clinic.id));
    const p = ai ? ai.getSettings(req.clinic.id).permissoes.medico : null;
    res.json({ podeUsar: podeUsarIa(req) && configurada, configurada, dadosDaConsulta: Boolean(p?.dadosDaConsulta), modelo: ai ? ai.getSettings(req.clinic.id).modelos.medico || ai.getProviderModel(req.clinic.id) : "" });
  });

  router.post("/fila/:id/ia", async (req, res) => {
    if (!podeUsarIa(req)) return deny(res, "O assistente de IA não está liberado para o seu acesso.");
    const a = getAppt(req);
    if (!a) return res.status(404).json({ error: "Atendimento não encontrado.", code: "NOT_FOUND" });
    if (a.patient_id && !enforcePatientScope(db, req, res, a.patient_id)) return;
    const perm = ai.getSettings(req.clinic.id).permissoes.medico;
    let contexto = "";
    if (perm.dadosDaConsulta && req.body?.incluirConsulta !== false) {
      // Sem nome, CPF, telefone ou endereço: só o que ajuda a pensar o caso.
      const p = a.patient_id ? db.prepare("SELECT birth_date, allergies, medications, blood_type FROM patients WHERE id = ? AND clinic_id = ?").get(a.patient_id, req.clinic.id) : null;
      const idade = p?.birth_date ? Math.floor((Date.now() - new Date(p.birth_date).getTime()) / (365.25 * 864e5)) : null;
      const soap = req.body?.soap || {};
      const linhas = [
        idade !== null && Number.isFinite(idade) ? `Idade: ${idade} anos` : "",
        a.chief_complaint ? `Queixa: ${cleanText(a.chief_complaint, 600)}` : "",
        `Alergias: ${cleanText(p?.allergies, 300) || "nenhuma registrada"}`,
        p?.medications ? `Remédios em uso: ${cleanText(p.medications, 400)}` : "",
        p?.blood_type ? `Tipo sanguíneo: ${p.blood_type}` : "",
        soap.subjective ? `S (rascunho): ${cleanText(soap.subjective, 2000)}` : "",
        soap.objective ? `O (rascunho): ${cleanText(soap.objective, 2000)}` : "",
        soap.assessment ? `A (rascunho): ${cleanText(soap.assessment, 2000)}` : "",
        soap.plan ? `P (rascunho): ${cleanText(soap.plan, 2000)}` : "",
      ].filter(Boolean);
      contexto = linhas.join("\n");
    }
    const out = await ai.assistenteMedico(req.clinic.id, { contexto, messages: Array.isArray(req.body?.messages) ? req.body.messages : [], who: who(req) });
    if (!out.ok) return res.status(out.noKey ? 409 : out.limite ? 429 : 502).json({ error: out.error, code: out.noKey ? "AI_NOT_CONFIGURED" : out.limite ? "AI_LIMIT" : "AI_ERROR" });
    return res.json({ text: out.text, enviouDados: Boolean(contexto) });
  });

  router.post("/fila/:id/chamar", (req, res) => {
    if (!hasAccess(req, "enfermagem", "profissional")) return deny(res);
    const appt = getAppt(req);
    if (!appt) return res.status(404).json({ error: "Atendimento não encontrado.", code: "NOT_FOUND" });
    if (!enforceQueueApptScope(req, res, appt)) return;
    const ts = nowIso();
    const resTx = withImmediateTx(db, () => {
      const a = getAppt(req);
      if (!a) return { notFound: true };
      const nextStatus = transition("appointment", a.status, "call", {
        message: "Este paciente não está aguardando.",
        code: "INVALID_STATE",
      });
      const prof = db.prepare("SELECT room_name FROM professionals WHERE id = ?").get(a.professional_id);
      const room = cleanText(req.body?.room || prof?.room_name || "Consultório", 80);
      db.prepare("UPDATE appointments SET status = ?, called_at = ?, called_room = ?, checked_in_at = COALESCE(checked_in_at, ?), updated_at = ? WHERE id = ?").run(
        nextStatus,
        ts,
        room,
        ts,
        ts,
        a.id,
      );
      return { id: a.id };
    });
    if (resTx.notFound) return res.status(404).json({ error: "Atendimento não encontrado.", code: "NOT_FOUND" });
    return res.json({ item: formatFila(filaRow(resTx.id), req) });
  });

  router.post("/fila/:id/iniciar", (req, res) => {
    if (!hasAccess(req, "enfermagem", "profissional")) return deny(res);
    const appt = getAppt(req);
    if (!appt) return res.status(404).json({ error: "Atendimento não encontrado.", code: "NOT_FOUND" });
    if (!enforceQueueApptScope(req, res, appt)) return;
    const ts = nowIso();
    const resTx = withImmediateTx(db, () => {
      const a = getAppt(req);
      if (!a) return { notFound: true };
      const nextStatus = transition("appointment", a.status, "start", {
        message: "Este atendimento já foi encerrado ou já está em andamento.",
        code: "INVALID_STATE",
      });
      db.prepare("UPDATE appointments SET status = ?, started_at = COALESCE(started_at, ?), checked_in_at = COALESCE(checked_in_at, ?), updated_at = ? WHERE id = ?").run(
        nextStatus,
        ts,
        ts,
        ts,
        a.id,
      );
      return { id: a.id };
    });
    if (resTx.notFound) return res.status(404).json({ error: "Atendimento não encontrado.", code: "NOT_FOUND" });
    return res.json({ item: formatFila(filaRow(resTx.id), req) });
  });

  /** Desfecho: o profissional encerra e a recepcao recebe as tarefas. */
  router.post("/fila/:id/finalizar", (req, res) => {
    if (!hasAccess(req, "profissional", "enfermagem")) return deny(res);
    const appt = getAppt(req);
    if (!appt) return res.status(404).json({ error: "Atendimento não encontrado.", code: "NOT_FOUND" });
    if (!enforceQueueApptScope(req, res, appt)) return;
    const body = req.body || {};
    const tipo = ["liberar", "retorno", "encaminhar"].includes(body.tipo) ? body.tipo : "liberar";
    const retornoDias = tipo === "retorno" ? Math.max(1, Math.min(365, Math.round(Number(body.retornoDias) || 30))) : null;
    const encaminhamento = tipo === "encaminhar" ? cleanText(body.encaminhamento, 200) : "";
    if (tipo === "encaminhar" && !encaminhamento) return res.status(400).json({ error: "Para onde o paciente vai ser encaminhado?", code: "MISSING_REFERRAL" });
    const recado = cleanText(body.recado, 400);
    const ts = nowIso();
    const desfecho = { tipo, retornoDias, encaminhamento, recado, por: who(req), em: ts };

    const resTx = withImmediateTx(db, () => {
      const a = getAppt(req);
      if (!a) return { notFound: true };
      const nextStatus = transition("appointment", a.status, "complete", {
        message: "Este atendimento já foi encerrado.",
        code: "INVALID_STATE",
      });
      db.prepare("UPDATE appointments SET status = ?, finished_at = ?, started_at = COALESCE(started_at, ?), desfecho_json = ?, updated_at = ? WHERE id = ?").run(
        nextStatus,
        ts,
        ts,
        JSON.stringify(desfecho),
        ts,
        a.id,
      );
      if (a.patient_id) db.prepare("UPDATE patients SET last_visit_at = ?, updated_at = ? WHERE id = ?").run(ts, ts, a.patient_id);

      const base = { patientId: a.patient_id, appointmentId: a.id, by: who(req) };
      const today = getSaoPauloTodayDateStr();
      if (tipo === "retorno") {
        addTask(req.clinic.id, { ...base, kind: "agendar_retorno", title: `Agendar retorno em ${retornoDias} dias`, detail: recado, dueDate: addDaysToDateStr(today, retornoDias) });
      }
      if (tipo === "encaminhar") {
        addTask(req.clinic.id, { ...base, kind: "encaminhamento", title: `Encaminhamento: ${encaminhamento}`, detail: recado, dueDate: today });
      }
      const paid = db.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS v FROM transactions WHERE appointment_id = ? AND type = 'income' AND status = 'paid'").get(a.id).v;
      const depositPaid = a.deposit_status === "paid" ? a.deposit_cents : 0;
      const due = Math.max(0, (a.price_cents || 0) - paid - depositPaid);
      if (due > 0 && body.cobrar !== false) {
        addTask(req.clinic.id, { ...base, kind: "cobrar", title: "Receber pela consulta", detail: tipo === "liberar" ? recado : "", dueDate: today, amountCents: due });
      }
      if (tipo === "liberar" && recado && due === 0) {
        addTask(req.clinic.id, { ...base, kind: "encaminhamento", title: "Recado do profissional", detail: recado, dueDate: today });
      }
      return { id: a.id };
    });
    if (resTx.notFound) return res.status(404).json({ error: "Atendimento não encontrado.", code: "NOT_FOUND" });
    return res.json({ item: formatFila(filaRow(resTx.id), req) });
  });

  const METODOS = ["pix", "dinheiro", "cartao_credito", "cartao_debito"];

  /**
   * Recepcao gera o Pix da consulta na hora (QR + copia e cola com a chave da clinica).
   * Fica pendente ate a recepcao confirmar que caiu; gerar de novo com o mesmo valor reaproveita o mesmo.
   */
  router.post("/fila/:id/pix", async (req, res, next) => {
    try {
      if (!hasAccess(req, "recepcao")) return deny(res);
      const a = getAppt(req);
      if (!a) return res.status(404).json({ error: "Atendimento não encontrado.", code: "NOT_FOUND" });
      if (["cancelled", "no_show", "blocked"].includes(a.status)) {
        transition("appointment", a.status, "confirm", {
          message: "Não é possível gerar cobrança Pix para atendimento cancelado ou com falta.",
        });
      }
      const amount = Math.round(Number(req.body?.amountCents));
      if (!Number.isFinite(amount) || amount < 100 || amount > 10_000_000) return res.status(400).json({ error: "Valor inválido (mínimo R$ 1,00).", code: "INVALID_AMOUNT" });
      const clinic = db.prepare("SELECT * FROM clinics WHERE id = ?").get(req.clinic.id);
      if (!String(clinic?.pix_key || "").trim()) {
        return res.status(400).json({ error: "A clínica ainda não tem chave Pix. Peça para a gestão cadastrar no Estúdio do Site.", code: "PIX_KEY_MISSING" });
      }
      const patient = a.patient_id ? db.prepare("SELECT name FROM patients WHERE id = ?").get(a.patient_id) : null;
      const description = `Consulta${patient ? ` · ${patient.name}` : ""}`;
      const existingTx = db
        .prepare("SELECT * FROM transactions WHERE clinic_id = ? AND appointment_id = ? AND type = 'income' AND method = 'pix' AND status = 'pending' AND category = 'consulta' AND amount_cents = ? ORDER BY created_at DESC LIMIT 1")
        .get(req.clinic.id, a.id, amount);
      const qrOpts = {
        key: clinic.pix_key,
        keyType: clinic.pix_key_type,
        merchantName: clinic.pix_merchant_name || clinic.name,
        merchantCity: clinic.pix_merchant_city || clinic.city || "SAO PAULO",
        amountCents: amount,
        description: description.slice(0, 40),
      };
      const pix = await generatePixQr({ ...qrOpts, txid: existingTx?.pix_txid || makePixTxid("CNS") });

      const finalTx = withImmediateTx(db, () => {
        const freshAppt = getAppt(req);
        if (!freshAppt) return { notFound: true };
        if (["cancelled", "no_show", "blocked"].includes(freshAppt.status)) {
          transition("appointment", freshAppt.status, "confirm", {
            message: "Não é possível gerar cobrança Pix para atendimento cancelado ou com falta.",
          });
        }
        const tx = db
          .prepare("SELECT * FROM transactions WHERE clinic_id = ? AND appointment_id = ? AND type = 'income' AND method = 'pix' AND status = 'pending' AND category = 'consulta' AND amount_cents = ? ORDER BY created_at DESC LIMIT 1")
          .get(req.clinic.id, freshAppt.id, amount);
        if (tx) {
          return { id: tx.id, payload: tx.pix_payload || pix.payload };
        }
        const id = makeId("tx");
        db.prepare(`
          INSERT INTO transactions (id, clinic_id, patient_id, appointment_id, professional_id, type, category, description, amount_cents, method, status, pix_txid, pix_payload, due_date, created_at)
          VALUES (?, ?, ?, ?, ?, 'income', 'consulta', ?, ?, 'pix', 'pending', ?, ?, ?, ?)
        `).run(id, req.clinic.id, freshAppt.patient_id, freshAppt.id, freshAppt.professional_id, description, amount, pix.txid, pix.payload, getSaoPauloTodayDateStr(), nowIso());
        return { id, payload: pix.payload };
      });
      if (finalTx.notFound) return res.status(404).json({ error: "Atendimento não encontrado.", code: "NOT_FOUND" });
      return res.status(201).json({ transactionId: finalTx.id, pix: { payload: finalTx.payload, qrDataUrl: pix.qrDataUrl, amountCents: amount } });
    } catch (err) {
      return next(err);
    }
  });

  /**
   * Recepcao da baixa no pagamento do dia (Pix, dinheiro, cartao) e a tarefa de cobrar some.
   * Com transactionId: confirma o Pix gerado acima. Sem: lanca o recebimento (dinheiro, cartao, Pix direto na chave).
   * Pix gerado e nao usado (pagou de outro jeito) e cancelado para nao ficar "a receber".
   */
  router.post("/fila/:id/pagamento", (req, res) => {
    if (!hasAccess(req, "recepcao")) return deny(res);
    const method = METODOS.includes(req.body?.method) ? req.body.method : "pix";
    const ts = nowIso();
    const today = getSaoPauloTodayDateStr();
    const requestedTxId = req.body?.transactionId ? String(req.body.transactionId) : null;

    const resTx = withImmediateTx(db, () => {
      const a = getAppt(req);
      if (!a) return { notFound: true };
      if (["cancelled", "no_show", "blocked"].includes(a.status)) {
        transition("appointment", a.status, "confirm", {
          message: "Não é possível registrar pagamento para atendimento cancelado ou com falta.",
        });
      }

      let txId;
      if (requestedTxId) {
        const existingTx = db
          .prepare("SELECT * FROM transactions WHERE id = ? AND clinic_id = ? AND appointment_id = ? AND type = 'income'")
          .get(requestedTxId, req.clinic.id, a.id);
        if (!existingTx) return { txNotFound: true };
        const nextStatus = transition("transaction", existingTx.status, "pay");
        txId = existingTx.id;
        db.prepare("UPDATE transactions SET status = ?, method = ?, paid_at = ?, due_date = ? WHERE id = ?").run(
          nextStatus,
          method,
          ts,
          today,
          existingTx.id,
        );
      } else {
        const amount = Math.round(Number(req.body?.amountCents));
        if (!Number.isFinite(amount) || amount <= 0 || amount > 10_000_000) {
          return { invalidAmount: true };
        }
        txId = makeId("tx");
        const patient = a.patient_id ? db.prepare("SELECT name FROM patients WHERE id = ?").get(a.patient_id) : null;
        db.prepare(`
          INSERT INTO transactions (id, clinic_id, patient_id, appointment_id, professional_id, type, category, description, amount_cents, method, status, due_date, paid_at, created_at)
          VALUES (?, ?, ?, ?, ?, 'income', 'consulta', ?, ?, ?, 'paid', ?, ?, ?)
        `).run(txId, req.clinic.id, a.patient_id, a.id, a.professional_id, `Consulta${patient ? ` · ${patient.name}` : ""}`, amount, method, today, ts, ts);
      }
      const otherPending = db
        .prepare("SELECT id, status FROM transactions WHERE clinic_id = ? AND appointment_id = ? AND type = 'income' AND status = 'pending' AND category = 'consulta' AND method = 'pix' AND id != ?")
        .all(req.clinic.id, a.id, txId);
      for (const p of otherPending) {
        const nextCancel = transition("transaction", p.status, "cancel");
        db.prepare("UPDATE transactions SET status = ? WHERE id = ?").run(nextCancel, p.id);
      }
      db.prepare("UPDATE recepcao_tarefas SET done_at = ?, done_by = ? WHERE clinic_id = ? AND appointment_id = ? AND kind = 'cobrar' AND done_at IS NULL").run(ts, who(req), req.clinic.id, a.id);
      return { appointmentId: a.id, txId };
    });

    if (resTx.notFound) return res.status(404).json({ error: "Atendimento não encontrado.", code: "NOT_FOUND" });
    if (resTx.txNotFound) return res.status(404).json({ error: "Cobrança Pix não encontrada.", code: "NOT_FOUND" });
    if (resTx.invalidAmount) return res.status(400).json({ error: "Valor inválido.", code: "INVALID_AMOUNT" });
    audit(db, req, "fila.pagamento", { meta: { appointmentId: resTx.appointmentId, method, transactionId: resTx.txId } });
    return res.status(201).json({ ok: true, transactionId: resTx.txId });
  });

  /** Link da TV com o código: só para quem é da recepção ou da gestão daquela clínica. */
  router.get("/tv/chave", (req, res) => {
    const slug = String(req.query.slug || "");
    const clinic = slug ? db.prepare("SELECT id, slug FROM clinics WHERE slug = ?").get(slug) : db.prepare("SELECT id, slug FROM clinics WHERE id = ?").get(req.clinic.id);
    if (!clinic) return res.status(404).json({ error: "Clínica não encontrada.", code: "NOT_FOUND" });
    const m = db.prepare("SELECT role, accesses, professional_id FROM clinic_members WHERE clinic_id = ? AND user_id = ?").get(clinic.id, req.user.id);
    const acc = m ? parseAccesses(m.accesses, m.role, m.professional_id) : new Set();
    if (!acc.has("recepcao") && !acc.has("gestao")) return deny(res, "Só a recepção ou a gestão abre a TV.");
    const k = tvChaveDe(db, clinic.id);
    return res.json({ slug: clinic.slug, key: k, path: `/tv/${clinic.slug}?k=${encodeURIComponent(k)}` });
  });

  /** Caixa de hoje da recepcao: o que entrou hoje, por forma de pagamento, para fechar a gaveta no fim do dia. */
  router.get("/caixa/hoje", (req, res) => {
    if (!hasAccess(req, "recepcao")) return deny(res);
    const today = getSaoPauloTodayDateStr();
    const rows = db
      .prepare(`
        SELECT t.id, t.amount_cents, t.method, t.category, t.paid_at, t.description, p.name AS patient_name
        FROM transactions t LEFT JOIN patients p ON p.id = t.patient_id
        WHERE t.clinic_id = ? AND t.type = 'income' AND t.status = 'paid' AND substr(COALESCE(t.paid_at, ''), 1, 10) >= ?
        ORDER BY t.paid_at DESC LIMIT 300
      `)
      .all(req.clinic.id, addDaysToDateStr(today, -1));
    const hoje = rows.filter((r) => (toSaoPauloIso(r.paid_at) || "").slice(0, 10) === today);
    const porForma = { pix: 0, dinheiro: 0, cartao_credito: 0, cartao_debito: 0 };
    for (const r of hoje) porForma[r.method] = (porForma[r.method] || 0) + r.amount_cents;
    return res.json({
      date: today,
      totalCents: hoje.reduce((s, r) => s + r.amount_cents, 0),
      porForma,
      itens: hoje.slice(0, 60).map((r) => ({
        id: r.id,
        amountCents: r.amount_cents,
        method: r.method,
        sinal: r.category === "sinal_pix",
        hora: (toSaoPauloIso(r.paid_at) || "").slice(11, 16),
        paciente: r.patient_name || r.description || "",
      })),
    });
  });

  // ------------------------------------------------------------------ Tarefas da recepcao

  router.get("/tarefas", (req, res) => {
    if (!hasAccess(req, "recepcao")) return deny(res);
    const rows = db
      .prepare(`
        SELECT t.*, p.name AS patient_name, p.phone AS patient_phone
        FROM recepcao_tarefas t LEFT JOIN patients p ON p.id = t.patient_id
        WHERE t.clinic_id = ? AND (t.done_at IS NULL OR t.done_at >= ?)
        ORDER BY t.done_at IS NOT NULL, COALESCE(t.due_date, '9999') ASC, t.created_at ASC
        LIMIT 200
      `)
      .all(req.clinic.id, `${getSaoPauloTodayDateStr()}T00:00:00`);
    return res.json({ tasks: rows.map(formatTask) });
  });

  router.post("/tarefas/:id/concluir", (req, res) => {
    if (!hasAccess(req, "recepcao")) return deny(res);
    const ts = nowIso();
    const resTx = withImmediateTx(db, () => {
      const t = db.prepare("SELECT * FROM recepcao_tarefas WHERE id = ? AND clinic_id = ?").get(req.params.id, req.clinic.id);
      if (!t) return { notFound: true };
      db.prepare("UPDATE recepcao_tarefas SET done_at = ?, done_by = ? WHERE id = ?").run(ts, who(req), t.id);
      if (t.exam_id && t.kind === "exame_entregar") {
        const exam = db.prepare("SELECT id, status FROM exames WHERE id = ? AND clinic_id = ?").get(t.exam_id, req.clinic.id);
        if (exam && exam.status === "avaliado") {
          const nextExam = transition("exam", exam.status, "deliver");
          db.prepare("UPDATE exames SET status = ?, delivered_at = COALESCE(delivered_at, ?) WHERE id = ? AND clinic_id = ?").run(
            nextExam,
            ts,
            exam.id,
            req.clinic.id,
          );
        }
      }
      return { ok: true };
    });
    if (resTx.notFound) return res.status(404).json({ error: "Tarefa não encontrada.", code: "NOT_FOUND" });
    return res.json({ ok: true });
  });

  // ------------------------------------------------------------------ Exames

  const EXAM_SELECT = "SELECT e.*, p.name AS patient_name FROM exames e LEFT JOIN patients p ON p.id = e.patient_id";
  const getExam = (req) => db.prepare(`${EXAM_SELECT} WHERE e.id = ? AND e.clinic_id = ?`).get(req.params.id, req.clinic.id);

  router.get("/exames", (req, res) => {
    const where = ["e.clinic_id = ?"];
    const args = [req.clinic.id];
    if (req.query.patientId) {
      const pid = String(req.query.patientId);
      if (!enforcePatientScope(db, req, res, pid)) return;
      where.push("e.patient_id = ?");
      args.push(pid);
    } else if (isRestrictedToOwnProfessional(req)) {
      where.push(`(
        e.patient_id IS NULL
        OR EXISTS (SELECT 1 FROM appointments a WHERE a.clinic_id = e.clinic_id AND a.patient_id = e.patient_id AND a.professional_id = ?)
        OR EXISTS (SELECT 1 FROM clinical_notes n WHERE n.clinic_id = e.clinic_id AND n.patient_id = e.patient_id AND n.professional_id = ? AND COALESCE(n.via_break_glass, 0) = 0)
        OR EXISTS (SELECT 1 FROM break_glass_access bg WHERE bg.clinic_id = e.clinic_id AND bg.user_id = ? AND bg.patient_id = e.patient_id AND bg.expires_at > ?)
      )`);
      args.push(req.professionalId || "", req.professionalId || "", req.user?.id || "", new Date().toISOString());
    }
    if (EXAM_STATUSES.includes(String(req.query.status))) {
      where.push("e.status = ?");
      args.push(String(req.query.status));
    } else if (req.query.open === "1") {
      where.push("e.status != 'entregue'");
    }
    const rows = db.prepare(`${EXAM_SELECT} WHERE ${where.join(" AND ")} ORDER BY e.requested_at DESC LIMIT 300`).all(...args);
    return res.json({ exams: rows.map((e) => formatExam(e, req)) });
  });

  router.post("/exames", (req, res) => {
    if (!hasAccess(req, "profissional", "enfermagem")) return deny(res);
    const body = req.body || {};
    if (!isPlainObject(body) || hasNonStringField(body, ["patientId", "appointmentId", "name"])) {
      return res.status(400).json({ error: "Dados do exame inválidos.", code: "INVALID_INPUT" });
    }
    const patient = db.prepare("SELECT id FROM patients WHERE id = ? AND clinic_id = ?").get(String(body.patientId || ""), req.clinic.id);
    if (!patient) return res.status(404).json({ error: "Paciente não encontrado.", code: "NOT_FOUND" });
    if (!enforcePatientScope(db, req, res, patient.id)) return;
    const names = (Array.isArray(body.names) ? body.names : [body.name])
      .map((n) => cleanText(n, 120))
      .filter(Boolean)
      .slice(0, 20);
    if (!names.length) return res.status(400).json({ error: "Informe ao menos um exame.", code: "EMPTY" });
    const appt = body.appointmentId ? db.prepare("SELECT id FROM appointments WHERE id = ? AND clinic_id = ?").get(String(body.appointmentId), req.clinic.id) : null;
    const ts = nowIso();
    const ids = names.map((name) => {
      const id = makeId("exm");
      db.prepare("INSERT INTO exames (id, clinic_id, patient_id, appointment_id, name, status, requested_by, requested_at) VALUES (?, ?, ?, ?, ?, 'pedido', ?, ?)").run(id, req.clinic.id, patient.id, appt?.id || null, name, who(req), ts);
      return id;
    });
    const rows = ids.map((id) => db.prepare(`${EXAM_SELECT} WHERE e.id = ?`).get(id));
    return res.status(201).json({ exams: rows.map((e) => formatExam(e, req)) });
  });

  /** Resultado chegou (com ou sem arquivo). Quem anexa nao precisa ver o conteudo depois. */
  router.post("/exames/:id/chegou", (req, res) => {
    if (!hasAccess(req, "recepcao", "enfermagem", "profissional")) return deny(res);
    const e = getExam(req);
    if (!e) return res.status(404).json({ error: "Exame não encontrado.", code: "NOT_FOUND" });
    if (!enforcePatientScope(db, req, res, e.patient_id)) return;
    const nextStatus = transition("exam", e.status, "arrive", {
      message: "Este exame já foi entregue.",
      code: "INVALID_STATE",
    });
    let file = null;
    const f = req.body?.file;
    if (f && f.dataBase64) {
      const ext = ALLOWED_FILE[f.mime];
      if (!ext) return res.status(400).json({ error: "Envie PDF, JPG ou PNG.", code: "INVALID_FILE" });
      const buf = Buffer.from(String(f.dataBase64), "base64");
      if (!buf.length || buf.length > MAX_FILE_BYTES) return res.status(400).json({ error: "Arquivo vazio ou maior que 8 MB.", code: "INVALID_FILE" });
      if (!fileLooksRight(f.mime, buf)) return res.status(400).json({ error: "O arquivo não é o que diz ser.", code: "INVALID_FILE" });
      const dir = path.join(examesDir, req.clinic.id.replace(/[^\w-]/g, ""));
      fs.mkdirSync(dir, { recursive: true });
      const fp = path.join(dir, `${e.id}${ext}`);
      fs.writeFileSync(fp, buf);
      file = { name: cleanText(f.name || `resultado${ext}`, 120), path: fp, mime: f.mime };
    }
    const ts = nowIso();
    db.prepare(`
      UPDATE exames SET status = ?, arrived_at = COALESCE(arrived_at, ?),
        file_name = COALESCE(?, file_name), file_path = COALESCE(?, file_path), file_mime = COALESCE(?, file_mime)
      WHERE id = ?
    `).run(nextStatus, ts, file?.name ?? null, file?.path ?? null, file?.mime ?? null, e.id);
    return res.json({ exam: formatExam(getExam(req), req) });
  });

  router.get("/exames/:id/arquivo", (req, res) => {
    if (!hasClinicalAccess(req)) return deny(res, "O resultado do exame é visto pela equipe clínica.");
    const e = getExam(req);
    if (!e || !e.file_path) return res.status(404).json({ error: "Sem arquivo.", code: "NOT_FOUND" });
    if (!enforcePatientScope(db, req, res, e.patient_id)) return;
    const root = path.resolve(examesDir);
    const fp = path.resolve(e.file_path);
    if (!fp.startsWith(root + path.sep) || !fs.existsSync(fp)) return res.status(404).json({ error: "Arquivo não encontrado.", code: "NOT_FOUND" });
    return sendPatientFile(res, fp, e.file_mime, e.file_name || "resultado");
  });

  // ---------------------------------------------------------------------------
  // Anexos do atendimento: foto, laudo, documento. So a equipe clinica ve.
  const anexosRoot = path.join(examesDir, "anexos");
  const formatAnexo = (a) => ({
    id: a.id,
    patientId: a.patient_id,
    appointmentId: a.appointment_id || null,
    title: a.title || "",
    fileName: a.file_name,
    mime: a.file_mime,
    sizeBytes: Number(a.size_bytes || 0),
    createdBy: a.created_by,
    createdAt: a.created_at,
    mine: false,
  });
  const getAnexo = (req) => db.prepare("SELECT * FROM anexos WHERE id = ? AND clinic_id = ?").get(req.params.id, req.clinic.id);

  router.get("/anexos", (req, res) => {
    if (!hasClinicalAccess(req)) return deny(res, "Anexos do atendimento são vistos pela equipe clínica.");
    const patientId = String(req.query.patientId || "");
    if (!enforcePatientScope(db, req, res, patientId)) return;
    const rows = db.prepare("SELECT * FROM anexos WHERE clinic_id = ? AND patient_id = ? ORDER BY created_at DESC LIMIT 200").all(req.clinic.id, patientId);
    return res.json({ anexos: rows.map((a) => ({ ...formatAnexo(a), mine: a.created_by_user === req.user.id })) });
  });

  router.post("/anexos", (req, res) => {
    if (!hasClinicalAccess(req)) return deny(res, "Anexos do atendimento são feitos pela equipe clínica.");
    const body = req.body || {};
    if (!isPlainObject(body) || hasNonStringField(body, ["patientId", "appointmentId", "title"])) {
      return res.status(400).json({ error: "Dados do anexo inválidos.", code: "INVALID_INPUT" });
    }
    const patient = db.prepare("SELECT id FROM patients WHERE id = ? AND clinic_id = ?").get(String(body.patientId || ""), req.clinic.id);
    if (!patient) return res.status(404).json({ error: "Paciente não encontrado.", code: "NOT_FOUND" });
    if (!enforcePatientScope(db, req, res, patient.id)) return;
    const appt = body.appointmentId
      ? db.prepare("SELECT id FROM appointments WHERE id = ? AND clinic_id = ? AND patient_id = ?").get(String(body.appointmentId), req.clinic.id, patient.id)
      : null;
    const f = body.file || {};
    const ext = ALLOWED_FILE[f.mime];
    if (!ext) return res.status(400).json({ error: "Envie PDF, JPG ou PNG.", code: "INVALID_FILE" });
    const buf = Buffer.from(String(f.dataBase64 || ""), "base64");
    if (!buf.length || buf.length > MAX_FILE_BYTES) return res.status(400).json({ error: "Arquivo vazio ou maior que 8 MB.", code: "INVALID_FILE" });
    if (!fileLooksRight(f.mime, buf)) return res.status(400).json({ error: "O arquivo não é o que diz ser.", code: "INVALID_FILE" });
    const id = makeId("anx");
    const dir = path.join(anexosRoot, req.clinic.id.replace(/[^\w-]/g, ""));
    fs.mkdirSync(dir, { recursive: true });
    const fp = path.join(dir, `${id}${ext}`);
    fs.writeFileSync(fp, buf);
    const name = cleanText(String(f.name || "").replace(/[\u0000-\u001f\\/]/g, ""), 120) || `anexo${ext}`;
    db.prepare(`
      INSERT INTO anexos (id, clinic_id, patient_id, appointment_id, title, file_name, file_path, file_mime, size_bytes, created_by_user, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, req.clinic.id, patient.id, appt?.id || null, cleanText(body.title, 120), name, fp, f.mime, buf.length, req.user.id, who(req), nowIso());
    audit(db, req, "patient.file_attached", { meta: { patientId: patient.id, anexoId: id } });
    const row = db.prepare("SELECT * FROM anexos WHERE id = ?").get(id);
    return res.status(201).json({ anexo: { ...formatAnexo(row), mine: true } });
  });

  router.get("/anexos/:id/arquivo", (req, res) => {
    if (!hasClinicalAccess(req)) return deny(res, "Anexos do atendimento são vistos pela equipe clínica.");
    const a = getAnexo(req);
    if (!a) return res.status(404).json({ error: "Anexo não encontrado.", code: "NOT_FOUND" });
    if (!enforcePatientScope(db, req, res, a.patient_id)) return;
    const root = path.resolve(anexosRoot);
    const fp = path.resolve(a.file_path);
    if (!fp.startsWith(root + path.sep) || !fs.existsSync(fp)) return res.status(404).json({ error: "Arquivo não encontrado.", code: "NOT_FOUND" });
    return sendPatientFile(res, fp, a.file_mime, a.file_name);
  });

  router.delete("/anexos/:id", (req, res) => {
    if (!hasClinicalAccess(req)) return deny(res);
    const a = getAnexo(req);
    if (!a) return res.status(404).json({ error: "Anexo não encontrado.", code: "NOT_FOUND" });
    if (!enforcePatientScope(db, req, res, a.patient_id)) return;
    if (a.created_by_user !== req.user.id && !hasAccess(req, "gestao")) return deny(res, "Só quem anexou ou a gestão apaga este arquivo.");
    db.prepare("DELETE FROM anexos WHERE id = ?").run(a.id);
    const fp = path.resolve(a.file_path);
    if (fp.startsWith(path.resolve(anexosRoot) + path.sep)) fs.rmSync(fp, { force: true });
    audit(db, req, "patient.file_removed", { meta: { patientId: a.patient_id, anexoId: a.id } });
    return res.json({ ok: true });
  });

  /** Profissional avalia: o resultado fica no prontuario; a recepcao recebe so o recado e o que fazer. */
  router.post("/exames/:id/avaliar", (req, res) => {
    if (!hasAccess(req, "profissional")) return deny(res);
    const ePre = getExam(req);
    if (!ePre) return res.status(404).json({ error: "Exame não encontrado.", code: "NOT_FOUND" });
    if (!enforcePatientScope(db, req, res, ePre.patient_id)) return;
    const ts = nowIso();
    const resTx = withImmediateTx(db, () => {
      const e = getExam(req);
      if (!e) return { notFound: true };
      const nextStatus = transition("exam", e.status, "evaluate");
      const acao = req.body?.acao === "agendar_retorno" ? "agendar_retorno" : "entregar";
      const recado = cleanText(req.body?.recado, 300) || (acao === "entregar" ? "Pode entregar ao paciente." : "Agendar retorno para mostrar o resultado.");
      const isCrit = req.body?.isCritical ? 1 : 0;
      db.prepare(
        "UPDATE exames SET status = ?, evaluated_at = ?, arrived_at = COALESCE(arrived_at, ?), result_note = ?, result_value = ?, unit = ?, ref_range = ?, is_critical = ?, recado = ?, acao = ? WHERE id = ?",
      ).run(
        nextStatus,
        ts,
        ts,
        cleanText(req.body?.resultNote, 2000),
        cleanText(req.body?.resultValue, 80),
        cleanText(req.body?.unit, 40),
        cleanText(req.body?.refRange, 100),
        isCrit,
        recado,
        acao,
        e.id,
      );
      addTask(req.clinic.id, {
        patientId: e.patient_id,
        examId: e.id,
        kind: acao === "entregar" ? "exame_entregar" : "exame_retorno",
        title: acao === "entregar" ? `Entregar resultado: ${e.name}` : `Agendar retorno (exame ${e.name})`,
        detail: recado,
        dueDate: getSaoPauloTodayDateStr(),
        by: who(req),
      });
      return { ok: true };
    });
    if (resTx.notFound) return res.status(404).json({ error: "Exame não encontrado.", code: "NOT_FOUND" });
    return res.json({ exam: formatExam(getExam(req), req) });
  });

  /** Confirmação nominal de ciência (Read-Back JCI/Einstein) para resultado crítico de exame. */
  router.post("/exames/:id/acknowledge", (req, res) => {
    if (!hasAccess(req, "profissional")) return deny(res, "Apenas o profissional clínico confirma ciência de valor crítico.");
    const e = getExam(req);
    if (!e) return res.status(404).json({ error: "Exame não encontrado.", code: "NOT_FOUND" });
    if (!enforcePatientScope(db, req, res, e.patient_id)) return;
    const ts = nowIso();
    const note = cleanText(req.body?.note, 400);
    db.prepare("UPDATE exames SET is_critical = 1, acknowledged_by = ?, acknowledged_at = ?, ack_note = ? WHERE id = ?").run(
      who(req),
      ts,
      note,
      e.id,
    );
    audit(db, req, "exam.critical_acknowledged", {
      userId: req.user?.id,
      clinicId: req.clinic.id,
      status: 200,
      meta: { examId: e.id, patientId: e.patient_id },
    });
    return res.json({ exam: formatExam(getExam(req), req) });
  });

  router.post("/exames/:id/entregue", (req, res) => {
    if (!hasAccess(req, "recepcao")) return deny(res);
    const ePre = getExam(req);
    if (!ePre) return res.status(404).json({ error: "Exame não encontrado.", code: "NOT_FOUND" });
    if (!enforcePatientScope(db, req, res, ePre.patient_id)) return;
    const ts = nowIso();
    const resTx = withImmediateTx(db, () => {
      const e = getExam(req);
      if (!e) return { notFound: true };
      const nextStatus = transition("exam", e.status, "deliver", {
        message: "O profissional ainda não avaliou este exame.",
        code: "NOT_EVALUATED",
      });
      db.prepare("UPDATE exames SET status = ?, delivered_at = ? WHERE id = ?").run(nextStatus, ts, e.id);
      db.prepare("UPDATE recepcao_tarefas SET done_at = ?, done_by = ? WHERE clinic_id = ? AND exam_id = ? AND done_at IS NULL").run(ts, who(req), req.clinic.id, e.id);
      return { ok: true };
    });
    if (resTx.notFound) return res.status(404).json({ error: "Exame não encontrado.", code: "NOT_FOUND" });
    return res.json({ exam: formatExam(getExam(req), req) });
  });

  // ------------------------------------------------------------------ Acessos da equipe

  const UFS = ["AC", "AL", "AM", "AP", "BA", "CE", "DF", "ES", "GO", "MA", "MG", "MS", "MT", "PA", "PB", "PE", "PI", "PR", "RJ", "RN", "RO", "RR", "RS", "SC", "SE", "SP", "TO"];

  /**
   * Dados do dentista para agenda, prontuário e documentos: especialidade (lista do CFO)
   * e inscrição no CRO (UF e número). Campo ausente = não mexe.
   * Devolve { set: {coluna: valor} } ou { error, code }.
   */
  function lerDadosProfissional(body) {
    const set = {};
    const has = (k) => body && Object.prototype.hasOwnProperty.call(body, k) && body[k] !== undefined && body[k] !== null;
    if (has("specialtyKey")) {
      const esp = especialidadeOdonto(body.specialtyKey);
      if (!esp) return { error: "Escolha a especialidade na lista do CFO.", code: "INVALID_SPECIALTY" };
      set.specialty_key = esp.id;
    }
    if (has("councilUf")) {
      const uf = String(body.councilUf).trim().toUpperCase();
      if (uf && !UFS.includes(uf)) return { error: "UF do CRO inválida.", code: "INVALID_UF" };
      set.council_uf = uf;
    }
    if (has("councilNumber")) {
      const n = String(body.councilNumber).trim().toUpperCase().replace(/\s+/g, "");
      if (n && !/^[0-9A-Z./-]{1,15}$/.test(n)) return { error: "Número do CRO inválido.", code: "INVALID_COUNCIL_NUMBER" };
      set.council_number = n;
    }
    if (set.council_uf !== undefined || set.council_number !== undefined) set.council = "CRO";
    if (has("professionalRole") && String(body.professionalRole).trim()) set.role = String(body.professionalRole).trim().slice(0, 120);
    return { set };
  }

  /** Grava os dados no cadastro do profissional e refaz o texto do registro ("CRO-DF 12345"). */
  function gravarDadosProfissional(req, profId, set) {
    const cols = Object.keys(set);
    if (cols.length) {
      db.prepare(`UPDATE professionals SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ? AND clinic_id = ?`)
        .run(...cols.map((c) => set[c]), profId, req.clinic.id);
    }
    const p = db.prepare("SELECT council, council_uf, council_number, registry FROM professionals WHERE id = ?").get(profId);
    if (p && p.council_number) {
      const registry = `${p.council || "CRO"}${p.council_uf ? `-${p.council_uf}` : ""} ${p.council_number}`;
      if (registry !== p.registry) db.prepare("UPDATE professionals SET registry = ? WHERE id = ?").run(registry, profId);
    }
  }

  /**
   * Cadastro na agenda de quem atende (equipe Consultório).
   * - professionalId de um cadastro que já existe: liga (se não estiver ligado a outra pessoa);
   * - vazio ou "new": cria o profissional na hora, com o nome da pessoa, e ele já aparece na agenda e no site.
   * Os dados profissionais (especialidade, CRO) vão junto. Devolve { id, created } ou { error }.
   */
  function ligarProfissional(req, { userId = null, name, professionalId, keepId = null, ...body }) {
    const wanted = String(professionalId || "").trim();
    const existingId = wanted && wanted !== "new" ? wanted : !wanted && keepId ? keepId : null;
    const dados = lerDadosProfissional(body);
    if (dados.error) return dados;
    if (existingId) {
      const prof = db.prepare("SELECT id FROM professionals WHERE id = ? AND clinic_id = ?").get(existingId, req.clinic.id);
      if (!prof) return { error: "Profissional inválido.", code: "INVALID_PROFESSIONAL" };
      if (existingId === wanted) {
        const taken = db
          .prepare("SELECT u.name FROM clinic_members m JOIN users u ON u.id = m.user_id WHERE m.clinic_id = ? AND m.professional_id = ? AND m.user_id != ?")
          .get(req.clinic.id, prof.id, userId || "");
        if (taken) return { error: `Esse cadastro da agenda já é de ${taken.name}.`, code: "PROFESSIONAL_TAKEN" };
      }
      gravarDadosProfissional(req, prof.id, dados.set);
      return { id: prof.id, created: false };
    }
    const id = makeId("prof");
    const { role, specialty_key: specialtyKey, ...rest } = dados.set;
    db.prepare(`
      INSERT INTO professionals (id, clinic_id, name, role, specialty_key, registry, bio, avatar_url, room_name, commission_pct, slot_interval_min, schedule_json, active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, '', '/clinica/medico-1.webp', 'Consultório 01', 45, 30, '{}', 1, ?)
    `).run(
      id,
      req.clinic.id,
      String(name || "").trim().slice(0, 120) || "Profissional",
      role || "Cirurgião-dentista",
      specialtyKey || ESPECIALIDADE_PADRAO,
      String(body.registry || "").trim().slice(0, 80),
      nowIso(),
    );
    gravarDadosProfissional(req, id, rest);
    audit(db, req, "professional.created_with_staff", { meta: { professionalId: id, userId } });
    return { id, created: true };
  }

  /** Dados profissionais (especialidade, CRO) de um cadastro da agenda. Só a gestão. */
  router.put("/profissionais/:id/dados", (req, res) => {
    if (!hasAccess(req)) return deny(res, "Só a gestão muda os dados dos profissionais.");
    const prof = db.prepare("SELECT id FROM professionals WHERE id = ? AND clinic_id = ?").get(req.params.id, req.clinic.id);
    if (!prof) return res.status(404).json({ error: "Profissional não encontrado.", code: "NOT_FOUND" });
    const dados = lerDadosProfissional(req.body || {});
    if (dados.error) return res.status(400).json({ error: dados.error, code: dados.code });
    gravarDadosProfissional(req, prof.id, dados.set);
    audit(db, req, "professional.data_updated", { meta: { professionalId: prof.id, changedFields: Object.keys(dados.set) } });
    return res.json({ professional: formatProfDados(db.prepare("SELECT * FROM professionals WHERE id = ?").get(prof.id)) });
  });

  function formatProfDados(p) {
    return {
      id: p.id,
      name: p.name,
      role: p.role,
      specialtyKey: p.specialty_key || ESPECIALIDADE_PADRAO,
      registry: p.registry || "",
      council: p.council || "",
      councilUf: p.council_uf || "",
      councilNumber: p.council_number || "",
    };
  }

  router.get("/acessos", (req, res) => {
    if (!hasAccess(req)) return deny(res, "Só a gestão vê os acessos da equipe.");
    const rows = db
      .prepare(`
        SELECT u.id, u.name, u.email, u.totp_enabled, m.role, m.accesses, m.professional_id
        FROM clinic_members m JOIN users u ON u.id = m.user_id
        WHERE m.clinic_id = ? ORDER BY u.name
      `)
      .all(req.clinic.id);
    // linkedUserId: de quem já é o cadastro da agenda (um cadastro, uma pessoa).
    const professionals = db
      .prepare(`
        SELECT p.*,
          (SELECT m.user_id FROM clinic_members m WHERE m.clinic_id = p.clinic_id AND m.professional_id = p.id LIMIT 1) AS linked_user_id
        FROM professionals p WHERE p.clinic_id = ? AND p.active = 1 ORDER BY p.name
      `)
      .all(req.clinic.id)
      .map((p) => ({ ...formatProfDados(p), linkedUserId: p.linked_user_id || null }));
    return res.json({
      professionalScope: req.clinic?.professional_scope === "own" ? "own" : "clinic",
      clinicalIdleTimeoutMin: Number(req.clinic?.clinical_idle_timeout_min ?? 15),
      require2faClinical: Boolean(req.clinic?.require_2fa_clinical),
      members: rows.map((r) => ({
        id: r.id,
        name: r.name,
        email: r.email,
        role: r.role,
        accesses: [...parseAccesses(r.accesses, r.role, r.professional_id)],
        professionalId: r.professional_id || null,
        totpEnabled: Boolean(r.totp_enabled),
      })),
      professionals,
    });
  });

  router.put("/acessos/:userId", (req, res) => {
    if (!hasAccess(req)) return deny(res, "Só a gestão muda acessos.");
    const m = db.prepare("SELECT role, professional_id FROM clinic_members WHERE user_id = ? AND clinic_id = ?").get(req.params.userId, req.clinic.id);
    if (!m) return res.status(404).json({ error: "Pessoa não encontrada na equipe.", code: "NOT_FOUND" });
    const list = (Array.isArray(req.body?.accesses) ? req.body.accesses : []).filter((a) => ACCESSES.includes(a));
    if (!list.length) return res.status(400).json({ error: "Escolha ao menos um acesso.", code: "EMPTY" });
    if (m.role === "owner" && !list.includes("gestao")) return res.status(400).json({ error: "O dono da clínica sempre mantém a gestão.", code: "OWNER_NEEDS_GESTAO" });
    const alvoGestao = m.role === "owner" || m.role === "admin";
    if ((alvoGestao || list.includes("gestao")) && m.role !== "owner" && req.clinicRole !== "owner") {
      return deny(res, "Só o dono da clínica dá ou tira o acesso de gestão.");
    }
    let professionalId = null;
    let professionalCreated = false;
    if (list.includes("profissional")) {
      const nome = db.prepare("SELECT name FROM users WHERE id = ?").get(req.params.userId)?.name;
      const out = ligarProfissional(req, { ...(req.body || {}), userId: req.params.userId, name: nome, keepId: m.professional_id });
      if (out.error) return res.status(400).json({ error: out.error, code: out.code });
      professionalId = out.id;
      professionalCreated = out.created;
    } else if (req.body?.professionalId) {
      // Sem Consultório o vínculo é opcional (ex.: dono que também aparece na agenda).
      const out = ligarProfissional(req, { professionalId: req.body.professionalId, userId: req.params.userId });
      if (out.error) return res.status(400).json({ error: out.error, code: out.code });
      professionalId = out.id;
    }
    // Atendente passa a ser so um nome antigo para "recepcao"; o papel fica coerente com a gestao.
    const role = m.role === "owner" ? "owner" : list.includes("gestao") ? "admin" : "atendente";
    db.prepare("UPDATE clinic_members SET accesses = ?, professional_id = ?, role = ? WHERE user_id = ? AND clinic_id = ?").run(list.join(","), professionalId, role, req.params.userId, req.clinic.id);
    audit(db, req, "staff.accesses_changed", { meta: { userId: req.params.userId, accesses: list } });
    return res.json({ ok: true, accesses: list, professionalId, professionalCreated, role });
  });

  // ------------------------------------------------------------------ Funcionários (dono e gestão)

  /** Pode mexer nesta pessoa? Ninguém mexe no dono nem em si mesmo por aqui; só o dono mexe em quem é da gestão. */
  function podeMexer(req, res, userId) {
    if (!hasAccess(req)) return deny(res, "Só a gestão cuida dos funcionários."), null;
    const m = db.prepare("SELECT role FROM clinic_members WHERE user_id = ? AND clinic_id = ?").get(userId, req.clinic.id);
    if (!m) return res.status(404).json({ error: "Pessoa não encontrada na equipe.", code: "NOT_FOUND" }), null;
    if (userId === req.user.id) return res.status(400).json({ error: "Para a sua própria conta, use o seu perfil.", code: "SELF" }), null;
    if (m.role === "owner") return deny(res, "O dono da clínica não pode ser alterado por aqui."), null;
    if (m.role === "admin" && req.clinicRole !== "owner") return deny(res, "Só o dono da clínica mexe em quem é da gestão."), null;
    return m;
  }

  const SENHA_MIN = 10;
  const senhaOk = (s) => typeof s === "string" && s.length >= SENHA_MIN && s.length <= 256;

  // Cadastrar funcionário: nome, e-mail, senha inicial e equipes.
  router.post("/acessos", (req, res) => {
    if (!hasAccess(req)) return deny(res, "Só a gestão cadastra funcionários.");
    const name = String(req.body?.name || "").trim().slice(0, 120);
    const email = String(req.body?.email || "").trim().toLowerCase().slice(0, 160);
    const password = req.body?.password;
    const list = (Array.isArray(req.body?.accesses) ? req.body.accesses : []).filter((a) => ACCESSES.includes(a));
    if (!name) return res.status(400).json({ error: "Informe o nome.", code: "INVALID_NAME" });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: "E-mail inválido.", code: "INVALID_EMAIL" });
    if (!list.length) return res.status(400).json({ error: "Escolha ao menos uma equipe.", code: "EMPTY" });
    if (list.includes("gestao") && req.clinicRole !== "owner") return deny(res, "Só o dono da clínica cadastra alguém na gestão.");
    const role = list.includes("gestao") ? "admin" : "atendente";
    let user = db.prepare("SELECT id, active FROM users WHERE email = ?").get(email);
    if (user && db.prepare("SELECT 1 FROM clinic_members WHERE user_id = ? AND clinic_id = ?").get(user.id, req.clinic.id)) {
      return res.status(409).json({ error: "Essa pessoa já faz parte da equipe.", code: "ALREADY_MEMBER" });
    }
    if (user && !user.active) {
      return res.status(409).json({ error: "Esse e-mail é de uma conta desativada. Use outro e-mail.", code: "INACTIVE" });
    }
    if (!user && !senhaOk(password)) {
      return res.status(400).json({ error: `A senha inicial precisa de pelo menos ${SENHA_MIN} caracteres.`, code: "WEAK_PASSWORD" });
    }
    // Consultório: liga a um cadastro da agenda ou cria um novo, com o nome da pessoa.
    let professionalId = null;
    let professionalCreated = false;
    if (list.includes("profissional") || req.body?.professionalId) {
      if (!list.includes("profissional") && req.body.professionalId === "new") {
        return res.status(400).json({ error: "Só quem é do Consultório ganha cadastro novo na agenda.", code: "INVALID_PROFESSIONAL" });
      }
      const out = ligarProfissional(req, { ...(req.body || {}), name });
      if (out.error) return res.status(400).json({ error: out.error, code: out.code });
      professionalId = out.id;
      professionalCreated = out.created;
    }
    // Conta que já existe (trabalha em outra clínica): só entra nesta, a senha continua a dela.
    if (!user) {
      const id = makeId("usr");
      db.prepare(`
        INSERT INTO users (id, name, email, password_hash, role, default_clinic_id, active, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?)
      `).run(id, name, email, hashPassword(password), role, req.clinic.id, nowIso());
      user = { id, active: 1 };
    }
    db.prepare(`
      INSERT INTO clinic_members (user_id, clinic_id, role, accesses, professional_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(user.id, req.clinic.id, role, list.join(","), professionalId, nowIso());
    audit(db, req, "staff.created", { meta: { userId: user.id, accesses: list } });
    return res.status(201).json({ ok: true, id: user.id, professionalId, professionalCreated });
  });

  // Trocar a senha de um funcionário. Derruba as sessões abertas dele.
  router.put("/acessos/:userId/senha", (req, res) => {
    const m = podeMexer(req, res, req.params.userId);
    if (!m) return;
    if (!senhaOk(req.body?.password)) return res.status(400).json({ error: `A senha precisa de pelo menos ${SENHA_MIN} caracteres.`, code: "WEAK_PASSWORD" });
    // Quem também trabalha em outra clínica é dono da própria senha: trocar daqui tomaria a conta dele lá.
    const outras = db.prepare("SELECT COUNT(*) AS n FROM clinic_members WHERE user_id = ? AND clinic_id != ?").get(req.params.userId, req.clinic.id).n;
    if (outras > 0) return deny(res, "Essa pessoa também trabalha em outra clínica. Só ela pode trocar a própria senha.");
    db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(req.body.password), req.params.userId);
    db.prepare("DELETE FROM sessions WHERE user_id = ?").run(req.params.userId);
    audit(db, req, "staff.password_reset", { meta: { userId: req.params.userId } });
    return res.json({ ok: true });
  });

  // Apagar funcionário: sai desta clínica e é desconectado. Se não trabalha em outra, a conta é desativada.
  router.delete("/acessos/:userId", (req, res) => {
    const m = podeMexer(req, res, req.params.userId);
    if (!m) return;
    const uid = req.params.userId;
    db.prepare("DELETE FROM clinic_members WHERE clinic_id = ? AND user_id = ?").run(req.clinic.id, uid);
    try {
      db.prepare("DELETE FROM wa_department_members WHERE user_id = ? AND department_id IN (SELECT id FROM wa_departments WHERE clinic_id = ?)").run(uid, req.clinic.id);
      db.prepare("UPDATE wa_contacts SET assigned_user_id = NULL WHERE clinic_id = ? AND assigned_user_id = ?").run(req.clinic.id, uid);
    } catch {}
    const outras = db.prepare("SELECT COUNT(*) AS n FROM clinic_members WHERE user_id = ?").get(uid).n;
    if (!outras) db.prepare("UPDATE users SET active = 0 WHERE id = ?").run(uid);
    db.prepare("DELETE FROM sessions WHERE user_id = ?").run(uid);
    audit(db, req, "staff.removed", { meta: { userId: uid, deactivated: !outras } });
    return res.json({ ok: true, deactivated: !outras });
  });

  return router;
}
