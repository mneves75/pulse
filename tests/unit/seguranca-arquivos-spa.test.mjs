// Segurança: SPA fallback, truques de rota, arquivos em caixa de areia (com pasta .dot), uploads/413 e cota por clínica.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp, negotiateEncoding } from "../../server/index.mjs";
import { seedDatabase } from "../../server/seed.mjs";
import { hashPassword } from "../../server/db.mjs";
import { bootApp, OWNER, entrarComoDemo, desligarDemo, criarDona } from "./helpers/app.mjs";

// Sobe um app com distDir e pastas de dados sob caminho com prefixo de ponto (.pulso-dot-...)
const dotRoot = fs.mkdtempSync(path.join(os.tmpdir(), ".pulso-dot-sec-"));
const distDir = path.join(dotRoot, "dist");
fs.mkdirSync(distDir, { recursive: true });
fs.writeFileSync(
  path.join(distDir, "index.html"),
  '<!doctype html><html><head><title>Pulso</title><meta name="description" content="desc" /><link rel="icon" href="/favicon.svg" /></head><body><div id="root">SPA_OK</div></body></html>',
);

const prevSecret = process.env.PULSO_SECRET_KEY_FILE;
process.env.PULSO_SECRET_KEY_FILE = path.join(dotRoot, ".secret.key");
process.env.PULSO_DEMO = "1";
process.env.PULSO_QUIET_SEED = "1";
process.env.PULSO_PUBLIC_RATE_MAX = "100000";

const appCreated = await createApp({
  dbPath: path.join(dotRoot, "pulso.sqlite"),
  silent: true,
  whatsappDir: path.join(dotRoot, "wa"),
  examesDir: path.join(dotRoot, "exames"),
  midiaDir: path.join(dotRoot, "midia"),
  distDir,
});
const { app, db, wa } = appCreated;
seedDatabase(db);
const server = app.listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const BASE = `http://127.0.0.1:${server.address().port}`;

