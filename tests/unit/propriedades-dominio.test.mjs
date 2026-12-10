// Testes baseados em propriedades (fast-check) e invariantes de dominio + regressoes de seguranca.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { openDatabase, makeId } from "../../server/db.mjs";
import { reaisToCents } from "../../src/lib/money.ts";
import { splitInstallments } from "../../server/routes-gestao.mjs";

function formatCurrency(cents) {
  return (Number(cents || 0) / 100).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}
import { crc16ccitt, detectPixKeyType, generatePixPayload, generatePixQr, verifyPixPayload } from "../../server/pix.mjs";
import { generateAppointmentIcs } from "../../server/ics.mjs";
import { computeAvailableSlots, isProfessionalSlotFree } from "../../server/routes-public.mjs";
import { bootApp, entrarComoDemo } from "./helpers/app.mjs";

test("Propriedade (fast-check): reaisToCents, formatCurrency e splitInstallments nunca geram float e preservam soma exata", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 40 }), (raw) => {
      const c = reaisToCents(raw);
      assert.ok(Number.isInteger(c), `Nao inteiro: ${c} para "${raw}"`);
      assert.ok(c >= 0, `Negativo: ${c}`);
    }),
    { numRuns: 300 },
  );

  fc.assert(
    fc.property(fc.integer({ min: 0, max: 100_000_000 }), (cents) => {
      const brl = formatCurrency(cents);
      assert.equal(reaisToCents(brl), cents, `Round-trip falhou para ${cents} -> "${brl}"`);
      const dec = (cents / 100).toFixed(2).replace(".", ",");
      assert.equal(reaisToCents(dec), cents);
    }),
    { numRuns: 300 },
  );

  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 100_000_000 }),
      fc.integer({ min: 1, max: 48 }),
      (totalCents, count) => {
        const parts = splitInstallments(totalCents, count);
        assert.equal(parts.length, count);
        let sum = 0;
        for (const p of parts) {
          assert.ok(Number.isInteger(p) && p >= 0);
          sum += p;
        }
        assert.equal(sum, totalCents, `Soma ${sum} != total ${totalCents}`);
        if (totalCents >= count) {
          assert.ok(parts.every((p) => p >= 1));
        }
      },
    ),
    { numRuns: 300 },
  );
});

test("Propriedade (fast-check): Pix EMVCo gera payload valido, QR PNG, detecta tipo e CRC16 barra adulteracao", async () => {
  assert.equal(detectPixKeyType("12345678909"), "cpf");
  assert.equal(detectPixKeyType("clinica@pulso.med.br"), "email");
  assert.equal(detectPixKeyType("+5511999998888"), "telefone");
  const qr = await generatePixQr({
    key: "clinica@pulso.med.br",
    merchantName: "Clinica Sorriso Demo",
    merchantCity: "Brasilia",
    amountCents: 8000,
    txid: "PULSOE2E01",
  });
  assert.ok(qr.qrDataUrl.startsWith("data:image/png;base64,"));
  assert.equal(verifyPixPayload(qr.payload), true);
  const digits = (n) => fc.stringMatching(new RegExp(`^\\d{${n}}$`));
  const keyArb = fc.oneof(
    fc.record({ key: digits(11), keyType: fc.constant("cpf") }),
    fc.record({ key: digits(14), keyType: fc.constant("cnpj") }),
    fc.record({
      key: fc.tuple(fc.stringMatching(/^[a-z0-9]{3,10}$/), fc.stringMatching(/^[a-z0-9]{3,8}$/)).map(([u, d]) => `${u}@${d}.br`),
      keyType: fc.constant("email"),
    }),
    fc.record({ key: digits(11).map((d) => `+55${d}`), keyType: fc.constant("telefone") }),
    fc.record({ key: fc.uuid(), keyType: fc.constant("aleatoria") }),
  );

  fc.assert(
    fc.property(
      keyArb,
      fc.string({ minLength: 1, maxLength: 40 }),
      fc.string({ minLength: 1, maxLength: 30 }),
      fc.integer({ min: 0, max: 10_000_000 }),
      fc.stringMatching(/^[A-Za-z0-9]{4,25}$/),
      fc.string({ maxLength: 60 }),
      (k, merchantName, merchantCity, amountCents, txid, description) => {
        const res = generatePixPayload({
          key: k.key,
          keyType: k.keyType,
          merchantName,
          merchantCity,
          amountCents,
          txid,
          description,
        });
        assert.equal(verifyPixPayload(res.payload), true);
        assert.ok(res.payload.startsWith("000201"));
        assert.ok(res.payload.includes("br.gov.bcb.pix"));
        assert.equal(res.amountCents, amountCents);
        if (amountCents > 0) {
          const valStr = (amountCents / 100).toFixed(2);
          const tag54 = `54${String(valStr.length).padStart(2, "0")}${valStr}`;
          assert.ok(res.payload.includes(tag54), `Campo 54 ${tag54} ausente em ${res.payload}`);
        }
        // Adulterar qualquer caractere do payload (fora trocar CRC por mesmo valor) invalida CRC16
        const idx = Math.floor(res.payload.length / 2);
        const orig = res.payload[idx];
        const alt = orig === "A" ? "B" : "A";
        const tampered = res.payload.slice(0, idx) + alt + res.payload.slice(idx + 1);
        assert.equal(verifyPixPayload(tampered), false);
        // Confere calculo direto do CRC16 no sufixo 6304
        const crcTag = res.payload.lastIndexOf("6304");
        assert.equal(crc16ccitt(res.payload.slice(0, crcTag + 4)), res.payload.slice(-4));
      },
    ),
    { numRuns: 150 },
  );
});

