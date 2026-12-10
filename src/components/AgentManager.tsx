import React, { useState } from "react";
import { CircleExclamationPoint, Bot, Plus, Save, Trash, X } from "lucide-react";
import { api, ApiError, type WaAgent, type WaTeam } from "../lib/api";
import { navigate } from "../lib/router";
import "../styles/setores.css";
import "../styles/equipes.css";

type Draft = { id?: string; name: string; instructions: string; departmentId: string; active: boolean };

/** Instruções de partida conforme o setor. A clínica edita à vontade. */
function suggestInstructions(sectorName: string): string {
  const n = sectorName.toLowerCase();
  if (!sectorName) {
    return "Você faz o primeiro contato. Descubra o que a pessoa precisa e, se for assunto de um setor, encaminhe. Para marcar consulta, mande o link de agendamento.";
  }
  if (/financ|cobran|pagament|caixa/.test(n)) {
    return "Ajude com pagamento: valores dos serviços, Pix e sinal. Não prometa desconto nem parcelamento: isso é com a equipe.";
  }
  if (/agend|marca/.test(n)) {
    return "Ajude a marcar consulta: explique os serviços e mande o link de agendamento. Remarcação e cancelamento passam para a equipe.";
  }
  if (/p[oó]s|retorno|relacion/.test(n)) {
    return "Acompanhe quem já foi atendido: pergunte como a pessoa está e lembre do retorno. Qualquer queixa de saúde passa para a equipe.";
  }
  return "Responda dúvidas deste setor com os dados da clínica. O que não souber, passe para a equipe.";
}

/**
 * Agentes de IA do WhatsApp: cada um com nome, instruções e setor.
 * O agente entra na distribuição como se fosse um atendente.
 */
