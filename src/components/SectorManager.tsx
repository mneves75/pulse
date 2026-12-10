import React, { useState } from "react";
import { Eye, Lock, Plus, Save, Trash2, X } from "lucide-react";
import { api, ApiError, type WaDepartment, type WaTeam, type WaTeamMember } from "../lib/api";
import { sectorColor, sectorIcon, SECTOR_SUGGESTIONS } from "./SectorHub";
import "../styles/setores.css";
import "../styles/equipes.css";

const COLORS = ["menta", "azul", "coral", "sol", "mineral"] as const;

type Draft = { id?: string; name: string; color?: string; memberIds: string[] };

/** Quem atende WhatsApp: Recepção ou Gestão. Dentista e auxiliar não entram nas Conversas. */
export function chatMembers(team: WaTeam): WaTeamMember[] {
  return team.members.filter((m) => !m.accesses || m.accesses.includes("recepcao") || m.accesses.includes("gestao"));
}

const isGestao = (m: WaTeamMember) => Boolean(m.accesses?.includes("gestao"));

/** Uma linha que diz, em português, quem vê as conversas do setor. */
export function sectorAccessText(team: WaTeam, d: Pick<WaDepartment, "memberIds">): string {
  const names = team.members.filter((m) => d.memberIds.includes(m.id)).map((m) => m.name.split(" ")[0]);
  if (!names.length) return "Aberto: toda a recepção vê";
  return `Só ${names.join(", ")} e a gestão veem`;
}

/**
 * Setores do WhatsApp: criar, editar, apagar e escolher quem vê.
 * Usado em Configurações e direto na tela Conversas.
 */