test("Propriedade (fast-check): ICS RFC 5545 dobra linhas <= 75 octetos UTF-8 e preserva escaping", () => {
  fc.assert(
    fc.property(
      fc.string({ minLength: 1, maxLength: 160 }),
      fc.string({ maxLength: 300 }),
      fc.string({ maxLength: 160 }),
      fc.integer({ min: 0, max: 365 }),
      fc.integer({ min: 15, max: 180 }),
      (title, description, location, dayOffset, durationMin) => {
        const startMs = Date.UTC(2027, 0, 1, 12, 0, 0) + dayOffset * 86_400_000;
        const endMs = startMs + durationMin * 60_000;
        const ics = generateAppointmentIcs({
          uid: `apt-${dayOffset}@pulso.test`,
          title,
          description,
          location,
          startsAt: new Date(startMs).toISOString(),
          endsAt: new Date(endMs).toISOString(),
          organizerName: "Clinica; Teste, Ltda\\SA",
          organizerEmail: "agenda@pulso.test",
        });

        assert.ok(ics.endsWith("\r\n"));
        assert.ok(ics.includes("BEGIN:VCALENDAR\r\n"));
        assert.ok(ics.includes("BEGIN:VEVENT\r\n"));
        assert.ok(ics.includes("END:VEVENT\r\n"));
        assert.ok(ics.includes("END:VCALENDAR\r\n"));

        const lines = ics.slice(0, -2).split("\r\n");
        for (const line of lines) {
          const octets = Buffer.byteLength(line, "utf8");
          assert.ok(octets <= 75, `Linha excedeu 75 octetos (${octets}): ${line}`);
        }
        // Desdobramento RFC 5545: linhas logicas preservam escaping de ; e , (sem quebra literal de linha)
        const unfolded = ics.replace(/\r\n /g, "");
        const logicalLines = unfolded.slice(0, -2).split("\r\n");
        const orgLine = logicalLines.find((l) => l.startsWith("ORGANIZER"));
        assert.ok(orgLine && orgLine.includes("\\;") && orgLine.includes("\\,") && orgLine.includes("\\\\"));
      },
    ),
    { numRuns: 150 },
  );
});

