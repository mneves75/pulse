// Segurança de sessão: outra clínica, CSRF, re-hash, headers, troca de senha e produção.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { hashPassword } from "../../server/db.mjs";
import { hardenInstallation } from "../../server/auth.mjs";
import { isDemoEnabled, LEGACY_DEMO_PASSWORD } from "../../server/security.mjs";
import { bootApp, entrarComoDemo } from "./helpers/app.mjs";

const ctx = await bootApp();
const { db, BASE, httpJson, loginAs, createUserWithClinic } = ctx;
after(() => ctx.close());

let adminCookie = "";
let clinicA = null;
let adminProfessionalId = null;
let intruder = null;
let intruderCookie = "";

before(async () => {
  ({ adminCookie, clinicA, adminProfessionalId } = await entrarComoDemo(ctx));
});

test("Seguranca: usuario de outra clinica NAO acessa nem le dados da clinica A", async () => {
  intruder = createUserWithClinic("intruso@teste.com", "senha-do-intruso-123");
  const login = await loginAs("intruso@teste.com", "senha-do-intruso-123");
  assert.equal(login.status, 200, JSON.stringify(login.json));
  intruderCookie = login.cookie;
  assert.ok(login.json.clinics.every((c) => c.id !== clinicA.id), "Clinica A nao pode aparecer na lista do intruso");

  for (const url of ["/api/admin/patients", "/api/admin/overview", "/api/admin/context", "/api/admin/recovery"]) {
    const viaHeader = await httpJson(url, { headers: { Cookie: intruderCookie, "X-Clinic-Id": clinicA.id } });
    assert.equal(viaHeader.status, 403, `${url} via header deveria dar 403`);
    const viaQuery = await httpJson(`${url}?clinicId=${clinicA.slug}`, { headers: { Cookie: intruderCookie } });
    assert.equal(viaQuery.status, 403, `${url} via query deveria dar 403`);
  }

  const own = await httpJson("/api/admin/patients", { headers: { Cookie: intruderCookie } });
  assert.equal(own.status, 200);
  assert.ok(!(own.json.patients || []).some((p) => p.clinicId === clinicA.id || p.clinic_id === clinicA.id));

  const me = await httpJson("/api/auth/me", { headers: { Cookie: intruderCookie } });
  assert.ok(me.json.clinics.every((c) => c.id !== clinicA.id), "Clinica alheia nao aparece na troca de clinica");
  assert.ok(db.prepare("SELECT id FROM clinics WHERE id = ?").get(clinicA.id), "Clinica A tem que continuar existindo");

  const denied = db
    .prepare("SELECT COUNT(*) AS n FROM audit_log WHERE user_id = ? AND action = 'access.denied_clinic'")
    .get(intruder.userId).n;
  assert.ok(denied >= 8, "Tentativas de invasao precisam ficar na auditoria");
});

test("Seguranca: CSRF de outro site e bloqueado, mesma origem passa", async () => {
  const evil = await httpJson("/api/admin/api-keys", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: intruderCookie, Origin: "https://site-malicioso.com" },
    body: JSON.stringify({ name: "roubada" }),
  });
  assert.equal(evil.status, 403);
  assert.equal(evil.json.code, "CSRF_BLOCKED");

  const crossSite = await httpJson("/api/auth/logout-all", {
    method: "POST",
    headers: { Cookie: intruderCookie, "Sec-Fetch-Site": "cross-site" },
  });
  assert.equal(crossSite.status, 403);

  const same = await httpJson("/api/admin/api-keys", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: intruderCookie, Origin: BASE },
    body: JSON.stringify({ name: "legitima" }),
  });
  assert.equal(same.status, 201, JSON.stringify(same.json));
});

test("Seguranca: senha antiga e re-hasheada (scrypt2 N=2^17) e cookie e HttpOnly+SameSite=Strict", async () => {
  const legacy = createUserWithClinic("legado@teste.com", "senha-legada-123", { legacyHash: true });
  const r = await loginAs("legado@teste.com", "senha-legada-123");
  assert.equal(r.status, 200);
  const setCookie = r.headers.get("set-cookie") || "";
  assert.ok(setCookie.includes("HttpOnly") && setCookie.includes("SameSite=Strict"));
  const stored = db.prepare("SELECT password_hash FROM users WHERE id = ?").get(legacy.userId).password_hash;
  assert.ok(stored.startsWith("scrypt2$131072$"), stored.slice(0, 20));
});

test("Seguranca: headers (CSP, nosniff, frame) e trocar senha derruba as outras sessoes", async () => {
  const res = await fetch(BASE + "/api/health");
  assert.ok((res.headers.get("content-security-policy") || "").includes("script-src 'self'"));
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("x-frame-options"), "SAMEORIGIN");
  assert.equal(res.headers.get("x-powered-by"), null);

  const second = await loginAs("intruso@teste.com", "senha-do-intruso-123");
  const weak = await httpJson("/api/auth/password", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: second.cookie },
    body: JSON.stringify({ currentPassword: "senha-do-intruso-123", newPassword: "123" }),
  });
  assert.equal(weak.status, 400);
  const change = await httpJson("/api/auth/password", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: second.cookie },
    body: JSON.stringify({ currentPassword: "senha-do-intruso-123", newPassword: "nova-senha-bem-forte" }),
  });
  assert.equal(change.status, 200);
  const oldSession = await httpJson("/api/auth/me", { headers: { Cookie: intruderCookie } });
  assert.equal(oldSession.json.authenticated, false, "Sessao antiga tem que cair");
  const thisSession = await httpJson("/api/auth/me", { headers: { Cookie: second.cookie } });
  assert.equal(thisSession.json.authenticated, true);
});

test("Seguranca: em producao o login demo some e a conta de senha publica e desativada", async () => {
  const prev = process.env.PULSO_DEMO;
  delete process.env.PULSO_DEMO;
  assert.equal(isDemoEnabled(), false, "sem pedir, a demo fica desligada (npm start num VPS nao abre conta)");
  process.env.PULSO_DEMO = "0";
  try {
    const demo = await httpJson("/api/auth/demo-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(demo.status, 403);
    // Instalacao antiga: conta demo ainda com a senha publica de antes.
    db.prepare("UPDATE users SET password_hash = ? WHERE email = 'admin@pulso.clinic'").run(hashPassword(LEGACY_DEMO_PASSWORD));
    hardenInstallation(db, { log: {} });
    const row = db.prepare("SELECT active FROM users WHERE email = 'admin@pulso.clinic'").get();
    assert.equal(row.active, 0, "Conta demo com senha publica tem que ser desativada");
    const me = await httpJson("/api/auth/me", { headers: { Cookie: adminCookie } });
    assert.equal(me.json.authenticated, false, "Sessoes da conta demo caem junto");
    const setup = await httpJson("/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Invasor", email: "x@x.com", password: "senha-longa-123" }),
    });
    assert.equal(setup.status, 409, "Setup nao pode ser refeito numa instalacao que ja tem usuarios");
  } finally {
    if (prev === undefined) delete process.env.PULSO_DEMO;
    else process.env.PULSO_DEMO = prev;
  }
});
