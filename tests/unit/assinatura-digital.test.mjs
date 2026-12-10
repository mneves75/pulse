// Certificado digital A1 e assinatura de documentos.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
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

test("Bloco 4 SBIS/CFM NGS2: Certificado Digital A1, assinatura criptográfica real, detecção de adulteração e bloqueio por perfil", async () => {
  const H = { "Content-Type": "application/json", Cookie: adminCookie };

  // Helper ASN.1 DER mínimo para gerar X.509 v3 RSA-2048 real em memória para o teste
  function derLen(n) {
    if (n < 128) return Buffer.from([n]);
    const bytes = [];
    let v = n;
    while (v > 0) { bytes.unshift(v & 0xff); v >>= 8; }
    return Buffer.from([0x80 | bytes.length, ...bytes]);
  }
  function derTag(tag, body) {
    const b = Buffer.isBuffer(body) ? body : Buffer.concat(body);
    return Buffer.concat([Buffer.from([tag]), derLen(b.length), b]);
  }
  function derInt(buf) {
    let b = Buffer.isBuffer(buf) ? buf : Buffer.from([buf]);
    while (b.length > 1 && b[0] === 0 && (b[1] & 0x80) === 0) b = b.subarray(1);
    if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
    return derTag(0x02, b);
  }
  function derOid(parts) {
    const out = [parts[0] * 40 + parts[1]];
    for (let i = 2; i < parts.length; i++) {
      let v = parts[i];
      const tmp = [v & 0x7f];
      v >>= 7;
      while (v > 0) { tmp.unshift((v & 0x7f) | 0x80); v >>= 7; }
      out.push(...tmp);
    }
    return derTag(0x06, Buffer.from(out));
  }
  function derName(cn) {
    const atv = derTag(0x30, [derOid([2, 5, 4, 3]), derTag(0x0c, Buffer.from(cn, "utf8"))]);
    return derTag(0x30, [derTag(0x31, [atv])]);
  }
  function derUtcTime(date) {
    const pad = (n) => String(n).padStart(2, "0");
    const s =
      String(date.getUTCFullYear()).slice(-2) +
      pad(date.getUTCMonth() + 1) +
      pad(date.getUTCDate()) +
      pad(date.getUTCHours()) +
      pad(date.getUTCMinutes()) +
      pad(date.getUTCSeconds()) +
      "Z";
    return derTag(0x17, Buffer.from(s, "ascii"));
  }
  function makeSelfSignedX509({ subjectCn, issuerCn }) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const spki = publicKey.export({ type: "spki", format: "der" });
    const sha256WithRsaOid = derTag(0x30, [derOid([1, 2, 840, 113549, 1, 1, 11]), Buffer.from([0x05, 0x00])]);
    const now = new Date();
    const notBefore = new Date(now.getTime() - 3600_000);
    const notAfter = new Date(now.getTime() + 365 * 86400_000);
    const serial = crypto.randomBytes(8);
    serial[0] &= 0x7f;
    if (serial[0] === 0) serial[0] = 1;
    const tbs = derTag(0x30, [
      derTag(0xa0, [derInt(2)]), // v3
      derInt(serial),
      sha256WithRsaOid,
      derName(issuerCn),
      derTag(0x30, [derUtcTime(notBefore), derUtcTime(notAfter)]),
      derName(subjectCn),
      spki,
    ]);
    const sig = crypto.sign("sha256", tbs, privateKey);
    const certDer = derTag(0x30, [tbs, sha256WithRsaOid, derTag(0x03, Buffer.concat([Buffer.from([0]), sig]))]);
    const b64 = certDer.toString("base64").match(/.{1,64}/g).join("\n");
    return {
      certPem: `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`,
      keyPem: privateKey.export({ type: "pkcs8", format: "pem" }),
    };
  }

  const localA1 = makeSelfSignedX509({ subjectCn: "Dra. Teste Pulso:12345678900", issuerCn: "AC Teste Local" });
  const otherKey = makeSelfSignedX509({ subjectCn: "Outro", issuerCn: "AC Teste Local" }).keyPem;

  // 1. Rejeita par certificado/chave incompatível
  const badPair = await httpJson("/api/admin/certificates/mine", {
    method: "POST",
    headers: H,
    body: JSON.stringify({ certPem: localA1.certPem, keyPem: otherKey }),
  });
  assert.equal(badPair.status, 400, "chave incompatível deve retornar 400");
  assert.equal(badPair.json?.code, "CERT_KEY_MISMATCH");

  // 2. Instala certificado A1 local válido
  const inst = await httpJson("/api/admin/certificates/mine", {
    method: "POST",
    headers: H,
    body: JSON.stringify({ label: "e-CPF Teste", certPem: localA1.certPem, keyPem: localA1.keyPem }),
  });
  assert.equal(inst.status, 201, JSON.stringify(inst.json));
  assert.equal(inst.json.certificate.isIcpBrasil, false);
  assert.equal(inst.json.certificate.signatureAlg, "RSA-SHA256");
  assert.equal(inst.json.certificate.keyPem, undefined, "nunca vaza chave privada");

  // 3. Lista certificados do usuário e provedores em nuvem
  const mine = await httpJson("/api/admin/certificates/mine", { headers: H });
  assert.equal(mine.status, 200);
  assert.equal(mine.json.active?.id, inst.json.certificate.id);
  assert.ok(Array.isArray(mine.json.providers) && mine.json.providers.some((p) => p.id === "birdid_cloud"));

  // 4. Cria paciente, evolução e emite receita assinada digitalmente
  const pat = await httpJson("/api/admin/patients", {
    method: "POST",
    headers: H,
    body: JSON.stringify({ name: "Paciente Assinatura A1", phone: "11988887777" }),
  });
  assert.equal(pat.status, 201);
  const pid = pat.json.patient.id;

  const note = await httpJson(`/api/admin/patients/${pid}/notes`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({
      kind: "evolucao",
      subjective: "Cefaleia tensional",
      plan: "Dipirona 500 mg VO",
      status: "signed",
    }),
  });
  assert.equal(note.status, 201);
  const noteId = note.json.note.id;

  const docRes = await httpJson(`/api/admin/patients/${pid}/notes/${noteId}/documents`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ kind: "receita" }),
  });
  assert.equal(docRes.status, 201, JSON.stringify(docRes.json));
  const doc = docRes.json.document;
  assert.equal(doc.cryptoSigned, true);
  assert.equal(doc.cryptoVerified, true);
  assert.equal(doc.signatureScope, "canonical_note_payload");
  assert.equal(doc.pdfSignature, "not_pades");
  assert.equal(doc.icpStatus, "assinado_a1_cadeia_nao_validada");
  assert.equal(doc.signatureAlg, "RSA-SHA256");

  // 5. Verificação pública confirma assinatura criptográfica sem vazar dados do paciente
  const pub = await httpJson(`/api/public/verify-document/${doc.verifyCode}`);
  assert.equal(pub.status, 200);
  assert.equal(pub.json.valid, true);
  assert.equal(pub.json.cryptoSigned, true);
  assert.equal(pub.json.cryptoVerified, true);
  assert.equal(pub.json.signatureScope, "canonical_note_payload");
  assert.equal(pub.json.pdfSignature, "not_pades");
  assert.equal(pub.json.icpStatus, "assinado_a1_cadeia_nao_validada");
  assert.match(pub.json.notice, /cadeia do certificado nao validada/i);
  assert.ok(!JSON.stringify(pub.json).includes("Paciente Assinatura A1"), "LGPD: não vaza nome do paciente");

  // 6. Detecção de adulteração: alterar canonical_payload no banco invalida a verificação pública
  db.prepare("UPDATE clinical_documents SET canonical_payload = canonical_payload || ' ' WHERE verify_code = ?").run(doc.verifyCode);
  const tampered = await httpJson(`/api/public/verify-document/${doc.verifyCode}`);
  assert.equal(tampered.status, 200);
  assert.equal(tampered.json.valid, false, "adulteração deve invalidar verificação");
  assert.equal(tampered.json.cryptoVerified, false, "assinatura deve falhar após adulteração");

  // 7. Nome do emissor pode ser forjado; certificado autoassinado nao prova cadeia ICP-Brasil
  const icpA1 = makeSelfSignedX509({ subjectCn: "Dr. ICP Teste", issuerCn: "AC CFM ICP-Brasil v5" });
  const instIcp = await httpJson("/api/admin/certificates/mine", {
    method: "POST",
    headers: H,
    body: JSON.stringify({ certPem: icpA1.certPem, keyPem: icpA1.keyPem }),
  });
  assert.equal(instIcp.status, 201);
  assert.equal(instIcp.json.certificate.isIcpBrasil, false);

  const docIcp = await httpJson(`/api/admin/patients/${pid}/notes/${noteId}/documents`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ kind: "atestado" }),
  });
  assert.equal(docIcp.status, 201);
  assert.equal(docIcp.json.document.icpStatus, "assinado_a1_cadeia_nao_validada");
  assert.match(docIcp.json.document.notice, /cadeia do certificado nao validada/i);

  // 8. Revogação desativa o certificado mas preserva verificação do documento já assinado
  const rev = await httpJson(`/api/admin/certificates/mine/${instIcp.json.certificate.id}`, {
    method: "DELETE",
    headers: H,
  });
  assert.equal(rev.status, 200);
  const pubAfterRevoke = await httpJson(`/api/public/verify-document/${docIcp.json.document.verifyCode}`);
  assert.equal(pubAfterRevoke.status, 200);
  assert.equal(pubAfterRevoke.json.valid, true);
  assert.equal(pubAfterRevoke.json.cryptoVerified, true);

  // 9. Recepção não acessa /api/admin/certificates/mine (403)
  const recH = { "Content-Type": "application/json", Cookie: adminCookie, "X-Pulso-Ver-Como": "recepcao" };
  const recCert = await httpJson("/api/admin/certificates/mine", { headers: recH });
  assert.equal(recCert.status, 403, "recepção não pode gerenciar certificados digitais");
});
