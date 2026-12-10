// Token da API: só pelo cabeçalho e limite de tentativas.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { bootApp, OWNER, entrarComoDemo, desligarDemo, criarDona } from "./helpers/app.mjs";

const ctx = await bootApp();
const { BASE, httpJson, loginAs } = ctx;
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

test("Segurança/token da API: só pelo cabeçalho, não entra no painel e tentativas erradas em sequência são limitadas (429)", async () => {
  const H = { "Content-Type": "application/json", Cookie: adminCookie };
  const nova = await httpJson("/api/admin/api-keys", { method: "POST", headers: H, body: JSON.stringify({ name: "Teste de escopo", scopes: ["read"] }) });
  const chave = nova.json?.apiKey;
  assert.ok(chave && chave.startsWith("pls_"), JSON.stringify(nova.json));
  assert.equal((await fetch(`${BASE}/api/v1/patients`, { headers: { Authorization: `Bearer ${chave}` } })).status, 200, "pelo cabeçalho funciona");
  assert.equal((await fetch(`${BASE}/api/v1/patients?api_key=${chave}`)).status, 401, "chave na URL não vale");
  assert.equal((await fetch(`${BASE}/api/v1/patients?token=${chave}`)).status, 401, "chave na URL não vale");
  for (const p of ["/api/admin/overview", "/api/admin/patients", "/api/admin/whatsapp/ai", "/api/auth/me"]) {
    const r = await fetch(BASE + p, { headers: { Authorization: `Bearer ${chave}`, "X-API-Key": chave } });
    assert.ok(r.status === 401 || (p === "/api/auth/me" && !(await r.json()).authenticated), `${p} não aceita a chave da API`);
  }
  // Por último: depois disto o IP de teste fica bloqueado por 10 minutos.
  const status = [];
  for (let i = 0; i < 24; i++) status.push((await fetch(`${BASE}/api/v1/patients`, { headers: { Authorization: `Bearer pls_live_errada_${i}` } })).status);
  assert.ok(status.includes(429), `tentativas seguidas são limitadas: ${status.join(",")}`);
});