export const AgentManager: React.FC<{
  team: WaTeam;
  onTeam: (t: WaTeam) => void;
  onNotice: (tone: "ok" | "err", text: string) => void;
  aiReady?: { configured: boolean; autoReply: boolean } | null;
}> = ({ team, onTeam, onNotice, aiReady }) => {
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const agents = team.agents || [];
  const can = team.canManage;
  const depName = (id: string | null) => (id ? team.departments.find((d) => d.id === id)?.name || "Setor" : "Triagem (sem setor)");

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

  // Dois agentes ligados no mesmo setor: só o primeiro atende.
  const clash =
    draft &&
    draft.active &&
    agents.find((a) => a.active && a.id !== draft.id && (a.departmentId || "") === draft.departmentId);

  const startNew = () => {
    const free = [null, ...team.departments.map((d) => d.id)].find((dep) => !agents.some((a) => a.active && a.departmentId === dep));
    const dep = free === undefined ? "" : free || "";
    setDraft({ name: "", instructions: suggestInstructions(dep ? depName(dep) : ""), departmentId: dep, active: true });
  };

  return (
    <div className="sm">
      <p className="sm-rule">
        <Bot size={14} aria-hidden="true" />
        <span>
          O agente atende primeiro as conversas do setor dele. Quando não sabe, é assunto de saúde ou a pessoa pede, ele <strong>passa para a
          equipe</strong>. Se alguém assume ou responde, ele sai. O agente da <strong>triagem</strong> pega quem chega sem setor e encaminha.
        </span>
      </p>

      {aiReady && (!aiReady.configured || !aiReady.autoReply) && (
        <p className="sm-warn">
          <CircleExclamationPoint size={14} aria-hidden="true" />
          <span>
            {!aiReady.configured ? "A IA ainda não está conectada." : "A resposta automática está desligada."} Os agentes só respondem com ela
            ligada.{" "}
            <button type="button" className="sm-link" onClick={() => navigate("/admin/configuracoes#whatsapp")}>
              Ajustar em Configurações
            </button>
          </span>
        </p>
      )}

      {agents.length === 0 && !draft && <p className="field-hint">Nenhum agente ainda.</p>}

      <ul className="tm-list">
        {agents.map((a: WaAgent) =>
          draft?.id === a.id ? null : (
            <li key={a.id} className={`tm-row ${a.active ? "" : "sm-off"}`}>
              <span className="wa-mini-avatar tm-avatar sm-bot" aria-hidden="true">
                <Bot size={15} />
              </span>
              <span className="tm-who">
                <strong>
                  {a.name} {!a.active && <span className="sm-tag">desligado</span>}
                </strong>
                <span>{depName(a.departmentId)}</span>
              </span>
              {can && (
                <>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setDraft({ id: a.id, name: a.name, instructions: a.instructions, departmentId: a.departmentId || "", active: a.active })}
                  >
                    Editar
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    aria-label={`Excluir agente ${a.name}`}
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm(`Excluir o agente ${a.name}? As conversas dele voltam para a fila.`)) {
                        void act(() => api.whatsapp.deleteAgent(a.id), "Agente excluído.");
                      }
                    }}
                  >
                    <Trash size={15} />
                  </button>
                </>
              )}
            </li>
          ),
        )}
      </ul>

      {can && !draft && (
        <button type="button" className="btn btn-ghost btn-sm wa-add-kw" onClick={startNew}>
          <Plus size={15} /> Novo agente
        </button>
      )}

      {can && draft && (
        <form
          className="tm-add sm-form"
          onSubmit={async (e) => {
            e.preventDefault();
            const body = { name: draft.name, instructions: draft.instructions, departmentId: draft.departmentId || null, active: draft.active };
            const ok = await act(
              () => (draft.id ? api.whatsapp.updateAgent(draft.id, body) : api.whatsapp.createAgent(body)),
              draft.id ? "Agente salvo." : "Agente criado. Ele já atende as próximas conversas do setor.",
            );
            if (ok) setDraft(null);
          }}
        >
          <div className="sm-form-head">
            <strong>{draft.id ? "Editar agente" : "Novo agente"}</strong>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDraft(null)} aria-label="Cancelar">
              <X size={15} />
            </button>
          </div>
          <div className="at-two">
            <div>
              <label className="field-label" htmlFor="ag-name">Nome</label>
              <input
                id="ag-name"
                className="input"
                placeholder="Ex.: Sofia"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                maxLength={40}
                autoFocus
              />
            </div>
            <div>
              <label className="field-label" htmlFor="ag-dep">Setor</label>
              <select
                id="ag-dep"
                className="select"
                value={draft.departmentId}
                onChange={(e) => {
                  const dep = e.target.value;
                  // Instrução ainda é a sugestão de outro setor: troca junto.
                  const wasSuggestion = draft.instructions === suggestInstructions(draft.departmentId ? depName(draft.departmentId) : "");
                  setDraft({ ...draft, departmentId: dep, instructions: wasSuggestion ? suggestInstructions(dep ? depName(dep) : "") : draft.instructions });
                }}
              >
                <option value="">Triagem (conversas sem setor)</option>
                {team.departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <label className="field-label" htmlFor="ag-ins">Instruções</label>
          <textarea
            id="ag-ins"
            className="input"
            rows={4}
            maxLength={4000}
            value={draft.instructions}
            onChange={(e) => setDraft({ ...draft, instructions: e.target.value })}
          />
          <span className="field-hint">
            Ele já sabe os dados da clínica, os serviços e os preços. As regras de saúde valem sempre: nunca diagnostica, nunca indica remédio e
            manda ligar 192 em emergência.
          </span>
          <label className="wa-check">
            <input type="checkbox" checked={draft.active} onChange={(e) => setDraft({ ...draft, active: e.target.checked })} /> Ligado
          </label>
          {clash && (
            <p className="sm-warn">
              <CircleExclamationPoint size={14} aria-hidden="true" />
              <span>
                {clash.name} já atende {depName(clash.departmentId)}. Com dois ligados no mesmo setor, só o mais antigo pega as conversas.
              </span>
            </p>
          )}
          <div className="wa-config-actions">
            <button type="submit" className="btn btn-primary" disabled={busy || !draft.name.trim()}>
              <Save size={16} /> {draft.id ? "Salvar agente" : "Criar agente"}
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

export const AgentManagerModal: React.FC<{
  team: WaTeam;
  onTeam: (t: WaTeam) => void;
  onNotice: (tone: "ok" | "err", text: string) => void;
  aiReady?: { configured: boolean; autoReply: boolean } | null;
  onClose: () => void;
}> = ({ onClose, ...rest }) => {
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="at-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="at-modal is-wide" role="dialog" aria-modal="true" aria-label="Agentes de IA">
        <header className="at-modal-head">
          <div>
            <h2>Agentes de IA</h2>
            <p>Atendentes virtuais por setor, para a clínica responder mesmo sem ninguém na recepção.</p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Fechar">
            <X size={18} />
          </button>
        </header>
        <div className="at-modal-body">
          <AgentManager {...rest} />
        </div>
      </div>
    </div>
  );
};
