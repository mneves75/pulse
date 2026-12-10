import React, { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, FileUp, FlaskConical, Inbox, MessageSquareText, Paperclip, Plus, Send } from "lucide-react";
import { api, type Exame } from "../lib/api";
import type { Access } from "../lib/spaces";

export const EXAME_STATUS_LABEL: Record<Exame["status"], string> = {
  pedido: "Pedido",
  chegou: "Chegou · aguardando avaliação",
  avaliado: "Avaliado",
  entregue: "Entregue",
};

export const EXAMES_COMUNS = [
  "Radiografia panorâmica",
  "Radiografia periapical",
  "Radiografia interproximal (bite-wing)",
  "Telerradiografia lateral",
  "Documentação ortodôntica",
  "Tomografia cone beam",
  "Escaneamento intraoral",
  "Hemograma completo",
  "Coagulograma",
  "Glicemia de jejum",
];

function fmt(iso: string | null) {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "short" });
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] || "");
    r.onerror = () => reject(new Error("Não deu para ler o arquivo."));
    r.readAsDataURL(file);
  });
}

/**
 * Exames de um paciente. O que aparece depende da equipe:
 * recepcao registra a chegada e entrega (ve so a situacao e o recado);
 * profissional pede, abre o arquivo e avalia deixando o recado para a recepcao.
 */
