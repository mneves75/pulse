import React, { useEffect, useMemo, useState } from "react";
import { ClinicStat } from "../components/ClinicStat";
import {
  TriangleExclamationPoint,
  ArrowUpRight,
  CalendarClock,
  Check,
  Clock,
  Landmark,
  MessageCircle,
  Minus,
  Plus,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Tv,
  Wallet,
} from "lucide-react";
import {
  api,
  formatCurrency,
  formatCurrencyReais,
  formatNumberBr,
  type AdminContextResponse,
  type OverviewImmediateAction,
  type OverviewResponse,
  type OverviewSeriesPoint,
} from "../lib/api";
import { adminPathFor, navigate } from "../lib/router";

interface AdminDashboardProps {
  ctx: AdminContextResponse;
  overview: OverviewResponse | null;
  refreshing: boolean;
  onRefresh: () => void;
}

type ActionFilter =
  | "all"
  | "pending_deposit"
  | "waiting_room"
  | "stalled_proposal"
  | "overdue_return";

type SeriesWindow = 7 | 14 | 30;

const APPT_STATUS_META: Record<string, { label: string; tone: string }> = {
  scheduled: { label: "A confirmar", tone: "warn" },
  confirmed: { label: "Confirmada", tone: "ok" },
  waiting: { label: "Na espera", tone: "info" },
  called: { label: "Chamada TV", tone: "info" },
  in_progress: { label: "Em consulta", tone: "info" },
  completed: { label: "Concluída", tone: "ok" },
  no_show: { label: "Faltou", tone: "err" },
  cancelled: { label: "Cancelada", tone: "neutral" },
};

function getInitials(name: string): string {
  const parts = String(name || "P").trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function buildWeekStrip(isoDate?: string): Array<{ dow: string; day: number; isToday: boolean }> {
  const base = isoDate ? new Date(`${isoDate}T12:00:00`) : new Date();
  const labels = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
  const start = new Date(base);
  start.setDate(base.getDate() - base.getDay());
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    return {
      dow: labels[i],
      day: d.getDate(),
      isToday: d.toDateString() === base.toDateString(),
    };
  });
}

