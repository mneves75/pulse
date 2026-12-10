import React, { useCallback, useEffect, useMemo, useState } from "react";
import { CircleExclamationPoint, Archive, Clock, Globe, LoaderCircle, Pencil, Plus, Save, Trash, X } from "lucide-react";
import { api, ApiError, formatCurrency, type AdminContextResponse } from "../lib/api";
import "../styles/equipes.css";
import "../styles/whatsapp.css";
import "../styles/servicos.css";

/** Serviço como o servidor devolve (/api/admin/studio/services). */
interface Servico {
  id: string;
  name: string;
  category: string;
  description: string;
  durationMin: number;
  priceCents: number;
  depositCents: number;
  returnCycleDays: number;
  featured: boolean;
  active: boolean;
}

interface Form {
  id?: string;
  name: string;
  category: string;
  description: string;
  durationMin: string;
  price: string;
  deposit: string;
  returnCycleDays: string;
  featured: boolean;
  active: boolean;
}

const CATEGORIES = ["Diagnóstico", "Prevenção", "Dentística", "Endodontia", "Periodontia", "Cirurgia", "Prótese", "Ortodontia", "Odontopediatria", "Estética", "Outro"];

const reais = (cents: number) => (cents / 100).toFixed(2).replace(".", ",");
const toCents = (v: string) => Math.max(0, Math.round((parseFloat(String(v).replace(/\./g, "").replace(",", ".")) || 0) * 100));


const empty = (): Form => ({
  name: "",
  category: "Diagnóstico",
  description: "",
  durationMin: "30",
  price: "",
  deposit: "0",
  returnCycleDays: "180",
  featured: true,
  active: true,
});

const fromService = (s: Servico): Form => ({
  id: s.id,
  name: s.name,
  category: s.category || "Diagnóstico",
  description: s.description || "",
  durationMin: String(s.durationMin),
  price: reais(s.priceCents),
  deposit: reais(s.depositCents),
  returnCycleDays: String(s.returnCycleDays),
  featured: s.featured,
  active: s.active,
});

const ServicoModal: React.FC<{
  initial: Form;
  onClose: () => void;
  onSaved: (msg: string) => void;
}> = ({ initial, onClose, onSaved }) => {
  const [f, setF] = useState<Form>(initial);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!f.name.trim()) return setErr("Dê um nome ao serviço.");
    const body = {
      name: f.name.trim(),
      category: f.category,
      description: f.description,
      durationMin: Number(f.durationMin) || 30,
      priceCents: toCents(f.price),
      depositCents: toCents(f.deposit),
      returnCycleDays: Number(f.returnCycleDays) || 180,
      featured: f.featured,
      active: f.active,
    };
    setBusy(true);
    try {
      if (f.id) await api.growth.updateService(f.id, body);
      else await api.growth.createService(body);
      onSaved(f.id ? "Serviço salvo." : "Serviço criado. Já dá para marcar na agenda.");
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : "Não foi possível salvar.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="at-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="at-modal is-wide" role="dialog" aria-modal="true" aria-label={f.id ? "Editar serviço" : "Novo serviço"}>
        <header className="at-modal-head">
          <div>
            <h2>{f.id ? "Editar serviço" : "Novo serviço"}</h2>
            <p>O que a clínica faz, quanto custa e quanto tempo ocupa na agenda.</p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Fechar">
            <X size={18} />
          </button>
        </header>
        <form className="at-modal-body" onSubmit={submit}>
          <label className="field-label" htmlFor="sv-name">Nome</label>
          <input id="sv-name" className="input" value={f.name} onChange={(e) => set("name", e.target.value)} maxLength={120} autoFocus />

          <div className="at-two">
            <div>
              <label className="field-label" htmlFor="sv-cat">Tipo</label>
              <select id="sv-cat" className="select" value={f.category} onChange={(e) => set("category", e.target.value)}>
                {[...new Set([...CATEGORIES, f.category])].map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="field-label" htmlFor="sv-dur">Duração (min)</label>
              <input id="sv-dur" className="input mono" inputMode="numeric" value={f.durationMin} onChange={(e) => set("durationMin", e.target.value.replace(/\D/g, ""))} />
            </div>
          </div>

          <div className="at-two">
            <div>
              <label className="field-label" htmlFor="sv-price">Preço particular (R$)</label>
              <input id="sv-price" className="input mono" inputMode="decimal" placeholder="0,00" value={f.price} onChange={(e) => set("price", e.target.value)} />
            </div>
            <div>
              <label className="field-label" htmlFor="sv-dep">Sinal no agendamento (R$)</label>
              <input id="sv-dep" className="input mono" inputMode="decimal" placeholder="0,00" value={f.deposit} onChange={(e) => set("deposit", e.target.value)} />
            </div>
          </div>

          <label className="field-label" htmlFor="sv-ret">Chamar de volta para retorno depois de (dias)</label>
          <input id="sv-ret" className="input mono" inputMode="numeric" value={f.returnCycleDays} onChange={(e) => set("returnCycleDays", e.target.value.replace(/\D/g, ""))} />

          <label className="field-label" htmlFor="sv-desc">Descrição no site</label>
          <textarea id="sv-desc" className="input" rows={2} maxLength={400} value={f.description} onChange={(e) => set("description", e.target.value)} />

          <div className="sv-checks">
            <label className="wa-check">
              <input type="checkbox" checked={f.featured} onChange={(e) => set("featured", e.target.checked)} /> Mostrar no site da clínica
            </label>
            <label className="wa-check">
              <input type="checkbox" checked={f.active} onChange={(e) => set("active", e.target.checked)} /> Ativo (aparece na agenda)
            </label>
          </div>

          {err && (
            <p className="sv-err" role="alert">
              <CircleExclamationPoint size={14} /> {err}
            </p>
          )}

          <footer className="at-modal-foot">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Cancelar
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              <Save size={16} /> {f.id ? "Salvar" : "Criar serviço"}
            </button>
          </footer>
        </form>
      </div>
    </div>
  );
};

