import { FormaPagamento } from "../components/FormaPagamento";
import { AssistenteIa } from "../components/AssistenteIa";
import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from "react";
import { Tabs, TabsList, TabsTab } from "@ui-sdk/react/tabs";
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import {
  BellRing,
  CalendarPlus,
  CircleCheck,
  Clock3,
  Copy,
  FileCheckCorner,
  FlaskConical,
  LogIn,
  MessageSquareText,
  Play,
  Plus,
  QrCode,
  Search,
  Stethoscope,
  Tv,
  UserMinus,
  UserPlus,
  Wallet,
  X,
} from "lucide-react";
import {
  api,
  formatCurrency,
  type AdminContextResponse,
  type CaixaHoje,
  type Exame,
  type FilaItem,
  type FilaResponse,
  type TarefaRecepcao,
} from "../lib/api";
import { navigate, useRoute } from "../lib/router";
import { nomeDaForma } from "../lib/pagamento";
import { SPACES, canSeeClinical, type Access } from "../lib/spaces";
import { ClinicStat } from "../components/ClinicStat";
import { EXAME_STATUS_LABEL } from "../components/ExamesPanel";

const PatientDrawer360 = lazy(() =>
  import("../components/PatientDrawer360").then((m) => ({ default: m.PatientDrawer360 })),
);

type Filtro = "clinica" | "agendados" | "atendidos" | "todos";

const STATUS_LABEL: Record<string, string> = {
  scheduled: "Agendado",
  confirmed: "Confirmado",
  waiting: "Aguardando",
  called: "Chamado",
  in_progress: "Em atendimento",
  completed: "Atendido",
  no_show: "Não aguardou",
  cancelled: "Cancelado",
};

const TASK_ICON: Record<TarefaRecepcao["kind"], React.ComponentType<{ size?: number }>> = {
  agendar_retorno: CalendarPlus,
  cobrar: Wallet,
  encaminhamento: MessageSquareText,
  exame_entregar: FileCheckCorner,
  exame_retorno: CalendarPlus,
};

function minutosDesde(iso: string | null, now: number) {
  if (!iso) return null;
  return Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000));
}

