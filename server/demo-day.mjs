/**
 * Dia de demonstração: quando alguém entra na demo e a clínica demo não tem
 * nada marcado hoje, monta um dia de atendimento com gente em cada etapa
 * (já atendido, na fila, chega mais tarde). Assim a recepção, a auxiliar e o
 * dentista têm o que ver. Só roda na clínica demo, uma vez por dia (os
 * atendimentos do dia demo têm id apt_demo_*).
 */
import { makeId } from "./db.mjs";
import { ensureProblemSchema } from "./problemas.mjs";
import { getSaoPauloTodayDateStr, toSaoPauloIso } from "./routes-public.mjs";
import { DEMO_CLINIC_ID } from "./security.mjs";

// minutos em relação a agora · dentista · paciente · serviço · situação · queixa
const PLAN = [
  [-180, "prof_rafael", "pat_03", "srv_orto_manutencao", "completed", "Manutenção do aparelho"],
  [-25, "prof_rafael", "pat_12", "srv_avaliacao", "waiting", "Dúvidas sobre o aparelho"],
  [60, "prof_rafael", "pat_09", "srv_avaliacao", "confirmed", ""],
  [-120, "prof_marina", "pat_06", "srv_restauracao", "completed", "Restauração do 16"],
  [-20, "prof_marina", "pat_07", "srv_profilaxia", "waiting", "Limpeza e gengiva sangrando"],
  [45, "prof_marina", "pat_01", "srv_clareamento", "confirmed", ""],
  [120, "prof_marina", "pat_08", "srv_avaliacao", "scheduled", ""],
  [-60, "prof_camila", "pat_10", "srv_profilaxia", "completed", "Selantes nos primeiros molares"],
  [-15, "prof_camila", "pat_11", "srv_restauracao", "waiting", "Restauração do 75"],
  [90, "prof_camila", "pat_13", "srv_avaliacao", "scheduled", ""],
  [-10, "prof_bruno", "pat_02", "srv_restauracao", "waiting", "Restauração definitiva do 36"],
];

// Problemas com histórico para o dentista ver pendente x resolvido.
const DEMO_PROBLEMS = [
  ["pat_02", "K04.1", "Necrose da polpa (36)", "pendente", -7, null, "Dr. Bruno Alencar"],
  ["pat_02", "K05.1", "Gengivite crônica", "resolvido", -200, -150, "Dra. Marina Lopes"],
  ["pat_06", "K02.1", "Cáries da dentina (16 e 26)", "pendente", -5, null, "Dra. Marina Lopes"],
  ["pat_07", "K05.1", "Gengivite crônica", "pendente", -212, null, "Dra. Marina Lopes"],
  ["pat_11", "K02.1", "Cárie em dentina no 75", "pendente", -6, null, "Dra. Camila Duarte"],
  ["pat_03", "K07.2", "Má oclusão classe II", "pendente", -62, null, "Dr. Rafael Nogueira"],
];

