// CID-10 odontológico e especialidades do CFO.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CID10_ODONTO, searchCid10Odonto } from "../../src/lib/cid10-odonto.mjs";
import { ESPECIALIDADES_ODONTO, especialidadeOdonto } from "../../server/especialidades-odonto.mjs";

// 2. Catálogos odontológicos estáticos: CID-10 (K00–K14, S02.5, S03.2) e especialidades do CFO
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

test("Especialidades do CFO: lista fechada com clínico geral, ids únicos e valor fora da lista recusado", async () => {
  const ids = ESPECIALIDADES_ODONTO.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length);
  // 23 do Manual do CFO (art. 39) + Cirurgia Estética Orofacial (Res. CFO-SEC-286/2026) + clínico geral.
  assert.equal(ids.length, 25);
  for (const id of ["clinico_geral", "ortodontia", "odontopediatria", "endodontia"]) assert.equal(especialidadeOdonto(id)?.id, id);
  for (const bad of ["cardiologia", "fisioterapia", "geral", "", null, undefined, "ORTODONTIA"]) assert.equal(especialidadeOdonto(bad), null, String(bad));
});