/** Serviços e procedimentos da clínica: um lugar só. A agenda, o site e o prontuário leem daqui. */
export const AdminServicos: React.FC<{ context: AdminContextResponse }> = ({ context }) => {
  const [list, setList] = useState<Servico[] | null>(null);
  const [editing, setEditing] = useState<Form | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [showInactive, setShowInactive] = useState(false);

  const flash = useCallback((tone: "ok" | "err", text: string) => {
    setNotice({ tone, text });
    window.setTimeout(() => setNotice((n) => (n?.text === text ? null : n)), 4000);
  }, []);

  const load = useCallback(async () => {
    try {
      const res = (await api.growth.listServices()) as unknown as { services: Servico[] };
      setList(res.services);
    } catch (e) {
      flash("err", e instanceof ApiError ? e.message : "Não foi possível carregar os serviços.");
      setList([]);
    }
  }, [flash]);

  useEffect(() => {
    void load();
  }, [load, context.clinic?.id]);

  const active = useMemo(() => (list || []).filter((s) => s.active), [list]);
  const inactive = useMemo(() => (list || []).filter((s) => !s.active), [list]);

  async function remove(s: Servico) {
    if (!window.confirm(`Apagar "${s.name}"? Se já tiver consulta na agenda, ele só é desativado.`)) return;
    try {
      const res = (await api.growth.deleteService(s.id)) as { archived?: boolean };
      flash("ok", res.archived ? "Já tinha consulta com esse serviço: ele foi desativado e o histórico fica." : "Serviço apagado.");
      void load();
    } catch (e) {
      flash("err", e instanceof ApiError ? e.message : "Não foi possível apagar.");
    }
  }

  async function reactivate(s: Servico) {
    try {
      await api.growth.updateService(s.id, { active: true });
      flash("ok", "Serviço ativo de novo.");
      void load();
    } catch (e) {
      flash("err", e instanceof ApiError ? e.message : "Não deu certo.");
    }
  }

  const row = (s: Servico) => (
    <li key={s.id} className={`sv-row ${s.active ? "" : "is-off"}`}>
      <div className="sv-main">
        <strong>{s.name}</strong>
        <span className="sv-meta">
          <span className="sv-cat">{s.category}</span>
          <span>
            <Clock size={12} aria-hidden="true" /> {s.durationMin} min
          </span>
          {s.featured && s.active && (
            <span title="Aparece no site da clínica">
              <Globe size={12} aria-hidden="true" /> no site
            </span>
          )}
        </span>
      </div>
      <div className="sv-money">
        <strong className="mono">{formatCurrency(s.priceCents)}</strong>
        {s.depositCents > 0 && <span className="mono">sinal {formatCurrency(s.depositCents)}</span>}
      </div>
      <div className="sv-actions">
        {s.active ? (
          <>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(fromService(s))} aria-label={`Editar ${s.name}`}>
              <Pencil size={15} /> <span className="sv-hide-sm">Editar</span>
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void remove(s)} aria-label={`Apagar ${s.name}`}>
              <Trash size={15} />
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void reactivate(s)}>
            Reativar
          </button>
        )}
      </div>
    </li>
  );

  return (
    <div className="sv-page">
      <div className="page-head">
        <div>
          <span className="page-eyebrow">Gestão</span>
          <h1 className="page-title">Serviços</h1>
          <p className="page-sub">Consultas, exames e procedimentos da clínica. A agenda, o site e o prontuário usam esta lista.</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-primary" onClick={() => setEditing(empty())}>
            <Plus size={16} /> Novo serviço
          </button>
        </div>
      </div>

      {notice && (
        <div className={`wa-notice wa-notice-${notice.tone} wa-toast`} role={notice.tone === "err" ? "alert" : "status"}>
          {notice.text}
        </div>
      )}

      {list === null ? (
        <div className="panel">
          <p className="wa-wait">
            <LoaderCircle size={16} className="wa-spin" /> Carregando…
          </p>
        </div>
      ) : (
        <div className="panel sv-panel">
          {active.length === 0 ? (
            <div className="sv-empty">
              <p>Nenhum serviço ainda. Comece pela avaliação odontológica.</p>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setEditing(empty())}>
                <Plus size={15} /> Criar o primeiro
              </button>
            </div>
          ) : (
            <ul className="sv-list">{active.map(row)}</ul>
          )}
          {inactive.length > 0 && (
            <>
              <button type="button" className="btn btn-ghost btn-sm sv-toggle" onClick={() => setShowInactive((v) => !v)}>
                <Archive size={14} /> {showInactive ? "Esconder" : "Ver"} desativados ({inactive.length})
              </button>
              {showInactive && <ul className="sv-list">{inactive.map(row)}</ul>}
            </>
          )}
        </div>
      )}

      {editing && (
        <ServicoModal
          initial={editing}
          onClose={() => setEditing(null)}
          onSaved={(msg) => {
            setEditing(null);
            flash("ok", msg);
            void load();
          }}
        />
      )}
    </div>
  );
};