function formatTodayHeader(isoDate?: string): string {
  const d = isoDate ? new Date(`${isoDate}T12:00:00`) : new Date();
  return d.toLocaleDateString("pt-BR", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
}

/* ================= CARD ESCURO DE ASSINATURA (FLUX SLEEP STYLE) ================= */

const DarkRevenueChartCard: React.FC<{
  series: OverviewSeriesPoint[];
  windowDays: SeriesWindow;
  loadingWindow: boolean;
  onChangeWindow: (days: SeriesWindow) => void;
  depositProtectionRatePct: number;
}> = ({
  series,
  windowDays,
  loadingWindow,
  onChangeWindow,
  depositProtectionRatePct,
}) => {
  const [selectedIndex, setSelectedIndex] = useState<number>(-1);

  useEffect(() => {
    if (!series.length) {
      setSelectedIndex(-1);
      return;
    }
    let best = series.length - 1;
    for (let i = series.length - 1; i >= 0; i -= 1) {
      if (series[i].confirmedCents > 0 || series[i].noShowAvoidedCents > 0) {
        best = i;
        break;
      }
    }
    setSelectedIndex(best);
  }, [series]);

  const activePoint =
    selectedIndex >= 0 && selectedIndex < series.length
      ? series[selectedIndex]
      : series[series.length - 1] || null;

  const totals = useMemo(
    () =>
      series.reduce(
        (acc, p) => {
          acc.confirmed += p.confirmedCents || 0;
          acc.avoided += p.noShowAvoidedCents || 0;
          return acc;
        },
        { confirmed: 0, avoided: 0 },
      ),
    [series],
  );

  const svgW = 680;
  const svgH = 200;
  const padX = 12;
  const padTop = 14;
  const padBottom = 30;
  const chartW = svgW - padX * 2;
  const chartH = svgH - padTop - padBottom;

  const maxVal = useMemo(() => {
    const raw = series.reduce(
      (m, p) => Math.max(m, p.confirmedCents || 0, p.noShowAvoidedCents || 0),
      0,
    );
    return raw > 0 ? raw * 1.12 : 100000;
  }, [series]);

  const count = Math.max(series.length, 1);
  const slotW = chartW / count;
  const barW = Math.min(20, Math.max(7, slotW * 0.34));
  const barGap = 4;
  const labelEvery = count <= 8 ? 1 : count <= 16 ? 2 : 5;

  return (
    <section className="bento-dark-card" aria-label="Série real do caixa">
      <div className="bento-dark-head">
        <div className="bento-dark-title-row">
          <span className="bento-dark-icon" aria-hidden="true">
            <Wallet size={16} strokeWidth={2} />
          </span>
          <h2 className="bento-dark-title">Série real do caixa</h2>
        </div>

        <div className="bento-dark-seg" role="group" aria-label="Período do gráfico">
          {([7, 14, 30] as SeriesWindow[]).map((days) => (
            <button
              key={days}
              type="button"
              className={`bento-dark-seg-btn${windowDays === days ? " is-active" : ""}`}
              aria-pressed={windowDays === days}
              disabled={loadingWindow && windowDays !== days}
              onClick={() => onChangeWindow(days)}
            >
              {days}d
            </button>
          ))}
        </div>
      </div>

      <div className="bento-dark-metrics">
        <div className="bento-dark-stat">
          <span className="bento-stat-pill is-lime" aria-hidden="true" />
          <div>
            <div className="bento-dark-stat-val">{formatCurrency(totals.confirmed)}</div>
            <div className="bento-dark-stat-lbl">Confirmado ({windowDays}d)</div>
          </div>
        </div>

        <div className="bento-dark-stat">
          <span className="bento-stat-pill is-blue" aria-hidden="true" />
          <div>
            <div className="bento-dark-stat-val">{formatCurrency(totals.avoided)}</div>
            <div className="bento-dark-stat-lbl">No-show evitado ({depositProtectionRatePct}% Pix)</div>
          </div>
        </div>

        {activePoint && (
          <div className="bento-dark-selected">
            <span className="bento-dark-sel-day">{activePoint.label}</span>
            <strong className="bento-dark-sel-val">
              {formatCurrency(activePoint.confirmedCents)}
            </strong>
            <span className="bento-dark-sel-sub">
              {activePoint.total} consulta(s)
            </span>
          </div>
        )}
      </div>

      <div className="bento-chart-wrap">
        <svg
          viewBox={`0 0 ${svgW} ${svgH}`}
          className="bento-chart-svg"
          role="img"
          aria-label="Barras de receita confirmada e no-show evitado por dia"
        >
          <defs>
            <pattern
              id="pulsoHatch"
              width="6"
              height="6"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <line
                x1="0"
                y1="0"
                x2="0"
                y2="6"
                stroke="rgba(255,255,255,0.22)"
                strokeWidth="2"
              />
            </pattern>
          </defs>

          {series.map((pt, idx) => {
            const xCenter = padX + idx * slotW + slotW / 2;
            const isSelected = idx === selectedIndex;
            const confirmedH = Math.max(
              pt.confirmedCents > 0 ? 18 : 26,
              (pt.confirmedCents / maxVal) * chartH,
            );
            const avoidedH = Math.max(
              pt.noShowAvoidedCents > 0 ? 14 : 18,
              (pt.noShowAvoidedCents / maxVal) * chartH,
            );

            const x1 = xCenter - barW - barGap / 2;
            const x2 = xCenter + barGap / 2;
            const y1 = padTop + chartH - confirmedH;
            const y2 = padTop + chartH - avoidedH;
            const showLabel = idx % labelEvery === 0 || idx === series.length - 1 || isSelected;

            return (
              <g
                key={pt.date}
                role="button"
                tabIndex={0}
                className="bento-bar-group"
                aria-label={`${pt.label}: confirmado ${formatCurrency(pt.confirmedCents)}, no-show evitado ${formatCurrency(pt.noShowAvoidedCents)}`}
                onClick={() => setSelectedIndex(idx)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setSelectedIndex(idx);
                  }
                }}
              >
                <rect
                  x={x1}
                  y={y1}
                  width={barW}
                  height={confirmedH}
                  rx={Math.min(9, barW / 2)}
                  className={`bento-bar-c${isSelected ? " is-sel" : ""}`}
                  fill={pt.confirmedCents > 0 || isSelected ? undefined : "url(#pulsoHatch)"}
                />
                <rect
                  x={x2}
                  y={y2}
                  width={barW}
                  height={avoidedH}
                  rx={Math.min(9, barW / 2)}
                  className={`bento-bar-a${isSelected ? " is-sel" : ""}`}
                  fill={pt.noShowAvoidedCents > 0 || isSelected ? undefined : "url(#pulsoHatch)"}
                />
                {showLabel && (
                  <text
                    x={xCenter}
                    y={svgH - 8}
                    textAnchor="middle"
                    className={`bento-chart-lbl${isSelected ? " is-active" : ""}`}
                  >
                    {pt.label}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </section>
  );
};

/* ================= COMPONENTE PRINCIPAL: RAIO-X DO DIA ================= */

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  ctx,
  overview,
  refreshing,
  onRefresh,
}) => {
  const [actionFilter, setActionFilter] = useState<ActionFilter>("all");
  const [windowDays, setWindowDays] = useState<SeriesWindow>(14);
  const [customSeries, setCustomSeries] = useState<OverviewSeriesPoint[] | null>(null);
  const [loadingWindow, setLoadingWindow] = useState(false);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [doneActionIds, setDoneActionIds] = useState<Record<string, string>>({});
  const [noShowsPerMonth, setNoShowsPerMonth] = useState<number>(10);

  const clinic = overview?.clinic || ctx.clinic;
  const kpis = overview?.kpis;
  const today = overview?.today;
  const series = customSeries || overview?.series14d || [];
  const actions = overview?.immediateActions || [];
  const funnel = overview?.funnel || [];

  useEffect(() => {
    setCustomSeries(null);
    setWindowDays(14);
  }, [clinic?.id, overview?.generatedAt]);

  const handleChangeWindow = async (days: SeriesWindow) => {
    setWindowDays(days);
    if (days === 14 && overview?.series14d) {
      setCustomSeries(null);
      return;
    }
    setLoadingWindow(true);
    try {
      const res = await api.admin.getOverview(days);
      setCustomSeries(res.series14d || []);
    } catch {
      // keep current
    } finally {
      setLoadingWindow(false);
    }
  };

  const handleQuickAction = async (act: OverviewImmediateAction) => {
    if (!act.appointmentId) return;
    setBusyActionId(act.id);
    try {
      if (act.kind === "pending_deposit") {
        await api.admin.updateAppointment(act.appointmentId, { depositStatus: "paid" });
        setDoneActionIds((prev) => ({ ...prev, [act.id]: "Sinal baixado" }));
      } else if (act.kind === "waiting_room") {
        await api.admin.updateAppointment(act.appointmentId, { status: "called" });
        setDoneActionIds((prev) => ({ ...prev, [act.id]: "Chamado na TV" }));
      }
      onRefresh();
    } finally {
      setBusyActionId(null);
    }
  };

  const filteredActions = useMemo(() => {
    if (actionFilter === "all") return actions;
    return actions.filter((a) => a.kind === actionFilter);
  }, [actions, actionFilter]);

  const countsByKind = useMemo(() => {
    const c = { all: actions.length, pending_deposit: 0, waiting_room: 0, stalled_proposal: 0, overdue_return: 0 };
    for (const a of actions) {
      if (a.kind === "pending_deposit") c.pending_deposit += 1;
      else if (a.kind === "waiting_room") c.waiting_room += 1;
      else if (a.kind === "stalled_proposal") c.stalled_proposal += 1;
      else if (a.kind === "overdue_return") c.overdue_return += 1;
    }
    return c;
  }, [actions]);

  const weekStrip = useMemo(() => buildWeekStrip(today?.date), [today?.date]);
  const avgTicket = 440;
  const savedPerYear = Math.round(noShowsPerMonth * avgTicket * 0.75 * 12);
  const funnelMax = useMemo(
    () => Math.max(1, ...funnel.map((f) => f.estimatedValueCents || 0)),
    [funnel],
  );

  if (!overview || !kpis || !today) {
    return (
      <div className="bento-card" style={{ padding: 32 }}>
        <h2 className="panel-title">Carregando Raio-X do dia...</h2>
        <p className="page-sub">Sincronizando caixa e agenda.</p>
      </div>
    );
  }

  return (
    <div className="bento-page">
      {/* Cabecalho direto (Medix + Flux) */}
      <header className="bento-head">
        <div>
          <h1 className="bento-title">Raio-X do dia</h1>
          <p className="bento-sub">
            Quanto já está garantido no caixa hoje, onde há sangria e onde agir agora.
          </p>
        </div>

        <div className="bento-head-right">
          <span className="bento-date-pill">{formatTodayHeader(today.date)}</span>
          <button
            type="button"
            className="bento-pill-btn"
            onClick={onRefresh}
            disabled={refreshing}
          >
            <RefreshCw size={14} strokeWidth={2} className={refreshing ? "ag-spin" : ""} />
            <span>{refreshing ? "Atualizando" : "Atualizar"}</span>
          </button>
        </div>
      </header>

      {/* Grid Principal 2 Colunas (Estilo Medix + Flux) */}
      <div className="bento-grid-main">
        {/* ================= COLUNA ESQUERDA (PRINCIPAL) ================= */}
        <div className="bento-col-primary">
          {/* 4 KPIs leves com icones circulares pasteis */}
          <div className="bento-kpi-row">
            <ClinicStat
              icon="shieldCheck"
              tone="azul"
              hero
              label="Caixa garantido hoje"
              value={formatCurrency(today.guaranteedCents)}
              sub={`de ${formatCurrency(today.expectedRevenueCents)} previstos`}
              bar={today.expectedRevenueCents ? today.guaranteedCents / today.expectedRevenueCents : 0}
              barLabel={`${kpis.depositProtectionRatePct}% com sinal Pix`}
              onClick={() => navigate(adminPathFor("agenda"))}
            />
            <ClinicStat
              icon="userMinus"
              tone="ambar"
              label="Dinheiro em risco"
              value={formatCurrency(kpis.moneyAtRiskCents)}
              sub={`Recuperado: ${formatCurrency(kpis.recoveredTotalCents)}`}
              badge={`${actions.length} ações`}
              onClick={() => navigate(adminPathFor("radar"))}
            />
            <ClinicStat
              icon="calendarCheck"
              tone="menta"
              label="Falta evitada (30 dias)"
              value={formatCurrency(kpis.noShowAvoidedCents)}
              sub={`Sinais Pix: ${formatCurrency(kpis.depositsPaid30dCents)}`}
              onClick={() => navigate(adminPathFor("financeiro"))}
            />
            <ClinicStat
              icon="clipboard"
              tone="lilas"
              label="Planos de tratamento parados"
              value={formatNumberBr(kpis.moneyAtRiskBreakdown.stalledProposals.count)}
              sub={`${formatCurrency(kpis.moneyAtRiskBreakdown.stalledProposals.cents)} esperando resposta`}
              onClick={() => navigate(adminPathFor("radar"))}
            />
          </div>

          {/* Card Escuro de Assinatura (Grafico 14d em Verde-Lima) */}
          <DarkRevenueChartCard
            series={series}
            windowDays={windowDays}
            loadingWindow={loadingWindow}
            onChangeWindow={handleChangeWindow}
            depositProtectionRatePct={kpis.depositProtectionRatePct}
          />

          {/* Fila de Acao Imediata (Filtros em Pilulas + Lista Limpa) */}
          <section className="bento-card">
            <div className="bento-card-head">
              <div>
                <h2 className="bento-card-title">Fila de ação imediata</h2>
                <p className="bento-card-sub">
                  Priorizada por urgência e dinheiro em jogo agora
                </p>
              </div>
              <button
                type="button"
                className="bento-link-btn"
                onClick={() => navigate(adminPathFor("radar"))}
              >
                <span>Ver tudo no Radar</span>
                <ArrowUpRight size={14} strokeWidth={2} />
              </button>
            </div>

            <div className="bento-filter-pills" role="tablist" aria-label="Filtrar ações">
              {(
                [
                  { id: "all", label: "Todas", count: countsByKind.all },
                  { id: "pending_deposit", label: "Sinal Pix", count: countsByKind.pending_deposit },
                  { id: "waiting_room", label: "Recepção", count: countsByKind.waiting_room },
                  { id: "stalled_proposal", label: "Orçamentos", count: countsByKind.stalled_proposal },
                  { id: "overdue_return", label: "Retornos", count: countsByKind.overdue_return },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={actionFilter === tab.id}
                  className={`bento-filter-pill${actionFilter === tab.id ? " is-active" : ""}`}
                  onClick={() => setActionFilter(tab.id)}
                >
                  <span>{tab.label}</span>
                  <span className="bento-filter-count">{tab.count}</span>
                </button>
              ))}
            </div>

            <div className="bento-action-list">
              {filteredActions.slice(0, 6).map((act) => {
                const doneMsg = doneActionIds[act.id];
                const isBusy = busyActionId === act.id;
                return (
                  <div key={act.id} className="bento-action-row">
                    <span className="bento-row-avatar" aria-hidden="true">
                      {getInitials(act.patientName)}
                    </span>

                    <div className="bento-row-body">
                      <div className="bento-row-title">{act.patientName}</div>
                      <div className="bento-row-sub">{act.subtitle}</div>
                    </div>

                    <div className="bento-row-val">
                      <strong>{formatCurrency(act.valueCents)}</strong>
                      {act.depositCents > 0 && (
                        <span>Sinal {formatCurrency(act.depositCents)}</span>
                      )}
                    </div>

                    <div className="bento-row-cta">
                      {doneMsg ? (
                        <span className="bento-delta is-mint">
                          <Check size={12} /> {doneMsg}
                        </span>
                      ) : (
                        <>
                          {act.kind === "pending_deposit" && act.appointmentId && (
                            <button
                              type="button"
                              className="bento-mini-pill is-dark"
                              disabled={isBusy}
                              onClick={() => handleQuickAction(act)}
                            >
                              Baixar sinal
                            </button>
                          )}
                          {act.kind === "waiting_room" && act.appointmentId && (
                            <button
                              type="button"
                              className="bento-mini-pill is-dark"
                              disabled={isBusy}
                              onClick={() => handleQuickAction(act)}
                            >
                              <Tv size={12} /> Chamar TV
                            </button>
                          )}
                          {act.whatsappUrl && (
                            <a
                              href={act.whatsappUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="bento-mini-pill"
                            >
                              <MessageCircle size={12} /> WhatsApp
                            </a>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}

              {filteredActions.length === 0 && (
                <div className="bento-empty">
                  Nenhuma pendência nesta fila agora.
                </div>
              )}
            </div>
          </section>
        </div>

        {/* ================= COLUNA DIREITA (MEDIX SIDE PANEL) ================= */}
        <aside className="bento-col-side">
          {/* Agenda de Hoje + Mini-Calendario Semanal */}
          <section className="bento-card">
            <div className="bento-card-head">
              <h2 className="bento-card-title">Agenda de hoje</h2>
              <span className="bento-delta is-neutral">{today.total} horários</span>
            </div>

            <div className="bento-week-strip" aria-label="Semana atual">
              {weekStrip.map((d) => (
                <div
                  key={`${d.dow}-${d.day}`}
                  className={`bento-week-day${d.isToday ? " is-today" : ""}`}
                >
                  <span className="bento-week-dow">{d.dow}</span>
                  <span className="bento-week-num">{String(d.day).padStart(2, "0")}</span>
                </div>
              ))}
            </div>

            <div className="bento-today-list">
              {today.appointments.slice(0, 5).map((appt) => {
                const st = APPT_STATUS_META[appt.status] || { label: appt.status, tone: "neutral" };
                return (
                  <button
                    key={appt.id}
                    type="button"
                    className="bento-today-item"
                    onClick={() => navigate(adminPathFor("agenda"))}
                  >
                    <span className="bento-today-time">{appt.time}</span>
                    <div className="bento-today-info">
                      <strong>{appt.patient?.name || appt.title}</strong>
                      <span>{appt.service?.name || appt.professional?.name || ''}</span>
                    </div>
                    <span className={`bento-dot-pill is-${st.tone}`}>{st.label}</span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              className="bento-full-dark-btn"
              onClick={() => navigate(adminPathFor("agenda"))}
            >
              <CalendarClock size={15} strokeWidth={2} />
              <span>Abrir Agenda Blindada</span>
            </button>
          </section>

          {/* Card Especialista / Economia com Sinal Pix (Estilo Medix Doctor Card) */}
          <section className="bento-card bento-doctor-card">
            <div className="bento-doctor-top">
              <img
                src={ctx.professionals?.[0]?.avatarUrl || "/clinica/medico-1.webp"}
                alt={clinic?.name || "Especialista"}
                width={58}
                height={58}
                className="bento-doctor-photo"
              />
              <div className="bento-doctor-meta">
                <span className="bento-delta is-lime">Blindagem Pix</span>
                <h3 className="bento-doctor-name">{clinic?.name || "Clínica Ativa"}</h3>
                <span className="bento-doctor-spec">{clinic?.specialty || "Odontologia"}</span>
              </div>
            </div>

            <div className="bento-calc-box">
              <div className="bento-calc-row">
                <span>Faltas/mês sem sinal</span>
                <div className="bento-stepper">
                  <button
                    type="button"
                    aria-label="Diminuir faltas por mês"
                    onClick={() => setNoShowsPerMonth((v) => Math.max(1, v - 1))}
                  >
                    <Minus size={12} />
                  </button>
                  <strong className="num">{noShowsPerMonth}</strong>
                  <button
                    type="button"
                    aria-label="Aumentar faltas por mês"
                    onClick={() => setNoShowsPerMonth((v) => Math.min(40, v + 1))}
                  >
                    <Plus size={12} />
                  </button>
                </div>
              </div>

              <div className="bento-calc-highlight">
                <span>Economia estimada/ano</span>
                <strong>+ {formatCurrencyReais(savedPerYear)}</strong>
              </div>
            </div>

            <button
              type="button"
              className="bento-pill-btn is-full"
              onClick={() => navigate(adminPathFor("site"))}
            >
              <span>Ajustar sinal Pix no site</span>
              <ArrowUpRight size={14} />
            </button>
          </section>

          {/* Funil Comercial Compacto */}
          <section className="bento-card">
            <div className="bento-card-head">
              <h2 className="bento-card-title">Funil comercial</h2>
              <button
                type="button"
                className="bento-link-btn"
                onClick={() => navigate(adminPathFor("crm"))}
              >
                <span>CRM</span>
                <ArrowUpRight size={13} />
              </button>
            </div>

            <div className="bento-funnel-list">
              {funnel.map((st) => {
                const pct = Math.max(8, Math.round((st.estimatedValueCents / funnelMax) * 100));
                return (
                  <button
                    key={st.key}
                    type="button"
                    className="bento-funnel-row"
                    onClick={() => navigate(adminPathFor("crm"))}
                  >
                    <div className="bento-funnel-meta">
                      <span>
                        {st.label} <em>({st.count})</em>
                      </span>
                      <strong className="num">{formatCurrency(st.estimatedValueCents)}</strong>
                    </div>
                    <div className="bento-funnel-track">
                      <span className="bento-funnel-fill" style={{ width: `${pct}%` }} />
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
};