export const ExamesPanel: React.FC<{
  patientId: string;
  accesses: Access[];
  appointmentId?: string;
  onChanged?: () => void;
}> = ({ patientId, accesses, appointmentId, onChanged }) => {
  const isGestao = accesses.includes("gestao");
  const canRequest = isGestao || accesses.includes("profissional") || accesses.includes("enfermagem");
  const canEvaluate = isGestao || accesses.includes("profissional");
  const canDesk = isGestao || accesses.includes("recepcao");
  const clinical = canRequest;

  const [exams, setExams] = useState<Exame[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [custom, setCustom] = useState("");
  const [evalId, setEvalId] = useState<string | null>(null);
  const [evalForm, setEvalForm] = useState({ resultNote: "", recado: "", acao: "entregar" as "entregar" | "agendar_retorno" });
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploadFor, setUploadFor] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.fila.exames({ patientId });
      setExams(r.exams);
      setErr("");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Erro ao carregar exames.");
    } finally {
      setLoading(false);
    }
  }, [patientId]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setErr("");
    try {
      await fn();
      await load();
      onChanged?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Não deu certo.");
    } finally {
      setBusy(null);
    }
  };

  const pedir = () => {
    const names = [...picked, ...custom.split(/[,;\n]/).map((s) => s.trim())].filter(Boolean);
    if (!names.length) return;
    void run("pedir", async () => {
      await api.fila.pedirExames({ patientId, names, appointmentId });
      setPicked([]);
      setCustom("");
    });
  };

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    const id = uploadFor;
    e.target.value = "";
    if (!f || !id) return;
    if (f.size > 8 * 1024 * 1024) {
      setErr("Arquivo maior que 8 MB.");
      return;
    }
    await run(id, async () => {
      const dataBase64 = await fileToBase64(f);
      await api.fila.exameChegou(id, { name: f.name, mime: f.type, dataBase64 });
    });
  };

  const abrirArquivo = (id: string) => {
    window.open(api.fila.exameArquivoUrl(id), "_blank", "noopener");
  };

  const abertos = exams.filter((e) => e.status !== "entregue");
  const entregues = exams.filter((e) => e.status === "entregue");

  return (
    <div className="ex-panel">
      <input ref={fileRef} type="file" accept="application/pdf,image/jpeg,image/png" hidden onChange={onFile} />

      {canRequest && (
        <div className="ex-request">
          <div className="ex-request-head">
            <FlaskConical size={16} />
            <strong>Pedir exames</strong>
          </div>
          <div className="ex-chips">
            {EXAMES_COMUNS.map((n) => {
              const on = picked.includes(n);
              return (
                <button
                  key={n}
                  type="button"
                  className={`ex-chip${on ? " is-on" : ""}`}
                  aria-pressed={on}
                  onClick={() => setPicked((p) => (on ? p.filter((x) => x !== n) : [...p, n]))}
                >
                  {n}
                </button>
              );
            })}
          </div>
          <div className="ex-request-row">
            <input
              className="input"
              placeholder="Outro exame (separe por vírgula)"
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  pedir();
                }
              }}
            />
            <button type="button" className="btn btn-primary btn-sm" disabled={busy === "pedir" || (!picked.length && !custom.trim())} onClick={pedir}>
              <Plus size={14} /> Pedir {picked.length + (custom.trim() ? 1 : 0) || ""}
            </button>
          </div>
        </div>
      )}

      {!clinical && (
        <p className="ex-privacy">
          A recepção acompanha a situação de cada exame e o recado do profissional. O resultado fica no prontuário.
        </p>
      )}

      {clinical && exams.some((x) => x.isCritical && !x.acknowledgedAt) && (
        <div className="esp-alerts" style={{ marginBottom: 10 }}>
          {exams
            .filter((x) => x.isCritical && !x.acknowledgedAt)
            .map((x) => (
              <div key={x.id} className="esp-alert is-err">
                <div>
                  <strong>RESULTADO CRÍTICO PENDENTE DE CIÊNCIA (Read-Back): {x.name}</strong>
                  <div className="esp-card-sub">
                    {[x.resultValue && `${x.resultValue} ${x.unit || ""}`.trim(), x.refRange && `Ref: ${x.refRange}`, x.resultNote]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                </div>
                {canEvaluate && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={busy === x.id}
                    onClick={async () => {
                      setBusy(x.id);
                      try {
                        await api.fila.acknowledgeExame(x.id, "Ciência confirmada pelo profissional no prontuário.");
                        await load();
                      } catch (e) {
                        setErr(e instanceof Error ? e.message : "Erro ao confirmar ciência.");
                      } finally {
                        setBusy(null);
                      }
                    }}
                  >
                    Confirmar ciência
                  </button>
                )}
              </div>
            ))}
        </div>
      )}

      {err && <div className="p360-feedback-err">{err}</div>}
      {loading ? (
        <div className="ex-empty">Carregando exames…</div>
      ) : exams.length === 0 ? (
        <div className="ex-empty">
          <Inbox size={20} />
          Nenhum exame pedido para este paciente.
        </div>
      ) : (
        <ul className="ex-list">
          {[...abertos, ...entregues].map((e) => (
            <li key={e.id} className={`ex-item s-${e.status}`}>
              <div className="ex-item-main">
                <span className="ex-dot" aria-hidden="true" />
                <div className="ex-item-text">
                  <div className="ex-item-name">{e.name}</div>
                  <div className="ex-item-meta">
                    <span className={`ex-status s-${e.status}`}>{EXAME_STATUS_LABEL[e.status]}</span>
                    <span>pedido {fmt(e.requestedAt)}</span>
                    {e.arrivedAt && <span>chegou {fmt(e.arrivedAt)}</span>}
                    {e.hasFile && (
                      <span className="ex-has-file">
                        <Paperclip size={12} /> arquivo
                      </span>
                    )}
                  </div>
                  {e.recado && (
                    <div className={`ex-recado a-${e.acao || "entregar"}`}>
                      <MessageSquareText size={13} />
                      <span>{e.recado}</span>
                    </div>
                  )}
                  {clinical && e.resultNote && <div className="ex-result">{e.resultNote}</div>}
                </div>
                <div className="ex-actions">
                  {canDesk && (e.status === "pedido" || e.status === "chegou") && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busy === e.id}
                      onClick={() => {
                        setUploadFor(e.id);
                        fileRef.current?.click();
                      }}
                    >
                      <FileUp size={14} /> {e.hasFile ? "Trocar arquivo" : "Anexar resultado"}
                    </button>
                  )}
                  {canDesk && e.status === "pedido" && (
                    <button type="button" className="btn btn-ghost btn-sm" disabled={busy === e.id} onClick={() => void run(e.id, () => api.fila.exameChegou(e.id))}>
                      Chegou (papel)
                    </button>
                  )}
                  {clinical && e.hasFile && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => abrirArquivo(e.id)}>
                      <Paperclip size={14} /> Abrir
                    </button>
                  )}
                  {canEvaluate && (e.status === "chegou" || e.status === "pedido") && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        setEvalId(evalId === e.id ? null : e.id);
                        setEvalForm({ resultNote: "", recado: "", acao: "entregar" });
                      }}
                    >
                      Avaliar
                    </button>
                  )}
                  {canDesk && e.status === "avaliado" && (
                    <button type="button" className="btn btn-primary btn-sm" disabled={busy === e.id} onClick={() => void run(e.id, () => api.fila.exameEntregue(e.id))}>
                      <CheckCircle2 size={14} /> Entregue
                    </button>
                  )}
                </div>
              </div>

              {evalId === e.id && (
                <div className="ex-eval">
                  <label className="field-label" htmlFor={`res-${e.id}`}>
                    Resultado / interpretação (fica no prontuário)
                  </label>
                  <textarea
                    id={`res-${e.id}`}
                    className="textarea"
                    rows={2}
                    value={evalForm.resultNote}
                    onChange={(ev) => setEvalForm({ ...evalForm, resultNote: ev.target.value })}
                    placeholder="Ex: Hb 13,2, dentro do esperado."
                  />
                  <div className="ex-eval-acao" role="radiogroup" aria-label="O que a recepção faz">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={evalForm.acao === "entregar"}
                      className={`ex-acao${evalForm.acao === "entregar" ? " is-on" : ""}`}
                      onClick={() => setEvalForm({ ...evalForm, acao: "entregar" })}
                    >
                      <strong>Normal, pode entregar</strong>
                      <span>A recepção entrega ao paciente</span>
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={evalForm.acao === "agendar_retorno"}
                      className={`ex-acao is-warn${evalForm.acao === "agendar_retorno" ? " is-on" : ""}`}
                      onClick={() => setEvalForm({ ...evalForm, acao: "agendar_retorno" })}
                    >
                      <strong>Agendar retorno</strong>
                      <span>Preciso conversar com o paciente</span>
                    </button>
                  </div>
                  <label className="field-label" htmlFor={`rec-${e.id}`}>
                    Recado para a recepção (sem dado clínico)
                  </label>
                  <input
                    id={`rec-${e.id}`}
                    className="input"
                    value={evalForm.recado}
                    onChange={(ev) => setEvalForm({ ...evalForm, recado: ev.target.value })}
                    placeholder={evalForm.acao === "entregar" ? "Pode entregar ao paciente." : "Agendar retorno ainda esta semana."}
                  />
                  <div className="ex-eval-foot">
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEvalId(null)}>
                      Cancelar
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busy === e.id}
                      onClick={() =>
                        void run(e.id, async () => {
                          await api.fila.avaliarExame(e.id, evalForm);
                          setEvalId(null);
                        })
                      }
                    >
                      <Send size={14} /> Enviar recado
                    </button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
