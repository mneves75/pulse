import React, { useEffect, useRef, useState } from "react";
import { ArrowRightLeft, Bot, Hand, Inbox, LoaderCircle, MessageCircle, RotateCcw, Send, X } from "lucide-react";
import { api, ApiError, type WaMessage } from "../lib/api";
import "../styles/testar-atendimento.css";

type Passo = { tipo: "entrou" | "setor" | "ia" | "equipe"; texto: string };

const EXEMPLOS = [
  "Oi, boa tarde!",
  "Quero marcar uma consulta",
  "Quanto custa? Dá pra pagar no Pix?",
  "Estou com dor depois do procedimento",
  "Quero falar com uma pessoa",
];

const ICONE: Record<Passo["tipo"], React.ReactNode> = {
  entrou: <Inbox size={14} />,
  setor: <ArrowRightLeft size={14} />,
  ia: <Bot size={14} />,
  equipe: <Hand size={14} />,
};

/**
 * Testar atendimento: a equipe escreve como se fosse o paciente e vê, sem WhatsApp
 * conectado, o caminho real da conversa: a IA responde, escolhe o setor e chama
 * uma pessoa quando o assunto pede.
 */
export const TestarAtendimento: React.FC<{
  aiLigada: boolean;
  onClose: () => void;
  onAbrir: (conversationId: string) => void;
  onMudou: () => void;
}> = ({ aiLigada, onClose, onAbrir, onMudou }) => {
  const [conversa, setConversa] = useState<{ id: string; setor: string } | null>(null);
  const [msgs, setMsgs] = useState<WaMessage[]>([]);
  const [passos, setPassos] = useState<Passo[]>([]);
  const [texto, setTexto] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const fim = useRef<HTMLDivElement | null>(null);

  const carregar = async (id: string) => {
    const r = await api.whatsapp.listMessages(id);
    setMsgs((r as { messages: WaMessage[] }).messages);
  };

  useEffect(() => {
    // Sempre começa uma conversa de teste limpa.
    api.whatsapp
      .simular({ reset: true })
      .then((r) => {
        setConversa({ id: r.conversation.id, setor: r.conversation.departmentName || "" });
        onMudou();
      })
      .catch((e) => setErr(e instanceof ApiError ? e.message : "Não deu para abrir o teste."));
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    fim.current?.scrollIntoView({ block: "end" });
  }, [msgs]);

  async function mandar(t: string) {
    const body = t.trim();
    if (!body || busy) return;
    setBusy(true);
    setErr("");
    setTexto("");
    try {
      const r = await api.whatsapp.simular({ text: body });
      setConversa({ id: r.conversation.id, setor: r.conversation.departmentName || "" });
      setPassos(r.passos);
      await carregar(r.conversation.id);
      onMudou();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Não deu certo.");
    } finally {
      setBusy(false);
    }
  }

  async function recomecar() {
    setBusy(true);
    try {
      await api.whatsapp.simular({ reset: true });
      setMsgs([]);
      setPassos([]);
      setConversa((c) => (c ? { ...c, setor: "" } : c));
      onMudou();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="at-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="at-modal is-wide ta" role="dialog" aria-modal="true" aria-label="Testar atendimento">
        <header className="at-modal-head">
          <div>
            <h2>Testar atendimento</h2>
            <p>Escreva como se fosse o paciente. Nada sai para o WhatsApp de verdade.</p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Fechar">
            <X size={18} />
          </button>
        </header>

        <div className="ta-grid">
          <aside className="ta-como">
            <h3>Como funciona no dia a dia</h3>
            <ol>
              <li>
                <span className="ta-n t-azul">1</span>
                <div>
                  <strong>O paciente manda mensagem</strong>
                  <p>No WhatsApp da clínica, a qualquer hora.</p>
                </div>
              </li>
              <li>
                <span className="ta-n t-lilas">2</span>
                <div>
                  <strong>A IA responde sozinha</strong>
                  <p>Marca consulta, passa valor, manda Pix, tira dúvida. Ninguém da equipe precisa estar olhando.</p>
                </div>
              </li>
              <li>
                <span className="ta-n t-agua">3</span>
                <div>
                  <strong>Ela põe no setor certo</strong>
                  <p>Agendamento, Financeiro, Pós-consulta. Cada setor só aparece para quem cuida dele.</p>
                </div>
              </li>
              <li>
                <span className="ta-n t-ambar">4</span>
                <div>
                  <strong>Chama uma pessoa quando precisa</strong>
                  <p>Dor, reclamação ou "quero falar com alguém": a conversa acende para a equipe do setor e a IA para de responder.</p>
                </div>
              </li>
            </ol>
            <div className="ta-real">
              <strong>Para valer de verdade</strong>
              <p>
                A gestão conecta o WhatsApp da clínica (lendo o QR ou pela API oficial da Meta) e liga a IA com uma chave em Configurações.{" "}
                {aiLigada ? "A IA desta clínica já está ligada: o teste usa ela." : "Sem a IA ligada, o teste usa respostas de exemplo."}
              </p>
            </div>
          </aside>

          <section className="ta-fone" aria-label="Conversa de teste">
            <div className="ta-fone-top">
              <span className="ta-avatar">
                <MessageCircle size={16} />
              </span>
              <div>
                <strong>Paciente de teste</strong>
                <small>{conversa?.setor ? `Setor: ${conversa.setor}` : "Sem setor ainda"}</small>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void recomecar()} disabled={busy} title="Começar de novo">
                <RotateCcw size={14} />
              </button>
            </div>

            <div className="ta-msgs">
              {msgs.length === 0 && <p className="ta-vazio">Escolha uma mensagem abaixo ou escreva a sua.</p>}
              {msgs.map((m) =>
                m.direction === "event" ? (
                  <div key={m.id} className="ta-evento">
                    {m.body}
                  </div>
                ) : m.direction === "note" ? null : (
                  <div key={m.id} className={`ta-bolha ${m.direction === "in" ? "is-in" : "is-out"}`}>
                    {m.direction === "out" && m.ai && (
                      <span className="ta-ia">
                        <Bot size={12} /> IA
                      </span>
                    )}
                    {m.body}
                  </div>
                ),
              )}
              {busy && (
                <div className="ta-bolha is-out is-digitando">
                  <LoaderCircle size={14} className="wa-spin" /> digitando…
                </div>
              )}
              <div ref={fim} />
            </div>

            {passos.length > 0 && (
              <ul className="ta-passos" aria-label="O que aconteceu">
                {passos.map((p, i) => (
                  <li key={i} className={`is-${p.tipo}`}>
                    {ICONE[p.tipo]} {p.texto}
                  </li>
                ))}
              </ul>
            )}

            <div className="ta-chips">
              {EXEMPLOS.map((e) => (
                <button key={e} type="button" className="ta-chip" onClick={() => void mandar(e)} disabled={busy}>
                  {e}
                </button>
              ))}
            </div>

            <form
              className="ta-input"
              onSubmit={(e) => {
                e.preventDefault();
                void mandar(texto);
              }}
            >
              <input className="input" value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Escreva como o paciente…" aria-label="Mensagem do paciente" />
              <button type="submit" className="btn btn-primary" disabled={busy || !texto.trim()} aria-label="Enviar">
                <Send size={16} />
              </button>
            </form>
            {err && <p className="ta-err">{err}</p>}
            {conversa && msgs.length > 0 && (
              <button type="button" className="btn btn-secondary btn-sm ta-abrir" onClick={() => onAbrir(conversa.id)}>
                <Inbox size={14} /> Ver como a equipe vê esta conversa
              </button>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
