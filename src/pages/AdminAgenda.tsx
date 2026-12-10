import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  TriangleExclamationPoint,
  Ban,
  Calendar,
  CalendarClock,
  Check,
  CircleCheck,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  ExternalLink,
  FileCheckCorner,
  Lock,
  MessageCircle,
  Eye,
  Play,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  ShieldExclamationPoint,
  ShieldCheck,
  Sparkles,
  Trash,
  Tv,
  UserCheck,
  UserPlus,
  UserX,
  Volume2,
  X,
} from "lucide-react";
import {
  ApiError,
  api,
  formatCurrency,
  formatDateBr,
  type AdminContextResponse,
  type AppointmentItem,
  type AppointmentKind,
  type AppointmentStatus,
  type AppointmentsListResponse,
  type ContractPayer,
  type PatientBriefItem,
  type ProfessionalItem,
  type ServiceItem,
} from "../lib/api";
import { navigate } from "../lib/router";

interface AdminAgendaProps {
  ctx: AdminContextResponse;
  onRefreshGlobal: () => void;
  /** No Consultorio, a agenda abre filtrada no proprio profissional. */
  initialProfessionalId?: string | null;
  /** Consultório e enfermagem: agenda de quem atende, sem dinheiro, TV e botões da recepção. */
  consultorio?: boolean;
}

type ViewMode = "day" | "week" | "month";
type QuickFilter = "all" | "pending_pix" | "risk" | "waiting";
type DrawerMode = "create" | "block" | "detail" | null;

const START_HOUR = 7;
const END_HOUR = 20;
const HOUR_HEIGHT = 112; // px por hora na grade do dia
const HOURS = Array.from({ length: END_HOUR - START_HOUR + 1 }, (_, i) => START_HOUR + i);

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
const MONTH_SHORT = [
  "jan",
  "fev",
  "mar",
  "abr",
  "mai",
  "jun",
  "jul",
  "ago",
  "set",
  "out",
  "nov",
  "dez",
];

function getSaoPauloTodayStr(): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Sao_Paulo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());
    const y = parts.find((p) => p.type === "year")?.value || "2026";
    const m = parts.find((p) => p.type === "month")?.value || "01";
    const d = parts.find((p) => p.type === "day")?.value || "01";
    return `${y}-${m}-${d}`;
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function getSaoPauloNowMinutes(): number {
  try {
    const parts = new Intl.DateTimeFormat("pt-BR", {
      timeZone: "America/Sao_Paulo",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(new Date());
    const h = Number(parts.find((p) => p.type === "hour")?.value || 9);
    const m = Number(parts.find((p) => p.type === "minute")?.value || 0);
    return h * 60 + m;
  } catch {
    const now = new Date();
    return now.getHours() * 60 + now.getMinutes();
  }
}

function parseDateParts(dateStr: string): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1, 12, 0, 0));
}

