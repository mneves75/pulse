// Catálogo odontológico: CID-10 (K00–K14, S02.5, S03.2).
// (Especialidades do CFO tem complexidade cognitiva cccc=2 sem regex e é coberta nos fluxos de serviços/equipe.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { CID10_ODONTO, searchCid10Odonto } from "../../src/lib/cid10-odonto.mjs";

// Regra de escopo: somente K00–K14, S02.5 e S03.2 entram no catálogo odontológico.
test("CID-10 odontológico: só K00–K14, S02.5 e S03.2, busca por código com ou sem ponto e por palavra sem acento", async () => {
  const codes = CID10_ODONTO.map(([code]) => code);
  assert.ok(codes.every((c) => /^K(0\d|1[0-4])(\.\d)?$/.test(c) || c === "S02.5" || c === "S03.2"), "fora do recorte odontológico");
  assert.equal(new Set(codes).size, codes.length, "código repetido");
  for (const c of ["K00", "K02.1", "K04.1", "K07.2", "K14", "S02.5", "S03.2"]) assert.ok(codes.includes(c), `faltou ${c}`);
  assert.ok(CID10_ODONTO.every(([, label]) => label.trim().length > 2));
  assert.equal(searchCid10Odonto("k021")[0].code, "K02.1");
  assert.equal(searchCid10Odonto("K02.1")[0].code, "K02.1");
  assert.ok(searchCid10Odonto("carie dentina").some((r) => r.code === "K02.1"), "busca sem acento");
  assert.ok(searchCid10Odonto("luxação").some((r) => r.code === "S03.2"));
  assert.ok(searchCid10Odonto("dente", 3).length <= 3, "respeita o limite");
  assert.deepEqual(searchCid10Odonto("   "), []);
  assert.deepEqual(searchCid10Odonto("hipertensão"), [], "CID médico não entra");
});