export const SectorManager: React.FC<{
  team: WaTeam;
  onTeam: (t: WaTeam) => void;
  onNotice: (tone: "ok" | "err", text: string) => void;
  /** Abre já com o formulário de um setor novo. */
  startNew?: boolean;
}> = ({ team, onTeam, onNotice, startNew = false }) => {
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(startNew ? { name: "", memberIds: [] } : null);
  const can = team.canManage;
  const people = chatMembers(team);

  async function act(fn: () => Promise<WaTeam>, ok: string) {
    setBusy(true);
    try {
      onTeam(await fn());
      onNotice("ok", ok);
      return true;
    } catch (err) {
      onNotice("err", err instanceof ApiError ? err.message : "Não deu certo.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function createSuggested() {
    setBusy(true);
    try {
      let last: WaTeam | null = null;
      const have = new Set(team.departments.map((d) => d.name.toLowerCase()));
      for (const name of SECTOR_SUGGESTIONS) {
        if (!have.has(name.toLowerCase())) last = await api.whatsapp.createDepartment({ name, memberIds: [] });
      }
      if (last) onTeam(last);
      onNotice("ok", "Setores criados. Agora escolha quem atende cada um.");
    } catch (err) {
      onNotice("err", err instanceof ApiError ? err.message : "Não foi possível criar os setores.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sm">
      <p className="sm-rule">
        <Lock size={14} aria-hidden="true" />
        <span>
          Cada pessoa vê as conversas dos setores dela, as que estão com ela e as que ainda estão <strong>sem setor</strong>. A gestão vê
          tudo. Setor sem ninguém marcado fica aberto para toda a recepção.
        </span>
      </p>

      {team.departments.length === 0 && !draft && (
        <div className="sm-empty">
          <p>Nenhum setor ainda: toda a recepção vê todas as conversas.</p>
          {can && (
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void createSuggested()}>
              Criar {SECTOR_SUGGESTIONS.join(", ")}
            </button>
          )}
        </div>
      )}

      <ul className="tm-list">
        {team.departments.map((d) =>
          draft?.id === d.id ? null : (
            <li key={d.id} className="tm-row">
              <span className={`sx-banner-icon tm-sec sec-${sectorColor(d.color)}`} aria-hidden="true">
                {React.createElement(sectorIcon(d.name), { size: 16 })}
              </span>
              <span className="tm-who">
                <strong>{d.name}</strong>
                <span className={d.memberIds.length ? "sm-closed" : "sm-open"}>
                  {d.memberIds.length ? <Lock size={12} aria-hidden="true" /> : <Eye size={12} aria-hidden="true" />}{" "}
                  {sectorAccessText(team, d)}
                </span>
              </span>
              {can && (
                <>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setDraft({ id: d.id, name: d.name, color: sectorColor(d.color), memberIds: d.memberIds })}
                  >
                    Editar
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    aria-label={`Excluir setor ${d.name}`}
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm(`Excluir o setor ${d.name}? As conversas dele ficam sem setor e toda a recepção passa a ver.`)) {
                        void act(() => api.whatsapp.deleteDepartment(d.id), "Setor excluído.");
                      }
                    }}
                  >
                    <Trash2 size={15} />
                  </button>
                </>
              )}
            </li>
          ),
        )}
      </ul>

      {can && !draft && (
        <button type="button" className="btn btn-ghost btn-sm wa-add-kw" onClick={() => setDraft({ name: "", memberIds: [] })}>
          <Plus size={15} /> Novo setor
        </button>
      )}

      {can && draft && (
        <form
          className="tm-add sm-form"
          onSubmit={async (e) => {
            e.preventDefault();
            const body = { name: draft.name, color: draft.color, memberIds: draft.memberIds };
            const ok = await act(
              () => (draft.id ? api.whatsapp.updateDepartment(draft.id, body) : api.whatsapp.createDepartment(body)),
              draft.id ? "Setor salvo." : "Setor criado.",
            );
            if (ok) setDraft(null);
          }}
        >
          <div className="sm-form-head">
            <strong>{draft.id ? "Editar setor" : "Novo setor"}</strong>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDraft(null)} aria-label="Cancelar">
              <X size={15} />
            </button>
          </div>
          <input
            className="input"
            placeholder="Nome do setor (ex.: Financeiro)"
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            aria-label="Nome do setor"
            maxLength={60}
            autoFocus
          />
          <div className="tm-colors" role="radiogroup" aria-label="Cor do setor">
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={draft.color === c}
                aria-label={c}
                className={`tm-swatch sec-${c} ${draft.color === c ? "on" : ""}`}
                onClick={() => setDraft({ ...draft, color: c })}
              >
                {React.createElement(sectorIcon(draft.name || ""), { size: 15 })}
              </button>
            ))}
          </div>
          <span className="field-label">Quem vê e atende as conversas deste setor</span>
          <div className="tm-checks">
            {people.map((m) => (
              <label key={m.id} className="wa-check">
                <input
                  type="checkbox"
                  checked={draft.memberIds.includes(m.id)}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      memberIds: e.target.checked ? [...draft.memberIds, m.id] : draft.memberIds.filter((x) => x !== m.id),
                    })
                  }
                />
                {m.name}
                {isGestao(m) && <span className="sm-tag">gestão</span>}
              </label>
            ))}
          </div>
          <span className="field-hint">
            {draft.memberIds.length
              ? "Só quem está marcado vê essas conversas (e a gestão, que vê tudo)."
              : "Ninguém marcado: o setor fica aberto e toda a recepção vê."}
          </span>
          <div className="wa-config-actions">
            <button type="submit" className="btn btn-primary" disabled={busy || !draft.name.trim()}>
              <Save size={16} /> {draft.id ? "Salvar setor" : "Criar setor"}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setDraft(null)}>
              Cancelar
            </button>
          </div>
        </form>
      )}
    </div>
  );
};

/** Janela de setores aberta direto da tela Conversas. */
export const SectorManagerModal: React.FC<{
  team: WaTeam;
  onTeam: (t: WaTeam) => void;
  onNotice: (tone: "ok" | "err", text: string) => void;
  onClose: () => void;
  startNew?: boolean;
}> = ({ onClose, ...rest }) => {
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="at-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="at-modal is-wide" role="dialog" aria-modal="true" aria-label="Setores do WhatsApp">
        <header className="at-modal-head">
          <div>
            <h2>Setores do WhatsApp</h2>
            <p>Separe as conversas por assunto e escolha quem vê cada uma.</p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Fechar">
            <X size={18} />
          </button>
        </header>
        <div className="at-modal-body">
          <SectorManager {...rest} />
        </div>
      </div>
    </div>
  );
};
