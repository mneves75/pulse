import React from "react";
import {
  BadgeDollarSign,
  CalendarClock,
  ConciergeBell,
  Headset,
  HeartHandshake,
  Inbox,
  LayoutGrid,
  Settings2,
  Sparkles,
  Stethoscope,
  Syringe,
  Users,
  Wallet,
} from "lucide-react";
import type { WaConversation, WaDepartment, WaTeam, WaTeamMember } from "../lib/api";

/** "all" = central com todos os setores; "none" = conversas sem setor; senao, id do setor. */
export type SectorKey = "all" | "none" | string;

export const SECTOR_SUGGESTIONS = ["Recepção", "Agendamento", "Financeiro", "Pós-consulta"];

/** Espera que ja incomoda (amarelo) e que ja e problema (vermelho), em minutos. */
export const WAIT_WARN_MIN = 10;
export const WAIT_LATE_MIN = 30;

const ICONS: [RegExp, React.ComponentType<{ size?: number; strokeWidth?: number }>][] = [
  [/p[oó]s[- ]|relacionament|fideli|retorno/i, HeartHandshake],
  [/financ|caixa|cobran|pagament|faturament/i, Wallet],
  [/comerc|venda|or[cç]ament/i, BadgeDollarSign],
  [/agend|marca[cç]|hor[aá]rio/i, CalendarClock],
  [/recep|atendiment|balc/i, ConciergeBell],
  [/enferm|vacin|coleta|exame/i, Syringe],
  [/m[eé]dic|cl[ií]nic|consult|triag/i, Stethoscope],
  [/suporte|sac|ouvid/i, Headset],
];

export function sectorIcon(name: string) {
  return ICONS.find(([re]) => re.test(name))?.[1] || Users;
}

export function sectorColor(color: string | null | undefined): string {
  return ["menta", "azul", "coral", "sol", "mineral"].includes(String(color)) ? String(color) : "mineral";
}

export function minutesSince(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? Math.max(0, Math.floor((Date.now() - t) / 60_000)) : null;
}