function ensureDemoProblems(db, now) {
  ensureProblemSchema(db);
  const day = (d) => new Date(now.getTime() + d * 86400000).toISOString();
  const has = db.prepare("SELECT 1 FROM patient_problems WHERE clinic_id = ? AND patient_id = ? LIMIT 1");
  const ins = db.prepare(
    `INSERT INTO patient_problems (id, clinic_id, patient_id, cid_code, label, status, history_json, opened_at, resolved_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const seen = new Set();
  for (const [pat, cid, label, status, opened, resolved, by] of DEMO_PROBLEMS) {
    if (!seen.has(pat) && has.get(DEMO_CLINIC_ID, pat)) seen.add(`skip:${pat}`);
    seen.add(pat);
    if (seen.has(`skip:${pat}`)) continue;
    if (!db.prepare("SELECT 1 FROM patients WHERE id = ? AND clinic_id = ?").get(pat, DEMO_CLINIC_ID)) continue;
    const history = [{ at: day(opened), by, action: "aberto", note: "Registrado na evolução" }];
    if (status === "resolvido") {
      history.push({ at: day(Math.round((opened + resolved) / 2)), by, action: "nota", note: "Melhorando com o tratamento" });
      history.push({ at: day(resolved), by, action: "resolvido", note: "" });
    }
    ins.run(makeId("prb"), DEMO_CLINIC_ID, pat, cid, label, status, JSON.stringify(history), day(opened), status === "resolvido" ? day(resolved) : null, day(resolved ?? opened));
  }
}

export function ensureDemoDay(db, now = new Date()) {
  if (!db.prepare("SELECT 1 FROM clinics WHERE id = ?").get(DEMO_CLINIC_ID)) return 0;
  try {
    ensureDemoProblems(db, now);
  } catch {
    /* extra da demo */
  }
  const today = getSaoPauloTodayDateStr(now);
  const has = db
    .prepare("SELECT COUNT(*) AS n FROM appointments WHERE clinic_id = ? AND id LIKE 'apt_demo_%' AND substr(starts_at, 1, 10) = ?")
    .get(DEMO_CLINIC_ID, today).n;
  if (has > 0) return 0;

  const services = new Map(db.prepare("SELECT * FROM services WHERE clinic_id = ? AND active = 1").all(DEMO_CLINIC_ID).map((s) => [s.id, s]));
  const profs = new Set(db.prepare("SELECT id FROM professionals WHERE clinic_id = ?").all(DEMO_CLINIC_ID).map((p) => p.id));
  const patients = new Set(db.prepare("SELECT id FROM patients WHERE clinic_id = ?").all(DEMO_CLINIC_ID).map((p) => p.id));

  // Começa no início do dia se for muito cedo: o dia demo fica dentro de hoje.
  const startOfDay = new Date(`${today}T06:30:00-03:00`).getTime();
  const endOfDay = new Date(`${today}T20:30:00-03:00`).getTime();
  // Hora real: o que já passou fica concluído, quem está na fila chegou agora. Nada antes das 6h30.
  const base = Math.min(now.getTime(), endOfDay - 120 * 60000);

  const insert = db.prepare(`
    INSERT INTO appointments (id, clinic_id, patient_id, professional_id, service_id, kind, title, starts_at, ends_at, duration_min,
      status, price_cents, deposit_cents, deposit_status, deposit_paid_at, confirmed_at, checked_in_at, started_at, finished_at,
      chief_complaint, channel, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'consultation', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'site', ?, ?)
  `);
  let n = 0;
  for (const [offset, profId, patId, svcId, status, complaint] of PLAN) {
    const svc = services.get(svcId);
    if (!svc || !profs.has(profId) || !patients.has(patId)) continue;
    const start = new Date(base + offset * 60000);
    if (start.getTime() < startOfDay) continue;
    start.setSeconds(0, 0);
    start.setMinutes(Math.round(start.getMinutes() / 5) * 5);
    const end = new Date(start.getTime() + svc.duration_min * 60000);
    const iso = (d) => d.toISOString();
    const arrived = status === "completed" || status === "waiting" ? iso(new Date(start.getTime() - 8 * 60000)) : null;
    const paid = svc.deposit_cents > 0 && status !== "scheduled";
    insert.run(
      makeId("apt_demo"),
      DEMO_CLINIC_ID,
      patId,
      profId,
      svc.id,
      svc.name,
      toSaoPauloIso(start),
      toSaoPauloIso(end),
      svc.duration_min,
      status,
      svc.price_cents,
      svc.deposit_cents,
      paid ? "paid" : svc.deposit_cents > 0 ? "pending" : "waived",
      paid ? iso(new Date(start.getTime() - 86400000)) : null,
      status === "scheduled" ? null : iso(new Date(start.getTime() - 86400000)),
      arrived,
      status === "completed" ? iso(start) : null,
      status === "completed" ? iso(end) : null,
      complaint,
      iso(now),
      iso(now),
    );
    n += 1;
  }
  return n;
}
