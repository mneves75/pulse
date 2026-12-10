import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  CircleExclamationPoint,
  ArrowLeft,
  ArrowRightLeft,
  Bot,
  Check,
  CheckCheck,
  CircleCheck,
  ChevronDown,
  Copy,
  Eye,
  FileText,
  Hand,
  Inbox,
  LinkHorizontal,
  Lock,
  MessageCircle,
  Ellipsis,
  Plug,
  Plus,
  QrCode,
  RotateCcw,
  Search,
  Send,
  Smartphone,
  Sparkles,
  StickyNote,
  UserRound,
  Users,
  X,
  LayoutGrid,
} from "lucide-react";
import {
  api,
  ApiError,
  formatCurrency,
  type AdminContextResponse,
  type WaConversation,
  type WaMessage,
  type WaStatus,
  type WaTeam,
} from "../lib/api";
import { navigate } from "../lib/router";
import { accessesOf } from "../lib/spaces";
import { PatientDrawer360 } from "../components/PatientDrawer360";
import {
  SECTOR_SUGGESTIONS,
  SectorBanner,
  SectorCentral,
  SectorRail,
  esperaTexto,
  esperaTom,
  inSector,
  minutesSince,
  sectorColor,
  type SectorKey,
} from "../components/SectorHub";
import "../styles/whatsapp.css";
import "../styles/setores.css";
import { chatMembers, SectorManagerModal } from "../components/SectorManager";
import { AgentManagerModal } from "../components/AgentManager";
import { TestarAtendimento } from "../components/TestarAtendimento";
import "../styles/configuracoes.css";

const LIST_POLL_MS = 5000;
const MESSAGES_POLL_MS = 4000;

type View = "mine" | "queue" | "open" | "resolved";

interface PatientOption {
  id: string;
  name: string;
  phone: string;
}

export function formatPhoneBr(digits: string): string {
  const d = String(digits || "").replace(/\D/g, "");
  if (d.startsWith("55") && (d.length === 12 || d.length === 13)) {
    const ddd = d.slice(2, 4);
    const rest = d.slice(4);
    return rest.length === 9
      ? `+55 (${ddd}) ${rest.slice(0, 5)}-${rest.slice(5)}`
      : `+55 (${ddd}) ${rest.slice(0, 4)}-${rest.slice(4)}`;
  }
  return d ? `+${d}` : "";
}

function horaCurta(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
}

function diaChave(iso: string): string {
  return new Date(iso).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
}

function rotuloDia(iso: string): string {
  const chave = diaChave(iso);
  const hoje = diaChave(new Date().toISOString());
  const ontem = diaChave(new Date(Date.now() - 86_400_000).toISOString());
  if (chave === hoje) return "Hoje";
  if (chave === ontem) return "Ontem";
  return chave;
}

function quandoNaLista(iso: string | null): string {
  if (!iso) return "";
  return rotuloDia(iso) === "Hoje" ? horaCurta(iso) : rotuloDia(iso).replace(/\/\d{4}$/, "");
}

function iniciais(nome: string): string {
  const partes = String(nome || "").trim().split(/\s+/).filter(Boolean);
  return ((partes[0]?.[0] || "") + (partes.length > 1 ? partes[partes.length - 1][0] : "")).toUpperCase() || "?";
}

const primeiroNome = (n: string | null | undefined) => String(n || "").trim().split(/\s+/)[0] || "";

/** *negrito*, _itálico_ e ~riscado~ do WhatsApp, sem HTML injetado. */
function TextoWhatsapp({ texto }: { texto: string }) {
  const partes = useMemo(() => {
    const out: React.ReactNode[] = [];
    const re = /(\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~)/g;
    let last = 0;
    let m: RegExpExecArray | null;
    let i = 0;
    while ((m = re.exec(texto))) {
      if (m.index > last) out.push(texto.slice(last, m.index));
      const inner = m[0].slice(1, -1);
      const k = `f${i++}`;
      if (m[0][0] === "*") out.push(<strong key={k}>{inner}</strong>);
      else if (m[0][0] === "_") out.push(<em key={k}>{inner}</em>);
      else out.push(<s key={k}>{inner}</s>);
      last = m.index + m[0].length;
    }
    if (last < texto.length) out.push(texto.slice(last));
    return out;
  }, [texto]);
  return <span className="wa-texto">{partes}</span>;
}

