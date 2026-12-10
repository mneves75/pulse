// Login, sessão HttpOnly e demo por função.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { bootApp } from "./helpers/app.mjs";

const ctx = await bootApp();
const { db, httpJson } = ctx;
after(() => ctx.close());

let adminCookie = "";
let clinicA = null;
let adminProfessionalId = null;

test("Auth: bloqueia /api/admin sem sessao (401) e autentica via demo-login com HttpOnly", async () => {
  const unauth = await httpJson("/api/admin/overview");
  assert.equal(unauth.status, 401);

  const login = await httpJson("/api/auth/demo-login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(login.status, 200);
  const setCookie = login.headers.get("set-cookie") || "";
  assert.ok(setCookie.includes("HttpOnly"), "Cookie deve ter HttpOnly");
  adminCookie = setCookie.split(";")[0];

  const me = await httpJson("/api/auth/me", { headers: { Cookie: adminCookie } });
  assert.equal(me.status, 200);
  assert.equal(me.json.authenticated, true);
  assert.ok(me.json.clinics.length >= 1);
  clinicA = me.json.clinics[0];
  adminProfessionalId = db.prepare("SELECT professional_id FROM clinic_members WHERE user_id = ? AND clinic_id = ?").get(me.json.user.id, clinicA.id)?.professional_id || null;
});

test("Demo por função: recepção, auxiliar (ASB) e dentista entram com o acesso certo; dia demo, problemas e perfil", async () => {
  const entrar = async (as) => {
    const r = await httpJson("/api/auth/demo-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(as ? { as } : {}) });
    return { status: r.status, json: r.json, H: { "Content-Type": "application/json", Cookie: (r.headers.get("set-cookie") || "").split(";")[0] } };
  };
  assert.equal((await entrar("faxina")).status, 400);
  assert.equal((await entrar("medico")).status, 400, "não há mais médico na demo");
  const rec = await entrar("recepcao");
  const enf = await entrar("enfermagem");
  const med = await entrar("dentista");
  for (const [x, acc] of [[rec, "recepcao"], [enf, "enfermagem"], [med, "profissional"]]) {
    assert.equal(x.status, 200, JSON.stringify(x.json));
    const me = await httpJson("/api/auth/me", { headers: x.H });
    const c = me.json.clinics.find((k) => k.id === "cli_sorriso");
    assert.deepEqual(c.accesses, [acc]);
  }
  // Demo é uma clínica só, de odontologia.
  const meAdmin = await httpJson("/api/auth/me", { headers: { Cookie: adminCookie } });
  assert.deepEqual(meAdmin.json.clinics.map((k) => k.name), ["Clínica Sorriso Demo"]);
  // Dia demo: tem gente na fila hoje (e não duplica num segundo login).
  const fila = await httpJson("/api/admin/fila", { headers: med.H });
  assert.equal(fila.status, 200);
  const n1 = db.prepare("SELECT COUNT(*) AS n FROM appointments WHERE id LIKE 'apt_demo_%'").get().n;
  await entrar("dentista");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM appointments WHERE id LIKE 'apt_demo_%'").get().n, n1);

  // Problemas: dentista resolve e o histórico guarda; auxiliar só vê; recepção não vê.
  const pid = db.prepare("SELECT id FROM patients WHERE clinic_id = 'cli_sorriso' ORDER BY id LIMIT 1").get().id;
  const novo = await httpJson(`/api/admin/patients/${pid}/problemas`, { method: "POST", headers: med.H, body: JSON.stringify({ label: "Dor lombar" }) });
  assert.equal(novo.status, 201, JSON.stringify(novo.json));
  const prob = novo.json.problems.find((p) => p.label === "Dor lombar");
  assert.equal(prob.status, "pendente");
  const res = await httpJson(`/api/admin/patients/${pid}/problemas/${prob.id}`, { method: "PATCH", headers: med.H, body: JSON.stringify({ status: "resolvido", note: "Melhorou" }) });
  const done = res.json.problems.find((p) => p.id === prob.id);
  assert.equal(done.status, "resolvido");
  assert.ok(done.resolvedAt);
  assert.deepEqual(done.history.map((h) => h.action), ["aberto", "resolvido"]);
  assert.equal(done.history[1].by, "Dr. Rafael Nogueira");
  assert.equal((await httpJson(`/api/admin/patients/${pid}/problemas`, { headers: enf.H })).status, 200);
  assert.equal((await httpJson(`/api/admin/patients/${pid}/problemas/${prob.id}`, { method: "PATCH", headers: enf.H, body: JSON.stringify({ status: "pendente" }) })).status, 403);
  assert.equal((await httpJson(`/api/admin/patients/${pid}/problemas`, { headers: rec.H })).status, 403);
  // Evolução com CID abre o problema sozinha.
  const ev = await httpJson(`/api/admin/patients/${pid}/notes`, { method: "POST", headers: med.H, body: JSON.stringify({ subjective: "Sangramento ao escovar", cidCode: "K05.1", cidLabel: "Gengivite crônica" }) });
  assert.equal(ev.status, 201, JSON.stringify(ev.json));
  const lista = await httpJson(`/api/admin/patients/${pid}/problemas`, { headers: med.H });
  assert.ok(lista.json.problems.some((p) => p.cidCode === "K05.1" && p.status === "pendente"), JSON.stringify(lista.json.problems.map((p) => p.cidCode)));

  // Meu perfil: o dentista muda a própria sala; recepção não mexe em agenda de ninguém.
  const perf = await httpJson("/api/admin/me/perfil", { method: "PUT", headers: med.H, body: JSON.stringify({ name: "Dr. Rafael Nogueira", professional: { roomName: "Consultório 07", slotIntervalMin: 20 } }) });
  assert.equal(perf.status, 200, JSON.stringify(perf.json));
  assert.equal(perf.json.professional.roomName, "Consultório 07");
  assert.equal(db.prepare("SELECT slot_interval_min FROM professionals WHERE id = 'prof_rafael'").get().slot_interval_min, 20);
  assert.equal((await httpJson("/api/admin/me/perfil", { method: "PUT", headers: med.H, body: JSON.stringify({ professional: { slotIntervalMin: 7 } }) })).status, 400);
  const pr = await httpJson("/api/admin/me/perfil", { headers: rec.H });
  assert.equal(pr.status, 200);
  assert.equal(pr.json.professional, null);

  // Fora do escopo odontológico: as rotas do SUS não existem mais (gestão chega em tudo e recebe 404; quem atende já é barrado antes, 403).
  assert.equal((await httpJson("/api/admin/sus/cids/I10", { headers: { Cookie: adminCookie } })).status, 404);
  assert.equal((await httpJson("/api/admin/sus/cids/I10", { headers: med.H })).status, 403);
});
