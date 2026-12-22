/**
 * Gasto com IA: cada chamada grava os tokens usados e o custo estimado.
 * Preços em dólar por milhão de tokens (entrada / saída). Os da Anthropic vêm da
 * tabela oficial (platform.claude.com/docs/en/about-claude/pricing, dez/2026); os
 * outros são estimativa e a clínica pode corrigir na tela de IA.
 */
import crypto from "node:crypto";

export const PRECOS_PADRAO = [
  // [regex do modelo, entrada, saída, conferido na tabela oficial?]
  [/fable-5[-.]2|mythos-5[-.]2/, 8, 40, true],
  [/fable|mythos/, 10, 50, true],
  [/opus-5[-.][56]/, 4, 20, true],
  [/opus/, 5, 25, true],
  [/sonnet-5/, 2, 10, true],
  [/sonnet/, 3, 15, true],
  [/haiku-5/, 0.1, 0.5, true],
  [/haiku/, 1, 5, true],
  [/gpt-5-nano/, 0.05, 0.4, false],
  [/gpt-5-mini|gpt-4o-mini/, 0.25, 2, false],
  [/gpt-5|gpt-4/, 1.25, 10, false],
  [/gemini.*flash-lite/, 0.1, 0.4, false],
  [/gemini.*flash/, 0.3, 2.5, false],
  [/gemini.*pro/, 1.25, 10, false],
  [/grok/, 3, 15, false],
  [/deepseek/, 0.28, 0.42, false],
];

export const DOLAR_PADRAO = 5.5;

/** Modelos sugeridos por provedor (do mais barato ao mais forte). */
export const MODELOS_SUGERIDOS = {
  anthropic: ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-6", "claude-fable-5-2"],
  openai: ["gpt-5-nano", "gpt-5-mini", "gpt-5"],
  gemini: ["gemini-flash-lite-latest", "gemini-flash-latest", "gemini-pro-latest"],
  grok: ["grok-4.3"],
  deepseek: ["deepseek-chat"],
  openrouter: ["openai/gpt-5-mini", "anthropic/claude-sonnet-5-5"],
  ollama: ["llama3.2"],
};

export function ensureIaUsageTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_usage (
      id TEXT PRIMARY KEY,
      clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      feature TEXT NOT NULL,
      agent_id TEXT DEFAULT NULL,
      provider TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cost_usd_micros INTEGER NOT NULL DEFAULT 0,
      who TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    )
  `);
  db.exec("CREATE INDEX IF NOT EXISTS idx_ai_usage_clinic_date ON ai_usage (clinic_id, created_at)");
}

/** Preço do modelo: o que a clínica corrigiu, senão a tabela padrão. */
export function precoDoModelo(model, custos = {}) {
  const m = String(model || "").toLowerCase();
  const proprio = custos?.precos?.[m];
  if (proprio && Number.isFinite(Number(proprio.in)) && Number.isFinite(Number(proprio.out))) {
    return { in: Number(proprio.in), out: Number(proprio.out), fonte: "clinica" };
  }
  for (const [re, i, o, oficial] of PRECOS_PADRAO) if (re.test(m)) return { in: i, out: o, fonte: oficial ? "oficial" : "estimativa" };
  return { in: 0, out: 0, fonte: "sem-preco" };
}

export function registrarUso(db, { clinicId, feature, agentId = null, provider, model, inputTokens = 0, outputTokens = 0, who = "", custos }) {
  const p = precoDoModelo(model, custos);
  const micros = Math.round(((inputTokens * p.in + outputTokens * p.out) / 1_000_000) * 1_000_000);
  db.prepare(`
    INSERT INTO ai_usage (id, clinic_id, feature, agent_id, provider, model, input_tokens, output_tokens, cost_usd_micros, who, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    `aiu_${crypto.randomBytes(8).toString("hex")}`,
    clinicId,
    String(feature || "outro").slice(0, 30),
    agentId,
    String(provider || ""),
    String(model || "").slice(0, 120),
    Math.max(0, Math.round(inputTokens)),
    Math.max(0, Math.round(outputTokens)),
    micros,
    String(who || "").slice(0, 80),
    new Date().toISOString(),
  );
}

const inicioDoMes = (offset = 0) => {
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
  const d = new Date(`${ymd.slice(0, 7)}-01T00:00:00-03:00`);
  d.setUTCMonth(d.getUTCMonth() + offset);
  return d;
};

/** Gasto do mês corrente em centavos de real (para o teto). */
export function gastoDoMesCents(db, clinicId, dolar = DOLAR_PADRAO) {
  const r = db.prepare("SELECT COALESCE(SUM(cost_usd_micros), 0) AS u FROM ai_usage WHERE clinic_id = ? AND created_at >= ?").get(clinicId, inicioDoMes(0).toISOString());
  return Math.round((r.u / 1_000_000) * dolar * 100);
}

const NOME_USO = { whatsapp: "Atendimento no WhatsApp", medico: "Assistente do dentista", teste: "Testes de conexão" };

/** Resumo para o Financeiro e para a tela de IA. */
export function resumoGastosIa(db, clinicId, { dolar = DOLAR_PADRAO, tetoCents = 0 } = {}) {
  const ini = inicioDoMes(0).toISOString();
  const ant = inicioDoMes(-1).toISOString();
  const brl = (micros) => Math.round((micros / 1_000_000) * dolar * 100);
  const mes = db
    .prepare("SELECT COUNT(*) AS n, COALESCE(SUM(cost_usd_micros),0) AS u, COALESCE(SUM(input_tokens),0) AS ti, COALESCE(SUM(output_tokens),0) AS tout FROM ai_usage WHERE clinic_id = ? AND created_at >= ?")
    .get(clinicId, ini);
  const anterior = db.prepare("SELECT COALESCE(SUM(cost_usd_micros),0) AS u FROM ai_usage WHERE clinic_id = ? AND created_at >= ? AND created_at < ?").get(clinicId, ant, ini);
  const porUso = db
    .prepare("SELECT feature, COUNT(*) AS n, SUM(cost_usd_micros) AS u FROM ai_usage WHERE clinic_id = ? AND created_at >= ? GROUP BY feature ORDER BY u DESC")
    .all(clinicId, ini)
    .map((r) => ({ id: r.feature, nome: NOME_USO[r.feature] || r.feature, chamadas: r.n, cents: brl(r.u) }));
  const porModelo = db
    .prepare("SELECT model, provider, COUNT(*) AS n, SUM(cost_usd_micros) AS u FROM ai_usage WHERE clinic_id = ? AND created_at >= ? GROUP BY model ORDER BY u DESC")
    .all(clinicId, ini)
    .map((r) => ({ modelo: r.model, provedor: r.provider, chamadas: r.n, cents: brl(r.u) }));
  const meses = [];
  for (let i = -5; i <= 0; i++) {
    const a = inicioDoMes(i).toISOString();
    const b = inicioDoMes(i + 1).toISOString();
    const r = db.prepare("SELECT COALESCE(SUM(cost_usd_micros),0) AS u FROM ai_usage WHERE clinic_id = ? AND created_at >= ? AND created_at < ?").get(clinicId, a, b);
    meses.push({ mes: a.slice(0, 7), cents: brl(r.u) });
  }
  return {
    dolar,
    tetoCents,
    mesCents: brl(mes.u),
    mesAnteriorCents: brl(anterior.u),
    chamadas: mes.n,
    tokens: { entrada: mes.ti, saida: mes.tout },
    porUso,
    porModelo,
    meses,
  };
}