const httpJson = async (url, opts = {}) => {
  const res = await fetch(BASE + url, opts);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  return { status: res.status, headers: res.headers, json, text };
};
const loginAs = async (email, password) => {
  const res = await httpJson("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  return { ...res, cookie: (res.headers.get("set-cookie") || "").split(";")[0] };
};
const ctx = { app, db, server, BASE, httpJson, loginAs };

let clinicA = null;
let ownerCookie = "";

before(async () => {
  ({ clinicA } = await entrarComoDemo(ctx));
  desligarDemo(ctx);
  await criarDona(ctx, clinicA);
  ownerCookie = (await loginAs(OWNER.email, OWNER.password)).cookie;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  try { db.close(); } catch {}
  fs.rmSync(dotRoot, { recursive: true, force: true });
  if (prevSecret === undefined) delete process.env.PULSO_SECRET_KEY_FILE;
  else process.env.PULSO_SECRET_KEY_FILE = prevSecret;
});

test("Vetores 1 e 2: SPA fallback rejeita extensões/dotfiles (404) e % malformado sem 500, preserva rotas SPA e barra truques de rota", async () => {
  // Caminhos com extensão ou dotfile nunca devem devolver index.html nem vazar arquivos
  for (const p of ["/.env", "/.git/config", "/x.php", "/wp-login.php", "/package.json", "/server/index.mjs", "/data/pulso.sqlite"]) {
    const r = await fetch(BASE + p);
    assert.equal(r.status, 404, `${p} deve retornar 404 (veio ${r.status})`);
    const txt = await r.text();
    assert.ok(!txt.includes("SPA_OK"), `${p} não pode servir index.html`);
  }

  // % malformado em /c/:slug não pode dar 500
  const badPct = await fetch(`${BASE}/c/%E0%A4%A`);
  assert.ok(badPct.status === 400 || badPct.status === 404, `/c/% malformado deve dar 400/404, deu ${badPct.status}`);
  assert.notEqual(badPct.status, 500);

  // Todas as rotas reais da SPA (src/lib/router.ts) continuam devolvendo 200 index.html
  for (const spa of [
    "/",
    `/c/${clinicA.slug}`,
    "/confirmar/cfm_teste123",
    "/triagem/trg_teste123",
    "/p/prop_teste123",
    `/tv/${clinicA.slug}`,
    "/admin",
    "/admin/agenda",
    "/admin/pacientes/pat_123",
  ]) {
    const r = await fetch(BASE + spa);
    assert.equal(r.status, 200, `Rota SPA ${spa} deve retornar 200 (veio ${r.status})`);
    const html = await r.text();
    assert.ok(html.includes("SPA_OK") || html.includes(clinicA.name), `Rota SPA ${spa} deve servir HTML`);
  }

  // Truques de rota (Vetor 2) sem sessão -> 401/404, nunca 200
  for (const trick of [
    "/API/ADMIN/patients",
    "//api/admin/patients",
    "/api/admin;.json",
    "/api/admin/../admin/patients",
    "/%2e%2e/api/admin/patients",
  ]) {
    const r = await fetch(BASE + trick);
    assert.ok(r.status === 401 || r.status === 404, `Truque ${trick} sem sessão deve ser barrado (${r.status})`);
  }
});

test("Vetores 19 e 23–26: arquivos (exames, anexos, mídia WA, /midia) servidos com sandbox+nosniff mesmo em pasta .dot; rejeita SVG/vídeo e corpo > limite (413)", async () => {
  const H = { "Content-Type": "application/json", Cookie: ownerCookie };
  const pac = db.prepare("SELECT id FROM patients WHERE clinic_id = ? LIMIT 1").get(clinicA.id);
  const pdf = Buffer.from("%PDF-1.4\n1 0 obj\n").toString("base64");
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString("base64");

  // 1. Exame, anexo, mídia do site e mídia do WhatsApp funcionando sob pasta com prefixo de ponto
  const ex = await httpJson("/api/admin/exames", { method: "POST", headers: H, body: JSON.stringify({ patientId: pac.id, name: "Raio-X" }) });
  assert.equal(ex.status, 201);
  const exId = ex.json.exams[0].id;
  const exUp = await httpJson(`/api/admin/exames/${exId}/chegou`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ file: { name: "rx.pdf", mime: "application/pdf", dataBase64: pdf } }),
  });
  assert.equal(exUp.status, 200);
  const exFile = await fetch(`${BASE}/api/admin/exames/${exId}/arquivo`, { headers: { Cookie: ownerCookie } });
  assert.equal(exFile.status, 200, "Exame em diretório com ponto deve ser servido (200)");
  assert.match(exFile.headers.get("content-security-policy") || "", /sandbox/);
  assert.equal(exFile.headers.get("x-content-type-options"), "nosniff");

  const anxUp = await httpJson("/api/admin/anexos", {
    method: "POST",
    headers: H,
    body: JSON.stringify({ patientId: pac.id, file: { name: "foto.png", mime: "image/png", dataBase64: png } }),
  });
  assert.equal(anxUp.status, 201);
  const anxFile = await fetch(`${BASE}/api/admin/anexos/${anxUp.json.anexo.id}/arquivo`, { headers: { Cookie: ownerCookie } });
  assert.equal(anxFile.status, 200, "Anexo em diretório com ponto deve ser servido (200)");
  assert.match(anxFile.headers.get("content-security-policy") || "", /sandbox/);
  assert.equal(anxFile.headers.get("x-content-type-options"), "nosniff");

  const midiaUp = await httpJson("/api/admin/midia", {
    method: "POST",
    headers: H,
    body: JSON.stringify({ alvo: "logo", file: { name: "logo.png", mime: "image/png", dataBase64: png } }),
  });
  assert.equal(midiaUp.status, 201, midiaUp.text);
  const midiaFile = await fetch(`${BASE}${midiaUp.json.url}`);
  assert.equal(midiaFile.status, 200, "/midia em diretório com ponto deve ser servida (200)");
  assert.match(midiaFile.headers.get("content-security-policy") || "", /sandbox/);
  assert.equal(midiaFile.headers.get("x-content-type-options"), "nosniff");

  // Mídia recebida do WhatsApp também precisa de sandbox + nosniff + servir em pasta com ponto
  const waMedia = await wa.readIncomingMedia(
    clinicA.id,
    { key: { id: "msg_sec_media_1" }, message: { imageMessage: { mimetype: "image/png", fileLength: 12, caption: "foto" } } },
    async () => Buffer.from(png, "base64"),
  );
  assert.ok(waMedia?.meta?.media?.file, "Mídia WA salva");
  wa.handleInbound(clinicA.id, { phone: "5511988887777", name: "Paciente WA", text: waMedia.text, waId: "msg_sec_media_1", meta: waMedia.meta });
  const waFile = await fetch(`${BASE}/api/admin/whatsapp/media/${waMedia.meta.media.file}`, { headers: { Cookie: ownerCookie } });
  assert.equal(waFile.status, 200, "Mídia WA em diretório com ponto deve ser servida (200)");
  assert.match(waFile.headers.get("content-security-policy") || "", /sandbox/);
  assert.equal(waFile.headers.get("x-content-type-options"), "nosniff");

  // 2. Rejeita SVG, manifesto HLS e MP4 disfarçados
  const svgB64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>').toString("base64");
  const hlsB64 = Buffer.from("#EXTM3U\n#EXT-X-VERSION:3\n").toString("base64");
  const mp4B64 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]).toString("base64");

  for (const [mime, dataBase64, label] of [
    ["image/svg+xml", svgB64, "SVG mime"],
    ["image/png", svgB64, "SVG disfarçado de PNG"],
    ["application/pdf", hlsB64, "HLS disfarçado de PDF"],
    ["image/jpeg", mp4B64, "MP4 disfarçado de JPEG"],
  ]) {
    const r1 = await httpJson("/api/admin/anexos", { method: "POST", headers: H, body: JSON.stringify({ patientId: pac.id, file: { name: "x", mime, dataBase64 } }) });
    assert.equal(r1.status, 400, `Anexo ${label} deve ser recusado (400)`);
    const r2 = await httpJson("/api/admin/midia", { method: "POST", headers: H, body: JSON.stringify({ alvo: "logo", file: { name: "x", mime, dataBase64 } }) });
    assert.equal(r2.status, 400, `Mídia ${label} deve ser recusada (400)`);
  }

  // 3. Corpo inflado acima do limite -> 413
  const big2mb = "a".repeat(2.2 * 1024 * 1024);
  const r413Pub = await httpJson("/api/public/confirm/token-grande", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "confirm", pad: big2mb }),
  });
  assert.equal(r413Pub.status, 413, `Corpo > 2 MB na rota pública deve dar 413 (deu ${r413Pub.status})`);

  const big8mb = "a".repeat(8.2 * 1024 * 1024);
  const r413Midia = await httpJson("/api/admin/midia", {
    method: "POST",
    headers: H,
    body: JSON.stringify({ alvo: "logo", pad: big8mb }),
  });
  assert.equal(r413Midia.status, 413, `Corpo > 8 MB em /midia deve dar 413 (deu ${r413Midia.status})`);
});

