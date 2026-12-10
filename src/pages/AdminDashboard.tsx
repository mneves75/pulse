import React, { useEffect, useMemo, useState } from "react";
import { ClinicStat } from "../components/ClinicStat";
import { Tabs, TabsList, TabsTab } from "@ui-sdk/react/tabs";
import {
  CalendarClock,
  Check,
  MessageCircle,
  RefreshCw,
  Tv,
  Wallet,
} from "lucide-react";
import {
  api,
  formatCurrency,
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

const RevenueChartCard: React.FC<{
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
  const barW = Math.min(18, Math.max(6, slotW * 0.34));
  const barGap = 4;
  const labelEvery = count <= 8 ? 1 : count <= 16 ? 2 : 5;

  return (
    <section className="bento-chart-card" aria-label="Série real do caixa">
      <div className="bento-chart-head">
        <h2 className="bento-card-title" style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          <Wallet size={16} strokeWidth={2} aria-hidden="true" />
          Série real do caixa
        </h2>

        <Tabs value={String(windowDays)} onValueChange={(v) => !loadingWindow && v && onChangeWindow(Number(v) as SeriesWindow)}>
          <TabsList aria-label="Período do gráfico">
            {([7, 14, 30] as SeriesWindow[]).map((days) => (
              <TabsTab key={days} value={String(days)}>
                {days}d
              </TabsTab>
            ))}
          </TabsList>
        </Tabs>
      </div>

      <div className="bento-chart-metrics">
        <div className="bento-chart-stat">
          <span className="bento-stat-swatch is-primary" aria-hidden="true" />
          <div>
            <div className="bento-dark-stat-val">{formatCurrency(totals.confirmed)}</div>
            <div className="bento-dark-stat-lbl">Confirmado ({windowDays}d)</div>
          </div>
        </div>

        <div className="bento-chart-stat">
          <span className="bento-stat-swatch is-muted" aria-hidden="true" />
          <div>
            <div className="bento-dark-stat-val">{formatCurrency(totals.avoided)}</div>
            <div className="bento-dark-stat-lbl">Falta evitada ({depositProtectionRatePct}% Pix)</div>
          </div>
        </div>

        {activePoint && (
          <div className="bento-dark-selected">
            <span>{activePoint.label}</span>
            <strong>{formatCurrency(activePoint.confirmedCents)}</strong>
            <span>{activePoint.total} consulta(s)</span>
          </div>
        )}
      </div>

      <div className="bento-chart-wrap">
        <svg
          viewBox={`0 0 ${svgW} ${svgH}`}
          className="bento-chart-svg"
          role="img"
          aria-label="Barras de receita confirmada e falta evitada por dia"
        >
          <line x1={padX} y1={padTop + chartH} x2={svgW - padX} y2={padTop + chartH} stroke="var(--linha)" strokeWidth="1" />
          {series.map((pt, idx) => {
            const xCenter = padX + idx * slotW + slotW / 2;
            const isSelected = idx === selectedIndex;
            const confirmedH = Math.max(pt.confirmedCents > 0 ? 8 : 3, (pt.confirmedCents / maxVal) * chartH);
            const avoidedH = Math.max(pt.noShowAvoidedCents > 0 ? 6 : 2, (pt.noShowAvoidedCents / maxVal) * chartH);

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
                aria-label={`${pt.label}: confirmado ${formatCurrency(pt.confirmedCents)}, falta evitada ${formatCurrency(pt.noShowAvoidedCents)}`}
                onClick={() => setSelectedIndex(idx)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setSelectedIndex(idx);
                  }
                }}
              >
                <rect x={x1} y={y1} width={barW} height={confirmedH} rx={3} className={`bento-bar-c${isSelected ? " is-sel" : ""}`} />
                <rect x={x2} y={y2} width={barW} height={avoidedH} rx={3} className={`bento-bar-a${isSelected ? " is-sel" : ""}`} />
                {showLabel && (
                  <text x={xCenter} y={svgH - 8} textAnchor="middle" className={`bento-chart-lbl${isSelected ? " is-active" : ""}`}>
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
  const funnelMax = useMemo(
    () => Math.max(1, ...funnel.map((f) => f.estimatedValueCents || 0)),
    [funnel],
  );

  if (!overview || !kpis || !today) {
    return (
      <div className="bento-page">
        <header className="bento-head">
          <h1 className="bento-title">Raio-X do dia</h1>
        </header>
        <div className="bento-grid-main">
          <div className="bento-col-primary">
            <div className="bento-kpi-row" style={{ minHeight: 98 }} />
            <div className="bento-chart-card" style={{ minHeight: 320 }} />
          </div>
          <div className="bento-col-side">
            <div className="bento-card" style={{ minHeight: 320 }} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="bento-page">
      <header className="bento-head">
        <div>
          <h1 className="bento-title">Raio-X do dia</h1>
        </div>

        <div className="bento-head-right">
          <span className="bento-date-pill">{formatTodayHeader(today.date)}</span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onRefresh}
            disabled={refreshing}
          >
            <RefreshCw size={14} strokeWidth={2} className={refreshing ? "ag-spin" : ""} aria-hidden="true" />
            <span>{refreshing ? "Atualizando" : "Atualizar"}</span>
          </button>
        </div>
      </header>

      <div className="bento-grid-main">
        <div className="bento-col-primary">
          <div className="bento-kpi-row">
            <ClinicStat
              icon="shieldCheck"
              tone="azul"
              hero
              label="Caixa garantido hoje"
              value={formatCurrency(today.guaranteedCents)}
              sub={`de ${formatCurrency(today.expectedRevenueCents)} previstos`}
              bar={today.expectedRevenueCents ? today.guaranteedCents / today.expectedRevenueCents : 0}
              barLabel={`${kpis.depositProtectionRatePct}% Pix`}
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
              label="Falta evitada (30d)"
              value={formatCurrency(kpis.noShowAvoidedCents)}
              sub={`Sinais Pix: ${formatCurrency(kpis.depositsPaid30dCents)}`}
              onClick={() => navigate(adminPathFor("financeiro"))}
            />
            <ClinicStat
              icon="clipboard"
              tone="lilas"
              label="Planos parados"
              value={formatNumberBr(kpis.moneyAtRiskBreakdown.stalledProposals.count)}
              sub={`${formatCurrency(kpis.moneyAtRiskBreakdown.stalledProposals.cents)} em aberto`}
              onClick={() => navigate(adminPathFor("radar"))}
            />
          </div>

          <RevenueChartCard
            series={series}
            windowDays={windowDays}
            loadingWindow={loadingWindow}
            onChangeWindow={handleChangeWindow}
            depositProtectionRatePct={kpis.depositProtectionRatePct}
          />

          <section className="bento-card">
            <div className="bento-card-head">
              <h2 className="bento-card-title">Fila de ação imediata</h2>
              <button
                type="button"
                className="bento-link-btn"
                onClick={() => navigate(adminPathFor("radar"))}
              >
                Abrir Radar
              </button>
            </div>

            <Tabs value={actionFilter} onValueChange={(v) => v && setActionFilter(v as ActionFilter)}>
              <TabsList aria-label="Filtrar ações">
                {(
                  [
                    { id: "all", label: "Todas", count: countsByKind.all },
                    { id: "pending_deposit", label: "Sinal Pix", count: countsByKind.pending_deposit },
                    { id: "waiting_room", label: "Recepção", count: countsByKind.waiting_room },
                    { id: "stalled_proposal", label: "Orçamentos", count: countsByKind.stalled_proposal },
                    { id: "overdue_return", label: "Retornos", count: countsByKind.overdue_return },
                  ] as const
                ).map((t) => (
                  <TabsTab key={t.id} value={t.id}>
                    <span>{t.label}</span>
                    <span className="seg-tab-count">{t.count}</span>
                  </TabsTab>
                ))}
              </TabsList>
            </Tabs>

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
                        <span className="badge badge-ok">
                          <Check size={12} aria-hidden="true" /> {doneMsg}
                        </span>
                      ) : (
                        <>
                          {act.kind === "pending_deposit" && act.appointmentId && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={isBusy}
                              onClick={() => handleQuickAction(act)}
                            >
                              Baixar sinal
                            </button>
                          )}
                          {act.kind === "waiting_room" && act.appointmentId && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={isBusy}
                              onClick={() => handleQuickAction(act)}
                            >
                              <Tv size={12} aria-hidden="true" /> Chamar TV
                            </button>
                          )}
                          {act.whatsappUrl && (
                            <a
                              href={act.whatsappUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="btn btn-secondary btn-sm"
                            >
                              <MessageCircle size={12} aria-hidden="true" /> WhatsApp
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

        <aside className="bento-col-side">
          <section className="bento-card">
            <div className="bento-card-head">
              <h2 className="bento-card-title">Agenda de hoje</h2>
              <span className="badge badge-neutro">{today.total} horários</span>
            </div>

            <div className="bento-week-strip" aria-label="Semana atual">
              {weekStrip.map((d) => (
                <div
                  key={`${d.dow}-${d.day}`}
                  className={`bento-week-day${d.isToday ? " is-today" : ""}`}
                >
                  <span>{d.dow}</span>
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
                      <span>{appt.service?.name || appt.professional?.name || ""}</span>
                    </div>
                    <span className={`badge badge-${st.tone === "neutral" ? "neutro" : st.tone}`}>{st.label}</span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              className="btn btn-primary"
              onClick={() => navigate(adminPathFor("agenda"))}
            >
              <CalendarClock size={15} strokeWidth={2} aria-hidden="true" />
              <span>Abrir Agenda</span>
            </button>
          </section>

          <section className="bento-card">
            <div className="bento-card-head">
              <h2 className="bento-card-title">Funil comercial</h2>
              <button
                type="button"
                className="bento-link-btn"
                onClick={() => navigate(adminPathFor("crm"))}
              >
                Abrir CRM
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
