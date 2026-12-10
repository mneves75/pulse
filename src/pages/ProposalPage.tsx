import React, { useCallback, useEffect, useState } from "react";
import {
  CircleExclamationPoint,
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  CircleCheck,
  Copy,
  ExternalLink,
  LoaderCircle,
  MapPin,
  MessageCircle,
  QrCode,
  Send,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { PulsoLogo } from "../components/PulsoLogo";
import {
  api,
  formatCurrency,
  formatDateBr,
  formatTimeBr,
  type PublicPortalPix,
  type PublicProposalItem,
  type PublicProposalResponse,
} from "../lib/api";
import { navigate } from "../lib/router";

interface ProposalPageProps {
  token: string;
}

function normalizePalette(raw?: string): string {
  const v = String(raw || "azul").toLowerCase();
  if (v === "verde" || v === "botanico") return "verde";
  if (v === "grafite" || v === "editorial") return "grafite";
  return "azul";
}

function getInitials(name: string): string {
  const parts = String(name || "")
    .replace(/^(Dr\.?|Dra\.?)\s+/i, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "CL";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function resolveItemCents(item: PublicProposalItem): { qty: number; unit: number; total: number } {
  const qty = Math.max(1, Number(item.qty) || 1);
  const unit = Number(item.unit_cents ?? item.unitCents ?? 0);
  const explicitTotal = item.total_cents ?? item.totalCents;
  const total = explicitTotal != null ? Number(explicitTotal) : unit * qty;
  return { qty, unit, total };
}

export const ProposalPage: React.FC<ProposalPageProps> = ({ token }) => {
  const [data, setData] = useState<PublicProposalResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [acceptBusy, setAcceptBusy] = useState(false);
  const [acceptedPix, setAcceptedPix] = useState<PublicPortalPix | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "err" | "warn"; text: string } | null>(null);
  const [pixCopied, setPixCopied] = useState(false);

  // Dúvida rápida conectada ao CRM + WhatsApp
  const [questionOpen, setQuestionOpen] = useState(false);
  const [questionText, setQuestionText] = useState("");
  const [questionBusy, setQuestionBusy] = useState(false);
  const [questionWhatsapp, setQuestionWhatsapp] = useState("");

  const loadProposal = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await api.pub.getProposal(token);
      setData(res);
      if (res.proposal.status === "accepted" && res.pix) {
        setAcceptedPix(res.pix);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Proposta não encontrada ou expirada. Peça um link atualizado para a clínica.",
      );
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadProposal();
  }, [loadProposal]);

  useEffect(() => {
    if (data?.proposal?.title && data?.clinic?.name) {
      document.title = `${data.proposal.title} · ${data.clinic.name}`;
    }
  }, [data?.proposal?.title, data?.clinic?.name]);

  const handleAcceptProposal = async () => {
    if (!data || acceptBusy) return;
    setAcceptBusy(true);
    setFeedback(null);
    try {
      const res = await api.pub.postProposal(token, { action: "accept" });
      setData((prev) =>
        prev
          ? {
              ...prev,
              proposal: {
                ...prev.proposal,
                status: res.status || "accepted",
                acceptedAt: res.acceptedAt || new Date().toISOString(),
              },
              pix: res.pix || prev.pix,
            }
          : prev,
      );
      if (res.pix) {
        setAcceptedPix(res.pix);
      } else if (data.pix) {
        setAcceptedPix(data.pix);
      }
      setFeedback({
        tone: "ok",
        text:
          res.message ||
          "Plano aceito com sucesso! Use o Pix de entrada abaixo para liberar seu cronograma.",
      });
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Não foi possível registrar o aceite agora.",
      });
    } finally {
      setAcceptBusy(false);
    }
  };

  const handleSendQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data || questionBusy) return;
    const text = questionText.trim();
    if (text.length < 3) {
      setFeedback({
        tone: "warn",
        text: "Escreva sua dúvida em poucas palavras para enviarmos à equipe.",
      });
      return;
    }

    setQuestionBusy(true);
    setFeedback(null);
    try {
      const res = await api.pub.postProposal(token, {
        action: "question",
        question: text,
      });
      setQuestionText("");
      if (res.whatsappUrl) {
        setQuestionWhatsapp(res.whatsappUrl);
      }
      setFeedback({
        tone: "ok",
        text: "Dúvida registrada no prontuário da clínica. Você também pode abrir a conversa direto no WhatsApp abaixo.",
      });
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Não foi possível enviar sua dúvida agora.",
      });
    } finally {
      setQuestionBusy(false);
    }
  };

  const handleCopyPix = async (payload: string) => {
    try {
      await navigator.clipboard.writeText(payload);
      setPixCopied(true);
      window.setTimeout(() => setPixCopied(false), 2600);
    } catch {
      setFeedback({
        tone: "warn",
        text: "Selecione o código Pix Copia e Cola abaixo e copie manualmente.",
      });
    }
  };

  const palette = normalizePalette(data?.clinic?.palette);

  if (loading) {
    return (
      <div className="cl cl-pt" data-palette="azul">
        <div className="cl-pt-wrap cl-pt-wrap--narrow">
          <div className="cl-pt-sheet cl-pt-empty">
            <LoaderCircle size={28} className="cl-spin" aria-hidden="true" />
            <h1 className="cl-pt-sec-title">Carregando seu plano de tratamento...</h1>
            <p className="cl-pt-sub">Montando etapas clínicas, condições e garantia.</p>
          </div>
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="cl cl-pt" data-palette="azul">
        <div className="cl-pt-wrap cl-pt-wrap--narrow">
          <div className="cl-pt-sheet cl-pt-empty">
            <CircleExclamationPoint size={32} aria-hidden="true" />
            <h1 className="cl-pt-sec-title">Proposta indisponível</h1>
            <p className="cl-pt-sub">{error || "Não encontramos esta proposta."}</p>
            <button type="button" className="cl-cta" onClick={() => navigate("/")}>
              <span>Conhecer a clínica</span>
              <ArrowRight size={18} />
            </button>
          </div>
        </div>
      </div>
    );
  }

  const { proposal, clinic, patient, professional, links } = data;
  const activePix = acceptedPix || data.pix;
  const isAccepted = proposal.status === "accepted";
  const hasDiscount = proposal.discountCents > 0 && proposal.totalCents > proposal.finalCents;
  const discountPct = hasDiscount
    ? Math.round((proposal.discountCents / proposal.totalCents) * 100)
    : 0;
  const pixDueCents = proposal.depositCents > 0 ? proposal.depositCents : proposal.finalCents;

  return (
    <div className="cl cl-pt" data-palette={palette}>
      <header className="cl-pt-bar">
        <div className="cl-pt-bar-in">
          <button
            type="button"
            className="cl-pt-brand"
            onClick={() => navigate(`/c/${clinic.slug}`)}
          >
            <span className="cl-pt-brand-dot" aria-hidden="true">
              <PulsoLogo size={20} />
            </span>
            <span style={{ minWidth: 0 }}>
              <span className="cl-pt-brand-name" style={{ display: "block" }}>
                {clinic.name}
              </span>
              <span className="cl-pt-brand-sub" style={{ display: "block" }}>
                {clinic.specialty}
              </span>
            </span>
          </button>

          <button
            type="button"
            className="cl-pt-back"
            onClick={() => navigate(`/c/${clinic.slug}`)}
          >
            <ArrowLeft size={16} />
            <span>Site da clínica</span>
          </button>
        </div>
      </header>

      <main className="cl-pt-wrap">
        <section className="cl-pt-hero">
          <div className="cl-pt-hero-text">
            <p className="cl-pt-eyebrow">Plano preparado para {patient.name}</p>
            <h1 className="cl-pt-title">{proposal.title}</h1>
            {proposal.summary && <p className="cl-pt-sub">{proposal.summary}</p>}
          </div>

          <span
            className={`cl-pt-status ${
              isAccepted ? "cl-pt-status--ok" : "cl-pt-status--info"
            }`}
          >
            {isAccepted ? <CircleCheck size={16} /> : <Calendar size={16} />}
            <span>
              {isAccepted
                ? "Plano aceito"
                : proposal.validUntil
                  ? `Válida até ${formatDateBr(proposal.validUntil)}`
                  : "Proposta ativa"}
            </span>
          </span>
        </section>

        {feedback && (
          <div role="status" className={`cl-pt-banner cl-pt-banner--${feedback.tone}`}>
            {feedback.tone === "ok" ? (
              <CircleCheck size={18} style={{ flex: "none", marginTop: 2 }} />
            ) : (
              <CircleExclamationPoint size={18} style={{ flex: "none", marginTop: 2 }} />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        <div className="cl-pt-grid">
          {/* COLUNA PRINCIPAL (7fr): Value Stack + Garantia + Responsavel */}
          <div className="cl-pt-col">
            <section className="cl-pt-sheet" aria-label="Etapas e entregáveis do plano">
              <div className="cl-pt-sec-head">
                <div>
                  <p className="cl-pt-eyebrow">O que está incluído</p>
                  <h2 className="cl-pt-sec-title">Cronograma e entregáveis do tratamento</h2>
                </div>
                <span className="cl-pt-sec-num">{proposal.items.length} itens</span>
              </div>

              <div className="cl-pt-stack">
                {proposal.items.map((item, idx) => {
                  const vals = resolveItemCents(item);
                  return (
                    <div key={`${item.name}-${idx}`} className="cl-pt-stack-item">
                      <span className="cl-pt-stack-icon" aria-hidden="true">
                        <Check size={15} strokeWidth={2.6} />
                      </span>
                      <div style={{ minWidth: 0 }}>
                        <div className="cl-pt-stack-name">{item.name}</div>
                        {item.description && (
                          <div className="cl-pt-stack-desc">{item.description}</div>
                        )}
                      </div>
                      <div className="cl-pt-stack-price">
                        {vals.total > 0 ? formatCurrency(vals.total) : "Incluso"}
                        {vals.qty > 1 && vals.unit > 0 && (
                          <span className="cl-pt-stack-qty">
                            {vals.qty}× {formatCurrency(vals.unit)}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              <hr className="cl-pt-divider" />

              <div className="cl-pt-meta-list">
                <div className="cl-pt-meta-item">
                  <span className="cl-pt-meta-label">Soma das etapas avulsas</span>
                  <span className="cl-pt-meta-val mono">
                    {formatCurrency(proposal.totalCents)}
                  </span>
                </div>
                <div className="cl-pt-meta-item">
                  <span className="cl-pt-meta-label">
                    {hasDiscount ? "Condição do plano fechado" : "Investimento total"}
                  </span>
                  <span className="cl-pt-meta-val mono" style={{ color: "var(--cl-cor)" }}>
                    {formatCurrency(proposal.finalCents)}
                  </span>
                  {hasDiscount && (
                    <span className="cl-pt-hint" style={{ color: "var(--ok)", fontWeight: 700 }}>
                      Economia direta de {formatCurrency(proposal.discountCents)} ({discountPct}%)
                    </span>
                  )}
                </div>
              </div>
            </section>

            {proposal.guaranteeText && (
              <section className="cl-pt-guarantee" aria-label="Garantia clínica do plano">
                <span className="cl-pt-guarantee-icon" aria-hidden="true">
                  <ShieldCheck size={24} />
                </span>
                <div>
                  <p className="cl-pt-eyebrow" style={{ color: "var(--ok)" }}>
                    Respaldo clínico garantido
                  </p>
                  <h2 className="cl-pt-sec-title" style={{ fontSize: "var(--fs-md)", marginTop: 2 }}>
                    Compromisso de acompanhamento
                  </h2>
                  <p className="cl-pt-sub" style={{ marginTop: 6, color: "var(--cl-tinta)" }}>
                    {proposal.guaranteeText}
                  </p>
                </div>
              </section>
            )}

            <section className="cl-pt-sheet" aria-label="Responsável técnico">
              <p className="cl-pt-eyebrow">Responsável pelo seu plano</p>
              {professional && (
                <div className="cl-pt-doc-row">
                  {professional.avatarUrl ? (
                    <img
                      src={professional.avatarUrl}
                      alt={professional.name}
                      width={56}
                      height={56}
                      className="cl-pt-avatar"
                    />
                  ) : (
                    <span className="cl-pt-avatar-fallback" aria-hidden="true">
                      {getInitials(professional.name)}
                    </span>
                  )}
                  <div>
                    <div className="cl-pt-meta-val">{professional.name}</div>
                    <div className="cl-pt-sub" style={{ fontSize: "var(--fs-sm)" }}>
                      {professional.role}
                      {professional.registry ? ` · ${professional.registry}` : ""}
                    </div>
                  </div>
                </div>
              )}

              <div className="cl-pt-hint" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <MapPin size={14} style={{ flex: "none" }} />
                <span>
                  {clinic.name} · {clinic.address}
                  {clinic.city ? `, ${clinic.city}/${clinic.state}` : ""}
                </span>
              </div>
            </section>
          </div>

          {/* COLUNA LATERAL (5fr): Bloco unico de acao + Pix de entrada + Dúvidas */}
          <aside className="cl-pt-col cl-pt-sticky">
            <section className="cl-pt-sheet cl-pt-sheet--dark" aria-label="Resumo do investimento">
              <div className="cl-pt-price-box">
                <span
                  className="cl-pt-eyebrow"
                  style={{ color: "var(--cl-escuro-tinta)" }}
                >
                  Investimento do plano
                </span>
                {hasDiscount && (
                  <span className="cl-pt-price-strike">
                    De {formatCurrency(proposal.totalCents)}
                  </span>
                )}
                <div className="cl-pt-price-final">{formatCurrency(proposal.finalCents)}</div>

                {hasDiscount && (
                  <span className="cl-pt-price-saving">
                    <Sparkles size={13} />
                    <span>
                      Economize {formatCurrency(proposal.discountCents)} ({discountPct}%)
                    </span>
                  </span>
                )}

                {proposal.installmentsLabel && (
                  <p className="cl-pt-price-install" style={{ margin: "6px 0 0" }}>
                    {proposal.installmentsLabel}
                  </p>
                )}

                {proposal.depositCents > 0 && (
                  <p
                    className="cl-pt-price-install"
                    style={{ margin: "4px 0 0", fontWeight: 700, color: "var(--cl-branco)" }}
                  >
                    Entrada no Pix: {formatCurrency(proposal.depositCents)} (abatida do total)
                  </p>
                )}
              </div>

              {!isAccepted ? (
                <button
                  type="button"
                  className="cl-pt-dark-cta"
                  disabled={acceptBusy}
                  onClick={() => void handleAcceptProposal()}
                >
                  {acceptBusy ? (
                    <LoaderCircle size={19} className="cl-spin" />
                  ) : (
                    <CircleCheck size={19} />
                  )}
                  <span>
                    {proposal.depositCents > 0
                      ? "Aceitar plano e gerar Pix de entrada"
                      : "Aceitar plano de tratamento"}
                  </span>
                </button>
              ) : (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    padding: "12px 14px",
                    borderRadius: "var(--raio-controle)",
                    backgroundColor: "var(--cl-escuro-card)",
                    border: "1px solid var(--cl-escuro-borda)",
                    fontSize: "var(--fs-sm)",
                    fontWeight: 700,
                  }}
                >
                  <CircleCheck size={18} style={{ flex: "none" }} />
                  <span>
                    Plano aceito
                    {proposal.acceptedAt
                      ? ` em ${formatDateBr(proposal.acceptedAt)} às ${formatTimeBr(proposal.acceptedAt)}`
                      : ""}
                    .
                  </span>
                </div>
              )}

              {proposal.validUntil && !isAccepted && (
                <p
                  className="cl-pt-price-install"
                  style={{ margin: 0, fontSize: "var(--fs-xs)", textAlign: "center" }}
                >
                  Condição válida até {formatDateBr(proposal.validUntil)}. Ao aceitar, seu
                  cronograma é reservado automaticamente.
                </p>
              )}
            </section>

            {/* Bloco Pix de entrada: visivel imediatamente apos aceitar */}
            {isAccepted && activePix && (
              <section className="cl-pt-sheet" aria-label="Pagamento de entrada via Pix">
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                  }}
                >
                  <div>
                    <p className="cl-pt-eyebrow">
                      {proposal.depositCents > 0 ? "Entrada via Pix" : "Pagamento via Pix"}
                    </p>
                    <h2 className="cl-pt-sec-title mono">{formatCurrency(pixDueCents)}</h2>
                  </div>
                  <span className="cl-pt-status cl-pt-status--ok">
                    <QrCode size={15} />
                    <span>Pix pronto</span>
                  </span>
                </div>

                <div className="cl-pt-pix-wrap">
                  {activePix.qrDataUrl && (
                    <div className="cl-pt-qr-frame">
                      <img src={activePix.qrDataUrl} alt="QR Code Pix da entrada do tratamento" width={184} height={184} />
                    </div>
                  )}

                  {activePix.payload && (
                    <>
                      <div className="cl-pt-pix-code" aria-label="Código Pix Copia e Cola">
                        {activePix.payload}
                      </div>

                      <button
                        type="button"
                        className="cl-cta"
                        onClick={() => void handleCopyPix(activePix.payload)}
                      >
                        {pixCopied ? <Check size={18} /> : <Copy size={18} />}
                        <span>{pixCopied ? "Pix copiado!" : "Copiar Pix Copia e Cola"}</span>
                      </button>
                    </>
                  )}

                  {links.whatsappUrl && (
                    <a
                      href={links.whatsappUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="cl-sec"
                    >
                      <MessageCircle size={17} />
                      <span>Enviar comprovante no WhatsApp</span>
                    </a>
                  )}
                </div>
              </section>
            )}

            {/* Dúvida rápida conectada ao CRM */}
            <section className="cl-pt-sheet" aria-label="Tirar dúvida sobre a proposta">
              <div>
                <p className="cl-pt-eyebrow">Atendimento direto</p>
                <h2 className="cl-pt-sec-title" style={{ fontSize: "var(--fs-md)" }}>
                  Ficou alguma dúvida sobre o plano?
                </h2>
                <p className="cl-pt-hint" style={{ marginTop: 4 }}>
                  Pergunte sobre prazos, exames ou formas de parcelamento sem perder sua condição.
                </p>
              </div>

              {!questionOpen ? (
                <div className="cl-pt-link-row">
                  <button
                    type="button"
                    className="cl-sec"
                    style={{ width: "100%" }}
                    onClick={() => setQuestionOpen(true)}
                  >
                    <Send size={16} />
                    <span>Escrever dúvida para a clínica</span>
                  </button>

                  {links.whatsappUrl && (
                    <a
                      href={questionWhatsapp || links.whatsappUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="cl-pt-link-btn"
                    >
                      <span className="cl-pt-link-btn-left">
                        <MessageCircle size={18} style={{ color: "var(--ok)", flex: "none" }} />
                        <span>Chamar direto no WhatsApp</span>
                      </span>
                      <ExternalLink size={15} />
                    </a>
                  )}
                </div>
              ) : (
                <form
                  onSubmit={(e) => void handleSendQuestion(e)}
                  style={{ display: "flex", flexDirection: "column", gap: 12 }}
                >
                  <div className="cl-pt-field">
                    <label htmlFor="proposal-question" className="cl-pt-label">
                      Sua dúvida
                    </label>
                    <textarea
                      id="proposal-question"
                      className="cl-pt-textarea"
                      style={{ minHeight: 84 }}
                      value={questionText}
                      onChange={(e) => setQuestionText(e.target.value)}
                      placeholder="Ex.: consigo fazer a primeira sessão na próxima quarta-feira?"
                    />
                  </div>
                  <div className="cl-pt-actions">
                    <button
                      type="submit"
                      className="cl-cta"
                      disabled={questionBusy}
                    >
                      {questionBusy ? (
                        <LoaderCircle size={17} className="cl-spin" />
                      ) : (
                        <Send size={17} />
                      )}
                      <span>Enviar dúvida</span>
                    </button>
                    <button
                      type="button"
                      className="cl-pt-ghost-btn"
                      onClick={() => setQuestionOpen(false)}
                    >
                      Fechar
                    </button>
                  </div>
                  {questionWhatsapp && (
                    <a
                      href={questionWhatsapp}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="cl-pt-link-btn"
                    >
                      <span className="cl-pt-link-btn-left">
                        <MessageCircle size={18} style={{ color: "var(--ok)", flex: "none" }} />
                        <span>Continuar no WhatsApp com a mensagem pronta</span>
                      </span>
                      <ExternalLink size={15} />
                    </a>
                  )}
                </form>
              )}
            </section>
          </aside>
        </div>
      </main>
    </div>
  );
};