function espera(min: number | null) {
  if (min === null) return "";
  if (min < 1) return "agora";
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)}h${String(min % 60).padStart(2, "0")}`;
}

function hojeLongo(date: string) {
  const d = new Date(`${date}T12:00:00`);
  return d.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" });
}

const LIVE = new Set(["waiting", "called", "in_progress"]);

export const AdminAtendimentos: React.FC<{
  context: AdminContextResponse;
  space: Access;
  accesses: Access[];
}> = ({ context, space, accesses }) => {
  const isGestao = accesses.includes("gestao");
  const desk = space === "recepcao" || space === "gestao";
  const auxiliar = space === "enfermagem" || (space === "gestao" && isGestao);
  const doctor = space === "profissional" || (space === "gestao" && accesses.includes("profissional"));
  const clinical = canSeeClinical(accesses) && space !== "recepcao";
  const canAct = {
    chegou: accesses.includes("recepcao") || isGestao,
    chamar: accesses.includes("enfermagem") || accesses.includes("profissional") || isGestao,
    atender: accesses.includes("profissional") || isGestao,
  };

  const [fila, setFila] = useState<FilaResponse | null>(null);
  const [tasks, setTasks] = useState<TarefaRecepcao[]>([]);
  const [exams, setExams] = useState<Exame[]>([]);
  const [err, setErr] = useState("");
  const [toast, setToast] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [filtro, setFiltro] = useState<Filtro>("clinica");
  const [mine, setMine] = useState(space === "profissional");
  const [now, setNow] = useState(() => Date.now());
  const [addOpen, setAddOpen] = useState(false);
  const [payFor, setPayFor] = useState<{ item: FilaItem | null; task: TarefaRecepcao | null; amountCents: number } | null>(null);
  const [caixa, setCaixa] = useState<CaixaHoje | null>(null);
  const [drawer, setDrawer] = useState<{ patientId: string; appointmentId?: string } | null>(null);
  const { route } = useRoute();
  // /admin/atendimentos/<id>: o atendimento abre numa pagina propria, como no PEC.
  const pageId = route.kind === "admin" && route.section === "atendimentos" ? route.id : undefined;

  useEffect(() => setMine(space === "profissional"), [space]);

  const load = useCallback(async () => {
    try {
      const caixaOk = accesses.includes("recepcao") || isGestao;
      const [f, t, e, cx] = await Promise.all([
        api.fila.list(mine ? { mine: "1" } : undefined),
        caixaOk ? api.fila.tarefas().catch(() => ({ tasks: [] })) : Promise.resolve({ tasks: [] }),
        api.fila.exames({ open: "1" }).catch(() => ({ exams: [] })),
        caixaOk ? api.fila.caixaHoje().catch(() => null) : Promise.resolve(null),
      ]);
      setCaixa(cx);
      setFila(f);
      setTasks(t.tasks);
      setExams(e.exams);
      setErr("");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Erro ao carregar a fila.");
    }
  }, [mine, accesses, isGestao]);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => {
      setNow(Date.now());
      void load();
    }, 20000);
    return () => window.clearInterval(t);
  }, [load]);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(""), 3200);
    return () => window.clearTimeout(t);
  }, [toast]);

  const act = async (key: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(key);
    try {
      await fn();
      if (ok) setToast(ok);
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Não deu certo.");
    } finally {
      setBusy(null);
    }
  };

  const items = fila?.items || [];
  const counts = useMemo(() => {
    const c = { clinica: 0, agendados: 0, atendidos: 0, todos: items.length, naoAguardou: 0 };
    for (const i of items) {
      if (LIVE.has(i.status)) c.clinica += 1;
      if (i.status === "scheduled" || i.status === "confirmed") c.agendados += 1;
      if (i.status === "completed") c.atendidos += 1;
      if (i.status === "no_show") c.naoAguardou += 1;
    }
    return c;
  }, [items]);

  const esperaMedia = useMemo(() => {
    const waits = items.filter((i) => i.status === "waiting" || i.status === "called").map((i) => minutosDesde(i.arrivedAt, now) || 0);
    if (!waits.length) return null;
    return Math.round(waits.reduce((a, b) => a + b, 0) / waits.length);
  }, [items, now]);

  const visiveis = items.filter((i) => {
    if (filtro === "clinica") return LIVE.has(i.status);
    if (filtro === "agendados") return i.status === "scheduled" || i.status === "confirmed";
    if (filtro === "atendidos") return i.status === "completed" || i.status === "no_show";
    return true;
  });

  const cobrarPor = useMemo(() => {
    const m = new Map<string, TarefaRecepcao>();
    for (const t of tasks) if (t.kind === "cobrar" && !t.doneAt && t.appointmentId) m.set(t.appointmentId, t);
    return m;
  }, [tasks]);

  const tarefasAbertas = tasks.filter((t) => !t.doneAt);
  const tarefasFeitas = tasks.filter((t) => t.doneAt);
  const examesRecepcao = exams.filter((e) => e.status === "avaliado");
  const examesAvaliar = exams.filter((e) => e.status === "chegou");

  const sp = SPACES[space];

  const atender = async (i: FilaItem) => {
    if (!i.patient) return;
    await act(i.id, () => (i.status === "in_progress" ? Promise.resolve() : api.fila.iniciar(i.id)));
    navigate(`/admin/atendimentos/${encodeURIComponent(i.id)}`);
  };

  if (pageId) {
    const item = fila?.items.find((x) => x.id === pageId);
    const voltar = () => navigate("/admin/atendimentos");
    if (!fila) {
      return (
        <div className="page at-page">
          <p className="at-wait">Abrindo o atendimento…</p>
        </div>
      );
    }
    if (!item?.patient || !doctor) {
      return (
        <div className="page at-page">
          <div className="at-missing">
            <strong>{!doctor ? "Este atendimento é do consultório." : "Atendimento não encontrado na fila de hoje."}</strong>
            <button type="button" className="btn btn-secondary btn-sm" onClick={voltar}>
              Voltar para a fila
            </button>
          </div>
        </div>
      );
    }
    return (
      <div className="page at-page at-page-atend">
        <Suspense fallback={<div className="panel" style={{ minHeight: 420, padding: 24 }}>Abrindo prontuário…</div>}>
          <PatientDrawer360
            asPage
            patientId={item.patient.id}
            context={context}
            onClose={voltar}
            onChanged={() => void load()}
            atendimento={{
              appointmentId: item.id,
              onFinished: () => setToast("Atendimento finalizado. A recepção já recebeu o desfecho."),
            }}
          />
        </Suspense>
        <AssistenteIa appointmentId={item.id} />
        {toast && (
          <div className="at-toast" role="status">
            {toast}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="page at-page">
      <div className="page-head">
        <div className="page-head-copy">
          <h1 className="page-title">{space === "profissional" ? "Minha fila" : "Atendimentos do dia"}</h1>
          <p className="page-sub">{fila ? hojeLongo(fila.date) : "Carregando fila do dia"}</p>
        </div>
        <div className="page-actions">
          {accesses.includes("profissional") && space !== "recepcao" && (
            <Tabs value={mine ? "mine" : "all"} onValueChange={(v) => v && setMine(v === "mine")}>
              <TabsList aria-label="De quem é a fila">
                <TabsTab value="mine">Minha fila</TabsTab>
                <TabsTab value="all">Todos</TabsTab>
              </TabsList>
            </Tabs>
          )}
          {(space === "gestao" || space === "recepcao") && (
            <a className="btn btn-secondary" href={`/tv/${context.clinic.slug}`} target="_blank" rel="noopener noreferrer">
              <Tv size={16} aria-hidden="true" /> TV
            </a>
          )}
          {desk && canAct.chegou && (
            <button type="button" className="btn btn-primary" onClick={() => setAddOpen(true)}>
              <UserPlus size={16} aria-hidden="true" /> Adicionar à fila
            </button>
          )}
        </div>
      </div>

      {err && (
        <div className="p360-feedback-err" role="alert" onClick={() => setErr("")}>
          {err}
        </div>
      )}

      <div className="at-kpis">
        <ClinicStat
          icon="armchair"
          tone="azul"
          label="Na clínica agora"
          value={counts.clinica}
          sub={esperaMedia !== null ? `espera média ${espera(esperaMedia)}` : "ninguém esperando"}
          active={filtro === "clinica"}
          onClick={() => setFiltro("clinica")}
        />
        <ClinicStat
          icon="calendarDots"
          tone="lilas"
          label="Ainda vão chegar"
          value={counts.agendados}
          sub="agendados para hoje"
          active={filtro === "agendados"}
          onClick={() => setFiltro("agendados")}
        />
        <ClinicStat
          icon="checkCircle"
          tone="menta"
          label="Atendidos"
          value={counts.atendidos}
          total={counts.todos || undefined}
          sub={counts.naoAguardou ? `${counts.naoAguardou} não aguardou` : "nenhuma desistência"}
          bar={counts.todos ? counts.atendidos / counts.todos : 0}
          barLabel={counts.todos ? `${Math.round((counts.atendidos / counts.todos) * 100)}%` : "0%"}
          active={filtro === "atendidos"}
          onClick={() => setFiltro("atendidos")}
        />
        {desk ? (
          <ClinicStat
            icon="clipboard"
            tone="agua"
            label="Tarefas da recepção"
            value={tarefasAbertas.length}
            sub={examesRecepcao.length ? `${examesRecepcao.length} exame(s) com recado` : "retornos, cobranças e recados"}
          />
        ) : space === "enfermagem" ? (
          <ClinicStat
            icon="tooth"
            tone="rosa"
            label="Em atendimento"
            value={items.filter((i) => i.status === "in_progress").length}
            sub="pacientes nas cadeiras agora"
          />
        ) : (
          <ClinicStat icon="flask" tone="agua" label="Exames para avaliar" value={examesAvaliar.length} sub="resultados que já chegaram" />
        )}
      </div>

      <div className={`at-grid${desk || doctor ? "" : " is-single"}`}>
        <section className="panel at-fila" aria-label="Fila">
          <div className="at-fila-head">
            <Tabs value={filtro} onValueChange={(v) => v && setFiltro(v as Filtro)}>
              <TabsList aria-label="Filtrar fila">
                {(
                  [
                    ["clinica", "Na clínica", counts.clinica],
                    ["agendados", "Agendados", counts.agendados],
                    ["atendidos", "Atendidos", counts.atendidos + counts.naoAguardou],
                    ["todos", "Todos", counts.todos],
                  ] as Array<[Filtro, string, number]>
                ).map(([k, label, n]) => (
                  <TabsTab key={k} value={k}>
                    {label} <span className="at-count">{n}</span>
                  </TabsTab>
                ))}
              </TabsList>
            </Tabs>
          </div>

          {!fila ? (
            <div style={{ padding: "12px 16px", display: "grid", gap: 10 }} aria-busy="true">
              <div className="sk sk-row" />
              <div className="sk sk-row" />
              <div className="sk sk-row" />
            </div>
          ) : visiveis.length === 0 ? (
            <div className="at-empty">
              <Clock3 size={22} />
              <strong>{filtro === "clinica" ? "Ninguém esperando agora." : "Nada por aqui."}</strong>
              <span>
                {filtro === "clinica"
                  ? desk
                    ? "Quando o paciente chegar, marque “Chegou” na lista de agendados ou adicione quem veio sem hora."
                    : "Assim que a recepção registrar a chegada, o paciente aparece aqui."
                  : "Troque o filtro para ver o resto do dia."}
              </span>
            </div>
          ) : (
            <ol className="at-list">
              {visiveis.map((i) => {
                const waitMin = i.status === "waiting" || i.status === "called" ? minutosDesde(i.arrivedAt, now) : null;
                const late = waitMin !== null && waitMin >= 30;
                const cobrar = cobrarPor.get(i.id);
                // Quanto falta o paciente pagar por esta consulta (preço menos sinal e o que já entrou).
                const falta = i.priceCents != null ? Math.max(0, i.priceCents - (i.paidCents || 0)) : 0;
                const pago = (i.paidCents || 0) > 0 && falta === 0;
                return (
                  <li key={i.id} className={`at-row st-${i.status}`}>
                    <div className="at-time">
                      <strong className="mono">{i.channel === "demanda" ? "—" : i.time}</strong>
                      <span>{i.channel === "demanda" ? "sem hora" : "agendado"}</span>
                    </div>
                    <div className="at-who">
                      <button
                        type="button"
                        className="at-name"
                        onClick={() => i.patient && setDrawer({ patientId: i.patient.id, appointmentId: i.status === "in_progress" && canAct.atender ? i.id : undefined })}
                      >
                        {i.patient?.name || "Paciente"}
                      </button>
                      <div className="at-meta">
                        <span>
                          {i.service} · {i.professional.name}
                        </span>
                        {desk && pago && <span className="at-tag is-pago">pago ✓</span>}
                        {clinical && i.allergies && !/^(nenhum|nega)/i.test(i.allergies) && <span className="at-tag is-hot">alergia: {i.allergies}</span>}
                      </div>
                      {clinical && i.chiefComplaint && (
                        <div className="at-vitals">
                          <em>“{i.chiefComplaint}”</em>
                        </div>
                      )}
                    </div>
                    <div className="at-state">
                      <span className={`at-pill st-${i.status}`}>{STATUS_LABEL[i.status] || i.status}</span>
                      {waitMin !== null && <span className={`at-wait${late ? " is-late" : waitMin >= 10 ? " is-warn" : ""}`}>há {espera(waitMin)}</span>}
                      {i.status === "called" && i.calledRoom && <span className="at-wait">{i.calledRoom}</span>}
                      {i.desfecho?.tipo === "retorno" && <span className="at-wait">retorno {i.desfecho.retornoDias}d</span>}
                    </div>
                    <div className="at-actions">
                      {desk && canAct.chegou && (i.status === "waiting" || i.status === "called") && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm at-icon-only"
                          title="Não aguardou"
                          aria-label={`${i.patient?.name || "Paciente"} não aguardou`}
                          disabled={busy === i.id}
                          onClick={() => void act(i.id, () => api.fila.naoAguardou(i.id), "Marcado como não aguardou.")}
                        >
                          <UserMinus size={15} />
                        </button>
                      )}
                      {desk && canAct.chegou && (i.status === "scheduled" || i.status === "confirmed") && (
                        <button type="button" className="btn btn-secondary btn-sm" disabled={busy === i.id} onClick={() => void act(i.id, () => api.admin.checkinAppointment(i.id), `${i.patient?.name || "Paciente"} na fila.`)}>
                          <LogIn size={14} /> Chegou
                        </button>
                      )}
                      {(doctor || auxiliar) && canAct.chamar && (i.status === "waiting" || i.status === "called") && (
                        <button type="button" className="btn btn-secondary btn-sm" disabled={busy === i.id} onClick={() => void act(i.id, () => api.fila.chamar(i.id), `Chamado na TV: ${i.patient?.name || ""}`)}>
                          <BellRing size={14} /> {i.status === "called" ? "Rechamar" : "Chamar"}
                        </button>
                      )}
                      {doctor && canAct.atender && (i.status === "waiting" || i.status === "called" || i.status === "in_progress") && (
                        <button type="button" className="btn btn-primary btn-sm" disabled={busy === i.id} onClick={() => void atender(i)}>
                          {i.status === "in_progress" ? <Stethoscope size={14} /> : <Play size={14} />}
                          {i.status === "in_progress" ? "Continuar" : "Atender"}
                        </button>
                      )}
                      {desk && cobrar ? (
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => setPayFor({ item: i, task: cobrar, amountCents: cobrar.amountCents })}>
                          <Wallet size={14} /> Receber {formatCurrency(cobrar.amountCents)}
                        </button>
                      ) : (
                        desk &&
                        i.patient &&
                        falta > 0 &&
                        i.status !== "no_show" && (
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setPayFor({ item: i, task: null, amountCents: falta })} title="Cobrar no Pix, dinheiro ou cartão">
                            <Wallet size={14} /> Receber {formatCurrency(falta)}
                          </button>
                        )
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </section>

        {(desk || doctor) && (
          <aside className="at-side">
            {desk && !caixa && (
              <section className="panel at-caixa" aria-label="Caixa de hoje" aria-busy="true">
                <header className="at-side-head">
                  <h2>
                    <Wallet size={16} /> Caixa de hoje
                  </h2>
                  <strong className="at-caixa-total mono">—</strong>
                </header>
                <div className="at-caixa-formas">
                  {(["dinheiro", "pix", "cartao_debito", "cartao_credito"] as const).map((m) => (
                    <div key={m}>
                      <span>{m === "cartao_debito" ? "Débito" : m === "cartao_credito" ? "Crédito" : nomeDaForma(m)}</span>
                      <strong className="mono">—</strong>
                    </div>
                  ))}
                </div>
                <p className="at-side-empty">Carregando recebimentos…</p>
                <p className="at-hint">Dinheiro é o que tem que estar na gaveta no fim do dia.</p>
              </section>
            )}
            {desk && caixa && (
              <section className="panel at-caixa" aria-label="Caixa de hoje">
                <header className="at-side-head">
                  <h2>
                    <Wallet size={16} /> Caixa de hoje
                  </h2>
                  <strong className="at-caixa-total mono">{formatCurrency(caixa.totalCents)}</strong>
                </header>
                <div className="at-caixa-formas">
                  {(["dinheiro", "pix", "cartao_debito", "cartao_credito"] as const).map((m) => (
                    <div key={m} className={(caixa.porForma[m] || 0) > 0 ? "is-on" : ""}>
                      <span>{m === "cartao_debito" ? "Débito" : m === "cartao_credito" ? "Crédito" : nomeDaForma(m)}</span>
                      <strong className="mono">{formatCurrency(caixa.porForma[m] || 0)}</strong>
                    </div>
                  ))}
                </div>
                {caixa.itens.length === 0 ? (
                  <p className="at-side-empty">Nada recebido hoje ainda. Use o botão Receber na fila.</p>
                ) : (
                  <ul className="at-caixa-lista">
                    {caixa.itens.slice(0, 6).map((x) => (
                      <li key={x.id}>
                        <span className="mono">{x.hora}</span>
                        <span className="at-caixa-quem">
                          {x.paciente.replace(/^Consulta · /, "")}
                          <em>{x.sinal ? "sinal no site" : nomeDaForma(x.method)}</em>
                        </span>
                        <strong className="mono">+{formatCurrency(x.amountCents)}</strong>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="at-hint">Dinheiro é o que tem que estar na gaveta no fim do dia.</p>
              </section>
            )}

            {desk && (
              <section className="panel at-tasks" aria-label="Tarefas da recepção">
                <header className="at-side-head">
                  <h2>Para a recepção fazer</h2>
                  <span className="at-count">{tarefasAbertas.length}</span>
                </header>
                {tarefasAbertas.length === 0 ? (
                  <p className="at-side-empty">
                    <CircleCheck size={18} /> Tudo em dia. O que o profissional pedir no fim da consulta aparece aqui.
                  </p>
                ) : (
                  <ul className="at-task-list">
                    {tarefasAbertas.map((t) => {
                      const Icon = TASK_ICON[t.kind] || MessageSquareText;
                      return (
                        <li key={t.id} className={`at-task k-${t.kind}`}>
                          <span className="at-task-icon" aria-hidden="true">
                            <Icon size={16} />
                          </span>
                          <div className="at-task-body">
                            <strong>{t.title}</strong>
                            <span>
                              {t.patient?.name || ""}
                              {t.dueDate && t.kind === "agendar_retorno" ? ` · até ${new Date(`${t.dueDate}T12:00:00`).toLocaleDateString("pt-BR", { day: "2-digit", month: "short" })}` : ""}
                            </span>
                            {t.detail && <em>“{t.detail}”</em>}
                          </div>
                          <div className="at-task-actions">
                            {t.kind === "cobrar" ? (
                              <button type="button" className="btn btn-primary btn-sm" onClick={() => setPayFor({ item: items.find((x) => x.id === t.appointmentId) || null, task: t, amountCents: t.amountCents })}>
                                {formatCurrency(t.amountCents)}
                              </button>
                            ) : t.kind === "agendar_retorno" || t.kind === "exame_retorno" ? (
                              <button type="button" className="btn btn-secondary btn-sm" onClick={() => navigate("/admin/agenda")}>
                                Agendar
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm at-icon-only"
                              title="Feito"
                              aria-label={`Marcar como feito: ${t.title}`}
                              disabled={busy === t.id}
                              onClick={() => void act(t.id, () => api.fila.concluirTarefa(t.id), "Tarefa concluída.")}
                            >
                              <CircleCheck size={16} />
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {tarefasFeitas.length > 0 && <p className="at-done-line">{tarefasFeitas.length} feita(s) hoje</p>}
              </section>
            )}

            <section className="panel at-exams" aria-label="Exames">
              <header className="at-side-head">
                <h2>
                  <FlaskConical size={16} /> {desk && !doctor ? "Exames da clínica" : "Exames que chegaram"}
                </h2>
                <span className="at-count">{desk && !doctor ? exams.length : examesAvaliar.length}</span>
              </header>
              {(desk && !doctor ? exams : examesAvaliar).length === 0 ? (
                <p className="at-side-empty">Nenhum exame em aberto.</p>
              ) : (
                <ul className="at-exam-list">
                  {(desk && !doctor ? exams : examesAvaliar).slice(0, 12).map((e) => (
                    <li key={e.id}>
                      <button type="button" className="at-exam" onClick={() => setDrawer({ patientId: e.patient.id })}>
                        <span className={`ex-dot s-${e.status}`} aria-hidden="true" />
                        <span className="at-exam-text">
                          <strong>{e.patient.name}</strong>
                          <span>{e.name}</span>
                          {e.recado && <em>“{e.recado}”</em>}
                        </span>
                        <span className={`ex-status s-${e.status}`}>{EXAME_STATUS_LABEL[e.status].split(" · ")[0]}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </aside>
        )}
      </div>

      {toast && (
        <div className="at-toast" role="status">
          {toast}
        </div>
      )}

      {addOpen && (
        <AddFilaModal
          context={context}
          onClose={() => setAddOpen(false)}
          onDone={(name) => {
            setAddOpen(false);
            setFiltro("clinica");
            setToast(`${name} entrou na fila.`);
            void load();
          }}
        />
      )}

      {payFor && (
        <PagamentoModal
          item={payFor.item}
          task={payFor.task}
          amountCents={payFor.amountCents}
          onClose={() => setPayFor(null)}
          onDone={() => {
            setPayFor(null);
            setToast("Pagamento registrado no caixa.");
            void load();
          }}
        />
      )}

      {drawer && (
        <Suspense fallback={null}>
          <PatientDrawer360
            patientId={drawer.patientId}
            context={context}
            onClose={() => setDrawer(null)}
            onChanged={() => void load()}
            atendimento={drawer.appointmentId ? { appointmentId: drawer.appointmentId, onFinished: () => setToast("Atendimento finalizado. A recepção já recebeu o desfecho.") } : null}
          />
        </Suspense>
      )}
    </div>
  );
};

/* ------------------------------------------------------------------ Modais */

const Sheet: React.FC<{ title: string; sub?: string; onClose: () => void; children: React.ReactNode; wide?: boolean }> = ({ title, sub, onClose, children, wide }) => (
  <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogBackdrop className="at-modal-backdrop" />
    <DialogContent className={`at-modal${wide ? " is-wide" : ""}`} aria-label={title}>
      <header className="at-modal-head">
        <div>
          <DialogTitle>{title}</DialogTitle>
          {sub && <p>{sub}</p>}
        </div>
        <button type="button" className="pulso-icon-btn" onClick={onClose} aria-label="Fechar">
          <X size={18} />
        </button>
      </header>
      {children}
    </DialogContent>
  </Dialog>
);

const AddFilaModal: React.FC<{ context: AdminContextResponse; onClose: () => void; onDone: (name: string) => void }> = ({ context, onClose, onDone }) => {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Array<{ id: string; name: string; phone: string }>>([]);
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(null);
  const [novo, setNovo] = useState({ name: "", phone: "" });
  const [profId, setProfId] = useState(context.professionals[0]?.id || "");
  const [serviceId, setServiceId] = useState("");
  const [motivo, setMotivo] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2 || picked) {
      setResults([]);
      return;
    }
    const t = window.setTimeout(async () => {
      try {
        const r = (await api.admin.listPatients({ search: term, limit: 6 } as never)) as { patients?: Array<{ id: string; name: string; phone: string }> };
        setResults((r.patients || []).slice(0, 6));
      } catch {
        setResults([]);
      }
    }, 200);
    return () => window.clearTimeout(t);
  }, [q, picked]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      const body = picked
        ? { patientId: picked.id, professionalId: profId, serviceId: serviceId || undefined, queixa: motivo }
        : { name: novo.name || q, phone: novo.phone, professionalId: profId, serviceId: serviceId || undefined, queixa: motivo };
      const r = await api.fila.add(body);
      onDone(r.item.patient?.name || "Paciente");
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : "Não deu para adicionar.");
      setBusy(false);
    }
  };

  return (
    <Sheet title="Adicionar à fila" sub="Paciente que chegou sem hora marcada (demanda espontânea)." onClose={onClose}>
      <form className="at-modal-body" onSubmit={submit}>
        {picked ? (
          <div className="at-picked">
            <span className="at-picked-avatar">{picked.name.slice(0, 1)}</span>
            <strong>{picked.name}</strong>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPicked(null)}>
              Trocar
            </button>
          </div>
        ) : (
          <>
            <label className="field-label" htmlFor="af-q">
              Paciente
            </label>
            <div className="at-search">
              <Search size={15} />
              <input id="af-q" className="input" autoFocus placeholder="Buscar por nome ou telefone" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            {results.length > 0 && (
              <ul className="at-results">
                {results.map((p) => (
                  <li key={p.id}>
                    <button type="button" onClick={() => setPicked({ id: p.id, name: p.name })}>
                      <strong>{p.name}</strong>
                      <span className="mono">{p.phone}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {q.trim().length >= 2 && (
              <div className="at-new">
                <span className="at-new-label">
                  <Plus size={14} /> Paciente novo
                </span>
                <div className="at-two">
                  <input className="input" placeholder="Nome completo" value={novo.name || q} onChange={(e) => setNovo({ ...novo, name: e.target.value })} />
                  <input className="input mono" placeholder="(11) 99999-9999" inputMode="tel" value={novo.phone} onChange={(e) => setNovo({ ...novo, phone: e.target.value })} />
                </div>
              </div>
            )}
          </>
        )}

        <div className="at-two">
          <div>
            <label className="field-label" htmlFor="af-prof">
              Profissional
            </label>
            <select id="af-prof" className="select" value={profId} onChange={(e) => setProfId(e.target.value)} required>
              {context.professionals.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="af-serv">
              Serviço
            </label>
            <select id="af-serv" className="select" value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
              <option value="">Demanda espontânea</option>
              {context.services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {s.priceCents ? ` · ${formatCurrency(s.priceCents)}` : ""}
                </option>
              ))}
            </select>
          </div>
        </div>
        <label className="field-label" htmlFor="af-mot">
          Motivo da visita (opcional)
        </label>
        <input id="af-mot" className="input" value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Como o paciente contou na recepção" />
        {err && <div className="p360-feedback-err">{err}</div>}
        <footer className="at-modal-foot">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || (!picked && q.trim().length < 2)}>
            <UserPlus size={16} /> {busy ? "Adicionando…" : "Colocar na fila"}
          </button>
        </footer>
      </form>
    </Sheet>
  );
};

const PagamentoModal: React.FC<{ item: FilaItem | null; task: TarefaRecepcao | null; amountCents: number; onClose: () => void; onDone: () => void }> = ({
  item,
  task,
  amountCents,
  onClose,
  onDone,
}) => {
  const [method, setMethod] = useState("");
  const [valor, setValor] = useState((amountCents / 100).toFixed(2).replace(".", ","));
  const [recebido, setRecebido] = useState("");
  const [pix, setPix] = useState<{ transactionId: string; payload: string; qrDataUrl: string; amountCents: number } | null>(null);
  const [copiado, setCopiado] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const apptId = task?.appointmentId || item?.id || "";
  const paraCentavos = (t: string) => Math.round(parseFloat(t.replace(/\./g, "").replace(",", ".")) * 100) || 0;
  const cents = paraCentavos(valor);
  const recebidoCents = paraCentavos(recebido);
  const troco = method === "dinheiro" && recebidoCents > cents ? recebidoCents - cents : 0;
  // Mudou valor ou forma depois de gerar o QR: o QR antigo não vale mais.
  useEffect(() => setPix((p) => (p && (method !== "pix" || p.amountCents !== cents) ? null : p)), [method, cents]);

  const gerarPix = async () => {
    if (cents < 100) {
      setErr("Informe o valor (mínimo R$ 1,00).");
      return;
    }
    setBusy(true);
    setErr("");
    try {
      const r = await api.fila.pix(apptId, cents);
      setPix({ transactionId: r.transactionId, ...r.pix });
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : "Não deu para gerar o Pix.");
    } finally {
      setBusy(false);
    }
  };

  const copiar = () => {
    if (!pix) return;
    navigator.clipboard?.writeText(pix.payload).catch(() => {});
    setCopiado(true);
    window.setTimeout(() => setCopiado(false), 1800);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cents || cents <= 0) {
      setErr("Informe o valor recebido.");
      return;
    }
    if (method === "dinheiro" && recebido && recebidoCents < cents) {
      setErr("O valor entregue é menor que o da consulta.");
      return;
    }
    setBusy(true);
    try {
      await api.fila.pagamento(apptId, pix ? { method: "pix", transactionId: pix.transactionId } : { method, amountCents: cents });
      onDone();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : "Não deu para registrar.");
      setBusy(false);
    }
  };

  const rotulo = !method ? "Escolha a forma" : method === "pix" ? (pix ? "Pix caiu, confirmar" : "Já caiu na chave, confirmar") : "Confirmar recebimento";

  return (
    <Sheet title="Receber pela consulta" sub={`${task?.patient?.name || item?.patient?.name || ""}${item ? ` · ${item.service}` : ""}`} onClose={onClose}>
      <form className="at-modal-body" onSubmit={submit}>
        <span className="field-label">Forma de pagamento</span>
        <FormaPagamento valor={method} onChange={setMethod} />
        <label className="field-label" htmlFor="pg-v">
          Valor da consulta (R$)
        </label>
        <input id="pg-v" className="input mono at-money" inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value)} />
        {item && (item.paidCents || 0) > 0 && <p className="at-hint">Já entrou {formatCurrency(item.paidCents || 0)} (sinal ou parte paga). O valor acima é o que falta.</p>}

        {method === "dinheiro" && (
          <div className="pg-troco">
            <label className="field-label" htmlFor="pg-r">
              Paciente entregou (R$)
            </label>
            <input id="pg-r" className="input mono" inputMode="decimal" placeholder="opcional, para calcular o troco" value={recebido} onChange={(e) => setRecebido(e.target.value)} />
            {troco > 0 && (
              <p className="pg-troco-valor">
                Troco: <strong className="mono">{formatCurrency(troco)}</strong>
              </p>
            )}
          </div>
        )}

        {method === "pix" && !pix && (
          <button type="button" className="btn btn-secondary" disabled={busy || cents < 100} onClick={() => void gerarPix()}>
            <QrCode size={16} /> Gerar QR do Pix de {formatCurrency(cents)}
          </button>
        )}
        {method === "pix" && pix && (
          <div className="pg-pix">
            <img src={pix.qrDataUrl} alt={`QR Code do Pix de ${formatCurrency(pix.amountCents)}`} width={220} height={220} />
            <div className="pg-pix-lado">
              <strong>Mostre o QR para o paciente</strong>
              <span>Ou mande o copia e cola no WhatsApp dele. O dinheiro cai direto na chave Pix da clínica.</span>
              <code className="pg-pix-code">{pix.payload}</code>
              <button type="button" className="btn btn-ghost btn-sm" onClick={copiar}>
                <Copy size={14} /> {copiado ? "Copiado!" : "Copiar copia e cola"}
              </button>
            </div>
          </div>
        )}

        <p className="at-hint">Entra no caixa de hoje. Relatórios e despesas ficam com a gestão.</p>
        {err && <div className="p360-feedback-err">{err}</div>}
        <footer className="at-modal-foot">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !apptId || !method}>
            <Wallet size={16} /> {busy ? "Registrando…" : rotulo}
          </button>
        </footer>
      </form>
    </Sheet>
  );
};