test("Propriedade (fast-check): geracao de slots nao sobrepoe consultas ativas/almoco e respeita expediente", () => {
  const db = openDatabase(":memory:");
  try {
    const clinicId = "cli_prop_slots";
    const profId = "prof_prop_slots";
    const nowIso = new Date().toISOString();
    const opening = {
      "1": { enabled: true, start: "08:00", end: "18:00", lunchStart: "12:00", lunchEnd: "13:00" },
      "2": { enabled: true, start: "08:00", end: "18:00", lunchStart: "12:00", lunchEnd: "13:00" },
      "3": { enabled: true, start: "08:00", end: "18:00", lunchStart: "12:00", lunchEnd: "13:00" },
      "4": { enabled: true, start: "08:00", end: "18:00", lunchStart: "12:00", lunchEnd: "13:00" },
      "5": { enabled: true, start: "08:00", end: "18:00", lunchStart: "12:00", lunchEnd: "13:00" },
    };
    db.prepare(
      "INSERT INTO clinics (id, slug, name, specialty, opening_hours_json, created_at, updated_at) VALUES (?, 'prop-slots', 'Prop', 'Odonto', ?, ?, ?)",
    ).run(clinicId, JSON.stringify(opening), nowIso, nowIso);
    db.prepare(
      "INSERT INTO professionals (id, clinic_id, name, role, slot_interval_min, schedule_json, active, created_at) VALUES (?, ?, 'Dra. Prop', 'Dentista', 30, ?, 1, ?)",
    ).run(profId, clinicId, JSON.stringify(opening), nowIso);

    const clinic = db.prepare("SELECT * FROM clinics WHERE id = ?").get(clinicId);
    const prof = db.prepare("SELECT * FROM professionals WHERE id = ?").get(profId);
    // Segunda-feira fixa no futuro (2030-01-07) e "agora" bem antes
    const targetDate = "2030-01-07";
    const fakeNow = new Date("2030-01-06T08:00:00-03:00");

    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            startMin: fc.integer({ min: 8 * 60, max: 17 * 60 }).map((m) => m - (m % 15)),
            dur: fc.constantFrom(15, 30, 45, 60),
            status: fc.constantFrom("scheduled", "confirmed", "waiting", "blocked", "cancelled", "no_show"),
          }),
          { maxLength: 10 },
        ),
        fc.constantFrom(15, 30, 45, 60),
        (appts, slotDuration) => {
          db.prepare("DELETE FROM appointments WHERE clinic_id = ?").run(clinicId);
          const activeIntervals = [];
          const ins = db.prepare(`
            INSERT INTO appointments (id, clinic_id, professional_id, kind, title, starts_at, ends_at, duration_min, status, created_at, updated_at)
            VALUES (?, ?, ?, 'consultation', 'Teste', ?, ?, ?, ?, ?, ?)
          `);
          const toSp = (min) => {
            const hh = String(Math.floor(min / 60)).padStart(2, "0");
            const mm = String(min % 60).padStart(2, "0");
            return `${targetDate}T${hh}:${mm}:00-03:00`;
          };
          for (const a of appts) {
            const sIso = toSp(a.startMin);
            const eIso = toSp(a.startMin + a.dur);
            ins.run(makeId("apt"), clinicId, profId, sIso, eIso, a.dur, a.status, nowIso, nowIso);
            if (!["cancelled", "no_show"].includes(a.status)) {
              activeIntervals.push([new Date(sIso).getTime(), new Date(eIso).getTime()]);
            }
          }

          const out = computeAvailableSlots(db, clinic, {
            date: targetDate,
            days: 1,
            durationMin: slotDuration,
            professionalId: profId,
            now: fakeNow,
          });

          const lunchStart = new Date(`${targetDate}T12:00:00-03:00`).getTime();
          const lunchEnd = new Date(`${targetDate}T13:00:00-03:00`).getTime();
          const openStart = new Date(`${targetDate}T08:00:00-03:00`).getTime();
          const openEnd = new Date(`${targetDate}T18:00:00-03:00`).getTime();

          for (const slot of out.slots) {
            const sMs = new Date(slot.startsAt).getTime();
            const eMs = new Date(slot.endsAt).getTime();
            assert.ok(sMs >= openStart && eMs <= openEnd, `Slot fora do expediente: ${slot.startsAt}..${slot.endsAt}`);
            assert.ok(!(sMs < lunchEnd && eMs > lunchStart), `Slot sobrepoe almoco: ${slot.startsAt}`);
            for (const [bS, bE] of activeIntervals) {
              assert.ok(!(sMs < bE && eMs > bS), `Slot ${slot.startsAt}..${slot.endsAt} sobrepoe intervalo ativo`);
            }
            const check = isProfessionalSlotFree(db, clinic, prof, slot.startsAt, slotDuration, { now: fakeNow });
            assert.equal(check.ok, true, `isProfessionalSlotFree rejeitou slot livre: ${check.reason}`);
          }
        },
      ),
      { numRuns: 100 },
    );
  } finally {
    db.close();
  }
});