function formatDateStrUtc(dt: Date): string {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function addDays(dateStr: string, delta: number): string {
  const dt = parseDateParts(dateStr);
  dt.setUTCDate(dt.getUTCDate() + delta);
  return formatDateStrUtc(dt);
}

function getWeekDays(anchorDateStr: string): string[] {
  const dt = parseDateParts(anchorDateStr);
  const dow = dt.getUTCDay(); // 0=Dom..6=Sab
  const mondayOffset = dow === 0 ? -6 : 1 - dow;
  const monday = addDays(anchorDateStr, mondayOffset);
  return Array.from({ length: 6 }, (_, i) => addDays(monday, i)); // Seg a Sab
}

const MONTH_LONG = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

/** Grade do mês: 6 semanas de segunda a domingo, começando na semana do dia 1. */
function getMonthGrid(anchorDateStr: string): string[] {
  const first = `${anchorDateStr.slice(0, 7)}-01`;
  const dt = parseDateParts(first);
  const dow = dt.getUTCDay();
  const start = addDays(first, dow === 0 ? -6 : 1 - dow);
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

function addMonths(dateStr: string, delta: number): string {
  const [y, m] = dateStr.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return formatDateStrUtc(d);
}

function formatDayHeadline(dateStr: string, todayStr: string): string {
  const dt = parseDateParts(dateStr);
  const dow = WEEKDAY_LONG[dt.getUTCDay()] || "";
  const day = dt.getUTCDate();
  const month = MONTH_SHORT[dt.getUTCMonth()] || "";
  const prefix =
    dateStr === todayStr
      ? "Hoje · "
      : dateStr === addDays(todayStr, 1)
        ? "Amanhã · "
        : dateStr === addDays(todayStr, -1)
          ? "Ontem · "
          : "";
  return `${prefix}${dow}, ${day} de ${month}`;
}

function formatDayChip(dateStr: string): { dow: string; day: string; month: string } {
  const dt = parseDateParts(dateStr);
  return {
    dow: WEEKDAY_SHORT[dt.getUTCDay()] || "",
    day: String(dt.getUTCDate()).padStart(2, "0"),
    month: MONTH_SHORT[dt.getUTCMonth()] || "",
  };
}

function parseTimeToMinutes(timeStr: string): number {
  const [h, m] = String(timeStr || "08:00")
    .slice(0, 5)
    .split(":")
    .map(Number);
  return (Number.isFinite(h) ? h : 8) * 60 + (Number.isFinite(m) ? m : 0);
}

function minutesSinceIso(isoStr: string | null): string {
  if (!isoStr) return "";
  const diff = Math.max(0, Math.round((Date.now() - new Date(isoStr).getTime()) / 60000));
  if (diff < 1) return "agora";
  if (diff < 60) return `há ${diff} min`;
  const h = Math.floor(diff / 60);
  const m = diff % 60;
  return m > 0 ? `há ${h}h${String(m).padStart(2, "0")}` : `há ${h}h`;
}

function isNoShowRisk(appt: AppointmentItem): boolean {
  if (appt.kind === "block") return false;
  if (!["scheduled", "confirmed"].includes(appt.status)) return false;
  if (appt.depositCents > 0 && appt.depositStatus === "pending") return true;
  if (appt.status === "scheduled" && !appt.confirmedAt) return true;
  return false;
}

const STATUS_META: Record<
  AppointmentStatus,
  { label: string; tone: "neutral" | "ok" | "alerta" | "erro" | "info" }
> = {
  scheduled: { label: "Agendado", tone: "alerta" },
  confirmed: { label: "Confirmado", tone: "ok" },
  waiting: { label: "Na recepção", tone: "info" },
  called: { label: "Chamado na TV", tone: "info" },
  in_progress: { label: "Em consulta", tone: "ok" },
  completed: { label: "Concluído", tone: "ok" },
  no_show: { label: "Faltou", tone: "erro" },
  cancelled: { label: "Cancelado", tone: "neutral" },
  blocked: { label: "Bloqueio", tone: "neutral" },
};

const KIND_LABELS: Record<AppointmentKind, string> = {
  consultation: "Consulta",
  return: "Retorno",
  fit_in: "Encaixe",
  block: "Bloqueio",
};

const BLOCK_PRESETS = [
  { label: "Almoço", durationMin: 60 },
  { label: "Reunião clínica", durationMin: 60 },
  { label: "Procedimento externo", durationMin: 120 },
  { label: "Ausência / Folga", durationMin: 240 },
];

export const AdminAgenda: React.FC<AdminAgendaProps> = ({ ctx, onRefreshGlobal, initialProfessionalId, consultorio = false }) => {
  const todayStr = useMemo(() => getSaoPauloTodayStr(), []);
  const [viewMode, setViewMode] = useState<ViewMode>("day");
  const [selectedDate, setSelectedDate] = useState<string>(todayStr);
  const [selectedProfId, setSelectedProfId] = useState<string>(initialProfessionalId || "all");
  const [quickFilter, setQuickFilter] = useState<QuickFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [nowMinutes, setNowMinutes] = useState<number>(() => getSaoPauloNowMinutes());

  const [agendaData, setAgendaData] = useState<AppointmentsListResponse | null>(null);
  const [todayQueue, setTodayQueue] = useState<AppointmentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [toast, setToast] = useState<{ kind: "ok" | "erro"; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Gaveta (Novo Encaixe / Bloqueio / Detalhes)
  const [drawerMode, setDrawerMode] = useState<DrawerMode>(null);
  const [activeAppointment, setActiveAppointment] = useState<AppointmentItem | null>(null);
  // Convênios ativos: o atendimento pode ser "pago por" um deles (Contratos).
  const [payers, setPayers] = useState<ContractPayer[]>([]);
  const [payersLoadedClinic, setPayersLoadedClinic] = useState<string | null>(null);
  useEffect(() => {
    const clinicId = ctx?.clinic?.id || "";
    if (!drawerMode || payersLoadedClinic === clinicId) return;
    api.gestao
      .payers()
      .then((r) => {
        setPayers(r.payers);
        setPayersLoadedClinic(clinicId);
      })
      .catch(() => setPayers([]));
  }, [drawerMode, ctx?.clinic?.id, payersLoadedClinic]);
  const [patientsCache, setPatientsCache] = useState<PatientBriefItem[]>([]);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Formulario de criacao (encaixe / agendamento / bloqueio)
  const [patientMode, setPatientMode] = useState<"existing" | "new">("existing");
  const [patientSearch, setPatientSearch] = useState("");
  const [formPatientId, setFormPatientId] = useState("");
  const [formPatientName, setFormPatientName] = useState("");
  const [formPatientPhone, setFormPatientPhone] = useState("");
  const [formPatientEmail, setFormPatientEmail] = useState("");
  const [formKind, setFormKind] = useState<AppointmentKind>("fit_in");
  const [formProfId, setFormProfId] = useState<string>("");
  const [formServiceId, setFormServiceId] = useState<string>("");
  const [formDate, setFormDate] = useState<string>(todayStr);
  const [formTime, setFormTime] = useState<string>("09:00");
  const [formDuration, setFormDuration] = useState<number>(45);
  const [formPriceReais, setFormPriceReais] = useState<string>("250");
  const [formDepositReais, setFormDepositReais] = useState<string>("80");
  const [formDepositPaid, setFormDepositPaid] = useState<boolean>(false);
  const [formAllowOverlap, setFormAllowOverlap] = useState<boolean>(false);
  const [formTitle, setFormTitle] = useState<string>("");
  const [formComplaint, setFormComplaint] = useState<string>("");
  const [formNotes, setFormNotes] = useState<string>("");
  const [formSubmitting, setFormSubmitting] = useState(false);
  const [formError, setFormError] = useState("");
  const [conflictOffer, setConflictOffer] = useState(false);
  const [createdResult, setCreatedResult] = useState<{
    appointment: AppointmentItem;
    pix?: { txid: string; payload: string; qrDataUrl: string | null } | null;
  } | null>(null);

  // Reagendamento inline na gaveta de detalhes
  const [editingSlot, setEditingSlot] = useState(false);
  const [editDate, setEditDate] = useState("");
  const [editTime, setEditTime] = useState("");
  const [editDuration, setEditDuration] = useState(45);
  const [editProfId, setEditProfId] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [editSaving, setEditSaving] = useState(false);

  const showToast = useCallback((kind: "ok" | "erro", text: string) => {
    setToast({ kind, text });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Atualiza linha de hora atual a cada 60s
  useEffect(() => {
    const id = window.setInterval(() => setNowMinutes(getSaoPauloNowMinutes()), 60000);
    return () => window.clearInterval(id);
  }, []);

  const weekDays = useMemo(() => getWeekDays(selectedDate), [selectedDate]);
  const monthGrid = useMemo(() => getMonthGrid(selectedDate), [selectedDate]);

  const loadAgenda = useCallback(
    async (silent = false) => {
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setErrorMsg("");
      try {
        const rangeQuery =
          viewMode === "day"
            ? { date: selectedDate }
            : viewMode === "month"
              ? { from: monthGrid[0], to: monthGrid[monthGrid.length - 1] }
              : { from: weekDays[0], to: weekDays[weekDays.length - 1] };

        const [mainRes, todayRes] = await Promise.all([
          api.admin.listAppointments(rangeQuery),
          viewMode === "day" && selectedDate === todayStr
            ? Promise.resolve(null)
            : api.admin.listAppointments({ date: todayStr }),
        ]);

        setAgendaData(mainRes);
        const todayItems = todayRes ? todayRes.appointments : mainRes.appointments;
        setTodayQueue(todayItems.filter((a) => a.date === todayStr && a.kind !== "block"));

        setActiveAppointment((prev) => {
          if (!prev) return null;
          const allItems = [...mainRes.appointments, ...(todayRes?.appointments || [])];
          return allItems.find((a) => a.id === prev.id) || prev;
        });
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Erro ao carregar a agenda.");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [viewMode, selectedDate, weekDays, monthGrid, todayStr],
  );

  useEffect(() => {
    void loadAgenda(false);
  }, [loadAgenda, ctx.clinic.id]);

  // Auto-refresh silencioso a cada 45s para manter Sala de Espera viva
  useEffect(() => {
    const id = window.setInterval(() => {
      void loadAgenda(true);
    }, 45000);
    return () => window.clearInterval(id);
  }, [loadAgenda]);

  const loadPatientsForPicker = useCallback(async () => {
    try {
      const res = (await api.admin.listPatients({ limit: 80 })) as {
        patients?: PatientBriefItem[];
      };
      setPatientsCache(Array.isArray(res.patients) ? res.patients : []);
    } catch {
      // ignora silenciosamente; usuario ainda pode digitar novo paciente
    }
  }, []);

  const professionals: ProfessionalItem[] = useMemo(
    () => agendaData?.professionals || ctx.professionals || [],
    [agendaData, ctx.professionals],
  );

  const services: ServiceItem[] = useMemo(
    () => agendaData?.services || ctx.services || [],
    [agendaData, ctx.services],
  );

  const visibleProfessionals = useMemo(() => {
    if (selectedProfId === "all") return professionals;
    return professionals.filter((p) => p.id === selectedProfId);
  }, [professionals, selectedProfId]);

  const rawAppointments = useMemo(() => agendaData?.appointments || [], [agendaData]);

  const filteredAppointments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rawAppointments.filter((a) => {
      if (selectedProfId !== "all" && a.professionalId !== selectedProfId) return false;
      if (quickFilter === "pending_pix") {
        if (
          a.kind === "block" ||
          a.status === "cancelled" ||
          a.depositCents <= 0 ||
          a.depositStatus !== "pending"
        ) {
          return false;
        }
      } else if (quickFilter === "risk") {
        if (!isNoShowRisk(a)) return false;
      } else if (quickFilter === "waiting") {
        if (!["waiting", "called", "in_progress"].includes(a.status)) return false;
      }
      if (q) {
        const hay = [
          a.patient?.name,
          a.patient?.phone,
          a.title,
          a.service?.name,
          a.professional?.name,
          a.notes,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rawAppointments, selectedProfId, quickFilter, searchQuery]);

  const metrics = useMemo(() => {
    const active = rawAppointments.filter(
      (a) => a.kind !== "block" && a.status !== "cancelled",
    );
    const pixPaidCents = active
      .filter((a) => a.depositStatus === "paid")
      .reduce((acc, a) => acc + (a.depositCents || 0), 0);
    const pixPendingItems = active.filter(
      (a) => a.depositCents > 0 && a.depositStatus === "pending",
    );
    const pixPendingCents = pixPendingItems.reduce((acc, a) => acc + (a.depositCents || 0), 0);
    const riskItems = active.filter(isNoShowRisk);
    const protectedCount = active.filter(
      (a) =>
        a.depositStatus === "paid" ||
        ["waiting", "called", "in_progress", "completed"].includes(a.status),
    ).length;
    const shieldPct = active.length > 0 ? Math.round((protectedCount / active.length) * 100) : 100;
    return {
      totalActive: active.length,
      pixPaidCents,
      pixPendingCount: pixPendingItems.length,
      pixPendingCents,
      riskCount: riskItems.length,
      shieldPct,
      blocksCount: rawAppointments.filter((a) => a.kind === "block").length,
    };
  }, [rawAppointments]);

  const waitingRoom = useMemo(() => {
    const activeToday = todayQueue
      .filter((a) => !["cancelled", "completed", "no_show", "blocked"].includes(a.status))
      // Quem atende vê só a própria sala de espera (a da agenda escolhida).
      .filter((a) => !consultorio || selectedProfId === "all" || a.professional?.id === selectedProfId || a.professionalId === selectedProfId)
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt));

    const called = activeToday.filter((a) => a.status === "called");
    const waiting = activeToday.filter((a) => a.status === "waiting");
    const inProgress = activeToday.filter((a) => a.status === "in_progress");
    const upcoming = activeToday.filter(
      (a) => a.status === "confirmed" || a.status === "scheduled",
    );

    const ordered = [...called, ...waiting, ...inProgress, ...upcoming.slice(0, 4)];
    return {
      ordered,
      calledCount: called.length,
      waitingCount: waiting.length,
      inProgressCount: inProgress.length,
      upcomingCount: upcoming.length,
    };
  }, [todayQueue, consultorio, selectedProfId]);

  /* ================= ACOES 1-CLIQUE NA API ================= */

  const runTransition = async (
    appt: AppointmentItem,
    action:
      | "checkin"
      | "call_tv"
      | "in_progress"
      | "completed"
      | "no_show"
      | "confirmed"
      | "cancelled"
      | "confirm_pix",
  ) => {
    setBusyId(appt.id);
    try {
      let msg = "";
      if (action === "checkin") {
        await api.admin.checkinAppointment(appt.id);
        msg = `${appt.patient?.name || "Paciente"} marcado na sala de espera.`;
      } else if (action === "call_tv") {
        const room = appt.professional?.roomName || "Consultório 01";
        await api.admin.callTvAppointment(appt.id, room);
        msg = `${appt.patient?.name || "Paciente"} chamado na TV (${room}).`;
      } else if (action === "confirm_pix") {
        await api.admin.confirmDeposit(appt.id);
        msg = `Sinal Pix de ${formatCurrency(appt.depositCents)} confirmado.`;
      } else {
        await api.admin.setAppointmentStatus(appt.id, action);
        const label = STATUS_META[action]?.label || action;
        msg = `Status atualizado para ${label}.`;
      }
      showToast("ok", msg);
      await loadAgenda(true);
      onRefreshGlobal();
    } catch (err) {
      showToast("erro", err instanceof Error ? err.message : "Não foi possível atualizar o horário.");
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteBlockOrAppt = async (appt: AppointmentItem) => {
    setBusyId(appt.id);
    try {
      await api.admin.deleteAppointment(appt.id);
      showToast(
        "ok",
        appt.kind === "block" ? "Bloqueio removido da agenda." : "Agendamento removido.",
      );
      setDrawerMode(null);
      setActiveAppointment(null);
      await loadAgenda(true);
      onRefreshGlobal();
    } catch (err) {
      showToast("erro", err instanceof Error ? err.message : "Falha ao remover item.");
    } finally {
      setBusyId(null);
    }
  };

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 2200);
    } catch {
      showToast("erro", "Não foi possível copiar para a área de transferência.");
    }
  };

  /* ================= ABERTURA DAS GAVETAS ================= */

  const openCreateDrawer = (
    mode: "create" | "block",
    prefill?: { professionalId?: string; date?: string; time?: string },
  ) => {
    const defaultProf =
      prefill?.professionalId ||
      (selectedProfId !== "all" ? selectedProfId : professionals[0]?.id || "");
    const defaultSvc = services[0];

    setDrawerMode(mode);
    setActiveAppointment(null);
    setCreatedResult(null);
    setFormError("");
    setConflictOffer(false);

    setFormKind(mode === "block" ? "block" : "fit_in");
    setFormProfId(defaultProf);
    setFormDate(prefill?.date || selectedDate);
    setFormTime(prefill?.time || "09:00");
    setFormAllowOverlap(false);
    setFormNotes("");
    setFormComplaint("");
    setPatientSearch("");
    setFormPatientId("");
    setFormPatientName("");
    setFormPatientPhone("");
    setFormPatientEmail("");

    if (mode === "block") {
      setFormTitle("Almoço");
      setFormDuration(60);
      setFormServiceId("");
      setFormPriceReais("0");
      setFormDepositReais("0");
      setFormDepositPaid(false);
    } else {
      setFormTitle(defaultSvc?.name || "Encaixe de consulta");
      setFormServiceId(defaultSvc?.id || "");
      setFormDuration(defaultSvc?.durationMin || 45);
      setFormPriceReais(defaultSvc ? String(Math.round(defaultSvc.priceCents / 100)) : "250");
      setFormDepositReais(defaultSvc ? String(Math.round(defaultSvc.depositCents / 100)) : "80");
      setFormDepositPaid(false);
      setPatientMode("existing");
      void loadPatientsForPicker();
    }
  };

  const openDetailDrawer = (appt: AppointmentItem) => {
    setActiveAppointment(appt);
    setDrawerMode("detail");
    setEditingSlot(false);
    setEditDate(appt.date);
    setEditTime(appt.time);
    setEditDuration(appt.durationMin);
    setEditProfId(appt.professionalId);
    setEditNotes(appt.notes || "");
    setFormError("");
  };

  const handleSelectServiceInForm = (serviceId: string) => {
    setFormServiceId(serviceId);
    const svc = services.find((s) => s.id === serviceId);
    if (svc) {
      setFormDuration(svc.durationMin);
      setFormPriceReais(String(Math.round(svc.priceCents / 100)));
      setFormDepositReais(String(Math.round(svc.depositCents / 100)));
      setFormTitle(svc.name);
    }
  };

  const handleSubmitCreate = async (e: React.FormEvent, forceOverlap = false) => {
    e.preventDefault();
    setFormError("");
    setConflictOffer(false);

    if (!formProfId) {
      setFormError("Selecione o profissional.");
      return;
    }

    const isBlock = drawerMode === "block";
    if (!isBlock) {
      if (patientMode === "existing" && !formPatientId) {
        setFormError("Selecione um paciente ou mude para Novo paciente.");
        return;
      }
      if (
        patientMode === "new" &&
        (formPatientName.trim().length < 2 || formPatientPhone.replace(/\D/g, "").length < 10)
      ) {
        setFormError("Informe nome completo e WhatsApp com DDD do paciente.");
        return;
      }
    }

    setFormSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        kind: isBlock ? "block" : formKind,
        professionalId: formProfId,
        date: formDate,
        time: formTime,
        durationMin: Number(formDuration) || (isBlock ? 60 : 45),
        allowOverlap: forceOverlap || formAllowOverlap,
        title: formTitle.trim() || (isBlock ? "Bloqueio de agenda" : undefined),
        notes: formNotes.trim(),
      };

      if (!isBlock) {
        if (formServiceId) payload.serviceId = formServiceId;
        if (patientMode === "existing") {
          payload.patientId = formPatientId;
        } else {
          payload.patientName = formPatientName.trim();
          payload.patientPhone = formPatientPhone.trim();
          if (formPatientEmail.trim()) payload.patientEmail = formPatientEmail.trim();
        }
        payload.priceCents = Math.max(
          0,
          Math.round(Number(formPriceReais.replace(",", ".")) * 100) || 0,
        );
        payload.depositCents = Math.max(
          0,
          Math.round(Number(formDepositReais.replace(",", ".")) * 100) || 0,
        );
        payload.depositPaid = formDepositPaid;
        payload.chiefComplaint = formComplaint.trim();
        payload.channel = "admin";
      }

      const res = await api.admin.createAppointment(payload);
      await loadAgenda(true);
      onRefreshGlobal();

      if (isBlock) {
        showToast("ok", "Bloqueio gravado na grade.");
        setDrawerMode(null);
      } else if (res.pix?.payload || res.appointment.confirmUrl) {
        setCreatedResult({ appointment: res.appointment, pix: res.pix });
        showToast("ok", "Agendamento criado com sucesso.");
      } else {
        showToast("ok", "Agendamento criado com sucesso.");
        setDrawerMode(null);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setConflictOffer(true);
        setFormError(err.message);
      } else {
        setFormError(err instanceof Error ? err.message : "Erro ao salvar horário.");
      }
    } finally {
      setFormSubmitting(false);
    }
  };

  const handleSaveReschedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAppointment) return;
    setEditSaving(true);
    setFormError("");
    try {
      const res = await api.admin.updateAppointment(activeAppointment.id, {
        professionalId: editProfId,
        startsAt: `${editDate}T${editTime}:00-03:00`,
        durationMin: Number(editDuration) || activeAppointment.durationMin,
        notes: editNotes,
      });
      setActiveAppointment(res.appointment);
      setEditingSlot(false);
      showToast("ok", "Horário reagendado com sucesso.");
      await loadAgenda(true);
      onRefreshGlobal();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Não foi possível reagendar.");
    } finally {
      setEditSaving(false);
    }
  };

  const filteredPatientsPicker = useMemo(() => {
    const q = patientSearch.trim().toLowerCase();
    if (!q) return patientsCache.slice(0, 12);
    return patientsCache
      .filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.phone.toLowerCase().includes(q) ||
          (p.email || "").toLowerCase().includes(q),
      )
      .slice(0, 12);
  }, [patientsCache, patientSearch]);

  const nowLineTopPx = useMemo(() => {
    const min = START_HOUR * 60;
    const max = (END_HOUR + 1) * 60;
    if (nowMinutes < min || nowMinutes > max) return null;
    return ((nowMinutes - min) / 60) * HOUR_HEIGHT;
  }, [nowMinutes]);

  /**
   * Consultas que se cruzam no horário ficam lado a lado (faixas), nunca uma por cima da outra.
   * Usa a altura que o cartão ocupa na tela (mínimo 52px), não só a duração.
   */
  const lanesByAppt = useMemo(() => {
    const out = new Map<string, { lane: number; lanes: number }>();
    const minVisual = (52 / HOUR_HEIGHT) * 60;
    const byCol = new Map<string, AppointmentItem[]>();
    for (const a of filteredAppointments) {
      const k = `${a.professionalId}|${a.date}`;
      if (!byCol.has(k)) byCol.set(k, []);
      byCol.get(k)!.push(a);
    }
    for (const list of byCol.values()) {
      const items = list
        .map((a) => {
          const st = parseTimeToMinutes(a.time);
          return { a, st, en: st + Math.max(minVisual, Math.max(20, a.durationMin)) };
        })
        .sort((x, y) => x.st - y.st || y.en - x.en);
      let cluster: typeof items = [];
      let clusterEnd = -1;
      const laneEnds: number[] = [];
      const flush = () => {
        const lanes = Math.max(1, ...cluster.map((c) => (out.get(c.a.id)?.lane ?? 0) + 1));
        for (const c of cluster) out.set(c.a.id, { lane: out.get(c.a.id)!.lane, lanes });
        cluster = [];
        laneEnds.length = 0;
      };
      for (const it of items) {
        if (cluster.length && it.st >= clusterEnd) flush();
        let lane = laneEnds.findIndex((e) => e <= it.st);
        if (lane === -1) {
          lane = laneEnds.length;
          laneEnds.push(it.en);
        } else laneEnds[lane] = it.en;
        out.set(it.a.id, { lane, lanes: 1 });
        cluster.push(it);
        clusterEnd = Math.max(clusterEnd, it.en);
      }
      if (cluster.length) flush();
    }
    return out;
  }, [filteredAppointments]);

  const maxLanesFor = (profId: string) => {
    let m = 1;
    for (const a of filteredAppointments) if (a.professionalId === profId && a.date === selectedDate) m = Math.max(m, lanesByAppt.get(a.id)?.lanes || 1);
    return m;
  };

  const computeCardStyle = (appt: AppointmentItem): React.CSSProperties => {
    const startMin = parseTimeToMinutes(appt.time);
    const clampedStart = Math.max(START_HOUR * 60, startMin);
    const topPx = ((clampedStart - START_HOUR * 60) / 60) * HOUR_HEIGHT;
    const heightPx = Math.max(48, (Math.max(20, appt.durationMin) / 60) * HOUR_HEIGHT - 4);
    const ln = lanesByAppt.get(appt.id);
    if (ln && ln.lanes > 1) {
      return {
        top: `${topPx + 2}px`,
        height: `${heightPx}px`,
        left: `calc(${(ln.lane / ln.lanes) * 100}% + 4px)`,
        right: "auto",
        width: `calc(${100 / ln.lanes}% - 8px)`,
      };
    }
    return {
      top: `${topPx + 2}px`,
      height: `${heightPx}px`,
    };
  };

  const handleStepDate = (direction: -1 | 1) => {
    setSelectedDate((prev) => (viewMode === "month" ? addMonths(prev, direction) : addDays(prev, viewMode === "day" ? direction : direction * 7)));
  };

  const tvUrl = `/tv/${encodeURIComponent(ctx.clinic.slug)}`;

  return (
    <div className={`ag-page${consultorio ? " is-consultorio" : ""}`}>
      {/* Cabecalho enxuto + acoes de comando */}
      <header className="ag-header">
        <div className="ag-header-left">
          <span className="eyebrow">{consultorio ? (initialProfessionalId ? "Consultório · Minha agenda" : "Agenda do dia") : "Operação diária · Agenda Blindada"}</span>
          <h1 className="page-title">
            {viewMode === "day"
              ? formatDayHeadline(selectedDate, todayStr)
              : viewMode === "month"
                ? `${MONTH_LONG[Number(selectedDate.slice(5, 7)) - 1]} de ${selectedDate.slice(0, 4)}`
                : `Semana · ${formatDateBr(weekDays[0]).slice(0, 5)} a ${formatDateBr(weekDays[weekDays.length - 1]).slice(0, 5)}`}
          </h1>
          {consultorio ? (
            <p className="ag-subline">
              <span className="mono">{metrics.totalActive}</span> atendimento(s) ·{" "}
              <span className="mono">{waitingRoom.waitingCount}</span> na recepção ·{" "}
              <span className="mono">{waitingRoom.inProgressCount}</span> em consulta
            </p>
          ) : (
          <p className="ag-subline">
            <span className="mono">{metrics.totalActive}</span> atendimento(s) ·{" "}
            <strong className="ag-ok-txt mono">{metrics.shieldPct}% blindados</strong> (
            <span className="mono">{formatCurrency(metrics.pixPaidCents)}</span> em sinal Pix)
            {metrics.riskCount > 0 && (
              <>
                {" "}
                ·{" "}
                <span className="ag-risk-txt">
                  <strong className="mono">{metrics.riskCount}</strong> em risco de falta (
                  <span className="mono">{formatCurrency(metrics.pixPendingCents)}</span> pendente)
                </span>
              </>
            )}
          </p>
          )}
        </div>

        <div className="ag-header-actions">
          {!consultorio && (
          <a
            href={tvUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-secondary ag-btn-h44"
          >
            <Tv size={16} strokeWidth={1.9} />
            <span>Modo TV</span>
            <ExternalLink size={13} strokeWidth={1.9} />
          </a>
          )}
          {!consultorio && (
          <button
            type="button"
            className="btn-secondary ag-btn-h44"
            onClick={() => openCreateDrawer("block")}
          >
            <Lock size={16} strokeWidth={1.9} />
            <span>Bloquear horário</span>
          </button>
          )}
          {!consultorio && (
          <button
            type="button"
            className="btn-primary ag-btn-h44"
            onClick={() => openCreateDrawer("create")}
          >
            <Plus size={16} strokeWidth={2.1} />
            <span>Novo encaixe</span>
          </button>
          )}
          {consultorio && (
            <button type="button" className="btn-primary ag-btn-h44" onClick={() => navigate("/admin/atendimentos")}>
              <Play size={16} strokeWidth={2.1} />
              <span>Ir para a minha fila</span>
            </button>
          )}
        </div>
      </header>

      {toast && (
        <div className={`ag-toast is-${toast.kind}`} role="status">
          {toast.kind === "ok" ? (
            <CircleCheck size={16} strokeWidth={2} />
          ) : (
            <TriangleExclamationPoint size={16} strokeWidth={2} />
          )}
          <span>{toast.text}</span>
          <button
            type="button"
            className="ag-toast-close"
            onClick={() => setToast(null)}
            aria-label="Fechar aviso"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="auth-error" role="alert">
          {errorMsg}
        </div>
      )}

      {/* ================= FAIXA DE SALA DE ESPERA AO VIVO ================= */}
      <section className="panel ag-waiting-panel" aria-label="Sala de espera ao vivo">
        <div className="ag-waiting-head">
          <div className="ag-waiting-title-group">
            <span className="ag-live-dot" aria-hidden="true" />
            <div>
              <h2 className="ag-waiting-title">{consultorio ? "Na clínica agora" : "Sala de Espera ao vivo"}</h2>
              <p className="ag-waiting-meta">
                {!consultorio && (
                  <>
                    <span className="mono">{waitingRoom.calledCount}</span> chamado(s) na TV ·{" "}
                  </>
                )}
                <span className="mono">{waitingRoom.waitingCount}</span> aguardando ·{" "}
                <span className="mono">{waitingRoom.inProgressCount}</span> em consulta ·{" "}
                <span className="mono">{waitingRoom.upcomingCount}</span> próximos hoje
              </p>
            </div>
          </div>

          <button
            type="button"
            className="btn-ghost ag-refresh-btn"
            onClick={() => void loadAgenda(true)}
            disabled={refreshing}
          >
            <RefreshCw size={15} strokeWidth={1.9} className={refreshing ? "ag-spin" : ""} />
            <span>{refreshing ? "Atualizando" : "Atualizar"}</span>
          </button>
        </div>

        {waitingRoom.ordered.length === 0 ? (
          <div className="ag-waiting-empty">
            <Clock size={18} strokeWidth={1.8} />
            <span>
              {consultorio
                ? "Nenhum paciente aguardando agora."
                : "Nenhum paciente aguardando agora. Clique em qualquer horário livre abaixo para encaixar."}
            </span>
          </div>
        ) : (
          <div className="ag-waiting-strip">
            {waitingRoom.ordered.map((appt) => {
              const st = STATUS_META[appt.status] || STATUS_META.scheduled;
              const isBusy = busyId === appt.id;
              const pixPending = !consultorio && appt.depositCents > 0 && appt.depositStatus === "pending";
              const pixPaid = !consultorio && appt.depositCents > 0 && appt.depositStatus === "paid";

              return (
                <article key={appt.id} className={`ag-wait-item is-${appt.status}`}>
                  <div className="ag-wait-top">
                    <button
                      type="button"
                      className="ag-wait-patient-btn"
                      onClick={() => openDetailDrawer(appt)}
                    >
                      <span className="ag-wait-time mono">{appt.time}</span>
                      <span className="ag-wait-name">{appt.patient?.name || appt.title}</span>
                    </button>
                    <span className={`ag-pill is-${st.tone}`}>{st.label}</span>
                  </div>

                  <div className="ag-wait-sub">
                    <span>{appt.service?.name || appt.title}</span>
                    <span className="ag-sep">·</span>
                    <span>{appt.professional?.roomName || appt.professional?.name}</span>
                    {appt.checkedInAt && appt.status === "waiting" && (
                      <>
                        <span className="ag-sep">·</span>
                        <span className="mono">{minutesSinceIso(appt.checkedInAt)}</span>
                      </>
                    )}
                  </div>

                  <div className="ag-wait-flags">
                    {pixPaid && (
                      <span className="ag-flag is-ok">
                        <ShieldCheck size={13} strokeWidth={2} />
                        Pix pago
                      </span>
                    )}
                    {pixPending && (
                      <span className="ag-flag is-alerta">
                        <ShieldExclamationPoint size={13} strokeWidth={2} />
                        Pix {formatCurrency(appt.depositCents)}
                      </span>
                    )}
                    {appt.patient?.allergies && !/^(nenhuma|nao|não|sem alergia)/i.test(appt.patient.allergies.trim()) && (
                      <span className="ag-flag is-erro" title={appt.patient.allergies}>
                        <TriangleExclamationPoint size={13} strokeWidth={2} />
                        Alergia
                      </span>
                    )}
                  </div>

                  {consultorio ? (
                    <div className="ag-wait-actions">
                      <button type="button" className="ag-step-btn" onClick={() => openDetailDrawer(appt)}>
                        <Eye size={14} strokeWidth={2} />
                        <span>Ver detalhes</span>
                      </button>
                    </div>
                  ) : (
                  <div className="ag-wait-actions">
                    {(appt.status === "scheduled" || appt.status === "confirmed") && (
                      <>
                        <button
                          type="button"
                          className="ag-step-btn is-primary-step"
                          disabled={isBusy}
                          onClick={() => void runTransition(appt, "checkin")}
                        >
                          <UserCheck size={14} strokeWidth={2} />
                          <span>Chegou</span>
                        </button>
                        <button
                          type="button"
                          className="ag-step-btn is-danger-step"
                          disabled={isBusy}
                          onClick={() => void runTransition(appt, "no_show")}
                          title="Marcar falta"
                        >
                          <UserX size={14} strokeWidth={2} />
                          <span>Faltou</span>
                        </button>
                      </>
                    )}

                    {appt.status === "waiting" && (
                      <>
                        <button
                          type="button"
                          className="ag-step-btn is-primary-step"
                          disabled={isBusy}
                          onClick={() => void runTransition(appt, "call_tv")}
                        >
                          <Volume2 size={14} strokeWidth={2} />
                          <span>Chamar na TV</span>
                        </button>
                        <button
                          type="button"
                          className="ag-step-btn"
                          disabled={isBusy}
                          onClick={() => void runTransition(appt, "in_progress")}
                        >
                          <Play size={14} strokeWidth={2} />
                          <span>Em consulta</span>
                        </button>
                      </>
                    )}

                    {appt.status === "called" && (
                      <>
                        <button
                          type="button"
                          className="ag-step-btn is-primary-step"
                          disabled={isBusy}
                          onClick={() => void runTransition(appt, "in_progress")}
                        >
                          <Play size={14} strokeWidth={2} />
                          <span>Em consulta</span>
                        </button>
                        <button
                          type="button"
                          className="ag-step-btn"
                          disabled={isBusy}
                          onClick={() => void runTransition(appt, "call_tv")}
                          title="Chamar novamente na TV"
                        >
                          <Volume2 size={14} strokeWidth={2} />
                          <span>Rechamar</span>
                        </button>
                      </>
                    )}

                    {appt.status === "in_progress" && (
                      <button
                        type="button"
                        className="ag-step-btn is-ok-step"
                        disabled={isBusy}
                        onClick={() => void runTransition(appt, "completed")}
                      >
                        <CircleCheck size={14} strokeWidth={2} />
                        <span>Concluído</span>
                      </button>
                    )}

                    {pixPending && (
                      <button
                        type="button"
                        className="ag-step-btn is-ok-step"
                        disabled={isBusy}
                        onClick={() => void runTransition(appt, "confirm_pix")}
                        title="Confirmar sinal Pix recebido"
                      >
                        <Check size={14} strokeWidth={2.2} />
                        <span>Baixar Pix</span>
                      </button>
                    )}
                  </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* ================= BARRA DE CONTROLE DA GRADE ================= */}
      <section className="ag-toolbar" aria-label="Controles da agenda">
        <div className="ag-toolbar-group">
          <div className="ag-nav-cluster">
            <button
              type="button"
              className="ag-icon-btn"
              onClick={() => handleStepDate(-1)}
              aria-label={viewMode === "day" ? "Dia anterior" : viewMode === "month" ? "Mês anterior" : "Semana anterior"}
            >
              <ChevronLeft size={18} />
            </button>
            <button
              type="button"
              className="ag-today-btn"
              onClick={() => setSelectedDate(todayStr)}
            >
              Hoje
            </button>
            <button
              type="button"
              className="ag-icon-btn"
              onClick={() => handleStepDate(1)}
              aria-label={viewMode === "day" ? "Próximo dia" : viewMode === "month" ? "Próximo mês" : "Próxima semana"}
            >
              <ChevronRight size={18} />
            </button>
          </div>

          <input
            type="date"
            className="ag-date-input mono"
            value={selectedDate}
            onChange={(e) => {
              if (e.target.value) setSelectedDate(e.target.value);
            }}
            aria-label="Escolher data da agenda"
          />

          <div className="ag-segmented" role="tablist" aria-label="Modo de visualização">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "day"}
              className={`ag-seg-btn ${viewMode === "day" ? "is-active" : ""}`}
              onClick={() => setViewMode("day")}
            >
              Dia
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "week"}
              className={`ag-seg-btn ${viewMode === "week" ? "is-active" : ""}`}
              onClick={() => setViewMode("week")}
            >
              Semana
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "month"}
              className={`ag-seg-btn ${viewMode === "month" ? "is-active" : ""}`}
              onClick={() => setViewMode("month")}
            >
              Mês
            </button>
          </div>
        </div>

        <div className="ag-toolbar-group ag-toolbar-filters">
          <div className="ag-search-wrap">
            <Search size={15} className="ag-search-icon" />
            <input
              type="search"
              className="ag-search-input"
              placeholder="Buscar paciente ou procedimento..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          <select
            className="ag-select"
            value={selectedProfId}
            onChange={(e) => setSelectedProfId(e.target.value)}
            aria-label="Filtrar por profissional"
          >
            <option value="all">Todos os profissionais ({professionals.length})</option>
            {professionals.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          <div className="ag-filter-chips">
            {[
              { id: "all", label: "Todos" },
              { id: "risk", label: `Risco (${metrics.riskCount})` },
              { id: "pending_pix", label: `Pix pendente (${metrics.pixPendingCount})` },
              { id: "waiting", label: "Na clínica" },
            ]
              .filter((chip) => !consultorio || chip.id === "all" || chip.id === "waiting")
              .map((chip) => (
              <button
                key={chip.id}
                type="button"
                className={`ag-chip ${quickFilter === chip.id ? "is-active" : ""}`}
                onClick={() => setQuickFilter(chip.id as QuickFilter)}
              >
                {chip.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* ================= ESTRUTURA DOMINANTE: GRADE HORARIA DIA / SEMANA ================= */}
      {loading && !agendaData ? (
        <div className="panel ag-loading-state">
          <CalendarClock size={22} strokeWidth={1.8} />
          <p className="panel-title">Carregando grade de horários...</p>
          <p className="panel-sub">Sincronizando profissionais, sinais Pix e sala de espera.</p>
        </div>
      ) : viewMode === "day" ? (
        <section className="panel ag-grid-shell" aria-label="Grade horária do dia por profissional">
          {visibleProfessionals.length === 0 ? (
            <div className="ag-empty-grid">
              <Calendar size={22} strokeWidth={1.8} />
              <p>Nenhum profissional ativo cadastrado nesta clínica.</p>
            </div>
          ) : (
            <>
              {/* Grade Desktop/Tablet */}
              <div className="ag-day-scroll">
                <div
                  className="ag-day-grid"
                  style={{
                    gridTemplateColumns: `68px ${visibleProfessionals.map((p) => `minmax(${Math.max(260, maxLanesFor(p.id) * 190)}px, 1fr)`).join(" ")}`,
                  }}
                >
                  <div className="ag-corner-cell mono">Hora</div>
                  {visibleProfessionals.map((prof) => {
                    const profAppts = filteredAppointments.filter(
                      (a) =>
                        a.professionalId === prof.id &&
                        a.kind !== "block" &&
                        a.status !== "cancelled",
                    );
                    const paidCount = profAppts.filter((a) => a.depositStatus === "paid").length;
                    return (
                      <div key={prof.id} className="ag-prof-head">
                        <div className="ag-prof-head-top">
                          <strong className="ag-prof-name">{prof.name}</strong>
                          <span className="ag-prof-count mono">{profAppts.length}</span>
                        </div>
                        <div className="ag-prof-meta">
                          <span>{prof.roomName || prof.role || prof.specialty || "Consultório"}</span>
                          {profAppts.length > 0 && (
                            <span className="ag-prof-shield mono">
                              {paidCount}/{profAppts.length} Pix
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}

                  <div
                    className="ag-time-rail"
                    style={{ height: `${HOURS.length * HOUR_HEIGHT}px` }}
                  >
                    {HOURS.map((h) => (
                      <div key={h} className="ag-time-tick" style={{ height: `${HOUR_HEIGHT}px` }}>
                        <span className="mono">{String(h).padStart(2, "0")}:00</span>
                      </div>
                    ))}
                  </div>

                  {visibleProfessionals.map((prof) => {
                    const colAppts = filteredAppointments.filter(
                      (a) => a.professionalId === prof.id && a.date === selectedDate,
                    );

                    return (
                      <div
                        key={prof.id}
                        className="ag-prof-col"
                        style={{ height: `${HOURS.length * HOUR_HEIGHT}px` }}
                      >
                        {HOURS.map((h) => {
                          const slotTime = `${String(h).padStart(2, "0")}:00`;
                          return (
                            <button
                              key={h}
                              type="button"
                              className="ag-hour-slot"
                              style={{ height: `${HOUR_HEIGHT}px` }}
                              disabled={consultorio}
                              onClick={() =>
                                openCreateDrawer("create", {
                                  professionalId: prof.id,
                                  date: selectedDate,
                                  time: slotTime,
                                })
                              }
                              aria-label={`Novo encaixe com ${prof.name} às ${slotTime}`}
                            >
                              <span className="ag-slot-hint">
                                <Plus size={13} />
                                {slotTime}
                              </span>
                            </button>
                          );
                        })}

                        {selectedDate === todayStr && nowLineTopPx !== null && (
                          <div
                            className="ag-now-line"
                            style={{ top: `${nowLineTopPx}px` }}
                            aria-hidden="true"
                          />
                        )}

                        {colAppts.map((appt) => {
                          const isBlock = appt.kind === "block" || appt.status === "blocked";
                          const risk = isNoShowRisk(appt);
                          const st = STATUS_META[appt.status] || STATUS_META.scheduled;
                          const pixPaid = appt.depositCents > 0 && appt.depositStatus === "paid";
                          const pixPending =
                            appt.depositCents > 0 && appt.depositStatus === "pending";

                          // Horário curto: hora e nome na mesma linha, para o nome do paciente nunca sumir.
                          const compact = parseFloat(String(computeCardStyle(appt).height)) < 66;
                          const nome = isBlock ? appt.title : appt.patient?.name || appt.title;
                          const servico = isBlock ? appt.notes || "Horário indisponível" : appt.service?.name || KIND_LABELS[appt.kind];

                          return (
                            <button
                              key={appt.id}
                              type="button"
                              className={`ag-event-card is-${appt.status} ${isBlock ? "is-block" : ""} ${risk ? "has-risk" : ""} ${compact ? "is-compact" : ""}`}
                              style={computeCardStyle(appt)}
                              onClick={() => openDetailDrawer(appt)}
                              title={`${appt.time} · ${appt.durationMin} min · ${nome}${servico ? ` · ${servico}` : ""}`}
                            >
                              <div className="ag-event-top">
                                <span className="ag-event-time mono">
                                  {compact ? appt.time : `${appt.time} · ${appt.durationMin}m`}
                                </span>
                                {compact && <strong className="ag-event-title">{nome}</strong>}
                                <span className="ag-event-badges">
                                  {isBlock ? (
                                    <span className="ag-mini-badge is-neutral">
                                      <Lock size={11} /> Bloqueio
                                    </span>
                                  ) : (
                                    <>
                                      {!consultorio && pixPaid && (
                                        <span className="ag-mini-badge is-ok" title="Sinal Pix pago">
                                          <ShieldCheck size={11} /> Pix
                                        </span>
                                      )}
                                      {!consultorio && pixPending && (
                                        <span
                                          className="ag-mini-badge is-alerta"
                                          title="Sinal Pix pendente"
                                        >
                                          <ShieldExclamationPoint size={11} /> Pix pend.
                                        </span>
                                      )}
                                      {!consultorio && risk && !pixPending && (
                                        <span
                                          className="ag-mini-badge is-erro"
                                          title="Sem confirmação"
                                        >
                                          Risco
                                        </span>
                                      )}
                                    </>
                                  )}
                                </span>
                              </div>

                              {!compact && <strong className="ag-event-title">{nome}</strong>}

                              <div className="ag-event-meta">
                                <span>{servico}</span>
                                {!isBlock && (
                                  <span className={`ag-status-dot is-${st.tone}`}>{st.label}</span>
                                )}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Visão Lista Cronológica Mobile (<= 640px, sem overflow horizontal) */}
              <div className="ag-mobile-list">
                {filteredAppointments.filter((a) => a.date === selectedDate).length === 0 ? (
                  <div className="ag-empty-grid">
                    <Calendar size={20} />
                    <p>Nenhum horário encontrado para este dia com os filtros atuais.</p>
{!consultorio && (
                    <button
                      type="button"
                      className="btn-primary ag-btn-h44"
                      onClick={() => openCreateDrawer("create", { date: selectedDate })}
                    >
                      <Plus size={16} />
                      <span>Novo encaixe neste dia</span>
                    </button>
)}
                  </div>
                ) : (
                  filteredAppointments
                    .filter((a) => a.date === selectedDate)
                    .map((appt) => {
                      const isBlock = appt.kind === "block" || appt.status === "blocked";
                      const st = STATUS_META[appt.status] || STATUS_META.scheduled;
                      const risk = isNoShowRisk(appt);
                      return (
                        <button
                          key={appt.id}
                          type="button"
                          className={`ag-mob-card is-${appt.status} ${isBlock ? "is-block" : ""}`}
                          onClick={() => openDetailDrawer(appt)}
                        >
                          <div className="ag-mob-left">
                            <span className="ag-mob-time mono">{appt.time}</span>
                            <span className="ag-mob-dur mono">{appt.durationMin}m</span>
                          </div>
                          <div className="ag-mob-body">
                            <div className="ag-mob-row">
                              <strong>
                                {isBlock ? appt.title : appt.patient?.name || appt.title}
                              </strong>
                              <span className={`ag-pill is-${st.tone}`}>{st.label}</span>
                            </div>
                            <p className="ag-mob-sub">
                              {appt.professional?.name} ·{" "}
                              {isBlock ? "Bloqueio" : appt.service?.name || appt.title}
                            </p>
                            {!isBlock && (
                              <div className="ag-mob-flags">
                                {!consultorio && appt.depositCents > 0 && appt.depositStatus === "paid" && (
                                  <span className="ag-flag is-ok">
                                    <ShieldCheck size={12} /> Pix pago
                                  </span>
                                )}
                                {!consultorio && appt.depositCents > 0 && appt.depositStatus === "pending" && (
                                  <span className="ag-flag is-alerta">
                                    <ShieldExclamationPoint size={12} /> Pix pendente (
                                    {formatCurrency(appt.depositCents)})
                                  </span>
                                )}
                                {risk && <span className="ag-flag is-erro">Risco no-show</span>}
                              </div>
                            )}
                          </div>
                        </button>
                      );
                    })
                )}
              </div>
            </>
          )}
        </section>
      ) : viewMode === "month" ? (
        /* ================= VISAO MES (CALENDARIO) ================= */
        <section className="panel ag-month" aria-label="Calendário do mês">
          <div className="ag-month-dows" aria-hidden="true">
            {["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"].map((d) => (
              <span key={d}>{d}</span>
            ))}
          </div>
          <div className="ag-month-grid">
            {monthGrid.map((dayStr) => {
              const inMonth = dayStr.slice(0, 7) === selectedDate.slice(0, 7);
              const isToday = dayStr === todayStr;
              const dayAppts = filteredAppointments
                .filter((a) => a.date === dayStr && a.kind !== "block" && a.status !== "cancelled")
                .sort((a, b) => a.time.localeCompare(b.time));
              const busyPct = Math.min(100, Math.round((dayAppts.length / Math.max(1, visibleProfessionals.length * 10)) * 100));
              return (
                <button
                  key={dayStr}
                  type="button"
                  className={`ag-month-cell${inMonth ? "" : " is-out"}${isToday ? " is-today" : ""}${dayStr === selectedDate ? " is-sel" : ""}`}
                  onClick={() => {
                    setSelectedDate(dayStr);
                    setViewMode("day");
                  }}
                  aria-label={`${formatDayHeadline(dayStr, todayStr)}: ${dayAppts.length} consulta(s)`}
                >
                  <span className="ag-month-top">
                    <strong className="mono">{Number(dayStr.slice(8))}</strong>
                    {dayAppts.length > 0 && <span className="ag-month-count">{dayAppts.length}</span>}
                  </span>
                  <span className="ag-month-list">
                    {dayAppts.slice(0, 3).map((a) => (
                      <span key={a.id} className={`ag-month-item is-${a.status}`}>
                        <b className="mono">{a.time}</b> {(a.patient?.name || a.title || "").split(" ")[0]}
                      </span>
                    ))}
                    {dayAppts.length > 3 && <span className="ag-month-more">+{dayAppts.length - 3} mais</span>}
                  </span>
                  {dayAppts.length > 0 && (
                    <span className="ag-month-bar" aria-hidden="true">
                      <i style={{ width: `${Math.max(8, busyPct)}%` }} />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </section>
      ) : (
        /* ================= VISAO SEMANA (SEG A SAB) ================= */
        <section className="panel ag-week-shell" aria-label="Grade semanal de agendamentos">
          <div className="ag-week-grid">
            {weekDays.map((dayStr) => {
              const chip = formatDayChip(dayStr);
              const dayAppts = filteredAppointments.filter((a) => a.date === dayStr);
              const activeDay = dayAppts.filter(
                (a) => a.kind !== "block" && a.status !== "cancelled",
              );
              const dayRisk = activeDay.filter(isNoShowRisk).length;
              const isToday = dayStr === todayStr;

              return (
                <div key={dayStr} className={`ag-week-col ${isToday ? "is-today" : ""}`}>
                  <div className="ag-week-col-head">
                    <button
                      type="button"
                      className="ag-week-day-btn"
                      onClick={() => {
                        setSelectedDate(dayStr);
                        setViewMode("day");
                      }}
                    >
                      <span className="ag-week-dow">{chip.dow}</span>
                      <strong className="ag-week-num mono">{chip.day}</strong>
                      <span className="ag-week-month">{chip.month}</span>
                    </button>
                    <div className="ag-week-head-right">
                      <span className="ag-week-count mono" title={`${activeDay.length} atendimento(s)`}>{activeDay.length}</span>
                      {!consultorio && dayRisk > 0 && (
                        <span className="ag-mini-badge is-alerta" title="Horários em risco">
                          {dayRisk} risco
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="ag-week-items">
                    {dayAppts.length === 0 ? (
                      <p className="ag-week-free">{consultorio ? "Sem consultas" : "Dia livre"}</p>
                    ) : (
                      dayAppts.map((appt) => {
                        const isBlock = appt.kind === "block" || appt.status === "blocked";
                        const risk = isNoShowRisk(appt);
                        const pixPaid = !consultorio && appt.depositCents > 0 && appt.depositStatus === "paid";
                        const pixPending =
                          !consultorio && appt.depositCents > 0 && appt.depositStatus === "pending";
                        const st = STATUS_META[appt.status] || STATUS_META.scheduled;
                        return (
                          <button
                            key={appt.id}
                            type="button"
                            className={`ag-week-card is-${appt.status} ${isBlock ? "is-block" : ""} ${risk && !consultorio ? "has-risk" : ""}`}
                            onClick={() => openDetailDrawer(appt)}
                          >
                            <div className="ag-week-card-top">
                              <span className="mono ag-week-time">{appt.time}</span>
                              <span className="ag-week-icons">
                                {pixPaid && <ShieldCheck size={13} className="ag-ok-txt" aria-label="Sinal Pix pago" />}
                                {pixPending && <ShieldExclamationPoint size={13} className="ag-risk-txt" aria-label="Sinal Pix pendente" />}
                                {isBlock && <Lock size={12} />}
                              </span>
                            </div>
                            <strong className="ag-week-patient">
                              {isBlock ? appt.title : appt.patient?.name || appt.title}
                            </strong>
                            {!isBlock && <span className={`ag-week-status is-${st.tone}`}>{st.label}</span>}
                            {selectedProfId === "all" && <span className="ag-week-prof">{appt.professional?.name}</span>}
                          </button>
                        );
                      })
                    )}
                  </div>

                  {!consultorio && (
                    <button
                      type="button"
                      className="ag-week-add-foot"
                      onClick={() => openCreateDrawer("create", { date: dayStr, time: dayAppts.length ? "10:00" : "09:00" })}
                    >
                      <Plus size={14} />
                      <span>Novo</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* ================= GAVETA LATERAL (CRIAR / BLOQUEAR / DETALHES) ================= */}
      {drawerMode && (
        <div
          className="ag-drawer-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={
            drawerMode === "create"
              ? "Novo encaixe ou agendamento"
              : drawerMode === "block"
                ? "Bloqueio de horário"
                : "Detalhes do horário"
          }
        >
          <button
            type="button"
            className="ag-drawer-scrim"
            aria-label="Fechar gaveta"
            onClick={() => setDrawerMode(null)}
          />
          <aside className="ag-drawer">
            <div className="ag-drawer-head">
              <div>
                <span className="eyebrow">
                  {drawerMode === "detail"
                    ? activeAppointment?.kind === "block"
                      ? "Bloqueio de agenda"
                      : `${KIND_LABELS[activeAppointment?.kind || "consultation"]} · ${activeAppointment?.date ? formatDateBr(activeAppointment.date) : ""}`
                    : drawerMode === "block"
                      ? "Travar agenda"
                      : "Agendamento manual"}
                </span>
                <h2 className="ag-drawer-title">
                  {drawerMode === "detail"
                    ? activeAppointment?.kind === "block"
                      ? activeAppointment.title
                      : activeAppointment?.patient?.name || activeAppointment?.title
                    : drawerMode === "block"
                      ? "Bloquear horário"
                      : "Novo encaixe / consulta"}
                </h2>
              </div>
              <button
                type="button"
                className="ag-icon-btn"
                onClick={() => setDrawerMode(null)}
                aria-label="Fechar gaveta"
              >
                <X size={18} />
              </button>
            </div>

            {(drawerMode === "create" || drawerMode === "block") && (
              <div className="ag-drawer-body">
                {!createdResult ? (
                  <>
                    <div className="ag-drawer-switch">
                      <button
                        type="button"
                        className={`ag-seg-btn ${drawerMode === "create" ? "is-active" : ""}`}
                        onClick={() =>
                          openCreateDrawer("create", {
                            professionalId: formProfId,
                            date: formDate,
                            time: formTime,
                          })
                        }
                      >
                        <UserPlus size={15} />
                        <span>Encaixe / Consulta</span>
                      </button>
                      <button
                        type="button"
                        className={`ag-seg-btn ${drawerMode === "block" ? "is-active" : ""}`}
                        onClick={() =>
                          openCreateDrawer("block", {
                            professionalId: formProfId,
                            date: formDate,
                            time: formTime,
                          })
                        }
                      >
                        <Lock size={15} />
                        <span>Bloqueio</span>
                      </button>
                    </div>

                    {formError && (
                      <div className="ag-form-alert" role="alert">
                        <TriangleExclamationPoint size={16} />
                        <div>
                          <p>{formError}</p>
                          {conflictOffer && (
                            <button
                              type="button"
                              className="ag-force-btn"
                              disabled={formSubmitting}
                              onClick={(ev) => void handleSubmitCreate(ev, true)}
                            >
                              <Sparkles size={14} />
                              <span>Forçar encaixe neste horário mesmo assim</span>
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    <form className="ag-form" onSubmit={(e) => void handleSubmitCreate(e, false)}>
                      {drawerMode === "create" && (
                        <>
                          <div className="ag-field">
                            <div className="ag-field-row-head">
                              <label className="field-label">Paciente</label>
                              <div className="ag-inline-toggle">
                                <button
                                  type="button"
                                  className={patientMode === "existing" ? "is-active" : ""}
                                  onClick={() => setPatientMode("existing")}
                                >
                                  Já cadastrado
                                </button>
                                <button
                                  type="button"
                                  className={patientMode === "new" ? "is-active" : ""}
                                  onClick={() => setPatientMode("new")}
                                >
                                  Novo paciente
                                </button>
                              </div>
                            </div>

                            {patientMode === "existing" ? (
                              <div className="ag-patient-picker">
                                <input
                                  type="search"
                                  className="input"
                                  placeholder="Filtrar paciente por nome ou telefone..."
                                  value={patientSearch}
                                  onChange={(e) => setPatientSearch(e.target.value)}
                                />
                                <div className="ag-patient-list">
                                  {filteredPatientsPicker.map((p) => (
                                    <button
                                      key={p.id}
                                      type="button"
                                      className={`ag-patient-opt ${formPatientId === p.id ? "is-selected" : ""}`}
                                      onClick={() => setFormPatientId(p.id)}
                                    >
                                      <span>
                                        <strong>{p.name}</strong>
                                        <small className="mono">{p.phone}</small>
                                      </span>
                                      {formPatientId === p.id && <Check size={15} />}
                                    </button>
                                  ))}
                                  {filteredPatientsPicker.length === 0 && (
                                    <p className="ag-picker-empty">
                                      Nenhum paciente encontrado. Use "Novo paciente" acima.
                                    </p>
                                  )}
                                </div>
                              </div>
                            ) : (
                              <div className="ag-new-patient-grid">
                                <input
                                  type="text"
                                  className="input"
                                  placeholder="Nome completo do paciente"
                                  value={formPatientName}
                                  onChange={(e) => setFormPatientName(e.target.value)}
                                  required
                                />
                                <input
                                  type="tel"
                                  className="input mono"
                                  placeholder="WhatsApp com DDD (ex: 11999990000)"
                                  value={formPatientPhone}
                                  onChange={(e) => setFormPatientPhone(e.target.value)}
                                  required
                                />
                                <input
                                  type="email"
                                  className="input"
                                  placeholder="E-mail (opcional)"
                                  value={formPatientEmail}
                                  onChange={(e) => setFormPatientEmail(e.target.value)}
                                />
                              </div>
                            )}
                          </div>

                          <div className="ag-form-2col">
                            <div className="ag-field">
                              <label className="field-label" htmlFor="ag-kind">
                                Tipo
                              </label>
                              <select
                                id="ag-kind"
                                className="input"
                                value={formKind}
                                onChange={(e) => setFormKind(e.target.value as AppointmentKind)}
                              >
                                <option value="fit_in">Encaixe</option>
                                <option value="consultation">Consulta</option>
                                <option value="return">Retorno</option>
                              </select>
                            </div>

                            <div className="ag-field">
                              <label className="field-label" htmlFor="ag-prof">
                                Profissional
                              </label>
                              <select
                                id="ag-prof"
                                className="input"
                                value={formProfId}
                                onChange={(e) => setFormProfId(e.target.value)}
                                required
                              >
                                {professionals.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.name}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>

                          <div className="ag-field">
                            <label className="field-label" htmlFor="ag-service">
                              Procedimento / Serviço
                            </label>
                            <select
                              id="ag-service"
                              className="input"
                              value={formServiceId}
                              onChange={(e) => handleSelectServiceInForm(e.target.value)}
                            >
                              <option value="">Personalizado</option>
                              {services.map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.name} · {s.durationMin} min · {formatCurrency(s.priceCents)}
                                </option>
                              ))}
                            </select>
                          </div>
                        </>
                      )}

                      {drawerMode === "block" && (
                        <>
                          <div className="ag-field">
                            <label className="field-label" htmlFor="ag-block-prof">
                              Profissional
                            </label>
                            <select
                              id="ag-block-prof"
                              className="input"
                              value={formProfId}
                              onChange={(e) => setFormProfId(e.target.value)}
                              required
                            >
                              {professionals.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="ag-field">
                            <label className="field-label" htmlFor="ag-block-title">
                              Motivo do bloqueio
                            </label>
                            <div className="ag-preset-chips">
                              {BLOCK_PRESETS.map((pr) => (
                                <button
                                  key={pr.label}
                                  type="button"
                                  className={`ag-chip ${formTitle === pr.label ? "is-active" : ""}`}
                                  onClick={() => {
                                    setFormTitle(pr.label);
                                    setFormDuration(pr.durationMin);
                                  }}
                                >
                                  {pr.label}
                                </button>
                              ))}
                            </div>
                            <input
                              id="ag-block-title"
                              type="text"
                              className="input"
                              placeholder="Ex: Almoço, Congresso, Manutenção"
                              value={formTitle}
                              onChange={(e) => setFormTitle(e.target.value)}
                              required
                            />
                          </div>
                        </>
                      )}

                      <div className="ag-form-3col">
                        <div className="ag-field">
                          <label className="field-label" htmlFor="ag-date">
                            Data
                          </label>
                          <input
                            id="ag-date"
                            type="date"
                            className="input mono"
                            value={formDate}
                            onChange={(e) => setFormDate(e.target.value)}
                            required
                          />
                        </div>
                        <div className="ag-field">
                          <label className="field-label" htmlFor="ag-time">
                            Horário
                          </label>
                          <input
                            id="ag-time"
                            type="time"
                            className="input mono"
                            value={formTime}
                            onChange={(e) => setFormTime(e.target.value)}
                            required
                          />
                        </div>
                        <div className="ag-field">
                          <label className="field-label" htmlFor="ag-dur">
                            Duração (min)
                          </label>
                          <select
                            id="ag-dur"
                            className="input mono"
                            value={formDuration}
                            onChange={(e) => setFormDuration(Number(e.target.value))}
                          >
                            {[15, 30, 45, 60, 90, 120, 180, 240, 480].map((m) => (
                              <option key={m} value={m}>
                                {m} min
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {drawerMode === "create" && (
                        <>
                          <div className="ag-form-2col">
                            <div className="ag-field">
                              <label className="field-label" htmlFor="ag-price">
                                Valor (R$)
                              </label>
                              <input
                                id="ag-price"
                                type="number"
                                min="0"
                                step="1"
                                className="input mono"
                                value={formPriceReais}
                                onChange={(e) => setFormPriceReais(e.target.value)}
                              />
                            </div>
                            <div className="ag-field">
                              <label className="field-label" htmlFor="ag-deposit">
                                Sinal Pix (R$)
                              </label>
                              <input
                                id="ag-deposit"
                                type="number"
                                min="0"
                                step="1"
                                className="input mono"
                                value={formDepositReais}
                                onChange={(e) => setFormDepositReais(e.target.value)}
                              />
                            </div>
                          </div>

                          <label className="ag-check-row">
                            <input
                              type="checkbox"
                              checked={formDepositPaid}
                              onChange={(e) => setFormDepositPaid(e.target.checked)}
                            />
                            <span>Sinal Pix já recebido (marca horário como Confirmado)</span>
                          </label>

                          <label className="ag-check-row">
                            <input
                              type="checkbox"
                              checked={formAllowOverlap}
                              onChange={(e) => setFormAllowOverlap(e.target.checked)}
                            />
                            <span>Permitir encaixe sobreposto se o horário já tiver consulta</span>
                          </label>

                          <div className="ag-field">
                            <label className="field-label" htmlFor="ag-complaint">
                              Queixa principal (opcional)
                            </label>
                            <input
                              id="ag-complaint"
                              type="text"
                              className="input"
                              placeholder="Ex: Dor no molar inferior, retorno pós-procedimento..."
                              value={formComplaint}
                              onChange={(e) => setFormComplaint(e.target.value)}
                            />
                          </div>
                        </>
                      )}

                      <div className="ag-field">
                        <label className="field-label" htmlFor="ag-notes">
                          Observações internas
                        </label>
                        <textarea
                          id="ag-notes"
                          rows={2}
                          className="input ag-textarea"
                          placeholder="Notas rápidas para a recepção ou profissional..."
                          value={formNotes}
                          onChange={(e) => setFormNotes(e.target.value)}
                        />
                      </div>

                      <div className="ag-drawer-foot">
                        <button
                          type="button"
                          className="btn-secondary ag-btn-h44"
                          onClick={() => setDrawerMode(null)}
                        >
                          Cancelar
                        </button>
                        <button
                          type="submit"
                          className="btn-primary ag-btn-h44"
                          disabled={formSubmitting}
                        >
                          {formSubmitting
                            ? "Salvando..."
                            : drawerMode === "block"
                              ? "Salvar bloqueio"
                              : "Confirmar encaixe"}
                        </button>
                      </div>
                    </form>
                  </>
                ) : (
                  <div className="ag-created-card">
                    <div className="ag-created-badge">
                      <CircleCheck size={20} />
                      <div>
                        <strong>Agendamento gravado na agenda</strong>
                        <p>
                          {createdResult.appointment.patient?.name} ·{" "}
                          {formatDateBr(createdResult.appointment.date)} às{" "}
                          <span className="mono">{createdResult.appointment.time}</span>
                        </p>
                      </div>
                    </div>

                    {createdResult.pix?.qrDataUrl && (
                      <div className="ag-pix-box">
                        <img
                          src={createdResult.pix.qrDataUrl}
                          alt="QR Code Pix do sinal"
                          width={120}
                          height={120}
                          className="ag-pix-qr"
                        />
                        <div className="ag-pix-info">
                          <span className="eyebrow">Sinal Pix gerado</span>
                          <strong className="mono">
                            {formatCurrency(createdResult.appointment.depositCents)}
                          </strong>
                          <button
                            type="button"
                            className="btn-secondary ag-btn-h44"
                            onClick={() =>
                              void handleCopy("new_pix", createdResult.pix?.payload || "")
                            }
                          >
                            {copiedKey === "new_pix" ? <Check size={15} /> : <Copy size={15} />}
                            <span>
                              {copiedKey === "new_pix" ? "Pix copiado" : "Copiar Pix Copia e Cola"}
                            </span>
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="ag-created-links">
                      {createdResult.appointment.whatsappConfirmUrl && (
                        <a
                          href={createdResult.appointment.whatsappConfirmUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn-primary ag-btn-h44"
                        >
                          <MessageCircle size={16} />
                          <span>Enviar confirmação no WhatsApp</span>
                        </a>
                      )}
                      {createdResult.appointment.confirmUrl && (
                        <button
                          type="button"
                          className="btn-secondary ag-btn-h44"
                          onClick={() =>
                            void handleCopy("new_cnf", createdResult.appointment.confirmUrl || "")
                          }
                        >
                          {copiedKey === "new_cnf" ? <Check size={15} /> : <Copy size={15} />}
                          <span>
                            {copiedKey === "new_cnf"
                              ? "Link copiado"
                              : "Copiar link 1-clique (/confirmar)"}
                          </span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-ghost ag-btn-h44"
                        onClick={() => setDrawerMode(null)}
                      >
                        Voltar para a grade
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {drawerMode === "detail" && activeAppointment && (
              <div className="ag-drawer-body">
                {(() => {
                  const appt = activeAppointment;
                  const isBlock = appt.kind === "block" || appt.status === "blocked";
                  const st = STATUS_META[appt.status] || STATUS_META.scheduled;
                  const isBusy = busyId === appt.id;
                  const pixPending = appt.depositCents > 0 && appt.depositStatus === "pending";
                  const pixPaid = appt.depositCents > 0 && appt.depositStatus === "paid";

                  return (
                    <>
                      <div className="ag-detail-summary">
                        <span className={`ag-pill is-${st.tone}`}>{st.label}</span>
                        <span className="mono ag-detail-when">
                          {formatDateBr(appt.date)} · {appt.time} ({appt.durationMin} min)
                        </span>
                      </div>

                      {appt.patient?.allergies && (
                        <div className="ag-allergy-banner" role="alert">
                          <TriangleExclamationPoint size={16} />
                          <div>
                            <strong>Alerta de alergia</strong>
                            <p>{appt.patient.allergies}</p>
                          </div>
                        </div>
                      )}

                      <dl className="ag-detail-dl">
                        <div>
                          <dt>Profissional</dt>
                          <dd>
                            {appt.professional?.name}
                            {appt.professional?.roomName ? ` · ${appt.professional.roomName}` : ""}
                          </dd>
                        </div>
                        {!isBlock && (
                          <>
                            <div>
                              <dt>Procedimento</dt>
                              <dd>{appt.service?.name || appt.title}</dd>
                            </div>
                            <div>
                              <dt>WhatsApp</dt>
                              <dd className="mono">{appt.patient?.phone || "—"}</dd>
                            </div>
                            {!consultorio && (
                            <div>
                              <dt>Valor & Sinal Pix</dt>
                              <dd className="mono">
                                {formatCurrency(appt.priceCents)}
                                {appt.depositCents > 0
                                  ? ` · Sinal ${formatCurrency(appt.depositCents)} (${pixPaid ? "Pago" : "Pendente"})`
                                  : " · Sem sinal"}
                              </dd>
                            </div>
                            )}
                            {!consultorio && (payers.length > 0 || appt.contractId) && (
                              <div>
                                <dt>Pago por</dt>
                                <dd>
                                  <select
                                    className="select ag-payer"
                                    value={appt.contractId || ""}
                                    disabled={isBusy}
                                    aria-label="Quem paga este atendimento"
                                    onChange={async (e) => {
                                      const contractId = e.target.value || null;
                                      setBusyId(appt.id);
                                      try {
                                        const r = await api.gestao.setPayer(appt.id, contractId);
                                        setActiveAppointment({ ...appt, contractId: r.contractId });
                                        setToast({ kind: "ok", text: `Pago por: ${r.payerName}.` });
                                        void loadAgenda(true);
                                      } catch (err) {
                                        setToast({ kind: "erro", text: err instanceof ApiError ? err.message : "Não foi possível mudar quem paga." });
                                      } finally {
                                        setBusyId(null);
                                      }
                                    }}
                                  >
                                    <option value="">Particular</option>
                                    {payers.map((pg) => (
                                      <option key={pg.id} value={pg.id}>
                                        {pg.name}
                                        {appt.serviceId && pg.serviceIds.length && !pg.serviceIds.includes(appt.serviceId) ? " (serviço fora da tabela)" : ""}
                                      </option>
                                    ))}
                                    {appt.contractId && !payers.some((pg) => pg.id === appt.contractId) && (
                                      <option value={appt.contractId}>Convênio encerrado</option>
                                    )}
                                  </select>
                                </dd>
                              </div>
                            )}
                            <div>
                              <dt>Pré-triagem digital</dt>
                              <dd>
                                {appt.triageCompletedAt ? (
                                  <span className="ag-ok-txt">
                                    <FileCheckCorner size={14} style={{ verticalAlign: "-2px" }} />{" "}
                                    Preenchida pelo paciente
                                  </span>
                                ) : (
                                  "Ainda não preenchida"
                                )}
                              </dd>
                            </div>
                          </>
                        )}
                        {appt.chiefComplaint && (
                          <div>
                            <dt>Queixa principal</dt>
                            <dd>{appt.chiefComplaint}</dd>
                          </div>
                        )}
                        {appt.notes && (
                          <div>
                            <dt>Observações</dt>
                            <dd>{appt.notes}</dd>
                          </div>
                        )}
                      </dl>

                      {!isBlock && consultorio && (
                        <div className="ag-detail-section">
                          <button type="button" className="btn-primary ag-btn-h44" onClick={() => navigate("/admin/atendimentos")}>
                            <Play size={15} />
                            <span>Atender pela minha fila</span>
                          </button>
                        </div>
                      )}

                      {!isBlock && !consultorio && (
                        <div className="ag-detail-section">
                          <span className="eyebrow">Fluxo de atendimento (1 clique)</span>
                          <div className="ag-action-grid">
                            {appt.status !== "waiting" &&
                              appt.status !== "called" &&
                              appt.status !== "in_progress" &&
                              appt.status !== "completed" && (
                                <button
                                  type="button"
                                  className="btn-primary ag-btn-h44"
                                  disabled={isBusy}
                                  onClick={() => void runTransition(appt, "checkin")}
                                >
                                  <UserCheck size={16} />
                                  <span>Chegou na recepção</span>
                                </button>
                              )}

                            {(appt.status === "waiting" ||
                              appt.status === "confirmed" ||
                              appt.status === "called") && (
                              <button
                                type="button"
                                className="btn-secondary ag-btn-h44"
                                disabled={isBusy}
                                onClick={() => void runTransition(appt, "call_tv")}
                              >
                                <Volume2 size={16} />
                                <span>
                                  {appt.status === "called" ? "Rechamar na TV" : "Chamar na TV"}
                                </span>
                              </button>
                            )}

                            {(appt.status === "waiting" ||
                              appt.status === "called" ||
                              appt.status === "confirmed") && (
                              <button
                                type="button"
                                className="btn-secondary ag-btn-h44"
                                disabled={isBusy}
                                onClick={() => void runTransition(appt, "in_progress")}
                              >
                                <Play size={16} />
                                <span>Iniciar consulta</span>
                              </button>
                            )}

                            {appt.status !== "completed" && appt.status !== "cancelled" && (
                              <button
                                type="button"
                                className="btn-secondary ag-btn-h44 ag-btn-ok-outline"
                                disabled={isBusy}
                                onClick={() => void runTransition(appt, "completed")}
                              >
                                <CircleCheck size={16} />
                                <span>Concluir atendimento</span>
                              </button>
                            )}

                            {pixPending && (
                              <button
                                type="button"
                                className="btn-secondary ag-btn-h44 ag-btn-ok-outline"
                                disabled={isBusy}
                                onClick={() => void runTransition(appt, "confirm_pix")}
                              >
                                <QrCode size={16} />
                                <span>Dar baixa no Sinal Pix</span>
                              </button>
                            )}

                            {appt.status !== "no_show" &&
                              appt.status !== "completed" &&
                              appt.status !== "cancelled" && (
                                <button
                                  type="button"
                                  className="btn-secondary ag-btn-h44 ag-btn-danger-outline"
                                  disabled={isBusy}
                                  onClick={() => void runTransition(appt, "no_show")}
                                >
                                  <UserX size={16} />
                                  <span>Marcar Falta (No-Show)</span>
                                </button>
                              )}

                            {appt.status !== "cancelled" && appt.status !== "completed" && (
                              <button
                                type="button"
                                className="btn-ghost ag-btn-h44"
                                disabled={isBusy}
                                onClick={() => void runTransition(appt, "cancelled")}
                              >
                                <Ban size={15} />
                                <span>Cancelar horário</span>
                              </button>
                            )}
                          </div>
                        </div>
                      )}

                      {!isBlock && !consultorio && (
                        <div className="ag-detail-section">
                          <span className="eyebrow">Comunicação & Portal do Paciente</span>
                          <div className="ag-link-row">
                            {appt.whatsappConfirmUrl && (
                              <a
                                href={appt.whatsappConfirmUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="btn-secondary ag-btn-h44"
                              >
                                <MessageCircle size={15} />
                                <span>WhatsApp</span>
                              </a>
                            )}
                            {appt.pixPayload && (
                              <button
                                type="button"
                                className="btn-secondary ag-btn-h44"
                                onClick={() => void handleCopy("det_pix", appt.pixPayload)}
                              >
                                {copiedKey === "det_pix" ? <Check size={15} /> : <Copy size={15} />}
                                <span>{copiedKey === "det_pix" ? "Pix copiado" : "Copiar Pix"}</span>
                              </button>
                            )}
                            {appt.confirmUrl && (
                              <a
                                href={appt.confirmPath || appt.confirmUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="btn-ghost ag-btn-h44"
                              >
                                <ExternalLink size={15} />
                                <span>Portal confirmar</span>
                              </a>
                            )}
                            {appt.triageUrl && (
                              <a
                                href={appt.triagePath || appt.triageUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="btn-ghost ag-btn-h44"
                              >
                                <ExternalLink size={15} />
                                <span>Pré-triagem</span>
                              </a>
                            )}
                          </div>
                        </div>
                      )}

                      <div className="ag-detail-section">
                        <div className="ag-field-row-head">
                          <span className="eyebrow">Ajustar horário / reagendar</span>
                          <button
                            type="button"
                            className="ag-text-btn"
                            onClick={() => setEditingSlot((v) => !v)}
                          >
                            {editingSlot ? "Fechar edição" : "Alterar data ou hora"}
                          </button>
                        </div>

                        {editingSlot && (
                          <form className="ag-form" onSubmit={(e) => void handleSaveReschedule(e)}>
                            {formError && (
                              <div className="ag-form-alert" role="alert">
                                <TriangleExclamationPoint size={15} />
                                <span>{formError}</span>
                              </div>
                            )}
                            <div className="ag-field">
                              <label className="field-label" htmlFor="ag-edit-prof">
                                Profissional
                              </label>
                              <select
                                id="ag-edit-prof"
                                className="input"
                                value={editProfId}
                                onChange={(e) => setEditProfId(e.target.value)}
                              >
                                {professionals.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.name}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div className="ag-form-3col">
                              <div className="ag-field">
                                <label className="field-label" htmlFor="ag-edit-date">
                                  Data
                                </label>
                                <input
                                  id="ag-edit-date"
                                  type="date"
                                  className="input mono"
                                  value={editDate}
                                  onChange={(e) => setEditDate(e.target.value)}
                                  required
                                />
                              </div>
                              <div className="ag-field">
                                <label className="field-label" htmlFor="ag-edit-time">
                                  Hora
                                </label>
                                <input
                                  id="ag-edit-time"
                                  type="time"
                                  className="input mono"
                                  value={editTime}
                                  onChange={(e) => setEditTime(e.target.value)}
                                  required
                                />
                              </div>
                              <div className="ag-field">
                                <label className="field-label" htmlFor="ag-edit-dur">
                                  Duração
                                </label>
                                <input
                                  id="ag-edit-dur"
                                  type="number"
                                  min={10}
                                  max={480}
                                  className="input mono"
                                  value={editDuration}
                                  onChange={(e) => setEditDuration(Number(e.target.value))}
                                />
                              </div>
                            </div>
                            <div className="ag-field">
                              <label className="field-label" htmlFor="ag-edit-notes">
                                Observações
                              </label>
                              <textarea
                                id="ag-edit-notes"
                                rows={2}
                                className="input ag-textarea"
                                value={editNotes}
                                onChange={(e) => setEditNotes(e.target.value)}
                              />
                            </div>
                            <button
                              type="submit"
                              className="btn-primary ag-btn-h44"
                              disabled={editSaving}
                            >
                              {editSaving ? "Salvando..." : "Salvar alteração"}
                            </button>
                          </form>
                        )}
                      </div>

                      {isBlock && (
                        <div className="ag-drawer-foot">
                          <button
                            type="button"
                            className="btn-secondary ag-btn-h44 ag-btn-danger-outline"
                            disabled={isBusy}
                            onClick={() => void handleDeleteBlockOrAppt(appt)}
                          >
                            <Trash size={16} />
                            <span>Remover bloqueio</span>
                          </button>
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
            )}
          </aside>
        </div>
      )}
    </div>
  );
};
