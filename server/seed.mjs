import { fileURLToPath } from "node:url";
import { getDb, hashPassword, hashSecret, openDatabase } from "./db.mjs";
import { DEMO_CLINIC_ID, DEMO_EMAIL, demoPassword } from "./security.mjs";
import { generatePixPayload } from "./pix.mjs";
import { ensureGestaoSchema } from "./routes-gestao.mjs";

/*
 * Clínica de exemplo: "Clínica Sorriso Demo". Tudo aqui é inventado: nomes, telefones
 * (DDD 61, faixa 9000-0xxx), e-mails em .example, endereço "Rua Exemplo" e registros
 * no CRO. Serve para a demonstração e para os testes, nunca para dado real.
 */

const C = DEMO_CLINIC_ID;

const DEFAULT_HOURS = {
  0: { enabled: false, start: "08:00", end: "12:00", lunchStart: "", lunchEnd: "" },
  1: { enabled: true, start: "08:00", end: "19:00", lunchStart: "12:00", lunchEnd: "13:00" },
  2: { enabled: true, start: "08:00", end: "19:00", lunchStart: "12:00", lunchEnd: "13:00" },
  3: { enabled: true, start: "08:00", end: "19:00", lunchStart: "12:00", lunchEnd: "13:00" },
  4: { enabled: true, start: "08:00", end: "19:00", lunchStart: "12:00", lunchEnd: "13:00" },
  5: { enabled: true, start: "08:00", end: "18:00", lunchStart: "12:00", lunchEnd: "13:00" },
  6: { enabled: true, start: "08:00", end: "13:00", lunchStart: "", lunchEnd: "" },
};

function getSaoPauloDateParts(baseDate = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const [y, m, d] = fmt.format(baseDate).split("-").map(Number);
  return { y, m, d };
}

function makeDateOffset(daysOffset, hh = 9, mm = 0, baseDate = new Date()) {
  const { y, m, d } = getSaoPauloDateParts(baseDate);
  const dt = new Date(Date.UTC(y, m - 1, d + daysOffset, 12, 0, 0));
  const yy = dt.getUTCFullYear();
  const mo = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const da = String(dt.getUTCDate()).padStart(2, "0");
  const H = String(hh).padStart(2, "0");
  const M = String(mm).padStart(2, "0");
  return `${yy}-${mo}-${da}T${H}:${M}:00-03:00`;
}

function makeDateOnly(daysOffset, baseDate = new Date()) {
  return makeDateOffset(daysOffset, 12, 0, baseDate).slice(0, 10);
}

