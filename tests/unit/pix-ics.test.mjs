// Pix EMVCo/CRC16 e convite de agenda ICS (RFC 5545).
import { test } from "node:test";
import assert from "node:assert/strict";
import { generatePixPayload, generatePixQr, verifyPixPayload, detectPixKeyType, makePixTxid, crc16ccitt } from "../../server/pix.mjs";
import { generateAppointmentIcs } from "../../server/ics.mjs";

// 1. Pix EMVCo / CRC16 + ICS
test("Pix EMVCo: gera payload valido, CRC16 confere e QR Code PNG DataURL e gerado", async () => {
  assert.equal(detectPixKeyType("12345678909"), "cpf");
  assert.equal(detectPixKeyType("clinica@pulso.med.br"), "email");
  assert.equal(detectPixKeyType("+5511999998888"), "telefone");
  const txid = makePixTxid("PULSO");
  assert.ok(txid.length >= 8 && txid.length <= 25);

  const pixRes = generatePixPayload({
    key: "clinica@pulso.med.br",
    merchantName: "Clinica Aurora",
    merchantCity: "Sao Paulo",
    amountCents: 15000,
    txid,
    description: "Sinal consulta",
  });
  const payload = typeof pixRes === "string" ? pixRes : pixRes.payload;
  assert.ok(payload.startsWith("000201"));
  assert.ok(payload.toLowerCase().includes("br.gov.bcb.pix"));
  assert.ok(payload.includes("5406150.00"));
  assert.equal(verifyPixPayload(payload), true);

  const tampered = payload.slice(0, -1) + (payload.endsWith("A") ? "B" : "A");
  assert.equal(verifyPixPayload(tampered), false);
  assert.equal(crc16ccitt("123456789"), "29B1");

  const qr = await generatePixQr({
    key: "clinica@pulso.med.br",
    merchantName: "Clinica Aurora",
    merchantCity: "Sao Paulo",
    amountCents: 8000,
    txid,
  });
  assert.ok(qr.qrDataUrl.startsWith("data:image/png;base64,"));
  assert.equal(verifyPixPayload(qr.payload), true);
});

test("ICS RFC 5545: gera evento VCALENDAR valido com resumo e horarios", async () => {
  const ics = generateAppointmentIcs({
    id: "apt_test_1",
    title: "Avaliacao Clinica",
    startsAt: "2026-12-10T14:00:00-03:00",
    endsAt: "2026-12-10T14:45:00-03:00",
    clinicName: "Clinica Aurora",
    clinicAddress: "Av. Paulista, 1000 - Sao Paulo/SP",
    professionalName: "Dra. Marina Lopes",
    patientName: "Carlos Mendes",
    confirmUrl: "http://127.0.0.1:4320/confirmar/abc",
  });
  assert.ok(ics.includes("BEGIN:VCALENDAR"));
  assert.ok(ics.includes("BEGIN:VEVENT"));
  assert.ok(ics.includes("END:VCALENDAR"));
  assert.ok(ics.includes("Avaliacao Clinica"));
});