export function esperaTexto(min: number | null): string {
  if (min === null) return "";
  if (min < 1) return "agora";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h${min % 60 ? String(min % 60).padStart(2, "0") : ""}`;
  return `${Math.floor(h / 24)}d`;
}

export function esperaTom(min: number | null): "" | "warn" | "late" {
  if (min === null) return "";
  if (min >= WAIT_LATE_MIN) return "late";
  if (min >= WAIT_WARN_MIN) return "warn";
  return "";
}

const iniciais = (nome: string) =>
  String(nome || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((p, i, a) => (i === 0 || i === a.length - 1 ? p[0] : ""))
    .join("")
    .toUpperCase()
    .slice(0, 2) || "?";

export interface SectorStats {
  waiting: WaConversation[]; // paciente esperando resposta (abertas)
  inService: number; // abertas com dono
  queue: number; // abertas sem dono
  resolvedToday: number;
  oldestWaitMin: number | null;
}

export function inSector(c: WaConversation, key: SectorKey): boolean {
  if (key === "all") return true;
  if (key === "none") return !c.departmentId;
  return c.departmentId === key;
}

export function sectorStats(conversations: WaConversation[], key: SectorKey): SectorStats {
  const today = new Date().toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
  const list = conversations.filter((c) => inSector(c, key));
  const open = list.filter((c) => c.status !== "resolved");
  const waiting = open
    .filter((c) => c.turn === "clinic")
    .sort((a, b) => String(a.waitingSince || a.lastMessageAt).localeCompare(String(b.waitingSince || b.lastMessageAt)));
  const oldest = waiting[0];
  return {
    waiting,
    inService: open.filter((c) => c.assignedUserId).length,
    queue: open.filter((c) => !c.assignedUserId).length,
    resolvedToday: list.filter(
      (c) => c.status === "resolved" && c.resolvedAt && new Date(c.resolvedAt).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }) === today,
    ).length,
    oldestWaitMin: oldest ? minutesSince(oldest.waitingSince || oldest.lastMessageAt) : null,
  };
}

function membersOf(team: WaTeam, dep: WaDepartment | null): WaTeamMember[] {
  if (!dep || !dep.memberIds.length) return team.members;
  return team.members.filter((m) => dep.memberIds.includes(m.id));
}

/** Rostos da equipe com bolinha de disponivel. */
export function TeamFaces({ members, max = 5 }: { members: WaTeamMember[]; max?: number }) {
  const shown = [...members].sort((a, b) => Number(b.available) - Number(a.available)).slice(0, max);
  const online = members.filter((m) => m.available).length;
  return (
    <span className="sx-faces" title={members.map((m) => `${m.name} (${m.available ? "disponível" : "ausente"})`).join("\n")}>
      <span className="sx-faces-stack">
        {shown.map((m) => (
          <span key={m.id} className={`sx-face ${m.available ? "on" : ""}`}>
            {iniciais(m.name)}
          </span>
        ))}
        {members.length > max && <span className="sx-face more">+{members.length - max}</span>}
      </span>
      <span className="sx-faces-label">
        {online} de {members.length} {members.length === 1 ? "online" : "online"}
      </span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Barra lateral de setores
// ---------------------------------------------------------------------------

export function SectorRail({
  team,
  conversations,
  value,
  onChange,
  onManage,
}: {
  team: WaTeam;
  conversations: WaConversation[];
  value: SectorKey;
  onChange: (key: SectorKey) => void;
  onManage?: () => void;
}) {
  const hasNone = conversations.some((c) => !c.departmentId && c.status !== "resolved");
  const item = (key: SectorKey, label: string, color: string, Icon: React.ComponentType<{ size?: number }>) => {
    const st = sectorStats(conversations, key);
    const tone = esperaTom(st.oldestWaitMin);
    return (
      <button
        key={key}
        type="button"
        className={`sx-rail-item sec-${color} ${value === key ? "is-active" : ""}`}
        onClick={() => onChange(key)}
        aria-pressed={value === key}
        title={`${label}${st.waiting.length ? ` · ${st.waiting.length} esperando` : ""}`}
      >
        <span className="sx-rail-icon">
          <Icon size={18} />
          {st.waiting.length > 0 && <span className={`sx-rail-badge ${tone}`}>{st.waiting.length}</span>}
        </span>
        <span className="sx-rail-label">{label}</span>
      </button>
    );
  };
  return (
    <nav className="sx-rail" aria-label="Setores">
      {item("all", "Central", "mineral", LayoutGrid)}
      <span className="sx-rail-sep" aria-hidden="true" />
      {team.departments.map((d) => item(d.id, d.name, sectorColor(d.color), sectorIcon(d.name)))}
      {(hasNone || team.departments.length === 0) && item("none", "Sem setor", "mineral", Inbox)}
      {team.canManage && onManage && (
        <button type="button" className="sx-rail-item sx-rail-manage" onClick={onManage} title="Setores e equipe">
          <span className="sx-rail-icon">
            <Settings2 size={17} />
          </span>
          <span className="sx-rail-label">Setores</span>
        </button>
      )}
    </nav>
  );
}

// ---------------------------------------------------------------------------
// Faixa de identidade do setor (topo da lista)
// ---------------------------------------------------------------------------

export function SectorBanner({ team, conversations, value }: { team: WaTeam; conversations: WaConversation[]; value: SectorKey }) {
  const dep = team.departments.find((d) => d.id === value) || null;
  const name = value === "all" ? "Todos os setores" : value === "none" ? "Sem setor" : dep?.name || "Setor";
  const color = dep ? sectorColor(dep.color) : "mineral";
  const Icon = value === "all" ? LayoutGrid : value === "none" ? Inbox : sectorIcon(name);
  const st = sectorStats(conversations, value);
  const tone = esperaTom(st.oldestWaitMin);
  return (
    <div className={`sx-banner sec-${color}`}>
      <span className="sx-banner-icon">
        <Icon size={18} />
      </span>
      <span className="sx-banner-body">
        <strong>{name}</strong>
        <span className="sx-banner-meta">
          {st.waiting.length ? (
            <span className={`sx-wait ${tone}`}>
              {st.waiting.length} esperando · maior espera {esperaTexto(st.oldestWaitMin)}
            </span>
          ) : (
            <span>Ninguém esperando resposta</span>
          )}
        </span>
      </span>
      {value !== "all" && <TeamFaces members={membersOf(team, dep)} max={3} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Central: todos os setores ao vivo
// ---------------------------------------------------------------------------

export function SectorCentral({
  team,
  conversations,
  meId,
  onEnter,
  onOpen,
  onCreateSuggested,
}: {
  team: WaTeam;
  conversations: WaConversation[];
  meId: string;
  onEnter: (key: SectorKey) => void;
  onOpen: (conversationId: string, key: SectorKey) => void;
  onCreateSuggested?: () => void;
}) {
  const sectors: { key: SectorKey; name: string; color: string; dep: WaDepartment | null }[] = team.departments.map((d) => ({
    key: d.id,
    name: d.name,
    color: sectorColor(d.color),
    dep: d,
  }));
  if (conversations.some((c) => !c.departmentId && c.status !== "resolved") || sectors.length === 0) {
    sectors.push({ key: "none", name: sectors.length ? "Sem setor" : "Atendimento geral", color: "mineral", dep: null });
  }
  const all = sectorStats(conversations, "all");
  const mine = conversations.filter((c) => c.status !== "resolved" && c.assignedUserId === meId && c.turn === "clinic").length;

  return (
    <div className="sx-central">
      <div className="sx-central-head">
        <div>
          <h2 className="sx-title">
            {all.waiting.length
              ? `${all.waiting.length} ${all.waiting.length === 1 ? "paciente esperando" : "pacientes esperando"} resposta`
              : "Tudo respondido"}
          </h2>
          <p className="sx-sub">
            {mine ? `${mine} ${mine === 1 ? "é" : "são"} com você · ` : ""}
            {all.inService} em atendimento · {all.queue} na fila · {all.resolvedToday} finalizadas hoje
          </p>
        </div>
        <TeamFaces members={team.members} max={6} />
      </div>

      <div className="sx-grid">
        {sectors.map((s) => {
          const st = sectorStats(conversations, s.key);
          const Icon = s.key === "none" ? Inbox : sectorIcon(s.name);
          const tone = esperaTom(st.oldestWaitMin);
          return (
            <article key={s.key} className={`sx-card sec-${s.color} ${tone ? `is-${tone}` : ""}`}>
              <button type="button" className="sx-card-head" onClick={() => onEnter(s.key)}>
                <span className="sx-card-icon">
                  <Icon size={20} />
                </span>
                <span className="sx-card-name">{s.name}</span>
                <span className="sx-card-enter">Entrar →</span>
              </button>

              <div className="sx-card-stats">
                <span className={`sx-stat ${st.waiting.length ? `hot ${tone}` : ""}`}>
                  <strong>{st.waiting.length}</strong> esperando
                </span>
                <span className="sx-stat">
                  <strong>{st.inService}</strong> em atendimento
                </span>
                <span className="sx-stat">
                  <strong>{st.queue}</strong> na fila
                </span>
              </div>

              <ul className="sx-card-list">
                {st.waiting.slice(0, 3).map((c) => {
                  const min = minutesSince(c.waitingSince || c.lastMessageAt);
                  return (
                    <li key={c.id}>
                      <button type="button" className="sx-wait-row" onClick={() => onOpen(c.id, s.key)}>
                        <span className="sx-wait-name">{c.patientName || c.name}</span>
                        <span className="sx-wait-preview">{c.lastPreview}</span>
                        <span className={`sx-wait ${esperaTom(min)}`}>{esperaTexto(min)}</span>
                      </button>
                    </li>
                  );
                })}
                {st.waiting.length === 0 && <li className="sx-card-calm">Ninguém esperando. 👌</li>}
                {st.waiting.length > 3 && (
                  <li>
                    <button type="button" className="sx-more" onClick={() => onEnter(s.key)}>
                      + {st.waiting.length - 3} esperando
                    </button>
                  </li>
                )}
              </ul>

              <div className="sx-card-foot">
                <TeamFaces members={membersOf(team, s.dep)} max={4} />
              </div>
            </article>
          );
        })}

        {team.departments.length === 0 && onCreateSuggested && (
          <article className="sx-card sx-card-cta">
            <span className="sx-card-icon">
              <Sparkles size={20} />
            </span>
            <strong>Monte os setores da clínica</strong>
            <p>Cada setor vira um espaço próprio, com equipe, fila e cor. Dá para renomear depois.</p>
            <div className="sx-suggest">
              {SECTOR_SUGGESTIONS.map((n) => {
                const I = sectorIcon(n);
                return (
                  <span key={n} className="sx-suggest-chip">
                    <I size={13} /> {n}
                  </span>
                );
              })}
            </div>
            <button type="button" className="btn btn-primary btn-sm" onClick={onCreateSuggested}>
              <Sparkles size={15} /> Criar esses setores
            </button>
          </article>
        )}
      </div>
    </div>
  );
}