function addMinutesIso(isoStr, minutes) {
  const d = new Date(isoStr);
  const end = new Date(d.getTime() + minutes * 60_000);
  const localMs = end.getTime() - 3 * 3600_000;
  const ld = new Date(localMs);
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${ld.getUTCFullYear()}-${pad(ld.getUTCMonth() + 1)}-${pad(ld.getUTCDate())}` +
    `T${pad(ld.getUTCHours())}:${pad(ld.getUTCMinutes())}:00-03:00`
  );
}

/** AAAA-MM-DD + n meses, preso ao último dia do mês (mesma regra das parcelas de contrato). */
function addMonths(dateStr, n) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const base = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0)).getUTCDate();
  base.setUTCDate(Math.min(d, last));
  return base.toISOString().slice(0, 10);
}

function buildPix(clinic, amountCents, txid, description) {
  if (!amountCents || amountCents <= 0) {
    return { txid: "", payload: "" };
  }
  const res = generatePixPayload({
    key: clinic.pix_key,
    keyType: clinic.pix_key_type,
    merchantName: clinic.pix_merchant_name,
    merchantCity: clinic.pix_merchant_city,
    amountCents,
    txid,
    description,
  });
  return { txid: res.txid, payload: res.payload };
}

const PROFS = ["prof_marina", "prof_rafael", "prof_camila", "prof_bruno"];

/**
 * Histórico de 12 meses da clínica de exemplo: atendimentos e despesas fixas, crescendo
 * devagar mês a mês, para o Financeiro ter gráfico de verdade. Só roda se a clínica
 * existe e ainda não tem esse histórico.
 */
export function seedHistoricoFinanceiro(db, now = new Date()) {
  if (!db.prepare("SELECT 1 FROM clinics WHERE id = ?").get(C)) return 0;
  if (db.prepare("SELECT 1 FROM transactions WHERE id LIKE 'tx_hist_%' LIMIT 1").get()) return 0;
  let seed = 42;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const pats = db.prepare("SELECT id, name FROM patients WHERE clinic_id = ?").all(C);
  const servicos = [
    ["Avaliação odontológica", 15000],
    ["Profilaxia e flúor", 25000],
    ["Profilaxia e flúor", 25000],
    ["Restauração em resina", 28000],
    ["Restauração em resina", 28000],
    ["Manutenção ortodôntica mensal", 20000],
    ["Manutenção ortodôntica mensal", 20000],
    ["Tratamento de canal", 120000],
    ["Extração simples", 30000],
    ["Clareamento em consultório", 90000],
  ];
  const metodos = ["pix", "pix", "pix", "pix", "cartao_credito", "cartao_credito", "cartao_debito", "dinheiro"];
  const { y, m, d } = getSaoPauloDateParts(now);
  const ins = db.prepare(`
    INSERT INTO transactions (id, clinic_id, patient_id, professional_id, type, category, description, amount_cents, method, status, due_date, paid_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'paid', ?, ?, ?)
  `);
  let n = 0;
  const pad = (x) => String(x).padStart(2, "0");
  for (let k = 11; k >= 0; k -= 1) {
    const dt = new Date(Date.UTC(y, m - 1 - k, 1));
    const yy = dt.getUTCFullYear();
    const mm = pad(dt.getUTCMonth() + 1);
    const ultimoDia = k === 0 ? d - 1 : 28;
    if (ultimoDia < 1) continue;
    const quando = (dia, h = 10) => `${yy}-${mm}-${pad(dia)}T${pad(h)}:${pad(Math.floor(rnd() * 60))}:00-03:00`;
    // Receitas: o volume sobe uns 4% ao mês, com um mês fraco (férias) no meio do ano.
    const volume = Math.round((34 + (11 - k) * 1.6) * (k === 6 ? 0.8 : 1) * (ultimoDia / 28));
    for (let i = 0; i < volume; i += 1) {
      const [nome, preco] = pick(servicos);
      const p = pick(pats);
      const dia = 1 + Math.floor(rnd() * ultimoDia);
      const at = quando(dia, 8 + Math.floor(rnd() * 10));
      n += 1;
      ins.run(`tx_hist_${yy}${mm}_${i}`, C, p.id, pick(PROFS), "income", "consulta", `${nome} (${p.name})`, preco, pick(metodos), at.slice(0, 10), at, at);
    }
    if (k === 0) continue;
    const desp = [
      ["aluguel", "Aluguel e condomínio", 650000, "transferencia", 5],
      ["insumos", "Materiais odontológicos e esterilização", 150000 + Math.round(rnd() * 60000), "pix", 12],
      ["laboratorio", "Laboratório de prótese e ortodontia", 60000 + Math.round(rnd() * 50000), "pix", 18],
      ["folha", "Folha da recepção e auxiliares", 520000, "transferencia", 25],
      ["software", "Sistemas, internet e telefone", 42000, "cartao_credito", 10],
    ];
    if (k % 2 === 0) desp.push(["marketing", "Anúncios no Instagram", 50000 + Math.round(rnd() * 30000), "cartao_credito", 15]);
    desp.forEach(([cat, desc, valor, met, dia], i) => {
      const at = quando(dia, 9);
      n += 1;
      ins.run(`tx_hist_${yy}${mm}_d${i}`, C, null, null, "expense", cat, desc, valor, met, at.slice(0, 10), at, at);
    });
  }
  return n;
}

const CLINIC = {
  id: C,
  slug: "clinica-sorriso-demo",
  name: "Clínica Sorriso Demo",
  specialty: "Odontologia para a família · Odontopediatria e Ortodontia",
  tagline: "Dentista para crianças, adolescentes e adultos, com horário marcado.",
  hero_headline: "Consulta odontológica com horário certo para toda a família.",
  hero_subheadline:
    "Escolha o dentista e o horário pelo site, receba a confirmação no WhatsApp e chegue com a ficha preenchida.",
  palette: "esmeralda",
  primary_color: "#0f766e",
  phone: "(61) 3000-0000",
  whatsapp: "5561900000000",
  email: "contato@sorriso-demo.example",
  address: "Rua Exemplo, 100 · Sala 1",
  city: "Brasília",
  state: "DF",
  maps_url: "",
  google_rating: 0,
  google_reviews_count: 0,
  pix_key: "contato@sorriso-demo.example",
  pix_key_type: "email",
  pix_merchant_name: "CLINICA SORRISO DEMO",
  pix_merchant_city: "BRASILIA",
  deposit_policy:
    "O sinal no Pix reserva o horário e é abatido no valor do atendimento. Reagendamento sem custo até 12h antes.",
  deposit_required: 1,
  avg_ticket_cents: 35000,
  opening_hours_json: JSON.stringify(DEFAULT_HOURS),
  opening_hours_label: "Segunda a sexta, 8h às 19h · Sábado, 8h às 13h",
  hero_image: "/clinica/medico-1.webp",
  gallery_json: JSON.stringify([
    { url: "/clinica/06.webp", caption: "Recepção e consultórios" },
    { url: "/clinica/p39192339.webp", caption: "Consulta com tempo para explicar o tratamento" },
    { url: "/clinica/p13060576.webp", caption: "Plano de tratamento entregue por escrito" },
  ]),
  testimonials_json: JSON.stringify([
    {
      author: "Depoimento de exemplo",
      role: "Mãe de paciente · odontopediatria",
      rating: 5,
      text: "Meu filho perdeu o medo de dentista. A doutora explicou tudo para ele antes de começar.",
    },
    {
      author: "Depoimento de exemplo",
      role: "Paciente · ortodontia",
      rating: 5,
      text: "Agendo a manutenção do aparelho pelo celular e recebo o lembrete no dia anterior.",
    },
  ]),
  faqs_json: JSON.stringify([
    {
      q: "Vocês atendem crianças?",
      a: "Sim. Temos odontopediatra para bebês, crianças e adolescentes. Menores de 18 anos vêm com o responsável legal.",
    },
    {
      q: "Por que existe um sinal no Pix ao agendar?",
      a: "O sinal garante o seu horário e é abatido no valor do atendimento. Dá para reagendar sem custo até 12 horas antes.",
    },
    {
      q: "Posso parcelar o tratamento ortodôntico?",
      a: "Sim. O aparelho fixo pode ser pago em parcelas mensais no Pix, com contrato e todas as datas por escrito.",
    },
  ]),
  tv_notice: "Clínica Sorriso Demo · Acompanhe sua chamada no painel.",
  is_demo: 0,
};

const PROFESSIONALS = [
  {
    id: "prof_marina",
    name: "Dra. Marina Lopes",
    role: "Cirurgiã-dentista · Clínica geral",
    specialty_key: "clinico_geral",
    council_number: "90001",
    bio: "Clínica geral com foco em prevenção, restaurações estéticas e clareamento.",
    avatar_url: "/clinica/medico-1.webp",
    room_name: "Consultório 1",
    commission_pct: 50,
  },
  {
    id: "prof_rafael",
    name: "Dr. Rafael Nogueira",
    role: "Ortodontista",
    specialty_key: "ortodontia",
    council_number: "90002",
    bio: "Aparelho fixo e alinhadores para adolescentes e adultos, com manutenção mensal.",
    avatar_url: "/clinica/medico-2.webp",
    room_name: "Consultório 2",
    commission_pct: 45,
  },
  {
    id: "prof_camila",
    name: "Dra. Camila Duarte",
    role: "Odontopediatra",
    specialty_key: "odontopediatria",
    council_number: "90003",
    bio: "Atendimento de bebês, crianças e adolescentes, com prevenção e adaptação sem pressa.",
    avatar_url: "/clinica/medico-1.webp",
    room_name: "Consultório Infantil",
    commission_pct: 45,
  },
  {
    id: "prof_bruno",
    name: "Dr. Bruno Alencar",
    role: "Endodontista",
    specialty_key: "endodontia",
    council_number: "90004",
    bio: "Tratamento de canal com radiografia de controle em cada etapa.",
    avatar_url: "/clinica/medico-2.webp",
    room_name: "Consultório 3",
    commission_pct: 45,
  },
];

const SERVICES = [
  { id: "srv_avaliacao", name: "Avaliação odontológica", category: "Diagnóstico", description: "Exame clínico completo, orientação de higiene e plano de tratamento por escrito.", duration_min: 30, price_cents: 15000, deposit_cents: 5000, return_cycle_days: 180, featured: 1 },
  { id: "srv_profilaxia", name: "Profilaxia e flúor", category: "Prevenção", description: "Limpeza com remoção de placa e tártaro, polimento e aplicação de flúor.", duration_min: 45, price_cents: 25000, deposit_cents: 5000, return_cycle_days: 180, featured: 1 },
  { id: "srv_restauracao", name: "Restauração em resina", category: "Dentística", description: "Restauração da cor do dente, por dente tratado.", duration_min: 45, price_cents: 28000, deposit_cents: 0, return_cycle_days: 365, featured: 1 },
  { id: "srv_canal", name: "Tratamento de canal", category: "Endodontia", description: "Tratamento endodôntico com radiografias de controle (valor de referência para molar).", duration_min: 90, price_cents: 120000, deposit_cents: 20000, return_cycle_days: 365, featured: 1 },
  { id: "srv_extracao", name: "Extração simples", category: "Cirurgia", description: "Extração de dente sem necessidade de cirurgia, com orientações pós-operatórias.", duration_min: 45, price_cents: 30000, deposit_cents: 5000, return_cycle_days: 365, featured: 0 },
  { id: "srv_clareamento", name: "Clareamento em consultório", category: "Estética", description: "Sessão de clareamento com proteção da gengiva e dessensibilizante.", duration_min: 60, price_cents: 90000, deposit_cents: 20000, return_cycle_days: 365, featured: 1 },
  { id: "srv_orto_manutencao", name: "Manutenção ortodôntica mensal", category: "Ortodontia", description: "Troca de arco e borrachas, ajuste do aparelho e orientação de higiene.", duration_min: 30, price_cents: 20000, deposit_cents: 0, return_cycle_days: 30, featured: 1 },
  { id: "srv_orto_instalacao", name: "Instalação de aparelho fixo", category: "Ortodontia", description: "Colagem dos bráquetes nas duas arcadas e primeiro arco.", duration_min: 90, price_cents: 150000, deposit_cents: 30000, return_cycle_days: 30, featured: 0 },
];

const guardian = (name, relationship, phone) => ({ name, relationship, phone, isLegalGuardian: true });

const PATIENTS = [
  { id: "pat_01", name: "Mariana Albuquerque", sex: "F", phone: "5561900000101", email: "mariana@paciente.example", birth_date: "1989-04-17", stage: "em_tratamento", estimated_value_cents: 118000, source: "site", utm_source: "google", utm_campaign: "clareamento", allergies: "Dipirona (urticária leve)", medications: "Nenhum", blood_type: "A+", chief_complaint: "Clareamento e troca de restauração escurecida", last_visit_days_ago: 12, created_days_ago: 20 },
  { id: "pat_02", name: "Ricardo Peixoto", sex: "M", phone: "5561900000102", email: "ricardo@paciente.example", birth_date: "1984-08-02", stage: "em_tratamento", estimated_value_cents: 120000, source: "indicacao", utm_source: "indicacao", utm_campaign: "", allergies: "Nenhuma conhecida", medications: "Losartana 50 mg", blood_type: "O+", chief_complaint: "Dor ao mastigar do lado esquerdo", last_visit_days_ago: 7, created_days_ago: 9 },
  { id: "pat_03", name: "Beatriz Vasconcelos", sex: "F", phone: "5561900000103", email: "beatriz@paciente.example", birth_date: "1997-02-11", stage: "em_tratamento", estimated_value_cents: 600000, source: "instagram", utm_source: "instagram", utm_campaign: "ortodontia", allergies: "Nenhuma conhecida", medications: "Nenhum", blood_type: "B+", chief_complaint: "Dentes da frente encavalados", last_visit_days_ago: 28, created_days_ago: 80 },
  { id: "pat_04", name: "Carlos Eduardo Menezes", sex: "M", phone: "5561900000104", email: "carlos@paciente.example", birth_date: "1972-11-30", stage: "avaliado", estimated_value_cents: 30000, source: "site", utm_source: "google", utm_campaign: "", allergies: "Penicilina", medications: "Metformina 850 mg", blood_type: "A-", chief_complaint: "Siso inferior direito incomodando", last_visit_days_ago: 2, created_days_ago: 15 },
  { id: "pat_05", name: "Fernanda Telles", sex: "F", phone: "5561900000105", email: "fernanda@paciente.example", birth_date: "1986-06-21", stage: "retorno_vip", estimated_value_cents: 25000, source: "indicacao", utm_source: "indicacao", utm_campaign: "", allergies: "Nenhuma conhecida", medications: "Nenhum", blood_type: "O-", chief_complaint: "Limpeza semestral", last_visit_days_ago: 190, created_days_ago: 400 },
  { id: "pat_06", name: "Thiago Sampaio", sex: "M", phone: "5561900000106", email: "thiago@paciente.example", birth_date: "1980-03-09", stage: "avaliado", estimated_value_cents: 105000, source: "google", utm_source: "google", utm_campaign: "avaliacao", allergies: "Nenhuma conhecida", medications: "Nenhum", blood_type: "A+", chief_complaint: "Sensibilidade ao gelado nos dentes de trás", last_visit_days_ago: 5, created_days_ago: 8 },
  { id: "pat_07", name: "Sérgio Augusto Lima", sex: "M", phone: "5561900000107", email: "sergio@paciente.example", birth_date: "1964-09-30", stage: "retorno_vip", estimated_value_cents: 25000, source: "indicacao", utm_source: "indicacao", utm_campaign: "", allergies: "Nenhuma conhecida", medications: "AAS 100 mg", blood_type: "A+", chief_complaint: "Limpeza e avaliação da gengiva", last_visit_days_ago: 212, created_days_ago: 500 },
  { id: "pat_08", name: "Bruna Tavares", sex: "F", phone: "5561900000108", email: "bruna@paciente.example", birth_date: "1996-06-05", stage: "agendado", estimated_value_cents: 15000, source: "instagram", utm_source: "instagram", utm_campaign: "clareamento", allergies: "", medications: "", blood_type: "", chief_complaint: "Quero saber o valor do clareamento", last_visit_days_ago: null, created_days_ago: 1 },
  { id: "pat_09", name: "Diego Martins", sex: "M", phone: "5561900000109", email: "diego@paciente.example", birth_date: "1993-01-14", stage: "agendado", estimated_value_cents: 15000, source: "site", utm_source: "site", utm_campaign: "", allergies: "Nenhuma conhecida", medications: "Nenhum", blood_type: "", chief_complaint: "Gengiva sangrando ao escovar", last_visit_days_ago: null, created_days_ago: 2 },
  // Crianças e adolescentes: o responsável legal fica no contato de emergência.
  { id: "pat_10", name: "Pedro Henrique Costa", sex: "M", phone: "5561900000110", email: "", birth_date: "2019-05-12", stage: "em_tratamento", estimated_value_cents: 25000, source: "indicacao", utm_source: "indicacao", utm_campaign: "", allergies: "Nenhuma conhecida", medications: "Nenhum", blood_type: "", chief_complaint: "Primeira limpeza e selantes", last_visit_days_ago: 11, created_days_ago: 14, guardian: guardian("Aline Costa", "Mãe", "(61) 90000-0110") },
  { id: "pat_11", name: "Laura Mendes", sex: "F", phone: "5561900000111", email: "", birth_date: "2017-03-25", stage: "em_tratamento", estimated_value_cents: 53000, source: "site", utm_source: "google", utm_campaign: "odontopediatria", allergies: "Nenhuma conhecida", medications: "Nenhum", blood_type: "", chief_complaint: "Dor ao comer doce do lado esquerdo", last_visit_days_ago: 6, created_days_ago: 7, guardian: guardian("Marcelo Mendes", "Pai", "(61) 90000-0111") },
  { id: "pat_12", name: "Davi Ribeiro", sex: "M", phone: "5561900000112", email: "", birth_date: "2014-08-19", stage: "avaliado", estimated_value_cents: 600000, source: "indicacao", utm_source: "indicacao", utm_campaign: "", allergies: "Nenhuma conhecida", medications: "Nenhum", blood_type: "", chief_complaint: "Avaliação para aparelho", last_visit_days_ago: 10, created_days_ago: 12, guardian: guardian("Patrícia Ribeiro", "Mãe", "(61) 90000-0112") },
  { id: "pat_13", name: "Sofia Almeida", sex: "F", phone: "5561900000113", email: "", birth_date: "2021-10-02", stage: "confirmado", estimated_value_cents: 15000, source: "instagram", utm_source: "instagram", utm_campaign: "odontopediatria", allergies: "Nenhuma conhecida", medications: "Nenhum", blood_type: "", chief_complaint: "Primeira consulta", last_visit_days_ago: null, created_days_ago: 3, guardian: guardian("Renata Almeida", "Mãe", "(61) 90000-0113") },
];

// dayOffset em relação a hoje · hh:mm · situação do atendimento e do sinal.
const APPOINTMENTS = [
  // HOJE
  { id: "apt_today_01", patient_id: "pat_02", professional_id: "prof_bruno", service_id: "srv_canal", kind: "return", dayOffset: 0, hh: 8, mm: 0, status: "completed", deposit_status: "paid", triage_done: true, complaint: "Canal do 36 · sessão 2 (obturação)" },
  { id: "apt_today_02", patient_id: "pat_03", professional_id: "prof_rafael", service_id: "srv_orto_manutencao", kind: "return", dayOffset: 0, hh: 9, mm: 0, status: "called", deposit_status: "none", triage_done: true, complaint: "Manutenção mensal do aparelho" },
  { id: "apt_today_03", patient_id: "pat_10", professional_id: "prof_camila", service_id: "srv_profilaxia", kind: "consultation", dayOffset: 0, hh: 9, mm: 30, status: "waiting", deposit_status: "paid", triage_done: true, complaint: "Limpeza e selantes nos primeiros molares" },
  { id: "apt_today_04", patient_id: "pat_01", professional_id: "prof_marina", service_id: "srv_clareamento", kind: "consultation", dayOffset: 0, hh: 10, mm: 0, status: "waiting", deposit_status: "paid", triage_done: true, complaint: "Clareamento · primeira sessão" },
  { id: "apt_today_block", patient_id: null, professional_id: "prof_marina", service_id: null, kind: "block", title: "Almoço", dayOffset: 0, hh: 12, mm: 0, duration_override: 60, status: "blocked", deposit_status: "none" },
  { id: "apt_today_05", patient_id: "pat_13", professional_id: "prof_camila", service_id: "srv_avaliacao", kind: "consultation", dayOffset: 0, hh: 14, mm: 0, status: "confirmed", deposit_status: "paid", triage_done: true, complaint: "Primeira consulta da criança" },
  { id: "apt_today_06", patient_id: "pat_04", professional_id: "prof_marina", service_id: "srv_extracao", kind: "consultation", dayOffset: 0, hh: 15, mm: 0, status: "scheduled", deposit_status: "pending", triage_done: false, complaint: "Extração do 48" },
  { id: "apt_today_07", patient_id: "pat_05", professional_id: "prof_marina", service_id: "srv_profilaxia", kind: "return", dayOffset: 0, hh: 16, mm: 30, status: "confirmed", deposit_status: "paid", triage_done: true, complaint: "Limpeza semestral" },
  // ESTA SEMANA
  { id: "apt_week_01", patient_id: "pat_09", professional_id: "prof_marina", service_id: "srv_avaliacao", kind: "consultation", dayOffset: 1, hh: 9, mm: 0, status: "scheduled", deposit_status: "pending", triage_done: false, complaint: "Gengiva sangrando ao escovar" },
  { id: "apt_week_02", patient_id: "pat_08", professional_id: "prof_marina", service_id: "srv_avaliacao", kind: "consultation", dayOffset: 2, hh: 10, mm: 0, status: "scheduled", deposit_status: "pending", triage_done: false, complaint: "Avaliação para clareamento" },
  { id: "apt_week_03", patient_id: "pat_11", professional_id: "prof_camila", service_id: "srv_restauracao", kind: "consultation", dayOffset: 2, hh: 14, mm: 30, status: "confirmed", deposit_status: "none", triage_done: true, complaint: "Restauração do 75" },
  { id: "apt_week_04", patient_id: "pat_02", professional_id: "prof_bruno", service_id: "srv_restauracao", kind: "return", dayOffset: 3, hh: 8, mm: 30, status: "scheduled", deposit_status: "none", triage_done: false, complaint: "Restauração definitiva do 36 após o canal" },
  // ÚLTIMOS DIAS
  { id: "apt_past_01", patient_id: "pat_01", professional_id: "prof_marina", service_id: "srv_avaliacao", kind: "consultation", dayOffset: -12, hh: 9, mm: 0, status: "completed", deposit_status: "paid" },
  { id: "apt_past_02", patient_id: "pat_02", professional_id: "prof_bruno", service_id: "srv_canal", kind: "consultation", dayOffset: -7, hh: 10, mm: 0, status: "completed", deposit_status: "paid" },
  { id: "apt_past_03", patient_id: "pat_03", professional_id: "prof_rafael", service_id: "srv_orto_manutencao", kind: "return", dayOffset: -28, hh: 9, mm: 0, status: "completed", deposit_status: "none" },
  { id: "apt_past_04", patient_id: "pat_11", professional_id: "prof_camila", service_id: "srv_avaliacao", kind: "consultation", dayOffset: -6, hh: 15, mm: 0, status: "completed", deposit_status: "paid" },
  { id: "apt_past_05", patient_id: "pat_04", professional_id: "prof_marina", service_id: "srv_avaliacao", kind: "consultation", dayOffset: -4, hh: 11, mm: 0, status: "no_show", deposit_status: "none" },
  { id: "apt_past_06", patient_id: "pat_06", professional_id: "prof_marina", service_id: "srv_avaliacao", kind: "consultation", dayOffset: -5, hh: 16, mm: 0, status: "completed", deposit_status: "paid" },
  { id: "apt_past_07", patient_id: "pat_12", professional_id: "prof_rafael", service_id: "srv_avaliacao", kind: "consultation", dayOffset: -10, hh: 14, mm: 0, status: "completed", deposit_status: "paid" },
  { id: "apt_past_08", patient_id: "pat_10", professional_id: "prof_camila", service_id: "srv_avaliacao", kind: "consultation", dayOffset: -11, hh: 9, mm: 30, status: "completed", deposit_status: "paid" },
  { id: "apt_past_09", patient_id: "pat_04", professional_id: "prof_marina", service_id: "srv_avaliacao", kind: "consultation", dayOffset: -2, hh: 10, mm: 30, status: "completed", deposit_status: "paid" },
  // Antigos: instalação do aparelho e limpezas que já passaram do retorno.
  { id: "apt_ret_01", patient_id: "pat_07", professional_id: "prof_marina", service_id: "srv_profilaxia", kind: "consultation", dayOffset: -212, hh: 10, mm: 0, status: "completed", deposit_status: "paid" },
  { id: "apt_ret_02", patient_id: "pat_05", professional_id: "prof_marina", service_id: "srv_profilaxia", kind: "consultation", dayOffset: -190, hh: 14, mm: 30, status: "completed", deposit_status: "paid" },
  { id: "apt_ret_03", patient_id: "pat_03", professional_id: "prof_rafael", service_id: "srv_orto_instalacao", kind: "consultation", dayOffset: -62, hh: 9, mm: 30, status: "completed", deposit_status: "paid" },
];

// Evoluções com odontograma (dentes pela numeração FDI) e CID-10 do capítulo K.
const NOTES = [
  {
    id: "note_01", patient_id: "pat_02", appointment_id: "apt_past_02", professional_id: "prof_bruno", dayOffset: -7,
    title: "Endodontia · dente 36 (sessão 1)",
    subjective: "Dor espontânea e ao mastigar do lado esquerdo há 5 dias.",
    objective: "Teste de sensibilidade ao frio negativo no 36, dor à percussão vertical. Radiografia periapical com lesão periapical.",
    assessment: "Necrose pulpar com periodontite apical no 36.",
    plan: "Acesso, odontometria e medicação intracanal. Obturação na próxima sessão.",
    cid: ["K04.1", "Necrose da polpa"],
    data: { dentition: "permanente", teeth: { 36: { status: "canal", procedure: "Tratamento de canal", priceReais: "1.200,00", note: "Sessão 1 de 2" } }, anamnese: { sensibilidade: true } },
  },
  {
    id: "note_02", patient_id: "pat_11", appointment_id: "apt_past_04", professional_id: "prof_camila", dayOffset: -6,
    title: "Avaliação odontopediátrica",
    subjective: "O pai relata dor ao comer doce do lado esquerdo.",
    objective: "Lesão de cárie ativa na face oclusal do 75. Demais dentes hígidos. Higiene regular.",
    assessment: "Cárie em dentina no 75.",
    plan: "Restauração em resina no 75. Orientada escovação supervisionada e uso de fio dental.",
    cid: ["K02.1", "Cáries da dentina"],
    data: { dentition: "decidua", teeth: { 75: { status: "carie", faces: ["O"], procedure: "Restauração em resina", priceReais: "280,00" } }, anamnese: { higiene: "Regular" } },
  },
  {
    id: "note_03", patient_id: "pat_03", appointment_id: "apt_ret_03", professional_id: "prof_rafael", dayOffset: -62,
    title: "Instalação de aparelho fixo",
    subjective: "Deseja alinhar os dentes anteriores.",
    objective: "Bráquetes metálicos colados de 17 a 27 e de 37 a 47. Arco inicial 0.014 NiTi nas duas arcadas.",
    assessment: "Má oclusão classe II, divisão 1, com apinhamento anterior.",
    plan: "Manutenção mensal. Orientada higiene com escova interdental.",
    cid: ["K07.2", "Anomalias da relação entre as arcadas dentárias"],
    data: { dentition: "permanente", teeth: {}, anamnese: { higiene: "Boa" } },
  },
  {
    id: "note_04", patient_id: "pat_10", appointment_id: "apt_past_08", professional_id: "prof_camila", dayOffset: -11,
    title: "Primeira consulta odontopediátrica",
    subjective: "A mãe relata escovação duas vezes ao dia, sem fio dental.",
    objective: "Dentição mista. Restauração antiga no 84 em bom estado. Primeiros molares permanentes com sulcos profundos.",
    assessment: "Sem cáries ativas. Risco moderado nos sulcos dos primeiros molares.",
    plan: "Profilaxia, flúor e selantes nos primeiros molares permanentes.",
    cid: ["", ""],
    data: { dentition: "decidua", teeth: { 84: { status: "restaurado", faces: ["O"], note: "Restauração antiga em bom estado" } }, anamnese: { higiene: "Regular" } },
  },
  {
    id: "note_05", patient_id: "pat_06", appointment_id: "apt_past_06", professional_id: "prof_marina", dayOffset: -5,
    title: "Avaliação clínica",
    subjective: "Sensibilidade ao gelado nos dentes de trás há 2 meses.",
    objective: "Cárie em dentina no 16 (oclusal e mesial) e no 26 (oclusal). 48 semi-incluso com pericoronarite anterior. Sangramento gengival à sondagem.",
    assessment: "Cáries em dentina no 16 e 26. Indicação de extração do 48.",
    plan: "Plano enviado: restaurações em resina no 16 e 26, extração do 48 e profilaxia.",
    cid: ["K02.1", "Cáries da dentina"],
    data: {
      dentition: "permanente",
      teeth: {
        16: { status: "carie", faces: ["O", "M"], procedure: "Restauração em resina", priceReais: "280,00" },
        26: { status: "carie", faces: ["O"], procedure: "Restauração em resina", priceReais: "280,00" },
        48: { status: "extracao", procedure: "Extração simples", priceReais: "300,00" },
      },
      anamnese: { sangramentoGengival: true, sensibilidade: true },
    },
  },
  {
    id: "note_06", patient_id: "pat_01", appointment_id: "apt_past_01", professional_id: "prof_marina", dayOffset: -12,
    title: "Avaliação e planejamento de clareamento",
    subjective: "Quer dentes mais claros. Incomoda a restauração escurecida no dente da frente.",
    objective: "Cor A3 na escala. Resina antiga com manchamento na face mesial do 11.",
    assessment: "Indicação de clareamento em consultório e troca da resina do 11 depois.",
    plan: "Clareamento em consultório. Trocar a resina do 11 15 dias após a última sessão.",
    cid: ["", ""],
    data: { dentition: "permanente", teeth: { 11: { status: "restaurado", faces: ["M"], note: "Resina com manchamento: refazer após o clareamento" } }, anamnese: { sensibilidade: true } },
  },
];

// Planos de tratamento (orçamentos) em cada situação.
const PROPOSALS = [
  {
    id: "prop_01", patient_id: "pat_06", professional_id: "prof_marina", token: "prop_thiago_restauracoes",
    title: "Restaurações, extração do siso e limpeza",
    summary: "Restaurações em resina no 16 e no 26, extração do 48 e profilaxia, em até 3 consultas.",
    items: [
      { name: "Restauração em resina · dente 16", description: "Faces oclusal e mesial", qty: 1, unit_cents: 28000 },
      { name: "Restauração em resina · dente 26", description: "Face oclusal", qty: 1, unit_cents: 28000 },
      { name: "Extração simples · dente 48", description: "Com orientações pós-operatórias", qty: 1, unit_cents: 30000 },
      { name: "Profilaxia e flúor", description: "Limpeza completa", qty: 1, unit_cents: 25000 },
    ],
    total_cents: 111000, discount_cents: 6000, final_cents: 105000, deposit_cents: 20000,
    installments_label: "Até 3x sem juros no cartão ou 5% de desconto no Pix",
    guarantee_text: "Revisão das restaurações em 30 dias sem custo.",
    status: "sent", sent_days_ago: 4, viewed_days_ago: null, accepted_days_ago: null, valid_days: 20,
  },
  {
    id: "prop_02", patient_id: "pat_12", professional_id: "prof_rafael", token: "prop_davi_ortodontia",
    title: "Tratamento ortodôntico · aparelho fixo (24 meses)",
    summary: "Instalação do aparelho fixo nas duas arcadas e 24 manutenções mensais.",
    items: [
      { name: "Instalação de aparelho fixo", description: "Bráquetes metálicos nas duas arcadas", qty: 1, unit_cents: 150000 },
      { name: "Manutenção ortodôntica mensal", description: "24 meses", qty: 24, unit_cents: 20000 },
    ],
    total_cents: 630000, discount_cents: 30000, final_cents: 600000, deposit_cents: 30000,
    installments_label: "24 parcelas mensais de R$ 250,00 no Pix",
    guarantee_text: "Contenção ao final do tratamento incluída.",
    status: "viewed", sent_days_ago: 9, viewed_days_ago: 8, accepted_days_ago: null, valid_days: 15,
  },
  {
    id: "prop_03", patient_id: "pat_03", professional_id: "prof_rafael", token: "prop_beatriz_ortodontia",
    title: "Tratamento ortodôntico · aparelho fixo (24 meses)",
    summary: "Instalação do aparelho fixo nas duas arcadas e 24 manutenções mensais.",
    items: [
      { name: "Instalação de aparelho fixo", description: "Bráquetes metálicos nas duas arcadas", qty: 1, unit_cents: 150000 },
      { name: "Manutenção ortodôntica mensal", description: "24 meses", qty: 24, unit_cents: 20000 },
    ],
    total_cents: 630000, discount_cents: 30000, final_cents: 600000, deposit_cents: 0,
    installments_label: "24 parcelas mensais de R$ 250,00 no Pix",
    guarantee_text: "Contenção ao final do tratamento incluída.",
    status: "accepted", sent_days_ago: 70, viewed_days_ago: 69, accepted_days_ago: 65, valid_days: -50,
  },
  {
    id: "prop_04", patient_id: "pat_11", professional_id: "prof_camila", token: "prop_laura_restauracao",
    title: "Restauração do dente 75 e prevenção",
    summary: "Restauração em resina no 75, limpeza e flúor.",
    items: [
      { name: "Restauração em resina · dente 75", description: "Face oclusal", qty: 1, unit_cents: 28000 },
      { name: "Profilaxia e flúor", description: "Limpeza completa", qty: 1, unit_cents: 25000 },
    ],
    total_cents: 53000, discount_cents: 0, final_cents: 53000, deposit_cents: 0,
    installments_label: "À vista no Pix ou 2x no cartão",
    guarantee_text: "Retorno de revisão em 6 meses.",
    status: "accepted", sent_days_ago: 6, viewed_days_ago: 6, accepted_days_ago: 5, valid_days: 10,
  },
  {
    id: "prop_05", patient_id: "pat_07", professional_id: "prof_marina", token: "prop_sergio_periodontia",
    title: "Limpeza e tratamento da gengiva",
    summary: "Profilaxia, raspagem por quadrante e reavaliação da gengiva em 30 dias.",
    items: [
      { name: "Profilaxia e flúor", description: "Limpeza completa", qty: 1, unit_cents: 25000 },
      { name: "Raspagem por quadrante", description: "4 quadrantes", qty: 4, unit_cents: 18000 },
    ],
    total_cents: 97000, discount_cents: 0, final_cents: 97000, deposit_cents: 0,
    installments_label: "Até 3x sem juros no cartão",
    guarantee_text: "Reavaliação da gengiva em 30 dias incluída.",
    status: "expired", sent_days_ago: 200, viewed_days_ago: 199, accepted_days_ago: null, valid_days: -170,
  },
];

const TRANSACTIONS = [
  { id: "tx_01", patient_id: "pat_02", appointment_id: "apt_today_01", professional_id: "prof_bruno", category: "sinal_pix", description: "Sinal Pix · Tratamento de canal (Ricardo Peixoto)", amount_cents: 20000, method: "pix", status: "paid", dayOffset: -8 },
  { id: "tx_02", patient_id: "pat_02", appointment_id: "apt_today_01", professional_id: "prof_bruno", category: "consulta", description: "Saldo · Tratamento de canal (Ricardo Peixoto)", amount_cents: 40000, method: "pix", status: "paid", dayOffset: 0 },
  { id: "tx_03", patient_id: "pat_02", appointment_id: "apt_past_02", professional_id: "prof_bruno", category: "consulta", description: "Tratamento de canal · sessão 1 (Ricardo Peixoto)", amount_cents: 60000, method: "cartao_debito", status: "paid", dayOffset: -7 },
  { id: "tx_04", patient_id: "pat_10", appointment_id: "apt_today_03", professional_id: "prof_camila", category: "sinal_pix", description: "Sinal Pix · Profilaxia (Pedro Henrique Costa)", amount_cents: 5000, method: "pix", status: "paid", dayOffset: -1 },
  { id: "tx_05", patient_id: "pat_01", appointment_id: "apt_today_04", professional_id: "prof_marina", category: "sinal_pix", description: "Sinal Pix · Clareamento (Mariana Albuquerque)", amount_cents: 20000, method: "pix", status: "paid", dayOffset: -1 },
  { id: "tx_06", patient_id: "pat_13", appointment_id: "apt_today_05", professional_id: "prof_camila", category: "sinal_pix", description: "Sinal Pix · Avaliação (Sofia Almeida)", amount_cents: 5000, method: "pix", status: "paid", dayOffset: -1 },
  { id: "tx_07", patient_id: "pat_04", appointment_id: "apt_today_06", professional_id: "prof_marina", category: "sinal_pix", description: "Sinal Pix pendente · Extração (Carlos Eduardo Menezes)", amount_cents: 5000, method: "pix", status: "pending", dayOffset: 0 },
  { id: "tx_08", patient_id: "pat_05", appointment_id: "apt_today_07", professional_id: "prof_marina", category: "sinal_pix", description: "Sinal Pix · Profilaxia (Fernanda Telles)", amount_cents: 5000, method: "pix", status: "paid", dayOffset: -2 },
  { id: "tx_09", patient_id: "pat_09", appointment_id: "apt_week_01", professional_id: "prof_marina", category: "sinal_pix", description: "Sinal Pix pendente · Avaliação (Diego Martins)", amount_cents: 5000, method: "pix", status: "pending", dayOffset: 1 },
  { id: "tx_10", patient_id: "pat_08", appointment_id: "apt_week_02", professional_id: "prof_marina", category: "sinal_pix", description: "Sinal Pix pendente · Avaliação (Bruna Tavares)", amount_cents: 5000, method: "pix", status: "pending", dayOffset: 2 },
  { id: "tx_11", patient_id: "pat_01", appointment_id: "apt_past_01", professional_id: "prof_marina", category: "consulta", description: "Avaliação odontológica (Mariana Albuquerque)", amount_cents: 15000, method: "pix", status: "paid", dayOffset: -12 },
  { id: "tx_12", patient_id: "pat_11", appointment_id: "apt_past_04", professional_id: "prof_camila", category: "consulta", description: "Avaliação odontopediátrica (Laura Mendes)", amount_cents: 15000, method: "pix", status: "paid", dayOffset: -6 },
  { id: "tx_13", patient_id: "pat_06", appointment_id: "apt_past_06", professional_id: "prof_marina", category: "consulta", description: "Avaliação odontológica (Thiago Sampaio)", amount_cents: 15000, method: "cartao_credito", status: "paid", dayOffset: -5 },
  { id: "tx_14", patient_id: "pat_12", appointment_id: "apt_past_07", professional_id: "prof_rafael", category: "consulta", description: "Avaliação ortodôntica (Davi Ribeiro)", amount_cents: 15000, method: "pix", status: "paid", dayOffset: -10 },
  { id: "tx_15", patient_id: "pat_10", appointment_id: "apt_past_08", professional_id: "prof_camila", category: "consulta", description: "Avaliação odontopediátrica (Pedro Henrique Costa)", amount_cents: 15000, method: "dinheiro", status: "paid", dayOffset: -11 },
  { id: "tx_16", patient_id: "pat_04", appointment_id: "apt_past_09", professional_id: "prof_marina", category: "consulta", description: "Avaliação odontológica (Carlos Eduardo Menezes)", amount_cents: 15000, method: "pix", status: "paid", dayOffset: -2 },
  { id: "tx_17", patient_id: null, appointment_id: null, professional_id: null, type: "expense", category: "aluguel", description: "Aluguel e condomínio", amount_cents: 650000, method: "transferencia", status: "paid", dayOffset: -5 },
  { id: "tx_18", patient_id: null, appointment_id: null, professional_id: null, type: "expense", category: "insumos", description: "Materiais odontológicos e esterilização", amount_cents: 180000, method: "pix", status: "paid", dayOffset: -3 },
  { id: "tx_19", patient_id: null, appointment_id: null, professional_id: null, type: "expense", category: "laboratorio", description: "Laboratório de ortodontia", amount_cents: 90000, method: "pix", status: "paid", dayOffset: -8 },
];

export function seedDatabase(db, { force = false, now = new Date(), withDemoUser = true } = {}) {
  const existing = db.prepare("SELECT COUNT(*) AS total FROM clinics").get();
  if (!force && existing && existing.total > 0) {
    return { seeded: false, reason: "already_populated" };
  }

  const nowIso = now.toISOString();
  // Contratos e parcelas: a tabela nasce com o roteador da gestão, que sobe depois do seed.
  ensureGestaoSchema(db);

  db.exec("BEGIN");
  try {
    if (force) {
      db.exec(`
        DELETE FROM webhook_logs;
        DELETE FROM webhooks;
        DELETE FROM recovery_actions;
        DELETE FROM transactions;
        DELETE FROM contracts;
        DELETE FROM proposals;
        DELETE FROM clinical_notes;
        DELETE FROM appointments;
        DELETE FROM patients;
        DELETE FROM services;
        DELETE FROM professionals;
        DELETE FROM api_keys;
        DELETE FROM sessions;
        DELETE FROM users;
        DELETE FROM clinics;
      `);
    }

    const c = CLINIC;
    db.prepare(`
      INSERT INTO clinics (
        id, slug, name, specialty, tagline, hero_headline, hero_subheadline,
        palette, primary_color, phone, whatsapp, email, address, city, state,
        maps_url, google_rating, google_reviews_count, pix_key, pix_key_type,
        pix_merchant_name, pix_merchant_city, deposit_policy, deposit_required,
        avg_ticket_cents, opening_hours_json, opening_hours_label, hero_image,
        gallery_json, testimonials_json, faqs_json, tv_notice, is_demo,
        created_at, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      )
    `).run(
      c.id, c.slug, c.name, c.specialty, c.tagline, c.hero_headline, c.hero_subheadline,
      c.palette, c.primary_color, c.phone, c.whatsapp, c.email, c.address, c.city, c.state,
      c.maps_url, c.google_rating, c.google_reviews_count, c.pix_key, c.pix_key_type,
      c.pix_merchant_name, c.pix_merchant_city, c.deposit_policy, c.deposit_required,
      c.avg_ticket_cents, c.opening_hours_json, c.opening_hours_label, c.hero_image,
      c.gallery_json, c.testimonials_json, c.faqs_json, c.tv_notice, c.is_demo,
      nowIso, nowIso,
    );

    // Usuário de DEMONSTRAÇÃO. Só existe quando o modo demo está ligado; em produção o dono
    // real é criado pela tela de instalação. A senha é aleatória por instalação (sai no log).
    if (withDemoUser) {
      const senhaDemo = demoPassword();
      db.prepare(`
        INSERT INTO users (id, name, email, password_hash, role, default_clinic_id, active, created_at)
        VALUES (?, ?, ?, ?, 'owner', ?, 1, ?)
      `).run("usr_admin", "Dra. Marina Lopes", DEMO_EMAIL, hashPassword(senhaDemo), C, nowIso);
      db.prepare("INSERT OR IGNORE INTO clinic_members (user_id, clinic_id, role, created_at) VALUES (?, ?, 'owner', ?)").run("usr_admin", C, nowIso);
      if (process.env.PULSO_QUIET_SEED !== "1") console.log(`[pulso] Demo: ${DEMO_EMAIL} / ${senhaDemo} (so nesta instalacao)`);
    }

    const insertProf = db.prepare(`
      INSERT INTO professionals (
        id, clinic_id, name, role, specialty_key, council, council_uf, council_number, registry,
        bio, avatar_url, room_name, commission_pct, slot_interval_min, schedule_json, active, created_at
      ) VALUES (?, ?, ?, ?, ?, 'CRO', 'DF', ?, ?, ?, ?, ?, ?, 30, ?, 1, ?)
    `);
    for (const p of PROFESSIONALS) {
      insertProf.run(
        p.id, C, p.name, p.role, p.specialty_key, p.council_number, `CRO-DF ${p.council_number}`,
        p.bio, p.avatar_url, p.room_name, p.commission_pct, JSON.stringify(DEFAULT_HOURS), nowIso,
      );
    }

    // A dona da demonstração também atende: gestão + consultório, ligada ao cadastro dela na agenda.
    if (withDemoUser) {
      db.prepare("UPDATE clinic_members SET accesses = 'gestao,profissional', professional_id = 'prof_marina' WHERE user_id = 'usr_admin' AND clinic_id = ?").run(C);
    }

    const insertService = db.prepare(`
      INSERT INTO services (
        id, clinic_id, name, category, description, duration_min,
        price_cents, deposit_cents, return_cycle_days, featured, active, sort_order, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `);
    SERVICES.forEach((s, i) => {
      insertService.run(
        s.id, C, s.name, s.category, s.description, s.duration_min,
        s.price_cents, s.deposit_cents, s.return_cycle_days, s.featured, i + 1, nowIso,
      );
    });

    const insertPatient = db.prepare(`
      INSERT INTO patients (
        id, clinic_id, name, phone, email, cpf, sex, birth_date, stage,
        estimated_value_cents, source, utm_source, utm_campaign,
        allergies, medications, blood_type, chief_complaint, emergency_contact_json,
        triage_json, tags_json, stage_history_json, notes, last_visit_at,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, '', ?, ?, ?)
    `);
    for (const p of PATIENTS) {
      const created = makeDateOffset(-p.created_days_ago, 10, 0, now);
      const history = JSON.stringify([{ stage: p.stage, at: created, note: "Cadastro inicial no funil" }]);
      const tags = p.guardian
        ? ["Menor de idade"]
        : p.stage === "retorno_vip"
          ? ["Retorno recorrente"]
          : p.allergies && p.allergies !== "Nenhuma conhecida"
            ? ["Alerta alergia"]
            : [];
      insertPatient.run(
        p.id, C, p.name, p.phone, p.email, p.sex, p.birth_date, p.stage,
        p.estimated_value_cents, p.source, p.utm_source, p.utm_campaign,
        p.allergies, p.medications, p.blood_type, p.chief_complaint,
        JSON.stringify(p.guardian || {}), JSON.stringify(tags), history,
        p.last_visit_days_ago != null ? makeDateOffset(-p.last_visit_days_ago, 10, 0, now) : null,
        created, nowIso,
      );
    }

    // Termo de consentimento do tratamento assinado pelo responsável legal.
    const insertConsent = db.prepare(`
      INSERT INTO patient_consents (
        id, clinic_id, patient_id, category, status, term_version, legal_basis,
        scope_detail, guardian_name, guardian_document, evidence_channel, recorded_by, recorded_at
      ) VALUES (?, ?, ?, 'procedure', 'granted', '1.0', 'consent', ?, ?, '', 'presencial', 'Rita Souza', ?)
    `);
    insertConsent.run("cns_demo_01", C, "pat_10", "Profilaxia, flúor e selantes", "Aline Costa", makeDateOffset(-11, 9, 20, now));
    insertConsent.run("cns_demo_02", C, "pat_11", "Restauração em resina no dente 75", "Marcelo Mendes", makeDateOffset(-6, 15, 30, now));

    const serviceMap = Object.fromEntries(SERVICES.map((s) => [s.id, s]));
    const profMap = Object.fromEntries(PROFESSIONALS.map((p) => [p.id, p]));
    const insertAppointment = db.prepare(`
      INSERT INTO appointments (
        id, clinic_id, patient_id, professional_id, service_id, kind, title,
        starts_at, ends_at, duration_min, status, price_cents, deposit_cents,
        deposit_status, deposit_paid_at, pix_txid, pix_payload,
        confirm_token, triage_token, triage_completed_at, confirmed_at,
        checked_in_at, called_at, called_room, chief_complaint, channel, notes,
        created_at, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      )
    `);
    for (const a of APPOINTMENTS) {
      const srv = a.service_id ? serviceMap[a.service_id] : null;
      const prof = profMap[a.professional_id];
      const duration = a.duration_override || (srv ? srv.duration_min : 45);
      const startsAt = makeDateOffset(a.dayOffset, a.hh, a.mm, now);
      const isBlock = a.kind === "block";
      const depositCents = isBlock || !srv ? 0 : srv.deposit_cents;
      const depositStatus = depositCents > 0 ? a.deposit_status : "none";
      const pix =
        depositCents > 0
          ? buildPix(c, depositCents, `PLS${a.id.replace(/[^a-zA-Z0-9]/g, "").toUpperCase()}`, `Sinal ${srv.name}`)
          : { txid: "", payload: "" };
      const after = (list) => list.includes(a.status);
      const calledAt = after(["called", "in_progress", "completed"]) ? makeDateOffset(a.dayOffset, a.hh, a.mm, now) : null;
      const token = a.id.replace(/^apt_/, "");
      insertAppointment.run(
        a.id, C, a.patient_id, a.professional_id, a.service_id, a.kind,
        a.title || (srv ? srv.name : "Bloqueio"),
        startsAt, addMinutesIso(startsAt, duration), duration, a.status,
        srv ? srv.price_cents : 0, depositCents, depositStatus,
        depositStatus === "paid" ? makeDateOffset(a.dayOffset - 1, 14, 20, now) : null,
        pix.txid, pix.payload,
        isBlock ? null : `cfm_${token}`,
        isBlock ? null : `trg_${token}`,
        a.triage_done ? makeDateOffset(a.dayOffset - 1, 18, 10, now) : null,
        after(["confirmed", "waiting", "called", "in_progress", "completed"]) ? makeDateOffset(a.dayOffset - 1, 15, 0, now) : null,
        after(["waiting", "called", "in_progress", "completed"]) ? makeDateOffset(a.dayOffset, a.hh, Math.max(0, a.mm - 10), now) : null,
        calledAt,
        calledAt ? prof.room_name : "",
        a.complaint || "",
        "site",
        "",
        makeDateOffset(a.dayOffset - 2, 11, 0, now),
        nowIso,
      );
    }

    const insertNote = db.prepare(`
      INSERT INTO clinical_notes (
        id, clinic_id, patient_id, appointment_id, professional_id, author_name,
        note_type, title, subjective, objective, assessment, plan, content,
        cid_code, cid_label, specialty_data_json, status, finalized_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'evolution', ?, ?, ?, ?, ?, '', ?, ?, ?, 'finalized', ?, ?)
    `);
    for (const n of NOTES) {
      const at = makeDateOffset(n.dayOffset, 11, 30, now);
      insertNote.run(
        n.id, C, n.patient_id, n.appointment_id, n.professional_id, profMap[n.professional_id].name,
        n.title, n.subjective, n.objective, n.assessment, n.plan,
        n.cid[0], n.cid[1], JSON.stringify(n.data), at, at,
      );
    }

    const insertProposal = db.prepare(`
      INSERT INTO proposals (
        id, clinic_id, patient_id, professional_id, token, title, summary,
        items_json, total_cents, discount_cents, final_cents, deposit_cents,
        installments_label, guarantee_text, status, pix_txid, pix_payload,
        valid_until, sent_at, viewed_at, accepted_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const pr of PROPOSALS) {
      const pix = buildPix(c, pr.deposit_cents, `PROP${pr.id.replace(/[^a-zA-Z0-9]/g, "").toUpperCase()}`, `Sinal ${pr.title}`);
      const sentAt = makeDateOffset(-pr.sent_days_ago, 15, 0, now);
      insertProposal.run(
        pr.id, C, pr.patient_id, pr.professional_id, pr.token, pr.title, pr.summary,
        JSON.stringify(pr.items), pr.total_cents, pr.discount_cents, pr.final_cents, pr.deposit_cents,
        pr.installments_label, pr.guarantee_text, pr.status, pix.txid, pix.payload,
        makeDateOnly(pr.valid_days, now),
        sentAt,
        pr.viewed_days_ago != null ? makeDateOffset(-pr.viewed_days_ago, 19, 15, now) : null,
        pr.accepted_days_ago != null ? makeDateOffset(-pr.accepted_days_ago, 10, 40, now) : null,
        sentAt, nowIso,
      );
    }

    const insertTx = db.prepare(`
      INSERT INTO transactions (
        id, clinic_id, patient_id, appointment_id, proposal_id, contract_id, professional_id,
        type, category, description, amount_cents, method, status,
        pix_txid, pix_payload, due_date, paid_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const t of TRANSACTIONS) {
      const type = t.type || "income";
      const pix =
        type === "income" && t.method === "pix"
          ? buildPix(c, t.amount_cents, `TX${t.id.replace(/[^a-zA-Z0-9]/g, "").toUpperCase()}`, t.description.slice(0, 32))
          : { txid: "", payload: "" };
      insertTx.run(
        t.id, C, t.patient_id, t.appointment_id, null, null, t.professional_id,
        type, t.category, t.description, t.amount_cents, t.method, t.status,
        pix.txid, pix.payload, makeDateOnly(t.dayOffset, now),
        t.status === "paid" ? makeDateOffset(t.dayOffset, 12, 15, now) : null,
        makeDateOffset(t.dayOffset - 1, 10, 0, now),
      );
    }

    // Contrato ortodôntico: 24 parcelas mensais no Pix; as que já venceram foram pagas.
    const startsOn = makeDateOnly(-62, now);
    const firstDue = makeDateOnly(-50, now);
    const today = makeDateOnly(0, now);
    const installments = 24;
    const totalCents = 600000;
    const contractTitle = "Tratamento ortodôntico · aparelho fixo (24 meses)";
    db.prepare(`
      INSERT INTO contracts (
        id, clinic_id, number, kind, title, patient_id, proposal_id, items_json, total_cents,
        installments, first_due_date, method, starts_on, ends_on, status, terms, notes,
        activated_at, created_at, updated_at
      ) VALUES (?, ?, ?, 'paciente', ?, 'pat_03', 'prop_03', ?, ?, ?, ?, 'pix', ?, ?, 'ativo', ?, '', ?, ?, ?)
    `).run(
      "ctr_demo_orto", C, `CT-${today.slice(0, 4)}-001`, contractTitle,
      JSON.stringify([
        { serviceId: "srv_orto_instalacao", name: "Instalação de aparelho fixo", qty: 1, unitCents: 150000 },
        { serviceId: "srv_orto_manutencao", name: "Manutenção ortodôntica mensal", qty: 24, unitCents: 20000 },
      ]),
      totalCents, installments, firstDue, startsOn, addMonths(startsOn, 24),
      "Valor total de R$ 6.000,00 em 24 parcelas mensais de R$ 250,00 no Pix. Inclui a instalação do aparelho fixo, as manutenções mensais e a contenção ao final.",
      makeDateOffset(-65, 10, 40, now), makeDateOffset(-65, 10, 40, now), nowIso,
    );
    const parcela = Math.floor(totalCents / installments);
    for (let i = 0; i < installments; i += 1) {
      const due = addMonths(firstDue, i);
      const paid = due < today;
      insertTx.run(
        `tx_ctr_orto_${String(i + 1).padStart(2, "0")}`, C, "pat_03", null, "prop_03", "ctr_demo_orto", "prof_rafael",
        "income", "contrato", `Parcela ${i + 1}/${installments} · ${contractTitle} (Beatriz Vasconcelos)`,
        parcela, "pix", paid ? "paid" : "pending", "", "", due,
        paid ? `${due}T10:00:00-03:00` : null, makeDateOffset(-65, 10, 41, now),
      );
    }

    seedHistoricoFinanceiro(db, now);

    const insertRecovery = db.prepare(`
      INSERT INTO recovery_actions (
        id, clinic_id, patient_id, appointment_id, proposal_id, queue_type, status,
        potential_cents, recovered_cents, script_used, channel, notes, created_at, resolved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertRecovery.run(
      "rec_01", C, "pat_03", null, "prop_03", "stalled_proposal", "recovered",
      600000, 600000, "Retomar plano de tratamento", "whatsapp",
      "A paciente fechou o tratamento ortodôntico depois de receber o plano pelo WhatsApp.",
      makeDateOffset(-67, 16, 0, now), makeDateOffset(-65, 10, 40, now),
    );
    insertRecovery.run(
      "rec_02", C, "pat_01", "apt_today_04", null, "anti_noshow", "recovered",
      90000, 90000, "Confirmação com 1 clique + sinal no Pix", "whatsapp",
      "Confirmou presença e pagou o sinal de R$ 200 em 4 minutos.",
      makeDateOffset(-1, 14, 0, now), makeDateOffset(-1, 14, 20, now),
    );

    db.prepare(`
      INSERT INTO webhooks (id, clinic_id, name, url, secret, events_json, active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?)
    `).run(
      "whk_demo",
      C,
      "Automação de confirmação (exemplo)",
      "http://127.0.0.1:3000/api/webhooks/pulso",
      "whsec_pulso_demo_local",
      JSON.stringify(["appointment.created", "appointment.confirmed", "pix.paid", "proposal.accepted"]),
      nowIso,
    );
    db.prepare(`
      INSERT INTO webhook_logs (
        id, webhook_id, clinic_id, event, status_code, ok, duration_ms,
        request_body, response_body, error_message, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      "wlog_demo_01", "whk_demo", C, "appointment.confirmed", 200, 1, 42,
      JSON.stringify({ event: "appointment.confirmed", clinic: c.slug, patient: "Mariana Albuquerque" }),
      JSON.stringify({ received: true }),
      "",
      makeDateOffset(-1, 15, 1, now),
    );

    db.prepare(`
      INSERT INTO api_keys (id, clinic_id, name, key_prefix, key_hash, scopes_json, active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?)
    `).run(
      "key_demo_01",
      C,
      "Integração de exemplo (n8n)",
      "pls_live_demo",
      hashSecret("pls_live_demo_sorriso_2026_pulso"),
      JSON.stringify(["read", "write"]),
      nowIso,
    );

    db.exec("COMMIT");
    return {
      seeded: true,
      counts: {
        clinics: 1,
        professionals: PROFESSIONALS.length,
        services: SERVICES.length,
        patients: PATIENTS.length,
        appointments: APPOINTMENTS.length,
        clinical_notes: NOTES.length,
        proposals: PROPOSALS.length,
        contracts: 1,
        transactions: TRANSACTIONS.length + installments,
      },
    };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isDirectRun) {
  const force = process.argv.includes("--force");
  const db = process.env.PULSO_DB_PATH ? openDatabase(process.env.PULSO_DB_PATH) : getDb();
  const result = seedDatabase(db, { force });
  console.log(JSON.stringify(result, null, 2));
}
