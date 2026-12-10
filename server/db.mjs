import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_DB_PATH = path.resolve(__dirname, "..", "data", "pulso.sqlite");

let singletonDb = null;
let singletonPath = null;

export function makeId(prefix = "id") {
  return `${prefix}_${crypto.randomBytes(8).toString("hex")}`;
}

export function makeToken(bytes = 18) {
  return crypto.randomBytes(bytes).toString("base64url");
}

export function hashSecret(value) {
  return crypto.createHash("sha256").update(String(value || ""), "utf8").digest("hex");
}

export const AUDIT_GENESIS_HASH = "GENESIS";

/**
 * Calcula o selo criptografico SHA-256 canonico de uma linha do audit_log
 * encadeada a entrada anterior (Tamper-Evident Hash Chain — SBIS/CFM NGS2).
 */
export function computeAuditEntryHash(row) {
  const canonical = JSON.stringify([
    Number(row.seq || 0),
    String(row.id || ""),
    row.user_id ?? null,
    row.clinic_id ?? null,
    String(row.action || ""),
    String(row.method || ""),
    String(row.path || ""),
    row.status ?? null,
    String(row.ip || ""),
    String(row.user_agent || ""),
    String(row.meta_json || "{}"),
    String(row.created_at || ""),
    String(row.prev_hash || ""),
  ]);
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

// Hash de senha: scrypt com parametros OWASP (N=2^17, r=8, p=1 ~ 128 MiB por calculo).
// Formato versionado: scrypt2$N$r$p$salt$hash. O formato antigo "scrypt$salt$hash"
// continua sendo aceito e e re-hasheado automaticamente no proximo login.
const SCRYPT_N = 2 ** 17;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_MAXMEM = 256 * 1024 * 1024;

function scryptOptions(N, r, p) {
  return { N, r, p, maxmem: SCRYPT_MAXMEM };
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto
    .scryptSync(String(password), salt, SCRYPT_KEYLEN, scryptOptions(SCRYPT_N, SCRYPT_R, SCRYPT_P))
    .toString("hex");
  return `scrypt2$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derived}`;
}

function parsePasswordHash(storedHash) {
  const parts = String(storedHash || "").split("$");
  if (parts.length === 3 && parts[0] === "scrypt") {
    return { N: 16384, r: 8, p: 1, salt: parts[1], expectedHex: parts[2], legacy: true };
  }
  if (parts.length === 6 && parts[0] === "scrypt2") {
    const [, N, r, p, salt, expectedHex] = parts;
    const n = Number(N);
    const rr = Number(r);
    const pp = Number(p);
    if (!Number.isInteger(n) || !Number.isInteger(rr) || !Number.isInteger(pp)) return null;
    if (n > 2 ** 20 || rr > 32 || pp > 16) return null; // evita hash forjado que trava o servidor
    return { N: n, r: rr, p: pp, salt, expectedHex, legacy: false };
  }
  return null;
}

export function verifyPassword(password, storedHash) {
  const parsed = parsePasswordHash(storedHash);
  if (!parsed) return false;
  const expected = Buffer.from(parsed.expectedHex, "hex");
  if (!expected.length) return false;
  const derived = crypto.scryptSync(
    String(password),
    parsed.salt,
    expected.length,
    scryptOptions(parsed.N, parsed.r, parsed.p),
  );
  return crypto.timingSafeEqual(derived, expected);
}

/** Versao assincrona (thread pool do libuv): nao trava o servidor durante o login. */
export function verifyPasswordAsync(password, storedHash) {
  return new Promise((resolve) => {
    const parsed = parsePasswordHash(storedHash);
    if (!parsed) return resolve(false);
    const expected = Buffer.from(parsed.expectedHex, "hex");
    if (!expected.length) return resolve(false);
    crypto.scrypt(
      String(password),
      parsed.salt,
      expected.length,
      scryptOptions(parsed.N, parsed.r, parsed.p),
      (err, derived) => {
        if (err) return resolve(false);
        resolve(crypto.timingSafeEqual(derived, expected));
      },
    );
  });
}

export function passwordNeedsRehash(storedHash) {
  const parsed = parsePasswordHash(storedHash);
  if (!parsed) return true;
  return parsed.legacy || parsed.N < SCRYPT_N || parsed.r < SCRYPT_R;
}

// Hash usado quando o e-mail nao existe: o login gasta o mesmo tempo e nao revela
// quais e-mails estao cadastrados (anti-enumeracao por tempo de resposta).
let dummyHash = null;
export function getDummyPasswordHash() {
  if (!dummyHash) dummyHash = hashPassword(crypto.randomBytes(16).toString("hex"));
  return dummyHash;
}

export function safeJsonParse(raw, fallback) {
  if (raw == null || raw === "") return fallback;
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function normalizePhoneDigits(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("55") && digits.length >= 12) return digits;
  if (digits.length === 10 || digits.length === 11) return "55" + digits;
  return digits;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS clinics (
  id TEXT PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  specialty TEXT NOT NULL,
  tagline TEXT NOT NULL DEFAULT '',
  hero_headline TEXT NOT NULL DEFAULT '',
  hero_subheadline TEXT NOT NULL DEFAULT '',
  palette TEXT NOT NULL DEFAULT 'azul',
  primary_color TEXT NOT NULL DEFAULT '#1a5cff',
  phone TEXT NOT NULL DEFAULT '',
  whatsapp TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'SP',
  maps_url TEXT NOT NULL DEFAULT '',
  google_rating REAL NOT NULL DEFAULT 4.9,
  google_reviews_count INTEGER NOT NULL DEFAULT 120,
  pix_key TEXT NOT NULL DEFAULT '',
  pix_key_type TEXT NOT NULL DEFAULT 'aleatoria',
  pix_merchant_name TEXT NOT NULL DEFAULT '',
  pix_merchant_city TEXT NOT NULL DEFAULT '',
  deposit_policy TEXT NOT NULL DEFAULT 'Sinal abatido integralmente na consulta. Reagendamento gratuito com ate 12h de antecedencia.',
  deposit_required INTEGER NOT NULL DEFAULT 1,
  avg_ticket_cents INTEGER NOT NULL DEFAULT 38000,
  opening_hours_json TEXT NOT NULL DEFAULT '{}',
  opening_hours_label TEXT NOT NULL DEFAULT 'Segunda a sexta, 8h as 19h',
  hero_image TEXT NOT NULL DEFAULT '/clinica/medico-1.webp',
  gallery_json TEXT NOT NULL DEFAULT '[]',
  testimonials_json TEXT NOT NULL DEFAULT '[]',
  faqs_json TEXT NOT NULL DEFAULT '[]',
  tv_notice TEXT NOT NULL DEFAULT 'Bem-vindo! Acompanhe sua chamada no painel ou preencha sua pre-triagem pelo celular.',
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS professionals (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  registry TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '/clinica/medico-1.webp',
  room_name TEXT NOT NULL DEFAULT 'Consultorio 01',
  commission_pct REAL NOT NULL DEFAULT 45,
  slot_interval_min INTEGER NOT NULL DEFAULT 30,
  schedule_json TEXT NOT NULL DEFAULT '{}',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS services (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Consulta',
  description TEXT NOT NULL DEFAULT '',
  duration_min INTEGER NOT NULL DEFAULT 45,
  price_cents INTEGER NOT NULL DEFAULT 35000,
  deposit_cents INTEGER NOT NULL DEFAULT 7000,
  return_cycle_days INTEGER NOT NULL DEFAULT 180,
  featured INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS patients (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  cpf TEXT NOT NULL DEFAULT '',
  birth_date TEXT NOT NULL DEFAULT '',
  stage TEXT NOT NULL DEFAULT 'lead_site',
  estimated_value_cents INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'site',
  utm_source TEXT NOT NULL DEFAULT '',
  utm_campaign TEXT NOT NULL DEFAULT '',
  allergies TEXT NOT NULL DEFAULT '',
  medications TEXT NOT NULL DEFAULT '',
  blood_type TEXT NOT NULL DEFAULT '',
  chief_complaint TEXT NOT NULL DEFAULT '',
  triage_json TEXT NOT NULL DEFAULT '{}',
  tags_json TEXT NOT NULL DEFAULT '[]',
  stage_history_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '',
  last_visit_at TEXT DEFAULT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS appointments (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  patient_id TEXT DEFAULT NULL REFERENCES patients(id) ON DELETE SET NULL,
  professional_id TEXT NOT NULL REFERENCES professionals(id) ON DELETE CASCADE,
  service_id TEXT DEFAULT NULL REFERENCES services(id) ON DELETE SET NULL,
  kind TEXT NOT NULL DEFAULT 'consultation',
  title TEXT NOT NULL DEFAULT '',
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  duration_min INTEGER NOT NULL DEFAULT 45,
  status TEXT NOT NULL DEFAULT 'scheduled',
  price_cents INTEGER NOT NULL DEFAULT 0,
  deposit_cents INTEGER NOT NULL DEFAULT 0,
  deposit_status TEXT NOT NULL DEFAULT 'pending',
  deposit_paid_at TEXT DEFAULT NULL,
  pix_txid TEXT NOT NULL DEFAULT '',
  pix_payload TEXT NOT NULL DEFAULT '',
  confirm_token TEXT UNIQUE,
  triage_token TEXT UNIQUE,
  triage_completed_at TEXT DEFAULT NULL,
  confirmed_at TEXT DEFAULT NULL,
  checked_in_at TEXT DEFAULT NULL,
  called_at TEXT DEFAULT NULL,
  called_room TEXT NOT NULL DEFAULT '',
  chief_complaint TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL DEFAULT 'site',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS clinical_notes (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  appointment_id TEXT DEFAULT NULL REFERENCES appointments(id) ON DELETE SET NULL,
  professional_id TEXT DEFAULT NULL REFERENCES professionals(id) ON DELETE SET NULL,
  author_name TEXT NOT NULL DEFAULT '',
  note_type TEXT NOT NULL DEFAULT 'evolution',
  title TEXT NOT NULL DEFAULT '',
  subjective TEXT NOT NULL DEFAULT '',
  objective TEXT NOT NULL DEFAULT '',
  assessment TEXT NOT NULL DEFAULT '',
  plan TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  cid_code TEXT NOT NULL DEFAULT '',
  cid_label TEXT NOT NULL DEFAULT '',
  prescription_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  professional_id TEXT DEFAULT NULL REFERENCES professionals(id) ON DELETE SET NULL,
  token TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  items_json TEXT NOT NULL DEFAULT '[]',
  total_cents INTEGER NOT NULL DEFAULT 0,
  discount_cents INTEGER NOT NULL DEFAULT 0,
  final_cents INTEGER NOT NULL DEFAULT 0,
  deposit_cents INTEGER NOT NULL DEFAULT 0,
  installments_label TEXT NOT NULL DEFAULT 'Ate 6x sem juros ou 10% a vista no Pix',
  guarantee_text TEXT NOT NULL DEFAULT 'Acompanhamento de retorno incluso por 90 dias.',
  status TEXT NOT NULL DEFAULT 'sent',
  pix_txid TEXT NOT NULL DEFAULT '',
  pix_payload TEXT NOT NULL DEFAULT '',
  valid_until TEXT DEFAULT NULL,
  sent_at TEXT DEFAULT NULL,
  viewed_at TEXT DEFAULT NULL,
  accepted_at TEXT DEFAULT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  patient_id TEXT DEFAULT NULL REFERENCES patients(id) ON DELETE SET NULL,
  appointment_id TEXT DEFAULT NULL REFERENCES appointments(id) ON DELETE SET NULL,
  proposal_id TEXT DEFAULT NULL REFERENCES proposals(id) ON DELETE SET NULL,
  professional_id TEXT DEFAULT NULL REFERENCES professionals(id) ON DELETE SET NULL,
  type TEXT NOT NULL DEFAULT 'income',
  category TEXT NOT NULL DEFAULT 'consulta',
  description TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  method TEXT NOT NULL DEFAULT 'pix',
  status TEXT NOT NULL DEFAULT 'pending',
  pix_txid TEXT NOT NULL DEFAULT '',
  pix_payload TEXT NOT NULL DEFAULT '',
  due_date TEXT NOT NULL,
  paid_at TEXT DEFAULT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS recovery_actions (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  appointment_id TEXT DEFAULT NULL REFERENCES appointments(id) ON DELETE SET NULL,
  proposal_id TEXT DEFAULT NULL REFERENCES proposals(id) ON DELETE SET NULL,
  queue_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'contacted',
  potential_cents INTEGER NOT NULL DEFAULT 0,
  recovered_cents INTEGER NOT NULL DEFAULT 0,
  script_used TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL DEFAULT 'whatsapp',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  resolved_at TEXT DEFAULT NULL
);

CREATE TABLE IF NOT EXISTS webhooks (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  secret TEXT NOT NULL DEFAULT '',
  events_json TEXT NOT NULL DEFAULT '["*"]',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS webhook_logs (
  id TEXT PRIMARY KEY,
  webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  status_code INTEGER DEFAULT NULL,
  ok INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  request_body TEXT NOT NULL DEFAULT '',
  response_body TEXT NOT NULL DEFAULT '',
  error_message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'owner',
  default_clinic_id TEXT DEFAULT NULL REFERENCES clinics(id) ON DELETE SET NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at TEXT NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT UNIQUE NOT NULL,
  scopes_json TEXT NOT NULL DEFAULT '["read","write"]',
  last_used_at TEXT DEFAULT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS clinic_members (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, clinic_id)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  user_id TEXT DEFAULT NULL,
  clinic_id TEXT DEFAULT NULL,
  action TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL DEFAULT '',
  status INTEGER DEFAULT NULL,
  ip TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  seq INTEGER DEFAULT NULL,
  prev_hash TEXT NOT NULL DEFAULT '',
  entry_hash TEXT NOT NULL DEFAULT ''
);

-- WhatsApp: uma conexao por clinica (credenciais criptografadas em config_enc).
CREATE TABLE IF NOT EXISTS wa_connections (
  clinic_id TEXT PRIMARY KEY REFERENCES clinics(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'baileys',
  config_enc TEXT NOT NULL DEFAULT '',
  webhook_token TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wa_contacts (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  phone TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  jid TEXT DEFAULT NULL,
  patient_id TEXT DEFAULT NULL REFERENCES patients(id) ON DELETE SET NULL,
  unread_count INTEGER NOT NULL DEFAULT 0,
  last_message_at TEXT DEFAULT NULL,
  last_preview TEXT NOT NULL DEFAULT '',
  ai_paused_until TEXT DEFAULT NULL,
  needs_human INTEGER NOT NULL DEFAULT 0,
  ai_error TEXT DEFAULT NULL,
  assigned_user_id TEXT DEFAULT NULL REFERENCES users(id) ON DELETE SET NULL,
  department_id TEXT DEFAULT NULL,
  conv_status TEXT NOT NULL DEFAULT 'open',
  resolved_at TEXT DEFAULT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (clinic_id, phone)
);

CREATE TABLE IF NOT EXISTS wa_messages (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES wa_contacts(id) ON DELETE CASCADE,
  direction TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  meta_json TEXT NOT NULL DEFAULT '{}',
  wa_id TEXT DEFAULT NULL,
  status TEXT NOT NULL DEFAULT 'received',
  error TEXT DEFAULT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_wa_contacts_clinic_last ON wa_contacts(clinic_id, last_message_at);
CREATE INDEX IF NOT EXISTS idx_wa_messages_contact ON wa_messages(contact_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_messages_waid ON wa_messages(clinic_id, wa_id) WHERE wa_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_clinic_members_clinic ON clinic_members(clinic_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_clinic ON audit_log(clinic_id, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_log_user ON audit_log(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_professionals_clinic ON professionals(clinic_id);
CREATE INDEX IF NOT EXISTS idx_services_clinic ON services(clinic_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_patients_clinic_stage ON patients(clinic_id, stage);
CREATE INDEX IF NOT EXISTS idx_patients_clinic_phone ON patients(clinic_id, phone);
CREATE INDEX IF NOT EXISTS idx_appointments_clinic_starts ON appointments(clinic_id, starts_at);
CREATE INDEX IF NOT EXISTS idx_appointments_prof_starts ON appointments(professional_id, starts_at);
CREATE INDEX IF NOT EXISTS idx_appointments_confirm ON appointments(confirm_token);
CREATE INDEX IF NOT EXISTS idx_appointments_triage ON appointments(triage_token);
CREATE INDEX IF NOT EXISTS idx_clinical_notes_patient ON clinical_notes(patient_id, created_at);
CREATE INDEX IF NOT EXISTS idx_proposals_clinic_status ON proposals(clinic_id, status);
CREATE INDEX IF NOT EXISTS idx_proposals_token ON proposals(token);
CREATE INDEX IF NOT EXISTS idx_transactions_clinic_status ON transactions(clinic_id, status, due_date);
CREATE INDEX IF NOT EXISTS idx_recovery_clinic_queue ON recovery_actions(clinic_id, queue_type, status);
CREATE INDEX IF NOT EXISTS idx_webhooks_clinic ON webhooks(clinic_id);
CREATE INDEX IF NOT EXISTS idx_webhook_logs_webhook ON webhook_logs(webhook_id, created_at);
CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_api_keys_hash ON api_keys(key_hash);
`;

/**
 * Abre e inicializa o banco SQLite nativo (node:sqlite) com todas as tabelas e indices.
 */
export function openDatabase(dbPath = process.env.PULSO_DB_PATH || DEFAULT_DB_PATH) {
  const isMemory = dbPath === ":memory:";
  if (!isMemory) {
    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  if (!isMemory) {
    db.exec("PRAGMA journal_mode = WAL;");
  }
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA_SQL);
  // Paciente pode escolher pagar tudo na clínica (dinheiro, cartão ou Pix) em vez do sinal.
  ensureColumn(db, "clinics", "pay_at_clinic", "INTEGER NOT NULL DEFAULT 1");
  ensureColumn(db, "clinical_notes", "cid_code", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "clinical_notes", "cid_label", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "clinical_notes", "prescription_json", "TEXT NOT NULL DEFAULT '[]'");
  // Odontograma e anamnese odontológica da evolução (JSON).
  ensureColumn(db, "clinical_notes", "specialty_data_json", "TEXT NOT NULL DEFAULT '{}'");
  // Especialidade do dentista (lista do CFO em especialidades-odonto.mjs) e registro no CRO.
  ensureColumn(db, "professionals", "specialty_key", "TEXT NOT NULL DEFAULT 'clinico_geral'");
  ensureColumn(db, "professionals", "council", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "professionals", "council_uf", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "professionals", "council_number", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "clinical_notes", "status", "TEXT NOT NULL DEFAULT 'finalized'");
  ensureColumn(db, "clinical_notes", "signed_at", "TEXT DEFAULT NULL");
  ensureColumn(db, "clinical_notes", "signed_by_registry", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "clinical_notes", "finalized_at", "TEXT DEFAULT NULL");
  ensureColumn(db, "clinical_notes", "finalized_by_user_id", "TEXT DEFAULT NULL");
  ensureColumn(db, "clinical_notes", "parent_note_id", "TEXT DEFAULT NULL");
  db.exec("CREATE INDEX IF NOT EXISTS idx_clinical_notes_parent ON clinical_notes(parent_note_id)");
  ensureColumn(db, "clinical_notes", "amendment_reason", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "clinical_notes", "encounter_at", "TEXT");
  ensureColumn(db, "clinical_notes", "encounter_modality", "TEXT");
  ensureColumn(db, "clinical_notes", "telemedicine_acknowledged_at", "TEXT");
  ensureColumn(db, "clinical_notes", "via_break_glass", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "patients", "sex", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "patients", "mother_name", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "patients", "social_name", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "patients", "address_json", "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn(db, "patients", "emergency_contact_json", "TEXT NOT NULL DEFAULT '{}'");
  ensurePatientIdentityGuards(db);
  ensureColumn(db, "clinics", "cnpj", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "clinics", "professional_scope", "TEXT NOT NULL DEFAULT 'clinic'");
  db.exec(`
    CREATE TABLE IF NOT EXISTS clinical_documents (
      id TEXT PRIMARY KEY,
      clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      note_id TEXT NOT NULL REFERENCES clinical_notes(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      verify_code TEXT NOT NULL UNIQUE,
      sha256 TEXT NOT NULL,
      signer_name TEXT NOT NULL DEFAULT '',
      signer_registry TEXT NOT NULL DEFAULT '',
      icp_status TEXT NOT NULL DEFAULT 'pendente_icp_brasil',
      issued_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_clinical_documents_note ON clinical_documents(note_id, issued_at);

    CREATE TABLE IF NOT EXISTS user_certificates (
      id TEXT PRIMARY KEY,
      clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      label TEXT NOT NULL DEFAULT '',
      provider TEXT NOT NULL DEFAULT 'a1_pem',
      subject TEXT NOT NULL DEFAULT '',
      common_name TEXT NOT NULL DEFAULT '',
      issuer TEXT NOT NULL DEFAULT '',
      issuer_cn TEXT NOT NULL DEFAULT '',
      serial_number TEXT NOT NULL DEFAULT '',
      fingerprint256 TEXT NOT NULL DEFAULT '',
      valid_from TEXT NOT NULL DEFAULT '',
      valid_to TEXT NOT NULL DEFAULT '',
      is_icp_brasil INTEGER NOT NULL DEFAULT 0,
      signature_alg TEXT NOT NULL DEFAULT 'RSA-SHA256',
      cert_pem TEXT NOT NULL,
      key_pem_enc TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      revoked_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_user_certificates_user ON user_certificates(user_id, clinic_id, active);

    CREATE TABLE IF NOT EXISTS patient_allergies (
      id TEXT PRIMARY KEY,
      clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      substance TEXT NOT NULL,
      reaction TEXT NOT NULL DEFAULT '',
      severity TEXT NOT NULL DEFAULT 'moderada',
      status TEXT NOT NULL DEFAULT 'ativo',
      source TEXT NOT NULL DEFAULT 'profissional',
      recorded_by TEXT NOT NULL DEFAULT '',
      recorded_registry TEXT NOT NULL DEFAULT '',
      verified_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_patient_allergies_patient ON patient_allergies(patient_id, status);

    CREATE TABLE IF NOT EXISTS patient_medications (
      id TEXT PRIMARY KEY,
      clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      dosage TEXT NOT NULL DEFAULT '',
      frequency TEXT NOT NULL DEFAULT '',
      route TEXT NOT NULL DEFAULT 'VO',
      status TEXT NOT NULL DEFAULT 'ativo',
      source TEXT NOT NULL DEFAULT 'profissional',
      recorded_by TEXT NOT NULL DEFAULT '',
      recorded_registry TEXT NOT NULL DEFAULT '',
      verified_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_patient_medications_patient ON patient_medications(patient_id, status);
    CREATE TABLE IF NOT EXISTS break_glass_access (
      id TEXT PRIMARY KEY,
      clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      professional_id TEXT DEFAULT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_break_glass_lookup ON break_glass_access(clinic_id, user_id, patient_id, expires_at);
    CREATE TABLE IF NOT EXISTS patient_consents (
      id TEXT PRIMARY KEY,
      clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      category TEXT NOT NULL,
      status TEXT NOT NULL,
      term_version TEXT NOT NULL DEFAULT '1.0',
      legal_basis TEXT NOT NULL DEFAULT 'consent',
      scope_detail TEXT NOT NULL DEFAULT '',
      guardian_name TEXT NOT NULL DEFAULT '',
      guardian_document TEXT NOT NULL DEFAULT '',
      evidence_channel TEXT NOT NULL DEFAULT 'presencial',
      recorded_by TEXT NOT NULL DEFAULT '',
      recorded_at TEXT NOT NULL,
      revocation_reason TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_patient_consents_lookup ON patient_consents(clinic_id, patient_id, recorded_at);
  `);
  ensureColumn(db, "clinical_documents", "canonical_payload", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "clinical_documents", "signature_b64", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "clinical_documents", "signature_alg", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "clinical_documents", "cert_id", "TEXT");
  ensureColumn(db, "clinical_documents", "cert_subject", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "clinical_documents", "cert_issuer", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "clinical_documents", "cert_serial", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "clinical_documents", "cert_fingerprint256", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "clinical_documents", "cert_pem", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "clinical_documents", "signed_at", "TEXT");
  ensureColumn(db, "clinic_members", "accesses", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "clinic_members", "professional_id", "TEXT DEFAULT NULL");
  ensureColumn(db, "appointments", "started_at", "TEXT DEFAULT NULL");
  ensureColumn(db, "appointments", "finished_at", "TEXT DEFAULT NULL");
  ensureColumn(db, "appointments", "desfecho_json", "TEXT NOT NULL DEFAULT '{}'");
  // Quem paga a consulta (contrato de convênio) e o convênio padrão do paciente.
  ensureColumn(db, "appointments", "contract_id", "TEXT DEFAULT NULL");
  ensureColumn(db, "patients", "contract_id", "TEXT DEFAULT NULL");
  ensureColumn(db, "sessions", "last_seen_at", "TEXT DEFAULT NULL");
  ensureColumn(db, "wa_contacts", "ai_paused_until", "TEXT DEFAULT NULL");
  ensureColumn(db, "wa_contacts", "needs_human", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "wa_contacts", "ai_error", "TEXT DEFAULT NULL");
  ensureColumn(db, "wa_contacts", "assigned_user_id", "TEXT DEFAULT NULL");
  ensureColumn(db, "wa_contacts", "department_id", "TEXT DEFAULT NULL");
  ensureColumn(db, "wa_contacts", "conv_status", "TEXT NOT NULL DEFAULT 'open'");
  ensureColumn(db, "wa_contacts", "resolved_at", "TEXT DEFAULT NULL");
  ensureColumn(db, "audit_log", "seq", "INTEGER DEFAULT NULL");
  ensureColumn(db, "audit_log", "prev_hash", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "audit_log", "entry_hash", "TEXT NOT NULL DEFAULT ''");
  // SBIS/CFM NGS2 Bloco 2: 2FA/TOTP, bloqueio rapido de sessao e timeout clinico configuravel
  ensureColumn(db, "users", "totp_secret_enc", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "users", "totp_enabled", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "users", "totp_verified_at", "TEXT DEFAULT NULL");
  ensureColumn(db, "users", "totp_last_step", "INTEGER DEFAULT NULL");
  ensureColumn(db, "users", "totp_recovery_hashes_json", "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, "sessions", "locked_at", "TEXT DEFAULT NULL");
  ensureColumn(db, "clinics", "clinical_idle_timeout_min", "INTEGER NOT NULL DEFAULT 15");
  ensureColumn(db, "clinics", "require_2fa_clinical", "INTEGER NOT NULL DEFAULT 0");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_audit_log_seq ON audit_log(seq) WHERE seq IS NOT NULL;");
  ensureAuditHashChain(db);
  return db;
}

// Preserve cadastros legados e impeça novas colisões na mesma clínica.
function ensurePatientIdentityGuards(db) {
  for (const [column, length] of [["cpf", 11]]) {
    const normalized = (field) => `replace(replace(replace(trim(coalesce(${field}, '')), '.', ''), '-', ''), ' ', '')`;
    const incoming = normalized(`NEW.${column}`);
    const stored = normalized(column);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_patients_identity_${column} ON patients(clinic_id, ${stored})`);
    for (const [event, suffix, changed] of [
      ["INSERT", "insert", ""],
      [`UPDATE OF ${column}, clinic_id`, "update",
        `AND (NEW.clinic_id IS NOT OLD.clinic_id OR ${incoming} != ${normalized(`OLD.${column}`)})`],
    ]) {
      db.exec(`
        CREATE TRIGGER IF NOT EXISTS patients_identity_${column}_${suffix}
        BEFORE ${event} ON patients
        WHEN length(${incoming}) = ${length} AND ${incoming} NOT GLOB '*[^0-9]*'
          ${changed}
          AND EXISTS (
            SELECT 1 FROM patients WHERE clinic_id = NEW.clinic_id AND id IS NOT NEW.id
              AND ${stored} = ${incoming}
          )
        BEGIN
          SELECT RAISE(ABORT, 'DUPLICATE_PATIENT_${column.toUpperCase()}');
        END;
      `);
    }
  }
}

/**
 * Encadeia entradas legadas do audit_log (se houver) e ativa triggers SQLite
 * append-only que bloqueiam UPDATE e DELETE na trilha de auditoria (SBIS/CFM NGS2).
 */
export function ensureAuditHashChain(db) {
  const pending = db
    .prepare(
      "SELECT id, user_id, clinic_id, action, method, path, status, ip, user_agent, meta_json, created_at FROM audit_log WHERE seq IS NULL OR entry_hash = '' ORDER BY rowid ASC"
    )
    .all();
  if (pending.length > 0) {
    db.exec("DROP TRIGGER IF EXISTS trg_audit_log_no_update;");
    db.exec("DROP TRIGGER IF EXISTS trg_audit_log_no_delete;");
    const last = db
      .prepare("SELECT seq, entry_hash FROM audit_log WHERE seq IS NOT NULL AND entry_hash != '' ORDER BY seq DESC LIMIT 1")
      .get();
    let seq = Number(last?.seq || 0);
    let prevHash = last?.entry_hash || AUDIT_GENESIS_HASH;
    const upd = db.prepare("UPDATE audit_log SET seq = ?, prev_hash = ?, entry_hash = ? WHERE id = ?");
    db.exec("SAVEPOINT sp_audit_backfill");
    try {
      for (const row of pending) {
        seq += 1;
        const entryHash = computeAuditEntryHash({ ...row, seq, prev_hash: prevHash });
        upd.run(seq, prevHash, entryHash, row.id);
        prevHash = entryHash;
      }
      db.exec("RELEASE SAVEPOINT sp_audit_backfill");
    } catch (err) {
      db.exec("ROLLBACK TO SAVEPOINT sp_audit_backfill");
      db.exec("RELEASE SAVEPOINT sp_audit_backfill");
      throw err;
    }
  }
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_audit_log_no_update
    BEFORE UPDATE ON audit_log
    BEGIN
      SELECT RAISE(ABORT, 'AUDIT_LOG_IMMUTABLE: registros de auditoria nao podem ser alterados');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_audit_log_no_delete
    BEFORE DELETE ON audit_log
    BEGIN
      SELECT RAISE(ABORT, 'AUDIT_LOG_IMMUTABLE: registros de auditoria nao podem ser apagados');
    END;
  `);
}

function ensureColumn(db, tableName, columnName, columnDef) {
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all();
  if (!cols.some((c) => c.name === columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDef}`);
  }
}

/**
 * Migracao de isolamento multi-clinica: usuarios criados antes da tabela clinic_members
 * (sem nenhum vinculo) passam a ser membros das clinicas que ja existiam, mantendo o
 * comportamento antigo para quem ja usa. Usuarios novos so enxergam clinicas vinculadas.
 */
export function backfillClinicMembers(db) {
  // So no banco antigo, quando a tabela de vinculos ainda esta vazia. Depois disso, quem
  // fica sem vinculo foi tirado da clinica de proposito e nao pode voltar sozinho.
  if (db.prepare("SELECT 1 FROM clinic_members LIMIT 1").get()) return 0;
  const orphans = db
    .prepare(`
      SELECT u.id, u.role FROM users u
      WHERE u.active = 1 AND NOT EXISTS (SELECT 1 FROM clinic_members m WHERE m.user_id = u.id)
    `)
    .all();
  if (!orphans.length) return 0;
  const clinics = db.prepare("SELECT id FROM clinics").all();
  const nowIso = new Date().toISOString();
  const insert = db.prepare(
    "INSERT OR IGNORE INTO clinic_members (user_id, clinic_id, role, created_at) VALUES (?, ?, ?, ?)",
  );
  for (const user of orphans) {
    for (const clinic of clinics) insert.run(user.id, clinic.id, user.role || "owner", nowIso);
  }
  return orphans.length;
}

export function getDb(dbPath = process.env.PULSO_DB_PATH || DEFAULT_DB_PATH) {
  if (!singletonDb || singletonPath !== dbPath) {
    if (singletonDb) {
      try {
        singletonDb.close();
      } catch {
        // ignora erro de fechamento previo
      }
    }
    singletonDb = openDatabase(dbPath);
    singletonPath = dbPath;
  }
  return singletonDb;
}

export function closeDb() {
  if (singletonDb) {
    try {
      singletonDb.close();
    } finally {
      singletonDb = null;
      singletonPath = null;
    }
  }
}

export const TABLE_NAMES = [
  "clinics",
  "professionals",
  "services",
  "patients",
  "appointments",
  "clinical_notes",
  "proposals",
  "transactions",
  "recovery_actions",
  "webhooks",
  "webhook_logs",
  "users",
  "sessions",
  "api_keys",
  "clinic_members",
  "audit_log",
  "wa_connections",
  "wa_contacts",
  "wa_messages",
];
