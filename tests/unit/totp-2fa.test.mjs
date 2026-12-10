// 2FA/TOTP, códigos reserva e bloqueio de sessão clínica.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { generateTotpCode } from "../../server/totp.mjs";
import { bootApp, OWNER, entrarComoDemo, desligarDemo, criarDona } from "./helpers/app.mjs";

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
  {
    const dona = await loginAs(owner.email, owner.password);
    assert.equal(dona.status, 200, dona.text);
    adminCookie = dona.cookie;
  }
});

test("SBIS/CFM NGS2 — 2FA/TOTP (RFC 6238), códigos reserva, bloqueio de sessão clínica (423) e política de timeout", async () => {
  const H = { "Content-Type": "application/json", Cookie: adminCookie };

  // 1. Cria profissional de teste com senha conhecida para validar o fluxo completo de 2FA + lock/unlock
  const mfaEmail = "dr.mfa.ngs2@pulso.local";
  const mfaPwd = "SenhaClinica#2026!";
  const created = await httpJson("/api/admin/acessos", {
    method: "POST",
    headers: H,
    body: JSON.stringify({ name: "Dr. MFA NGS2", email: mfaEmail, password: mfaPwd, accesses: ["profissional"], specialtyKey: "periodontia" }),
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));

  // Login inicial sem 2FA
  const login1 = await httpJson("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: mfaEmail, password: mfaPwd }),
  });
  assert.equal(login1.status, 200, JSON.stringify(login1.json));
  const userCookie = String(login1.headers.get("set-cookie") || "").split(";")[0];
  assert.ok(userCookie.startsWith("pulso_session="), "deve emitir cookie HttpOnly");
  const UH = { "Content-Type": "application/json", Cookie: userCookie };

  // 2. Inicia setup 2FA -> segredo deve ser salvo criptografado (AES-256-GCM) no banco
  const setup = await httpJson("/api/auth/2fa/setup", { method: "POST", headers: UH, body: "{}" });
  assert.equal(setup.status, 200, JSON.stringify(setup.json));
  assert.ok(setup.json.secret && setup.json.secret.length >= 16);
  assert.ok(setup.json.otpauthUrl.startsWith("otpauth://totp/Pulso:"));
  const dbUser = db.prepare("SELECT totp_secret_enc, totp_enabled FROM users WHERE email = ?").get(mfaEmail);
  assert.ok(dbUser.totp_secret_enc.startsWith("enc1:"), "segredo TOTP deve ser criptografado no banco");
  assert.notEqual(dbUser.totp_secret_enc, setup.json.secret);
  assert.equal(dbUser.totp_enabled, 0, "não deve ativar antes de confirmar o código");

  // Código errado falha
  const badEnable = await httpJson("/api/auth/2fa/enable", {
    method: "POST",
    headers: UH,
    body: JSON.stringify({ code: "000000" }),
  });
  assert.equal(badEnable.status, 400);
  assert.equal(badEnable.json.code, "INVALID_TOTP");

  // Código TOTP válido ativa 2FA e gera 8 códigos de recuperação
  const { code: enableCode } = generateTotpCode(setup.json.secret);
  const enabled = await httpJson("/api/auth/2fa/enable", {
    method: "POST",
    headers: UH,
    body: JSON.stringify({ code: enableCode }),
  });
  assert.equal(enabled.status, 200, JSON.stringify(enabled.json));
  assert.equal(enabled.json.enabled, true);
  assert.equal(enabled.json.recoveryCodes.length, 8);

  // 3. Login sem totpCode deve retornar 401 TOTP_REQUIRED sem emitir sessão
  const noTotpLogin = await httpJson("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: mfaEmail, password: mfaPwd }),
  });
  assert.equal(noTotpLogin.status, 401);
  assert.equal(noTotpLogin.json.code, "TOTP_REQUIRED");
  assert.equal(noTotpLogin.headers.get("set-cookie"), null);

  // Replay do mesmo passo usado no enable deve ser recusado
  const replayLogin = await httpJson("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: mfaEmail, password: mfaPwd, totpCode: enableCode }),
  });
  assert.equal(replayLogin.status, 401);
  assert.equal(replayLogin.json.code, "INVALID_TOTP");

  // Login com próximo passo (+30s via stepOffset=+1 dentro da janela ±1) funciona
  const { code: nextCode } = generateTotpCode(setup.json.secret, { stepOffset: 1 });
  const totpLogin = await httpJson("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: mfaEmail, password: mfaPwd, totpCode: nextCode }),
  });
  assert.equal(totpLogin.status, 200, JSON.stringify(totpLogin.json));
  assert.equal(totpLogin.json.user.totpEnabled, true);
  const cookie2 = String(totpLogin.headers.get("set-cookie") || "").split(";")[0];
  const UH2 = { "Content-Type": "application/json", Cookie: cookie2 };

  // Login com código de recuperação funciona uma vez e é consumido
  const recCode = enabled.json.recoveryCodes[0];
  const recLogin1 = await httpJson("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: mfaEmail, password: mfaPwd, totpCode: recCode }),
  });
  assert.equal(recLogin1.status, 200, JSON.stringify(recLogin1.json));
  const recLogin2 = await httpJson("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: mfaEmail, password: mfaPwd, totpCode: recCode }),
  });
  assert.equal(recLogin2.status, 401, "código de recuperação usado não pode ser reutilizado");

  // 4. Bloqueio rápido de sessão clínica (server-enforced 423) e desbloqueio com senha + 2FA
  const locked = await httpJson("/api/auth/session/lock", {
    method: "POST",
    headers: UH2,
    body: JSON.stringify({ reason: "idle_timeout" }),
  });
  assert.equal(locked.status, 200);
  assert.equal(locked.json.locked, true);

  const meLocked = await httpJson("/api/auth/me", { headers: { Cookie: cookie2 } });
  assert.equal(meLocked.status, 200);
  assert.equal(meLocked.json.locked, true);

  const blockedCtx = await httpJson("/api/admin/context", { headers: { Cookie: cookie2 } });
  assert.equal(blockedCtx.status, 423, "sessão bloqueada deve barrar rotas clínicas com 423");
  assert.equal(blockedCtx.json.code, "SESSION_LOCKED");

  const unlockNo2fa = await httpJson("/api/auth/session/unlock", {
    method: "POST",
    headers: UH2,
    body: JSON.stringify({ password: mfaPwd }),
  });
  assert.equal(unlockNo2fa.status, 401);
  assert.equal(unlockNo2fa.json.code, "TOTP_REQUIRED");

  const unlockOk = await httpJson("/api/auth/session/unlock", {
    method: "POST",
    headers: UH2,
    body: JSON.stringify({ password: mfaPwd, totpCode: enabled.json.recoveryCodes[1] }),
  });
  assert.equal(unlockOk.status, 200, JSON.stringify(unlockOk.json));
  assert.equal(unlockOk.json.locked, false);

  const restoredCtx = await httpJson("/api/admin/context", { headers: { Cookie: cookie2 } });
  assert.equal(restoredCtx.status, 200);

  // 5. Política de timeout clínico + 2FA pela gestão
  const badPolicy = await httpJson("/api/admin/clinic/security-policy", {
    method: "PATCH",
    headers: H,
    body: JSON.stringify({ clinicalIdleTimeoutMin: 2 }),
  });
  assert.equal(badPolicy.status, 400);

  const okPolicy = await httpJson("/api/admin/clinic/security-policy", {
    method: "PATCH",
    headers: H,
    body: JSON.stringify({ clinicalIdleTimeoutMin: 10, require2faClinical: true }),
  });
  assert.equal(okPolicy.status, 200, JSON.stringify(okPolicy.json));
  assert.equal(okPolicy.json.clinicalIdleTimeoutMin, 10);
  assert.equal(okPolicy.json.require2faClinical, true);

  const acessos = await httpJson("/api/admin/acessos", { headers: { Cookie: adminCookie } });
  assert.equal(acessos.status, 200);
  assert.equal(acessos.json.clinicalIdleTimeoutMin, 10);
  assert.equal(acessos.json.require2faClinical, true);
  const mfaMember = acessos.json.members.find((m) => m.email === mfaEmail);
  assert.equal(mfaMember?.totpEnabled, true, "gestão deve enxergar status de 2FA da equipe");

  // 6. Desativar 2FA exige senha + código válido
  const disabled = await httpJson("/api/auth/2fa/disable", {
    method: "POST",
    headers: UH2,
    body: JSON.stringify({ currentPassword: mfaPwd, code: enabled.json.recoveryCodes[2] }),
  });
  assert.equal(disabled.status, 200, JSON.stringify(disabled.json));
  assert.equal(disabled.json.enabled, false);
  const dbAfter = db.prepare("SELECT totp_secret_enc, totp_enabled FROM users WHERE email = ?").get(mfaEmail);
  assert.equal(dbAfter.totp_enabled, 0);
  assert.equal(dbAfter.totp_secret_enc, "");
});
