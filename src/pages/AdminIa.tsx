import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Bot, CheckCircle2, KeyRound, Plus, Save, Sparkles, Stethoscope, Trash2, Wallet, MessageCircle } from "lucide-react";
import { ClinicStat } from "../components/ClinicStat";
import {
  api,
  ApiError,
  formatCurrency,
  type AiProviderConfig,
  type AiProviderId,
  type AiSettings,
  type GastosIa,
  type ModeloIa,
  type WaAgent,
  type WaDepartment,
} from "../lib/api";
import "../styles/ia-clinica.css";

type Dados = { provider: AiProviderConfig; settings: AiSettings; agents: WaAgent[]; gastos: GastosIa; modeloPadrao: string; catalogo: ModeloIa[] };

// Tamanho típico de cada uso, para estimar o custo por resposta.
const TIPICO = { whatsapp: { in: 2500, out: 160 }, medico: { in: 3000, out: 700 } };

const custoPorResposta = (m: ModeloIa | undefined, uso: keyof typeof TIPICO, dolar: number) => {
  if (!m || (!m.in && !m.out)) return null;
  const usd = (TIPICO[uso].in * m.in + TIPICO[uso].out * m.out) / 1_000_000;
  return usd * dolar * 100;
};

const Interruptor: React.FC<{ on: boolean; onChange: (v: boolean) => void; titulo: string; texto?: string; disabled?: boolean }> = ({ on, onChange, titulo, texto, disabled }) => (
  <button type="button" role="switch" aria-checked={on} disabled={disabled} className={`iac-sw${on ? " is-on" : ""}`} onClick={() => onChange(!on)}>
    <i aria-hidden="true" />
    <span>
      <strong>{titulo}</strong>
      {texto && <small>{texto}</small>}
    </span>
  </button>
);

/** Escolha do modelo: os sugeridos com o custo estimado, ou qualquer outro pelo nome. */
const EscolhaModelo: React.FC<{ valor: string; padrao: string; catalogo: ModeloIa[]; uso: keyof typeof TIPICO; dolar: number; onChange: (m: string) => void; rotuloPadrao?: string }> = ({
  valor,
  padrao,
  catalogo,
  uso,
  dolar,
  onChange,
  rotuloPadrao = "Padrão da chave",
}) => {
  const efetivo = valor || padrao;
  const info = catalogo.find((m) => m.modelo === efetivo);
  const c = custoPorResposta(info, uso, dolar);
  const [outro, setOutro] = useState(Boolean(valor) && !catalogo.some((m) => m.modelo === valor));
  return (
    <div className="iac-modelo">
      {outro ? (
        <input className="input" value={valor} placeholder="Nome exato do modelo" onChange={(e) => onChange(e.target.value.trim())} onBlur={() => !valor && setOutro(false)} />
      ) : (
        <select
          className="select"
          value={valor}
          onChange={(e) => {
            if (e.target.value === "__outro") {
              setOutro(true);
              onChange("");
            } else onChange(e.target.value);
          }}
        >
          <option value="">
            {rotuloPadrao} ({padrao || "—"})
          </option>
          {catalogo
            .filter((m) => m.sugerido || m.modelo === valor)
            .map((m) => (
              <option key={m.modelo} value={m.modelo}>
                {m.modelo}
              </option>
            ))}
          <option value="__outro">Outro modelo…</option>
        </select>
      )}
      <small>
        {!efetivo
          ? "Ponha a chave de IA lá em cima para escolher o modelo."
          : info?.fonte === "local"
          ? "Roda no computador da clínica: sem custo por resposta."
          : c === null
          ? "Sem preço cadastrado: ajuste em Custos, lá embaixo."
          : `≈ ${c < 1 ? `${c.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} centavo` : formatCurrency(Math.round(c))} por ${uso === "whatsapp" ? "resposta" : "pergunta"}${info?.fonte === "estimativa" ? " (preço estimado)" : ""}`}
      </small>
    </div>
  );
};