// Regressoes das correcoes de seguranca (05/12 e 09/12): triagem/ics expiram N dias apos a consulta,
// nascimento/CPF/nome nao sao sobrescritos no agendamento publico e PULSO_PUBLIC_URL vence Host.
const ctx = await bootApp();
const { db, httpJson } = ctx;
after(() => ctx.close());

test("Regressao seguranca (05/12 e 09/12): nascimento preservado no book, triagem/ICS expiram apos N dias e PULSO_PUBLIC_URL vence Host", async () => {
  const { clinicA } = await entrarComoDemo(ctx);
  const pac = db.prepare("SELECT id, phone FROM patients WHERE clinic_id = ? AND phone != '' LIMIT 1").get(clinicA.id);
  db.prepare("UPDATE patients SET name = 'Carlos Real', birth_date = '1990-05-15', cpf = '222.333.444-55', email = 'carlos@real.test' WHERE id = ?").run(pac.id);

  const pub = await httpJson(`/api/public/clinic/${clinicA.slug}`);
  const svc = pub.json.services[0];
  const prof = pub.json.professionals[0];
  const slots = await httpJson(`/api/public/clinic/${clinicA.slug}/slots?serviceId=${svc.id}&professionalId=${prof.id}&days=21`);
  const freeSlot = slots.json.slots.find((s) => s.available !== false);

  const prevPubUrl = process.env.PULSO_PUBLIC_URL;
  process.env.PULSO_PUBLIC_URL = "https://clinica.segura.test";
  try {
    const book = await httpJson(`/api/public/clinic/${clinicA.slug}/book`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Host: "evil.attacker.test", "X-Forwarded-Host": "evil.attacker.test" },
      body: JSON.stringify({
        serviceId: svc.id,
        professionalId: prof.id,
        startsAt: freeSlot.startsAt,
        patientName: "Atacante",
        patientPhone: pac.phone,
        patientEmail: "atacante@evil.test",
        cpf: "999.888.777-66",
        birthDate: "2000-01-01",
      }),
    });
    assert.equal(book.status, 201);
    const updatedPat = db.prepare("SELECT name, birth_date, cpf, email FROM patients WHERE id = ?").get(pac.id);
    assert.deepEqual(
      { ...updatedPat },
      { name: "Carlos Real", birth_date: "1990-05-15", cpf: "222.333.444-55", email: "carlos@real.test" },
    );

    const { confirmToken, triageToken, id: aptId } = book.json.appointment;
    const bookedApt = db.prepare("SELECT patient_id FROM appointments WHERE id = ?").get(aptId);
    assert.notEqual(bookedApt.patient_id, pac.id, "reserva pública cria cadastro isolado sem reutilizar ficha por telefone");
    const cfm = await httpJson(`/api/public/confirm/${confirmToken}`);
    assert.equal(cfm.status, 200);
    assert.ok(!JSON.stringify(cfm.json).includes("Carlos Real"));
    const icsValid = await httpJson(`/api/public/appointment/${confirmToken}/ics`, {
      headers: { Host: "evil.attacker.test", "X-Forwarded-Host": "evil.attacker.test" },
    });
    assert.equal(icsValid.status, 200);
    assert.ok(icsValid.text.includes("clinica.segura.test"));
    assert.ok(!icsValid.text.includes("evil.attacker.test"));

    // Simula consulta antiga (> PULSO_PUBLIC_LINK_DAYS dias atras) -> triagem e ICS expiram (404)
    const oldStart = new Date(Date.now() - 10 * 86_400_000).toISOString();
    db.prepare("UPDATE appointments SET starts_at = ? WHERE id = ?").run(oldStart, aptId);
    assert.equal((await httpJson(`/api/public/triage/${triageToken}`)).status, 404);
    assert.equal((await httpJson(`/api/public/triage/${triageToken}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chiefComplaint: "Teste", consentLgpd: true }) })).status, 404);
    assert.equal((await httpJson(`/api/public/appointment/${confirmToken}/ics`)).status, 404);
  } finally {
    if (prevPubUrl === undefined) delete process.env.PULSO_PUBLIC_URL;
    else process.env.PULSO_PUBLIC_URL = prevPubUrl;
  }
});