/** Menu suspenso simples: fecha com Esc e clique fora. */
function Popover({
  label,
  className = "",
  buttonClass = "btn btn-secondary btn-sm",
  ariaLabel,
  align = "right",
  children,
}: {
  label: React.ReactNode;
  className?: string;
  buttonClass?: string;
  ariaLabel?: string;
  align?: "left" | "right";
  children: (close: () => void) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div className={`wa-pop ${className}`} ref={ref}>
      <button type="button" className={buttonClass} aria-haspopup="menu" aria-expanded={open} aria-label={ariaLabel} onClick={() => setOpen((v) => !v)}>
        {label}
      </button>
      {open && (
        <div className={`wa-pop-panel wa-pop-${align}`} role="menu">
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export const AdminConversas: React.FC<{ context: AdminContextResponse }> = ({ context }) => {
  // Configurações (WhatsApp, equipe) são da gestão: a recepção não vê esses atalhos.
  const isGestao = accessesOf(context.clinics, context.clinic?.id).includes("gestao");
  const clinicId = context.clinic?.id;
  const [status, setStatus] = useState<WaStatus | null>(null);
  const [team, setTeam] = useState<WaTeam | null>(null);
  const [conversations, setConversations] = useState<WaConversation[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [q, setQ] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get("c");
  });
  const [view, setView] = useState<View>("open");
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [onlyAttention, setOnlyAttention] = useState(false);
  const [sector, setSector] = useState<SectorKey>("all");
  // Relogio para o "esperando ha X min" andar sozinho.
  const [, setTick] = useState(0);
  useEffect(() => {
    const iv = window.setInterval(() => setTick((t) => t + 1), 30_000);
    return () => window.clearInterval(iv);
  }, []);
  const [aiInfo, setAiInfo] = useState<{ configured: boolean; autoReply: boolean } | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [messages, setMessages] = useState<WaMessage[]>([]);
  const [viewers, setViewers] = useState<{ id: string; name: string }[]>([]);
  const [text, setText] = useState("");
  const [mode, setMode] = useState<"reply" | "note">("reply");
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [newPhone, setNewPhone] = useState("");
  const [newName, setNewName] = useState("");
  const [newPatientId, setNewPatientId] = useState("");
  const [patients, setPatients] = useState<PatientOption[] | null>(null);
  const [showPix, setShowPix] = useState(false);
  const [pixValue, setPixValue] = useState("");
  const [pixDesc, setPixDesc] = useState("Sinal da consulta");
  const [showLink, setShowLink] = useState(false);
  const [fichaId, setFichaId] = useState<string | null>(null);
  const [showSectors, setShowSectors] = useState(false);
  const [showAgents, setShowAgents] = useState(false);
  const [showTeste, setShowTeste] = useState(false);

  const pageRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const stickToBottom = useRef(true);
  const listBusy = useRef(false);
  const msgBusy = useRef(false);
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selectedId;

  const selected = conversations.find((c) => c.id === selectedId) || null;
  const meId = team?.me.id || "";
  const multi = (team?.members.length || 0) > 1;
  // Barra de setores: só os setores que esta pessoa enxerga (a gestão vê todos).
  // Para transferir, a lista completa continua valendo.
  const railTeam = useMemo<WaTeam | null>(() => {
    if (!team || team.seesAll || !team.visibleDepartmentIds) return team;
    const ok = new Set(team.visibleDepartmentIds);
    return { ...team, departments: team.departments.filter((d) => ok.has(d.id)) };
  }, [team]);

  // A tela ocupa exatamente a altura que sobra: lista e conversa rolam por dentro.
  useLayoutEffect(() => {
    const el = pageRef.current;
    if (!el) return;
    const fit = () => {
      const top = el.getBoundingClientRect().top + window.scrollY;
      el.style.setProperty("--wa-top", `${Math.max(0, Math.round(top))}px`);
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);

  const flash = useCallback((tone: "ok" | "err", msg: string) => {
    setNotice({ tone, text: msg });
    window.setTimeout(() => setNotice((n) => (n?.text === msg ? null : n)), 4500);
  }, []);

  const upsertConv = useCallback((conv: WaConversation) => {
    setConversations((prev) => {
      const has = prev.some((c) => c.id === conv.id);
      return has ? prev.map((c) => (c.id === conv.id ? { ...c, ...conv } : c)) : [conv, ...prev];
    });
  }, []);

  const loadList = useCallback(async () => {
    if (listBusy.current) return;
    listBusy.current = true;
    try {
      const res = await api.whatsapp.listConversations(q.trim() || undefined);
      setConversations(res.conversations);
    } catch {
      // silencioso no polling
    } finally {
      listBusy.current = false;
      setLoadingList(false);
    }
  }, [q]);

  const loadTeam = useCallback(async () => {
    try {
      setTeam(await api.whatsapp.getTeam());
    } catch {
      setTeam(null);
    }
  }, []);

  const loadMessages = useCallback(
    async (id: string) => {
      if (msgBusy.current) return;
      msgBusy.current = true;
      try {
        const res = await api.whatsapp.listMessages(id);
        if (selectedRef.current === id) {
          setMessages(res.messages);
          setViewers(res.viewers || []);
          if (res.conversation) upsertConv(res.conversation);
        }
      } catch {
        // silencioso no polling
      } finally {
        msgBusy.current = false;
      }
    },
    [upsertConv],
  );

  // Troca de clinica: zera tudo.
  useEffect(() => {
    setMessages([]);
    setConversations([]);
    setPatients(null);
    setLoadingList(true);
    api.whatsapp.status().then(setStatus).catch(() => setStatus(null));
    api.whatsapp
      .getAi()
      .then((r) => setAiInfo({ configured: r.provider.configured, autoReply: r.settings.autoReply }))
      .catch(() => setAiInfo(null));
    void loadTeam();
  }, [clinicId, loadTeam]);

  const firstClinic = useRef(clinicId);
  useEffect(() => {
    if (firstClinic.current !== clinicId) {
      firstClinic.current = clinicId;
      setSelectedId(null);
    }
  }, [clinicId]);

  // Com equipe, cada um comeca nas proprias conversas.
  const viewInit = useRef(false);
  useEffect(() => {
    if (!viewInit.current && team) {
      viewInit.current = true;
      if (team.members.length > 1) setView("mine");
    }
  }, [team]);

  useEffect(() => {
    const t = window.setTimeout(() => void loadList(), q ? 250 : 0);
    const iv = window.setInterval(() => {
      if (!document.hidden) void loadList();
    }, LIST_POLL_MS);
    return () => {
      window.clearTimeout(t);
      window.clearInterval(iv);
    };
  }, [loadList, clinicId]);

  useEffect(() => {
    if (!selectedId) return;
    stickToBottom.current = true;
    setMessages([]);
    setViewers([]);
    void loadMessages(selectedId);
    const iv = window.setInterval(() => {
      if (!document.hidden) void loadMessages(selectedId);
    }, MESSAGES_POLL_MS);
    return () => window.clearInterval(iv);
  }, [selectedId, loadMessages]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const ensurePatients = useCallback(async () => {
    if (patients) return;
    try {
      const res = (await api.admin.listPatients({ limit: 1000 })) as { patients?: PatientOption[] };
      setPatients(
        (res.patients || [])
          .map((p) => ({ id: p.id, name: p.name, phone: p.phone }))
          .sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
      );
    } catch {
      setPatients([]);
    }
  }, [patients]);

  async function handleSend(e?: React.FormEvent) {
    e?.preventDefault();
    if (!selectedId || !text.trim() || sending) return;
    const body = text;
    setSending(true);
    setText("");
    stickToBottom.current = true;
    try {
      if (mode === "note") {
        const res = await api.whatsapp.addNote(selectedId, body);
        setMessages((prev) => [...prev, res.message]);
        setMode("reply");
      } else {
        const res = await api.whatsapp.sendMessage(selectedId, body);
        setMessages((prev) => [...prev, res.message]);
        if (res.message.status === "failed") flash("err", res.message.error || "Mensagem não enviada.");
      }
      void loadList();
      void loadMessages(selectedId);
    } catch (err) {
      setText(body);
      flash("err", err instanceof ApiError ? err.message : "Não foi possível enviar.");
    } finally {
      setSending(false);
    }
  }

  async function run(action: () => Promise<{ conversation: WaConversation; visible?: boolean }>, ok: string) {
    try {
      const res = await action();
      void loadTeam();
      if (res.visible === false) {
        // Foi para um setor que não é o seu: some da sua lista.
        setConversations((prev) => prev.filter((c) => c.id !== res.conversation.id));
        if (selectedId === res.conversation.id) setSelectedId(null);
        flash("ok", `${ok} Ela sai da sua lista, porque esse setor não é o seu.`);
        return;
      }
      upsertConv(res.conversation);
      if (selectedId) void loadMessages(selectedId);
      flash("ok", ok);
    } catch (err) {
      flash("err", err instanceof ApiError ? err.message : "Não deu certo.");
    }
  }

  async function handleDraft() {
    if (!selectedId || drafting) return;
    setDrafting(true);
    try {
      const res = await api.whatsapp.aiDraft(selectedId);
      setMode("reply");
      setText(res.text);
      inputRef.current?.focus();
      if (res.handoff) flash("err", "A IA acha que esse caso é para a equipe. Revise antes de enviar.");
    } catch (err) {
      flash("err", err instanceof ApiError ? err.message : "A IA não respondeu.");
    } finally {
      setDrafting(false);
    }
  }

  async function handleRetry(m: WaMessage) {
    if (!selectedId) return;
    try {
      const res = await api.whatsapp.sendMessage(selectedId, m.body);
      setMessages((prev) => [...prev, res.message]);
      if (res.message.status === "failed") flash("err", res.message.error || "Ainda não foi.");
    } catch (err) {
      flash("err", err instanceof ApiError ? err.message : "Não foi possível reenviar.");
    }
  }

  async function handlePix(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedId) return;
    const cents = Math.round(Number(pixValue.replace(/\./g, "").replace(",", ".")) * 100);
    if (!cents || cents < 100) {
      flash("err", "Informe um valor a partir de R$ 1,00.");
      return;
    }
    try {
      const res = await api.whatsapp.sendPix(selectedId, cents, pixDesc.trim() || "Pagamento");
      setMessages((prev) => [...prev, res.message]);
      setShowPix(false);
      setPixValue("");
      flash(
        res.message.status === "failed" ? "err" : "ok",
        res.message.status === "failed" ? res.message.error || "Pix gerado, mas não enviado." : "Pix enviado na conversa.",
      );
    } catch (err) {
      flash("err", err instanceof ApiError ? err.message : "Não foi possível gerar o Pix.");
    }
  }

  async function handleStart(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await api.whatsapp.startConversation(newPatientId ? { patientId: newPatientId } : { phone: newPhone, name: newName });
      setShowNew(false);
      setNewPhone("");
      setNewName("");
      setNewPatientId("");
      upsertConv(res.conversation);
      setView("open");
      setSelectedId(res.conversation.id);
    } catch (err) {
      flash("err", err instanceof ApiError ? err.message : "Não foi possível abrir a conversa.");
    }
  }

  async function handleLink(patientId: string | null) {
    if (!selectedId) return;
    try {
      await api.whatsapp.linkPatient(selectedId, patientId);
      setShowLink(false);
      void loadList();
      flash("ok", patientId ? "Conversa vinculada à ficha." : "Vínculo removido.");
    } catch (err) {
      flash("err", err instanceof ApiError ? err.message : "Não foi possível vincular.");
    }
  }

  async function copyText(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      flash("ok", "Copiado.");
    } catch {
      flash("err", "Não foi possível copiar.");
    }
  }

  async function createSuggestedSectors() {
    try {
      let last: WaTeam | null = null;
      for (const name of SECTOR_SUGGESTIONS) last = await api.whatsapp.createDepartment({ name, memberIds: [] });
      if (last) setTeam(last);
      flash("ok", "Setores criados. Agora escolha quem vê cada um.");
      setShowSectors(true);
    } catch (err) {
      flash("err", err instanceof ApiError ? err.message : "Não foi possível criar os setores.");
    }
  }

  async function toggleAvailable() {
    if (!team) return;
    try {
      setTeam(await api.whatsapp.setAvailable(!team.me.available));
    } catch (err) {
      flash("err", err instanceof ApiError ? err.message : "Não foi possível mudar seu status.");
    }
  }

  // ---------------------------------------------------------------------------
  // Filtros
  // ---------------------------------------------------------------------------

  const attention = (c: WaConversation) => c.needsHuman || Boolean(c.aiError);
  const inThisSector = useMemo(() => conversations.filter((c) => inSector(c, sector)), [conversations, sector]);
  const counts = useMemo(() => {
    const open = inThisSector.filter((c) => c.status !== "resolved");
    return {
      mine: open.filter((c) => c.assignedUserId === meId).length,
      queue: open.filter((c) => !c.assignedUserId).length,
      open: open.length,
      resolved: inThisSector.length - open.length,
      unread: open.filter((c) => c.unreadCount > 0).length,
      attention: open.filter(attention).length,
      mineUnread: open.filter((c) => c.assignedUserId === meId && c.unreadCount > 0).length,
      queueUnread: open.filter((c) => !c.assignedUserId && c.unreadCount > 0).length,
    };
  }, [inThisSector, meId]);

  const visible = conversations.filter((c) => {
    const resolved = c.status === "resolved";
    if (view === "resolved") {
      if (!resolved) return false;
    } else {
      if (resolved) return false;
      if (view === "mine" && c.assignedUserId !== meId) return false;
      if (view === "queue" && c.assignedUserId) return false;
    }
    if (onlyUnread && c.unreadCount === 0) return false;
    if (onlyAttention && !attention(c)) return false;
    if (!inSector(c, sector)) return false;
    return true;
  });

  const connected = status?.status === "connected";
  const aiOnHere = Boolean(aiInfo?.configured && aiInfo.autoReply && selected && !selected.aiPausedUntil);
  const views: [View, string, number, number][] = multi
    ? [
        ["mine", "Minhas", counts.mine, counts.mineUnread],
        ["queue", "Fila", counts.queue, counts.queueUnread],
        ["open", "Todas", counts.open, 0],
        ["resolved", "Finalizadas", 0, 0],
      ]
    : [
        ["open", "Abertas", counts.open, 0],
        ["resolved", "Finalizadas", 0, 0],
      ];

  const assignLabel = selected?.assignedAgentId
    ? selected.assignedAgentName || "Agente"
    : selected?.assignedUserId
      ? selected.assignedUserId === meId
        ? "Com você"
        : primeiroNome(selected.assignedName)
      : "Na fila";

  return (
    <div className={`wa-page wa-conv-page ${selectedId ? "is-open" : ""}`} ref={pageRef}>
      <div className="wa-conv-head">
        <div className="wa-conv-title">
          <h1 className="page-title">Conversas</h1>
          {status && (
            <span className={`wa-conn ${connected ? "on" : "off"}`}>
              <span className="wa-conn-dot" aria-hidden="true" />
              {connected ? "WhatsApp conectado" : "WhatsApp desconectado"}
            </span>
          )}
        </div>
        <div className="wa-conv-actions">
          {team && (multi || team.settings.autoAssign === "balanced") && (
            <button
              type="button"
              className={`wa-avail ${team.me.available ? "on" : ""}`}
              onClick={() => void toggleAvailable()}
              aria-pressed={team.me.available}
              title={team.me.available ? "Você recebe conversas novas. Clique para ficar ausente." : "Você está ausente e não recebe conversas novas."}
            >
              <span className="wa-conn-dot" aria-hidden="true" />
              {team.me.available ? "Disponível" : "Ausente"}
            </button>
          )}
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowTeste(true)}>
            <Sparkles size={15} /> Testar atendimento
          </button>
          {isGestao && (
            <>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowSectors(true)} disabled={!team}>
                <LayoutGrid size={15} /> Setores
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowAgents(true)} disabled={!team}>
                <Bot size={15} /> Agentes
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => navigate("/admin/configuracoes#equipe")}>
                <Users size={15} /> Equipe
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => navigate("/admin/configuracoes#whatsapp")}>
                <Plug size={15} /> WhatsApp
              </button>
            </>
          )}
        </div>
      </div>

      {status && !connected && (
        <div className="wa-banner wa-banner-slim" role="status">
          <CircleExclamationPoint size={16} />
          <span>
            {status.provider === "baileys"
              ? "As mensagens ficam salvas aqui, mas só saem depois que você ler o QR."
              : status.lastError || "Conexão incompleta."}
          </span>
          {isGestao ? (
            <button type="button" className="btn btn-sm btn-primary" onClick={() => navigate("/admin/configuracoes#whatsapp")}>
              <QrCode size={14} /> Conectar
            </button>
          ) : (
            <span className="wa-banner-hint">Peça para a gestão conectar.</span>
          )}
        </div>
      )}

      {notice && (
        <div className={`wa-notice wa-notice-${notice.tone} wa-toast`} role={notice.tone === "err" ? "alert" : "status"}>
          {notice.text}
        </div>
      )}

      <div
        className={`wa-shell ${selectedId ? "wa-shell-open" : ""} ${team ? "has-rail" : ""} ${team && sector === "all" && !selectedId ? "show-central" : ""}`}
      >
        {railTeam && (
          <SectorRail
            team={railTeam}
            conversations={conversations}
            value={sector}
            onChange={(k) => {
              setSector(k);
              setSelectedId(null);
            }}
            onManage={isGestao ? () => setShowSectors(true) : undefined}
          />
        )}
        {/* ------------------------- LISTA ------------------------- */}
        <section className="wa-list" aria-label="Lista de conversas">
          {railTeam && <SectorBanner team={railTeam} conversations={conversations} value={sector} />}
          <div className="wa-list-head">
            <div className="wa-search">
              <Search size={16} aria-hidden="true" />
              <input
                className="input"
                type="search"
                placeholder="Buscar nome ou telefone"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                aria-label="Buscar conversas"
              />
            </div>
            <button
              type="button"
              className="btn btn-primary btn-sm wa-icon-btn"
              onClick={() => {
                setShowNew((v) => !v);
                void ensurePatients();
              }}
              aria-label="Nova conversa"
              title="Nova conversa"
            >
              {showNew ? <X size={16} /> : <Plus size={16} />}
            </button>
          </div>

          {showNew && (
            <form className="wa-new" onSubmit={handleStart}>
              <label className="field-label" htmlFor="wa-new-patient">Paciente da clínica</label>
              <select id="wa-new-patient" className="input" value={newPatientId} onChange={(e) => setNewPatientId(e.target.value)}>
                <option value="">— Número avulso —</option>
                {(patients || []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              {!newPatientId && (
                <>
                  <input className="input" placeholder="Nome" value={newName} onChange={(e) => setNewName(e.target.value)} />
                  <input
                    className="input"
                    placeholder="(11) 98888-7777"
                    inputMode="tel"
                    value={newPhone}
                    onChange={(e) => setNewPhone(e.target.value)}
                  />
                </>
              )}
              <button type="submit" className="btn btn-primary btn-sm">
                <MessageCircle size={15} /> Abrir conversa
              </button>
            </form>
          )}

          <div className="wa-views" role="tablist" aria-label="Caixas de conversa">
            {views.map(([id, label, count, unread]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={view === id}
                className={`wa-view ${view === id ? "is-active" : ""}`}
                onClick={() => setView(id)}
              >
                {label}
                {count > 0 && <span className={`wa-view-count ${unread ? "hot" : ""}`}>{count}</span>}
              </button>
            ))}
          </div>

          <div className="wa-chips">
            <button type="button" className={`wa-chip ${onlyUnread ? "on" : ""}`} aria-pressed={onlyUnread} onClick={() => setOnlyUnread((v) => !v)}>
              Não lidas{counts.unread ? ` · ${counts.unread}` : ""}
            </button>
            <button
              type="button"
              className={`wa-chip ${onlyAttention ? "on" : ""} ${counts.attention ? "alert" : ""}`}
              aria-pressed={onlyAttention}
              onClick={() => setOnlyAttention((v) => !v)}
            >
              <Hand size={12} /> Atenção{counts.attention ? ` · ${counts.attention}` : ""}
            </button>
          </div>

          <div className="wa-list-scroll">
            {loadingList && <p className="wa-list-empty">Carregando…</p>}
            {!loadingList && visible.length === 0 && (
              <div className="wa-list-empty">
                <Inbox size={22} strokeWidth={1.5} />
                <p>
                  {conversations.length === 0
                    ? q
                      ? "Nada encontrado."
                      : "Quando um paciente escrever no WhatsApp, a conversa aparece aqui."
                    : view === "mine"
                      ? "Nenhuma conversa com você agora."
                      : view === "queue"
                        ? "Fila vazia. 👌"
                        : "Nenhuma conversa neste filtro."}
                </p>
              </div>
            )}
            {visible.map((c) => {
              const who = c.patientName || c.name || formatPhoneBr(c.phone);
              return (
                <button
                  key={c.id}
                  type="button"
                  className={`wa-item ${c.id === selectedId ? "active" : ""} ${c.unreadCount ? "unread" : ""}`}
                  onClick={() => {
                    setSelectedId(c.id);
                    setShowPix(false);
                    setShowLink(false);
                    setMode("reply");
                  }}
                >
                  <span className="wa-avatar" aria-hidden="true">
                    {iniciais(who)}
                  </span>
                  <span className="wa-item-body">
                    <span className="wa-item-top">
                      <span className="wa-item-name">{who}</span>
                      {c.status !== "resolved" && c.turn === "clinic" ? (
                        <span
                          className={`wa-item-wait ${esperaTom(minutesSince(c.waitingSince || c.lastMessageAt))}`}
                          title="Esperando resposta da clínica"
                        >
                          {esperaTexto(minutesSince(c.waitingSince || c.lastMessageAt))}
                        </span>
                      ) : (
                        <span className="wa-item-time">{quandoNaLista(c.lastMessageAt || c.createdAt)}</span>
                      )}
                    </span>
                    <span className="wa-item-bottom">
                      <span className="wa-item-preview">{c.lastPreview || formatPhoneBr(c.phone)}</span>
                      {c.unreadCount > 0 && <span className="wa-unread">{c.unreadCount}</span>}
                    </span>
                    <span className="wa-item-tags">
                      {attention(c) && (
                        <span className="wa-tag wa-tag-alert">
                          <Hand size={11} /> {c.aiError ? "IA não respondeu" : "Atendente"}
                        </span>
                      )}
                      {c.assignedAgentId ? (
                        <span className="wa-tag wa-tag-agent" title="Agente de IA atendendo">
                          <Bot size={11} /> {c.assignedAgentName || "Agente"}
                        </span>
                      ) : multi && (
                        <span className={`wa-tag ${c.assignedUserId ? "" : "wa-tag-queue"}`}>
                          {c.assignedUserId ? (
                            <>
                              <span className="wa-mini-avatar" aria-hidden="true">
                                {iniciais(c.assignedName || "")}
                              </span>
                              {c.assignedUserId === meId ? "Você" : primeiroNome(c.assignedName)}
                            </>
                          ) : (
                            <>
                              <Inbox size={11} /> Fila
                            </>
                          )}
                        </span>
                      )}
                      {c.departmentName && sector === "all" && (
                        <span className={`wa-tag sx-tag sec-${sectorColor(c.departmentColor)}`}>{c.departmentName}</span>
                      )}
                      {c.patientId && (
                        <span className="wa-tag" title="Paciente com ficha">
                          <UserRound size={11} />
                        </span>
                      )}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* ------------------------- CONVERSA ------------------------- */}
        <section className="wa-thread" aria-label="Mensagens">
          {!selected ? (
            railTeam ? (
              <SectorCentral
                team={railTeam}
                conversations={conversations}
                meId={meId}
                onEnter={(k) => setSector(k)}
                onOpen={(id, k) => {
                  setSector(k);
                  setView("open");
                  setSelectedId(id);
                }}
                onCreateSuggested={railTeam.canManage ? () => void createSuggestedSectors() : undefined}
              />
            ) : (
              <div className="wa-thread-empty">
                <MessageCircle size={36} strokeWidth={1.5} />
                <p>Escolha uma conversa ao lado.</p>
              </div>
            )
          ) : (
            <>
              <header className="wa-thread-head">
                <button type="button" className="btn btn-ghost btn-sm wa-back" onClick={() => setSelectedId(null)} aria-label="Voltar para a lista">
                  <ArrowLeft size={18} />
                </button>
                <span className="wa-avatar" aria-hidden="true">
                  {iniciais(selected.patientName || selected.name)}
                </span>
                <div className="wa-thread-who">
                  <strong>{selected.patientName || selected.name || formatPhoneBr(selected.phone)}</strong>
                  <span className="wa-thread-sub">
                    {selected.departmentName && (
                      <span className={`sx-tag sec-${sectorColor(selected.departmentColor)}`}>{selected.departmentName}</span>
                    )}
                    {formatPhoneBr(selected.phone)}
                    {selected.status !== "resolved" && selected.turn === "clinic" && (
                      <span className={`sx-wait ${esperaTom(minutesSince(selected.waitingSince || selected.lastMessageAt))}`}>
                        esperando {esperaTexto(minutesSince(selected.waitingSince || selected.lastMessageAt))}
                      </span>
                    )}
                  </span>
                </div>

                <div className="wa-thread-actions">
                  {team && (
                    <Popover
                      ariaLabel="Responsável pela conversa"
                      buttonClass={`btn btn-secondary btn-sm wa-assign ${selected.assignedUserId || selected.assignedAgentId ? "" : "queue"}`}
                      label={
                        <>
                          {selected.assignedAgentId ? (
                            <Bot size={14} />
                          ) : selected.assignedUserId ? (
                            <span className="wa-mini-avatar" aria-hidden="true">
                              {iniciais(selected.assignedName || "")}
                            </span>
                          ) : (
                            <Inbox size={14} />
                          )}
                          <span className="wa-assign-label">{assignLabel}</span>
                          <ChevronDown size={14} />
                        </>
                      }
                    >
                      {(close) => (
                        <>
                          {selected.assignedUserId !== meId && (
                            <button
                              type="button"
                              role="menuitem"
                              className="wa-menu-item strong"
                              onClick={() => {
                                close();
                                void run(() => api.whatsapp.assign(selected.id, { userId: meId }), "Conversa com você.");
                              }}
                            >
                              <Hand size={15} /> Assumir
                            </button>
                          )}
                          {selected.assignedUserId && (
                            <button
                              type="button"
                              role="menuitem"
                              className="wa-menu-item"
                              onClick={() => {
                                close();
                                void run(() => api.whatsapp.assign(selected.id, { userId: null }), "Devolvida para a fila.");
                              }}
                            >
                              <Inbox size={15} /> Devolver para a fila
                            </button>
                          )}
                          {multi && <p className="wa-menu-title">Transferir para</p>}
                          {multi &&
                            chatMembers(team)
                              .filter((m) => m.id !== selected.assignedUserId && m.id !== meId)
                              .map((m) => (
                                <button
                                  key={m.id}
                                  type="button"
                                  role="menuitem"
                                  className="wa-menu-item"
                                  onClick={() => {
                                    close();
                                    void run(() => api.whatsapp.assign(selected.id, { userId: m.id }), `Transferida para ${primeiroNome(m.name)}.`);
                                  }}
                                >
                                  <span className="wa-mini-avatar" aria-hidden="true">
                                    {iniciais(m.name)}
                                  </span>
                                  <span className="wa-menu-grow">{m.name}</span>
                                  <span className={`wa-dot ${m.available ? "on" : ""}`} title={m.available ? "Disponível" : "Ausente"} />
                                  <span className="wa-menu-meta">{m.openCount}</span>
                                </button>
                              ))}
                          {(team.agents || []).some((a) => a.active) && <p className="wa-menu-title">Agente de IA</p>}
                          {(team.agents || [])
                            .filter((a) => a.active && a.id !== selected.assignedAgentId)
                            .map((a) => (
                              <button
                                key={a.id}
                                type="button"
                                role="menuitem"
                                className="wa-menu-item"
                                onClick={() => {
                                  close();
                                  void run(() => api.whatsapp.assign(selected.id, { agentId: a.id }), `${a.name} assumiu a conversa.`);
                                }}
                              >
                                <Bot size={15} /> <span className="wa-menu-grow">{a.name}</span>
                                <span className="wa-menu-meta">
                                  {a.departmentId ? team.departments.find((d) => d.id === a.departmentId)?.name || "" : "Triagem"}
                                </span>
                              </button>
                            ))}
                          {team.departments.length > 0 && <p className="wa-menu-title">Setor</p>}
                          {team.departments.map((d) => (
                            <button
                              key={d.id}
                              type="button"
                              role="menuitem"
                              className={`wa-menu-item ${selected.departmentId === d.id ? "current" : ""}`}
                              onClick={() => {
                                close();
                                void run(() => api.whatsapp.assign(selected.id, { departmentId: d.id }), `Enviada para ${d.name}.`);
                              }}
                            >
                              <ArrowRightLeft size={15} /> <span className="wa-menu-grow">{d.name}</span>
                              {selected.departmentId === d.id && <Check size={14} />}
                            </button>
                          ))}
                        </>
                      )}
                    </Popover>
                  )}

                  {selected.status === "resolved" ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => void run(() => api.whatsapp.reopen(selected.id), "Conversa reaberta.")}
                    >
                      <RotateCcw size={15} /> <span className="wa-hide-xs">Reabrir</span>
                    </button>
                  ) : (
                    <Popover
                      ariaLabel="Finalizar atendimento"
                      buttonClass="btn btn-primary btn-sm"
                      label={
                        <>
                          <CircleCheck size={15} /> <span className="wa-hide-xs">Finalizar</span>
                        </>
                      }
                    >
                      {(close) => (
                        <>
                          <p className="wa-menu-title">Finalizar atendimento</p>
                          <button
                            type="button"
                            role="menuitem"
                            className="wa-menu-item"
                            onClick={() => {
                              close();
                              void run(() => api.whatsapp.resolve(selected.id, false), "Atendimento finalizado.");
                            }}
                          >
                            <CircleCheck size={15} /> Só finalizar
                          </button>
                          {team?.settings.closingMessage?.trim() && (
                            <button
                              type="button"
                              role="menuitem"
                              className="wa-menu-item"
                              onClick={() => {
                                close();
                                void run(() => api.whatsapp.resolve(selected.id, true), "Finalizado e paciente avisado.");
                              }}
                            >
                              <Send size={15} /> Finalizar e enviar despedida
                            </button>
                          )}
                        </>
                      )}
                    </Popover>
                  )}

                  <Popover ariaLabel="Mais ações" buttonClass="btn btn-ghost btn-sm wa-more" label={<Ellipsis size={18} />}>
                    {(close) => (
                      <>
                        {selected.patientId && (
                          <button
                            type="button"
                            role="menuitem"
                            className="wa-menu-item"
                            onClick={() => {
                              close();
                              setFichaId(selected.patientId);
                            }}
                          >
                            <FileText size={15} /> Ficha do paciente
                          </button>
                        )}
                        <button
                          type="button"
                          role="menuitem"
                          className="wa-menu-item"
                          onClick={() => {
                            close();
                            setShowLink(true);
                            setShowPix(false);
                            void ensurePatients();
                          }}
                        >
                          <LinkHorizontal size={15} /> {selected.patientId ? "Trocar paciente vinculado" : "Vincular a um paciente"}
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="wa-menu-item"
                          onClick={() => {
                            close();
                            setShowPix(true);
                            setShowLink(false);
                          }}
                        >
                          <QrCode size={15} /> Cobrar com Pix
                        </button>
                        {aiInfo?.configured && aiInfo.autoReply && (
                          <button
                            type="button"
                            role="menuitem"
                            className="wa-menu-item"
                            onClick={() => {
                              close();
                              void run(() => api.whatsapp.setAiPaused(selected.id, aiOnHere), aiOnHere ? "IA pausada nesta conversa." : "IA de volta nesta conversa.");
                            }}
                          >
                            <Bot size={15} /> {aiOnHere ? "Pausar a IA aqui" : "Deixar a IA responder aqui"}
                          </button>
                        )}
                      </>
                    )}
                  </Popover>
                </div>
              </header>

              {viewers.length > 0 && (
                <div className="wa-strip wa-strip-viewers" role="status">
                  <Eye size={15} />
                  <span>
                    {viewers.map((v) => primeiroNome(v.name)).join(" e ")} {viewers.length > 1 ? "também estão" : "também está"} nesta conversa
                    {selected.assignedUserId && selected.assignedUserId !== meId ? `. Quem responde é ${primeiroNome(selected.assignedName)}.` : "."}
                  </span>
                </div>
              )}

              {selected.status === "resolved" && (
                <div className="wa-strip wa-strip-done" role="status">
                  <CircleCheck size={15} />
                  <span>Atendimento finalizado. Se o paciente escrever de novo, a conversa reabre sozinha.</span>
                </div>
              )}

              {selected.status !== "resolved" && attention(selected) && (
                <div className="wa-strip wa-strip-alert" role="status">
                  <Hand size={15} />
                  <span>
                    {selected.aiError
                      ? `A IA não conseguiu responder (${selected.aiError}). Nada foi enviado ao paciente: responda você.`
                      : "A IA passou esta conversa para a equipe e ficou pausada aqui."}
                  </span>
                  {selected.assignedUserId !== meId && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => void run(() => api.whatsapp.assign(selected.id, { userId: meId }), "Conversa com você.")}
                    >
                      Assumir
                    </button>
                  )}
                </div>
              )}

              {showLink && (
                <div className="wa-drawer">
                  <label className="field-label" htmlFor="wa-link-patient">Vincular à ficha do paciente</label>
                  <div className="wa-drawer-row">
                    <select
                      id="wa-link-patient"
                      className="input"
                      defaultValue={selected.patientId || ""}
                      onChange={(e) => void handleLink(e.target.value || null)}
                    >
                      <option value="">— Sem vínculo —</option>
                      {(patients || []).map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} · {formatPhoneBr(p.phone)}
                        </option>
                      ))}
                    </select>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowLink(false)} aria-label="Fechar">
                      <X size={16} />
                    </button>
                  </div>
                </div>
              )}

              {showPix && (
                <form className="wa-drawer" onSubmit={handlePix}>
                  <div className="wa-drawer-row">
                    <div className="field">
                      <label className="field-label" htmlFor="wa-pix-valor">Valor (R$)</label>
                      <input
                        id="wa-pix-valor"
                        className="input"
                        inputMode="decimal"
                        placeholder="150,00"
                        value={pixValue}
                        onChange={(e) => setPixValue(e.target.value)}
                      />
                    </div>
                    <div className="field wa-grow">
                      <label className="field-label" htmlFor="wa-pix-desc">Descrição</label>
                      <input id="wa-pix-desc" className="input" value={pixDesc} onChange={(e) => setPixDesc(e.target.value)} maxLength={60} />
                    </div>
                    <button type="submit" className="btn btn-primary">
                      <Send size={15} /> Enviar Pix
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowPix(false)} aria-label="Fechar">
                      <X size={16} />
                    </button>
                  </div>
                </form>
              )}

              <div
                className="wa-messages"
                ref={scrollRef}
                onScroll={(e) => {
                  const el = e.currentTarget;
                  stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
                }}
              >
                {messages.map((m, i) => {
                  const showDay = i === 0 || diaChave(messages[i - 1].createdAt) !== diaChave(m.createdAt);
                  const day = showDay ? <div className="wa-day">{rotuloDia(m.createdAt)}</div> : null;
                  if (m.direction === "event") {
                    return (
                      <React.Fragment key={m.id}>
                        {day}
                        <div className="wa-event">
                          {m.body} · {horaCurta(m.createdAt)}
                        </div>
                      </React.Fragment>
                    );
                  }
                  if (m.direction === "note") {
                    return (
                      <React.Fragment key={m.id}>
                        {day}
                        <div className="wa-note">
                          <span className="wa-note-head">
                            <Lock size={11} /> Nota interna · {primeiroNome(m.author)} · {horaCurta(m.createdAt)}
                          </span>
                          <TextoWhatsapp texto={m.body} />
                        </div>
                      </React.Fragment>
                    );
                  }
                  const out = m.direction === "out";
                  return (
                    <React.Fragment key={m.id}>
                      {day}
                      <div className={`wa-bubble-row ${out ? "out" : "in"}`}>
                        <div className={`wa-bubble ${out ? "out" : "in"} ${m.status === "failed" ? "failed" : ""} ${m.ai || m.rule ? "bot" : ""}`}>
                          {out && (m.author || m.fromPhone || m.ai || m.rule) && (
                            <span className={`wa-author ${m.ai || m.rule ? "wa-author-ai" : ""}`}>
                              {m.ai || m.rule ? (
                                <>
                                  <Bot size={11} /> {m.rule ? "Resposta automática" : m.agentName ? `${m.agentName} (IA)` : "IA"}
                                </>
                              ) : m.fromPhone ? (
                                <>
                                  <Smartphone size={11} /> Celular
                                </>
                              ) : (
                                primeiroNome(m.author)
                              )}
                            </span>
                          )}
                          {m.media?.kind === "image" && (
                            <a href={m.media.url} target="_blank" rel="noreferrer">
                              <img className="wa-img" src={m.media.url} alt={m.media.caption || "Imagem recebida"} loading="lazy" />
                            </a>
                          )}
                          {m.media?.kind === "audio" && <audio className="wa-audio" controls preload="none" src={m.media.url} />}
                          {m.media?.kind === "document" && (
                            <a className="wa-doc" href={m.media.url} download={m.media.fileName || true}>
                              <FileText size={16} /> {m.media.fileName || "Documento"}
                            </a>
                          )}
                          {m.pix ? (
                            <div className="wa-pix">
                              <span className="wa-pix-title">
                                {m.pix.description} · {formatCurrency(m.pix.amountCents)}
                              </span>
                              <code className="wa-pix-code">{m.pix.payload}</code>
                              <button type="button" className="btn btn-sm btn-secondary" onClick={() => void copyText(m.pix!.payload)}>
                                <Copy size={13} /> Copiar Pix
                              </button>
                            </div>
                          ) : (
                            (!m.media || m.media.kind !== "audio") && <TextoWhatsapp texto={m.body} />
                          )}
                          <span className="wa-foot">
                            {horaCurta(m.createdAt)}
                            {out && m.status === "sent" && <CheckCheck size={14} aria-label="Enviada" />}
                            {out && m.status === "failed" && (
                              <span className="wa-failed" title={m.error || "Não enviada"}>
                                <CircleExclamationPoint size={13} /> não enviada
                              </span>
                            )}
                          </span>
                          {out && m.status === "failed" && (
                            <span className="wa-failed-row">
                              <span>{m.error}</span>
                              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void handleRetry(m)}>
                                <RotateCcw size={13} /> Tentar de novo
                              </button>
                            </span>
                          )}
                        </div>
                      </div>
                    </React.Fragment>
                  );
                })}
              </div>

              <form className={`wa-composer ${mode === "note" ? "is-note" : ""}`} onSubmit={handleSend}>
                <div className="wa-composer-tabs" role="tablist" aria-label="Tipo de mensagem">
                  <button type="button" role="tab" aria-selected={mode === "reply"} className={mode === "reply" ? "is-active" : ""} onClick={() => setMode("reply")}>
                    <MessageCircle size={13} /> Responder
                  </button>
                  <button type="button" role="tab" aria-selected={mode === "note"} className={mode === "note" ? "is-active" : ""} onClick={() => setMode("note")}>
                    <StickyNote size={13} /> Nota interna
                  </button>
                  {mode === "reply" && multi && selected.assignedUserId && selected.assignedUserId !== meId && (
                    <span className="wa-composer-hint">Conversa com {primeiroNome(selected.assignedName)}</span>
                  )}
                </div>
                <div className="wa-composer-row">
                  {mode === "reply" && aiInfo?.configured && (
                    <button
                      type="button"
                      className="btn btn-ghost wa-draft"
                      onClick={() => void handleDraft()}
                      disabled={drafting}
                      aria-label="Sugerir resposta com IA"
                      title="Sugerir resposta com IA (você revisa antes de enviar)"
                    >
                      <Sparkles size={18} className={drafting ? "wa-pulse" : ""} />
                    </button>
                  )}
                  <textarea
                    ref={inputRef}
                    className="input wa-composer-input"
                    rows={1}
                    placeholder={
                      mode === "note"
                        ? "Só a equipe vê esta nota"
                        : connected
                          ? "Escreva uma mensagem"
                          : "Escreva (sai quando o WhatsApp conectar)"
                    }
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void handleSend();
                      }
                    }}
                    maxLength={4000}
                    aria-label={mode === "note" ? "Nota interna" : "Mensagem"}
                  />
                  <button
                    type="submit"
                    className="btn btn-primary wa-send"
                    disabled={!text.trim() || sending}
                    aria-label={mode === "note" ? "Salvar nota" : "Enviar"}
                  >
                    {sending ? <Check size={18} /> : mode === "note" ? <StickyNote size={18} /> : <Send size={18} />}
                  </button>
                </div>
              </form>
            </>
          )}
        </section>
      </div>

      <PatientDrawer360 patientId={fichaId} context={context} onClose={() => setFichaId(null)} onChanged={() => void loadList()} />

      {showAgents && team && (
        <AgentManagerModal
          team={team}
          aiReady={aiInfo}
          onTeam={(t) => {
            setTeam(t);
            void loadList();
          }}
          onNotice={flash}
          onClose={() => setShowAgents(false)}
        />
      )}

      {showTeste && (
        <TestarAtendimento
          aiLigada={Boolean(aiInfo?.configured)}
          onClose={() => setShowTeste(false)}
          onMudou={() => void loadList()}
          onAbrir={(id) => {
            setShowTeste(false);
            setSector("all");
            setView("open");
            setSelectedId(id);
            void loadList();
          }}
        />
      )}

      {showSectors && team && (
        <SectorManagerModal
          team={team}
          onTeam={(t) => {
            setTeam(t);
            void loadList();
          }}
          onNotice={flash}
          onClose={() => setShowSectors(false)}
        />
      )}
    </div>
  );
};
