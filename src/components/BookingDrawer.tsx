import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Calendar,
  CalendarCheck,
  CalendarPlus,
  Check,
  CircleCheck,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Clock,
  Copy,
  ExternalLink,
  LinkHorizontal,
  LoaderCircle,
  MapPin,
  MessageCircle,
  QrCode,
  RefreshCw,
  Search,
  ShieldCheck,
  User,
  Users,
  X,
} from "lucide-react";
import {
  ApiError,
  api,
  formatCurrency,
  formatDateBr,
  formatTimeBr,
  type ProfessionalItem,
  type PublicBookResponse,
  type PublicClinicPayload,
  type PublicSlot,
  type PublicSlotDay,
  type ServiceItem,
} from "../lib/api";
import { navigate } from "../lib/router";

export interface BookingDrawerProps {
  open: boolean;
  clinic: PublicClinicPayload["clinic"];
  services: ServiceItem[];
  professionals: ProfessionalItem[];
  initialServiceId?: string | null;
  initialProfessionalId?: string | null;
  onClose: () => void;
  onBooked?: (result: PublicBookResponse) => void;
}

type WizardStep = 1 | 2 | 3 | 4;

const STEP_ITEMS: Array<{ id: WizardStep; short: string; label: string }> = [
  { id: 1, short: "1", label: "Procedimento" },
  { id: 2, short: "2", label: "Profissional" },
  { id: 3, short: "3", label: "Dia e hora" },
  { id: 4, short: "4", label: "Seus dados" },
];

const WEEKDAY_SHORT = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
const WEEKDAY_LONG = [
  "Domingo",
  "Segunda-feira",
  "Terça-feira",
  "Quarta-feira",
  "Quinta-feira",
  "Sexta-feira",
  "Sábado",
];

function getSaoPauloTodayStr(): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Sao_Paulo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function addDaysToIsoDate(dateStr: string, offsetDays: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + offsetDays, 12, 0, 0));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function getDayOfWeek(dateStr: string): number {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).getUTCDay();
}

function formatDayShort(dateStr: string): string {
  const parts = dateStr.split("-");
  if (parts.length !== 3) return dateStr;
  return `${parts[2]}/${parts[1]}`;
}

function formatFriendlyDateTime(startsAt: string): string {
  if (!startsAt) return "";
  const datePart = startsAt.slice(0, 10);
  const timePart = formatTimeBr(startsAt);
  const dow = WEEKDAY_SHORT[getDayOfWeek(datePart)] || "";
  return `${dow}, ${formatDateBr(datePart)} às ${timePart}`;
}

function formatFriendlyDateLong(dateStr: string): string {
  const dow = WEEKDAY_LONG[getDayOfWeek(dateStr)] || "";
  return `${dow}, ${formatDateBr(dateStr)}`;
}

function formatPhoneMask(raw: string): string {
  const digits = raw.replace(/\D/g, "").slice(0, 11);
  if (digits.length <= 2) return digits.length ? `(${digits}` : "";
  if (digits.length <= 6) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
  if (digits.length <= 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
}

function formatCpfMask(raw: string): string {
  const digits = raw.replace(/\D/g, "").slice(0, 11);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 3)}.${digits.slice(3)}`;
  if (digits.length <= 9) return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6)}`;
  return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
}

function readUtmParams(): { utmSource?: string; utmCampaign?: string } {
  if (typeof window === "undefined") return {};
  const params = new URLSearchParams(window.location.search);
  const utmSource = params.get("utm_source")?.trim() || undefined;
  const utmCampaign = params.get("utm_campaign")?.trim() || undefined;
  return { utmSource, utmCampaign };
}

function buildFallbackWhatsApp(phone?: string | null, message?: string): string {
  const digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return "";
  const normalized = digits.startsWith("55") ? digits : `55${digits}`;
  return `https://wa.me/${normalized}?text=${encodeURIComponent(
    message || "Olá! Preciso de ajuda para agendar um horário.",
  )}`;
}

async function copyTextSafe(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback abaixo
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "true");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    ta.style.pointerEvents = "none";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function classifyPeriod(timeStr: string): "manha" | "tarde" | "noite" {
  const hh = Number(String(timeStr || "0").slice(0, 2));
  if (hh < 12) return "manha";
  if (hh < 18) return "tarde";
  return "noite";
}

