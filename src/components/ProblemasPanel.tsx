import React, { useCallback, useEffect, useState } from "react";
import { Check, ChevronDown, ChevronRight, RotateCcwClock, Plus, RotateCcw } from "lucide-react";
import { api, type PatientProblem } from "../lib/api";
import "../styles/problemas.css";

const dataCurta = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit" }) : "");

const ACTION_LABEL: Record<PatientProblem["history"][number]["action"], string> = {
  aberto: "Aberto",
  resolvido: "Resolvido",
  reaberto: "Voltou",
  nota: "Anotação",
};

/**
 * Problemas do paciente: o que está pendente fica no alto; o que foi resolvido
 * desce com a data. Cada item guarda o histórico (abriu, resolveu, voltou).
 * Quem atende marca e desmarca; enfermagem só vê.
 */
export const ProblemasPanel: React.FC<{
  patientId: string;
  canEdit: boolean;
  /** Versão curta para a folha de rosto. */
  compact?: boolean;
  /** Muda quando uma evolução nova é registrada, para recarregar. */
  refreshKey?: number;
}> = ({ patientId, canEdit, compact = false, refreshKey = 0 }) => {
  const [items, setItems] = useState<PatientProblem[] | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [novo, setNovo] = useState("");
  const [nota, setNota] = useState("");

  const load = useCallback(() => {
    api.admin
      .problemas(patientId)
      .then((r) => {
        setItems(r.problems);
        setErr("");
      })
      .catch((e) => setErr(e instanceof Error ? e.message : "Não deu para carregar os problemas."));
  }, [patientId]);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  const run = async (key: string, fn: () => Promise<{ problems: PatientProblem[] }>) => {
    setBusy(key);
    try {
      const r = await fn();
      setItems(r.problems);
      setErr("");
      return true;
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Não deu para salvar.");
      return false;
    } finally {
      setBusy(null);
    }
  };

  const pend = (items || []).filter((p) => p.status === "pendente");
  const done = (items || []).filter((p) => p.status === "resolvido");

  const row = (p: PatientProblem) => {
    const isOpen = open === p.id;
    const resolved = p.status === "resolvido";
    return (
      <li key={p.id} className={`prb-item${resolved ? " is-done" : ""}`}>
        <div className="prb-row">
          <button type="button" className="prb-toggle" onClick={() => setOpen(isOpen ? null : p.id)} aria-expanded={isOpen} title="Ver histórico">
            {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
          <span className="prb-main">
            {p.cidCode && <span className="prb-code mono">{p.cidCode}</span>}
            <span className="prb-label">{p.label}</span>
            <span className="prb-meta">
              {resolved ? `resolvido em ${dataCurta(p.resolvedAt)}` : `desde ${dataCurta(p.openedAt)}`}
            </span>
          </span>
          {canEdit &&
            (resolved ? (
              <button type="button" className="prb-btn" disabled={busy === p.id} onClick={() => void run(p.id, () => api.admin.mudarProblema(patientId, p.id, { status: "pendente", note: "Voltou" }))}>
                <RotateCcw size={13} /> Voltou
              </button>
            ) : (
              <button type="button" className="prb-btn is-ok" disabled={busy === p.id} onClick={() => void run(p.id, () => api.admin.mudarProblema(patientId, p.id, { status: "resolvido" }))}>
                <Check size={13} /> Resolvido
              </button>
            ))}
        </div>
        {isOpen && (
          <div className="prb-hist">
            <ol>
              {[...p.history].reverse().map((h, i) => (
                <li key={i} className={`is-${h.action}`}>
                  <strong>{ACTION_LABEL[h.action] || h.action}</strong>
                  <span>
                    {dataCurta(h.at)}
                    {h.by ? ` · ${h.by}` : ""}
                  </span>
                  {h.note && <em>{h.note}</em>}
                </li>
              ))}
            </ol>
            {canEdit && (
              <form
                className="prb-note"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!nota.trim()) return;
                  if (await run(`n_${p.id}`, () => api.admin.mudarProblema(patientId, p.id, { note: nota.trim() }))) setNota("");
                }}
              >
                <input className="input" placeholder="Anotar como está (ex.: melhorou depois da raspagem)" value={nota} onChange={(e) => setNota(e.target.value)} />
                <button type="submit" className="btn btn-secondary btn-sm" disabled={!nota.trim() || busy === `n_${p.id}`}>
                  <RotateCcwClock size={13} /> Anotar
                </button>
              </form>
            )}
          </div>
        )}
      </li>
    );
  };

  return (
    <div className={`prb${compact ? " is-compact" : ""}`}>
      {err && <p className="prb-err">{err}</p>}
      {items === null ? (
        <p className="prb-empty">Carregando…</p>
      ) : (
        <>
          <div className="prb-head">
            <span className="prb-count is-pend">{pend.length} pendente{pend.length === 1 ? "" : "s"}</span>
            <span className="prb-count">{done.length} resolvido{done.length === 1 ? "" : "s"}</span>
          </div>
          {pend.length === 0 ? (
            <p className="prb-empty">Nenhum problema pendente.</p>
          ) : (
            <ul className="prb-list">{pend.map(row)}</ul>
          )}
          {canEdit && !compact && (
            <form
              className="prb-add"
              onSubmit={async (e) => {
                e.preventDefault();
                if (novo.trim().length < 2) return;
                if (await run("novo", () => api.admin.novoProblema(patientId, { label: novo.trim() }))) setNovo("");
              }}
            >
              <input className="input" placeholder="Novo problema (ex.: dor lombar, insônia)" value={novo} onChange={(e) => setNovo(e.target.value)} />
              <button type="submit" className="btn btn-secondary btn-sm" disabled={novo.trim().length < 2 || busy === "novo"}>
                <Plus size={13} /> Adicionar
              </button>
            </form>
          )}
          {done.length > 0 && (
            <div className="prb-done">
              <button type="button" className="prb-done-toggle" onClick={() => setShowDone((v) => !v)} aria-expanded={showDone}>
                {showDone ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Resolvidos ({done.length})
              </button>
              {showDone && <ul className="prb-list">{done.map(row)}</ul>}
            </div>
          )}
        </>
      )}
    </div>
  );
};
