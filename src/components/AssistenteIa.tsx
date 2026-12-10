import React, { useEffect, useRef, useState } from "react";
import { ArrowUp, Check, Copy, CornerDownLeft, ShieldCheck, Sparkles, X } from "lucide-react";
import { api, ApiError } from "../lib/api";
import "../styles/assistente-ia.css";

type Msg = { role: "user" | "assistant"; content: string };
type Campo = "subjective" | "objective" | "assessment" | "plan";

const ATALHOS = [
  "Quais as hipóteses e os diagnósticos diferenciais?",
  "Que exames vale pedir agora?",
  "Sugira a conduta, com doses usuais.",
  "Escreva o plano para o prontuário.",
];

const CAMPOS: Array<[Campo, string]> = [
  ["assessment", "Avaliação"],
  ["plan", "Plano"],
];

/** Tira o Markdown que algum modelo ainda mande: o texto vai para o prontuário. */
const textoLimpo = (t: string) =>
  t
    .replace(/^#{1,6}\s*(.+)$/gm, "$1:")
    .replace(/:{2,}$/gm, ":")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/(^|\s)\*(\S[^*]*?)\*(?=\s|$|[.,;:])/g, "$1$2")
    .replace(/^\s*[*•]\s+/gm, "- ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/** Lê o rascunho do SOAP que está aberto no prontuário. */
const lerSoap = (): Record<string, string> => {
  const detail: { soap?: Record<string, string> } = {};
  window.dispatchEvent(new CustomEvent("pulso:soap-pedir", { detail }));
  return detail.soap || {};
};

/**
 * Assistente de IA do atendimento: o dentista aperta, conversa e decide.
 * Vai só o que ele permitir (sem nome nem documentos). A resposta pode virar texto do SOAP.
 */
export const AssistenteIa: React.FC<{ appointmentId: string }> = ({ appointmentId }) => {
  const [estado, setEstado] = useState<{ podeUsar: boolean; configurada: boolean; dadosDaConsulta: boolean; modelo: string } | null>(null);
  const [aberto, setAberto] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [texto, setTexto] = useState("");
  const [busy, setBusy] = useState(false);
  const [erro, setErro] = useState("");
  const [incluir, setIncluir] = useState(true);
  const [feito, setFeito] = useState<string>("");
  const fim = useRef<HTMLDivElement | null>(null);
  const campo = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    api.fila
      .iaMedico()
      .then(setEstado)
      .catch(() => setEstado(null));
  }, []);

  useEffect(() => {
    fim.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [msgs, busy]);

  useEffect(() => {
    if (aberto) window.setTimeout(() => campo.current?.focus(), 120);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setAberto(false);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [aberto]);

  if (!estado?.podeUsar) return null;

  const enviar = async (pergunta: string) => {
    const q = pergunta.trim();
    if (!q || busy) return;
    const nova: Msg[] = [...msgs, { role: "user", content: q }];
    setMsgs(nova);
    setTexto("");
    setErro("");
    setBusy(true);
    try {
      const r = await api.fila.perguntarIa(appointmentId, { messages: nova, incluirConsulta: incluir && estado.dadosDaConsulta, soap: incluir ? lerSoap() : undefined });
      setMsgs([...nova, { role: "assistant", content: textoLimpo(r.text) }]);
    } catch (e) {
      setErro(e instanceof ApiError ? e.message : "A IA não respondeu. Tente de novo.");
    } finally {
      setBusy(false);
    }
  };

  const marcar = (k: string) => {
    setFeito(k);
    window.setTimeout(() => setFeito((v) => (v === k ? "" : v)), 1800);
  };
  const porNoCampo = (c: Campo, t: string, k: string) => {
    window.dispatchEvent(new CustomEvent("pulso:soap-inserir", { detail: { campo: c, texto: t } }));
    marcar(k);
  };

  return (
    <>
      <button type="button" className={`aia-fab${aberto ? " is-aberto" : ""}`} onClick={() => setAberto((v) => !v)} aria-expanded={aberto} aria-label="Assistente de IA">
        <Sparkles size={20} />
        <span>IA</span>
      </button>

      {aberto && (
        <aside className="aia" role="dialog" aria-label="Assistente de IA do atendimento">
          <header className="aia-head">
            <span className="aia-selo">
              <Sparkles size={20} />
            </span>
            <strong>Assistente clínico</strong>
            <small>{estado.modelo || "IA da clínica"} · quem decide é você</small>
            <button type="button" className="aia-fechar" aria-label="Fechar" onClick={() => setAberto(false)}>
              <X size={16} />
            </button>
          </header>

          {estado.dadosDaConsulta && (
            <button type="button" role="switch" aria-checked={incluir} className={`aia-dados${incluir ? " is-on" : ""}`} onClick={() => setIncluir((v) => !v)}>
              <i aria-hidden="true" />
              <span>
                <ShieldCheck size={13} /> {incluir ? "Enviando idade, queixa, alergias e o rascunho do SOAP. Sem nome nem documentos." : "Sem dados da consulta: só o que você escrever."}
              </span>
            </button>
          )}

          <div className="aia-conversa">
            {msgs.length === 0 && (
              <div className="aia-vazio">
                <p>Pergunte como a um colega. Ou comece por aqui:</p>
                <div className="aia-atalhos">
                  {ATALHOS.map((a) => (
                    <button key={a} type="button" onClick={() => void enviar(a)}>
                      {a}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {msgs.map((m, i) => (
              <div key={i} className={`aia-msg is-${m.role}`}>
                <p>{m.content}</p>
                {m.role === "assistant" && (
                  <div className="aia-acoes">
                    {CAMPOS.map(([c, label]) => (
                      <button key={c} type="button" onClick={() => porNoCampo(c, m.content, `${i}${c}`)}>
                        {feito === `${i}${c}` ? <Check size={13} /> : <CornerDownLeft size={13} />} {feito === `${i}${c}` ? "Pronto" : `Pôr em ${label}`}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(m.content);
                        marcar(`${i}c`);
                      }}
                    >
                      {feito === `${i}c` ? <Check size={13} /> : <Copy size={13} />} {feito === `${i}c` ? "Copiado" : "Copiar"}
                    </button>
                  </div>
                )}
              </div>
            ))}
            {busy && (
              <div className="aia-msg is-assistant is-pensando" aria-live="polite">
                <span />
                <span />
                <span />
              </div>
            )}
            {erro && <p className="aia-erro">{erro}</p>}
            <div ref={fim} />
          </div>

          <form
            className="aia-campo"
            onSubmit={(e) => {
              e.preventDefault();
              void enviar(texto);
            }}
          >
            <textarea
              ref={campo}
              rows={2}
              value={texto}
              placeholder="Pergunte sobre o caso…"
              onChange={(e) => setTexto(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void enviar(texto);
                }
              }}
            />
            <button type="submit" className="aia-enviar" disabled={busy || !texto.trim()} aria-label="Enviar">
              <ArrowUp size={18} />
            </button>
          </form>
        </aside>
      )}
    </>
  );
};