export const BookingDrawer: React.FC<BookingDrawerProps> = ({
  open,
  clinic,
  services,
  professionals,
  initialServiceId = null,
  initialProfessionalId = null,
  onClose,
  onBooked,
}) => {
  const [step, setStep] = useState<WizardStep>(1);
  const [serviceQuery, setServiceQuery] = useState("");
  const [selectedServiceId, setSelectedServiceId] = useState<string>("");
  const [selectedProfessionalId, setSelectedProfessionalId] = useState<string>("");
  const [presetProfLocked, setPresetProfLocked] = useState<boolean>(false);

  // Passo 3 — agenda real
  const [windowOffsetDays, setWindowOffsetDays] = useState<number>(0);
  const [slotDays, setSlotDays] = useState<PublicSlotDay[]>([]);
  const [selectedDate, setSelectedDate] = useState<string>("");
  const [selectedSlot, setSelectedSlot] = useState<PublicSlot | null>(null);
  const [slotsLoading, setSlotsLoading] = useState<boolean>(false);
  const [slotsError, setSlotsError] = useState<string>("");
  const [conflictNotice, setConflictNotice] = useState<string>("");

  // Passo 4 — dados do paciente
  const [patientName, setPatientName] = useState<string>("");
  const [patientPhone, setPatientPhone] = useState<string>("");
  const [patientEmail, setPatientEmail] = useState<string>("");
  const [patientCpf, setPatientCpf] = useState<string>("");
  const [chiefComplaint, setChiefComplaint] = useState<string>("");
  const [formError, setFormError] = useState<string>("");
  const [submitting, setSubmitting] = useState<boolean>(false);

  // Tela pos-agendamento
  const [bookedResult, setBookedResult] = useState<PublicBookResponse | null>(null);
  const [pixCopied, setPixCopied] = useState<boolean>(false);
  const [confirmLinkCopied, setConfirmLinkCopied] = useState<boolean>(false);

  const bodyScrollRef = useRef<HTMLDivElement | null>(null);
  const todayStr = useMemo(() => getSaoPauloTodayStr(), [open]);

  // Inicializa o wizard ao abrir a gaveta
  useEffect(() => {
    if (!open) return;

    const validService =
      initialServiceId && services.some((s) => s.id === initialServiceId)
        ? initialServiceId
        : "";
    const validProf =
      initialProfessionalId && professionals.some((p) => p.id === initialProfessionalId)
        ? initialProfessionalId
        : "";

    setBookedResult(null);
    setPixCopied(false);
    setConfirmLinkCopied(false);
    setServiceQuery("");
    setFormError("");
    setConflictNotice("");
    setSlotsError("");
    setSelectedSlot(null);
    setSelectedDate("");
    setWindowOffsetDays(0);

    setSelectedServiceId(validService);
    setSelectedProfessionalId(validProf);
    setPresetProfLocked(Boolean(validProf));

    if (validService && validProf) {
      setStep(3);
    } else if (validService) {
      setStep(2);
    } else {
      setStep(1);
    }
    // Só reinicia ao abrir ou trocar o atalho. Depender de services/professionals apagava a
    // reserva recém-feita: a página recarrega a clínica depois de agendar e o Pix sumia.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialServiceId, initialProfessionalId]);

  // Travamento de scroll no body + tecla Escape
  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  // Volta o scroll interno para o topo ao trocar de passo
  useEffect(() => {
    if (bodyScrollRef.current) {
      bodyScrollRef.current.scrollTo({ top: 0, behavior: "auto" });
    }
  }, [step, bookedResult]);

  const selectedService = useMemo(
    () => services.find((s) => s.id === selectedServiceId) || null,
    [services, selectedServiceId],
  );

  const selectedProfessional = useMemo(
    () => professionals.find((p) => p.id === selectedProfessionalId) || null,
    [professionals, selectedProfessionalId],
  );

  // Paciente pode escolher pagar tudo na clínica (dinheiro, cartão ou Pix), se a clínica deixar.
  const [naClinica, setNaClinica] = useState(false);
  const sinalDoServico = useMemo(() => {
    if (!selectedService) return 0;
    if (clinic.depositRequired === false) return 0;
    return Math.max(0, Number(selectedService.depositCents) || 0);
  }, [clinic.depositRequired, selectedService]);
  const podePagarNaClinica = clinic.payAtClinic !== false && sinalDoServico > 0;
  const depositRequiredCents = podePagarNaClinica && naClinica ? 0 : sinalDoServico;

  const filteredServices = useMemo(() => {
    const q = serviceQuery.trim().toLowerCase();
    if (!q) return services;
    return services.filter((srv) =>
      [srv.name, srv.category, srv.description]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }, [services, serviceQuery]);

  const loadLiveSlots = useCallback(
    async (serviceId: string, profId: string, offsetDays: number) => {
      if (!clinic.slug || !serviceId) return;
      setSlotsLoading(true);
      setSlotsError("");
      setSelectedSlot(null);

      try {
        const startDate = addDaysToIsoDate(todayStr, offsetDays);
        const res = await api.pub.getSlots(clinic.slug, {
          date: startDate,
          days: 10,
          serviceId,
          professionalId: profId || undefined,
        });
        const days = res.days || [];
        setSlotDays(days);
        const firstDayWithSlots = days.find((d) => d.slots && d.slots.length > 0);
        setSelectedDate(firstDayWithSlots ? firstDayWithSlots.date : days[0]?.date || "");
      } catch (err) {
        setSlotsError(
          err instanceof Error
            ? err.message
            : "Não foi possível consultar os horários livres agora.",
        );
        setSlotDays([]);
      } finally {
        setSlotsLoading(false);
      }
    },
    [clinic.slug, todayStr],
  );

  // Carrega slots reais sempre que entrar no passo 3 ou mudar filtro/janela
  useEffect(() => {
    if (!open || bookedResult || step !== 3 || !selectedServiceId) return;
    void loadLiveSlots(selectedServiceId, selectedProfessionalId, windowOffsetDays);
  }, [
    open,
    bookedResult,
    step,
    selectedServiceId,
    selectedProfessionalId,
    windowOffsetDays,
    loadLiveSlots,
  ]);

  const activeDay = useMemo(
    () => slotDays.find((d) => d.date === selectedDate) || slotDays[0] || null,
    [slotDays, selectedDate],
  );

  const totalSlotsInWindow = useMemo(
    () => slotDays.reduce((acc, day) => acc + (day.availableCount || 0), 0),
    [slotDays],
  );

  const groupedActiveSlots = useMemo(() => {
    const slots = activeDay?.slots || [];
    const manha: PublicSlot[] = [];
    const tarde: PublicSlot[] = [];
    const noite: PublicSlot[] = [];
    for (const s of slots) {
      const p = classifyPeriod(s.time);
      if (p === "manha") manha.push(s);
      else if (p === "tarde") tarde.push(s);
      else noite.push(s);
    }
    return { manha, tarde, noite };
  }, [activeDay]);

  const effectiveProfLabel = useMemo(() => {
    if (selectedProfessional) {
      return selectedProfessional.roomName
        ? `${selectedProfessional.name} · ${selectedProfessional.roomName}`
        : selectedProfessional.name;
    }
    const slotProfs = selectedSlot?.professionals;
    if (slotProfs && slotProfs.length > 0) {
      const first = slotProfs[0];
      const base = first.roomName ? `${first.name} · ${first.roomName}` : first.name;
      return slotProfs.length > 1 ? `${base} (+${slotProfs.length - 1} livre)` : base;
    }
    return "Especialista disponível na unidade";
  }, [selectedProfessional, selectedSlot]);

  const handleSelectService = (serviceId: string) => {
    setSelectedServiceId(serviceId);
    setSelectedSlot(null);
    setConflictNotice("");
    setWindowOffsetDays(0);
    if (presetProfLocked && selectedProfessionalId) {
      setStep(3);
    } else {
      setStep(2);
    }
  };

  const handleSelectProfessional = (profId: string) => {
    setSelectedProfessionalId(profId);
    setPresetProfLocked(false);
    setSelectedSlot(null);
    setConflictNotice("");
    setWindowOffsetDays(0);
    setStep(3);
  };

  const handleStepClick = (target: WizardStep) => {
    if (bookedResult) return;
    if (target === 1) {
      setStep(1);
      return;
    }
    if (target === 2 && selectedServiceId) {
      setStep(2);
      return;
    }
    if (target === 3 && selectedServiceId) {
      setStep(3);
      return;
    }
    if (target === 4 && selectedServiceId && selectedSlot) {
      setStep(4);
    }
  };

  const handleSubmitBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");

    const cleanName = patientName.trim();
    const phoneDigits = patientPhone.replace(/\D/g, "");
    const cpfDigits = patientCpf.replace(/\D/g, "");

    if (cleanName.length < 2) {
      setFormError("Informe seu nome completo para registrar a consulta.");
      return;
    }
    if (phoneDigits.length < 10) {
      setFormError("Informe um WhatsApp válido com DDD (ex.: (11) 99999-9999).");
      return;
    }
    if (cpfDigits.length > 0 && cpfDigits.length !== 11) {
      setFormError("Se preencher o CPF, digite os 11 números completos.");
      return;
    }
    if (!selectedServiceId || !selectedSlot) {
      setFormError("Selecione o procedimento e um horário disponível.");
      return;
    }

    setSubmitting(true);
    try {
      const utms = readUtmParams();
      const chosenProfId =
        selectedProfessionalId ||
        selectedSlot.professionalId ||
        selectedSlot.professionalIds?.[0] ||
        undefined;

      const response = await api.pub.book(clinic.slug, {
        serviceId: selectedServiceId,
        professionalId: chosenProfId,
        startsAt: selectedSlot.startsAt,
        patientName: cleanName,
        patientPhone: patientPhone.trim(),
        patientEmail: patientEmail.trim() || undefined,
        cpf: patientCpf.trim() || undefined,
        chiefComplaint: chiefComplaint.trim() || undefined,
        utmSource: utms.utmSource,
        utmCampaign: utms.utmCampaign,
        pagarNaClinica: podePagarNaClinica && naClinica ? true : undefined,
      });

      setBookedResult(response);
      onBooked?.(response);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 409 || err.code === "SLOT_CONFLICT")) {
        setConflictNotice(
          err.message ||
            "Esse horário acabou de ser reservado por outro paciente. Escolha outro horário livre abaixo.",
        );
        setSelectedSlot(null);
        setStep(3);
        void loadLiveSlots(selectedServiceId, selectedProfessionalId, windowOffsetDays);
        return;
      }
      setFormError(
        err instanceof Error
          ? err.message
          : "Não foi possível concluir o agendamento. Tente novamente.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyPix = async () => {
    if (!bookedResult?.pix?.payload) return;
    const ok = await copyTextSafe(bookedResult.pix.payload);
    if (ok) {
      setPixCopied(true);
      window.setTimeout(() => setPixCopied(false), 3200);
    }
  };

  const handleCopyConfirmLink = async () => {
    if (!bookedResult?.links?.confirmUrl) return;
    const fullUrl = `${window.location.origin}${bookedResult.links.confirmUrl}`;
    const ok = await copyTextSafe(fullUrl);
    if (ok) {
      setConfirmLinkCopied(true);
      window.setTimeout(() => setConfirmLinkCopied(false), 2800);
    }
  };

  const handleStartAnother = () => {
    setBookedResult(null);
    setPixCopied(false);
    setConfirmLinkCopied(false);
    setSelectedSlot(null);
    setConflictNotice("");
    setFormError("");
    setWindowOffsetDays(0);
    setStep(1);
  };

  if (!open) return null;

  const fallbackWhatsApp = buildFallbackWhatsApp(
    clinic.whatsapp || clinic.phone,
    `Olá! Estava agendando ${selectedService?.name || "uma consulta"} pelo site da ${clinic.name} e gostaria de verificar um encaixe.`,
  );

  return (
    <div
      className="cl-drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cl-booking-title"
    >
      <button
        type="button"
        className="cl-drawer-scrim"
        aria-label="Fechar janela de agendamento"
        onClick={onClose}
      />

      <div className="cl-drawer cl-booking-drawer">
        {/* CABECALHO */}
        <div className="cl-drawer-head">
          <div className="cl-booking-head-info">
            <span className="cl-booking-kicker">
              {bookedResult ? "Reserva registrada na agenda" : clinic.name}
            </span>
            <h2 id="cl-booking-title">
              {bookedResult
                ? "Horário reservado"
                : step === 1
                  ? "Escolha o procedimento"
                  : step === 2
                    ? "Escolha o especialista"
                    : step === 3
                      ? "Escolha dia e horário"
                      : "Finalize seu agendamento"}
            </h2>
          </div>
          <button
            type="button"
            className="cl-drawer-close"
            onClick={onClose}
            aria-label="Fechar agendamento"
          >
            <X size={20} strokeWidth={2} />
          </button>
        </div>

        {/* STEPPER 4 PASSOS */}
        {!bookedResult && (
          <nav className="cl-stepper" aria-label="Etapas do agendamento">
            {STEP_ITEMS.map((item) => {
              const isCurrent = step === item.id;
              const isDone = step > item.id;
              const isReachable =
                item.id === 1 ||
                (item.id === 2 && Boolean(selectedServiceId)) ||
                (item.id === 3 && Boolean(selectedServiceId)) ||
                (item.id === 4 && Boolean(selectedServiceId && selectedSlot));
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`cl-step-pill ${isCurrent ? "is-active" : ""} ${isDone ? "is-done" : ""}`}
                  onClick={() => handleStepClick(item.id)}
                  disabled={!isReachable}
                  aria-current={isCurrent ? "step" : undefined}
                >
                  <span className="cl-step-num" aria-hidden="true">
                    {isDone ? <Check size={13} strokeWidth={2.5} /> : item.short}
                  </span>
                  <span className="cl-step-label">{item.label}</span>
                </button>
              );
            })}
          </nav>
        )}

        {/* CORPO COM SCROLL */}
        <div className="cl-drawer-body" ref={bodyScrollRef}>
          {/* ================= PASSO 1 — PROCEDIMENTO ================= */}
          {!bookedResult && step === 1 && (
            <div className="cl-bk-section">
              <p className="cl-bk-intro">
                Valores, duração e sinal Pix transparentes antes de reservar. O sinal é 100% abatido
                no dia da consulta.
              </p>

              {services.length > 5 && (
                <div className="cl-bk-search">
                  <Search size={16} strokeWidth={2} aria-hidden="true" />
                  <input
                    type="search"
                    value={serviceQuery}
                    onChange={(e) => setServiceQuery(e.target.value)}
                    placeholder="Buscar atendimento ou especialidade..."
                    aria-label="Buscar procedimento"
                  />
                </div>
              )}

              <div className="cl-bk-list" role="radiogroup" aria-label="Procedimentos disponíveis">
                {filteredServices.map((srv) => {
                  const isSelected = srv.id === selectedServiceId;
                  const showDeposit = clinic.depositRequired !== false && srv.depositCents > 0;
                  return (
                    <button
                      key={srv.id}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      className={`cl-bk-card ${isSelected ? "is-selected" : ""}`}
                      onClick={() => handleSelectService(srv.id)}
                    >
                      <div className="cl-bk-card-top">
                        <div className="cl-bk-card-meta">
                          {srv.category && <span className="cl-bk-tag">{srv.category}</span>}
                          <span className="cl-bk-dur">
                            <Clock size={13} strokeWidth={2} aria-hidden="true" />
                            {srv.durationMin} min
                          </span>
                        </div>
                        <span className="cl-bk-price">{formatCurrency(srv.priceCents)}</span>
                      </div>

                      <strong className="cl-bk-card-title">{srv.name}</strong>
                      {srv.description && <p className="cl-bk-card-desc">{srv.description}</p>}

                      <div className="cl-bk-card-foot">
                        <span className={`cl-bk-pix-badge ${showDeposit ? "has-pix" : ""}`}>
                          <ShieldCheck size={14} strokeWidth={2} aria-hidden="true" />
                          {showDeposit
                            ? `Sinal Pix ${formatCurrency(srv.depositCents)} (abatido)`
                            : "Sem sinal antecipado"}
                        </span>
                        <span className="cl-bk-card-go" aria-hidden="true">
                          Selecionar <ArrowRight size={14} strokeWidth={2} />
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>

              {filteredServices.length === 0 && (
                <p className="cl-bk-empty">
                  Nenhum procedimento encontrado para &ldquo;{serviceQuery}&rdquo;. Limpe a busca
                  para ver todos.
                </p>
              )}
            </div>
          )}

          {/* ================= PASSO 2 — PROFISSIONAL ================= */}
          {!bookedResult && step === 2 && (
            <div className="cl-bk-section">
              {selectedService && (
                <div className="cl-bk-recap">
                  <div>
                    <span>Procedimento selecionado</span>
                    <strong>
                      {selectedService.name} · {formatCurrency(selectedService.priceCents)} (
                      {selectedService.durationMin} min)
                    </strong>
                  </div>
                  <button
                    type="button"
                    className="cl-bk-link-btn"
                    onClick={() => setStep(1)}
                  >
                    Trocar
                  </button>
                </div>
              )}

              <div className="cl-bk-list" role="radiogroup" aria-label="Profissionais disponíveis">
                <button
                  type="button"
                  role="radio"
                  aria-checked={selectedProfessionalId === ""}
                  className={`cl-bk-prof-card is-any ${selectedProfessionalId === "" ? "is-selected" : ""}`}
                  onClick={() => handleSelectProfessional("")}
                >
                  <span className="cl-bk-prof-icon" aria-hidden="true">
                    <Users size={22} strokeWidth={2} />
                  </span>
                  <div className="cl-bk-prof-body">
                    <div className="cl-bk-prof-row">
                      <strong>Qualquer especialista disponível</strong>
                      <span className="cl-bk-tag-accent">Mais rápido</span>
                    </div>
                    <p>Mostra todos os horários livres da clínica para encaixe imediato.</p>
                  </div>
                  <ArrowRight size={18} strokeWidth={2} className="cl-bk-chevron" aria-hidden="true" />
                </button>

                {professionals.map((prof, idx) => {
                  const isSelected = selectedProfessionalId === prof.id;
                  const avatar =
                    prof.avatarUrl ||
                    prof.photoUrl ||
                    (idx % 2 === 0 ? "/clinica/medico-1.webp" : "/clinica/medico-2.webp");
                  return (
                    <button
                      key={prof.id}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      className={`cl-bk-prof-card ${isSelected ? "is-selected" : ""}`}
                      onClick={() => handleSelectProfessional(prof.id)}
                    >
                      <span className="cl-bk-prof-avatar">
                        <img src={avatar} alt={prof.name} width={56} height={56} />
                      </span>
                      <div className="cl-bk-prof-body">
                        <strong>{prof.name}</strong>
                        <span className="cl-bk-prof-role">
                          {prof.role || prof.specialty || prof.title || "Especialista"}
                        </span>
                        {(prof.registry || prof.roomName) && (
                          <span className="cl-bk-prof-reg">
                            {[prof.registry, prof.roomName].filter(Boolean).join(" · ")}
                          </span>
                        )}
                      </div>
                      <ArrowRight size={18} strokeWidth={2} className="cl-bk-chevron" aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* ================= PASSO 3 — DIA E HORARIO REAL ================= */}
          {!bookedResult && step === 3 && (
            <div className="cl-bk-section">
              <div className="cl-bk-recap">
                <div>
                  <span>
                    {selectedService?.name || "Consulta"} · {selectedService?.durationMin || 45} min
                  </span>
                  <strong>
                    {selectedProfessional
                      ? selectedProfessional.name
                      : "Qualquer especialista disponível"}
                  </strong>
                </div>
                <button
                  type="button"
                  className="cl-bk-link-btn"
                  onClick={() => setStep(2)}
                >
                  Alterar
                </button>
              </div>

              {conflictNotice && (
                <div className="cl-bk-alert is-warn" role="alert">
                  {conflictNotice}
                </div>
              )}

              <div className="cl-bk-range-bar">
                <span className="cl-bk-range-label">
                  <Calendar size={15} strokeWidth={2} aria-hidden="true" />
                  {windowOffsetDays === 0
                    ? "Próximos 10 dias"
                    : `A partir de ${formatDateBr(addDaysToIsoDate(todayStr, windowOffsetDays))}`}
                </span>
                <div className="cl-bk-range-actions">
                  <button
                    type="button"
                    className="cl-bk-icon-btn"
                    disabled={windowOffsetDays === 0 || slotsLoading}
                    onClick={() => setWindowOffsetDays((d) => Math.max(0, d - 10))}
                    aria-label="Ver 10 dias anteriores"
                  >
                    <ChevronLeft size={16} strokeWidth={2} />
                  </button>
                  <button
                    type="button"
                    className="cl-bk-icon-btn"
                    disabled={windowOffsetDays >= 20 || slotsLoading}
                    onClick={() => setWindowOffsetDays((d) => Math.min(20, d + 10))}
                    aria-label="Ver próximos 10 dias"
                  >
                    <ChevronRight size={16} strokeWidth={2} />
                  </button>
                </div>
              </div>

              {slotsLoading && (
                <div className="cl-bk-loading" role="status" aria-live="polite">
                  <LoaderCircle size={20} className="cl-spin" aria-hidden="true" />
                  <span>Consultando horários livres reais na agenda...</span>
                </div>
              )}

              {slotsError && (
                <div className="cl-bk-alert is-error" role="alert">
                  <span>{slotsError}</span>
                  <button
                    type="button"
                    className="cl-bk-link-btn"
                    onClick={() =>
                      void loadLiveSlots(selectedServiceId, selectedProfessionalId, windowOffsetDays)
                    }
                  >
                    <RefreshCw size={14} strokeWidth={2} aria-hidden="true" /> Tentar de novo
                  </button>
                </div>
              )}

              {!slotsLoading && !slotsError && totalSlotsInWindow === 0 && (
                <div className="cl-bk-empty-box">
                  <strong>Nenhum horário livre neste período</strong>
                  <p>
                    Avance para os próximos 10 dias ou chame a recepção no WhatsApp para um encaixe
                    prioritário.
                  </p>
                  <div className="cl-bk-empty-actions">
                    {windowOffsetDays < 20 && (
                      <button
                        type="button"
                        className="cl-sec"
                        onClick={() => setWindowOffsetDays((d) => d + 10)}
                      >
                        Ver próximos 10 dias
                      </button>
                    )}
                    {fallbackWhatsApp && (
                      <a
                        className="cl-sec"
                        href={fallbackWhatsApp}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <MessageCircle size={16} strokeWidth={2} aria-hidden="true" />
                        Pedir encaixe no WhatsApp
                      </a>
                    )}
                  </div>
                </div>
              )}

              {!slotsLoading && !slotsError && slotDays.length > 0 && totalSlotsInWindow > 0 && (
                <>
                  <div className="cl-day-strip" role="tablist" aria-label="Dias disponíveis">
                    {slotDays.map((day) => {
                      const isCurrent = day.date === activeDay?.date;
                      const hasSlots = day.availableCount > 0;
                      const isToday = day.date === todayStr;
                      return (
                        <button
                          key={day.date}
                          type="button"
                          role="tab"
                          aria-selected={isCurrent}
                          disabled={!hasSlots}
                          className={`cl-day-tab ${isCurrent ? "is-selected" : ""} ${!hasSlots ? "is-empty" : ""}`}
                          onClick={() => {
                            setSelectedDate(day.date);
                            setSelectedSlot(null);
                          }}
                        >
                          <span className="cl-day-dow">
                            {isToday ? "Hoje" : WEEKDAY_SHORT[day.dayOfWeek]}
                          </span>
                          <strong className="cl-day-num">{formatDayShort(day.date)}</strong>
                          <span className="cl-day-count">
                            {hasSlots
                              ? `${day.availableCount} livre${day.availableCount > 1 ? "s" : ""}`
                              : "Sem vaga"}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {activeDay && activeDay.slots.length > 0 && (
                    <div className="cl-slots-panel">
                      <p className="cl-slot-day-heading">
                        {formatFriendlyDateLong(activeDay.date)}
                      </p>

                      {(
                        [
                          { key: "manha", label: "Manhã", list: groupedActiveSlots.manha },
                          { key: "tarde", label: "Tarde", list: groupedActiveSlots.tarde },
                          { key: "noite", label: "Noite", list: groupedActiveSlots.noite },
                        ] as const
                      )
                        .filter((group) => group.list.length > 0)
                        .map((group) => (
                          <div className="cl-period-group" key={group.key}>
                            <span className="cl-period-label">{group.label}</span>
                            <div className="cl-slot-grid">
                              {group.list.map((slot) => {
                                const isPicked = selectedSlot?.startsAt === slot.startsAt;
                                return (
                                  <button
                                    key={slot.startsAt}
                                    type="button"
                                    className={`cl-slot-chip ${isPicked ? "is-selected" : ""}`}
                                    onClick={() => setSelectedSlot(slot)}
                                    aria-pressed={isPicked}
                                  >
                                    {slot.time}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        ))}

                      {selectedSlot && (
                        <div className="cl-bk-slot-picked">
                          <User size={16} strokeWidth={2} aria-hidden="true" />
                          <span>
                            <strong>{formatFriendlyDateTime(selectedSlot.startsAt)}</strong> ·{" "}
                            {effectiveProfLabel}
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* ================= PASSO 4 — DADOS + QUEIXA ================= */}
          {!bookedResult && step === 4 && (
            <form
              id="cl-booking-form"
              className="cl-bk-section"
              onSubmit={handleSubmitBooking}
              noValidate
            >
              <div className="cl-bk-summary-card">
                <div className="cl-bk-summary-row">
                  <span>Atendimento</span>
                  <strong>{selectedService?.name}</strong>
                </div>
                <div className="cl-bk-summary-row">
                  <span>Especialista</span>
                  <strong>{effectiveProfLabel}</strong>
                </div>
                <div className="cl-bk-summary-row">
                  <span>Data e horário</span>
                  <strong className="is-mono">
                    {selectedSlot ? formatFriendlyDateTime(selectedSlot.startsAt) : "—"}
                  </strong>
                </div>
                <div className="cl-bk-summary-divider" />
                <div className="cl-bk-summary-row">
                  <span>Valor da consulta ({selectedService?.durationMin} min)</span>
                  <strong className="is-mono">
                    {formatCurrency(selectedService?.priceCents)}
                  </strong>
                </div>
                <div className="cl-bk-summary-row is-highlight">
                  <span>{naClinica && podePagarNaClinica ? "Pagamento" : "Sinal Pix agora (100% abatido no dia)"}</span>
                  <strong className="is-mono">
                    {depositRequiredCents > 0
                      ? formatCurrency(depositRequiredCents)
                      : naClinica && podePagarNaClinica
                        ? "Na clínica, no dia"
                        : "Sem sinal"}
                  </strong>
                </div>
              </div>

              {podePagarNaClinica && (
                <div className="cl-bk-paga" role="radiogroup" aria-label="Como prefere pagar">
                  <button type="button" role="radio" aria-checked={!naClinica} className={`cl-bk-paga-op${!naClinica ? " is-on" : ""}`} onClick={() => setNaClinica(false)}>
                    <strong>Sinal no Pix agora</strong>
                    <span>{formatCurrency(sinalDoServico)}, abatido no dia. Garante o horário.</span>
                  </button>
                  <button type="button" role="radio" aria-checked={naClinica} className={`cl-bk-paga-op${naClinica ? " is-on" : ""}`} onClick={() => setNaClinica(true)}>
                    <strong>Pago tudo na clínica</strong>
                    <span>Dinheiro, cartão (débito ou crédito) ou Pix, no dia da consulta.</span>
                  </button>
                </div>
              )}

              {formError && (
                <div className="cl-bk-alert is-error" role="alert">
                  {formError}
                </div>
              )}

              <div className="cl-bk-fields">
                <div className="cl-bk-field">
                  <label htmlFor="bk-name">Nome completo *</label>
                  <input
                    id="bk-name"
                    type="text"
                    required
                    autoComplete="name"
                    placeholder="Como prefere ser chamado na clínica"
                    value={patientName}
                    onChange={(e) => setPatientName(e.target.value)}
                  />
                </div>

                <div className="cl-bk-field-row">
                  <div className="cl-bk-field">
                    <label htmlFor="bk-phone">WhatsApp com DDD *</label>
                    <input
                      id="bk-phone"
                      type="tel"
                      inputMode="tel"
                      required
                      autoComplete="tel"
                      placeholder="(11) 99999-9999"
                      value={patientPhone}
                      onChange={(e) => setPatientPhone(formatPhoneMask(e.target.value))}
                    />
                  </div>

                  <div className="cl-bk-field">
                    <label htmlFor="bk-cpf">CPF (opcional)</label>
                    <input
                      id="bk-cpf"
                      type="text"
                      inputMode="numeric"
                      placeholder="000.000.000-00"
                      value={patientCpf}
                      onChange={(e) => setPatientCpf(formatCpfMask(e.target.value))}
                    />
                  </div>
                </div>

                <div className="cl-bk-field">
                  <label htmlFor="bk-email">E-mail (opcional)</label>
                  <input
                    id="bk-email"
                    type="email"
                    autoComplete="email"
                    placeholder="voce@exemplo.com.br"
                    value={patientEmail}
                    onChange={(e) => setPatientEmail(e.target.value)}
                  />
                </div>

                <div className="cl-bk-field">
                  <label htmlFor="bk-complaint">
                    Qual é sua principal queixa ou objetivo? (opcional)
                  </label>
                  <textarea
                    id="bk-complaint"
                    rows={3}
                    placeholder="Ex.: dor ao mastigar há 3 dias, avaliação estética, revisão semestral..."
                    value={chiefComplaint}
                    onChange={(e) => setChiefComplaint(e.target.value)}
                  />
                  <span className="cl-bk-field-hint">
                    O especialista lê antes da consulta para ir direto ao ponto.
                  </span>
                </div>
              </div>

              <div className="cl-bk-guarantee">
                <ShieldCheck size={18} strokeWidth={2} aria-hidden="true" />
                <p>
                  {clinic.depositPolicy ||
                    "Seu sinal no Pix garante exclusividade na agenda, é 100% abatido no dia da consulta e pode ser reagendado sem custo com até 12h de antecedência."}
                </p>
              </div>
            </form>
          )}

          {/* ================= TELA POS-AGENDAMENTO + PIX + ICS ================= */}
          {bookedResult && (
            <div className="cl-bk-section cl-bk-success">
              <div className="cl-bk-success-hero">
                <span className="cl-bk-success-badge" aria-hidden="true">
                  <CircleCheck size={24} strokeWidth={2.2} />
                </span>
                <div>
                  <strong>
                    {bookedResult.pix
                      ? "Pré-reserva criada · pague o sinal Pix para blindar seu horário"
                      : "Agendamento confirmado na agenda"}
                  </strong>
                  <p>
                    {bookedResult.patient.name} ·{" "}
                    {formatFriendlyDateTime(bookedResult.appointment.startsAt)}
                  </p>
                </div>
              </div>

              <div className="cl-bk-summary-card">
                <div className="cl-bk-summary-row">
                  <span>Procedimento</span>
                  <strong>{bookedResult.service?.name || bookedResult.appointment.title}</strong>
                </div>
                <div className="cl-bk-summary-row">
                  <span>Profissional</span>
                  <strong>
                    {bookedResult.professional?.name}
                    {bookedResult.professional?.roomName
                      ? ` · ${bookedResult.professional.roomName}`
                      : ""}
                  </strong>
                </div>
                <div className="cl-bk-summary-row">
                  <span>Data e hora</span>
                  <strong className="is-mono">
                    {formatFriendlyDateTime(bookedResult.appointment.startsAt)} (
                    {bookedResult.appointment.durationMin} min)
                  </strong>
                </div>
                {clinic.address && (
                  <div className="cl-bk-summary-row">
                    <span>Endereço</span>
                    <strong>
                      <MapPin size={13} strokeWidth={2} aria-hidden="true" /> {clinic.address}
                    </strong>
                  </div>
                )}
              </div>

              {/* BLOCO PIX REAL EMVCo + QR CODE */}
              {bookedResult.pix && (
                <div className="cl-bk-pix-box">
                  <div className="cl-bk-pix-head">
                    <div>
                      <span className="cl-bk-pix-kicker">
                        <QrCode size={14} strokeWidth={2} aria-hidden="true" />
                        Sinal Pix Anti-Falta
                      </span>
                      <h3>{formatCurrency(bookedResult.pix.amountCents)}</h3>
                    </div>
                    <span className="cl-bk-pix-abatido">100% abatido no dia</span>
                  </div>

                  <div className="cl-bk-pix-qr-wrap">
                    <img
                      src={bookedResult.pix.qrDataUrl}
                      alt="QR Code Pix para pagamento do sinal da consulta"
                      width={200}
                      height={200}
                    />
                  </div>

                  <p className="cl-bk-pix-meta">
                    Favorecido: <strong>{bookedResult.pix.merchantName}</strong> · Ref.{" "}
                    <code>{bookedResult.pix.txid}</code>
                  </p>

                  <label htmlFor="bk-pix-code" className="cl-bk-pix-label">
                    Pix Copia e Cola (padrão Banco Central)
                  </label>
                  <div className="cl-bk-pix-code-box">
                    <textarea
                      id="bk-pix-code"
                      readOnly
                      rows={2}
                      value={bookedResult.pix.payload}
                      onFocus={(e) => e.currentTarget.select()}
                    />
                  </div>

                  <button
                    type="button"
                    className={`cl-cta cl-bk-copy-btn ${pixCopied ? "is-copied" : ""}`}
                    onClick={handleCopyPix}
                  >
                    {pixCopied ? (
                      <>
                        <Check size={18} strokeWidth={2.4} aria-hidden="true" />
                        <span>Código Pix copiado! Abra o app do seu banco</span>
                      </>
                    ) : (
                      <>
                        <Copy size={18} strokeWidth={2} aria-hidden="true" />
                        <span>Copiar Pix Copia e Cola</span>
                      </>
                    )}
                  </button>
                </div>
              )}

              {/* ACOES POS-AGENDAMENTO: ICS + TRIAGEM + CONFIRMACAO + WHATSAPP */}
              <div className="cl-bk-next-actions">
                <span className="cl-drawer-label">Próximos passos em 1 clique</span>

                <div className="cl-bk-action-grid">
                  <a
                    className="cl-bk-action-card"
                    href={bookedResult.links.icsUrl}
                    download={`consulta-${clinic.slug}.ics`}
                  >
                    <span className="cl-bk-action-ico" aria-hidden="true">
                      <CalendarPlus size={18} strokeWidth={2} />
                    </span>
                    <div>
                      <strong>Adicionar ao calendário (.ics)</strong>
                      <span>Google Agenda, Apple e Outlook</span>
                    </div>
                  </a>

                  <button
                    type="button"
                    className="cl-bk-action-card is-highlight"
                    onClick={() => {
                      const target = bookedResult.links.triageUrl;
                      onClose();
                      navigate(target);
                    }}
                  >
                    <span className="cl-bk-action-ico" aria-hidden="true">
                      <ClipboardList size={18} strokeWidth={2} />
                    </span>
                    <div>
                      <strong>Preencher Pré-Triagem Digital</strong>
                      <span>2 min · evita prancheta na recepção</span>
                    </div>
                  </button>

                  <div className="cl-bk-action-card-split">
                    <button
                      type="button"
                      className="cl-bk-action-card"
                      onClick={() => {
                        const target = bookedResult.links.confirmUrl;
                        onClose();
                        navigate(target);
                      }}
                    >
                      <span className="cl-bk-action-ico" aria-hidden="true">
                        <CalendarCheck size={18} strokeWidth={2} />
                      </span>
                      <div>
                        <strong>Confirmar ou reagendar 1-clique</strong>
                        <span>Portal do paciente sem falar com recepção</span>
                      </div>
                    </button>
                    <button
                      type="button"
                      className="cl-bk-mini-copy"
                      onClick={handleCopyConfirmLink}
                      aria-label="Copiar link de confirmação"
                      title="Copiar link de confirmação"
                    >
                      {confirmLinkCopied ? (
                        <Check size={16} strokeWidth={2.4} />
                      ) : (
                        <LinkHorizontal size={16} strokeWidth={2} />
                      )}
                    </button>
                  </div>

                  {bookedResult.links.whatsappUrl && (
                    <a
                      className="cl-bk-action-card"
                      href={bookedResult.links.whatsappUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <span className="cl-bk-action-ico" aria-hidden="true">
                        <MessageCircle size={18} strokeWidth={2} />
                      </span>
                      <div>
                        <strong>
                          {bookedResult.pix
                            ? "Enviar comprovante no WhatsApp"
                            : "Abrir confirmação no WhatsApp"}
                        </strong>
                        <span>Mensagem pronta para a recepção</span>
                      </div>
                      <ExternalLink size={15} strokeWidth={2} className="cl-bk-ext" aria-hidden="true" />
                    </a>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* RODAPE FIXO DA GAVETA */}
        <div className="cl-drawer-foot">
          {bookedResult ? (
            <div className="cl-bk-foot-row">
              <button type="button" className="cl-sec" onClick={handleStartAnother}>
                Agendar outro
              </button>
              <button type="button" className="cl-cta" onClick={onClose}>
                Voltar para o site
              </button>
            </div>
          ) : step === 1 ? (
            <>
              {selectedService && (
                <button type="button" className="cl-cta" onClick={() => setStep(2)}>
                  <span>Continuar com {selectedService.name}</span>
                  <ArrowRight size={17} strokeWidth={2} aria-hidden="true" />
                </button>
              )}
              <p className="cl-drawer-hint">
                Passo 1 de 4 · escolha o procedimento para consultar a agenda real.
              </p>
            </>
          ) : step === 2 ? (
            <div className="cl-bk-foot-row">
              <button type="button" className="cl-sec" onClick={() => setStep(1)}>
                <ArrowLeft size={16} strokeWidth={2} aria-hidden="true" />
                <span>Voltar</span>
              </button>
              <button type="button" className="cl-cta" onClick={() => setStep(3)}>
                <span>Ver horários livres</span>
                <ArrowRight size={17} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          ) : step === 3 ? (
            <div className="cl-bk-foot-row">
              <button type="button" className="cl-sec" onClick={() => setStep(2)}>
                <ArrowLeft size={16} strokeWidth={2} aria-hidden="true" />
                <span>Voltar</span>
              </button>
              <button
                type="button"
                className="cl-cta"
                disabled={!selectedSlot}
                onClick={() => setStep(4)}
              >
                <span>
                  {selectedSlot
                    ? `Continuar · ${selectedSlot.time}`
                    : "Escolha um horário"}
                </span>
                <ArrowRight size={17} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          ) : (
            <>
            <p className="cl-bk-privacy">
              Seus dados vão só para a clínica, para marcar e fazer o seu atendimento.{" "}
              <a href="/privacidade.html" target="_blank" rel="noopener noreferrer">Aviso de privacidade</a>
            </p>
            <div className="cl-bk-foot-row">
              <button
                type="button"
                className="cl-sec"
                disabled={submitting}
                onClick={() => setStep(3)}
              >
                <ArrowLeft size={16} strokeWidth={2} aria-hidden="true" />
                <span>Horários</span>
              </button>
              <button
                type="submit"
                form="cl-booking-form"
                className="cl-cta"
                disabled={submitting}
              >
                {submitting ? (
                  <>
                    <LoaderCircle size={17} className="cl-spin" aria-hidden="true" />
                    <span>Reservando horário...</span>
                  </>
                ) : (
                  <>
                    <CalendarCheck size={17} strokeWidth={2} aria-hidden="true" />
                    <span>
                      {depositRequiredCents > 0
                        ? `Reservar e gerar Pix (${formatCurrency(depositRequiredCents)})`
                        : "Confirmar agendamento"}
                    </span>
                  </>
                )}
              </button>
            </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
