// Recepção: Pix da consulta, dinheiro e caixa do dia.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { bootApp } from "./helpers/app.mjs";

const ctx = await bootApp();
const { db, httpJson } = ctx;
after(() => ctx.close());


test("Recepção recebe: gera Pix da consulta (QR + copia e cola), confirma, recebe em dinheiro e fecha o caixa do dia", async () => {
  const entrar = async (as) => {
    const r = await httpJson("/api/auth/demo-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ as }) });
    return { "Content-Type": "application/json", Cookie: (r.headers.get("set-cookie") || "").split(";")[0] };
  };
  const rec = await entrar("recepcao");
  const enf = await entrar("enfermagem");
  db.prepare("UPDATE clinics SET pix_key = COALESCE(NULLIF(pix_key, ''), 'financeiro@sorriso.test') WHERE id = 'cli_sorriso'").run();
  const fila = await httpJson("/api/admin/fila", { headers: rec });
  const [a, b] = fila.json.items.filter((i) => i.patient && i.priceCents > 0 && (i.paidCents || 0) < i.priceCents);
  assert.ok(a && b, "precisa de dois atendimentos com valor em aberto");
  assert.equal(typeof a.paidCents, "number");
  const antes = (await httpJson("/api/admin/caixa/hoje", { headers: rec })).json.totalCents;

  // Pix: QR + copia e cola; gerar de novo com o mesmo valor reaproveita a mesma cobrança.
  const pix = await httpJson(`/api/admin/fila/${a.id}/pix`, { method: "POST", headers: rec, body: JSON.stringify({ amountCents: 15000 }) });
  assert.equal(pix.status, 201, JSON.stringify(pix.json));
  assert.ok(pix.json.pix.payload.startsWith("000201"));
  assert.ok(pix.json.pix.qrDataUrl.startsWith("data:image/png"));
  const pix2 = await httpJson(`/api/admin/fila/${a.id}/pix`, { method: "POST", headers: rec, body: JSON.stringify({ amountCents: 15000 }) });
  assert.equal(pix2.json.transactionId, pix.json.transactionId);
  const pend = db.prepare("SELECT status, method, amount_cents FROM transactions WHERE id = ?").get(pix.json.transactionId);
  assert.equal(pend.status, "pending");
  // Caiu: confirma a mesma cobrança, sem lançar outra.
  const ok = await httpJson(`/api/admin/fila/${a.id}/pagamento`, { method: "POST", headers: rec, body: JSON.stringify({ method: "pix", transactionId: pix.json.transactionId }) });
  assert.equal(ok.status, 201, JSON.stringify(ok.json));
  assert.equal(ok.json.transactionId, pix.json.transactionId);
  assert.equal(db.prepare("SELECT status FROM transactions WHERE id = ?").get(pix.json.transactionId).status, "paid");

  // Gerou Pix mas o paciente pagou em dinheiro: o Pix pendente é cancelado.
  const pixB = await httpJson(`/api/admin/fila/${b.id}/pix`, { method: "POST", headers: rec, body: JSON.stringify({ amountCents: 9000 }) });
  const din = await httpJson(`/api/admin/fila/${b.id}/pagamento`, { method: "POST", headers: rec, body: JSON.stringify({ method: "dinheiro", amountCents: 9000 }) });
  assert.equal(din.status, 201);
  assert.equal(db.prepare("SELECT status FROM transactions WHERE id = ?").get(pixB.json.transactionId).status, "cancelled");

  // Caixa do dia: entrou 150 no Pix e 90 em dinheiro; a fila mostra o que já foi pago.
  const cx = await httpJson("/api/admin/caixa/hoje", { headers: rec });
  assert.equal(cx.status, 200);
  assert.equal(cx.json.totalCents - antes, 24000);
  assert.ok(cx.json.porForma.dinheiro >= 9000);
  const depois = (await httpJson("/api/admin/fila", { headers: rec })).json.items.find((i) => i.id === b.id);
  assert.equal(depois.paidCents - (b.paidCents || 0), 9000);

  // Enfermagem não mexe no caixa; valor inválido é recusado.
  assert.equal((await httpJson("/api/admin/caixa/hoje", { headers: enf })).status, 403);
  assert.equal((await httpJson(`/api/admin/fila/${a.id}/pix`, { method: "POST", headers: enf, body: JSON.stringify({ amountCents: 1000 }) })).status, 403);
  assert.equal((await httpJson(`/api/admin/fila/${a.id}/pix`, { method: "POST", headers: rec, body: JSON.stringify({ amountCents: 50 }) })).status, 400);
});
