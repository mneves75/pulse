/**
 * Lista de problemas do paciente: cada queixa ou CID vira um item que fica
 * "pendente" até o profissional marcar "resolvido". Nada se apaga: cada passo
 * (abriu, resolveu, voltou, anotação) entra no histórico do item.
 */
import express from "express";
import { makeId } from "./db.mjs";
import { audit } from "./security.mjs";
import { transition } from "./estados.mjs";
import { enforcePatientScope } from "./auth.mjs";

export function ensureProblemSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS patient_problems (
      id TEXT PRIMARY KEY,
      clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      cid_code TEXT NOT NULL DEFAULT '',
      label TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pendente',
      history_json TEXT NOT NULL DEFAULT '[]',
      opened_at TEXT NOT NULL,
      resolved_at TEXT DEFAULT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_patient_problems_patient ON patient_problems(clinic_id, patient_id, status);
  `);
}

const parseHistory = (s) => {
  try {
    const v = JSON.parse(s || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

const format = (r) => ({
  id: r.id,
  cidCode: r.cid_code,
  label: r.label,
  status: r.status,
  openedAt: r.opened_at,
  resolvedAt: r.resolved_at,
  history: parseHistory(r.history_json),
});

function push(db, row, entry) {
  const history = [...parseHistory(row.history_json), entry];
  return JSON.stringify(history.slice(-60));
}

/**
 * Evolução com CID: abre o problema (ou reabre, se já estava resolvido).
 * Quem chama passa o nome de quem registrou.
 */
export function touchProblemFromNote(db, { clinicId, patientId, cidCode, cidLabel, by, at }) {
  const code = String(cidCode || "").trim().toUpperCase();
  if (!code) return;
  const row = db.prepare("SELECT * FROM patient_problems WHERE clinic_id = ? AND patient_id = ? AND cid_code = ? ORDER BY opened_at DESC LIMIT 1").get(clinicId, patientId, code);
  if (!row) {
    db.prepare(
      `INSERT INTO patient_problems (id, clinic_id, patient_id, cid_code, label, status, history_json, opened_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'pendente', ?, ?, ?)`,
    ).run(makeId("prb"), clinicId, patientId, code, String(cidLabel || code).slice(0, 200), JSON.stringify([{ at, by, action: "aberto", note: "Registrado na evolução" }]), at, at);
    return;
  }
  if (row.status === "resolvido") {
    const nextStatus = transition("problem", row.status, "reopen");
    db.prepare("UPDATE patient_problems SET status = ?, resolved_at = NULL, history_json = ?, updated_at = ? WHERE id = ?").run(
      nextStatus,
      push(db, row, { at, by, action: "reaberto", note: "Voltou em nova evolução" }),
      at,
      row.id,
    );
  }
}

/** Evoluções antigas com CID que ainda não viraram item da lista. */
function backfill(db, clinicId, patientId) {
  const notes = db
    .prepare(
      `SELECT n.cid_code, n.cid_label, n.created_at, COALESCE(pr.name, n.author_name, '') AS who
       FROM clinical_notes n LEFT JOIN professionals pr ON pr.id = n.professional_id
       WHERE n.clinic_id = ? AND n.patient_id = ? AND n.cid_code != '' ORDER BY n.created_at`,
    )
    .all(clinicId, patientId);
  const have = new Set(db.prepare("SELECT cid_code FROM patient_problems WHERE clinic_id = ? AND patient_id = ?").all(clinicId, patientId).map((r) => r.cid_code));
  const ins = db.prepare(
    `INSERT INTO patient_problems (id, clinic_id, patient_id, cid_code, label, status, history_json, opened_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'pendente', ?, ?, ?)`,
  );
  for (const n of notes) {
    const code = String(n.cid_code).trim().toUpperCase();
    if (have.has(code)) continue;
    have.add(code);
    ins.run(makeId("prb"), clinicId, patientId, code, String(n.cid_label || code).slice(0, 200), JSON.stringify([{ at: n.created_at, by: n.who, action: "aberto", note: "Registrado na evolução" }]), n.created_at, n.created_at);
  }
}

export function createProblemasRouter(db) {
  ensureProblemSchema(db);
  const router = express.Router();

  const whoIs = (req) => db.prepare("SELECT name FROM users WHERE id = ?").get(req.user?.id)?.name || "Equipe";
  const patientOf = (req) => db.prepare("SELECT id FROM patients WHERE id = ? AND clinic_id = ?").get(req.params.id, req.clinic.id);
  const list = (req) =>
    db
      .prepare("SELECT * FROM patient_problems WHERE clinic_id = ? AND patient_id = ? ORDER BY CASE status WHEN 'pendente' THEN 0 ELSE 1 END, COALESCE(resolved_at, opened_at) DESC")
      .all(req.clinic.id, req.params.id)
      .map(format);

  router.get("/patients/:id/problemas", (req, res) => {
    if (!patientOf(req)) return res.status(404).json({ error: "Paciente não encontrado.", code: "NOT_FOUND" });
    if (!enforcePatientScope(db, req, res, req.params.id)) return;
    backfill(db, req.clinic.id, req.params.id);
    return res.json({ problems: list(req) });
  });

  router.post("/patients/:id/problemas", (req, res) => {
    if (!patientOf(req)) return res.status(404).json({ error: "Paciente não encontrado.", code: "NOT_FOUND" });
    if (!enforcePatientScope(db, req, res, req.params.id)) return;
    const label = String(req.body?.label || "").trim().slice(0, 200);
    const cidCode = String(req.body?.cidCode || "").trim().toUpperCase().slice(0, 8);
    if (label.length < 2) return res.status(400).json({ error: "Escreva o problema (ex.: dor lombar).", code: "INVALID_LABEL" });
    const at = new Date().toISOString();
    db.prepare(
      `INSERT INTO patient_problems (id, clinic_id, patient_id, cid_code, label, status, history_json, opened_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'pendente', ?, ?, ?)`,
    ).run(makeId("prb"), req.clinic.id, req.params.id, cidCode, label, JSON.stringify([{ at, by: whoIs(req), action: "aberto", note: String(req.body?.note || "").trim().slice(0, 400) }]), at, at);
    audit(db, req, "patient.problem_opened", { meta: { patientId: req.params.id } });
    return res.status(201).json({ problems: list(req) });
  });

  /** status: resolvido | pendente; ou só uma anotação no histórico. */
  router.patch("/patients/:id/problemas/:problemId", (req, res) => {
    const row = db.prepare("SELECT * FROM patient_problems WHERE id = ? AND clinic_id = ? AND patient_id = ?").get(req.params.problemId, req.clinic.id, req.params.id);
    if (!row) return res.status(404).json({ error: "Problema não encontrado.", code: "NOT_FOUND" });
    if (!enforcePatientScope(db, req, res, req.params.id)) return;
    const status = req.body?.status;
    const note = String(req.body?.note || "").trim().slice(0, 400);
    if (status !== undefined && status !== "resolvido" && status !== "pendente") return res.status(400).json({ error: "Situação inválida.", code: "INVALID_STATUS" });
    if (status === undefined && !note) return res.status(400).json({ error: "Nada para registrar.", code: "EMPTY" });
    const at = new Date().toISOString();
    const by = whoIs(req);
    let action = "nota";
    let next = row.status;
    if (status && status !== row.status) {
      const event = status === "resolvido" ? "resolve" : "reopen";
      next = transition("problem", row.status, event);
      action = status === "resolvido" ? "resolvido" : "reaberto";
    } else {
      next = transition("problem", row.status, "note");
    }
    db.prepare("UPDATE patient_problems SET status = ?, resolved_at = ?, history_json = ?, updated_at = ? WHERE id = ?").run(
      next,
      next === "resolvido" ? (row.status === "resolvido" ? row.resolved_at : at) : null,
      push(db, row, { at, by, action, note }),
      at,
      row.id,
    );
    audit(db, req, `patient.problem_${action}`, { meta: { patientId: req.params.id, problemId: row.id } });
    return res.json({ problems: list(req) });
  });

  return router;
}
