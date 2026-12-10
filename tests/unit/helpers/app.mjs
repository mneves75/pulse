/**
 * Base de cada arquivo da suíte: sobe o servidor de verdade (createApp) na porta 0, com banco,
 * chave e pastas temporárias só deste arquivo. Cada arquivo roda no próprio processo
 * (node --test), então os arquivos podem rodar ao mesmo tempo sem dividir estado.
 *
 * As "preparações" abaixo refazem, sem as asserções, o estado que testes de outra área
 * deixavam pronto quando a suíte era um arquivo só (login demo, clínica B, intruso, demo
 * desligada, dona da clínica A com WhatsApp, equipe). Cada arquivo chama só as que usa.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../../../server/index.mjs";
import { seedDatabase } from "../../../server/seed.mjs";
import { hashPassword } from "../../../server/db.mjs";
import { hardenInstallation } from "../../../server/auth.mjs";
import { LEGACY_DEMO_PASSWORD } from "../../../server/security.mjs";

export async function bootApp() {
  const tmpWaDir = fs.mkdtempSync(path.join(os.tmpdir(), "pulso-test-"));
  const tmpDb = path.join(tmpWaDir, "pulso.sqlite");
  process.env.PULSO_SECRET_KEY_FILE = path.join(tmpWaDir, ".secret.key");
  // A demo só liga quando pedida; os testes usam a clínica de exemplo.
  process.env.PULSO_DEMO = "1";
  process.env.PULSO_QUIET_SEED = "1";
  // A suíte faz muitos agendamentos públicos do mesmo IP; o teste do limite baixa isto na hora.
  process.env.PULSO_PUBLIC_RATE_MAX = "100000";
  const { app, db } = await createApp({
    dbPath: tmpDb,
    silent: true,
    whatsappDir: tmpWaDir,
    examesDir: path.join(tmpWaDir, "exames"),
    midiaDir: path.join(tmpWaDir, "midia"),
  });
  seedDatabase(db);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const BASE = `http://127.0.0.1:${server.address().port}`;

  async function httpJson(url, opts = {}) {
    const res = await fetch(BASE + url, opts);
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch {}
    return { status: res.status, headers: res.headers, json, text };
  }

  function createUserWithClinic(email, password, { legacyHash = false } = {}) {
    const userId = `usr_${crypto.randomBytes(6).toString("hex")}`;
    const clinicId = `cli_${crypto.randomBytes(6).toString("hex")}`;
    const now = new Date().toISOString();
    db.prepare(
      "INSERT INTO clinics (id, slug, name, specialty, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(clinicId, clinicId.replace("_", "-"), `Clinica de ${email}`, "Teste", now, now);
    let hash = hashPassword(password);
    if (legacyHash) {
      const salt = crypto.randomBytes(16).toString("hex");
      hash = `scrypt$${salt}$${crypto.scryptSync(password, salt, 64).toString("hex")}`;
    }
    db.prepare(
      "INSERT INTO users (id, name, email, password_hash, role, default_clinic_id, active, created_at) VALUES (?, ?, ?, ?, 'owner', ?, 1, ?)",
    ).run(userId, email, email, hash, clinicId, now);
    db.prepare("INSERT INTO clinic_members (user_id, clinic_id, role, created_at) VALUES (?, ?, 'owner', ?)").run(
      userId,
      clinicId,
      now,
    );
    return { userId, clinicId };
  }

  async function loginAs(email, password) {
    const res = await httpJson("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    return { ...res, cookie: (res.headers.get("set-cookie") || "").split(";")[0] };
  }

  async function close() {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    try { db.close(); } catch {}
    fs.rmSync(tmpWaDir, { recursive: true, force: true });
  }

  return { app, db, server, BASE, tmpWaDir, httpJson, createUserWithClinic, loginAs, close };
}

// ---------------------------------------------------------------------------
// Preparações (estado que outra área deixava pronto)
// ---------------------------------------------------------------------------

// Senhas fictícias da suíte (as mesmas dos testes), não são credenciais.
export const OWNER = { email: "dona@clinica-a.com", password: "senha-da-dona-123" }; // gitleaks:allow
export const INTRUSO = { email: "intruso@teste.com", password: "senha-do-intruso-123", novaSenha: "nova-senha-bem-forte" }; // gitleaks:allow

/** Login demo da gestão: cookie, clínica A e o cadastro de agenda ligado ao admin. */
export async function entrarComoDemo({ db, httpJson }) {
  const login = await httpJson("/api/auth/demo-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(login.status, 200, login.text);
  const adminCookie = (login.headers.get("set-cookie") || "").split(";")[0];
  const me = await httpJson("/api/auth/me", { headers: { Cookie: adminCookie } });
  const clinicA = me.json.clinics[0];
  const adminProfessionalId =
    db.prepare("SELECT professional_id FROM clinic_members WHERE user_id = ? AND clinic_id = ?").get(me.json.user.id, clinicA.id)?.professional_id || null;
  return { adminCookie, clinicA, adminProfessionalId };
}

/** Segunda clínica do mesmo dono (era criada no teste de isolamento multi-clínica). */
export async function criarClinicaB({ httpJson }, { adminCookie, clinicA }) {
  const r = await httpJson("/api/admin/clinics", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: adminCookie, "X-Clinic-Id": clinicA.id },
    body: JSON.stringify({ name: "Clinica Isolamento Sul", city: "Curitiba", state: "PR" }),
  });
  assert.equal(r.status, 201, r.text);
  return r.json.clinic;
}

