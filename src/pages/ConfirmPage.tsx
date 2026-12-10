import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  CircleExclamationPoint,
  ArrowLeft,
  ArrowRight,
  Calendar,
  CalendarClock,
  CalendarPlus,
  Check,
  CircleCheck,
  ClipboardCheck,
  Clock,
  Copy,
  ExternalLink,
  LoaderCircle,
  MapPin,
  MessageCircle,
  QrCode,
  RefreshCw,
  ShieldCheck,
  CircleX,
} from "lucide-react";
import { PulsoLogo } from "../components/PulsoLogo";
import {
  api,
  ApiError,
  formatCurrency,
  formatDateBr,
  formatTimeBr,
  type PublicConfirmResponse,
  type PublicSlot,
  type PublicSlotDay,
} from "../lib/api";
import { navigate } from "../lib/router";

interface ConfirmPageProps {
  token: string;
}

const WEEKDAY_LONG = [
  "Domingo",
  "Segunda-feira",
  "Terça-feira",
  "Quarta-feira",
  "Quinta-feira",
  "Sexta-feira",
  "Sábado",
];

const WEEKDAY_SHORT = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

const MONTH_LONG = [
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
];

function normalizePalette(raw?: string): string {
  const v = String(raw || "azul").toLowerCase();
  if (v === "verde" || v === "botanico") return "verde";
  if (v === "grafite" || v === "editorial") return "grafite";
  return "azul";
}

function getTodayStr(): string {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return fmt.format(now);
}