test("Vetor 28: cota de disco por clínica para mídia recebida no WhatsApp e upload em /api/admin/midia", async () => {
  const prevWaQuota = process.env.PULSO_WA_MEDIA_QUOTA_BYTES;
  const prevMidiaQuota = process.env.PULSO_MIDIA_QUOTA_BYTES;
  process.env.PULSO_WA_MEDIA_QUOTA_BYTES = "50";
  process.env.PULSO_MIDIA_QUOTA_BYTES = "50";
  try {
    const chunk = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(60).fill(1)]);
    await assert.rejects(
      () =>
        wa.readIncomingMedia(
          clinicA.id,
          { key: { id: "msg_quota_exceeded" }, message: { imageMessage: { mimetype: "image/png", fileLength: chunk.length } } },
          async () => chunk,
        ),
      /cota|quota|limite/i,
      "Mídia WA acima da cota da clínica deve ser recusada",
    );

    const H = { "Content-Type": "application/json", Cookie: ownerCookie };
    const r = await httpJson("/api/admin/midia", {
      method: "POST",
      headers: H,
      body: JSON.stringify({ alvo: "galeria", file: { name: "grande.png", mime: "image/png", dataBase64: chunk.toString("base64") } }),
    });
    assert.ok(r.status === 413 || r.status === 400, `Upload acima da cota em /midia deve ser recusado (${r.status})`);
    assert.equal(r.json?.code, "QUOTA_EXCEEDED");
  } finally {
    if (prevWaQuota === undefined) delete process.env.PULSO_WA_MEDIA_QUOTA_BYTES;
    else process.env.PULSO_WA_MEDIA_QUOTA_BYTES = prevWaQuota;
    if (prevMidiaQuota === undefined) delete process.env.PULSO_MIDIA_QUOTA_BYTES;
    else process.env.PULSO_MIDIA_QUOTA_BYTES = prevMidiaQuota;
  }
});

test("HTTP Accept-Encoding: respeita pesos q e exclusão q=0", () => {
  assert.equal(negotiateEncoding({ headers: { "accept-encoding": "br;q=0, gzip" } }), "gzip");
  assert.equal(negotiateEncoding({ headers: { "accept-encoding": "br;q=0, gzip;q=0" } }), null);
  assert.equal(negotiateEncoding({ headers: { "accept-encoding": "gzip;q=1.0, br;q=0.5" } }), "gzip");
  assert.equal(negotiateEncoding({ headers: { "accept-encoding": "gzip, deflate, br" } }), "br");
});
