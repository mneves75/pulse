import nodeCrypto from "node:crypto";
import { audit, origemDoPainel, verifyAuditChain } from "./security.mjs";
import express from "express";
import { createActiveClinicMiddleware, createRequireAuth, hasClinicalAccess, listClinicsForUser } from "./auth.mjs";
import { CLINICAL_PATIENT_BODY_FIELDS } from "./fila.mjs";
import {
  makeId,
  makeToken,
  normalizePhoneDigits,
  safeJsonParse,
} from "./db.mjs";
import { generatePixQr } from "./pix.mjs";
import {
  addDaysToDateStr,
  getSaoPauloTodayDateStr,
  toSaoPauloIso,
} from "./routes-public.mjs";
import { dispatchWebhookEvent } from "./webhooks.mjs";
import { statusPrimeiroAcesso } from "./primeiro-acesso.mjs";
import {
  appointmentStatusToEvent,
  proposalStatusToEvent,
  transition,
  withImmediateTx,
} from "./estados.mjs";
import { touchProblemFromNote } from "./problemas.mjs";
import { ESPECIALIDADE_PADRAO } from "./especialidades-odonto.mjs";
import { decryptSecret, encryptSecret } from "./secrets.mjs";
import {
  IcpError,
  describeIcpNotice,
  getSignerProvidersCatalog,
  signCanonicalPayload,
  validateCertificateAndKey,
  verifyDocumentSignature,
} from "./icp.mjs";
import {
  PRESCRIPTION_TYPES,
  PRESCRIPTION_TYPE_META,
  evaluateControlledPrescription,
  searchDcbCatalog,
} from "./dcb.mjs";

export const PATIENT_STAGES = [
  { key: "lead_site", label: "Lead do Site", order: 0 },
  { key: "agendado", label: "Agendado", order: 1 },
  { key: "confirmado", label: "Confirmado (Pix)", order: 2 },
  { key: "avaliado", label: "Avaliado", order: 3 },
  { key: "em_tratamento", label: "Em Tratamento", order: 4 },
  { key: "retorno_vip", label: "Retorno VIP", order: 5 },
];

const STAGE_KEYS = new Set(PATIENT_STAGES.map((s) => s.key));
const STAGE_ORDER = Object.fromEntries(PATIENT_STAGES.map((s) => [s.key, s.order]));

const APPOINTMENT_STATUSES = new Set([
  "scheduled",
  "confirmed",
  "waiting",
  "called",
  "in_progress",
  "completed",
  "no_show",
  "cancelled",
  "blocked",
]);

const APPOINTMENT_KINDS = new Set(["consultation", "return", "fit_in", "block"]);

const NOTE_TYPES = new Set([
  "evolution",
  "anamnesis",
  "prescription",
  "certificate",
  "exam_request",
]);

const PROPOSAL_STATUSES = new Set([
  "draft",
  "sent",
  "viewed",
  "accepted",
  "declined",
  "expired",
]);

function formatMoneyBr(cents) {
  const value = Number(cents || 0) / 100;
  return value.toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

function formatDateBrShort(dateStr) {
  if (!dateStr || typeof dateStr !== "string") return "";
  const parts = dateStr.slice(0, 10).split("-");
  if (parts.length !== 3) return dateStr;
  return `${parts[2]}/${parts[1]}`;
}

function formatTimeFromIso(isoStr) {
  const sp = toSaoPauloIso(isoStr);
  if (!sp) return "";
  return sp.slice(11, 16);
}

function formatDateFromIso(isoStr) {
  const sp = toSaoPauloIso(isoStr);
  if (!sp) return "";
  return sp.slice(0, 10);
}

function buildWhatsAppUrl(phone, message) {
  const digits = normalizePhoneDigits(phone);
  if (!digits) return "";
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

const getBaseOrigin = (req) => origemDoPainel(req);

function sanitizeTags(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const clean = String(item || "").trim().slice(0, 40);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 20) break;
  }
  return out;
}

function sanitizePrescriptionItems(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      const activeIngredient = String(item?.activeIngredient || "").trim().slice(0, 160);
      const medication = String(item?.medication || item?.name || item?.drug || activeIngredient || "").trim().slice(0, 160);
      const rawType = String(item?.prescriptionType || "simples").trim();
      const prescriptionType = PRESCRIPTION_TYPES.has(rawType) ? rawType : "simples";
      return {
        medication,
        dcbCode: String(item?.dcbCode || "").trim().slice(0, 20),
        activeIngredient,
        concentration: String(item?.concentration || "").trim().slice(0, 60),
        pharmaceuticalForm: String(item?.pharmaceuticalForm || "").trim().slice(0, 60),
        dosage: String(item?.dosage || "").trim().slice(0, 120),
        route: String(item?.route || "").trim().slice(0, 40),
        frequency: String(item?.frequency || "").trim().slice(0, 120),
        duration: String(item?.duration || "").trim().slice(0, 120),
        quantity: String(item?.quantity || "").trim().slice(0, 60),
        continuousUse: Boolean(item?.continuousUse),
        prescriptionType,
        anvisaList: String(item?.anvisaList || "").trim().slice(0, 60),
        notificationNumber: String(item?.notificationNumber || "").trim().slice(0, 40),
        instructions: String(item?.instructions || "").trim().slice(0, 300),
        overrideReason: String(item?.overrideReason || "").trim().slice(0, 300),
      };
    })
    .filter((item) => item.medication.length > 0)
    .slice(0, 30);
}

function isRestrictedToOwnProfessional(req) {
  if (req.clinic?.professional_scope !== "own") return false;
  if (!req.professionalId) return false;
  const a = req.clinicAccesses || new Set();
  if (a.has("gestao") || a.has("recepcao") || a.has("enfermagem")) return false;
  return a.has("profissional");
}

function getActiveBreakGlass(db, clinicId, userId, patientId) {
  if (!userId || !patientId) return null;
  return db
    .prepare(`
      SELECT * FROM break_glass_access
      WHERE clinic_id = ? AND user_id = ? AND patient_id = ? AND expires_at > ?
      ORDER BY expires_at DESC LIMIT 1
    `)
    .get(clinicId, userId, patientId, new Date().toISOString()) || null;
}

function professionalCanAccessPatient(db, clinicId, professionalId, patientId) {
  if (!professionalId || !patientId) return false;
  const hasAppt = db
    .prepare("SELECT 1 FROM appointments WHERE clinic_id = ? AND professional_id = ? AND patient_id = ? LIMIT 1")
    .get(clinicId, professionalId, patientId);
  if (hasAppt) return true;
  const hasNote = db
    .prepare("SELECT 1 FROM clinical_notes WHERE clinic_id = ? AND professional_id = ? AND patient_id = ? LIMIT 1")
    .get(clinicId, professionalId, patientId);
  return Boolean(hasNote);
}

function formatClinicBrief(clinic) {
  if (!clinic) return null;
  return {
    id: clinic.id,
    slug: clinic.slug,
    name: clinic.name,
    cnpj: clinic.cnpj || "",
    professionalScope: clinic.professional_scope === "own" ? "own" : "clinic",
    clinicalIdleTimeoutMin: Number(clinic.clinical_idle_timeout_min ?? 15),
    require2faClinical: Boolean(clinic.require_2fa_clinical),
    logoUrl: clinic.logo_url || "",
    specialty: clinic.specialty,
    tagline: clinic.tagline,
    palette: clinic.palette,
    primaryColor: clinic.primary_color,
    phone: clinic.phone,
    whatsapp: clinic.whatsapp,
    email: clinic.email,
    address: clinic.address,
    city: clinic.city,
    state: clinic.state,
    avgTicketCents: clinic.avg_ticket_cents,
    depositRequired: Boolean(clinic.deposit_required),
    depositPolicy: clinic.deposit_policy,
    pixConfigured: Boolean(clinic.pix_key && clinic.pix_key.trim()),
    keyType: clinic.pix_key_type,
    isDemo: Boolean(clinic.is_demo),
  };
}

const VALID_UFS = new Set([
  "AC", "AL", "AP", "AM", "BA", "CE", "DF", "ES", "GO", "MA", "MT", "MS",
  "MG", "PA", "PB", "PR", "PE", "PI", "RJ", "RN", "RS", "RO", "RR", "SC", "SP", "SE", "TO",
]);

function sanitizeAddress(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { cep: "", street: "", number: "", complement: "", neighborhood: "", city: "", state: "" };
  }
  const st = String(raw.state || "").trim().toUpperCase().slice(0, 2);
  return {
    cep: String(raw.cep || "").replace(/\D/g, "").slice(0, 8),
    street: String(raw.street || "").trim().slice(0, 160),
    number: String(raw.number || "").trim().slice(0, 20),
    complement: String(raw.complement || "").trim().slice(0, 80),
    neighborhood: String(raw.neighborhood || "").trim().slice(0, 100),
    city: String(raw.city || "").trim().slice(0, 100),
    state: VALID_UFS.has(st) ? st : "",
  };
}

function formatAddressOneLine(addr) {
  if (!addr || typeof addr !== "object") return "";
  const a = sanitizeAddress(addr);
  const logradouro = [a.street, a.number].filter(Boolean).join(", ");
  const part1 = [logradouro, a.complement].filter(Boolean).join(" - ");
  const cidadeUf = [a.city, a.state].filter(Boolean).join("/");
  const part2 = [a.neighborhood, cidadeUf].filter(Boolean).join(", ");
  const cepFmt = a.cep.length === 8 ? "CEP " + a.cep.slice(0, 5) + "-" + a.cep.slice(5) : "";
  return [part1, part2, cepFmt].filter(Boolean).join(" · ");
}

function sanitizeEmergencyContact(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { name: "", relationship: "", phone: "", isLegalGuardian: false };
  }
  return {
    name: String(raw.name || "").trim().slice(0, 140),
    relationship: String(raw.relationship || "").trim().slice(0, 80),
    phone: String(raw.phone || "").trim().slice(0, 30),
    isLegalGuardian: Boolean(raw.isLegalGuardian),
  };
}

function sanitizeSpecialtyData(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  try {
    const serialized = JSON.stringify(raw);
    if (serialized.length > 65536) return {};
    return JSON.parse(serialized);
  } catch {
    return {};
  }
}

function formatProfessional(prof) {
  if (!prof) return null;
  return {
    id: prof.id,
    clinicId: prof.clinic_id,
    name: prof.name,
    role: prof.role,
    specialtyKey: prof.specialty_key || ESPECIALIDADE_PADRAO,
    registry: prof.registry,
    bio: prof.bio,
    avatarUrl: prof.avatar_url,
    roomName: prof.room_name,
    commissionPct: prof.commission_pct,
    slotIntervalMin: prof.slot_interval_min,
    schedule: safeJsonParse(prof.schedule_json, {}),
    active: Boolean(prof.active),
  };
}

function formatService(srv) {
  if (!srv) return null;
  return {
    id: srv.id,
    clinicId: srv.clinic_id,
    name: srv.name,
    category: srv.category,
    description: srv.description,
    durationMin: srv.duration_min,
    priceCents: srv.price_cents,
    depositCents: srv.deposit_cents,
    returnCycleDays: srv.return_cycle_days,
    featured: Boolean(srv.featured),
    active: Boolean(srv.active),
    sortOrder: srv.sort_order,
  };
}

function clinicalEncounter(body, current = {}) {
  const rawDate = body.encounterAt === undefined ? current.encounter_at : body.encounterAt;
  const modality = (body.encounterModality === undefined ? current.encounter_modality : body.encounterModality) || null;
  if (!rawDate && !modality) return { at: null, modality: null, acknowledgedAt: null };
  const hasIsoTimeZone = typeof rawDate === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(rawDate);
  const timestamp = hasIsoTimeZone ? Date.parse(rawDate) : NaN;
  const calendarDate = hasIsoTimeZone ? new Date(rawDate.slice(0, 10) + "T00:00:00Z") : new Date(NaN);
  if (!Number.isFinite(timestamp) || !Number.isFinite(calendarDate.getTime()) ||
      calendarDate.toISOString().slice(0, 10) !== rawDate.slice(0, 10) ||
      !["presencial", "telemedicina"].includes(modality)) {
    throw Object.assign(new Error("Informe uma data/hora com fuso e uma modalidade de atendimento válida."), {
      status: 400, code: "INVALID_ENCOUNTER",
    });
  }
  const at = new Date(timestamp).toISOString();
  let acknowledgedAt = null;
  if (modality === "telemedicina") {
    if (body.telemedicineAcknowledged === true) acknowledgedAt = new Date().toISOString();
    else if (at === current.encounter_at && modality === current.encounter_modality) {
      acknowledgedAt = current.telemedicine_acknowledged_at;
    }
    if (!acknowledgedAt) {
      throw Object.assign(new Error("Registre a ciência do paciente ou responsável sobre o teleatendimento."), {
        status: 400, code: "TELEMEDICINE_ACKNOWLEDGMENT_REQUIRED",
      });
    }
  }
  return { at, modality, acknowledgedAt };
}

function formatClinicalNote(row) {
  return {
    id: row.id,
    clinicId: row.clinic_id,
    patientId: row.patient_id,
    appointmentId: row.appointment_id || null,
    professionalId: row.professional_id || null,
    professionalName: row.professional_name || row.author_name || "",
    professionalRole: row.professional_role || "",
    professionalRegistry: row.professional_registry || "",
    authorName: row.author_name || "",
    noteType: row.note_type,
    title: row.title,
    subjective: row.subjective,
    objective: row.objective,
    assessment: row.assessment,
    plan: row.plan,
    content: row.content,
    cidCode: row.cid_code || "",
    cidLabel: row.cid_label || "",
    prescription: safeJsonParse(row.prescription_json, []),
    specialtyData: safeJsonParse(row.specialty_data_json, {}),
    // Registros antigos foram gravados como "signed" sem assinatura criptográfica.
    // Na API, "finalized" significa imutável no prontuário; assinatura digital
    // só é informada no recurso clinical_documents após verificação criptográfica.
    status: row.status === "draft" ? "draft" : "finalized",
    finalizedAt: row.finalized_at || (row.status === "draft" ? null : row.signed_at || row.created_at),
    finalizedByUserId: row.finalized_by_user_id || null,
    parentNoteId: row.parent_note_id || null,
    amendmentReason: row.amendment_reason || "",
    encounterAt: row.encounter_at || null,
    encounterModality: row.encounter_modality || null,
    telemedicineAcknowledgedAt: row.telemedicine_acknowledged_at || null,
    createdAt: row.created_at,
  };
}