function addDaysStr(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function formatFullDatePt(isoStr: string): string {
  const datePart = String(isoStr || "").slice(0, 10);
  const parts = datePart.split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return formatDateBr(isoStr);
  const [y, m, d] = parts;
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const wd = WEEKDAY_LONG[dt.getUTCDay()] || "";
  const mo = MONTH_LONG[m - 1] || "";
  return `${wd}, ${String(d).padStart(2, "0")} de ${mo}`;
}

function formatShortDay(dateStr: string): { wd: string; dm: string } {
  const parts = dateStr.split("-").map(Number);
  if (parts.length !== 3) return { wd: "", dm: dateStr };
  const [y, m, d] = parts;
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return {
    wd: WEEKDAY_SHORT[dt.getUTCDay()] || "",
    dm: `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}`,
  };
}

function getInitials(name: string): string {
  const parts = String(name || "")
    .replace(/^(Dr\.?|Dra\.?)\s+/i, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "CL";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function statusMeta(status: string): { label: string; tone: "ok" | "warn" | "err" | "info" } {
  switch (status) {
    case "confirmed":
      return { label: "Presença confirmada", tone: "ok" };
    case "waiting":
      return { label: "Na sala de espera", tone: "info" };
    case "called":
    case "in_progress":
      return { label: "Em atendimento", tone: "info" };
    case "completed":
      return { label: "Consulta concluída", tone: "ok" };
    case "cancelled":
      return { label: "Consulta cancelada", tone: "err" };
    case "no_show":
      return { label: "Falta registrada", tone: "err" };
    default:
      return { label: "Aguardando confirmação", tone: "warn" };
  }
}

export const ConfirmPage: React.FC<ConfirmPageProps> = ({ token }) => {
  const [data, setData] = useState<PublicConfirmResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "err" | "warn"; text: string } | null>(null);
  const [pixCopied, setPixCopied] = useState(false);

  // Reagendamento self-service
  const [reschedOpen, setReschedOpen] = useState(false);
  const [windowStart, setWindowStart] = useState<string>(() => getTodayStr());
  const [slotDays, setSlotDays] = useState<PublicSlotDay[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsError, setSlotsError] = useState("");
  const [selectedDay, setSelectedDay] = useState("");
  const [selectedSlot, setSelectedSlot] = useState<PublicSlot | null>(null);

  // Cancelamento com confirmacao explicita
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");

  const loadAppointment = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await api.pub.getConfirm(token);
      setData(res);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Não encontramos este link de confirmação. Peça um novo link para a clínica.",
      );
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadAppointment();
  }, [loadAppointment]);

  useEffect(() => {
    if (data?.clinic?.name) {
      document.title = `Confirmar consulta · ${data.clinic.name}`;
    }
  }, [data?.clinic?.name]);

  const loadAvailableSlots = useCallback(
    async (startDate: string, info: PublicConfirmResponse) => {
      setSlotsLoading(true);
      setSlotsError("");
      setSelectedSlot(null);
      try {
        const res = await api.pub.getSlots(info.clinic.slug, {
          date: startDate,
          days: 10,
          professionalId: info.professional.id,
          durationMin: info.appointment.durationMin || 45,
        });
        const rawDays: PublicSlotDay[] =
          res.days && res.days.length > 0
            ? res.days
            : (() => {
                const grouped = new Map<string, PublicSlot[]>();
                for (const s of res.slots || []) {
                  const key = s.date || s.startsAt.slice(0, 10);
                  const arr = grouped.get(key) || [];
                  arr.push(s);
                  grouped.set(key, arr);
                }
                return Array.from(grouped.entries()).map(([date, slots]) => {
                  const [y, m, d] = date.split("-").map(Number);
                  const dow = new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).getUTCDay();
                  return {
                    date,
                    dayOfWeek: dow,
                    availableCount: slots.length,
                    slots,
                  };
                });
              })();

        const filteredDays = rawDays
          .map((d) => ({
            ...d,
            slots: d.slots.filter((s) => s.startsAt !== info.appointment.startsAt),
          }))
          .filter((d) => d.slots.length > 0);

        setSlotDays(filteredDays);
        setSelectedDay(filteredDays[0]?.date || "");
      } catch (err) {
        setSlotsError(
          err instanceof Error
            ? err.message
            : "Não foi possível carregar os horários disponíveis agora.",
        );
      } finally {
        setSlotsLoading(false);
      }
    },
    [],
  );

  const openReschedule = () => {
    if (!data) return;
    const nextOpen = !reschedOpen;
    setReschedOpen(nextOpen);
    setCancelOpen(false);
    setFeedback(null);
    if (nextOpen) {
      const start = getTodayStr();
      setWindowStart(start);
      void loadAvailableSlots(start, data);
    }
  };

  const handleConfirmPresence = async () => {
    if (!data || actionBusy) return;
    setActionBusy("confirm");
    setFeedback(null);
    try {
      const res = await api.pub.postConfirm(token, { action: "confirm" });
      setData((prev) =>
        prev
          ? {
              ...prev,
              appointment: {
                ...prev.appointment,
                status: res.status || "confirmed",
                confirmedAt: res.confirmedAt || new Date().toISOString(),
              },
            }
          : prev,
      );
      setFeedback({
        tone: "ok",
        text: res.message || "Presença confirmada! Sua vaga está reservada com a equipe.",
      });
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Não foi possível confirmar agora.",
      });
    } finally {
      setActionBusy(null);
    }
  };

  const handleRescheduleSubmit = async () => {
    if (!data || !selectedSlot || actionBusy) return;
    setActionBusy("reschedule");
    setFeedback(null);
    try {
      const res = await api.pub.postConfirm(token, {
        action: "reschedule",
        startsAt: selectedSlot.startsAt,
        professionalId: selectedSlot.professionalId || data.professional.id,
      });
      setReschedOpen(false);
      setSelectedSlot(null);
      await loadAppointment();
      setFeedback({
        tone: "ok",
        text: res.message || "Horário reagendado e confirmado automaticamente na agenda.",
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setFeedback({
          tone: "warn",
          text: "Outro paciente acabou de reservar este horário. Atualizamos os horários livres abaixo.",
        });
        void loadAvailableSlots(windowStart, data);
      } else {
        setFeedback({
          tone: "err",
          text: err instanceof Error ? err.message : "Não foi possível reagendar neste horário.",
        });
      }
    } finally {
      setActionBusy(null);
    }
  };

  const handleCancelSubmit = async () => {
    if (!data || actionBusy) return;
    setActionBusy("cancel");
    setFeedback(null);
    try {
      const res = await api.pub.postConfirm(token, {
        action: "cancel",
        reason: cancelReason.trim() || undefined,
      });
      setCancelOpen(false);
      setReschedOpen(false);
      setData((prev) =>
        prev
          ? {
              ...prev,
              appointment: {
                ...prev.appointment,
                status: "cancelled",
              },
            }
          : prev,
      );
      setFeedback({
        tone: "warn",
        text: res.message || "Consulta cancelada e horário liberado na agenda.",
      });
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Não foi possível cancelar agora.",
      });
    } finally {
      setActionBusy(null);
    }
  };

  const handleDeclarePix = async () => {
    if (!data || actionBusy) return;
    setActionBusy("declare_pix");
    setFeedback(null);
    try {
      const res = await api.pub.postConfirm(token, { action: "declare_pix" });
      setData((prev) =>
        prev
          ? {
              ...prev,
              appointment: {
                ...prev.appointment,
                depositStatus: res.depositStatus || "reported",
              },
            }
          : prev,
      );
      setFeedback({
        tone: "ok",
        text: res.message || "Aviso de Pix enviado para a recepção conferir.",
      });
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Não foi possível registrar o aviso agora.",
      });
    } finally {
      setActionBusy(null);
    }
  };

  const handleCopyPix = async () => {
    if (!data?.pix?.payload) return;
    try {
      await navigator.clipboard.writeText(data.pix.payload);
      setPixCopied(true);
      window.setTimeout(() => setPixCopied(false), 2600);
    } catch {
      setFeedback({
        tone: "warn",
        text: "Selecione o código Pix abaixo e copie manualmente.",
      });
    }
  };

  const activeDaySlots = useMemo(() => {
    const found = slotDays.find((d) => d.date === selectedDay);
    return found?.slots || [];
  }, [slotDays, selectedDay]);

  const groupedSlots = useMemo(() => {
    const groups: { label: string; items: PublicSlot[] }[] = [
      { label: "Manhã", items: [] },
      { label: "Tarde", items: [] },
      { label: "Noite", items: [] },
    ];
    for (const s of activeDaySlots) {
      const hh = Number((s.time || formatTimeBr(s.startsAt)).slice(0, 2));
      if (hh < 12) groups[0].items.push(s);
      else if (hh < 18) groups[1].items.push(s);
      else groups[2].items.push(s);
    }
    return groups.filter((g) => g.items.length > 0);
  }, [activeDaySlots]);

  const palette = normalizePalette(data?.clinic?.palette);

  if (loading) {
    return (
      <div className="cl cl-pt" data-palette="azul">
        <div className="cl-pt-wrap cl-pt-wrap--narrow">
          <div className="cl-pt-sheet cl-pt-empty">
            <LoaderCircle size={28} className="cl-spin" aria-hidden="true" />
            <h1 className="cl-pt-sec-title">Carregando dados da consulta...</h1>
            <p className="cl-pt-sub">Buscando horário, profissional e status atualizado na agenda.</p>
          </div>
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="cl cl-pt" data-palette="azul">
        <div className="cl-pt-wrap cl-pt-wrap--narrow">
          <div className="cl-pt-sheet cl-pt-empty">
            <CircleExclamationPoint size={32} aria-hidden="true" />
            <h1 className="cl-pt-sec-title">Link de confirmação indisponível</h1>
            <p className="cl-pt-sub">{error || "Não encontramos esta consulta."}</p>
            <button type="button" className="cl-cta" onClick={() => navigate("/")}>
              <span>Ir para a página da clínica</span>
              <ArrowRight size={18} />
            </button>
          </div>
        </div>
      </div>
    );
  }

  const { appointment, clinic, patient, professional, pix, links } = data;
  const firstName = String(patient.name || "Paciente").trim().split(/\s+/)[0];
  const st = statusMeta(appointment.status);
  const isCancelled = appointment.status === "cancelled";
  const isFinalized = ["completed", "cancelled", "no_show"].includes(appointment.status);
  const isConfirmed = ["confirmed", "waiting", "called", "in_progress", "completed"].includes(
    appointment.status,
  );
  const canMoveNextWindow = addDaysStr(windowStart, 10) <= addDaysStr(getTodayStr(), 28);
  const canMovePrevWindow = windowStart > getTodayStr();

  return (
    <div className="cl cl-pt" data-palette={palette}>
      <header className="cl-pt-bar">
        <div className="cl-pt-bar-in">
          <button
            type="button"
            className="cl-pt-brand"
            onClick={() => navigate(`/c/${clinic.slug}`)}
          >
            <span className="cl-pt-brand-dot" aria-hidden="true">
              <PulsoLogo size={20} />
            </span>
            <span style={{ minWidth: 0 }}>
              <span className="cl-pt-brand-name" style={{ display: "block" }}>
                {clinic.name}
              </span>
              <span className="cl-pt-brand-sub" style={{ display: "block" }}>
                {clinic.specialty}
              </span>
            </span>
          </button>

          <button
            type="button"
            className="cl-pt-back"
            onClick={() => navigate(`/c/${clinic.slug}`)}
          >
            <ArrowLeft size={16} />
            <span>Site da clínica</span>
          </button>
        </div>
      </header>

      <main className="cl-pt-wrap">
        <section className="cl-pt-hero">
          <div className="cl-pt-hero-text">
            <p className="cl-pt-eyebrow">Confirmação self-service</p>
            <h1 className="cl-pt-title">Olá, {firstName}.</h1>
            <p className="cl-pt-sub">
              {isCancelled
                ? "Esta consulta está cancelada. Você pode agendar um novo horário direto no site da clínica."
                : "Confirme sua presença em 1 clique ou troque de horário sem esperar atendimento na recepção."}
            </p>
          </div>
          <span className={`cl-pt-status cl-pt-status--${st.tone}`}>
            {st.tone === "ok" ? (
              <CircleCheck size={16} />
            ) : st.tone === "err" ? (
              <CircleX size={16} />
            ) : (
              <Clock size={16} />
            )}
            <span>{st.label}</span>
          </span>
        </section>

        {feedback && (
          <div
            role="status"
            className={`cl-pt-banner cl-pt-banner--${feedback.tone}`}
          >
            {feedback.tone === "ok" ? (
              <CircleCheck size={18} style={{ flex: "none", marginTop: 2 }} />
            ) : (
              <CircleExclamationPoint size={18} style={{ flex: "none", marginTop: 2 }} />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        <div className="cl-pt-grid">
          <div className="cl-pt-col">
            <section className="cl-pt-sheet" aria-label="Detalhes da consulta">
              <div className="cl-pt-date-band">
                <div>
                  <span className="cl-pt-meta-label">Data agendada</span>
                  <div className="cl-pt-date-big">{formatFullDatePt(appointment.startsAt)}</div>
                </div>
                <span className="cl-pt-time-pill">
                  <Clock size={16} />
                  <span>
                    {formatTimeBr(appointment.startsAt)} – {formatTimeBr(appointment.endsAt)}
                  </span>
                </span>
              </div>

              <div className="cl-pt-doc-row">
                {professional.avatarUrl ? (
                  <img
                    src={professional.avatarUrl}
                    alt={professional.name}
                    width={56}
                    height={56}
                    className="cl-pt-avatar"
                  />
                ) : (
                  <span className="cl-pt-avatar-fallback" aria-hidden="true">
                    {getInitials(professional.name)}
                  </span>
                )}
                <div style={{ minWidth: 0 }}>
                  <div className="cl-pt-meta-val">{professional.name}</div>
                  <div className="cl-pt-sub" style={{ fontSize: "var(--fs-sm)" }}>
                    {professional.role}
                    {professional.registry ? ` · ${professional.registry}` : ""}
                  </div>
                  {professional.roomName && (
                    <div className="cl-pt-hint">{professional.roomName}</div>
                  )}
                </div>
              </div>

              <hr className="cl-pt-divider" />

              <div className="cl-pt-meta-list">
                <div className="cl-pt-meta-item">
                  <span className="cl-pt-meta-label">Procedimento</span>
                  <span className="cl-pt-meta-val">{appointment.title}</span>
                  <span className="cl-pt-hint">Duração prevista: {appointment.durationMin} min</span>
                </div>

                <div className="cl-pt-meta-item">
                  <span className="cl-pt-meta-label">Valor da consulta</span>
                  <span className="cl-pt-meta-val mono">
                    {formatCurrency(appointment.priceCents)}
                  </span>
                  {appointment.depositCents > 0 && (
                    <span className="cl-pt-hint">
                      Sinal de {formatCurrency(appointment.depositCents)} abatido no dia
                    </span>
                  )}
                </div>

                <div className="cl-pt-meta-item" style={{ gridColumn: "1 / -1" }}>
                  <span className="cl-pt-meta-label">Endereço</span>
                  <span
                    className="cl-pt-meta-val"
                    style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
                  >
                    <MapPin size={15} style={{ flex: "none" }} />
                    <span>
                      {clinic.address}
                      {clinic.city ? ` · ${clinic.city}/${clinic.state}` : ""}
                    </span>
                  </span>
                  {clinic.mapsUrl && (
                    <a
                      href={clinic.mapsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="cl-pt-hint"
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        color: "var(--cl-cor)",
                        fontWeight: 700,
                        textDecoration: "none",
                        marginTop: 4,
                      }}
                    >
                      <span>Abrir rota no Google Maps</span>
                      <ExternalLink size={13} />
                    </a>
                  )}
                </div>
              </div>

              {!isFinalized && (
                <>
                  <hr className="cl-pt-divider" />
                  <div className="cl-pt-actions">
                    {!isConfirmed ? (
                      <button
                        type="button"
                        className="cl-cta"
                        disabled={Boolean(actionBusy)}
                        onClick={() => void handleConfirmPresence()}
                      >
                        {actionBusy === "confirm" ? (
                          <LoaderCircle size={18} className="cl-spin" />
                        ) : (
                          <CircleCheck size={18} />
                        )}
                        <span>Confirmar presença em 1 clique</span>
                      </button>
                    ) : (
                      <div className="cl-pt-banner cl-pt-banner--ok" style={{ flex: "1 1 100%" }}>
                        <CircleCheck size={18} style={{ flex: "none", marginTop: 2 }} />
                        <span>
                          Sua presença está confirmada
                          {appointment.confirmedAt
                            ? ` desde ${formatDateBr(appointment.confirmedAt)} às ${formatTimeBr(appointment.confirmedAt)}`
                            : ""}
                          . Se precisar ajustar o horário, troque abaixo sem fila.
                        </span>
                      </div>
                    )}

                    <button
                      type="button"
                      className="cl-sec"
                      disabled={Boolean(actionBusy)}
                      onClick={openReschedule}
                    >
                      <CalendarClock size={18} />
                      <span>{reschedOpen ? "Fechar horários" : "Reagendar horário"}</span>
                    </button>
                  </div>
                </>
              )}

              {isCancelled && (
                <div className="cl-pt-actions">
                  <button
                    type="button"
                    className="cl-cta"
                    onClick={() => navigate(`/c/${clinic.slug}`)}
                  >
                    <Calendar size={18} />
                    <span>Agendar novo horário</span>
                  </button>
                </div>
              )}

              {reschedOpen && !isFinalized && (
                <div className="cl-pt-resched" aria-label="Escolher novo horário">
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 12,
                      flexWrap: "wrap",
                    }}
                  >
                    <div>
                      <h2 className="cl-pt-sec-title" style={{ fontSize: "var(--fs-md)" }}>
                        Escolha um novo horário livre
                      </h2>
                      <p className="cl-pt-hint">
                        Agenda em tempo real de {professional.name}. Seu horário atual só é liberado
                        quando você confirmar a troca.
                      </p>
                    </div>
                    <div style={{ display: "inline-flex", gap: 8 }}>
                      <button
                        type="button"
                        className="cl-pt-ghost-btn"
                        disabled={!canMovePrevWindow || slotsLoading}
                        onClick={() => {
                          const prev = addDaysStr(windowStart, -10);
                          const safePrev = prev < getTodayStr() ? getTodayStr() : prev;
                          setWindowStart(safePrev);
                          void loadAvailableSlots(safePrev, data);
                        }}
                      >
                        <ArrowLeft size={15} />
                        <span>Anteriores</span>
                      </button>
                      <button
                        type="button"
                        className="cl-pt-ghost-btn"
                        disabled={!canMoveNextWindow || slotsLoading}
                        onClick={() => {
                          const next = addDaysStr(windowStart, 10);
                          setWindowStart(next);
                          void loadAvailableSlots(next, data);
                        }}
                      >
                        <span>+10 dias</span>
                        <ArrowRight size={15} />
                      </button>
                    </div>
                  </div>

                  {slotsLoading && (
                    <div className="cl-pt-banner">
                      <LoaderCircle size={18} className="cl-spin" />
                      <span>Consultando horários livres na agenda...</span>
                    </div>
                  )}

                  {slotsError && (
                    <div className="cl-pt-banner cl-pt-banner--err">
                      <CircleExclamationPoint size={18} />
                      <span>{slotsError}</span>
                    </div>
                  )}

                  {!slotsLoading && !slotsError && slotDays.length === 0 && (
                    <div className="cl-pt-banner">
                      <Calendar size={18} />
                      <span>
                        Sem horários livres nesta janela de 10 dias. Avance para os próximos dias ou
                        fale no WhatsApp.
                      </span>
                    </div>
                  )}

                  {!slotsLoading && slotDays.length > 0 && (
                    <>
                      <div className="cl-pt-days-strip" role="listbox" aria-label="Dias disponíveis">
                        {slotDays.map((d) => {
                          const label = formatShortDay(d.date);
                          const active = d.date === selectedDay;
                          return (
                            <button
                              key={d.date}
                              type="button"
                              className="cl-pt-day-chip"
                              aria-pressed={active}
                              onClick={() => {
                                setSelectedDay(d.date);
                                setSelectedSlot(null);
                              }}
                            >
                              <span
                                style={{
                                  fontSize: "var(--fs-xs)",
                                  fontWeight: 700,
                                  opacity: active ? 0.9 : 0.65,
                                }}
                              >
                                {label.wd}
                              </span>
                              <span className="mono" style={{ fontSize: "var(--fs-sm)", fontWeight: 800 }}>
                                {label.dm}
                              </span>
                            </button>
                          );
                        })}
                      </div>

                      {groupedSlots.map((group) => (
                        <div key={group.label} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                          <span className="cl-pt-meta-label">{group.label}</span>
                          <div className="cl-pt-slots-grid">
                            {group.items.map((slot) => {
                              const picked = selectedSlot?.startsAt === slot.startsAt;
                              return (
                                <button
                                  key={slot.startsAt}
                                  type="button"
                                  className="cl-pt-slot-btn"
                                  aria-pressed={picked}
                                  onClick={() => setSelectedSlot(slot)}
                                >
                                  {slot.time || formatTimeBr(slot.startsAt)}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ))}

                      <div className="cl-pt-actions" style={{ paddingTop: 4 }}>
                        <button
                          type="button"
                          className="cl-cta"
                          disabled={!selectedSlot || Boolean(actionBusy)}
                          onClick={() => void handleRescheduleSubmit()}
                        >
                          {actionBusy === "reschedule" ? (
                            <LoaderCircle size={18} className="cl-spin" />
                          ) : (
                            <RefreshCw size={18} />
                          )}
                          <span>
                            {selectedSlot
                              ? `Trocar para ${formatDateBr(selectedSlot.startsAt)} às ${selectedSlot.time || formatTimeBr(selectedSlot.startsAt)}`
                              : "Selecione um horário acima"}
                          </span>
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}

              {!isFinalized && (
                <div style={{ paddingTop: 4 }}>
                  {!cancelOpen ? (
                    <button
                      type="button"
                      className="cl-pt-ghost-btn"
                      onClick={() => {
                        setCancelOpen(true);
                        setReschedOpen(false);
                      }}
                    >
                      <CircleX size={15} />
                      <span>Não consigo comparecer — preciso cancelar</span>
                    </button>
                  ) : (
                    <div className="cl-pt-resched">
                      <div className="cl-pt-field">
                        <label htmlFor="cancel-reason" className="cl-pt-label">
                          Motivo do cancelamento (opcional)
                        </label>
                        <input
                          id="cancel-reason"
                          type="text"
                          className="cl-pt-input"
                          value={cancelReason}
                          onChange={(e) => setCancelReason(e.target.value)}
                          placeholder="Ex.: imprevisto no trabalho, prefiro remarcar semana que vem"
                        />
                      </div>
                      <div className="cl-pt-actions">
                        <button
                          type="button"
                          className="cl-pt-danger-btn"
                          disabled={Boolean(actionBusy)}
                          onClick={() => void handleCancelSubmit()}
                        >
                          {actionBusy === "cancel" ? (
                            <LoaderCircle size={16} className="cl-spin" />
                          ) : (
                            <CircleX size={16} />
                          )}
                          <span>Confirmar cancelamento</span>
                        </button>
                        <button
                          type="button"
                          className="cl-pt-ghost-btn"
                          onClick={() => setCancelOpen(false)}
                        >
                          Manter consulta
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>

          <aside className="cl-pt-col cl-pt-sticky">
            {appointment.depositCents > 0 && !isCancelled && (
              <section className="cl-pt-sheet" aria-label="Sinal Pix de confirmação">
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                  }}
                >
                  <div>
                    <p className="cl-pt-eyebrow">Sinal anti-falta</p>
                    <h2 className="cl-pt-sec-title mono">
                      {formatCurrency(appointment.depositCents)}
                    </h2>
                  </div>
                  <span
                    className={`cl-pt-status ${
                      appointment.depositStatus === "paid"
                        ? "cl-pt-status--ok"
                        : appointment.depositStatus === "reported"
                          ? "cl-pt-status--info"
                          : "cl-pt-status--warn"
                    }`}
                  >
                    <QrCode size={15} />
                    <span>
                      {appointment.depositStatus === "paid"
                        ? "Sinal pago"
                        : appointment.depositStatus === "reported"
                          ? "Em conferência"
                          : "Pendente"}
                    </span>
                  </span>
                </div>

                {appointment.depositStatus === "paid" ? (
                  <div className="cl-pt-banner cl-pt-banner--ok">
                    <ShieldCheck size={18} style={{ flex: "none", marginTop: 2 }} />
                    <span>
                      Sinal recebido e confirmado. O valor de{" "}
                      <strong>{formatCurrency(appointment.depositCents)}</strong> já está abatido da
                      sua consulta.
                    </span>
                  </div>
                ) : (
                  <div className="cl-pt-pix-wrap">
                    <p className="cl-pt-sub" style={{ fontSize: "var(--fs-sm)" }}>
                      {clinic.depositPolicy ||
                        "O sinal garante sua vaga exclusiva na agenda e é 100% abatido no valor total no dia da consulta."}
                    </p>

                    {pix?.qrDataUrl && (
                      <div className="cl-pt-qr-frame">
                        <img src={pix.qrDataUrl} alt="QR Code Pix para pagamento do sinal" width={184} height={184} />
                      </div>
                    )}

                    {pix?.payload && (
                      <>
                        <div className="cl-pt-pix-code" aria-label="Código Pix Copia e Cola">
                          {pix.payload}
                        </div>

                        <button
                          type="button"
                          className="cl-cta"
                          onClick={() => void handleCopyPix()}
                        >
                          {pixCopied ? <Check size={18} /> : <Copy size={18} />}
                          <span>{pixCopied ? "Pix copiado!" : "Copiar Pix Copia e Cola"}</span>
                        </button>
                      </>
                    )}

                    {appointment.depositStatus === "reported" ? (
                      <div className="cl-pt-banner cl-pt-banner--ok">
                        <CircleCheck size={18} style={{ flex: "none", marginTop: 2 }} />
                        <span>
                          Recebemos seu aviso de pagamento. A recepção confirmará a baixa em breve.
                        </span>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="cl-sec"
                        disabled={Boolean(actionBusy)}
                        onClick={() => void handleDeclarePix()}
                      >
                        {actionBusy === "declare_pix" ? (
                          <LoaderCircle size={17} className="cl-spin" />
                        ) : (
                          <CircleCheck size={17} />
                        )}
                        <span>Já paguei o Pix — avisar recepção</span>
                      </button>
                    )}
                  </div>
                )}
              </section>
            )}

            <section className="cl-pt-sheet" aria-label="Ações úteis para sua consulta">
              <div>
                <p className="cl-pt-eyebrow">Antes da consulta</p>
                <h2 className="cl-pt-sec-title" style={{ fontSize: "var(--fs-md)" }}>
                  Deixe tudo pronto
                </h2>
              </div>

              <div className="cl-pt-link-row">
                {links.triageUrl && !isCancelled && (
                  <button
                    type="button"
                    className="cl-pt-link-btn"
                    onClick={() => navigate(links.triageUrl!)}
                  >
                    <span className="cl-pt-link-btn-left">
                      <ClipboardCheck size={19} style={{ color: "var(--cl-cor)", flex: "none" }} />
                      <span>
                        <span style={{ display: "block" }}>
                          {appointment.triageCompletedAt
                            ? "Pré-triagem enviada (ver ou editar)"
                            : "Preencher pré-triagem digital (2 min)"}
                        </span>
                        <span className="cl-pt-hint" style={{ fontWeight: 500 }}>
                          {appointment.triageCompletedAt
                            ? "O profissional já tem seu resumo pronto"
                            : "Evite formulários de papel na recepção"}
                        </span>
                      </span>
                    </span>
                    <ArrowRight size={17} />
                  </button>
                )}

                {!isCancelled && (
                  <a href={links.icsUrl} download className="cl-pt-link-btn">
                    <span className="cl-pt-link-btn-left">
                      <CalendarPlus size={19} style={{ color: "var(--cl-cor)", flex: "none" }} />
                      <span>
                        <span style={{ display: "block" }}>Adicionar à minha agenda (.ics)</span>
                        <span className="cl-pt-hint" style={{ fontWeight: 500 }}>
                          Google Agenda, Apple Calendário ou Outlook
                        </span>
                      </span>
                    </span>
                    <ArrowRight size={17} />
                  </a>
                )}

                {links.whatsappUrl && (
                  <a
                    href={links.whatsappUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="cl-pt-link-btn"
                  >
                    <span className="cl-pt-link-btn-left">
                      <MessageCircle size={19} style={{ color: "var(--ok)", flex: "none" }} />
                      <span>
                        <span style={{ display: "block" }}>Falar com a recepção no WhatsApp</span>
                        <span className="cl-pt-hint" style={{ fontWeight: 500 }}>
                          {clinic.phone || clinic.whatsapp}
                        </span>
                      </span>
                    </span>
                    <ExternalLink size={16} />
                  </a>
                )}
              </div>
            </section>
          </aside>
        </div>
      </main>
    </div>
  );
};