export const AdminIa: React.FC = () => {
  const [d, setD] = useState<Dados | null>(null);
  const [deps, setDeps] = useState<WaDepartment[]>([]);
  const [s, setS] = useState<AiSettings | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const [busy, setBusy] = useState("");
  const [chave, setChave] = useState<{ aberta: boolean; provider: AiProviderId | ""; apiKey: string; model: string }>({ aberta: false, provider: "", apiKey: "", model: "" });
  const [novo, setNovo] = useState<{ name: string; departmentId: string; instructions: string; model: string } | null>(null);
  const [agentes, setAgentes] = useState<WaAgent[]>([]);

  const carregar = useCallback(async () => {
    try {
      const r = (await api.whatsapp.getAi()) as Dados;
      r.catalogo = r.catalogo || [];
      r.agents = r.agents || [];
      setD(r);
      setS(r.settings);
      setAgentes(r.agents);
      setChave((c) => ({ ...c, provider: r.provider.provider, model: r.provider.model }));
    } catch (e) {
      setMsg({ ok: false, t: e instanceof ApiError ? e.message : "Não deu para carregar a IA." });
    }
    api.whatsapp
      .getTeam()
      .then((t) => setDeps(t.departments))
      .catch(() => setDeps([]));
  }, []);
  useEffect(() => {
    void carregar();
  }, [carregar]);

  const flash = (ok: boolean, t: string) => {
    setMsg({ ok, t });
    window.setTimeout(() => setMsg((m) => (m?.t === t ? null : m)), 3500);
  };

  const salvar = async (parcial: Partial<AiSettings>, aviso = "Salvo.") => {
    if (!s) return;
    setS({ ...s, ...parcial } as AiSettings);
    try {
      setS(await api.whatsapp.saveAiSettings(parcial));
      flash(true, aviso);
      if (parcial.custos || parcial.modelos) {
        const r = (await api.whatsapp.getAi()) as Dados;
        r.catalogo = r.catalogo || [];
        setD(r);
      }
    } catch (e) {
      flash(false, e instanceof ApiError ? e.message : "Não deu para salvar.");
      void carregar();
    }
  };

  const salvarAgente = async (a: WaAgent) => {
    setBusy(a.id);
    try {
      const t = await api.whatsapp.updateAgent(a.id, { name: a.name, instructions: a.instructions, departmentId: a.departmentId, active: a.active, model: a.model || "" });
      setAgentes(t.agents || []);
      flash(true, `${a.name} salvo.`);
    } catch (e) {
      flash(false, e instanceof ApiError ? e.message : "Não deu para salvar o agente.");
    } finally {
      setBusy("");
    }
  };

  const criarAgente = async () => {
    if (!novo) return;
    setBusy("novo");
    try {
      const t = await api.whatsapp.createAgent({ name: novo.name, instructions: novo.instructions, departmentId: novo.departmentId || null, active: true, model: novo.model });
      setAgentes(t.agents || []);
      setNovo(null);
      flash(true, "Agente criado. Ele já entra na fila do setor.");
    } catch (e) {
      flash(false, e instanceof ApiError ? e.message : "Não deu para criar o agente.");
    } finally {
      setBusy("");
    }
  };

  const apagarAgente = async (a: WaAgent) => {
    if (!window.confirm(`Apagar o agente ${a.name}? As conversas dele voltam para a fila do setor.`)) return;
    try {
      const t = await api.whatsapp.deleteAgent(a.id);
      setAgentes(t.agents || []);
      flash(true, "Agente apagado.");
    } catch (e) {
      flash(false, e instanceof ApiError ? e.message : "Não deu para apagar.");
    }
  };

  const salvarChave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chave.provider) return;
    setBusy("chave");
    try {
      await api.whatsapp.saveAiProvider({ provider: chave.provider as AiProviderId, apiKey: chave.apiKey || undefined, model: chave.model });
      const t = await api.whatsapp.testAi();
      flash(t.ok, t.ok ? "Chave salva e testada: a IA respondeu." : `Chave salva, mas o teste falhou: ${t.error}`);
      setChave((c) => ({ ...c, aberta: false, apiKey: "" }));
      void carregar();
    } catch (err) {
      flash(false, err instanceof ApiError ? err.message : "Não deu para salvar a chave.");
    } finally {
      setBusy("");
    }
  };

  const nomeSetor = (id: string | null) => (id ? deps.find((x) => x.id === id)?.name || "Setor" : "Triagem (primeiro contato)");
  const g = d?.gastos;
  const teto = g?.tetoCents || 0;
  const precosEditaveis = useMemo(() => (d?.catalogo || []).filter((m) => m.sugerido || m.fonte === "clinica" || m.modelo === d?.modeloPadrao), [d]);

  if (!d || !s) return <div className="page iac">{msg ? <p className="iac-msg is-err">{msg.t}</p> : <p className="iac-wait">Carregando a IA da clínica…</p>}</div>;

  const pw = s.permissoes.whatsapp;
  const pm = s.permissoes.medico;
  const dolar = s.custos.dolar;
  const prov = d.provider.providers.find((p) => p.id === d.provider.provider);

  return (
    <div className="page iac">
      <header className="iac-hero">
        <span className="iac-selo">
          <Sparkles size={24} />
        </span>
        <h1>IA da clínica</h1>
        <p>Cada IA com o seu modelo, o que ela pode fazer e quanto ela gasta. A chave é da clínica: o dinheiro vai direto para o provedor.</p>
        <div className={`iac-chave${d.provider.configured ? " is-ok" : ""}`}>
          <KeyRound size={15} />
          {d.provider.configured ? (
            <span>
              {prov?.label || d.provider.provider} · chave salva · padrão <strong>{d.modeloPadrao}</strong>
            </span>
          ) : (
            <span>Sem chave de IA. Nada funciona até pôr uma.</span>
          )}
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setChave((c) => ({ ...c, aberta: !c.aberta }))}>
            {chave.aberta ? "Fechar" : d.provider.configured ? "Trocar chave" : "Pôr a chave"}
          </button>
        </div>
        {chave.aberta && (
          <form className="iac-chave-form" onSubmit={(e) => void salvarChave(e)}>
            <label>
              <span>Provedor</span>
              <select className="select" value={chave.provider} onChange={(e) => setChave({ ...chave, provider: e.target.value as AiProviderId, model: "" })}>
                <option value="">Escolha…</option>
                {d.provider.providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Chave de API</span>
              <input className="input" type="password" autoComplete="off" value={chave.apiKey} placeholder={d.provider.hasApiKey && chave.provider === d.provider.provider ? "Em branco = manter a salva" : "Cole a chave"} onChange={(e) => setChave({ ...chave, apiKey: e.target.value })} />
            </label>
            <label>
              <span>Modelo padrão</span>
              <input className="input" value={chave.model} placeholder={d.provider.providers.find((p) => p.id === chave.provider)?.defaultModel || ""} onChange={(e) => setChave({ ...chave, model: e.target.value })} />
            </label>
            <button type="submit" className="btn btn-primary" disabled={!chave.provider || busy === "chave"}>
              <Save size={15} /> {busy === "chave" ? "Testando…" : "Salvar e testar"}
            </button>
          </form>
        )}
      </header>

      {msg && (
        <p className={`iac-msg ${msg.ok ? "is-ok" : "is-err"}`} role="status">
          {msg.ok && <CheckCircle2 size={14} />} {msg.t}
        </p>
      )}

      <div className="iac-numeros">
        <ClinicStat icon="wallet" tone="lilas" label="Gasto este mês" value={formatCurrency(g?.mesCents || 0)} sub={`mês passado: ${formatCurrency(g?.mesAnteriorCents || 0)}`} hero />
        <ClinicStat icon="chat" tone="azul" label="Chamadas à IA" value={String(g?.chamadas || 0)} sub={`${((g?.tokens.entrada || 0) + (g?.tokens.saida || 0)).toLocaleString("pt-BR")} tokens`} />
        <ClinicStat
          icon="target"
          tone="ambar"
          label="Teto do mês"
          value={teto ? formatCurrency(teto) : "Sem teto"}
          sub={teto ? `${Math.round(((g?.mesCents || 0) / teto) * 100)}% usado` : "A IA não para sozinha"}
          bar={teto ? Math.min(1, (g?.mesCents || 0) / teto) : undefined}
        />
        <ClinicStat icon="currency" tone="menta" label="Dólar usado na conta" value={`R$ ${dolar.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}`} sub="Os provedores cobram em dólar" />
      </div>

      <h2 className="iac-titulo">Suas IAs</h2>
      <div className="iac-grade">
        {/* WhatsApp geral */}
        <section className="iac-card">
          <span className="iac-card-selo t-menta">
            <MessageCircle size={22} />
          </span>
          <h3>Atendimento no WhatsApp</h3>
          <p>Responde pacientes. É a base de todos os agentes.</p>
          <EscolhaModelo valor={s.modelos.whatsapp} padrao={d.modeloPadrao} catalogo={d.catalogo} uso="whatsapp" dolar={dolar} onChange={(m) => void salvar({ modelos: { ...s.modelos, whatsapp: m } }, "Modelo do WhatsApp salvo.")} />
          <div className="iac-sws">
            <Interruptor on={s.autoReply} titulo="Responder sozinha" texto="Sem isso, ela só sugere a resposta." onChange={(v) => void salvar({ autoReply: v })} />
            <Interruptor on={pw.precos} titulo="Falar preços" texto="Valores e sinal dos serviços." onChange={(v) => void salvar({ permissoes: { ...s.permissoes, whatsapp: { ...pw, precos: v } } })} />
            <Interruptor on={pw.linkAgendamento} titulo="Mandar link de agendamento" onChange={(v) => void salvar({ permissoes: { ...s.permissoes, whatsapp: { ...pw, linkAgendamento: v } } })} />
            <Interruptor on={pw.proximaConsulta} titulo="Dizer a próxima consulta" texto="Data e profissional do paciente." onChange={(v) => void salvar({ permissoes: { ...s.permissoes, whatsapp: { ...pw, proximaConsulta: v } } })} />
            <Interruptor on={pw.encaminharSetor} titulo="Passar para outro setor" onChange={(v) => void salvar({ permissoes: { ...s.permissoes, whatsapp: { ...pw, encaminharSetor: v } } })} />
          </div>
          <label className="iac-num">
            <span>Respostas por dia, no máximo</span>
            <input className="input" type="number" min={0} max={5000} defaultValue={s.maxRepliesPerDay} onBlur={(e) => Number(e.target.value) !== s.maxRepliesPerDay && void salvar({ maxRepliesPerDay: Number(e.target.value) })} />
          </label>
          <p className="iac-nunca">Sempre, sem exceção: não diagnostica, não indica remédio, emergência vai para o 192 e não pede documento.</p>
        </section>

        {/* Assistente do dentista */}
        <section className="iac-card">
          <span className="iac-card-selo t-lilas">
            <Stethoscope size={22} />
          </span>
          <h3>Assistente do dentista</h3>
          <p>O botão IA dentro do atendimento: o profissional conversa e decide.</p>
          <EscolhaModelo valor={s.modelos.medico} padrao={d.modeloPadrao} catalogo={d.catalogo} uso="medico" dolar={dolar} onChange={(m) => void salvar({ modelos: { ...s.modelos, medico: m } }, "Modelo do assistente salvo.")} />
          <div className="iac-sws">
            <Interruptor on={pm.ativo} titulo="Ligado" onChange={(v) => void salvar({ permissoes: { ...s.permissoes, medico: { ...pm, ativo: v } } })} />
            <Interruptor on={pm.profissional} disabled={!pm.ativo} titulo="Dentistas usam" onChange={(v) => void salvar({ permissoes: { ...s.permissoes, medico: { ...pm, profissional: v } } })} />
            <Interruptor on={pm.enfermagem} disabled={!pm.ativo} titulo="Auxiliar (ASB/TSB) usa" onChange={(v) => void salvar({ permissoes: { ...s.permissoes, medico: { ...pm, enfermagem: v } } })} />
            <Interruptor
              on={pm.dadosDaConsulta}
              disabled={!pm.ativo}
              titulo="Pode ler dados da consulta"
              texto="Idade, queixa, alergias, remédios e o rascunho do SOAP. Nunca nome nem documentos."
              onChange={(v) => void salvar({ permissoes: { ...s.permissoes, medico: { ...pm, dadosDaConsulta: v } } })}
            />
          </div>
          <p className="iac-nunca">A recepção nunca usa: o assistente vê dado clínico.</p>
        </section>

        {/* Agentes */}
        {agentes.map((a) => (
          <section key={a.id} className={`iac-card${a.active ? "" : " is-off"}`}>
            <span className="iac-card-selo t-azul">
              <Bot size={22} />
            </span>
            <input className="iac-nome" value={a.name} maxLength={40} aria-label="Nome do agente" onChange={(e) => setAgentes(agentes.map((x) => (x.id === a.id ? { ...x, name: e.target.value } : x)))} />
            <p>Agente do WhatsApp · {nomeSetor(a.departmentId)}</p>
            <label className="iac-campo">
              <span>Setor</span>
              <select className="select" value={a.departmentId || ""} onChange={(e) => setAgentes(agentes.map((x) => (x.id === a.id ? { ...x, departmentId: e.target.value || null } : x)))}>
                <option value="">Triagem (primeiro contato)</option>
                {deps.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            </label>
            <EscolhaModelo
              valor={a.model || ""}
              padrao={s.modelos.whatsapp || d.modeloPadrao}
              rotuloPadrao="O do WhatsApp"
              catalogo={d.catalogo}
              uso="whatsapp"
              dolar={dolar}
              onChange={(m) => setAgentes(agentes.map((x) => (x.id === a.id ? { ...x, model: m } : x)))}
            />
            <label className="iac-campo">
              <span>Instruções</span>
              <textarea className="textarea" rows={4} maxLength={4000} value={a.instructions} placeholder="Ex.: Você cuida do financeiro: boletos, recibos e reembolso." onChange={(e) => setAgentes(agentes.map((x) => (x.id === a.id ? { ...x, instructions: e.target.value } : x)))} />
            </label>
            <Interruptor on={a.active} titulo={a.active ? "Atendendo" : "Desligado"} onChange={(v) => setAgentes(agentes.map((x) => (x.id === a.id ? { ...x, active: v } : x)))} />
            <div className="iac-acoes">
              <button type="button" className="btn btn-primary btn-sm" disabled={busy === a.id} onClick={() => void salvarAgente(a)}>
                <Save size={14} /> {busy === a.id ? "Salvando…" : "Salvar"}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void apagarAgente(a)} aria-label={`Apagar ${a.name}`}>
                <Trash2 size={14} />
              </button>
            </div>
          </section>
        ))}

        {novo ? (
          <section className="iac-card is-novo">
            <span className="iac-card-selo t-azul">
              <Bot size={22} />
            </span>
            <input className="iac-nome" autoFocus value={novo.name} maxLength={40} placeholder="Nome do agente" onChange={(e) => setNovo({ ...novo, name: e.target.value })} />
            <label className="iac-campo">
              <span>Setor</span>
              <select className="select" value={novo.departmentId} onChange={(e) => setNovo({ ...novo, departmentId: e.target.value })}>
                <option value="">Triagem (primeiro contato)</option>
                {deps.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            </label>
            <EscolhaModelo valor={novo.model} padrao={s.modelos.whatsapp || d.modeloPadrao} rotuloPadrao="O do WhatsApp" catalogo={d.catalogo} uso="whatsapp" dolar={dolar} onChange={(m) => setNovo({ ...novo, model: m })} />
            <label className="iac-campo">
              <span>Instruções</span>
              <textarea className="textarea" rows={4} maxLength={4000} value={novo.instructions} placeholder="O que ele faz, como fala, o que não faz." onChange={(e) => setNovo({ ...novo, instructions: e.target.value })} />
            </label>
            <div className="iac-acoes">
              <button type="button" className="btn btn-primary btn-sm" disabled={!novo.name.trim() || busy === "novo"} onClick={() => void criarAgente()}>
                <Plus size={14} /> {busy === "novo" ? "Criando…" : "Criar agente"}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setNovo(null)}>
                Cancelar
              </button>
            </div>
          </section>
        ) : (
          <button type="button" className="iac-card iac-add" onClick={() => setNovo({ name: "", departmentId: "", instructions: "", model: "" })}>
            <span className="iac-card-selo t-azul">
              <Plus size={22} />
            </span>
            <h3>Novo agente</h3>
            <p>Uma IA para um setor: agendamento, financeiro, pós-consulta. Cada uma com o seu modelo.</p>
          </button>
        )}
      </div>

      <h2 className="iac-titulo">Custos</h2>
      <section className="iac-custos">
        <div className="iac-custos-topo">
          <label className="iac-num">
            <span>Dólar (R$)</span>
            <input className="input" type="number" step="0.01" min={1} max={50} defaultValue={dolar} onBlur={(e) => Number(e.target.value) !== dolar && void salvar({ custos: { ...s.custos, dolar: Number(e.target.value) } }, "Dólar atualizado.")} />
          </label>
          <label className="iac-num">
            <span>Teto por mês (R$, 0 = sem teto)</span>
            <input
              className="input"
              type="number"
              step="10"
              min={0}
              defaultValue={s.custos.tetoMensalReais}
              onBlur={(e) => Number(e.target.value) !== s.custos.tetoMensalReais && void salvar({ custos: { ...s.custos, tetoMensalReais: Number(e.target.value) } }, "Teto salvo. Ao chegar nele, a IA para até o mês virar.")}
            />
          </label>
        </div>

        {g && g.porUso.length > 0 && (
          <div className="iac-uso">
            {g.porUso.map((u) => (
              <div key={u.id}>
                <strong>{formatCurrency(u.cents)}</strong>
                <span>{u.nome}</span>
                <small>{u.chamadas} chamadas</small>
              </div>
            ))}
          </div>
        )}

        <table className="iac-precos">
          <caption>Preço por milhão de tokens, em dólar. Os da Anthropic são da tabela oficial; os outros, estimativa. Corrija se o seu contrato for outro.</caption>
          <thead>
            <tr>
              <th>Modelo</th>
              <th>Entrada</th>
              <th>Saída</th>
              <th>Fonte</th>
            </tr>
          </thead>
          <tbody>
            {precosEditaveis.map((m) => (
              <tr key={m.modelo}>
                <td className="mono">{m.modelo}</td>
                {(["in", "out"] as const).map((k) => (
                  <td key={k}>
                    <input
                      className="input mono"
                      type="number"
                      step="0.01"
                      min={0}
                      defaultValue={m[k]}
                      aria-label={`${k === "in" ? "Entrada" : "Saída"} de ${m.modelo}`}
                      onBlur={(e) => {
                        const v = Number(e.target.value);
                        if (v === m[k]) return;
                        const atual = s.custos.precos[m.modelo] || { in: m.in, out: m.out };
                        void salvar({ custos: { ...s.custos, precos: { ...s.custos.precos, [m.modelo]: { ...atual, [k]: v } } } }, "Preço atualizado.");
                      }}
                    />
                  </td>
                ))}
                <td>
                  <span className={`iac-fonte is-${m.fonte}`}>{m.fonte === "oficial" ? "Oficial" : m.fonte === "clinica" ? "Seu preço" : m.fonte === "estimativa" ? "Estimativa" : m.fonte === "local" ? "Local, grátis" : "Sem preço"}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="iac-nota">
          <Wallet size={14} /> O gasto também aparece no Financeiro. É uma estimativa pelos tokens: a fatura de verdade vem do provedor, no cartão da clínica.
        </p>
      </section>
    </div>
  );
};