function formatProposal(row, baseOrigin = "") {
  const items = safeJsonParse(row.items_json, []).map((it) => ({
    name: it.name || "",
    description: it.description || "",
    qty: Number(it.qty || 1),
    unitCents: Number(it.unit_cents ?? it.unitCents ?? 0),
  }));
  const publicPath = `/p/${row.token}`;
  const publicUrl = baseOrigin ? `${baseOrigin}${publicPath}` : publicPath;
  const patientName = row.patient_name || "";
  const patientPhone = row.patient_phone || "";
  const firstName = patientName.split(/\s+/)[0] || "ola";
  const whatsappShareUrl = patientPhone
    ? buildWhatsAppUrl(
        patientPhone,
        `Ola ${firstName}! Preparei sua proposta de tratamento (${row.title}) no valor de ${formatMoneyBr(row.final_cents)}. Voce pode revisar todos os detalhes e aprovar online por aqui: ${publicUrl}`,
      )
    : "";

  return {
    id: row.id,
    clinicId: row.clinic_id,
    patientId: row.patient_id,
    patientName,
    patientPhone,
    professionalId: row.professional_id || null,
    professionalName: row.professional_name || "",
    token: row.token,
    publicPath,
    publicUrl,
    whatsappShareUrl,
    title: row.title,
    summary: row.summary,
    items,
    totalCents: row.total_cents,
    discountCents: row.discount_cents,
    finalCents: row.final_cents,
    depositCents: row.deposit_cents,
    installmentsLabel: row.installments_label,
    guaranteeText: row.guarantee_text,
    status: row.status,
    pixTxid: row.pix_txid || "",
    pixPayload: row.pix_payload || "",
    validUntil: row.valid_until || null,
    sentAt: row.sent_at || null,
    viewedAt: row.viewed_at || null,
    acceptedAt: row.accepted_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function formatAppointmentRow(row, baseOrigin = "", clinicName = "") {
  const confirmPath = row.confirm_token ? `/confirmar/${row.confirm_token}` : null;
  const triagePath = row.triage_token ? `/triagem/${row.triage_token}` : null;
  const icsPath = row.confirm_token ? `/api/public/appointment/${row.confirm_token}/ics` : null;
  const confirmUrl = confirmPath && baseOrigin ? `${baseOrigin}${confirmPath}` : confirmPath;
  const triageUrl = triagePath && baseOrigin ? `${baseOrigin}${triagePath}` : triagePath;

  const firstName = String(row.patient_name || "").split(/\s+/)[0] || "paciente";
  const dateLabel = formatDateBrShort(formatDateFromIso(row.starts_at));
  const timeLabel = formatTimeFromIso(row.starts_at);
  const serviceLabel = row.service_name || row.title || "consulta";

  let whatsappMessage = `Ola ${firstName}! Aqui e da ${clinicName || "clinica"}. Passando para confirmar seu horario de ${serviceLabel} em ${dateLabel} as ${timeLabel}.`;
  if (confirmUrl) {
    whatsappMessage += ` Confirme em 1 clique aqui: ${confirmUrl}`;
  }
  if (row.deposit_cents > 0 && row.deposit_status === "pending") {
    whatsappMessage += ` (sinal de ${formatMoneyBr(row.deposit_cents)} abatido integralmente no atendimento).`;
  }

  return {
    id: row.id,
    clinicId: row.clinic_id,
    patientId: row.patient_id || null,
    professionalId: row.professional_id,
    serviceId: row.service_id || null,
    contractId: row.contract_id || null,
    kind: row.kind,
    title: row.title,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    date: formatDateFromIso(row.starts_at),
    time: formatTimeFromIso(row.starts_at),
    durationMin: row.duration_min,
    status: row.status,
    priceCents: row.price_cents,
    depositCents: row.deposit_cents,
    depositStatus: row.deposit_status,
    depositPaidAt: row.deposit_paid_at || null,
    pixTxid: row.pix_txid || "",
    pixPayload: row.pix_payload || "",
    confirmToken: row.confirm_token || null,
    triageToken: row.triage_token || null,
    confirmPath,
    triagePath,
    confirmUrl,
    triageUrl,
    icsPath,
    triageCompletedAt: row.triage_completed_at || null,
    confirmedAt: row.confirmed_at || null,
    checkedInAt: row.checked_in_at || null,
    calledAt: row.called_at || null,
    calledRoom: row.called_room || "",
    chiefComplaint: row.chief_complaint || "",
    desfecho: safeJsonParse(row.desfecho_json || "{}", {}),
    startedAt: row.started_at || null,
    finishedAt: row.finished_at || null,
    channel: row.channel || "admin",
    notes: row.notes || "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    patient: row.patient_id
      ? {
          id: row.patient_id,
          name: row.patient_name || "",
          phone: row.patient_phone || "",
          email: row.patient_email || "",
          stage: row.patient_stage || "",
          allergies: row.patient_allergies || "",
        }
      : null,
    professional: {
      id: row.professional_id,
      name: row.professional_name || "",
      role: row.professional_role || "",
      roomName: row.professional_room_name || "",
      avatarUrl: row.professional_avatar_url || "",
    },
    service: row.service_id
      ? {
          id: row.service_id,
          name: row.service_name || "",
          category: row.service_category || "",
          durationMin: row.service_duration_min ?? row.duration_min,
          priceCents: row.service_price_cents ?? row.price_cents,
          depositCents: row.service_deposit_cents ?? row.deposit_cents,
        }
      : null,
    whatsappConfirmUrl: row.patient_phone
      ? buildWhatsAppUrl(row.patient_phone, whatsappMessage)
      : "",
  };
}

function appendStageHistory(currentJson, { from, stage, note = "", by = "admin" }) {
  const history = safeJsonParse(currentJson, []);
  const list = Array.isArray(history) ? [...history] : [];
  list.push({
    from: from || null,
    stage,
    at: new Date().toISOString(),
    note: String(note || "").slice(0, 240),
    by,
  });
  return JSON.stringify(list.slice(-50));
}

function promotePatientStage(db, patientId, targetStage, note, by = "sistema") {
  if (!patientId || !STAGE_KEYS.has(targetStage)) return;
  const row = db
    .prepare("SELECT id, stage, stage_history_json FROM patients WHERE id = ? LIMIT 1")
    .get(patientId);
  if (!row) return;
  const currentOrder = STAGE_ORDER[row.stage] ?? -1;
  const targetOrder = STAGE_ORDER[targetStage] ?? -1;
  if (targetOrder <= currentOrder) return;

  const nowIso = new Date().toISOString();
  const nextHistory = appendStageHistory(row.stage_history_json, {
    from: row.stage,
    stage: targetStage,
    note,
    by,
  });
  db.prepare(
    "UPDATE patients SET stage = ?, stage_history_json = ?, updated_at = ? WHERE id = ?",
  ).run(targetStage, nextHistory, nowIso, patientId);
}

function findAppointmentConflict(
  db,
  clinicId,
  professionalId,
  startsIso,
  endsIso,
  excludeId = null,
) {
  const startMs = new Date(startsIso).getTime();
  const endMs = new Date(endsIso).getTime();
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
    return { invalid: true };
  }

  const dayStr = formatDateFromIso(startsIso);
  const rangeStart = `${addDaysToDateStr(dayStr, -1)}T00:00:00`;
  const rangeEnd = `${addDaysToDateStr(dayStr, 1)}T23:59:59`;

  const candidates = db
    .prepare(`
      SELECT a.id, a.kind, a.title, a.starts_at, a.ends_at, a.status, p.name AS patient_name
      FROM appointments a
      LEFT JOIN patients p ON p.id = a.patient_id
      WHERE a.clinic_id = ?
        AND a.professional_id = ?
        AND a.status NOT IN ('cancelled', 'no_show')
        AND a.starts_at >= ?
        AND a.starts_at <= ?
    `)
    .all(clinicId, professionalId, rangeStart, rangeEnd);

  for (const item of candidates) {
    if (excludeId && item.id === excludeId) continue;
    const cStart = new Date(item.starts_at).getTime();
    const cEnd = new Date(item.ends_at).getTime();
    if (Number.isNaN(cStart) || Number.isNaN(cEnd)) continue;
    if (startMs < cEnd && cStart < endMs) {
      return { conflict: item };
    }
  }
  return { conflict: null };
}

function countContextRiskActions(db, clinicId) {
  const todayStr = getSaoPauloTodayDateStr();
  const next7dDate = addDaysToDateStr(todayStr, 7);
  const nowMs = Date.now();
  const next48hMs = nowMs + 48 * 60 * 60 * 1000;
  const threeDaysAgoIso = new Date(nowMs - 3 * 24 * 60 * 60 * 1000).toISOString();
  const overdueCutoffIso = `${addDaysToDateStr(todayStr, -150)}T23:59:59`;

  const appts = db
    .prepare(`
      SELECT id, status, deposit_cents, deposit_status, starts_at, patient_id
      FROM appointments
      WHERE clinic_id = ?
        AND kind != 'block'
        AND status NOT IN ('cancelled', 'no_show', 'completed')
        AND substr(starts_at, 1, 10) >= ?
        AND substr(starts_at, 1, 10) <= ?
    `)
    .all(clinicId, todayStr, next7dDate);

  let count = 0;
  for (const r of appts) {
    if (!r.patient_id) continue;
    const ms = new Date(r.starts_at).getTime();
    const isRisk = r.status === "scheduled" || (Number(r.deposit_cents || 0) > 0 && r.deposit_status === "pending");
    if (isRisk && !Number.isNaN(ms) && ms <= next48hMs) count += 1;
    if (r.status === "waiting" && r.starts_at.slice(0, 10) === todayStr) count += 1;
  }

  const stalled =
    db
      .prepare(`
        SELECT COUNT(*) AS n
        FROM proposals pr
        JOIN patients p ON p.id = pr.patient_id
        WHERE pr.clinic_id = ?
          AND (pr.status = 'viewed' OR (pr.status = 'sent' AND COALESCE(pr.sent_at, pr.created_at) <= ?))
      `)
      .get(clinicId, threeDaysAgoIso)?.n || 0;
  count += Number(stalled);

  if (count < 18) {
    const overdue =
      db
        .prepare(`
          SELECT COUNT(*) AS n
          FROM patients p
          WHERE p.clinic_id = ?
            AND p.last_visit_at IS NOT NULL
            AND p.last_visit_at <= ?
            AND NOT EXISTS (
              SELECT 1 FROM appointments a
              WHERE a.patient_id = p.id AND a.starts_at >= ? AND a.status NOT IN ('cancelled', 'no_show')
            )
        `)
        .get(clinicId, overdueCutoffIso, `${todayStr}T00:00:00`)?.n || 0;
    count = Math.min(18, count + Number(overdue));
  }
  return count;
}

export function createAdminRouter(db) {
  const router = express.Router();
  const requireAuth = createRequireAuth(db);

  router.use(requireAuth);

  // Clinica ativa: somente clinicas em que o usuario logado e membro.
  router.use(createActiveClinicMiddleware(db));

  /**
   * GET /api/admin/context
   * Retorna contexto completo da clinica ativa, lista de clinicas, equipe e servicos.
   */
  router.get("/context", (req, res) => {
    const clinic = req.clinic;
    const clinics = listClinicsForUser(db, req.user.id);

    const professionals = db
      .prepare("SELECT * FROM professionals WHERE clinic_id = ? ORDER BY active DESC, created_at ASC")
      .all(clinic.id)
      .map(formatProfessional);

    const services = db
      .prepare("SELECT * FROM services WHERE clinic_id = ? ORDER BY active DESC, sort_order ASC, created_at ASC")
      .all(clinic.id)
      .map(formatService);

    return res.json({
      user: req.user,
      clinic: formatClinicBrief(clinic),
      clinics,
      professionals,
      services,
      stages: PATIENT_STAGES,
      primeiroAcesso: statusPrimeiroAcesso(db, req),
      riskCount: countContextRiskActions(db, clinic.id),
    });
  });

  /**
   * GET /api/admin/overview
   * Raio-X: caixa garantido, dinheiro em risco, no-show evitado,
   * serie real de 14 dias, funil CRM e fila de acao imediata.
   */
  router.get("/overview", (req, res) => {
    const clinic = req.clinic;
    const baseOrigin = getBaseOrigin(req);
    const daysParam = Math.min(90, Math.max(7, Number(req.query.days || 14)));
    const todayStr = getSaoPauloTodayDateStr();
    const startSeriesDate = addDaysToDateStr(todayStr, -(daysParam - 1));
    const start30dDate = addDaysToDateStr(todayStr, -29);
    const next7dDate = addDaysToDateStr(todayStr, 7);
    const nowMs = Date.now();
    const next48hMs = nowMs + 48 * 60 * 60 * 1000;
    const threeDaysAgoMs = nowMs - 3 * 24 * 60 * 60 * 1000;

    // 1. Receitas pagas ultimos 30 dias
    const received30dCents =
      db
        .prepare(`
          SELECT COALESCE(SUM(amount_cents), 0) AS total
          FROM transactions
          WHERE clinic_id = ?
            AND type = 'income'
            AND status = 'paid'
            AND due_date >= ?
        `)
        .get(clinic.id, start30dDate)?.total || 0;

    const depositsPaid30dCents =
      db
        .prepare(`
          SELECT COALESCE(SUM(amount_cents), 0) AS total
          FROM transactions
          WHERE clinic_id = ?
            AND type = 'income'
            AND category = 'sinal_pix'
            AND status = 'paid'
            AND due_date >= ?
        `)
        .get(clinic.id, start30dDate)?.total || 0;

    const pendingDepositsCents =
      db
        .prepare(`
          SELECT COALESCE(SUM(amount_cents), 0) AS total
          FROM transactions
          WHERE clinic_id = ?
            AND type = 'income'
            AND category = 'sinal_pix'
            AND status = 'pending'
        `)
        .get(clinic.id)?.total || 0;

    // 2. Consultas futuras e recentes com joins
    const allRecentAndFutureAppts = db
      .prepare(`
        SELECT
          a.*,
          p.name AS patient_name, p.phone AS patient_phone, p.email AS patient_email,
          p.stage AS patient_stage, p.allergies AS patient_allergies,
          pr.name AS professional_name, pr.role AS professional_role,
          pr.room_name AS professional_room_name, pr.avatar_url AS professional_avatar_url,
          s.name AS service_name, s.category AS service_category,
          s.duration_min AS service_duration_min, s.price_cents AS service_price_cents,
          s.deposit_cents AS service_deposit_cents
        FROM appointments a
        LEFT JOIN patients p ON p.id = a.patient_id
        LEFT JOIN professionals pr ON pr.id = a.professional_id
        LEFT JOIN services s ON s.id = a.service_id
        WHERE a.clinic_id = ?
          AND a.starts_at >= ?
        ORDER BY a.starts_at ASC
      `)
      .all(clinic.id, `${start30dDate}T00:00:00`);

    let futureConfirmedRemainingCents = 0;
    let futureConfirmedCount = 0;
    let unconfirmedAppointmentsCents = 0;
    let unconfirmedAppointmentsCount = 0;
    let protectedAppointmentsCount = 0;
    let protectedValueCents = 0;
    let actualNoShowCount = 0;
    let actualNoShowLossCents = 0;
    let completed30dCount = 0;

    const todayAppointments = [];
    const immediateActions = [];

    for (const row of allRecentAndFutureAppts) {
      if (row.kind === "block") continue;
      const dateStr = formatDateFromIso(row.starts_at);
      const startMs = new Date(row.starts_at).getTime();
      const priceCents = Number(row.price_cents || 0);
      const depositCents = Number(row.deposit_cents || 0);

      if (dateStr === todayStr) {
        todayAppointments.push(formatAppointmentRow(row, baseOrigin, clinic.name));
      }

      if (row.status === "no_show") {
        actualNoShowCount += 1;
        actualNoShowLossCents += priceCents;
      }
      if (row.status === "completed") {
        completed30dCount += 1;
      }

      if (row.deposit_status === "paid" && row.status !== "cancelled" && row.status !== "no_show") {
        protectedAppointmentsCount += 1;
        protectedValueCents += priceCents;
      }

      // Consultas futuras / de hoje ativas
      if (
        dateStr >= todayStr &&
        !["cancelled", "no_show", "completed"].includes(row.status)
      ) {
        if (
          row.deposit_status === "paid" ||
          ["confirmed", "waiting", "called", "in_progress"].includes(row.status)
        ) {
          futureConfirmedCount += 1;
          const alreadyPaidDeposit = row.deposit_status === "paid" ? depositCents : 0;
          futureConfirmedRemainingCents += Math.max(0, priceCents - alreadyPaidDeposit);
        }

        // Em risco: proximos 7 dias ainda 'scheduled' ou com sinal Pix pendente
        if (
          dateStr <= next7dDate &&
          (row.status === "scheduled" || (depositCents > 0 && row.deposit_status === "pending"))
        ) {
          unconfirmedAppointmentsCount += 1;
          unconfirmedAppointmentsCents += priceCents;

          if (startMs <= next48hMs && row.patient_id) {
            const formatted = formatAppointmentRow(row, baseOrigin, clinic.name);
            immediateActions.push({
              id: `act_appt_${row.id}`,
              kind: row.deposit_status === "pending" && depositCents > 0 ? "pending_deposit" : "unconfirmed_24h",
              priority: "high",
              title:
                row.deposit_status === "pending" && depositCents > 0
                  ? `Sinal Pix pendente · ${row.patient_name || "Paciente"}`
                  : `Confirmar horario · ${row.patient_name || "Paciente"}`,
              subtitle: `${row.service_name || row.title || "Consulta"} em ${formatDateBrShort(dateStr)} as ${formatTimeFromIso(row.starts_at)} com ${row.professional_name || "equipe"}`,
              valueCents: priceCents,
              depositCents,
              patientId: row.patient_id,
              patientName: row.patient_name || "",
              patientPhone: row.patient_phone || "",
              appointmentId: row.id,
              proposalId: null,
              actionLabel:
                row.deposit_status === "pending" && depositCents > 0
                  ? "Cobrar sinal no WhatsApp"
                  : "Confirmar no WhatsApp",
              whatsappUrl: formatted.whatsappConfirmUrl,
              linkPath: "/admin/agenda",
            });
          }
        }

        // Sala de espera aguardando chamada na TV
        if (row.status === "waiting" && dateStr === todayStr && row.patient_id) {
          immediateActions.push({
            id: `act_wait_${row.id}`,
            kind: "waiting_room",
            priority: "high",
            title: `Na recepcao aguardando · ${row.patient_name || "Paciente"}`,
            subtitle: `Check-in feito · ${row.service_name || row.title || "Consulta"} (${row.professional_room_name || "Consultorio"})`,
            valueCents: priceCents,
            depositCents,
            patientId: row.patient_id,
            patientName: row.patient_name || "",
            patientPhone: row.patient_phone || "",
            appointmentId: row.id,
            proposalId: null,
            actionLabel: "Chamar na TV",
            whatsappUrl: "",
            linkPath: "/admin/agenda",
          });
        }
      }
    }

    // 3. Propostas abertas / paradas (> 3 dias sem aceite)
    const openProposals = db
      .prepare(`
        SELECT pr.*, p.name AS patient_name, p.phone AS patient_phone
        FROM proposals pr
        JOIN patients p ON p.id = pr.patient_id
        WHERE pr.clinic_id = ?
          AND pr.status IN ('sent', 'viewed')
        ORDER BY pr.final_cents DESC, pr.created_at ASC
      `)
      .all(clinic.id);

    let stalledProposalsCount = 0;
    let stalledProposalsCents = 0;

    for (const prop of openProposals) {
      const refTime = new Date(prop.sent_at || prop.created_at).getTime();
      const isStalled = !Number.isNaN(refTime) && refTime <= threeDaysAgoMs;
      stalledProposalsCount += 1;
      stalledProposalsCents += Number(prop.final_cents || 0);

      if (isStalled || prop.status === "viewed") {
        const formattedProp = formatProposal(prop, baseOrigin);
        const daysWaiting = Math.max(
          1,
          Math.floor((nowMs - (Number.isNaN(refTime) ? nowMs : refTime)) / (24 * 60 * 60 * 1000)),
        );
        immediateActions.push({
          id: `act_prop_${prop.id}`,
          kind: "stalled_proposal",
          priority: daysWaiting >= 3 ? "high" : "medium",
          title: `Orcamento parado ha ${daysWaiting}d · ${prop.patient_name}`,
          subtitle: `${prop.title} (${prop.status === "viewed" ? "visualizou e nao fechou" : "aguardando resposta"})`,
          valueCents: Number(prop.final_cents || 0),
          depositCents: Number(prop.deposit_cents || 0),
          patientId: prop.patient_id,
          patientName: prop.patient_name,
          patientPhone: prop.patient_phone,
          appointmentId: null,
          proposalId: prop.id,
          actionLabel: "Resgatar no WhatsApp",
          whatsappUrl: buildWhatsAppUrl(
            prop.patient_phone,
            `Ola ${prop.patient_name.split(/\s+/)[0]}! Vi que voce recebeu a proposta de ${prop.title} (${formatMoneyBr(prop.final_cents)}). Ficou alguma duvida sobre o protocolo ou condicao no Pix? Posso reservar seu horario esta semana: ${formattedProp.publicUrl}`,
          ),
          linkPath: `/admin/pacientes?id=${prop.patient_id}`,
        });
      }
    }

    // 4. Retornos vencidos (pacientes com ultima visita > 150 dias sem consulta futura)
    const defaultCycleDays = 150;
    const overdueCutoffIso = `${addDaysToDateStr(todayStr, -defaultCycleDays)}T23:59:59`;
    const overduePatients = db
      .prepare(`
        SELECT p.*
        FROM patients p
        WHERE p.clinic_id = ?
          AND p.last_visit_at IS NOT NULL
          AND p.last_visit_at <= ?
          AND NOT EXISTS (
            SELECT 1 FROM appointments a
            WHERE a.patient_id = p.id
              AND a.starts_at >= ?
              AND a.status NOT IN ('cancelled', 'no_show')
          )
        ORDER BY p.last_visit_at ASC
      `)
      .all(clinic.id, overdueCutoffIso, `${todayStr}T00:00:00`);

    let overdueReturnsCount = 0;
    let overdueReturnsCents = 0;

    for (const pat of overduePatients) {
      const estValue = Math.max(Number(pat.estimated_value_cents || 0), Number(clinic.avg_ticket_cents || 35000));
      overdueReturnsCount += 1;
      overdueReturnsCents += estValue;

      const lastMs = new Date(pat.last_visit_at).getTime();
      const daysSince = Number.isNaN(lastMs)
        ? defaultCycleDays
        : Math.max(defaultCycleDays, Math.floor((nowMs - lastMs) / (24 * 60 * 60 * 1000)));

      if (immediateActions.length < 18) {
        immediateActions.push({
          id: `act_ret_${pat.id}`,
          kind: "overdue_return",
          priority: "medium",
          title: `Retorno vencido (${daysSince}d) · ${pat.name}`,
          subtitle: `Ultima visita em ${formatDateBrShort(formatDateFromIso(pat.last_visit_at))} · potencial de reativacao`,
          valueCents: estValue,
          depositCents: 0,
          patientId: pat.id,
          patientName: pat.name,
          patientPhone: pat.phone,
          appointmentId: null,
          proposalId: null,
          actionLabel: "Chamar para retorno",
          whatsappUrl: buildWhatsAppUrl(
            pat.phone,
            `Ola ${pat.name.split(/\s+/)[0]}! Ja faz cerca de ${Math.round(daysSince / 30)} meses desde seu ultimo acompanhamento na ${clinic.name}. Que tal garantir sua revisao desta semana? Link direto da agenda: ${baseOrigin}/c/${clinic.slug}`,
          ),
          linkPath: `/admin/pacientes?id=${pat.id}`,
        });
      }
    }

    // 5. No-show evitado & recuperacoes registradas
    const totalCompletedAndNoShow = completed30dCount + actualNoShowCount;
    const noShowRatePct =
      totalCompletedAndNoShow > 0
        ? Number(((actualNoShowCount / totalCompletedAndNoShow) * 100).toFixed(1))
        : 0;
    const noShowAvoidedCents = Math.round(protectedValueCents * 0.28);
    const totalEligibleConsults = allRecentAndFutureAppts.filter(
      (a) => a.kind !== "block" && a.status !== "cancelled",
    ).length;
    const depositProtectionRatePct =
      totalEligibleConsults > 0
        ? Number(((protectedAppointmentsCount / totalEligibleConsults) * 100).toFixed(1))
        : 0;

    const recoveredTotalCents =
      db
        .prepare("SELECT COALESCE(SUM(recovered_cents), 0) AS total FROM recovery_actions WHERE clinic_id = ?")
        .get(clinic.id)?.total || 0;

    const guaranteedCashCents = received30dCents + futureConfirmedRemainingCents;
    const moneyAtRiskCents =
      unconfirmedAppointmentsCents + stalledProposalsCents + overdueReturnsCents;

    // 6. Serie real dos ultimos N dias (padrao 14 dias)
    const seriesMap = new Map();
    for (let i = 0; i < daysParam; i++) {
      const dateStr = addDaysToDateStr(startSeriesDate, i);
      seriesMap.set(dateStr, {
        date: dateStr,
        label: formatDateBrShort(dateStr),
        total: 0,
        completed: 0,
        confirmed: 0,
        scheduled: 0,
        noShow: 0,
        revenuePaidCents: 0,
        bookedValueCents: 0,
        confirmedCents: 0,
        depositsPaidCents: 0,
        noShowAvoidedCents: 0,
        noShowLostCents: 0,
      });
    }

    for (const row of allRecentAndFutureAppts) {
      if (row.kind === "block" || row.status === "cancelled") continue;
      const d = formatDateFromIso(row.starts_at);
      const bucket = seriesMap.get(d);
      if (!bucket) continue;
      const priceCents = Number(row.price_cents || 0);
      bucket.total += 1;
      bucket.bookedValueCents += priceCents;
      if (row.status === "completed") {
        bucket.completed += 1;
        bucket.confirmedCents += priceCents;
      } else if (row.status === "no_show") {
        bucket.noShow += 1;
        bucket.noShowLostCents += priceCents;
      } else if (row.status === "scheduled") {
        bucket.scheduled += 1;
      } else {
        bucket.confirmed += 1;
        bucket.confirmedCents += priceCents;
      }
      if (row.deposit_status === "paid" && row.status !== "no_show") {
        bucket.noShowAvoidedCents += Math.round(priceCents * 0.28);
      }
    }

    const txSeriesRows = db
      .prepare(`
        SELECT due_date, category, status, amount_cents
        FROM transactions
        WHERE clinic_id = ?
          AND type = 'income'
          AND status = 'paid'
          AND due_date >= ?
          AND due_date <= ?
      `)
      .all(clinic.id, startSeriesDate, todayStr);

    for (const tx of txSeriesRows) {
      const bucket = seriesMap.get(String(tx.due_date || "").slice(0, 10));
      if (!bucket) continue;
      bucket.revenuePaidCents += Number(tx.amount_cents || 0);
      if (tx.category === "sinal_pix") {
        bucket.depositsPaidCents += Number(tx.amount_cents || 0);
      }
    }

    const series14d = Array.from(seriesMap.values()).map((bucket) => ({
      ...bucket,
      confirmedCents: Math.max(bucket.confirmedCents, bucket.revenuePaidCents),
    }));

    // 7. Funil CRM real por etapa
    const funnelRows = db
      .prepare(`
        SELECT stage, COUNT(*) AS count, COALESCE(SUM(estimated_value_cents), 0) AS total_cents
        FROM patients
        WHERE clinic_id = ?
        GROUP BY stage
      `)
      .all(clinic.id);
    const funnelMap = new Map(funnelRows.map((r) => [r.stage, r]));
    const funnel = PATIENT_STAGES.map((st) => ({
      key: st.key,
      label: st.label,
      count: funnelMap.get(st.key)?.count || 0,
      estimatedValueCents: funnelMap.get(st.key)?.total_cents || 0,
    }));

    // 8. Resumo do dia
    const todaySummary = {
      date: todayStr,
      total: todayAppointments.length,
      confirmed: todayAppointments.filter((a) =>
        ["confirmed", "waiting", "called", "in_progress"].includes(a.status),
      ).length,
      waiting: todayAppointments.filter((a) => a.status === "waiting").length,
      called: todayAppointments.filter((a) => a.status === "called").length,
      completed: todayAppointments.filter((a) => a.status === "completed").length,
      scheduled: todayAppointments.filter((a) => a.status === "scheduled").length,
      noShow: todayAppointments.filter((a) => a.status === "no_show").length,
      expectedRevenueCents: todayAppointments
        .filter((a) => !["cancelled", "no_show"].includes(a.status))
        .reduce((acc, a) => acc + Number(a.priceCents || 0), 0),
      guaranteedCents: todayAppointments
        .filter(
          (a) =>
            !["cancelled", "no_show"].includes(a.status) &&
            (a.depositStatus === "paid" || ["confirmed", "waiting", "called", "completed"].includes(a.status)),
        )
        .reduce((acc, a) => acc + Number(a.priceCents || 0), 0),
      appointments: todayAppointments,
    };

    immediateActions.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority === "high" ? -1 : 1;
      return Number(b.valueCents || 0) - Number(a.valueCents || 0);
    });

    return res.json({
      clinic: formatClinicBrief(clinic),
      generatedAt: new Date().toISOString(),
      kpis: {
        guaranteedCashCents,
        received30dCents,
        futureConfirmedCents: futureConfirmedRemainingCents,
        futureConfirmedCount,
        depositsPaid30dCents,
        pendingDepositsCents,
        moneyAtRiskCents,
        moneyAtRiskBreakdown: {
          unconfirmedAppointments: {
            count: unconfirmedAppointmentsCount,
            cents: unconfirmedAppointmentsCents,
          },
          stalledProposals: {
            count: stalledProposalsCount,
            cents: stalledProposalsCents,
          },
          overdueReturns: {
            count: overdueReturnsCount,
            cents: overdueReturnsCents,
          },
        },
        noShowAvoidedCents,
        protectedAppointmentsCount,
        protectedValueCents,
        depositProtectionRatePct,
        actualNoShowCount,
        actualNoShowLossCents,
        noShowRatePct,
        recoveredTotalCents,
      },
      today: todaySummary,
      series14d,
      funnel,
      immediateActions: immediateActions.slice(0, 12),
    });
  });

  // =========================================================================
  // AGENDA BLINDADA (CRUD + CHECK-IN + CHAMAR NA TV + CONFIRMAR SINAL PIX)
  // =========================================================================

  /**
   * GET /api/admin/appointments
   */
  router.get("/appointments", (req, res) => {
    const clinic = req.clinic;
    const baseOrigin = getBaseOrigin(req);
    const todayStr = getSaoPauloTodayDateStr();

    const singleDate = String(req.query.date || "").trim();
    const fromParam = singleDate || String(req.query.from || addDaysToDateStr(todayStr, -1)).trim();
    const toParam = singleDate || String(req.query.to || addDaysToDateStr(todayStr, 14)).trim();
    const professionalId = String(req.query.professionalId || "").trim();
    const statusFilter = String(req.query.status || "").trim();
    const kindFilter = String(req.query.kind || "").trim();
    const search = String(req.query.search || "").trim().toLowerCase();

    const fromIso = fromParam.includes("T") ? fromParam : `${fromParam}T00:00:00`;
    const toIso = toParam.includes("T") ? toParam : `${toParam}T23:59:59`;

    const conditions = ["a.clinic_id = ?", "a.starts_at >= ?", "a.starts_at <= ?"];
    const params = [clinic.id, fromIso, toIso];
    const restrictedProf = isRestrictedToOwnProfessional(req);

    if (restrictedProf) {
      conditions.push("(a.professional_id = ? OR EXISTS (SELECT 1 FROM break_glass_access bg WHERE bg.clinic_id = a.clinic_id AND bg.user_id = ? AND bg.patient_id = a.patient_id AND bg.expires_at > ?))");
      params.push(req.professionalId, req.user?.id || "", new Date().toISOString());
    } else if (professionalId) {
      conditions.push("a.professional_id = ?");
      params.push(professionalId);
    }
    if (statusFilter && statusFilter !== "all") {
      conditions.push("a.status = ?");
      params.push(statusFilter);
    }
    if (kindFilter && kindFilter !== "all") {
      conditions.push("a.kind = ?");
      params.push(kindFilter);
    }

    const rows = db
      .prepare(`
        SELECT
          a.*,
          p.name AS patient_name, p.phone AS patient_phone, p.email AS patient_email,
          p.stage AS patient_stage, p.allergies AS patient_allergies,
          pr.name AS professional_name, pr.role AS professional_role,
          pr.room_name AS professional_room_name, pr.avatar_url AS professional_avatar_url,
          s.name AS service_name, s.category AS service_category,
          s.duration_min AS service_duration_min, s.price_cents AS service_price_cents,
          s.deposit_cents AS service_deposit_cents
        FROM appointments a
        LEFT JOIN patients p ON p.id = a.patient_id
        LEFT JOIN professionals pr ON pr.id = a.professional_id
        LEFT JOIN services s ON s.id = a.service_id
        WHERE ${conditions.join(" AND ")}
        ORDER BY a.starts_at ASC
      `)
      .all(...params);

    let appointments = rows.map((r) => formatAppointmentRow(r, baseOrigin, clinic.name));
    if (search) {
      appointments = appointments.filter((a) => {
        const hay = [
          a.title,
          a.patient?.name,
          a.patient?.phone,
          a.professional?.name,
          a.service?.name,
          a.notes,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        return hay.includes(search);
      });
    }

    const professionals = db
      .prepare("SELECT * FROM professionals WHERE clinic_id = ? AND active = 1 ORDER BY created_at ASC")
      .all(clinic.id)
      .map(formatProfessional);

    const services = db
      .prepare("SELECT * FROM services WHERE clinic_id = ? AND active = 1 ORDER BY sort_order ASC, created_at ASC")
      .all(clinic.id)
      .map(formatService);

    const counts = {
      total: appointments.length,
      scheduled: appointments.filter((a) => a.status === "scheduled").length,
      confirmed: appointments.filter((a) => a.status === "confirmed").length,
      waiting: appointments.filter((a) => a.status === "waiting").length,
      called: appointments.filter((a) => a.status === "called").length,
      completed: appointments.filter((a) => a.status === "completed").length,
      noShow: appointments.filter((a) => a.status === "no_show").length,
      blocked: appointments.filter((a) => a.kind === "block" || a.status === "blocked").length,
      pendingDeposit: appointments.filter(
        (a) => a.depositCents > 0 && a.depositStatus === "pending" && a.status !== "cancelled",
      ).length,
    };

    return res.json({
      range: { from: fromParam, to: toParam },
      counts,
      appointments,
      professionals,
      services,
    });
  });

  /**
   * GET /api/admin/appointments/:id
   */
  router.get("/appointments/:id", (req, res) => {
    const clinic = req.clinic;
    const baseOrigin = getBaseOrigin(req);
    const row = db
      .prepare(`
        SELECT
          a.*,
          p.name AS patient_name, p.phone AS patient_phone, p.email AS patient_email,
          p.stage AS patient_stage, p.allergies AS patient_allergies,
          pr.name AS professional_name, pr.role AS professional_role,
          pr.room_name AS professional_room_name, pr.avatar_url AS professional_avatar_url,
          s.name AS service_name, s.category AS service_category,
          s.duration_min AS service_duration_min, s.price_cents AS service_price_cents,
          s.deposit_cents AS service_deposit_cents
        FROM appointments a
        LEFT JOIN patients p ON p.id = a.patient_id
        LEFT JOIN professionals pr ON pr.id = a.professional_id
        LEFT JOIN services s ON s.id = a.service_id
        WHERE a.id = ? AND a.clinic_id = ?
        LIMIT 1
      `)
      .get(req.params.id, clinic.id);

    if (!row) {
      return res.status(404).json({ error: "Agendamento nao encontrado.", code: "NOT_FOUND" });
    }
    if (isRestrictedToOwnProfessional(req) && row.professional_id !== req.professionalId) {
      const bg = row.patient_id ? getActiveBreakGlass(db, clinic.id, req.user?.id, row.patient_id) : null;
      if (!bg) {
        return res.status(403).json({
          error: "Acesso restrito aos próprios agendamentos conforme política de visibilidade da clínica.",
          code: "PROFESSIONAL_SCOPE_RESTRICTED",
          breakGlassAvailable: Boolean(row.patient_id),
        });
      }
    }
    return res.json({ appointment: formatAppointmentRow(row, baseOrigin, clinic.name) });
  });

  /**
   * POST /api/admin/appointments
   * Cria consulta, retorno, encaixe ou bloqueio na agenda.
   */
  router.post("/appointments", async (req, res, next) => {
    try {
      const clinic = req.clinic;
      const baseOrigin = getBaseOrigin(req);
      const body = req.body || {};

      const kind = APPOINTMENT_KINDS.has(body.kind) ? body.kind : "consultation";
      const professionalId = String(body.professionalId || "").trim();
      const allowOverlap = Boolean(body.allowOverlap);

      if (!professionalId) {
        return res.status(400).json({
          error: "Selecione o profissional responsavel.",
          code: "MISSING_PROFESSIONAL",
        });
      }

      const professional = db
        .prepare("SELECT * FROM professionals WHERE id = ? AND clinic_id = ? LIMIT 1")
        .get(professionalId, clinic.id);
      if (!professional) {
        return res.status(404).json({
          error: "Profissional nao encontrado nesta clinica.",
          code: "PROFESSIONAL_NOT_FOUND",
        });
      }

      let rawStarts = body.startsAt;
      if (!rawStarts && body.date && body.time) {
        rawStarts = `${String(body.date).trim()}T${String(body.time).trim()}:00-03:00`;
      }
      const startsIso = toSaoPauloIso(rawStarts);
      if (!startsIso) {
        return res.status(400).json({
          error: "Informe data e horario validos (startsAt).",
          code: "INVALID_START_TIME",
        });
      }

      let service = null;
      if (body.serviceId && kind !== "block") {
        service = db
          .prepare("SELECT * FROM services WHERE id = ? AND clinic_id = ? LIMIT 1")
          .get(String(body.serviceId).trim(), clinic.id);
        if (!service) {
          return res.status(404).json({
            error: "Servico nao encontrado nesta clinica.",
            code: "SERVICE_NOT_FOUND",
          });
        }
      }

      const durationMin = Math.min(
        480,
        Math.max(10, Number(body.durationMin || service?.duration_min || (kind === "block" ? 60 : 45))),
      );
      const endsIso = body.endsAt
        ? toSaoPauloIso(body.endsAt)
        : toSaoPauloIso(new Date(new Date(startsIso).getTime() + durationMin * 60 * 1000));

      if (!endsIso || new Date(endsIso).getTime() <= new Date(startsIso).getTime()) {
        return res.status(400).json({
          error: "Horario final deve ser posterior ao horario inicial.",
          code: "INVALID_END_TIME",
        });
      }

      const nowIso = new Date().toISOString();
      const apptId = makeId("apt");

      if (kind === "block") {
        const title = String(body.title || "Bloqueio de agenda").trim().slice(0, 140);
        const notes = String(body.notes || "").trim().slice(0, 500);
        const conflictCheck = withImmediateTx(db, () => {
          if (!allowOverlap) {
            const check = findAppointmentConflict(db, clinic.id, professional.id, startsIso, endsIso);
            if (check.conflict) return check;
          }
          db.prepare(`
            INSERT INTO appointments (
              id, clinic_id, patient_id, professional_id, service_id,
              kind, title, starts_at, ends_at, duration_min, status,
              price_cents, deposit_cents, deposit_status, channel, notes,
              created_at, updated_at
            ) VALUES (?, ?, NULL, ?, NULL, 'block', ?, ?, ?, ?, 'blocked', 0, 0, 'none', 'admin', ?, ?, ?)
          `).run(apptId, clinic.id, professional.id, title, startsIso, endsIso, durationMin, notes, nowIso, nowIso);
          return null;
        });

        if (conflictCheck?.conflict) {
          return res.status(409).json({
            error: `Conflito de horario com "${conflictCheck.conflict.title || conflictCheck.conflict.patient_name || "outro agendamento"}" (${formatTimeFromIso(conflictCheck.conflict.starts_at)} - ${formatTimeFromIso(conflictCheck.conflict.ends_at)}). Use allowOverlap para forcar encaixe.`,
            code: "SLOT_CONFLICT",
            conflict: conflictCheck.conflict,
          });
        }

        const created = db
          .prepare(`
            SELECT a.*, pr.name AS professional_name, pr.role AS professional_role,
              pr.room_name AS professional_room_name, pr.avatar_url AS professional_avatar_url
            FROM appointments a
            LEFT JOIN professionals pr ON pr.id = a.professional_id
            WHERE a.id = ?
          `)
          .get(apptId);

        return res.status(201).json({
          appointment: formatAppointmentRow(created, baseOrigin, clinic.name),
        });
      }

      if (body.patientId) {
        const exists = db
          .prepare("SELECT id FROM patients WHERE id = ? AND clinic_id = ? LIMIT 1")
          .get(String(body.patientId).trim(), clinic.id);
        if (!exists) {
          return res.status(404).json({
            error: "Paciente nao encontrado nesta clinica.",
            code: "PATIENT_NOT_FOUND",
          });
        }
      } else {
        const pName = String(body.patientName || "").trim();
        const pPhone = normalizePhoneDigits(body.patientPhone || "");
        if (pName.length < 2 || pPhone.length < 10) {
          return res.status(400).json({
            error: "Selecione um paciente existente ou informe patientName e patientPhone.",
            code: "MISSING_PATIENT",
          });
        }
      }

      const priceCents = Math.max(0, Number(body.priceCents ?? service?.price_cents ?? clinic.avg_ticket_cents ?? 0));
      const depositCents = Math.max(
        0,
        Number(
          body.depositCents ??
            (clinic.deposit_required ? service?.deposit_cents ?? 0 : 0),
        ),
      );
      const depositPaid = Boolean(body.depositPaid);
      const depositStatus =
        depositCents <= 0 ? "none" : depositPaid ? "paid" : "pending";
      if (body.status !== undefined && !["scheduled", "confirmed"].includes(body.status)) {
        return res.status(APPOINTMENT_STATUSES.has(body.status) ? 409 : 400).json({
          error: "Novo agendamento deve iniciar como agendado ou confirmado.",
          code: APPOINTMENT_STATUSES.has(body.status) ? "INVALID_INITIAL_STATUS" : "INVALID_STATUS",
        });
      }
      const requestedStatus = body.status && ["scheduled", "confirmed"].includes(body.status)
        ? body.status
        : depositPaid
          ? "confirmed"
          : "scheduled";

      const title = String(body.title || service?.name || "Consulta").trim().slice(0, 140);
      const chiefComplaint = String(body.chiefComplaint || "").trim().slice(0, 400);
      const notes = String(body.notes || "").trim().slice(0, 1000);
      const channel = String(body.channel || "admin").trim().slice(0, 40);
      const confirmToken = `cnf_${makeToken(12)}`;
      const triageToken = `trg_${makeToken(12)}`;

      let pixTxid = "";
      let pixPayload = "";
      let pixQrDataUrl = null;
      if (depositCents > 0 && clinic.pix_key && clinic.pix_key.trim()) {
        const pix = await generatePixQr({
          key: clinic.pix_key,
          keyType: clinic.pix_key_type,
          merchantName: clinic.pix_merchant_name || clinic.name,
          merchantCity: clinic.pix_merchant_city || clinic.city || "Sao Paulo",
          amountCents: depositCents,
          description: `Sinal ${title}`.slice(0, 45),
        });
        pixTxid = pix.txid;
        pixPayload = pix.payload;
        pixQrDataUrl = pix.qrDataUrl;
      }

      const txResult = withImmediateTx(db, () => {
        if (!allowOverlap) {
          const check = findAppointmentConflict(db, clinic.id, professional.id, startsIso, endsIso);
          if (check.conflict) {
            return { conflict: check.conflict };
          }
        }

        let patient = null;
        if (body.patientId) {
          patient = db
            .prepare("SELECT * FROM patients WHERE id = ? AND clinic_id = ? LIMIT 1")
            .get(String(body.patientId).trim(), clinic.id);
          if (!patient) return { patientNotFound: true };
        } else {
          const pName = String(body.patientName || "").trim();
          const pPhone = normalizePhoneDigits(body.patientPhone || "");
          const pEmail = String(body.patientEmail || "").trim().toLowerCase();
          const existing = db
            .prepare("SELECT * FROM patients WHERE clinic_id = ? AND phone = ? LIMIT 1")
            .get(clinic.id, pPhone);
          if (existing) {
            patient = existing;
          } else {
            const newPatId = makeId("pat");
            const initialHistory = JSON.stringify([
              {
                from: null,
                stage: "agendado",
                at: nowIso,
                note: "Criado via agenda interna",
                by: req.user?.name || "admin",
              },
            ]);
            db.prepare(`
              INSERT INTO patients (
                id, clinic_id, name, phone, email, stage, estimated_value_cents,
                source, stage_history_json, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, 'agendado', ?, 'recepcao', ?, ?, ?)
            `).run(
              newPatId,
              clinic.id,
              pName.slice(0, 140),
              pPhone,
              pEmail.slice(0, 140),
              Number(body.priceCents ?? service?.price_cents ?? clinic.avg_ticket_cents ?? 0),
              initialHistory,
              nowIso,
              nowIso,
            );
            patient = db.prepare("SELECT * FROM patients WHERE id = ?").get(newPatId);
          }
        }

        db.prepare(`
          INSERT INTO appointments (
            id, clinic_id, patient_id, professional_id, service_id,
            kind, title, starts_at, ends_at, duration_min, status,
            price_cents, deposit_cents, deposit_status, deposit_paid_at,
            pix_txid, pix_payload, confirm_token, triage_token,
            confirmed_at, chief_complaint, channel, notes, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          apptId,
          clinic.id,
          patient.id,
          professional.id,
          service?.id || null,
          kind,
          title,
          startsIso,
          endsIso,
          durationMin,
          requestedStatus,
          priceCents,
          depositCents,
          depositStatus,
          depositPaid ? nowIso : null,
          pixTxid,
          pixPayload,
          confirmToken,
          triageToken,
          requestedStatus === "confirmed" ? nowIso : null,
          chiefComplaint,
          channel,
          notes,
          nowIso,
          nowIso,
        );

        // Quem paga: o convênio escolhido ou, sem escolha, o convênio padrão do paciente.
        // A recepção troca em "Pago por".
        {
          const day = startsIso.slice(0, 10);
          const convenioAtivo = (id) => {
            const c = db.prepare("SELECT id, starts_on, ends_on FROM contracts WHERE id = ? AND clinic_id = ? AND kind = 'convenio' AND status = 'ativo'").get(String(id), clinic.id);
            return c && !(c.starts_on && day < c.starts_on) && !(c.ends_on && day > c.ends_on) ? c.id : null;
          };
          let contractId = null;
          if (body.contractId) contractId = convenioAtivo(body.contractId);
          else if (body.contractId === undefined && patient.contract_id) contractId = convenioAtivo(patient.contract_id);
          if (contractId) db.prepare("UPDATE appointments SET contract_id = ? WHERE id = ?").run(contractId, apptId);
        }

        if (depositCents > 0) {
          db.prepare(`
            INSERT INTO transactions (
              id, clinic_id, patient_id, appointment_id, professional_id,
              type, category, description, amount_cents, method, status,
              pix_txid, pix_payload, due_date, paid_at, created_at
            ) VALUES (?, ?, ?, ?, ?, 'income', 'sinal_pix', ?, ?, 'pix', ?, ?, ?, ?, ?, ?)
          `).run(
            makeId("tx"),
            clinic.id,
            patient.id,
            apptId,
            professional.id,
            `Sinal Pix · ${title} · ${patient.name}`,
            depositCents,
            depositPaid ? "paid" : "pending",
            pixTxid,
            pixPayload,
            formatDateFromIso(startsIso),
            depositPaid ? nowIso : null,
            nowIso,
          );
        }

        promotePatientStage(
          db,
          patient.id,
          requestedStatus === "confirmed" ? "confirmado" : "agendado",
          `Agendamento criado (${title})`,
          req.user?.name || "admin",
        );

        return { patient };
      });

      if (txResult.conflict) {
        return res.status(409).json({
          error: `Conflito de horario com "${txResult.conflict.title || txResult.conflict.patient_name || "outro agendamento"}" (${formatTimeFromIso(txResult.conflict.starts_at)} - ${formatTimeFromIso(txResult.conflict.ends_at)}). Use allowOverlap para forcar encaixe.`,
          code: "SLOT_CONFLICT",
          conflict: txResult.conflict,
        });
      }
      if (txResult.patientNotFound) {
        return res.status(404).json({
          error: "Paciente nao encontrado nesta clinica.",
          code: "PATIENT_NOT_FOUND",
        });
      }
      const { patient } = txResult;

      const createdRow = db
        .prepare(`
          SELECT
            a.*,
            p.name AS patient_name, p.phone AS patient_phone, p.email AS patient_email,
            p.stage AS patient_stage, p.allergies AS patient_allergies,
            pr.name AS professional_name, pr.role AS professional_role,
            pr.room_name AS professional_room_name, pr.avatar_url AS professional_avatar_url,
            s.name AS service_name, s.category AS service_category,
            s.duration_min AS service_duration_min, s.price_cents AS service_price_cents,
            s.deposit_cents AS service_deposit_cents
          FROM appointments a
          LEFT JOIN patients p ON p.id = a.patient_id
          LEFT JOIN professionals pr ON pr.id = a.professional_id
          LEFT JOIN services s ON s.id = a.service_id
          WHERE a.id = ?
        `)
        .get(apptId);

      const formatted = formatAppointmentRow(createdRow, baseOrigin, clinic.name);

      dispatchWebhookEvent(db, clinic.id, "appointment.created", {
        appointmentId: formatted.id,
        patientId: patient.id,
        patientName: patient.name,
        professionalId: professional.id,
        startsAt: formatted.startsAt,
        status: formatted.status,
        depositCents,
        depositStatus,
      });

      return res.status(201).json({
        appointment: formatted,
        pix: pixPayload ? { txid: pixTxid, payload: pixPayload, qrDataUrl: pixQrDataUrl } : null,
      });
    } catch (err) {
      return next(err);
    }
  });

  /**
   * PATCH /api/admin/appointments/:id
   */
  router.patch("/appointments/:id", (req, res) => {
    const clinic = req.clinic;
    const baseOrigin = getBaseOrigin(req);
    const body = req.body || {};

    if (body.status !== undefined && !APPOINTMENT_STATUSES.has(body.status)) {
      return res.status(400).json({ error: "Status de agendamento invalido.", code: "INVALID_STATUS" });
    }

    const tx = withImmediateTx(db, () => {
      const current = db
        .prepare("SELECT * FROM appointments WHERE id = ? AND clinic_id = ? LIMIT 1")
        .get(req.params.id, clinic.id);
      if (!current) return { notFound: true };

      const nextProfessionalId = body.professionalId
        ? String(body.professionalId).trim()
        : current.professional_id;
      const prof = db
        .prepare("SELECT * FROM professionals WHERE id = ? AND clinic_id = ? LIMIT 1")
        .get(nextProfessionalId, clinic.id);
      if (!prof) return { profNotFound: true };

      let nextStartsIso = current.starts_at;
      if (body.startsAt || (body.date && body.time)) {
        const rawStarts = body.startsAt || `${String(body.date).trim()}T${String(body.time).trim()}:00-03:00`;
        const parsed = toSaoPauloIso(rawStarts);
        if (!parsed) return { badStart: true };
        nextStartsIso = parsed;
      }

      const nextDurationMin =
        body.durationMin !== undefined
          ? Math.min(480, Math.max(10, Number(body.durationMin)))
          : current.duration_min;
      const nextEndsIso =
        body.endsAt !== undefined
          ? toSaoPauloIso(body.endsAt)
          : toSaoPauloIso(new Date(new Date(nextStartsIso).getTime() + nextDurationMin * 60 * 1000));

      if (!nextEndsIso || new Date(nextEndsIso).getTime() <= new Date(nextStartsIso).getTime()) {
        return { badEnd: true };
      }

      const timeChanged =
        nextStartsIso !== current.starts_at ||
        nextEndsIso !== current.ends_at ||
        nextProfessionalId !== current.professional_id;

      if (timeChanged && ["completed", "no_show", "cancelled"].includes(current.status)) {
        transition("appointment", current.status, "reschedule");
      }

      if (timeChanged && !body.allowOverlap) {
        const check = findAppointmentConflict(
          db,
          clinic.id,
          nextProfessionalId,
          nextStartsIso,
          nextEndsIso,
          current.id,
        );
        if (check.conflict) return { conflict: check.conflict };
      }

      let nextStatus = current.status;
      if (body.status !== undefined && body.status !== current.status) {
        nextStatus = transition("appointment", current.status, appointmentStatusToEvent(body.status));
      }

      let nextDepositStatus = current.deposit_status;
      let nextDepositPaidAt = current.deposit_paid_at;
      const nowIso = new Date().toISOString();
      if (body.depositStatus !== undefined && body.depositStatus !== current.deposit_status) {
        if (["cancelled", "no_show", "blocked"].includes(nextStatus)) {
          transition("appointment", nextStatus, "confirm", {
            message: "Nao e possivel alterar sinal de atendimento cancelado, bloqueado ou com falta.",
          });
        }
        if (body.depositStatus === "paid") {
          nextDepositStatus = transition("deposit", current.deposit_status, "pay");
          nextDepositPaidAt = nextDepositPaidAt || nowIso;
          if (nextStatus === "scheduled") nextStatus = transition("appointment", nextStatus, "confirm");
        } else if (body.depositStatus === "reported") {
          nextDepositStatus = transition("deposit", current.deposit_status, "declare_pix");
        } else {
          transition("deposit", current.deposit_status, `__to_${body.depositStatus}`);
        }
      }

      const nextTitle = body.title !== undefined ? String(body.title).trim().slice(0, 140) : current.title;
      const nextNotes = body.notes !== undefined ? String(body.notes).trim().slice(0, 1000) : current.notes;
      const nextComplaint =
        body.chiefComplaint !== undefined
          ? String(body.chiefComplaint).trim().slice(0, 400)
          : current.chief_complaint;
      const nextPriceCents =
        body.priceCents !== undefined ? Math.max(0, Number(body.priceCents)) : current.price_cents;
      const nextDepositCents =
        body.depositCents !== undefined ? Math.max(0, Number(body.depositCents)) : current.deposit_cents;
      const nextCalledRoom =
        body.calledRoom !== undefined ? String(body.calledRoom).trim().slice(0, 80) : current.called_room;

      const confirmedAt =
        nextStatus === "confirmed" && !current.confirmed_at ? nowIso : current.confirmed_at;
      const checkedInAt =
        nextStatus === "waiting" && !current.checked_in_at ? nowIso : current.checked_in_at;
      const calledAt = nextStatus === "called" && !current.called_at ? nowIso : current.called_at;

      db.prepare(`
        UPDATE appointments
        SET
          professional_id = ?,
          title = ?,
          starts_at = ?,
          ends_at = ?,
          duration_min = ?,
          status = ?,
          price_cents = ?,
          deposit_cents = ?,
          deposit_status = ?,
          deposit_paid_at = ?,
          confirmed_at = ?,
          checked_in_at = ?,
          called_at = ?,
          called_room = ?,
          chief_complaint = ?,
          notes = ?,
          updated_at = ?
        WHERE id = ? AND clinic_id = ?
      `).run(
        nextProfessionalId,
        nextTitle,
        nextStartsIso,
        nextEndsIso,
        nextDurationMin,
        nextStatus,
        nextPriceCents,
        nextDepositCents,
        nextDepositStatus,
        nextDepositPaidAt,
        confirmedAt,
        checkedInAt,
        calledAt,
        nextCalledRoom,
        nextComplaint,
        nextNotes,
        nowIso,
        current.id,
        clinic.id,
      );

      if (nextDepositStatus === "paid" && current.deposit_status !== "paid") {
        const pendingTx = db
          .prepare("SELECT id, status FROM transactions WHERE appointment_id = ? AND category = 'sinal_pix' ORDER BY created_at DESC LIMIT 1")
          .get(current.id);
        if (pendingTx && pendingTx.status === "pending") {
          transition("transaction", pendingTx.status, "pay");
          db.prepare("UPDATE transactions SET status = 'paid', paid_at = ? WHERE id = ?").run(nowIso, pendingTx.id);
        }
      }
      if (nextStatus === "cancelled") {
        if (["pending", "reported"].includes(nextDepositStatus)) {
          const cancelledDep = transition("deposit", nextDepositStatus, "cancel");
          db.prepare("UPDATE appointments SET deposit_status = ? WHERE id = ?").run(cancelledDep, current.id);
        }
        db.prepare("UPDATE transactions SET status = 'cancelled' WHERE appointment_id = ? AND status = 'pending'").run(current.id);
      }

      if (current.patient_id) {
        if (nextStatus === "completed") {
          db.prepare("UPDATE patients SET last_visit_at = ?, updated_at = ? WHERE id = ?").run(
            nextStartsIso,
            nowIso,
            current.patient_id,
          );
          promotePatientStage(
            db,
            current.patient_id,
            "avaliado",
            `Atendimento concluido (${nextTitle})`,
            req.user?.name || "admin",
          );
        } else if (nextStatus === "confirmed") {
          promotePatientStage(
            db,
            current.patient_id,
            "confirmado",
            "Consulta confirmada na agenda",
            req.user?.name || "admin",
          );
        }
      }
      return { current, nextStatus };
    });

    if (tx.notFound) {
      return res.status(404).json({ error: "Agendamento nao encontrado.", code: "NOT_FOUND" });
    }
    if (tx.profNotFound) {
      return res.status(404).json({ error: "Profissional nao encontrado.", code: "PROFESSIONAL_NOT_FOUND" });
    }
    if (tx.badStart) {
      return res.status(400).json({ error: "Horario inicial invalido.", code: "INVALID_START_TIME" });
    }
    if (tx.badEnd) {
      return res.status(400).json({ error: "Horario final invalido.", code: "INVALID_END_TIME" });
    }
    if (tx.conflict) {
      return res.status(409).json({
        error: `Conflito de horario com "${tx.conflict.title || tx.conflict.patient_name || "outro agendamento"}".`,
        code: "SLOT_CONFLICT",
        conflict: tx.conflict,
      });
    }
    const { current, nextStatus } = tx;

    const updatedRow = db
      .prepare(`
        SELECT
          a.*,
          p.name AS patient_name, p.phone AS patient_phone, p.email AS patient_email,
          p.stage AS patient_stage, p.allergies AS patient_allergies,
          pr.name AS professional_name, pr.role AS professional_role,
          pr.room_name AS professional_room_name, pr.avatar_url AS professional_avatar_url,
          s.name AS service_name, s.category AS service_category,
          s.duration_min AS service_duration_min, s.price_cents AS service_price_cents,
          s.deposit_cents AS service_deposit_cents
        FROM appointments a
        LEFT JOIN patients p ON p.id = a.patient_id
        LEFT JOIN professionals pr ON pr.id = a.professional_id
        LEFT JOIN services s ON s.id = a.service_id
        WHERE a.id = ?
      `)
      .get(current.id);

    const formatted = formatAppointmentRow(updatedRow, baseOrigin, clinic.name);

    const eventName =
      nextStatus !== current.status && ["completed", "cancelled", "no_show"].includes(nextStatus)
        ? `appointment.${nextStatus}`
        : "appointment.updated";
    dispatchWebhookEvent(db, clinic.id, eventName, {
      appointmentId: formatted.id,
      status: formatted.status,
      startsAt: formatted.startsAt,
    });

    return res.json({ appointment: formatted });
  });

  /**
   * DELETE /api/admin/appointments/:id
   */
  router.delete("/appointments/:id", (req, res) => {
    const clinic = req.clinic;
    const resTx = withImmediateTx(db, () => {
      const current = db
        .prepare("SELECT * FROM appointments WHERE id = ? AND clinic_id = ? LIMIT 1")
        .get(req.params.id, clinic.id);
      if (!current) return { notFound: true };

      const hard = req.query.hard === "1" || req.query.hard === "true" || current.kind === "block";
      if (hard) {
        db.prepare("DELETE FROM appointments WHERE id = ? AND clinic_id = ?").run(current.id, clinic.id);
        return { hard: true, current };
      }

      const nextStatus = transition("appointment", current.status, "cancel");
      const nowIso = new Date().toISOString();
      db.prepare("UPDATE appointments SET status = ?, updated_at = ? WHERE id = ?").run(
        nextStatus,
        nowIso,
        current.id,
      );
      if (["pending", "reported"].includes(current.deposit_status)) {
        const nextDeposit = transition("deposit", current.deposit_status, "cancel");
        db.prepare("UPDATE appointments SET deposit_status = ? WHERE id = ?").run(nextDeposit, current.id);
      }
      db.prepare("UPDATE transactions SET status = 'cancelled' WHERE appointment_id = ? AND status = 'pending'").run(current.id);
      return { hard: false, current };
    });

    if (resTx.notFound) {
      return res.status(404).json({ error: "Agendamento nao encontrado.", code: "NOT_FOUND" });
    }
    if (resTx.hard) {
      return res.json({ ok: true, deleted: true, id: resTx.current.id });
    }
    dispatchWebhookEvent(db, clinic.id, "appointment.cancelled", {
      appointmentId: resTx.current.id,
      patientId: resTx.current.patient_id,
    });
    return res.json({ ok: true, cancelled: true, id: resTx.current.id });
  });

  /**
   * POST /api/admin/appointments/:id/status
   */
  router.post("/appointments/:id/status", (req, res) => {
    const clinic = req.clinic;
    const baseOrigin = getBaseOrigin(req);
    const requestedStatus = String(req.body?.status || "").trim();
    if (!APPOINTMENT_STATUSES.has(requestedStatus)) {
      return res.status(400).json({ error: "Status invalido.", code: "INVALID_STATUS" });
    }

    const resTx = withImmediateTx(db, () => {
      const current = db
        .prepare("SELECT * FROM appointments WHERE id = ? AND clinic_id = ? LIMIT 1")
        .get(req.params.id, clinic.id);
      if (!current) return { notFound: true };

      const status = transition("appointment", current.status, appointmentStatusToEvent(requestedStatus));
      const nowIso = new Date().toISOString();
      const prof = db
        .prepare("SELECT room_name FROM professionals WHERE id = ?")
        .get(current.professional_id);

      const confirmedAt = status === "confirmed" ? current.confirmed_at || nowIso : current.confirmed_at;
      const checkedInAt = status === "waiting" ? current.checked_in_at || nowIso : current.checked_in_at;
      const calledAt = status === "called" ? nowIso : current.called_at;
      const calledRoom =
        status === "called"
          ? String(req.body?.roomName || current.called_room || prof?.room_name || "Consultorio 01").slice(0, 80)
          : current.called_room;

      db.prepare(`
        UPDATE appointments
        SET status = ?, confirmed_at = ?, checked_in_at = ?, called_at = ?, called_room = ?, updated_at = ?
        WHERE id = ?
      `).run(status, confirmedAt, checkedInAt, calledAt, calledRoom, nowIso, current.id);

      if (status === "cancelled") {
        if (["pending", "reported"].includes(current.deposit_status)) {
          const nextDeposit = transition("deposit", current.deposit_status, "cancel");
          db.prepare("UPDATE appointments SET deposit_status = ? WHERE id = ?").run(nextDeposit, current.id);
        }
        db.prepare("UPDATE transactions SET status = 'cancelled' WHERE appointment_id = ? AND status = 'pending'").run(current.id);
      }

      if (current.patient_id) {
        if (status === "completed") {
          db.prepare("UPDATE patients SET last_visit_at = ?, updated_at = ? WHERE id = ?").run(
            current.starts_at,
            nowIso,
            current.patient_id,
          );
          promotePatientStage(db, current.patient_id, "avaliado", "Consulta concluida", req.user?.name || "admin");
        } else if (status === "confirmed") {
          promotePatientStage(db, current.patient_id, "confirmado", "Consulta confirmada", req.user?.name || "admin");
        }
      }
      return { current, status, calledRoom };
    });

    if (resTx.notFound) {
      return res.status(404).json({ error: "Agendamento nao encontrado.", code: "NOT_FOUND" });
    }
    const { current, status, calledRoom } = resTx;

    const updatedRow = db
      .prepare(`
        SELECT
          a.*,
          p.name AS patient_name, p.phone AS patient_phone, p.email AS patient_email,
          p.stage AS patient_stage, p.allergies AS patient_allergies,
          pr.name AS professional_name, pr.role AS professional_role,
          pr.room_name AS professional_room_name, pr.avatar_url AS professional_avatar_url,
          s.name AS service_name, s.category AS service_category,
          s.duration_min AS service_duration_min, s.price_cents AS service_price_cents,
          s.deposit_cents AS service_deposit_cents
        FROM appointments a
        LEFT JOIN patients p ON p.id = a.patient_id
        LEFT JOIN professionals pr ON pr.id = a.professional_id
        LEFT JOIN services s ON s.id = a.service_id
        WHERE a.id = ?
      `)
      .get(current.id);

    dispatchWebhookEvent(db, clinic.id, `appointment.${status}`, {
      appointmentId: current.id,
      status,
      calledRoom,
    });

    return res.json({ appointment: formatAppointmentRow(updatedRow, baseOrigin, clinic.name) });
  });

  /**
   * POST /api/admin/appointments/:id/checkin
   */
  router.post("/appointments/:id/checkin", (req, res) => {
    const clinic = req.clinic;
    const baseOrigin = getBaseOrigin(req);
    const nowIso = new Date().toISOString();
    const resTx = withImmediateTx(db, () => {
      const current = db
        .prepare("SELECT * FROM appointments WHERE id = ? AND clinic_id = ? LIMIT 1")
        .get(req.params.id, clinic.id);
      if (!current) return { notFound: true };
      if (current.kind === "block") return { isBlock: true };

      const nextStatus = transition("appointment", current.status, "checkin");
      db.prepare(`
        UPDATE appointments
        SET status = ?, checked_in_at = ?, confirmed_at = COALESCE(confirmed_at, ?), updated_at = ?
        WHERE id = ?
      `).run(nextStatus, nowIso, nowIso, nowIso, current.id);

      if (current.patient_id) {
        promotePatientStage(db, current.patient_id, "confirmado", "Check-in na recepcao", req.user?.name || "admin");
      }
      return { current };
    });

    if (resTx.notFound) {
      return res.status(404).json({ error: "Agendamento nao encontrado.", code: "NOT_FOUND" });
    }
    if (resTx.isBlock) {
      return res.status(400).json({ error: "Bloqueios nao possuem check-in.", code: "IS_BLOCK" });
    }
    const { current } = resTx;

    const updatedRow = db
      .prepare(`
        SELECT
          a.*,
          p.name AS patient_name, p.phone AS patient_phone, p.email AS patient_email,
          p.stage AS patient_stage, p.allergies AS patient_allergies,
          pr.name AS professional_name, pr.role AS professional_role,
          pr.room_name AS professional_room_name, pr.avatar_url AS professional_avatar_url,
          s.name AS service_name, s.category AS service_category,
          s.duration_min AS service_duration_min, s.price_cents AS service_price_cents,
          s.deposit_cents AS service_deposit_cents
        FROM appointments a
        LEFT JOIN patients p ON p.id = a.patient_id
        LEFT JOIN professionals pr ON pr.id = a.professional_id
        LEFT JOIN services s ON s.id = a.service_id
        WHERE a.id = ?
      `)
      .get(current.id);

    dispatchWebhookEvent(db, clinic.id, "appointment.checked_in", {
      appointmentId: current.id,
      patientId: current.patient_id,
      checkedInAt: nowIso,
    });

    return res.json({ appointment: formatAppointmentRow(updatedRow, baseOrigin, clinic.name) });
  });

  /**
   * POST /api/admin/appointments/:id/call-tv
   */
  router.post("/appointments/:id/call-tv", (req, res) => {
    const clinic = req.clinic;
    const baseOrigin = getBaseOrigin(req);
    const nowIso = new Date().toISOString();
    const resTx = withImmediateTx(db, () => {
      const current = db
        .prepare("SELECT * FROM appointments WHERE id = ? AND clinic_id = ? LIMIT 1")
        .get(req.params.id, clinic.id);
      if (!current) return { notFound: true };
      if (current.kind === "block") return { isBlock: true };

      const nextStatus = transition("appointment", current.status, "call");
      const prof = db
        .prepare("SELECT name, room_name FROM professionals WHERE id = ?")
        .get(current.professional_id);
      const roomName = String(req.body?.roomName || prof?.room_name || current.called_room || "Consultorio 01")
        .trim()
        .slice(0, 80);

      db.prepare(`
        UPDATE appointments
        SET
          status = ?,
          called_at = ?,
          called_room = ?,
          checked_in_at = COALESCE(checked_in_at, ?),
          updated_at = ?
        WHERE id = ?
      `).run(nextStatus, nowIso, roomName, nowIso, nowIso, current.id);
      return { current, prof, roomName };
    });

    if (resTx.notFound) {
      return res.status(404).json({ error: "Agendamento nao encontrado.", code: "NOT_FOUND" });
    }
    if (resTx.isBlock) {
      return res.status(400).json({ error: "Bloqueios nao podem ser chamados na TV.", code: "IS_BLOCK" });
    }
    const { current, prof, roomName } = resTx;

    const updatedRow = db
      .prepare(`
        SELECT
          a.*,
          p.name AS patient_name, p.phone AS patient_phone, p.email AS patient_email,
          p.stage AS patient_stage, p.allergies AS patient_allergies,
          pr.name AS professional_name, pr.role AS professional_role,
          pr.room_name AS professional_room_name, pr.avatar_url AS professional_avatar_url,
          s.name AS service_name, s.category AS service_category,
          s.duration_min AS service_duration_min, s.price_cents AS service_price_cents,
          s.deposit_cents AS service_deposit_cents
        FROM appointments a
        LEFT JOIN patients p ON p.id = a.patient_id
        LEFT JOIN professionals pr ON pr.id = a.professional_id
        LEFT JOIN services s ON s.id = a.service_id
        WHERE a.id = ?
      `)
      .get(current.id);

    const formatted = formatAppointmentRow(updatedRow, baseOrigin, clinic.name);

    dispatchWebhookEvent(db, clinic.id, "tv.patient_called", {
      appointmentId: current.id,
      patientName: formatted.patient?.name || "Paciente",
      roomName,
      professionalName: prof?.name || "",
      calledAt: nowIso,
    });

    return res.json({
      appointment: formatted,
      tvCall: {
        appointmentId: current.id,
        roomName,
        professionalName: prof?.name || "",
        calledAt: nowIso,
      },
    });
  });

  /**
   * POST /api/admin/appointments/:id/confirm-deposit
   */
  router.post("/appointments/:id/confirm-deposit", (req, res) => {
    const clinic = req.clinic;
    const baseOrigin = getBaseOrigin(req);
    const nowIso = new Date().toISOString();
    const resTx = withImmediateTx(db, () => {
      const current = db
        .prepare("SELECT * FROM appointments WHERE id = ? AND clinic_id = ? LIMIT 1")
        .get(req.params.id, clinic.id);
      if (!current) return { notFound: true };
      if (current.kind === "block") return { isBlock: true };
      if (["cancelled", "no_show", "blocked"].includes(current.status)) {
        transition("appointment", current.status, "confirm", {
          message: "Nao e possivel confirmar sinal de atendimento cancelado, bloqueado ou com falta.",
        });
      }

      const nextDeposit = transition("deposit", current.deposit_status, "pay");
      const amountCents = Math.max(
        0,
        Number(req.body?.amountCents ?? current.deposit_cents ?? 0),
      );
      const nextStatus = current.status === "scheduled"
        ? transition("appointment", current.status, "confirm")
        : current.status;

      db.prepare(`
        UPDATE appointments
        SET
          deposit_cents = ?,
          deposit_status = ?,
          deposit_paid_at = ?,
          status = ?,
          confirmed_at = COALESCE(confirmed_at, ?),
          updated_at = ?
        WHERE id = ?
      `).run(amountCents, nextDeposit, nowIso, nextStatus, nowIso, nowIso, current.id);

      const existingTx = db
        .prepare(`
          SELECT id, status FROM transactions
          WHERE appointment_id = ? AND category = 'sinal_pix'
          ORDER BY created_at DESC LIMIT 1
        `)
        .get(current.id);

      if (existingTx) {
        const nextTxStatus = transition("transaction", existingTx.status, "pay");
        db.prepare(`
          UPDATE transactions
          SET amount_cents = ?, status = ?, paid_at = ?
          WHERE id = ?
        `).run(amountCents, nextTxStatus, nowIso, existingTx.id);
      } else if (amountCents > 0) {
        const pat = current.patient_id
          ? db.prepare("SELECT name FROM patients WHERE id = ?").get(current.patient_id)
          : null;
        db.prepare(`
          INSERT INTO transactions (
            id, clinic_id, patient_id, appointment_id, professional_id,
            type, category, description, amount_cents, method, status,
            pix_txid, pix_payload, due_date, paid_at, created_at
          ) VALUES (?, ?, ?, ?, ?, 'income', 'sinal_pix', ?, ?, 'pix', 'paid', ?, ?, ?, ?, ?)
        `).run(
          makeId("tx"),
          clinic.id,
          current.patient_id,
          current.id,
          current.professional_id,
          `Sinal Pix · ${current.title || "Consulta"} · ${pat?.name || "Paciente"}`,
          amountCents,
          current.pix_txid || "",
          current.pix_payload || "",
          getSaoPauloTodayDateStr(),
          nowIso,
          nowIso,
        );
      }

      if (current.patient_id) {
        promotePatientStage(
          db,
          current.patient_id,
          "confirmado",
          `Sinal Pix confirmado (${formatMoneyBr(amountCents)})`,
          req.user?.name || "admin",
        );
      }
      return { current, amountCents };
    });

    if (resTx.notFound) {
      return res.status(404).json({ error: "Agendamento nao encontrado.", code: "NOT_FOUND" });
    }
    if (resTx.isBlock) {
      return res.status(400).json({ error: "Bloqueios nao possuem sinal Pix.", code: "IS_BLOCK" });
    }
    const { current, amountCents } = resTx;

    const updatedRow = db
      .prepare(`
        SELECT
          a.*,
          p.name AS patient_name, p.phone AS patient_phone, p.email AS patient_email,
          p.stage AS patient_stage, p.allergies AS patient_allergies,
          pr.name AS professional_name, pr.role AS professional_role,
          pr.room_name AS professional_room_name, pr.avatar_url AS professional_avatar_url,
          s.name AS service_name, s.category AS service_category,
          s.duration_min AS service_duration_min, s.price_cents AS service_price_cents,
          s.deposit_cents AS service_deposit_cents
        FROM appointments a
        LEFT JOIN patients p ON p.id = a.patient_id
        LEFT JOIN professionals pr ON pr.id = a.professional_id
        LEFT JOIN services s ON s.id = a.service_id
        WHERE a.id = ?
      `)
      .get(current.id);

    const formatted = formatAppointmentRow(updatedRow, baseOrigin, clinic.name);

    dispatchWebhookEvent(db, clinic.id, "deposit.paid", {
      appointmentId: current.id,
      patientId: current.patient_id,
      amountCents,
      paidAt: nowIso,
    });

    return res.json({ appointment: formatted });
  });

  // =========================================================================
  // CRM PACIENTES + KANBAN + FICHA 360 + PRONTUARIO + PROPOSTAS
  // =========================================================================

  /**
   * GET /api/admin/patients
   */
  router.get("/patients", (req, res) => {
    const clinic = req.clinic;
    const stageFilter = String(req.query.stage || "").trim();
    const sourceFilter = String(req.query.source || "").trim().toLowerCase();
    const tagFilter = String(req.query.tag || "").trim().toLowerCase();
    const search = String(req.query.search || "").trim().toLowerCase();
    const sort = String(req.query.sort || "updated").trim();

    const rows = db
      .prepare(`
        SELECT
          p.*,
          (SELECT COUNT(*) FROM appointments a WHERE a.patient_id = p.id AND a.status != 'cancelled') AS appointments_count,
          (SELECT MIN(a.starts_at) FROM appointments a WHERE a.patient_id = p.id AND a.starts_at >= ? AND a.status NOT IN ('cancelled', 'no_show')) AS next_appointment_at,
          (SELECT COUNT(*) FROM clinical_notes n WHERE n.patient_id = p.id) AS notes_count,
          (SELECT COUNT(*) FROM proposals pr WHERE pr.patient_id = p.id AND pr.status IN ('sent', 'viewed')) AS open_proposals_count,
          (SELECT COALESCE(SUM(pr.final_cents), 0) FROM proposals pr WHERE pr.patient_id = p.id AND pr.status IN ('sent', 'viewed')) AS open_proposals_cents,
          (SELECT COALESCE(SUM(tx.amount_cents), 0) FROM transactions tx WHERE tx.patient_id = p.id AND tx.type = 'income' AND tx.status = 'paid') AS total_paid_cents,
          (SELECT w.id FROM wa_contacts w WHERE w.patient_id = p.id AND w.clinic_id = p.clinic_id ORDER BY w.last_message_at DESC LIMIT 1) AS wa_contact_id,
          (SELECT MAX(w.last_message_at) FROM wa_contacts w WHERE w.patient_id = p.id AND w.clinic_id = p.clinic_id) AS wa_last_message_at
        FROM patients p
        WHERE p.clinic_id = ? AND p.archived_at IS NULL
          AND (
            ? = 0
            OR EXISTS (SELECT 1 FROM appointments a WHERE a.clinic_id = p.clinic_id AND a.patient_id = p.id AND a.professional_id = ?)
            OR EXISTS (SELECT 1 FROM clinical_notes n WHERE n.clinic_id = p.clinic_id AND n.patient_id = p.id AND n.professional_id = ?)
            OR EXISTS (SELECT 1 FROM break_glass_access bg WHERE bg.clinic_id = p.clinic_id AND bg.user_id = ? AND bg.patient_id = p.id AND bg.expires_at > ?)
          )
        ORDER BY p.updated_at DESC
      `)
      .all(
        `${getSaoPauloTodayDateStr()}T00:00:00`,
        clinic.id,
        isRestrictedToOwnProfessional(req) ? 1 : 0,
        req.professionalId || "",
        req.professionalId || "",
        req.user?.id || "",
        new Date().toISOString(),
      );

    // Atendente nao ve dado clinico (alergia, remedio, queixa, observacoes).
    const hideClinical = !hasClinicalAccess(req);
    const allFormatted = rows.map((r) => {
      const tags = safeJsonParse(r.tags_json, []);
      if (hideClinical) {
        r.allergies = null;
        r.medications = null;
        r.blood_type = null;
        r.chief_complaint = null;
        r.notes = null;
        r.cpf = null;
      }
      const firstName = String(r.name || "").split(/\s+/)[0] || "ola";
      return {
        id: r.id,
        clinicId: r.clinic_id,
        name: r.name,
        phone: r.phone,
        email: r.email,
        cpf: r.cpf,
        birthDate: r.birth_date,
        stage: r.stage,
        estimatedValueCents: r.estimated_value_cents,
        source: r.source,
        utmSource: r.utm_source,
        utmCampaign: r.utm_campaign,
        allergies: r.allergies,
        medications: r.medications,
        bloodType: r.blood_type,
        chiefComplaint: r.chief_complaint,
        tags,
        notes: r.notes,
        lastVisitAt: r.last_visit_at || null,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        appointmentsCount: r.appointments_count || 0,
        nextAppointmentAt: r.next_appointment_at || null,
        notesCount: r.notes_count || 0,
        openProposalsCount: r.open_proposals_count || 0,
        openProposalsCents: r.open_proposals_cents || 0,
        totalPaidCents: r.total_paid_cents || 0,
        waContactId: r.wa_contact_id || null,
        waLastMessageAt: r.wa_last_message_at || null,
        whatsappUrl: buildWhatsAppUrl(
          r.phone,
          `Ola ${firstName}! Aqui e da equipe ${clinic.name}. Tudo bem?`,
        ),
      };
    });

    let filteredForBoard = allFormatted;
    if (search) {
      filteredForBoard = filteredForBoard.filter((p) => {
        const hay = [p.name, p.phone, p.email, p.cpf, p.chiefComplaint, p.notes, ...(p.tags || [])]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        return hay.includes(search);
      });
    }
    if (sourceFilter && sourceFilter !== "all") {
      filteredForBoard = filteredForBoard.filter((p) => String(p.source || "").toLowerCase() === sourceFilter);
    }
    if (tagFilter) {
      filteredForBoard = filteredForBoard.filter((p) =>
        (p.tags || []).some((t) => String(t).toLowerCase() === tagFilter),
      );
    }

    const stages = PATIENT_STAGES.map((st) => {
      const items = filteredForBoard.filter((p) => p.stage === st.key);
      return {
        key: st.key,
        label: st.label,
        order: st.order,
        count: items.length,
        estimatedValueCents: items.reduce(
          (acc, p) => acc + Math.max(Number(p.estimatedValueCents || 0), Number(p.openProposalsCents || 0)),
          0,
        ),
      };
    });

    let patients = filteredForBoard;
    if (stageFilter && stageFilter !== "all") {
      patients = patients.filter((p) => p.stage === stageFilter);
    }

    if (sort === "value") {
      patients.sort((a, b) => b.estimatedValueCents - a.estimatedValueCents);
    } else if (sort === "name") {
      patients.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
    } else if (sort === "last_visit") {
      patients.sort((a, b) => String(b.lastVisitAt || "").localeCompare(String(a.lastVisitAt || "")));
    }

    return res.json({
      total: patients.length,
      stages,
      patients,
    });
  });

  /**
   * POST /api/admin/patients
   */
  router.post("/patients", (req, res) => {
    const clinic = req.clinic;
    const body = req.body || {};
    const name = String(body.name || "").trim();
    const phone = normalizePhoneDigits(body.phone || "");

    if (name.length < 2) {
      return res.status(400).json({ error: "Informe o nome do paciente.", code: "INVALID_NAME" });
    }
    if (phone.length < 10) {
      return res.status(400).json({
        error: "Informe um WhatsApp/telefone valido com DDD.",
        code: "INVALID_PHONE",
      });
    }

    const duplicate = db
      .prepare("SELECT id, name, phone, stage FROM patients WHERE clinic_id = ? AND phone = ? LIMIT 1")
      .get(clinic.id, phone);
    if (duplicate) {
      return res.status(409).json({
        error: `Ja existe um paciente cadastrado com este telefone (${duplicate.name}).`,
        code: "DUPLICATE_PATIENT",
        existingPatient: duplicate,
      });
    }

    const stage = STAGE_KEYS.has(body.stage) ? body.stage : "lead_site";
    const nowIso = new Date().toISOString();
    const patientId = makeId("pat");
    const tags = sanitizeTags(body.tags);
    const stageHistory = JSON.stringify([
      {
        from: null,
        stage,
        at: nowIso,
        note: String(body.stageNote || "Cadastro no CRM").slice(0, 200),
        by: req.user?.name || "admin",
      },
    ]);

    const sexVal = ["M", "F", "O", "I"].includes(String(body.sex || "").trim().toUpperCase())
      ? String(body.sex || "").trim().toUpperCase()
      : "";
    const addressObj = sanitizeAddress(body.address);
    const emergencyObj = sanitizeEmergencyContact(body.emergencyContact);
    db.prepare(`
      INSERT INTO patients (
        id, clinic_id, name, phone, email, cpf, sex, mother_name, social_name,
        address_json, emergency_contact_json,
        birth_date, stage,
        estimated_value_cents, source, utm_source, utm_campaign,
        allergies, medications, blood_type, chief_complaint,
        tags_json, stage_history_json, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      patientId,
      clinic.id,
      name.slice(0, 140),
      phone,
      String(body.email || "").trim().toLowerCase().slice(0, 140),
      String(body.cpf || "").replace(/\D/g, "").slice(0, 14),
      sexVal,
      String(body.motherName || "").trim().slice(0, 140),
      String(body.socialName || "").trim().slice(0, 140),
      JSON.stringify(addressObj),
      JSON.stringify(emergencyObj),
      String(body.birthDate || "").trim().slice(0, 20),
      stage,
      Math.max(0, Number(body.estimatedValueCents ?? clinic.avg_ticket_cents ?? 0)),
      String(body.source || "manual").trim().slice(0, 60),
      String(body.utmSource || "").trim().slice(0, 80),
      String(body.utmCampaign || "").trim().slice(0, 80),
      String(body.allergies || "").trim().slice(0, 400),
      String(body.medications || "").trim().slice(0, 400),
      String(body.bloodType || "").trim().slice(0, 10),
      String(body.chiefComplaint || "").trim().slice(0, 500),
      JSON.stringify(tags),
      stageHistory,
      String(body.notes || "").trim().slice(0, 2000),
      nowIso,
      nowIso,
    );

    const row = db.prepare("SELECT * FROM patients WHERE id = ?").get(patientId);

    dispatchWebhookEvent(db, clinic.id, "patient.created", {
      patientId,
      name: row.name,
      phone: row.phone,
      stage: row.stage,
    });

    const createdAddr = sanitizeAddress(safeJsonParse(row.address_json, {}));
    const createdEmerg = sanitizeEmergencyContact(safeJsonParse(row.emergency_contact_json, {}));
    return res.status(201).json({
      patient: {
        id: row.id,
        clinicId: row.clinic_id,
        name: row.name,
        phone: row.phone,
        email: row.email,
        cpf: row.cpf,
        sex: row.sex || "",
        motherName: row.mother_name || "",
        socialName: row.social_name || "",
        address: createdAddr,
        addressLine: formatAddressOneLine(createdAddr),
        emergencyContact: createdEmerg,
        birthDate: row.birth_date,
        stage: row.stage,
        estimatedValueCents: row.estimated_value_cents,
        source: row.source,
        allergies: row.allergies,
        medications: row.medications,
        bloodType: row.blood_type,
        chiefComplaint: row.chief_complaint,
        tags: safeJsonParse(row.tags_json, []),
        stageHistory: safeJsonParse(row.stage_history_json, []),
        notes: row.notes,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      },
    });
  });

  /**
   * GET /api/admin/patients/:id
   * Ficha 360 completa.
   */
  router.get("/patients/:id", (req, res) => {
    const clinic = req.clinic;
    const baseOrigin = getBaseOrigin(req);
    const pat = db
      .prepare("SELECT * FROM patients WHERE id = ? AND clinic_id = ? LIMIT 1")
      .get(req.params.id, clinic.id);

    if (!pat) {
      return res.status(404).json({ error: "Paciente nao encontrado.", code: "NOT_FOUND" });
    }

    let activeBreakGlass = null;
    if (isRestrictedToOwnProfessional(req) && !professionalCanAccessPatient(db, clinic.id, req.professionalId, pat.id)) {
      activeBreakGlass = getActiveBreakGlass(db, clinic.id, req.user?.id, pat.id);
      if (!activeBreakGlass) {
        audit(db, req, "patient.read_denied_scope", {
          userId: req.user?.id,
          clinicId: clinic.id,
          status: 403,
          meta: { patientId: pat.id, professionalId: req.professionalId },
        });
        return res.status(403).json({
          error: "Paciente fora da sua carteira profissional. Utilize o acesso emergencial (break-glass) com justificativa auditada se necessário.",
          code: "PROFESSIONAL_SCOPE_RESTRICTED",
          breakGlassAvailable: true,
        });
      }
      audit(db, req, "patient.read_break_glass", {
        userId: req.user?.id,
        clinicId: clinic.id,
        status: 200,
        meta: { patientId: pat.id, breakGlassId: activeBreakGlass.id, expiresAt: activeBreakGlass.expires_at },
      });
    }

    const appointments = db
      .prepare(`
        SELECT
          a.*,
          p.name AS patient_name, p.phone AS patient_phone, p.email AS patient_email,
          p.stage AS patient_stage, p.allergies AS patient_allergies,
          pr.name AS professional_name, pr.role AS professional_role,
          pr.room_name AS professional_room_name, pr.avatar_url AS professional_avatar_url,
          s.name AS service_name, s.category AS service_category,
          s.duration_min AS service_duration_min, s.price_cents AS service_price_cents,
          s.deposit_cents AS service_deposit_cents
        FROM appointments a
        LEFT JOIN patients p ON p.id = a.patient_id
        LEFT JOIN professionals pr ON pr.id = a.professional_id
        LEFT JOIN services s ON s.id = a.service_id
        WHERE a.clinic_id = ? AND a.patient_id = ?
        ORDER BY a.starts_at DESC
      `)
      .all(clinic.id, pat.id)
      .map((r) => formatAppointmentRow(r, baseOrigin, clinic.name));

    const clinicalNotes = db
      .prepare(`
        SELECT n.*, pr.name AS professional_name, pr.role AS professional_role, pr.registry AS professional_registry
        FROM clinical_notes n
        LEFT JOIN professionals pr ON pr.id = n.professional_id
        WHERE n.clinic_id = ? AND n.patient_id = ?
        ORDER BY n.created_at DESC
      `)
      .all(clinic.id, pat.id)
      .map(formatClinicalNote);

    const proposals = db
      .prepare(`
        SELECT pr.*, p.name AS patient_name, p.phone AS patient_phone, prof.name AS professional_name
        FROM proposals pr
        JOIN patients p ON p.id = pr.patient_id
        LEFT JOIN professionals prof ON prof.id = pr.professional_id
        WHERE pr.clinic_id = ? AND pr.patient_id = ?
        ORDER BY pr.created_at DESC
      `)
      .all(clinic.id, pat.id)
      .map((r) => formatProposal(r, baseOrigin));

    const transactions = db
      .prepare(`
        SELECT * FROM transactions
        WHERE clinic_id = ? AND patient_id = ?
        ORDER BY due_date DESC, created_at DESC
      `)
      .all(clinic.id, pat.id)
      .map((tx) => ({
        id: tx.id,
        type: tx.type,
        category: tx.category,
        description: tx.description,
        amountCents: tx.amount_cents,
        method: tx.method,
        status: tx.status,
        pixTxid: tx.pix_txid,
        pixPayload: tx.pix_payload,
        dueDate: tx.due_date,
        paidAt: tx.paid_at,
        createdAt: tx.created_at,
      }));

    const recoveryActions = db
      .prepare(`
        SELECT * FROM recovery_actions
        WHERE clinic_id = ? AND patient_id = ?
        ORDER BY created_at DESC
      `)
      .all(clinic.id, pat.id)
      .map((ra) => ({
        id: ra.id,
        queueType: ra.queue_type,
        status: ra.status,
        potentialCents: ra.potential_cents,
        recoveredCents: ra.recovered_cents,
        channel: ra.channel,
        notes: ra.notes,
        createdAt: ra.created_at,
        resolvedAt: ra.resolved_at,
      }));

    const totalPaidCents = transactions
      .filter((t) => t.type === "income" && t.status === "paid")
      .reduce((acc, t) => acc + Number(t.amountCents || 0), 0);
    const totalPendingCents = transactions
      .filter((t) => t.type === "income" && t.status === "pending")
      .reduce((acc, t) => acc + Number(t.amountCents || 0), 0);
    const openProposalsCents = proposals
      .filter((p) => ["sent", "viewed"].includes(p.status))
      .reduce((acc, p) => acc + Number(p.finalCents || 0), 0);

    const structuredAllergies = db
      .prepare(`
        SELECT * FROM patient_allergies
        WHERE clinic_id = ? AND patient_id = ?
        ORDER BY CASE status WHEN 'ativo' THEN 0 WHEN 'inativo' THEN 1 ELSE 2 END, verified_at DESC
      `)
      .all(clinic.id, pat.id)
      .map((a) => ({
        id: a.id,
        substance: a.substance,
        reaction: a.reaction || "",
        severity: a.severity || "moderada",
        status: a.status || "ativo",
        source: a.source || "profissional",
        recordedBy: a.recorded_by || "",
        recordedRegistry: a.recorded_registry || "",
        verifiedAt: a.verified_at,
        updatedAt: a.updated_at,
        updatedBy: a.updated_by || "",
      }));

    const structuredMedications = db
      .prepare(`
        SELECT * FROM patient_medications
        WHERE clinic_id = ? AND patient_id = ?
        ORDER BY CASE status WHEN 'ativo' THEN 0 WHEN 'suspenso' THEN 1 ELSE 2 END, verified_at DESC
      `)
      .all(clinic.id, pat.id)
      .map((m) => ({
        id: m.id,
        name: m.name,
        dosage: m.dosage || "",
        frequency: m.frequency || "",
        route: m.route || "VO",
        status: m.status || "ativo",
        source: m.source || "profissional",
        recordedBy: m.recorded_by || "",
        recordedRegistry: m.recorded_registry || "",
        verifiedAt: m.verified_at,
        updatedAt: m.updated_at,
        updatedBy: m.updated_by || "",
      }));

    const firstName = String(pat.name || "").split(/\s+/)[0] || "ola";

    return res.json({
      clinic: formatClinicBrief(clinic),
      breakGlass: activeBreakGlass
        ? { active: true, id: activeBreakGlass.id, reason: activeBreakGlass.reason, expiresAt: activeBreakGlass.expires_at }
        : null,
      patient: {
        id: pat.id,
        clinicId: pat.clinic_id,
        name: pat.name,
        phone: pat.phone,
        email: pat.email,
        cpf: pat.cpf,
        birthDate: pat.birth_date,
        sex: pat.sex || "",
        contractId: pat.contract_id || null,
        motherName: pat.mother_name || "",
        socialName: pat.social_name || "",
        address: sanitizeAddress(safeJsonParse(pat.address_json, {})),
        addressLine: formatAddressOneLine(safeJsonParse(pat.address_json, {})),
        emergencyContact: sanitizeEmergencyContact(safeJsonParse(pat.emergency_contact_json, {})),
        stage: pat.stage,
        estimatedValueCents: pat.estimated_value_cents,
        source: pat.source,
        utmSource: pat.utm_source,
        utmCampaign: pat.utm_campaign,
        allergies: pat.allergies,
        medications: pat.medications,
        bloodType: pat.blood_type,
        chiefComplaint: pat.chief_complaint,
        triage: safeJsonParse(pat.triage_json, {}),
        tags: safeJsonParse(pat.tags_json, []),
        stageHistory: safeJsonParse(pat.stage_history_json, []),
        notes: pat.notes,
        lastVisitAt: pat.last_visit_at || null,
        createdAt: pat.created_at,
        updatedAt: pat.updated_at,
        whatsappUrl: buildWhatsAppUrl(
          pat.phone,
          `Ola ${firstName}! Aqui e da ${clinic.name}.`,
        ),
      },
      summary: {
        totalPaidCents,
        totalPendingCents,
        openProposalsCents,
        appointmentsCount: appointments.filter((a) => a.status !== "cancelled").length,
        completedCount: appointments.filter((a) => a.status === "completed").length,
        noShowCount: appointments.filter((a) => a.status === "no_show").length,
        notesCount: clinicalNotes.length,
        proposalsCount: proposals.length,
      },
      appointments,
      clinicalNotes,
      structuredAllergies,
      structuredMedications,
      proposals,
      transactions,
      recoveryActions,
    });
  });

  /**
   * PATCH /api/admin/patients/:id
   */
  router.patch("/patients/:id", (req, res) => {
    const clinic = req.clinic;
    const body = { ...(req.body || {}) };
    // Recepcao atualiza cadastro, nunca campo clinico.
    if (!hasClinicalAccess(req)) for (const k of CLINICAL_PATIENT_BODY_FIELDS) delete body[k];
    const current = db
      .prepare("SELECT * FROM patients WHERE id = ? AND clinic_id = ? LIMIT 1")
      .get(req.params.id, clinic.id);
    if (!current) {
      return res.status(404).json({ error: "Paciente nao encontrado.", code: "NOT_FOUND" });
    }
    // Convênio padrão do paciente: as consultas dele já nascem com esse "Pago por".
    if (body.contractId !== undefined) {
      let cid = body.contractId ? String(body.contractId) : null;
      if (cid && !db.prepare("SELECT 1 FROM contracts WHERE id = ? AND clinic_id = ? AND kind = 'convenio' AND status = 'ativo'").get(cid, clinic.id)) {
        return res.status(400).json({ error: "Escolha um convênio com contrato ativo.", code: "INVALID_PAYER" });
      }
      db.prepare("UPDATE patients SET contract_id = ? WHERE id = ?").run(cid, current.id);
      current.contract_id = cid;
    }

    const nextName =
      body.name !== undefined ? String(body.name).trim().slice(0, 140) : current.name;
    if (nextName.length < 2) {
      return res.status(400).json({ error: "Nome do paciente invalido.", code: "INVALID_NAME" });
    }

    const nextPhone =
      body.phone !== undefined ? normalizePhoneDigits(body.phone) : current.phone;
    if (nextPhone.length < 10) {
      return res.status(400).json({ error: "Telefone do paciente invalido.", code: "INVALID_PHONE" });
    }

    if (nextPhone !== current.phone) {
      const clash = db
        .prepare("SELECT id, name FROM patients WHERE clinic_id = ? AND phone = ? AND id != ? LIMIT 1")
        .get(clinic.id, nextPhone, current.id);
      if (clash) {
        return res.status(409).json({
          error: `Este telefone ja pertence ao paciente ${clash.name}.`,
          code: "DUPLICATE_PHONE",
        });
      }
    }

    let nextStage = current.stage;
    let nextStageHistory = current.stage_history_json;
    if (body.stage !== undefined && body.stage !== current.stage) {
      if (!STAGE_KEYS.has(body.stage)) {
        return res.status(400).json({ error: "Etapa do funil invalida.", code: "INVALID_STAGE" });
      }
      nextStage = body.stage;
      nextStageHistory = appendStageHistory(current.stage_history_json, {
        from: current.stage,
        stage: nextStage,
        note: body.stageNote || "Atualizado na ficha do paciente",
        by: req.user?.name || "admin",
      });
    }

    const nextTagsJson =
      body.tags !== undefined ? JSON.stringify(sanitizeTags(body.tags)) : current.tags_json;
    const nowIso = new Date().toISOString();

    const nextAddressJson = body.address !== undefined ? JSON.stringify(sanitizeAddress(body.address)) : (current.address_json || "{}");
    const nextEmergencyJson = body.emergencyContact !== undefined ? JSON.stringify(sanitizeEmergencyContact(body.emergencyContact)) : (current.emergency_contact_json || "{}");

    db.prepare(`
      UPDATE patients
      SET
        name = ?,
        phone = ?,
        email = ?,
        cpf = ?,
        birth_date = ?,
        sex = ?,
        mother_name = ?,
        social_name = ?,
        address_json = ?,
        emergency_contact_json = ?,
        stage = ?,
        estimated_value_cents = ?,
        source = ?,
        allergies = ?,
        medications = ?,
        blood_type = ?,
        chief_complaint = ?,
        tags_json = ?,
        stage_history_json = ?,
        notes = ?,
        updated_at = ?
      WHERE id = ? AND clinic_id = ?
    `).run(
      nextName,
      nextPhone,
      body.email !== undefined ? String(body.email).trim().toLowerCase().slice(0, 140) : current.email,
      body.cpf !== undefined ? String(body.cpf).replace(/\D/g, "").slice(0, 14) : current.cpf,
      body.birthDate !== undefined ? String(body.birthDate).trim().slice(0, 20) : current.birth_date,
      body.sex !== undefined ? (["F", "M", "O", "I"].includes(String(body.sex).trim().toUpperCase()) ? String(body.sex).trim().toUpperCase() : "") : (current.sex || ""),
      body.motherName !== undefined ? String(body.motherName).trim().slice(0, 140) : (current.mother_name || ""),
      body.socialName !== undefined ? String(body.socialName).trim().slice(0, 140) : (current.social_name || ""),
      nextAddressJson,
      nextEmergencyJson,
      nextStage,
      body.estimatedValueCents !== undefined
        ? Math.max(0, Number(body.estimatedValueCents))
        : current.estimated_value_cents,
      body.source !== undefined ? String(body.source).trim().slice(0, 60) : current.source,
      body.allergies !== undefined ? String(body.allergies).trim().slice(0, 400) : current.allergies,
      body.medications !== undefined ? String(body.medications).trim().slice(0, 400) : current.medications,
      body.bloodType !== undefined ? String(body.bloodType).trim().slice(0, 10) : current.blood_type,
      body.chiefComplaint !== undefined
        ? String(body.chiefComplaint).trim().slice(0, 500)
        : current.chief_complaint,
      nextTagsJson,
      nextStageHistory,
      body.notes !== undefined ? String(body.notes).trim().slice(0, 2000) : current.notes,
      nowIso,
      current.id,
      clinic.id,
    );

    const updated = db.prepare("SELECT * FROM patients WHERE id = ?").get(current.id);
    return res.json({
      patient: {
        id: updated.id,
        clinicId: updated.clinic_id,
        name: updated.name,
        phone: updated.phone,
        email: updated.email,
        cpf: updated.cpf,
        birthDate: updated.birth_date,
        sex: updated.sex || "",
        contractId: updated.contract_id || null,
        motherName: updated.mother_name || "",
        socialName: updated.social_name || "",
        address: sanitizeAddress(safeJsonParse(updated.address_json, {})),
        addressLine: formatAddressOneLine(safeJsonParse(updated.address_json, {})),
        emergencyContact: sanitizeEmergencyContact(safeJsonParse(updated.emergency_contact_json, {})),
        stage: updated.stage,
        estimatedValueCents: updated.estimated_value_cents,
        source: updated.source,
        allergies: updated.allergies,
        medications: updated.medications,
        bloodType: updated.blood_type,
        chiefComplaint: updated.chief_complaint,
        tags: safeJsonParse(updated.tags_json, []),
        stageHistory: safeJsonParse(updated.stage_history_json, []),
        notes: updated.notes,
        lastVisitAt: updated.last_visit_at || null,
        createdAt: updated.created_at,
        updatedAt: updated.updated_at,
      },
    });
  });

  /**
   * DELETE /api/admin/patients/:id
   */
  /**
   * DELETE /api/admin/patients/:id (só gestão)
   * LGPD + Lei 13.787/2018: prontuário se guarda por 20 anos. Se o paciente tem atendimento,
   * prontuário, exame, anexo ou problema registrado, a ficha é ARQUIVADA: some das listas e do
   * CRM, perde os dados de marketing, e o prontuário fica guardado. Se é só um contato (nunca foi
   * atendido), os dados são apagados de verdade. As duas coisas ficam no registro de auditoria.
   */
  router.delete("/patients/:id", (req, res) => {
    const clinic = req.clinic;
    if (!req.clinicAccesses?.has("gestao")) {
      return res.status(403).json({ error: "Só a gestão remove paciente.", code: "FORBIDDEN" });
    }
    const current = db
      .prepare("SELECT id, archived_at FROM patients WHERE id = ? AND clinic_id = ? LIMIT 1")
      .get(req.params.id, clinic.id);
    if (!current) {
      return res.status(404).json({ error: "Paciente nao encontrado.", code: "NOT_FOUND" });
    }
    const conta = (sql) => {
      try {
        return db.prepare(sql).get(current.id).n;
      } catch {
        return 0;
      }
    };
    const temProntuario =
      conta("SELECT COUNT(*) AS n FROM clinical_notes WHERE patient_id = ?") +
        conta("SELECT COUNT(*) AS n FROM exames WHERE patient_id = ?") +
        conta("SELECT COUNT(*) AS n FROM anexos WHERE patient_id = ?") +
        conta("SELECT COUNT(*) AS n FROM patient_problems WHERE patient_id = ?") +
        conta("SELECT COUNT(*) AS n FROM appointments WHERE patient_id = ? AND (status IN ('completed', 'in_progress', 'waiting') OR checked_in_at IS NOT NULL)") >
      0;
    const now = new Date().toISOString();
    if (temProntuario) {
      db.prepare(`
        UPDATE patients SET archived_at = COALESCE(archived_at, ?), utm_source = '', utm_campaign = '', tags_json = '[]',
          estimated_value_cents = 0, stage_history_json = '[]', updated_at = ?
        WHERE id = ? AND clinic_id = ?
      `).run(now, now, current.id, clinic.id);
      audit(db, req, "patient.archive", { userId: req.user.id, clinicId: clinic.id, status: 200, meta: { patientId: current.id } });
      return res.json({ ok: true, id: current.id, archived: true, message: "Paciente arquivado. O prontuário fica guardado por 20 anos, como manda a lei." });
    }
    db.prepare("UPDATE wa_contacts SET patient_id = NULL WHERE patient_id = ? AND clinic_id = ?").run(current.id, clinic.id);
    db.prepare("DELETE FROM patients WHERE id = ? AND clinic_id = ?").run(current.id, clinic.id);
    audit(db, req, "patient.delete", { userId: req.user.id, clinicId: clinic.id, status: 200, meta: { patientId: current.id } });
    return res.json({ ok: true, id: current.id, archived: false, message: "Dados do paciente apagados." });
  });

  /**
   * PATCH /api/admin/clinic/visibility
   * Define se profissionais veem toda a carteira da clínica ("clinic") ou apenas próprios pacientes/consultas ("own" + break-glass).
   */
  router.patch("/clinic/visibility", (req, res) => {
    const clinic = req.clinic;
    if (!req.clinicAccesses?.has("gestao")) {
      return res.status(403).json({ error: "Apenas a gestão pode alterar a política de visibilidade.", code: "FORBIDDEN" });
    }
    const scope = String(req.body?.professionalScope || "").trim();
    if (!["clinic", "own"].includes(scope)) {
      return res.status(400).json({ error: "Use professionalScope igual a 'clinic' ou 'own'.", code: "INVALID_SCOPE" });
    }
    const nowIso = new Date().toISOString();
    db.prepare("UPDATE clinics SET professional_scope = ?, updated_at = ? WHERE id = ?").run(scope, nowIso, clinic.id);
    req.clinic.professional_scope = scope;
    audit(db, req, "clinic.visibility.updated", {
      userId: req.user?.id,
      clinicId: clinic.id,
      status: 200,
      meta: { professionalScope: scope },
    });
    return res.json({ professionalScope: scope });
  });

  /**
   * PATCH /api/admin/clinic/security-policy
   * Configura timeout de inatividade clínica (0 = desativado, ou 5 a 120 min) e exigência recomendada de 2FA.
   */
  router.patch("/clinic/security-policy", (req, res) => {
    const clinic = req.clinic;
    if (!req.clinicAccesses?.has("gestao")) {
      return res.status(403).json({ error: "Apenas a gestão pode alterar a política de segurança.", code: "FORBIDDEN" });
    }
    const rawMin = req.body?.clinicalIdleTimeoutMin;
    let idleMin = Number(clinic.clinical_idle_timeout_min ?? 15);
    if (rawMin !== undefined) {
      const parsed = Math.floor(Number(rawMin));
      if (!Number.isFinite(parsed) || (parsed !== 0 && (parsed < 5 || parsed > 120))) {
        return res.status(400).json({
          error: "Informe um tempo entre 5 e 120 minutos (ou 0 para desativar o bloqueio automático).",
          code: "INVALID_IDLE_TIMEOUT",
        });
      }
      idleMin = parsed;
    }
    const req2fa =
      req.body?.require2faClinical !== undefined
        ? (req.body.require2faClinical ? 1 : 0)
        : Number(clinic.require_2fa_clinical || 0);
    const nowIso = new Date().toISOString();
    db.prepare(
      "UPDATE clinics SET clinical_idle_timeout_min = ?, require_2fa_clinical = ?, updated_at = ? WHERE id = ?",
    ).run(idleMin, req2fa, nowIso, clinic.id);
    req.clinic.clinical_idle_timeout_min = idleMin;
    req.clinic.require_2fa_clinical = req2fa;
    audit(db, req, "clinic.security_policy.updated", {
      userId: req.user?.id,
      clinicId: clinic.id,
      status: 200,
      meta: { clinicalIdleTimeoutMin: idleMin, require2faClinical: Boolean(req2fa) },
    });
    return res.json({
      clinicalIdleTimeoutMin: idleMin,
      require2faClinical: Boolean(req2fa),
    });
  });

  /**
   * POST /api/admin/patients/:id/break-glass
   * Libera acesso emergencial temporário e auditado a um paciente fora da carteira do profissional.
   */
  router.post("/patients/:id/break-glass", (req, res) => {
    const clinic = req.clinic;
    if (!hasClinicalAccess(req)) {
      return res.status(403).json({ error: "Acesso emergencial restrito à equipe clínica.", code: "FORBIDDEN" });
    }
    const pat = db.prepare("SELECT id, name FROM patients WHERE id = ? AND clinic_id = ? LIMIT 1").get(req.params.id, clinic.id);
    if (!pat) return res.status(404).json({ error: "Paciente nao encontrado.", code: "NOT_FOUND" });
    const reason = String(req.body?.reason || "").trim().slice(0, 500);
    if (reason.length < 10) {
      return res.status(400).json({ error: "Informe justificativa clínica com pelo menos 10 caracteres para o acesso emergencial (break-glass).", code: "REASON_REQUIRED" });
    }
    const hours = Math.min(24, Math.max(1, Number(req.body?.durationHours) || 4));
    const now = new Date();
    const createdAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + hours * 3600 * 1000).toISOString();
    const id = makeId("bgl");
    db.prepare(`
      INSERT INTO break_glass_access (id, clinic_id, user_id, professional_id, patient_id, reason, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, clinic.id, req.user?.id || "", req.professionalId || null, pat.id, reason, createdAt, expiresAt);
    audit(db, req, "patient.break_glass", {
      userId: req.user?.id,
      clinicId: clinic.id,
      status: 201,
      meta: { breakGlassId: id, patientId: pat.id, professionalId: req.professionalId || null, reason, expiresAt },
    });
    return res.status(201).json({
      breakGlass: { id, patientId: pat.id, reason, createdAt, expiresAt, durationHours: hours },
    });
  });

  /**
   * GET /api/admin/patients/:id/export (só gestão)
   * Direito de acesso e portabilidade (LGPD art. 18): tudo o que a clínica guarda do paciente, num arquivo.
   */
  /**
   * GET /api/admin/audit-logs (só gestão)
   * Leitura paginada da trilha de auditoria e acessos break-glass ativos (sem expor segredos).
   */
  router.get("/audit-logs", (req, res) => {
    const clinic = req.clinic;
    if (!req.clinicAccesses?.has("gestao")) {
      return res.status(403).json({ error: "Apenas a gestão pode consultar a trilha de auditoria.", code: "FORBIDDEN" });
    }
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const actionFilter = String(req.query.action || "").trim();
    const onlyBreakGlass = req.query.onlyBreakGlass === "1" || req.query.onlyBreakGlass === "true";
    const userIdFilter = String(req.query.userId || "").trim();
    const patientIdFilter = String(req.query.patientId || "").trim();

    const conditions = ["a.clinic_id = ?"];
    const params = [clinic.id];
    if (onlyBreakGlass) {
      conditions.push("(a.action = 'patient.break_glass' OR a.action = 'patient.read_break_glass')");
    } else if (actionFilter) {
      conditions.push("a.action = ?");
      params.push(actionFilter);
    }
    if (userIdFilter) {
      conditions.push("a.user_id = ?");
      params.push(userIdFilter);
    }
    if (patientIdFilter) {
      conditions.push("a.meta_json LIKE ?");
      params.push(`%${patientIdFilter}%`);
    }
    const whereSql = conditions.join(" AND ");
    const totalRow = db.prepare(`SELECT COUNT(*) AS n FROM audit_log a WHERE ${whereSql}`).get(...params);
    const rows = db.prepare(`
      SELECT a.id, a.seq, a.prev_hash, a.entry_hash, a.user_id, a.action, a.method, a.path, a.status, a.ip, a.meta_json, a.created_at,
             u.name AS user_name, u.email AS user_email
      FROM audit_log a
      LEFT JOIN users u ON u.id = a.user_id
      WHERE ${whereSql}
      ORDER BY a.created_at DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset);

    const scrubMeta = (raw) => {
      const parsed = safeJsonParse(raw, {});
      if (!parsed || typeof parsed !== "object") return {};
      const out = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (/token|secret|password|hash|apikey|api_key|authorization/i.test(k)) continue;
        out[k] = v;
      }
      return out;
    };

    const items = rows.map((r) => ({
      id: r.id,
      seq: r.seq ?? null,
      prevHash: r.prev_hash || "",
      entryHash: r.entry_hash || "",
      userId: r.user_id || null,
      userName: r.user_name || null,
      userEmail: r.user_email || null,
      action: r.action,
      method: r.method,
      path: r.path,
      status: r.status,
      ip: r.ip || "",
      meta: scrubMeta(r.meta_json),
      createdAt: r.created_at,
    }));

    const nowIso = new Date().toISOString();
    const activeBreakGlass = db.prepare(`
      SELECT bg.id, bg.user_id, bg.professional_id, bg.patient_id, bg.reason, bg.created_at, bg.expires_at,
             u.name AS user_name, u.email AS user_email,
             p.name AS patient_name
      FROM break_glass_access bg
      LEFT JOIN users u ON u.id = bg.user_id
      LEFT JOIN patients p ON p.id = bg.patient_id
      WHERE bg.clinic_id = ? AND bg.expires_at > ?
      ORDER BY bg.created_at DESC
      LIMIT 50
    `).all(clinic.id, nowIso).map((bg) => ({
      id: bg.id,
      userId: bg.user_id,
      userName: bg.user_name || null,
      userEmail: bg.user_email || null,
      professionalId: bg.professional_id || null,
      patientId: bg.patient_id,
      patientName: bg.patient_name || null,
      reason: bg.reason,
      createdAt: bg.created_at,
      expiresAt: bg.expires_at,
    }));

    const headRow = db.prepare("SELECT seq, entry_hash FROM audit_log WHERE seq IS NOT NULL ORDER BY seq DESC LIMIT 1").get();
    return res.json({
      items,
      total: Number(totalRow?.n || 0),
      limit,
      offset,
      activeBreakGlass,
      chainHead: {
        seq: Number(headRow?.seq || 0),
        entryHash: headRow?.entry_hash || "",
      },
    });
  });

  /**
   * GET /api/admin/audit-logs/verify (só gestão)
   * Revalida toda a cadeia criptográfica SHA-256 (Tamper-Evident Hash Chain)
   * e confirma se os triggers SQLite append-only estão ativos (padrão SBIS/CFM NGS2).
   */
  router.get("/audit-logs/verify", (req, res) => {
    const clinic = req.clinic;
    if (!req.clinicAccesses?.has("gestao")) {
      return res.status(403).json({ error: "Apenas a gestão pode verificar a integridade da auditoria.", code: "FORBIDDEN" });
    }
    const report = verifyAuditChain(db, { clinicId: clinic.id });
    return res.json(report);
  });

  const CONSENT_CATEGORIES = new Set([
    "privacy_notice",
    "procedure",
    "communication_whatsapp",
    "communication_email",
    "ai_processing",
    "data_sharing",
  ]);
  const CONSENT_STATUSES = new Set(["granted", "revoked", "declined"]);
  const CONSENT_LEGAL_BASES = new Set(["consent", "tutela_saude", "obrigacao_legal", "execucao_contrato"]);
  const CONSENT_CHANNELS = new Set(["presencial", "triage_web", "whatsapp", "portal"]);

  const formatConsent = (row) => ({
    id: row.id,
    patientId: row.patient_id,
    category: row.category,
    status: row.status,
    termVersion: row.term_version,
    legalBasis: row.legal_basis,
    scopeDetail: row.scope_detail || "",
    guardianName: row.guardian_name || "",
    guardianDocument: row.guardian_document || "",
    evidenceChannel: row.evidence_channel || "presencial",
    recordedBy: row.recorded_by || "",
    recordedAt: row.recorded_at,
    revocationReason: row.revocation_reason || "",
  });

  /**
   * GET /api/admin/patients/:id/consents
   * Lista histórico imutável e estado vigente de consentimentos e preferências do paciente (LGPD).
   */
  router.get("/patients/:id/consents", (req, res) => {
    const clinic = req.clinic;
    const pat = db.prepare("SELECT id FROM patients WHERE id = ? AND clinic_id = ? LIMIT 1").get(req.params.id, clinic.id);
    if (!pat) return res.status(404).json({ error: "Paciente nao encontrado.", code: "NOT_FOUND" });
    if (isRestrictedToOwnProfessional(req) && !professionalCanAccessPatient(db, clinic.id, req.professionalId, pat.id) && !getActiveBreakGlass(db, clinic.id, req.user?.id, pat.id)) {
      return res.status(403).json({
        error: "Paciente fora da sua carteira. Solicite acesso emergencial (break-glass) com justificativa clínica.",
        code: "BREAK_GLASS_REQUIRED",
        patientId: pat.id,
      });
    }
    const rows = db.prepare(`
      SELECT * FROM patient_consents
      WHERE clinic_id = ? AND patient_id = ?
      ORDER BY recorded_at DESC, rowid DESC
    `).all(clinic.id, pat.id);
    const items = rows.map(formatConsent);
    const latestByCategory = {};
    for (const item of items) {
      if (!latestByCategory[item.category]) latestByCategory[item.category] = item;
    }
    return res.json({ items, latestByCategory });
  });

  /**
   * POST /api/admin/patients/:id/consents
   * Registra novo evento versionado (append-only) de consentimento, ciência ou revogação.
   */
  router.post("/patients/:id/consents", (req, res) => {
    const clinic = req.clinic;
    const pat = db.prepare("SELECT id FROM patients WHERE id = ? AND clinic_id = ? LIMIT 1").get(req.params.id, clinic.id);
    if (!pat) return res.status(404).json({ error: "Paciente nao encontrado.", code: "NOT_FOUND" });
    if (isRestrictedToOwnProfessional(req) && !professionalCanAccessPatient(db, clinic.id, req.professionalId, pat.id) && !getActiveBreakGlass(db, clinic.id, req.user?.id, pat.id)) {
      return res.status(403).json({
        error: "Paciente fora da sua carteira. Solicite acesso emergencial (break-glass) com justificativa clínica.",
        code: "BREAK_GLASS_REQUIRED",
        patientId: pat.id,
      });
    }
    const body = req.body || {};
    const category = String(body.category || "").trim();
    const status = String(body.status || "").trim();
    const legalBasis = String(body.legalBasis || (category === "privacy_notice" ? "tutela_saude" : "consent")).trim();
    const evidenceChannel = String(body.evidenceChannel || "presencial").trim();
    const termVersion = String(body.termVersion || "2026-12-06").trim().slice(0, 40) || "2026-12-06";
    const scopeDetail = String(body.scopeDetail || "").trim().slice(0, 300);
    const guardianName = String(body.guardianName || "").trim().slice(0, 140);
    const guardianDocument = String(body.guardianDocument || "").trim().slice(0, 40);
    const revocationReason = String(body.revocationReason || "").trim().slice(0, 300);

    if (!CONSENT_CATEGORIES.has(category)) {
      return res.status(400).json({ error: "Categoria de consentimento inválida.", code: "INVALID_CONSENT_CATEGORY" });
    }
    if (!CONSENT_STATUSES.has(status)) {
      return res.status(400).json({ error: "Status de consentimento inválido. Use granted, revoked ou declined.", code: "INVALID_CONSENT_STATUS" });
    }
    if (!CONSENT_LEGAL_BASES.has(legalBasis)) {
      return res.status(400).json({ error: "Base legal inválida.", code: "INVALID_LEGAL_BASIS" });
    }
    if (!CONSENT_CHANNELS.has(evidenceChannel)) {
      return res.status(400).json({ error: "Canal de evidência inválido.", code: "INVALID_EVIDENCE_CHANNEL" });
    }
    if (category === "procedure" && scopeDetail.length < 3) {
      return res.status(400).json({ error: "Informe o procedimento específico para o consentimento informado.", code: "SCOPE_DETAIL_REQUIRED" });
    }

    const id = makeId("cns");
    const recordedAt = new Date().toISOString();
    const recordedBy = String(req.user?.name || req.user?.email || "Equipe").slice(0, 120);
    db.prepare(`
      INSERT INTO patient_consents (
        id, clinic_id, patient_id, category, status, term_version, legal_basis,
        scope_detail, guardian_name, guardian_document, evidence_channel,
        recorded_by, recorded_at, revocation_reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, clinic.id, pat.id, category, status, termVersion, legalBasis,
      scopeDetail, guardianName, guardianDocument, evidenceChannel,
      recordedBy, recordedAt, revocationReason,
    );
    audit(db, req, "patient.consent_recorded", {
      userId: req.user?.id,
      clinicId: clinic.id,
      status: 201,
      meta: { consentId: id, patientId: pat.id, category, status, legalBasis, termVersion },
    });
    const created = db.prepare("SELECT * FROM patient_consents WHERE id = ?").get(id);
    return res.status(201).json({ consent: formatConsent(created) });
  });

  router.get("/patients/:id/export", (req, res) => {
    const clinic = req.clinic;
    if (!req.clinicAccesses?.has("gestao")) {
      return res.status(403).json({ error: "Só a gestão exporta os dados do paciente.", code: "FORBIDDEN" });
    }
    const patient = db.prepare("SELECT * FROM patients WHERE id = ? AND clinic_id = ? LIMIT 1").get(req.params.id, clinic.id);
    if (!patient) return res.status(404).json({ error: "Paciente nao encontrado.", code: "NOT_FOUND" });
    const limpa = (row) => {
      const o = { ...row };
      for (const k of Object.keys(o)) if (/token|secret|hash/i.test(k)) delete o[k];
      return o;
    };
    const todos = (sql, ...args) => {
      try {
        return db.prepare(sql).all(...args).map(limpa);
      } catch {
        return [];
      }
    };
    const contatos = todos("SELECT * FROM wa_contacts WHERE patient_id = ? AND clinic_id = ?", patient.id, clinic.id);
    const dados = {
      geradoEm: new Date().toISOString(),
      clinica: { nome: clinic.name, slug: clinic.slug },
      aviso: "Cópia dos dados pessoais que a clínica guarda sobre você (LGPD, art. 18). Arquivos anexados (exames, imagens) são listados; peça a cópia deles à clínica.",
      paciente: limpa(patient),
      consultas: todos("SELECT * FROM appointments WHERE patient_id = ? AND clinic_id = ? ORDER BY starts_at", patient.id, clinic.id),
      prontuario: todos("SELECT * FROM clinical_notes WHERE patient_id = ? ORDER BY created_at", patient.id),
      problemas: todos("SELECT * FROM patient_problems WHERE patient_id = ?", patient.id),
      alergias_estruturadas: todos("SELECT * FROM patient_allergies WHERE patient_id = ?", patient.id),
      medicamentos_estruturados: todos("SELECT * FROM patient_medications WHERE patient_id = ?", patient.id),
      exames: todos("SELECT * FROM exames WHERE patient_id = ?", patient.id).map(({ file_path, ...resto }) => resto),
      anexos: todos("SELECT * FROM anexos WHERE patient_id = ?", patient.id).map(({ file_path, ...resto }) => resto),
      consentimentos: todos("SELECT * FROM patient_consents WHERE patient_id = ? AND clinic_id = ? ORDER BY recorded_at DESC", patient.id, clinic.id),
      propostas: todos("SELECT * FROM proposals WHERE patient_id = ?", patient.id),
      pagamentos: todos("SELECT * FROM transactions WHERE patient_id = ? AND clinic_id = ?", patient.id, clinic.id),
      whatsapp: contatos.map((c) => ({
        contato: c,
        mensagens: todos("SELECT direction, author, body, created_at FROM wa_messages WHERE contact_id = ? AND clinic_id = ? ORDER BY created_at", c.id, clinic.id),
      })),
    };
    audit(db, req, "patient.export", { userId: req.user.id, clinicId: clinic.id, status: 200, meta: { patientId: patient.id } });
    const nome = String(patient.name || "paciente").normalize("NFD").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "paciente";
    res.setHeader("Content-Disposition", `attachment; filename="dados-${nome}.json"`);
    res.setHeader("Cache-Control", "no-store");
    return res.type("application/json").send(JSON.stringify(dados, null, 2));
  });

  /**
   * POST /api/admin/patients/:id/stage
   */
  router.post("/patients/:id/stage", (req, res) => {
    const clinic = req.clinic;
    const stage = String(req.body?.stage || "").trim();
    const note = String(req.body?.note || "").trim().slice(0, 240);

    if (!STAGE_KEYS.has(stage)) {
      return res.status(400).json({
        error: `Etapa invalida. Use uma de: ${Array.from(STAGE_KEYS).join(", ")}.`,
        code: "INVALID_STAGE",
      });
    }

    const current = db
      .prepare("SELECT * FROM patients WHERE id = ? AND clinic_id = ? LIMIT 1")
      .get(req.params.id, clinic.id);
    if (!current) {
      return res.status(404).json({ error: "Paciente nao encontrado.", code: "NOT_FOUND" });
    }

    const nowIso = new Date().toISOString();
    const nextHistory = appendStageHistory(current.stage_history_json, {
      from: current.stage,
      stage,
      note: note || `Movido de ${current.stage} para ${stage}`,
      by: req.user?.name || "admin",
    });

    db.prepare(`
      UPDATE patients
      SET stage = ?, stage_history_json = ?, updated_at = ?
      WHERE id = ? AND clinic_id = ?
    `).run(stage, nextHistory, nowIso, current.id, clinic.id);

    dispatchWebhookEvent(db, clinic.id, "patient.stage_changed", {
      patientId: current.id,
      patientName: current.name,
      fromStage: current.stage,
      toStage: stage,
      note,
    });

    return res.json({
      ok: true,
      patientId: current.id,
      previousStage: current.stage,
      stage,
      stageHistory: safeJsonParse(nextHistory, []),
      updatedAt: nowIso,
    });
  });

  /**
   * GET /api/admin/dcb/search
   * Busca de principios ativos padronizados (DCB/ANVISA) e classificacao regulatoria
   * (Receita Simples, Antimicrobiano RDC 471/2021, Controle Especial C1 e Notificacao A/B).
   */
  router.get("/dcb/search", (req, res) => {
    const q = String(req.query?.q || "").trim();
    const limit = Number(req.query?.limit) || 15;
    const items = searchDcbCatalog(q, limit);
    return res.json({
      items,
      types: PRESCRIPTION_TYPE_META,
      notice: "Catálogo inicial de apoio baseado na DCB/ANVISA e Portaria SVS/MS 344/1998. Exige homologação do Responsável Técnico.",
    });
  });

  /**
   * POST /api/admin/patients/:id/notes
   * Evolucao clinica SOAP com odontograma, anamnese, receita A4 ou atestado com CID-10.
   */
  router.post("/patients/:id/notes", (req, res) => {
    const clinic = req.clinic;
    const body = req.body || {};
    const patient = db
      .prepare("SELECT id, name, address_json FROM patients WHERE id = ? AND clinic_id = ? LIMIT 1")
      .get(req.params.id, clinic.id);
    if (!patient) {
      return res.status(404).json({ error: "Paciente nao encontrado.", code: "NOT_FOUND" });
    }

    const actorProfessionalId = req.professionalId || null;
    if (body.professionalId && String(body.professionalId).trim() !== actorProfessionalId) {
      return res.status(403).json({ error: "O profissional do registro deve ser o profissional vinculado à sua sessão.", code: "NOTE_AUTHOR_MISMATCH" });
    }
    if (isRestrictedToOwnProfessional(req) && !professionalCanAccessPatient(db, clinic.id, actorProfessionalId, patient.id) && !getActiveBreakGlass(db, clinic.id, req.user?.id, patient.id)) {
      return res.status(403).json({ error: "Paciente fora da sua carteira. Solicite acesso emergencial com justificativa.", code: "PROFESSIONAL_SCOPE_RESTRICTED" });
    }
    const actorProfessional = actorProfessionalId
      ? db.prepare("SELECT id, name, registry FROM professionals WHERE id = ? AND clinic_id = ? LIMIT 1").get(actorProfessionalId, clinic.id)
      : null;

    const noteType = NOTE_TYPES.has(body.noteType) ? body.noteType : "evolution";
    const title = String(body.title || "").trim().slice(0, 180);
    const subjective = String(body.subjective || "").trim().slice(0, 4000);
    const objective = String(body.objective || "").trim().slice(0, 4000);
    const assessment = String(body.assessment || "").trim().slice(0, 4000);
    const plan = String(body.plan || "").trim().slice(0, 4000);
    const content = String(body.content || "").trim().slice(0, 8000);
    const cidCode = String(body.cidCode || "").trim().toUpperCase().slice(0, 16);
    const cidLabel = String(body.cidLabel || "").trim().slice(0, 200);
    const prescription = sanitizePrescriptionItems(body.prescription);
    const specialtyData = sanitizeSpecialtyData(body.specialtyData);
    const hasSpecialtyData = Object.keys(specialtyData).length > 0;

    if (!title && !subjective && !objective && !assessment && !plan && !content && prescription.length === 0 && !hasSpecialtyData) {
      return res.status(400).json({
        error: "Preencha ao menos um campo clinico (SOAP, conteudo ou prescricao).",
        code: "EMPTY_NOTE",
      });
    }

    const professionalId = actorProfessional?.id || null;
    const signedByRegistry = "";
    const authorName = String(actorProfessional?.name || req.user?.name || "").trim().slice(0, 120);
    const noteStatus = body.status === "draft" ? "draft" : "finalized";
    const encounter = clinicalEncounter(body);

    let appointmentId = null;
    if (body.appointmentId) {
      const appt = db
        .prepare("SELECT id FROM appointments WHERE id = ? AND clinic_id = ? AND patient_id = ? LIMIT 1")
        .get(String(body.appointmentId).trim(), clinic.id, patient.id);
      if (!appt) {
        return res.status(400).json({ error: "Agendamento inválido para este paciente.", code: "INVALID_NOTE_APPOINTMENT" });
      }
      appointmentId = appt.id;
    }

    const noteId = makeId("note");
    const nowIso = new Date().toISOString();
    const finalTitle =
      title ||
      (noteType === "prescription"
        ? "Receituário"
        : noteType === "certificate"
          ? "Atestado Odontológico"
          : noteType === "exam_request"
            ? "Solicitacao de Exames"
            : "Evolucao Clinica");

    db.prepare(`
      INSERT INTO clinical_notes (
        id, clinic_id, patient_id, appointment_id, professional_id,
        author_name, note_type, title, subjective, objective,
        assessment, plan, content, cid_code, cid_label,
        prescription_json, specialty_data_json, status, signed_at, signed_by_registry, finalized_at, finalized_by_user_id, created_at,
        encounter_at, encounter_modality, telemedicine_acknowledged_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      noteId,
      clinic.id,
      patient.id,
      appointmentId,
      professionalId,
      authorName,
      noteType,
      finalTitle,
      subjective,
      objective,
      assessment,
      plan,
      content,
      cidCode,
      cidLabel,
      JSON.stringify(prescription),
      JSON.stringify(specialtyData),
      noteStatus,
      null,
      "",
      noteStatus === "finalized" ? nowIso : null,
      noteStatus === "finalized" ? req.user?.id || null : null,
      nowIso,
      encounter.at,
      encounter.modality,
      encounter.acknowledgedAt,
    );

    const overrides = prescription.filter((p) => p.overrideReason);
    if (overrides.length > 0) {
      audit(db, req, "clinical_note.cds_override", {
        userId: req.user?.id,
        clinicId: clinic.id,
        status: 201,
        meta: { noteId, patientId: patient.id, count: overrides.length },
      });
    }
    db.prepare("UPDATE patients SET updated_at = ? WHERE id = ?").run(nowIso, patient.id);
    try {
      touchProblemFromNote(db, { clinicId: clinic.id, patientId: patient.id, cidCode, cidLabel, by: authorName, at: nowIso });
    } catch {
      /* lista de problemas e um extra: nao derruba a evolucao */
    }

    const resolvedPatientAddress =
      String(body.patientAddress || "").trim() ||
      formatAddressOneLine(safeJsonParse(patient.address_json, {}));
    const regulatory = evaluateControlledPrescription(prescription, {
      patientAddress: resolvedPatientAddress,
      signerRegistry: signedByRegistry || "",
      clinicAddress: clinic.address || "",
    });
    if (regulatory.primaryType !== "simples") {
      audit(db, req, "clinical_note.controlled_prescription", {
        userId: req.user?.id,
        clinicId: clinic.id,
        status: 201,
        meta: {
          noteId,
          patientId: patient.id,
          primaryType: regulatory.primaryType,
          typesFound: regulatory.typesFound,
          missingFields: regulatory.missingFields,
        },
      });
    }

    const created = db
      .prepare(`
        SELECT n.*, pr.name AS professional_name, pr.role AS professional_role, pr.registry AS professional_registry
        FROM clinical_notes n
        LEFT JOIN professionals pr ON pr.id = n.professional_id
        WHERE n.id = ?
      `)
      .get(noteId);

    return res.status(201).json({ note: formatClinicalNote(created), regulatory });
  });

  function formatUserCertificate(row) {
    if (!row) return null;
    const expired = row.valid_to ? Date.parse(row.valid_to) < Date.now() : false;
    return {
      id: row.id,
      label: row.label || row.common_name || "Certificado A1",
      provider: row.provider || "a1_pem",
      subject: row.subject || "",
      commonName: row.common_name || "",
      issuer: row.issuer || "",
      issuerCn: row.issuer_cn || "",
      serialNumber: row.serial_number || "",
      fingerprint256: row.fingerprint256 || "",
      validFrom: row.valid_from || "",
      validTo: row.valid_to || "",
      expired,
      isIcpBrasil: Boolean(row.is_icp_brasil),
      signatureAlg: row.signature_alg || "RSA-SHA256",
      active: Boolean(row.active) && !row.revoked_at,
      createdAt: row.created_at,
      revokedAt: row.revoked_at || null,
    };
  }

  /**
   * GET /api/admin/certificates/mine
   * Lista certificados digitais A1 do profissional logado (nunca retorna a chave privada).
   */
  router.get("/certificates/mine", (req, res) => {
    const clinic = req.clinic;
    const rows = db
      .prepare(`
        SELECT id, label, provider, subject, common_name, issuer, issuer_cn, serial_number,
               fingerprint256, valid_from, valid_to, is_icp_brasil, signature_alg, active, created_at, revoked_at
        FROM user_certificates
        WHERE user_id = ? AND clinic_id = ?
        ORDER BY active DESC, created_at DESC
        LIMIT 20
      `)
      .all(req.user.id, clinic.id);
    const certificates = rows.map(formatUserCertificate);
    const active = certificates.find((c) => c.active && !c.expired) || null;
    return res.json({
      active,
      certificates,
      providers: getSignerProvidersCatalog(),
    });
  });

  /**
   * POST /api/admin/certificates/mine
   * Instala certificado A1 (PEM + chave privada PKCS#8/RSA/EC), valida par criptográfico e cifra a chave em repouso.
   */
  router.post("/certificates/mine", (req, res) => {
    const clinic = req.clinic;
    const certPem = String(req.body?.certPem || "").trim();
    const keyPem = String(req.body?.keyPem || "").trim();
    const passphrase = String(req.body?.passphrase || "");
    const label = String(req.body?.label || "").trim().slice(0, 120);

    try {
      const { meta, normalizedCertPem, normalizedKeyPem } = validateCertificateAndKey({
        certPem,
        keyPem,
        passphrase,
      });
      const now = new Date().toISOString();
      const certId = makeId("crt");
      const keyPemEnc = encryptSecret(normalizedKeyPem);

      db.prepare(
        "UPDATE user_certificates SET active = 0, revoked_at = COALESCE(revoked_at, ?) WHERE user_id = ? AND clinic_id = ? AND active = 1"
      ).run(now, req.user.id, clinic.id);

      db.prepare(`
        INSERT INTO user_certificates (
          id, clinic_id, user_id, label, provider, subject, common_name, issuer, issuer_cn,
          serial_number, fingerprint256, valid_from, valid_to, is_icp_brasil, signature_alg,
          cert_pem, key_pem_enc, active, created_at
        ) VALUES (?, ?, ?, ?, 'a1_pem', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
      `).run(
        certId,
        clinic.id,
        req.user.id,
        label || meta.commonName || "Certificado A1",
        meta.subject,
        meta.commonName,
        meta.issuer,
        meta.issuerCn,
        meta.serialNumber,
        meta.fingerprint256,
        meta.validFrom,
        meta.validTo,
        meta.isIcpBrasil ? 1 : 0,
        meta.signatureAlg,
        normalizedCertPem,
        keyPemEnc,
        now
      );

      audit(db, req, "certificate.installed", {
        userId: req.user.id,
        clinicId: clinic.id,
        status: 201,
        meta: {
          certId,
          serialNumber: meta.serialNumber,
          isIcpBrasil: meta.isIcpBrasil,
          validTo: meta.validTo,
        },
      });

      const created = db.prepare("SELECT * FROM user_certificates WHERE id = ?").get(certId);
      return res.status(201).json({ certificate: formatUserCertificate(created) });
    } catch (err) {
      if (err instanceof IcpError) {
        return res.status(err.status || 400).json({ error: err.message, code: err.code });
      }
      return res.status(400).json({ error: "Não foi possível instalar o certificado digital.", code: "CERT_INSTALL_ERROR" });
    }
  });

  /**
   * DELETE /api/admin/certificates/mine/:certId
   * Revoga/desativa o certificado A1 sem apagar assinaturas históricas já emitidas.
   */
  router.delete("/certificates/mine/:certId", (req, res) => {
    const clinic = req.clinic;
    const existing = db
      .prepare("SELECT id, serial_number FROM user_certificates WHERE id = ? AND user_id = ? AND clinic_id = ? LIMIT 1")
      .get(req.params.certId, req.user.id, clinic.id);
    if (!existing) {
      return res.status(404).json({ error: "Certificado não encontrado.", code: "NOT_FOUND" });
    }
    const now = new Date().toISOString();
    db.prepare("UPDATE user_certificates SET active = 0, revoked_at = COALESCE(revoked_at, ?) WHERE id = ?").run(now, existing.id);
    audit(db, req, "certificate.revoked", {
      userId: req.user.id,
      clinicId: clinic.id,
      status: 200,
      meta: { certId: existing.id, serialNumber: existing.serial_number },
    });
    return res.json({ ok: true, id: existing.id, revokedAt: now });
  });

  /**
   * GET /api/admin/patients/:id/notes/:noteId/documents
   * Lista selos e assinaturas digitais emitidos para a evolução com conferência criptográfica ao vivo.
   */
  router.get("/patients/:id/notes/:noteId/documents", (req, res) => {
    const clinic = req.clinic;
    const rows = db
      .prepare(`
        SELECT * FROM clinical_documents
        WHERE note_id = ? AND patient_id = ? AND clinic_id = ?
        ORDER BY issued_at DESC
        LIMIT 30
      `)
      .all(req.params.noteId, req.params.id, clinic.id);
    const documents = rows.map((row) => {
      const check = verifyDocumentSignature({
        canonicalPayload: row.canonical_payload,
        sha256: row.sha256,
        signatureB64: row.signature_b64,
        signatureAlg: row.signature_alg,
        certPem: row.cert_pem,
      });
      return {
        id: row.id,
        noteId: row.note_id,
        kind: row.kind,
        verifyCode: row.verify_code,
        sha256: row.sha256,
        signerName: row.signer_name,
        signerRegistry: row.signer_registry,
        icpStatus: row.icp_status,
        cryptoSigned: check.signed,
        cryptoVerified: check.cryptoVerified,
        signatureAlg: row.signature_alg || "",
        signedAt: row.signed_at || null,
        certificate: check.signed
          ? {
              subject: row.cert_subject || "",
              issuer: row.cert_issuer || "",
              serialNumber: row.cert_serial || "",
              fingerprint256: row.cert_fingerprint256 || "",
              isIcpBrasil: row.icp_status === "assinado_icp_brasil_a1",
            }
          : null,
        verifyPath: `/api/public/verify-document/${row.verify_code}`,
        notice: describeIcpNotice(row.icp_status, check.cryptoVerified),
        issuedAt: row.issued_at,
      };
    });
    return res.json({ documents });
  });

  /**
   * POST /api/admin/patients/:id/notes/:noteId/documents
   * Gera selo SHA-256 e, se o profissional possuir certificado digital A1 ativo, assina criptograficamente.
   */
  router.post("/patients/:id/notes/:noteId/documents", (req, res) => {
    const clinic = req.clinic;
    const note = db
      .prepare(`
        SELECT n.*, pr.name AS professional_name, pr.registry AS professional_registry
        FROM clinical_notes n
        LEFT JOIN professionals pr ON pr.id = n.professional_id
        WHERE n.id = ? AND n.patient_id = ? AND n.clinic_id = ? LIMIT 1
      `)
      .get(req.params.noteId, req.params.id, clinic.id);
    if (!note) return res.status(404).json({ error: "Evolução não encontrada.", code: "NOT_FOUND" });

    const kind = ["receita", "atestado", "guia", "relatorio"].includes(String(req.body?.kind || ""))
      ? String(req.body.kind)
      : "relatorio";
    const issuedAt = new Date().toISOString();
    const signerName = note.professional_name || note.author_name || req.user?.name || "Profissional";
    const signerRegistry = note.signed_by_registry || note.professional_registry || "";
    const canonical = JSON.stringify({
      clinicId: clinic.id,
      noteId: note.id,
      kind,
      createdAt: note.created_at,
      subjective: note.subjective,
      objective: note.objective,
      assessment: note.assessment,
      plan: note.plan,
      cidCode: note.cid_code,
      prescription: note.prescription_json,
      issuedAt,
      signerName,
      signerRegistry,
    });
    let sha256 = nodeCrypto.createHash("sha256").update(canonical).digest("hex");
    // 20 caracteres Base32 sem ambiguidade (100 bits >= 96 bits), digitáveis em grupos de 5.
    const VERIFY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const rndBytes = nodeCrypto.randomBytes(20);
    const rawCode = Array.from(rndBytes, (b) => VERIFY_ALPHABET[b & 31]).join("");
    const verifyCode = `PLS-${rawCode.slice(0, 5)}-${rawCode.slice(5, 10)}-${rawCode.slice(10, 15)}-${rawCode.slice(15, 20)}`;
    const docId = makeId("doc");

    let icpStatus = "pendente_icp_brasil";
    let signatureB64 = "";
    let signatureAlg = "";
    let certId = null;
    let certSubject = "";
    let certIssuer = "";
    let certSerial = "";
    let certFingerprint256 = "";
    let certPem = "";
    let signedAt = null;

    if (req.body?.signWithCertificate !== false && req.user?.id) {
      const activeCert = db
        .prepare(`
          SELECT * FROM user_certificates
          WHERE user_id = ? AND clinic_id = ? AND active = 1 AND revoked_at IS NULL
          ORDER BY created_at DESC LIMIT 1
        `)
        .get(req.user.id, clinic.id);
      if (activeCert) {
        const keyPem = decryptSecret(activeCert.key_pem_enc);
        if (!keyPem) {
          return res.status(500).json({
            error: "Não foi possível abrir a chave cifrada do certificado A1. Reinstale o certificado em Meu Perfil.",
            code: "CERT_KEY_UNREADABLE",
          });
        }
        try {
          const signed = signCanonicalPayload({
            canonicalPayload: canonical,
            certPem: activeCert.cert_pem,
            keyPem,
          });
          sha256 = signed.sha256;
          signatureB64 = signed.signatureB64;
          signatureAlg = signed.signatureAlg;
          icpStatus = signed.icpStatus;
          certId = activeCert.id;
          certSubject = signed.meta.subject;
          certIssuer = signed.meta.issuer;
          certSerial = signed.meta.serialNumber;
          certFingerprint256 = signed.meta.fingerprint256;
          certPem = activeCert.cert_pem;
          signedAt = issuedAt;
        } catch (err) {
          if (err instanceof IcpError) {
            return res.status(err.status || 400).json({ error: err.message, code: err.code });
          }
          throw err;
        }
      }
    }

    db.prepare(`
      INSERT INTO clinical_documents (
        id, clinic_id, patient_id, note_id, kind, verify_code, sha256,
        signer_name, signer_registry, icp_status, issued_at,
        canonical_payload, signature_b64, signature_alg, cert_id,
        cert_subject, cert_issuer, cert_serial, cert_fingerprint256, cert_pem, signed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      docId,
      clinic.id,
      note.patient_id,
      note.id,
      kind,
      verifyCode,
      sha256,
      signerName,
      signerRegistry,
      icpStatus,
      issuedAt,
      canonical,
      signatureB64,
      signatureAlg,
      certId,
      certSubject,
      certIssuer,
      certSerial,
      certFingerprint256,
      certPem,
      signedAt
    );

    const rxRegulatory =
      kind === "receita"
        ? evaluateControlledPrescription(safeJsonParse(note.prescription_json, []), {
            signerRegistry,
            clinicAddress: clinic.address || "",
          })
        : null;

    audit(db, req, signatureB64 ? "clinical_document.signed" : "clinical_document.sealed", {
      userId: req.user?.id,
      clinicId: clinic.id,
      status: 201,
      meta: {
        docId,
        noteId: note.id,
        kind,
        verifyCode,
        icpStatus,
        certId,
        ...(rxRegulatory ? { prescriptionType: rxRegulatory.primaryType } : {}),
      },
    });

    const cryptoSigned = Boolean(signatureB64);
    return res.status(201).json({
      document: {
        id: docId,
        noteId: note.id,
        kind,
        verifyCode,
        sha256,
        signerName,
        signerRegistry,
        icpStatus,
        cryptoSigned,
        cryptoVerified: cryptoSigned && verifyDocumentSignature({
          canonicalPayload: canonical,
          sha256,
          signatureB64,
          signatureAlg,
          certPem,
        }).cryptoVerified,
        signatureScope: "canonical_note_payload",
        pdfSignature: "not_pades",
        signatureAlg,
        signedAt,
        certificate: cryptoSigned
          ? {
              subject: certSubject,
              issuer: certIssuer,
              serialNumber: certSerial,
              fingerprint256: certFingerprint256,
              isIcpBrasil: icpStatus === "assinado_icp_brasil_a1",
            }
          : null,
        verifyPath: `/api/public/verify-document/${verifyCode}`,
        notice: describeIcpNotice(icpStatus, cryptoSigned),
        issuedAt,
      },
    });
  });

  /**
   * PATCH /api/admin/patients/:id/notes/:noteId
   */
  router.patch("/patients/:id/notes/:noteId", (req, res) => {
    const clinic = req.clinic;
    const body = req.body || {};
    const current = db
      .prepare("SELECT * FROM clinical_notes WHERE id = ? AND patient_id = ? AND clinic_id = ? LIMIT 1")
      .get(req.params.noteId, req.params.id, clinic.id);
    if (!current) {
      return res.status(404).json({ error: "Registro clinico nao encontrado.", code: "NOT_FOUND" });
    }
    if (isRestrictedToOwnProfessional(req) && !professionalCanAccessPatient(db, clinic.id, req.professionalId, current.patient_id) && !getActiveBreakGlass(db, clinic.id, req.user?.id, current.patient_id)) {
      return res.status(403).json({ error: "Paciente fora da sua carteira. Solicite acesso emergencial com justificativa.", code: "PROFESSIONAL_SCOPE_RESTRICTED" });
    }
    const currentNoteState = (current.status || "finalized") === "draft" ? "draft" : "finalized";
    const noteEvent = body.status === "draft" ? "save_draft" : "finalize";
    const nextNoteStatus = transition("clinical_note", currentNoteState, noteEvent, {
      message: "Registro clínico finalizado é imutável. Registre um adendo ou retificação.",
      code: "NOTE_SIGNED_IMMUTABLE",
    });

    const encounter = clinicalEncounter(body, current);
    const nextPrescriptionJson =
      body.prescription !== undefined
        ? JSON.stringify(sanitizePrescriptionItems(body.prescription))
        : current.prescription_json;

    db.prepare(`
      UPDATE clinical_notes
      SET
        note_type = ?,
        title = ?,
        subjective = ?,
        objective = ?,
        assessment = ?,
        plan = ?,
        content = ?,
        cid_code = ?,
        cid_label = ?,
        prescription_json = ?,
        specialty_data_json = ?,
        status = ?,
        signed_at = NULL,
        finalized_at = ?,
        finalized_by_user_id = ?,
        encounter_at = ?,
        encounter_modality = ?,
        telemedicine_acknowledged_at = ?
      WHERE id = ?
    `).run(
      NOTE_TYPES.has(body.noteType) ? body.noteType : current.note_type,
      body.title !== undefined ? String(body.title).trim().slice(0, 180) : current.title,
      body.subjective !== undefined ? String(body.subjective).trim().slice(0, 4000) : current.subjective,
      body.objective !== undefined ? String(body.objective).trim().slice(0, 4000) : current.objective,
      body.assessment !== undefined ? String(body.assessment).trim().slice(0, 4000) : current.assessment,
      body.plan !== undefined ? String(body.plan).trim().slice(0, 4000) : current.plan,
      body.content !== undefined ? String(body.content).trim().slice(0, 8000) : current.content,
      body.cidCode !== undefined ? String(body.cidCode).trim().toUpperCase().slice(0, 16) : current.cid_code,
      body.cidLabel !== undefined ? String(body.cidLabel).trim().slice(0, 200) : current.cid_label,
      nextPrescriptionJson,
      body.specialtyData !== undefined ? JSON.stringify(sanitizeSpecialtyData(body.specialtyData)) : (current.specialty_data_json || "{}"),
      nextNoteStatus,
      nextNoteStatus === "draft" ? null : current.finalized_at || new Date().toISOString(),
      nextNoteStatus === "draft" ? null : current.finalized_by_user_id || req.user?.id || null,
      encounter.at,
      encounter.modality,
      encounter.acknowledgedAt,
      current.id,
    );

    const updated = db
      .prepare(`
        SELECT n.*, pr.name AS professional_name, pr.role AS professional_role, pr.registry AS professional_registry
        FROM clinical_notes n
        LEFT JOIN professionals pr ON pr.id = n.professional_id
        WHERE n.id = ?
      `)
      .get(current.id);

    return res.json({ note: formatClinicalNote(updated) });
  });

  /**
   * DELETE /api/admin/patients/:id/notes/:noteId
   */
  router.delete("/patients/:id/notes/:noteId", (req, res) => {
    const clinic = req.clinic;
    const current = db
      .prepare("SELECT id, status FROM clinical_notes WHERE id = ? AND patient_id = ? AND clinic_id = ? LIMIT 1")
      .get(req.params.noteId, req.params.id, clinic.id);
    if (!current) {
      return res.status(404).json({ error: "Registro clinico nao encontrado.", code: "NOT_FOUND" });
    }
    if ((current.status || "signed") !== "draft") {
      return res.status(409).json({
        error: "Registro clínico finalizado não pode ser apagado. Registre um adendo.",
        code: "NOTE_SIGNED_IMMUTABLE",
      });
    }
    db.prepare("DELETE FROM clinical_notes WHERE id = ?").run(current.id);
    return res.json({ ok: true, id: current.id });
  });

  /**
   * POST /api/admin/patients/:id/notes/:noteId/amendments
   * Adendo / retificação imutável vinculada a um registro clínico finalizado.
   */
  router.post("/patients/:id/notes/:noteId/amendments", (req, res) => {
    const clinic = req.clinic;
    const body = req.body || {};
    const parent = db
      .prepare("SELECT * FROM clinical_notes WHERE id = ? AND patient_id = ? AND clinic_id = ? LIMIT 1")
      .get(req.params.noteId, req.params.id, clinic.id);
    if (!parent) {
      return res.status(404).json({ error: "Evolução original não encontrada.", code: "NOT_FOUND" });
    }
    if (body.professionalId && String(body.professionalId).trim() !== (req.professionalId || null)) {
      return res.status(403).json({ error: "O autor do adendo deve ser o profissional vinculado à sua sessão.", code: "NOTE_AUTHOR_MISMATCH" });
    }
    if (isRestrictedToOwnProfessional(req) && !professionalCanAccessPatient(db, clinic.id, req.professionalId, parent.patient_id) && !getActiveBreakGlass(db, clinic.id, req.user?.id, parent.patient_id)) {
      return res.status(403).json({ error: "Paciente fora da sua carteira. Solicite acesso emergencial com justificativa.", code: "PROFESSIONAL_SCOPE_RESTRICTED" });
    }
    const reason = String(body.reason || body.amendmentReason || "").trim().slice(0, 300);
    const content = String(body.content || "").trim().slice(0, 4000);
    if (reason.length < 3 || content.length < 3) {
      return res.status(400).json({
        error: "Informe o motivo e o texto do adendo/retificação.",
        code: "INVALID_AMENDMENT",
      });
    }
    // Retificação do CID (opcional): o original não muda; o adendo mais novo vale.
    const retCid = String(body.cidCode || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (retCid && !/^[A-Z]\d{2}[0-9A-Z]?$/.test(retCid)) {
      return res.status(400).json({ error: "CID da retificação inválido (ex.: K02, K021).", code: "INVALID_CID" });
    }
    if (retCid && !req.professionalId) {
      // CID é diagnóstico: só quem atende retifica.
      return res.status(403).json({ error: "Só o profissional pode retificar o CID (é diagnóstico).", code: "CID_SO_PROFISSIONAL" });
    }
    const retCidLabel = retCid ? String(body.cidLabel || "").trim().slice(0, 250) : "";
    const noteId = makeId("note");
    const nowIso = new Date().toISOString();
    const professionalId = req.professionalId || null;
    const signedByRegistry = "";
    const author = professionalId
      ? db.prepare("SELECT name FROM professionals WHERE id = ? AND clinic_id = ? LIMIT 1").get(professionalId, clinic.id)
      : null;
    const authorName = String(author?.name || req.user?.name || "").trim().slice(0, 120);
    db.prepare(`
      INSERT INTO clinical_notes (
        id, clinic_id, patient_id, appointment_id, professional_id,
        author_name, note_type, title, subjective, objective,
        assessment, plan, content, cid_code, cid_label,
        prescription_json, specialty_data_json, status, signed_at, signed_by_registry,
        finalized_at, finalized_by_user_id, parent_note_id, amendment_reason, created_at,
        encounter_at, encounter_modality, telemedicine_acknowledged_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'amendment', ?, '', '', '', '', ?, ?, ?, '[]', '{}', 'finalized', NULL, '', ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      noteId,
      clinic.id,
      parent.patient_id,
      parent.appointment_id || null,
      professionalId,
      authorName,
      `Adendo / Retificação`,
      content,
      retCid,
      retCidLabel,
      nowIso,
      req.user?.id || null,
      parent.id,
      reason,
      nowIso,
      parent.encounter_at,
      parent.encounter_modality,
      parent.telemedicine_acknowledged_at,
    );
    audit(db, req, "clinical_note.amendment_created", {
      userId: req.user?.id,
      clinicId: clinic.id,
      status: 201,
      meta: {
        parentNoteId: parent.id,
        amendmentId: noteId,
        ...(retCid ? { cidDe: parent.cid_code || "", cidPara: retCid } : {}),
      },
    });
    const created = db
      .prepare(`
        SELECT n.*, pr.name AS professional_name, pr.role AS professional_role, pr.registry AS professional_registry
        FROM clinical_notes n
        LEFT JOIN professionals pr ON pr.id = n.professional_id
        WHERE n.id = ?
      `)
      .get(noteId);
    return res.status(201).json({ note: formatClinicalNote(created) });
  });

  // ---------------------------------------------------------------------------
  // Bloco 3 SBIS/CFM (P1 #7): Alergias e Medicamentos estruturados com proveniencia
  // ---------------------------------------------------------------------------
  const syncPatientAllergiesSummary = (clinicId, patientId, nowIso) => {
    const active = db
      .prepare("SELECT substance, severity FROM patient_allergies WHERE clinic_id = ? AND patient_id = ? AND status = 'ativo' ORDER BY verified_at DESC")
      .all(clinicId, patientId);
    const summary = active.map((a) => (a.severity === "grave" ? `${a.substance} (grave)` : a.substance)).join("; ").slice(0, 400);
    db.prepare("UPDATE patients SET allergies = ?, updated_at = ? WHERE id = ? AND clinic_id = ?").run(summary, nowIso, patientId, clinicId);
  };

  const syncPatientMedicationsSummary = (clinicId, patientId, nowIso) => {
    const active = db
      .prepare("SELECT name, dosage FROM patient_medications WHERE clinic_id = ? AND patient_id = ? AND status = 'ativo' ORDER BY verified_at DESC")
      .all(clinicId, patientId);
    const summary = active.map((m) => (m.dosage ? `${m.name} ${m.dosage}` : m.name)).join("; ").slice(0, 400);
    db.prepare("UPDATE patients SET medications = ?, updated_at = ? WHERE id = ? AND clinic_id = ?").run(summary, nowIso, patientId, clinicId);
  };

  const resolveClinicianRegistry = (req, clinicId) => {
    if (!req.clinicProfessionalId) return "";
    const pr = db.prepare("SELECT registry FROM professionals WHERE id = ? AND clinic_id = ? LIMIT 1").get(req.clinicProfessionalId, clinicId);
    return pr?.registry || "";
  };

  router.post("/patients/:id/allergies", (req, res) => {
    if (!hasClinicalAccess(req)) return res.status(403).json({ error: "Apenas a equipe clínica registra alergias.", code: "FORBIDDEN" });
    const clinic = req.clinic;
    const patient = db.prepare("SELECT id FROM patients WHERE id = ? AND clinic_id = ? LIMIT 1").get(req.params.id, clinic.id);
    if (!patient) return res.status(404).json({ error: "Paciente não encontrado.", code: "NOT_FOUND" });
    const body = req.body || {};
    const substance = String(body.substance || "").trim().slice(0, 140);
    if (substance.length < 2) return res.status(400).json({ error: "Informe a substância da alergia.", code: "INVALID_SUBSTANCE" });
    const reaction = String(body.reaction || "").trim().slice(0, 240);
    const severity = ["leve", "moderada", "grave"].includes(String(body.severity || "")) ? String(body.severity) : "moderada";
    const source = ["profissional", "paciente", "triagem"].includes(String(body.source || "")) ? String(body.source) : "profissional";
    const nowIso = new Date().toISOString();
    const id = makeId("alg");
    const author = req.user?.name || "Profissional";
    const reg = resolveClinicianRegistry(req, clinic.id);

    db.prepare(`
      INSERT INTO patient_allergies (
        id, clinic_id, patient_id, substance, reaction, severity, status, source,
        recorded_by, recorded_registry, verified_at, updated_at, updated_by
      ) VALUES (?, ?, ?, ?, ?, ?, 'ativo', ?, ?, ?, ?, ?, ?)
    `).run(id, clinic.id, patient.id, substance, reaction, severity, source, author, reg, nowIso, nowIso, author);

    syncPatientAllergiesSummary(clinic.id, patient.id, nowIso);
    audit(db, req, "patient.allergy_recorded", { userId: req.user?.id, clinicId: clinic.id, status: 201, meta: { patientId: patient.id, allergyId: id, severity } });
    return res.status(201).json({
      allergy: { id, substance, reaction, severity, status: "ativo", source, recordedBy: author, recordedRegistry: reg, verifiedAt: nowIso, updatedAt: nowIso, updatedBy: author },
    });
  });

  router.patch("/patients/:id/allergies/:allergyId", (req, res) => {
    if (!hasClinicalAccess(req)) return res.status(403).json({ error: "Apenas a equipe clínica altera alergias.", code: "FORBIDDEN" });
    const clinic = req.clinic;
    const cur = db.prepare("SELECT * FROM patient_allergies WHERE id = ? AND patient_id = ? AND clinic_id = ? LIMIT 1").get(req.params.allergyId, req.params.id, clinic.id);
    if (!cur) return res.status(404).json({ error: "Registro de alergia não encontrado.", code: "NOT_FOUND" });
    const body = req.body || {};
    const status = ["ativo", "inativo", "descartado"].includes(String(body.status || "")) ? String(body.status) : cur.status;
    const severity = ["leve", "moderada", "grave"].includes(String(body.severity || "")) ? String(body.severity) : cur.severity;
    const reaction = body.reaction !== undefined ? String(body.reaction).trim().slice(0, 240) : cur.reaction;
    const nowIso = new Date().toISOString();
    const author = req.user?.name || "Profissional";
    const verifiedAt = body.verify ? nowIso : cur.verified_at;

    db.prepare("UPDATE patient_allergies SET status = ?, severity = ?, reaction = ?, verified_at = ?, updated_at = ?, updated_by = ? WHERE id = ?")
      .run(status, severity, reaction, verifiedAt, nowIso, author, cur.id);

    syncPatientAllergiesSummary(clinic.id, cur.patient_id, nowIso);
    audit(db, req, "patient.allergy_updated", { userId: req.user?.id, clinicId: clinic.id, status: 200, meta: { patientId: cur.patient_id, allergyId: cur.id, status } });
    return res.json({
      allergy: {
        id: cur.id, substance: cur.substance, reaction, severity, status, source: cur.source,
        recordedBy: cur.recorded_by, recordedRegistry: cur.recorded_registry, verifiedAt, updatedAt: nowIso, updatedBy: author,
      },
    });
  });

  router.post("/patients/:id/medications", (req, res) => {
    if (!hasClinicalAccess(req)) return res.status(403).json({ error: "Apenas a equipe clínica registra medicamentos em uso.", code: "FORBIDDEN" });
    const clinic = req.clinic;
    const patient = db.prepare("SELECT id FROM patients WHERE id = ? AND clinic_id = ? LIMIT 1").get(req.params.id, clinic.id);
    if (!patient) return res.status(404).json({ error: "Paciente não encontrado.", code: "NOT_FOUND" });
    const body = req.body || {};
    const name = String(body.name || "").trim().slice(0, 160);
    if (name.length < 2) return res.status(400).json({ error: "Informe o nome do medicamento.", code: "INVALID_MEDICATION" });
    const dosage = String(body.dosage || "").trim().slice(0, 80);
    const frequency = String(body.frequency || "").trim().slice(0, 80);
    const route = String(body.route || "VO").trim().slice(0, 40);
    const source = ["profissional", "paciente", "triagem"].includes(String(body.source || "")) ? String(body.source) : "profissional";
    const nowIso = new Date().toISOString();
    const id = makeId("med");
    const author = req.user?.name || "Profissional";
    const reg = resolveClinicianRegistry(req, clinic.id);

    db.prepare(`
      INSERT INTO patient_medications (
        id, clinic_id, patient_id, name, dosage, frequency, route, status, source,
        recorded_by, recorded_registry, verified_at, updated_at, updated_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'ativo', ?, ?, ?, ?, ?, ?)
    `).run(id, clinic.id, patient.id, name, dosage, frequency, route, source, author, reg, nowIso, nowIso, author);

    syncPatientMedicationsSummary(clinic.id, patient.id, nowIso);
    audit(db, req, "patient.medication_recorded", { userId: req.user?.id, clinicId: clinic.id, status: 201, meta: { patientId: patient.id, medicationId: id } });
    return res.status(201).json({
      medication: { id, name, dosage, frequency, route, status: "ativo", source, recordedBy: author, recordedRegistry: reg, verifiedAt: nowIso, updatedAt: nowIso, updatedBy: author },
    });
  });

  router.patch("/patients/:id/medications/:medId", (req, res) => {
    if (!hasClinicalAccess(req)) return res.status(403).json({ error: "Apenas a equipe clínica altera medicamentos em uso.", code: "FORBIDDEN" });
    const clinic = req.clinic;
    const cur = db.prepare("SELECT * FROM patient_medications WHERE id = ? AND patient_id = ? AND clinic_id = ? LIMIT 1").get(req.params.medId, req.params.id, clinic.id);
    if (!cur) return res.status(404).json({ error: "Medicamento não encontrado.", code: "NOT_FOUND" });
    const body = req.body || {};
    const status = ["ativo", "suspenso", "concluido"].includes(String(body.status || "")) ? String(body.status) : cur.status;
    const dosage = body.dosage !== undefined ? String(body.dosage).trim().slice(0, 80) : cur.dosage;
    const frequency = body.frequency !== undefined ? String(body.frequency).trim().slice(0, 80) : cur.frequency;
    const nowIso = new Date().toISOString();
    const author = req.user?.name || "Profissional";
    const verifiedAt = body.verify ? nowIso : cur.verified_at;

    db.prepare("UPDATE patient_medications SET status = ?, dosage = ?, frequency = ?, verified_at = ?, updated_at = ?, updated_by = ? WHERE id = ?")
      .run(status, dosage, frequency, verifiedAt, nowIso, author, cur.id);

    syncPatientMedicationsSummary(clinic.id, cur.patient_id, nowIso);
    audit(db, req, "patient.medication_updated", { userId: req.user?.id, clinicId: clinic.id, status: 200, meta: { patientId: cur.patient_id, medicationId: cur.id, status } });
    return res.json({
      medication: {
        id: cur.id, name: cur.name, dosage, frequency, route: cur.route, status, source: cur.source,
        recordedBy: cur.recorded_by, recordedRegistry: cur.recorded_registry, verifiedAt, updatedAt: nowIso, updatedBy: author,
      },
    });
  });

  /**
   * GET /api/admin/proposals
   */
  router.get("/proposals", (req, res) => {
    const clinic = req.clinic;
    const baseOrigin = getBaseOrigin(req);
    const statusFilter = String(req.query.status || "").trim();
    const patientId = String(req.query.patientId || "").trim();

    const conditions = ["pr.clinic_id = ?"];
    const params = [clinic.id];
    if (statusFilter && statusFilter !== "all") {
      conditions.push("pr.status = ?");
      params.push(statusFilter);
    }
    if (patientId) {
      conditions.push("pr.patient_id = ?");
      params.push(patientId);
    }

    const rows = db
      .prepare(`
        SELECT pr.*, p.name AS patient_name, p.phone AS patient_phone, prof.name AS professional_name
        FROM proposals pr
        JOIN patients p ON p.id = pr.patient_id
        LEFT JOIN professionals prof ON prof.id = pr.professional_id
        WHERE ${conditions.join(" AND ")}
        ORDER BY pr.created_at DESC
      `)
      .all(...params);

    return res.json({
      proposals: rows.map((r) => formatProposal(r, baseOrigin)),
    });
  });

  /**
   * POST /api/admin/patients/:id/proposals
   */
  router.post("/patients/:id/proposals", async (req, res, next) => {
    try {
      const clinic = req.clinic;
      const baseOrigin = getBaseOrigin(req);
      const body = req.body || {};

      const patient = db
        .prepare("SELECT * FROM patients WHERE id = ? AND clinic_id = ? LIMIT 1")
        .get(req.params.id, clinic.id);
      if (!patient) {
        return res.status(404).json({ error: "Paciente nao encontrado.", code: "NOT_FOUND" });
      }

      const title = String(body.title || "").trim();
      if (title.length < 3) {
        return res.status(400).json({
          error: "Informe o titulo da proposta de tratamento.",
          code: "INVALID_TITLE",
        });
      }

      const rawItems = Array.isArray(body.items) ? body.items : [];
      const items = rawItems
        .map((it) => ({
          name: String(it?.name || "").trim().slice(0, 160),
          description: String(it?.description || "").trim().slice(0, 300),
          qty: Math.max(1, Number(it?.qty || 1)),
          unit_cents: Math.max(0, Number(it?.unitCents ?? it?.unit_cents ?? 0)),
        }))
        .filter((it) => it.name.length > 0);

      const itemsSumCents = items.reduce((acc, it) => acc + it.qty * it.unit_cents, 0);
      const totalCents = Math.max(0, Number(body.totalCents ?? itemsSumCents));
      const discountCents = Math.min(totalCents, Math.max(0, Number(body.discountCents ?? 0)));
      const finalCents = Math.max(0, totalCents - discountCents);

      if (finalCents <= 0) {
        return res.status(400).json({
          error: "A proposta precisa ter valor final maior que R$ 0,00.",
          code: "INVALID_AMOUNT",
        });
      }

      const depositCents =
        body.depositCents !== undefined
          ? Math.min(finalCents, Math.max(0, Number(body.depositCents)))
          : clinic.deposit_required
            ? Math.round(finalCents * 0.2)
            : 0;

      let professionalId = null;
      if (body.professionalId) {
        const prof = db
          .prepare("SELECT id FROM professionals WHERE id = ? AND clinic_id = ? LIMIT 1")
          .get(String(body.professionalId).trim(), clinic.id);
        if (prof) professionalId = prof.id;
      }

      const status = body.status === "draft" ? "draft" : "sent";
      if (body.status !== undefined && !["draft", "sent"].includes(body.status)) {
        return res.status(PROPOSAL_STATUSES.has(body.status) ? 409 : 400).json({
          error: "Nova proposta deve iniciar como rascunho ou enviada.",
          code: PROPOSAL_STATUSES.has(body.status) ? "INVALID_INITIAL_STATUS" : "INVALID_STATUS",
        });
      }
      const validDays = Math.min(90, Math.max(1, Number(body.validDays || 10)));
      const validUntil = body.validUntil
        ? String(body.validUntil).trim().slice(0, 10)
        : addDaysToDateStr(getSaoPauloTodayDateStr(), validDays);

      const proposalId = makeId("prop");
      const token = `prop_${makeToken(12)}`;
      const nowIso = new Date().toISOString();

      let pixTxid = "";
      let pixPayload = "";
      let pixQrDataUrl = null;
      if (depositCents > 0 && clinic.pix_key && clinic.pix_key.trim()) {
        const pix = await generatePixQr({
          key: clinic.pix_key,
          keyType: clinic.pix_key_type,
          merchantName: clinic.pix_merchant_name || clinic.name,
          merchantCity: clinic.pix_merchant_city || clinic.city || "Sao Paulo",
          amountCents: depositCents,
          description: `Sinal ${title}`.slice(0, 45),
        });
        pixTxid = pix.txid;
        pixPayload = pix.payload;
        pixQrDataUrl = pix.qrDataUrl;
      }

      db.prepare(`
        INSERT INTO proposals (
          id, clinic_id, patient_id, professional_id, token, title, summary,
          items_json, total_cents, discount_cents, final_cents, deposit_cents,
          installments_label, guarantee_text, status, pix_txid, pix_payload,
          valid_until, sent_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        proposalId,
        clinic.id,
        patient.id,
        professionalId,
        token,
        title.slice(0, 180),
        String(body.summary || "").trim().slice(0, 1000),
        JSON.stringify(items),
        totalCents,
        discountCents,
        finalCents,
        depositCents,
        String(body.installmentsLabel || "Ate 6x sem juros ou 10% a vista no Pix").trim().slice(0, 180),
        String(body.guaranteeText || "Acompanhamento de retorno incluso por 90 dias.").trim().slice(0, 400),
        status,
        pixTxid,
        pixPayload,
        validUntil,
        status === "sent" ? nowIso : null,
        nowIso,
        nowIso,
      );

      const nextEstimated = Math.max(Number(patient.estimated_value_cents || 0), finalCents);
      db.prepare("UPDATE patients SET estimated_value_cents = ?, updated_at = ? WHERE id = ?").run(
        nextEstimated,
        nowIso,
        patient.id,
      );
      promotePatientStage(
        db,
        patient.id,
        "avaliado",
        `Proposta criada: ${title} (${formatMoneyBr(finalCents)})`,
        req.user?.name || "admin",
      );

      const createdRow = db
        .prepare(`
          SELECT pr.*, p.name AS patient_name, p.phone AS patient_phone, prof.name AS professional_name
          FROM proposals pr
          JOIN patients p ON p.id = pr.patient_id
          LEFT JOIN professionals prof ON prof.id = pr.professional_id
          WHERE pr.id = ?
        `)
        .get(proposalId);

      const formatted = formatProposal(createdRow, baseOrigin);

      dispatchWebhookEvent(db, clinic.id, "proposal.created", {
        proposalId: formatted.id,
        patientId: patient.id,
        patientName: patient.name,
        title: formatted.title,
        finalCents: formatted.finalCents,
        publicUrl: formatted.publicUrl,
      });

      return res.status(201).json({
        proposal: formatted,
        pix: pixPayload ? { txid: pixTxid, payload: pixPayload, qrDataUrl: pixQrDataUrl } : null,
      });
    } catch (err) {
      return next(err);
    }
  });

  /**
   * PATCH /api/admin/proposals/:id
   */
  router.patch("/proposals/:id", (req, res) => {
    const clinic = req.clinic;
    const baseOrigin = getBaseOrigin(req);
    const body = req.body || {};

    if (body.status !== undefined && !PROPOSAL_STATUSES.has(body.status)) {
      return res.status(400).json({ error: "Status de proposta invalido.", code: "INVALID_STATUS" });
    }

    const resTx = withImmediateTx(db, () => {
      const current = db
        .prepare("SELECT * FROM proposals WHERE id = ? AND clinic_id = ? LIMIT 1")
        .get(req.params.id, clinic.id);
      if (!current) return { notFound: true };

      let nextStatus = current.status;
      if (body.status !== undefined && body.status !== current.status) {
        nextStatus = transition("proposal", current.status, proposalStatusToEvent(body.status));
      }

      const nowIso = new Date().toISOString();
      const sentAt = nextStatus === "sent" && !current.sent_at ? nowIso : current.sent_at;
      const acceptedAt = nextStatus === "accepted" && !current.accepted_at ? nowIso : current.accepted_at;

      db.prepare(`
        UPDATE proposals
        SET
          title = ?,
          summary = ?,
          status = ?,
          sent_at = ?,
          accepted_at = ?,
          valid_until = ?,
          updated_at = ?
        WHERE id = ?
      `).run(
        body.title !== undefined ? String(body.title).trim().slice(0, 180) : current.title,
        body.summary !== undefined ? String(body.summary).trim().slice(0, 1000) : current.summary,
        nextStatus,
        sentAt,
        acceptedAt,
        body.validUntil !== undefined ? String(body.validUntil).trim().slice(0, 10) : current.valid_until,
        nowIso,
        current.id,
      );

      if (nextStatus === "accepted" && current.status !== "accepted") {
        promotePatientStage(
          db,
          current.patient_id,
          "em_tratamento",
          `Proposta aceita: ${current.title}`,
          req.user?.name || "admin",
        );

        const existingTx = db
          .prepare("SELECT id FROM transactions WHERE proposal_id = ? LIMIT 1")
          .get(current.id);
        if (!existingTx) {
          db.prepare(`
            INSERT INTO transactions (
              id, clinic_id, patient_id, proposal_id, professional_id,
              type, category, description, amount_cents, method, status,
              pix_txid, pix_payload, due_date, created_at
            ) VALUES (?, ?, ?, ?, ?, 'income', 'plano', ?, ?, 'pix', 'pending', ?, ?, ?, ?)
          `).run(
            makeId("tx"),
            clinic.id,
            current.patient_id,
            current.id,
            current.professional_id,
            `Plano · ${current.title}`,
            current.deposit_cents > 0 ? current.deposit_cents : current.final_cents,
            current.pix_txid || "",
            current.pix_payload || "",
            getSaoPauloTodayDateStr(),
            nowIso,
          );
        }

        dispatchWebhookEvent(db, clinic.id, "proposal.accepted", {
          proposalId: current.id,
          patientId: current.patient_id,
          finalCents: current.final_cents,
        });
      }
      return { current };
    });

    if (resTx.notFound) {
      return res.status(404).json({ error: "Proposta nao encontrada.", code: "NOT_FOUND" });
    }
    const { current } = resTx;

    const updated = db
      .prepare(`
        SELECT pr.*, p.name AS patient_name, p.phone AS patient_phone, prof.name AS professional_name
        FROM proposals pr
        JOIN patients p ON p.id = pr.patient_id
        LEFT JOIN professionals prof ON prof.id = pr.professional_id
        WHERE pr.id = ?
      `)
      .get(current.id);

    return res.json({ proposal: formatProposal(updated, baseOrigin) });
  });

  return router;
}