/** Dono de outra clínica, já com a senha trocada (como ficava depois dos testes de sessão). */
export function criarIntruso({ db, createUserWithClinic }) {
  const intruder = createUserWithClinic(INTRUSO.email, INTRUSO.password);
  db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(INTRUSO.novaSenha), intruder.userId);
  return intruder;
}

/** Instalação em produção: a conta demo com a senha pública antiga é desativada. */
export function desligarDemo({ db }) {
  const prev = process.env.PULSO_DEMO;
  process.env.PULSO_DEMO = "0";
  try {
    db.prepare("UPDATE users SET password_hash = ? WHERE email = 'admin@pulso.clinic'").run(hashPassword(LEGACY_DEMO_PASSWORD));
    hardenInstallation(db, { log: {} });
    assert.equal(db.prepare("SELECT active FROM users WHERE email = 'admin@pulso.clinic'").get().active, 0);
  } finally {
    process.env.PULSO_DEMO = prev;
  }
}

/** Dona da clínica A, logada. */
export async function criarDona({ db, loginAs }, clinicA) {
  const ownerId = `usr_${crypto.randomBytes(6).toString("hex")}`;
  const now = new Date().toISOString();
  db.prepare(
    "INSERT INTO users (id, name, email, password_hash, role, default_clinic_id, active, created_at) VALUES (?, 'Dona A', ?, ?, 'owner', ?, 1, ?)",
  ).run(ownerId, OWNER.email, hashPassword(OWNER.password), clinicA.id, now);
  db.prepare("INSERT INTO clinic_members (user_id, clinic_id, role, created_at) VALUES (?, ?, 'owner', ?)").run(ownerId, clinicA.id, now);
  const login = await loginAs(OWNER.email, OWNER.password);
  assert.equal(login.status, 200, login.text);
  return login.cookie;
}

/** WhatsApp da clínica A pela API oficial (Meta); devolve o token do webhook. */
export async function configurarWhatsAppMeta({ httpJson }, ownerCookie) {
  const H = { "Content-Type": "application/json", Cookie: ownerCookie };
  const save = await httpJson("/api/admin/whatsapp/config", {
    method: "PUT",
    headers: H,
    body: JSON.stringify({
      provider: "meta",
      fields: { phoneNumberId: "998877", token: "EAAG-SEGREDO-META", verifyToken: "verifica-123", appSecret: "app-secret-xyz" }, // gitleaks:allow
    }),
  });
  assert.equal(save.status, 200, save.text);
  const cfg = await httpJson("/api/admin/whatsapp/config", { headers: { Cookie: ownerCookie } });
  return new URL(cfg.json.webhook.url).searchParams.get("token");
}

/** Equipe da clínica A: Rita (recepção), Dr. Caio (dentista com agenda) e Lia (ASB). */
export async function criarEquipe({ db, httpJson }, ownerCookie, clinicA) {
  const H = { "Content-Type": "application/json", Cookie: ownerCookie };
  const mk = async (name, email) => {
    const r = await httpJson("/api/admin/whatsapp/team/members", { method: "POST", headers: H, body: JSON.stringify({ name, email, password: "senha-inicial-forte" }) });
    assert.equal(r.status, 201, r.text);
    return db.prepare("SELECT id FROM users WHERE email = ?").get(email).id;
  };
  const ritaId = await mk("Rita Recepção", "rita@clinica-a.com");
  const caioId = await mk("Dr. Caio", "caio@clinica-a.com");
  const liaId = await mk("Lia ASB", "lia@clinica-a.com");
  const prof = db
    .prepare("SELECT id, specialty_key FROM professionals p WHERE clinic_id = ? AND active = 1 AND NOT EXISTS (SELECT 1 FROM clinic_members m WHERE m.professional_id = p.id) ORDER BY created_at LIMIT 1")
    .get(clinicA.id);
  const put = (id, body) => httpJson(`/api/admin/acessos/${id}`, { method: "PUT", headers: H, body: JSON.stringify(body) });
  assert.equal((await put(caioId, { accesses: ["profissional"], professionalId: prof.id, specialtyKey: prof.specialty_key })).status, 200);
  assert.equal((await put(liaId, { accesses: ["enfermagem"] })).status, 200);
  return { ritaId, caioId, liaId, professionalId: prof.id };
}
