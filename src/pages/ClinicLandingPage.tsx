import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  CalendarCheck,
  Check,
  Clock,
  ExternalLink,
  LayoutDashboard,
  MapPin,
  ClipboardCheck,
  MessageCircle,
  QrCode,
  Stethoscope,
  Phone,
  Plus,
  ShieldCheck,
  Star,
} from "lucide-react";
import {
  api,
  formatCurrency,
  formatDateBr,
  formatNumberBr,
  type ClinicBrief,
  type PublicClinicPayload,
  type PublicSlot,
} from "../lib/api";
import { navigate } from "../lib/router";

const BookingDrawer = lazy(() =>
  import("../components/BookingDrawer").then((m) => ({ default: m.BookingDrawer })),
);

export type ClinicalPalette = "azul" | "verde" | "grafite";

const PALETTE_OPTIONS: Array<{ id: ClinicalPalette; label: string }> = [
  { id: "azul", label: "Azul Clínico" },
  { id: "verde", label: "Verde Botânico" },
  { id: "grafite", label: "Grafite Editorial" },
];

/** Fotos da mesma sessão (estetoscópio e caderno) contam como uma só na galeria. */
const photoFamily = (url: string) => (/\/clinica\/p54072\d\d\.webp$/.test(url) ? "estetoscopio-caderno" : url);

const MOSAIC_FALLBACK = [
  { url: "/clinica/p5407251.webp", caption: "Ambiente clínico preparado para consultas sem pressa" },
  { url: "/clinica/06.webp", caption: "Sala de avaliação clínica e diagnóstico" },
  { url: "/clinica/p13060576.webp", caption: "Atendimento individual com hora marcada" },
  { url: "/clinica/p19963293.webp", caption: "Revisão de exames e plano preventivo escrito" },
  { url: "/clinica/p39192339.webp", caption: "Estrutura moderna focada em pontualidade" },
];

const WEEKDAY_LABELS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

function normalizePalette(raw?: string | null): ClinicalPalette {
  const val = String(raw || "").trim().toLowerCase();
  if (val === "verde" || val === "botanico") return "verde";
  if (val === "grafite" || val === "editorial") return "grafite";
  return "azul";
}

function readUrlPaletteOverride(): ClinicalPalette | null {
  if (typeof window === "undefined") return null;
  const param = new URLSearchParams(window.location.search).get("paleta");
  if (!param) return null;
  const val = param.trim().toLowerCase();
  if (val === "azul" || val === "verde" || val === "grafite") return val;
  return null;
}

function buildWhatsAppHref(whatsapp?: string | null, message?: string): string {
  const digits = String(whatsapp || "").replace(/\D/g, "");
  if (!digits) return "#contato";
  const normalized = digits.startsWith("55") ? digits : `55${digits}`;
  return `https://wa.me/${normalized}?text=${encodeURIComponent(
    message || "Olá! Vim pelo site e quero confirmar um horário.",
  )}`;
}

function buildTelHref(phone?: string | null): string {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits ? `tel:+55${digits.replace(/^55/, "")}` : "#contato";
}

function getInitial(name?: string | null): string {
  const clean = String(name || "P").trim();
  return clean ? clean[0].toUpperCase() : "P";
}

function formatSlotFriendly(slot: PublicSlot | null | undefined): string {
  if (!slot || !slot.date || !slot.time) return "";
  const parts = slot.date.split("-").map(Number);
  if (parts.length !== 3) return slot.time;
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2], 12, 0, 0));
  const dow = WEEKDAY_LABELS[dt.getUTCDay()] || "";
  return `${dow}, ${formatDateBr(slot.date)} às ${slot.time}`;
}

function renderFiveStars(rating = 5): React.ReactNode {
  const filled = Math.max(1, Math.min(5, Math.round(rating)));
  return (
    <span
      className="cl-estrelas"
      role="img"
      aria-label={`Nota ${rating.toFixed(1).replace(".", ",")} de 5`}
    >
      {[0, 1, 2, 3, 4].map((idx) => (
        <Star
          key={idx}
          size={16}
          strokeWidth={1.75}
          fill={idx < filled ? "currentColor" : "none"}
          aria-hidden="true"
        />
      ))}
    </span>
  );
}

export interface ClinicLandingPageProps {
  slug: string | null;
  initialData?: PublicClinicPayload | null;
  paletteOverride?: ClinicalPalette | null;
  previewMode?: boolean;
  onOpenBooking?: (serviceId?: string, professionalId?: string) => void;
}

export const ClinicLandingPage: React.FC<ClinicLandingPageProps> = ({
  slug,
  initialData = null,
  paletteOverride = null,
  previewMode = false,
  onOpenBooking,
}) => {
  const [data, setData] = useState<PublicClinicPayload | null>(initialData);
  const [otherClinics, setOtherClinics] = useState<ClinicBrief[]>([]);
  const [loading, setLoading] = useState<boolean>(!initialData);
  const [error, setError] = useState<string>("");
  const [scrolled, setScrolled] = useState<boolean>(false);
  const [selectedPalette, setSelectedPalette] = useState<ClinicalPalette | null>(
    () => paletteOverride || readUrlPaletteOverride(),
  );

  // Widget de Agendamento Direto (BookingDrawer — M08)
  const [bookingOpen, setBookingOpen] = useState<boolean>(false);
  const [bookingServiceId, setBookingServiceId] = useState<string | null>(null);
  const [bookingProfessionalId, setBookingProfessionalId] = useState<string | null>(null);

  useEffect(() => {
    if (paletteOverride) {
      setSelectedPalette(paletteOverride);
    }
  }, [paletteOverride]);

  useEffect(() => {
    if (initialData) {
      setData(initialData);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError("");

    Promise.all([
      api.pub.getClinic(slug),
      api.pub.listClinics().catch(() => ({ clinics: [] as ClinicBrief[] })),
    ])
      .then(([clinicRes, listRes]) => {
        if (cancelled) return;
        setData(clinicRes);
        setOtherClinics(listRes.clinics || []);
        if (!paletteOverride && !readUrlPaletteOverride()) {
          setSelectedPalette(normalizePalette(clinicRes.clinic.palette));
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError(
          err instanceof Error ? err.message : "Não foi possível carregar a página da clínica.",
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [slug, initialData, paletteOverride]);

  useEffect(() => {
    if (previewMode) return;
    const onScroll = () => setScrolled(window.scrollY > 36);
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener("scroll", onScroll);
  }, [previewMode]);

  useEffect(() => {
    if (!data || previewMode) return;
    const cityLabel = [data.clinic.city, data.clinic.state].filter(Boolean).join("/");
    document.title = cityLabel ? `${data.clinic.name} · ${cityLabel}` : data.clinic.name;
  }, [data, previewMode]);

  const handleTriggerBooking = useCallback(
    (serviceId?: string, professionalId?: string) => {
      if (onOpenBooking) {
        onOpenBooking(serviceId, professionalId);
        return;
      }
      if (!data) return;
      setBookingServiceId(serviceId || null);
      setBookingProfessionalId(professionalId || null);
      setBookingOpen(true);
    },
    [data, onOpenBooking],
  );

  const handleBookedRefresh = useCallback(() => {
    if (initialData) return;
    api.pub
      .getClinic(slug)
      .then((fresh) => setData(fresh))
      .catch(() => {});
  }, [slug, initialData]);

  const activePalette: ClinicalPalette = useMemo(() => {
    if (selectedPalette) return selectedPalette;
    return normalizePalette(data?.clinic?.palette);
  }, [selectedPalette, data?.clinic?.palette]);

  if (loading) {
    return (
      <div className="portal-page">
        <div className="portal-container">
          <div className="panel">
            <p className="page-eyebrow">Carregando clínica</p>
            <h1 className="page-title">Preparando agenda aberta...</h1>
            <p className="panel-sub">Buscando especialidades, valores e horários reais disponíveis.</p>
          </div>
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="portal-page">
        <div className="portal-container">
          <div className="panel">
            <p className="page-eyebrow">Clínica indisponível</p>
            <h1 className="page-title">Não encontramos esta página.</h1>
            <p className="panel-sub">
              {error || "Verifique o endereço ou acesse o painel administrativo."}
            </p>
            <div style={{ display: "flex", gap: "12px", flexWrap: "wrap", marginTop: "8px" }}>
              <button type="button" className="btn btn-primary" onClick={() => navigate("/")}>
                Ir para clínica principal
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => navigate("/admin")}>
                Abrir painel da clínica
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const { clinic, professionals, services, nextAvailableSlot } = data;
  const cityState = [clinic.city, clinic.state].filter(Boolean).join(", ");
  // Nota e avaliações só aparecem se a clínica tiver de verdade: nada de número inventado.
  const ratingValue = Number(clinic.googleRating || 0);
  const reviewsCount = Number(clinic.googleReviewsCount || 0);
  const temNota = ratingValue > 0 && reviewsCount > 0;
  const heroPhoto = clinic.heroImage || clinic.heroPhotoUrl || "/clinica/medico-1.webp";
  const aboutPhoto =
    clinic.aboutPhotoUrl ||
    (heroPhoto.includes("medico-1") ? "/clinica/medico-2.webp" : "/clinica/medico-1.webp");

  const nextSlotLabel = formatSlotFriendly(nextAvailableSlot);

  const marqueeItems = Array.from(
    new Set([
      ...services.slice(0, 5).map((s) => s.name),
      cityState || "Atendimento com hora marcada",
      clinic.depositRequired ? "Sinal Pix 100% abatido" : "Confirmação em 1 clique",
      "Pré-triagem digital em 2 min",
      "Nota fiscal para reembolso",
    ]),
  );

  const galleryPhotos = (() => {
    const raw = Array.isArray(clinic.gallery) ? clinic.gallery.filter((g) => g && g.url) : [];
    const merged: typeof raw = [];
    for (const item of [...raw, ...MOSAIC_FALLBACK]) {
      if (merged.length >= 5) break;
      if (!merged.some((m) => photoFamily(m.url) === photoFamily(item.url))) merged.push(item);
    }
    return merged.slice(0, 5);
  })();

  const testimonials = Array.isArray(clinic.testimonials) ? clinic.testimonials.filter((t) => t && t.text) : [];

  const faqs =
    Array.isArray(clinic.faqs) && clinic.faqs.length > 0
      ? clinic.faqs
          .map((item) => ({
            question: item.q || item.question || "",
            answer: item.a || item.answer || "",
          }))
          .filter((f) => f.question && f.answer)
      : [
          {
            question: "Por que há um sinal via Pix para reservar o horário?",
            answer:
              clinic.depositPolicy ||
              "O sinal reserva sua vaga com exclusividade, evita atrasos causados por faltas e é 100% abatido do valor da consulta no dia.",
          },
          {
            question: "Posso reagendar se tiver algum imprevisto?",
            answer:
              "Sim. Pelo link enviado no momento do agendamento você remarca em 1 clique com até 12 horas de antecedência mantendo o sinal.",
          },
          {
            question: "Vocês emitem nota fiscal para reembolso de convênio?",
            answer:
              "Sim. Emitimos nota fiscal e relatório clínico completo logo após o atendimento para solicitação de reembolso.",
          },
        ];

  const defaultWhatsAppHref = buildWhatsAppHref(
    clinic.whatsapp || clinic.phone,
    `Olá! Vi o site da ${clinic.name} e gostaria de tirar uma dúvida antes de agendar.`,
  );

  const reviewerInitials = testimonials.slice(0, 3).map((t) => getInitial(t.author || t.name));

  return (
    <div className="cl" data-palette={activePalette} id="topo">
      {/* CAPITULO 0 — NAV FLUTUANTE EM PILULA */}
      <nav
        className={`cl-nav ${scrolled ? "is-scrolled" : ""}`}
        aria-label="Navegação principal da clínica"
        style={previewMode ? { position: "sticky" } : undefined}
      >
        <a className="cl-marca" href="#topo">
          {clinic.logoUrl ? <img className="cl-marca-logo" src={clinic.logoUrl} alt="" /> : <span className="cl-marca-dot" aria-hidden="true" />}
          <span>{clinic.name}</span>
        </a>

        <div className="cl-links">
          <a href="#areas">Especialidades</a>
          <a href="#quem">Equipe</a>
          <a href="#como">Como funciona</a>
          {testimonials.length > 0 && <a href="#avaliacoes">Avaliações</a>}
          <a href="#duvidas">Dúvidas</a>
        </div>

        <button type="button" className="cl-cta" onClick={() => handleTriggerBooking()}>
          <CalendarCheck size={18} strokeWidth={2} aria-hidden="true" />
          <span>Agendar agora</span>
        </button>
      </nav>

      {/* CAPITULO 1 — HERO ASSIMETRICO */}
      <header className="cl-hero">
        <div className="cl-hero-grade">
          <div className="cl-hero-texto">
            <span className="cl-chip">
              <span className="cl-chip-dot" aria-hidden="true" />
              {nextSlotLabel
                ? `Agenda aberta · próximo livre ${nextSlotLabel}`
                : `Agenda aberta em ${cityState || "atendimento presencial"}`}
            </span>

            <h1>
              {clinic.heroHeadline ||
                `Atendimento com hora marcada de verdade em ${clinic.city || "sua cidade"}.`}
            </h1>

            <p className="cl-funcao">
              {clinic.heroSubheadline ||
                clinic.tagline ||
                "Veja os horários livres em tempo real, reserve direto no site sem fila de WhatsApp e chegue com a pré-triagem pronta."}
            </p>

            {temNota && (
            <div className="cl-prova">
              <div className="cl-rostos" aria-hidden="true">
                {reviewerInitials.map((letter, idx) => (
                  <span key={idx}>{letter}</span>
                ))}
              </div>
              <div className="cl-prova-texto">
                {renderFiveStars(ratingValue)}
                <div className="cl-prova-nota">
                  <strong>{ratingValue.toFixed(1).replace(".", ",")}</strong>
                  <span>· {formatNumberBr(reviewsCount)} avaliações reais no Google</span>
                </div>
              </div>
            </div>
            )}

            <div className="cl-acoes">
              <button type="button" className="cl-cta" onClick={() => handleTriggerBooking()}>
                <span>Agendar com horário garantido</span>
                <ArrowRight size={18} strokeWidth={2} aria-hidden="true" />
              </button>

              <a className="cl-sec" href="#areas">
                <span>Ver valores e especialidades</span>
              </a>
            </div>
          </div>

          <div className="cl-hero-foto">
            <div className="cl-moldura">
              <img
                src={heroPhoto}
                alt={`Equipe clínica da ${clinic.name}`}
                width={900}
                height={1125}
                loading="eager"
                fetchPriority="high"
                decoding="async"
              />
            </div>

            <div className="cl-flutua um">
              <span className="cl-flutua-ico" aria-hidden="true">
                <ShieldCheck size={20} strokeWidth={2} />
              </span>
              <div className="cl-flutua-texto">
                <span>{clinic.depositRequired ? "Sem atraso por faltas" : "Horário garantido"}</span>
                <strong>{clinic.depositRequired ? "Sinal Pix 100% abatido" : "Pague no dia da consulta"}</strong>
              </div>
            </div>

            <div className="cl-flutua dois">
              <span className="cl-flutua-ico" aria-hidden="true">
                {nextSlotLabel ? (
                  <Clock size={20} strokeWidth={2} />
                ) : (
                  <Phone size={20} strokeWidth={2} />
                )}
              </span>
              <div className="cl-flutua-texto">
                <span>{nextSlotLabel ? "Próximo horário livre" : "Atendimento direto"}</span>
                <strong>
                  {nextSlotLabel ? (
                    nextSlotLabel
                  ) : (
                    <a href={buildTelHref(clinic.phone)}>{clinic.phone || "Agende online"}</a>
                  )}
                </strong>
              </div>
            </div>
          </div>
        </div>
      </header>

      {/* CAPITULO 2 — FAIXA CONTINUA */}
      <div className="cl-faixa" aria-hidden="true">
        <div className="mv-trilho">
          <div className="cl-faixa-seq">
            {marqueeItems.map((item, idx) => (
              <span className="cl-faixa-item" key={`a-${idx}`}>
                {item}
              </span>
            ))}
          </div>
          <div className="cl-faixa-seq">
            {marqueeItems.map((item, idx) => (
              <span className="cl-faixa-item" key={`b-${idx}`}>
                {item}
              </span>
            ))}
          </div>
        </div>
      </div>

      <main>
        {/* CAPITULO 3 — SECAO ESCURA DE ESPECIALIDADES & VALORES */}
        <section className="cl-areas" id="areas" aria-labelledby="cl-areas-heading">
          <div className="cl-areas-dentro">
            <div className="cl-areas-titulo">
              <span className="cl-chip claro">Especialidades e valores</span>
              <h2 className="cl-h2" id="cl-areas-heading">
                Preço, duração e sinal claros antes de marcar
              </h2>
              <p className="cl-apoio">
                Nada de ficar esperando horas no WhatsApp só para descobrir quanto custa a consulta.
                Escolha o atendimento abaixo e trave seu horário em menos de 1 minuto.
              </p>

              <div className="cl-areas-nota">
                <ShieldCheck size={20} strokeWidth={2} aria-hidden="true" />
                <span>
                  {clinic.depositPolicy ||
                    "O sinal no Pix garante exclusividade na agenda e é 100% abatido no valor total no dia da consulta."}
                </span>
              </div>
            </div>

            <div className="cl-cards" data-n={services.length}>
              {services.map((service, idx) => {
                // Foto só quando a clínica pôs uma no serviço: foto genérica repetida não ajuda o paciente.
                const photo = service.photoUrl;
                return (
                  <article className={`cl-card${photo ? "" : " sem-foto"}`} key={service.id}>
                    {photo && (
                      <div className="cl-card-foto">
                        <img
                          src={photo}
                          alt={`${service.name} na ${clinic.name}`}
                          width={800}
                          height={500}
                          loading="lazy"
                          decoding="async"
                        />
                      </div>
                    )}
                    <div className="cl-card-texto">
                      {!photo && (
                        <span className="cl-card-ico" aria-hidden="true">
                          <Stethoscope size={22} strokeWidth={2} />
                        </span>
                      )}
                      <div className="cl-card-topo">
                        <span className="cl-card-num">
                          {String(idx + 1).padStart(2, "0")}
                          {service.category ? ` · ${service.category}` : ""}
                        </span>
                        <span className="cl-card-duracao">
                          <Clock size={13} strokeWidth={2} aria-hidden="true" />
                          {service.durationMin} min
                        </span>
                      </div>

                      <h3>{service.name}</h3>
                      {service.description && <p>{service.description}</p>}

                      <div className="cl-card-precos">
                        <div className="cl-card-preco-item">
                          <span>Consulta</span>
                          <strong>{formatCurrency(service.priceCents)}</strong>
                        </div>
                        <div className="cl-card-preco-item">
                          <span>Sinal Pix (abatido)</span>
                          <strong>
                            {service.depositCents > 0
                              ? formatCurrency(service.depositCents)
                              : "Sem sinal"}
                          </strong>
                        </div>
                      </div>

                      <button
                        type="button"
                        className="cl-card-btn"
                        onClick={() => handleTriggerBooking(service.id)}
                      >
                        <CalendarCheck size={17} strokeWidth={2} aria-hidden="true" />
                        <span>Agendar este atendimento</span>
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        </section>

        {/* CAPITULO 4 — QUEM VAI RECEBER VOCE + EQUIPE */}
        <section className="cl-quem" id="quem" aria-labelledby="cl-quem-heading">
          <div className="cl-quem-dentro">
            <div className="cl-quem-foto">
              <div className="cl-moldura">
                <img
                  src={aboutPhoto}
                  alt={`Atendimento clínico na ${clinic.name}`}
                  width={900}
                  height={990}
                  loading="lazy"
                  decoding="async"
                />
              </div>
              {temNota && (
                <div className="cl-selo">
                  <strong>{ratingValue.toFixed(1).replace(".", ",")}</strong>
                  <span>nota no Google · {formatNumberBr(reviewsCount)} avaliações</span>
                </div>
              )}
            </div>

            <div>
              <span className="cl-chip">Sobre a clínica</span>
              <h2 className="cl-h2" id="cl-quem-heading">
                Quem vai receber você
              </h2>
              <p className="cl-apoio">
                {clinic.specialty} com tempo real para ouvir seu histórico, revisar exames com calma
                e entregar um plano clínico claro no final da consulta.
              </p>

              <ul className="cl-fatos">
                <li>
                  <span className="cl-fatos-ico" aria-hidden="true">
                    <Check size={16} strokeWidth={2.5} />
                  </span>
                  <span>
                    <strong>Pontualidade protegida:</strong> a reserva com sinal elimina faltas e
                    evita que você espere 1 hora na recepção.
                  </span>
                </li>
                <li>
                  <span className="cl-fatos-ico" aria-hidden="true">
                    <Check size={16} strokeWidth={2.5} />
                  </span>
                  <span>
                    <strong>Pré-triagem digital em 2 minutos:</strong> o especialista já lê suas
                    queixas e medicações antes de você entrar na sala.
                  </span>
                </li>
                <li>
                  <span className="cl-fatos-ico" aria-hidden="true">
                    <Check size={16} strokeWidth={2.5} />
                  </span>
                  <span>
                    <strong>Reagendamento fácil e nota fiscal:</strong> altere seu horário em 1
                    clique com 12h de aviso e receba NF para reembolso.
                  </span>
                </li>
              </ul>
            </div>
          </div>

          {professionals.length > 0 && (
            <div className="cl-equipe-wrap">
              <div className="cl-equipe-topo">
                <div>
                  <span className="cl-chip">Corpo clínico</span>
                  <h3 className="cl-equipe-titulo" style={{ marginTop: "12px" }}>
                    Especialistas com agenda aberta nesta unidade
                  </h3>
                </div>
                <button type="button" className="cl-sec" onClick={() => handleTriggerBooking()}>
                  <span>Consultar horários da equipe</span>
                </button>
              </div>

              <div className="cl-equipe-grade">
                {professionals.map((prof, idx) => {
                  const avatar =
                    prof.avatarUrl ||
                    prof.photoUrl ||
                    (idx % 2 === 0 ? "/clinica/medico-1.webp" : "/clinica/medico-2.webp");
                  return (
                    <article className="cl-prof" key={prof.id}>
                      <div className="cl-prof-avatar">
                        <img
                          src={avatar}
                          alt={prof.name}
                          width={136}
                          height={136}
                          loading="lazy"
                          decoding="async"
                        />
                      </div>
                      <div className="cl-prof-info">
                        <h3>{prof.name}</h3>
                        <p className="cl-prof-meta">
                          {prof.role || prof.specialty || prof.title || "Especialista"}
                        </p>
                        {(prof.registry || prof.roomName) && (
                          <p className="cl-prof-reg">
                            {[prof.registry, prof.roomName].filter(Boolean).join(" · ")}
                          </p>
                        )}
                        {prof.bio && <p className="cl-prof-bio">{prof.bio}</p>}
                        <button
                          type="button"
                          className="cl-prof-cta"
                          onClick={() => handleTriggerBooking(undefined, prof.id)}
                        >
                          <CalendarCheck size={15} strokeWidth={2} aria-hidden="true" />
                          <span>Agendar com este especialista</span>
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          )}
        </section>

        {/* CAPITULO 5 — PASSO A PASSO EM ESCADA DIAGONAL */}
        <section className="cl-etapas" id="como" aria-labelledby="cl-etapas-heading">
          <div className="cl-etapas-dentro">
            <span className="cl-chip">Passo a passo</span>
            <h2 className="cl-h2" id="cl-etapas-heading" style={{ maxWidth: "15em" }}>
              Como funciona da reserva até o consultório
            </h2>

            <div className="cl-etapas-lista">
              <article className="cl-etapa">
                <div className="cl-etapa-visual" aria-hidden="true">
                  <div className="cl-mock">
                    <div className="cl-mock-top">
                      <CalendarCheck size={17} /> Horários livres
                    </div>
                    <div className="cl-mock-slots">
                      <span>08:30</span>
                      <span className="on">09:15</span>
                      <span>10:00</span>
                      <span>14:00</span>
                      <span>15:30</span>
                      <span>17:45</span>
                    </div>
                  </div>
                </div>
                <div className="cl-etapa-body">
                  <span className="cl-etapa-num">01</span>
                  <h3>Escolha o horário livre agora</h3>
                  <p>
                    Você vê a agenda real da equipe 24 horas por dia — inclusive à noite ou no
                    domingo — sem esperar resposta da recepção.
                  </p>
                </div>
              </article>

              <article className="cl-etapa">
                <div className="cl-etapa-visual" aria-hidden="true">
                  <div className="cl-mock">
                    <div className="cl-mock-top">
                      <QrCode size={17} /> Sinal no Pix
                    </div>
                    <div className="cl-mock-pix">
                      <span className="cl-mock-qr" />
                      <div>
                        <strong>{services[0]?.depositCents ? formatCurrency(services[0].depositCents) : "Sinal"}</strong>
                        <small>abatido na consulta</small>
                      </div>
                    </div>
                    <span className="cl-mock-ok">
                      <Check size={14} /> Horário reservado
                    </span>
                  </div>
                </div>
                <div className="cl-etapa-body">
                  <span className="cl-etapa-num">02</span>
                  <h3>Confirme com sinal Pix abatido</h3>
                  <p>
                    O QR Code Pix trava sua vaga imediatamente. O valor pago é descontado
                    integralmente da sua consulta no dia do atendimento.
                  </p>
                </div>
              </article>

              <article className="cl-etapa">
                <div className="cl-etapa-visual" aria-hidden="true">
                  <div className="cl-mock">
                    <div className="cl-mock-top">
                      <ClipboardCheck size={17} /> Pré-triagem
                    </div>
                    <div className="cl-mock-lista">
                      <div>
                        <i>
                          <Check size={12} />
                        </i>
                        <b />
                      </div>
                      <div>
                        <i>
                          <Check size={12} />
                        </i>
                        <b style={{ maxWidth: "70%" }} />
                      </div>
                      <div>
                        <i>
                          <Check size={12} />
                        </i>
                        <b style={{ maxWidth: "85%" }} />
                      </div>
                    </div>
                    <small>Pronta em 2 minutos, no celular</small>
                  </div>
                </div>
                <div className="cl-etapa-body">
                  <span className="cl-etapa-num">03</span>
                  <h3>Pré-triagem rápida e consulta no horário</h3>
                  <p>
                    Você responde sua ficha em 2 minutos no celular e entra no consultório com o
                    especialista já por dentro da sua história.
                  </p>
                </div>
              </article>
            </div>
          </div>
        </section>

        {/* CAPITULO 6 — MOSAICO FOTOGRAFICO */}
        <section aria-label="Estrutura da clínica">
          <div className="cl-mosaico">
            {galleryPhotos.map((photo, idx) => (
              <figure key={`mosaic-${idx}`}>
                <img
                  src={photo.url}
                  alt={photo.caption || `Ambiente da ${clinic.name}`}
                  width={idx === 0 ? 1200 : 600}
                  height={idx === 0 ? 750 : 600}
                  loading="lazy"
                  decoding="async"
                />
              </figure>
            ))}
          </div>
        </section>

        {/* CAPITULO 7 — AVALIACOES REAIS NO GOOGLE (só com depoimentos de verdade) */}
        {testimonials.length > 0 && (
        <section className="cl-depo" id="avaliacoes" aria-labelledby="cl-depo-heading">
          <div className="cl-depo-dentro">
            <div className="cl-depo-topo">
              <span className="cl-chip">Avaliações no Google</span>
              <h2 className="cl-h2" id="cl-depo-heading">
                Quem já passou por aqui conta como foi
              </h2>
              {temNota && (
                <p className="cl-apoio">
                  Nota {ratingValue.toFixed(1).replace(".", ",")} de 5 em {formatNumberBr(reviewsCount)} avaliações no Google.
                </p>
              )}
            </div>

            <div className="cl-depo-lista" data-n={testimonials.length}>
              {testimonials.slice(0, 3).map((item, idx) => {
                const author = item.author || item.name || "Paciente";
                const isFeatured = idx === 0 || Boolean(item.highlight);
                return (
                  <figure className={isFeatured ? "grande" : undefined} key={`depo-${idx}`}>
                    <div>
                      {renderFiveStars(item.rating || 5)}
                      <blockquote>“{item.text}”</blockquote>
                    </div>
                    <figcaption>
                      <i className="cl-depo-inicial" aria-hidden="true">
                        {getInitial(author)}
                      </i>
                      <div className="cl-depo-autor">
                        <strong>{author}</strong>
                        <span>{item.role || "Paciente · Google"}</span>
                      </div>
                    </figcaption>
                  </figure>
                );
              })}
            </div>
          </div>
        </section>
        )}

        {/* CAPITULO 8 — FAQ INTERATIVO */}
        <section className="cl-faq" id="duvidas" aria-labelledby="cl-faq-heading">
          <div className="cl-faq-dentro">
            <div className="cl-faq-lado">
              <span className="cl-chip">Dúvidas</span>
              <h2 className="cl-h2" id="cl-faq-heading">
                Perguntas frequentes
              </h2>
              <div className="cl-faq-cartao sem-foto">
                <div>
                  <p>Ficou alguma dúvida sobre convênio, preparo ou horários?</p>
                  <a
                    className="cl-cta"
                    href={defaultWhatsAppHref}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <MessageCircle size={18} strokeWidth={2} aria-hidden="true" />
                    <span>Falar no WhatsApp</span>
                  </a>
                </div>
              </div>
            </div>

            <div className="cl-faq-lista">
              {faqs.map((faq, idx) => (
                <details key={`faq-${idx}`} open={idx === 0}>
                  <summary>
                    <span>{faq.question}</span>
                    <span className="cl-faq-plus" aria-hidden="true">
                      <Plus size={18} strokeWidth={2.2} />
                    </span>
                  </summary>
                  <p>{faq.answer}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* CAPITULO 9 — RODAPE DE CONVERSAO */}
        <section className="cl-final" id="contato" aria-labelledby="cl-final-heading">
          <div className="cl-final-fundo" aria-hidden="true">
            <img
              src="/clinica/06.webp"
              alt=""
              width={1400}
              height={900}
              loading="lazy"
              decoding="async"
            />
          </div>

          <div className="cl-final-dentro">
            <span className="cl-chip claro">Agenda aberta 24h</span>
            <h2 id="cl-final-heading">
              Reserve seu horário agora, sem esperar resposta no WhatsApp
            </h2>
            <p className="cl-apoio">
              Escolha o melhor dia, garanta sua vaga com sinal Pix abatido na consulta e receba
              confirmação imediata.
            </p>

            <div className="cl-final-acoes">
              <button
                type="button"
                className="cl-cta-claro"
                onClick={() => handleTriggerBooking()}
              >
                <CalendarCheck size={19} strokeWidth={2} aria-hidden="true" />
                <span>Agendar consulta agora</span>
              </button>

              <a
                className="cl-cta-escuro-sec"
                href={defaultWhatsAppHref}
                target="_blank"
                rel="noopener noreferrer"
              >
                <MessageCircle size={18} strokeWidth={2} aria-hidden="true" />
                <span>Tirar dúvida no WhatsApp</span>
              </a>
            </div>

            <div className="cl-dados">
              <div>
                <Phone size={22} strokeWidth={2} className="cl-dados-ico" aria-hidden="true" />
                <p>
                  <b>Telefone & WhatsApp</b>
                  <span>
                    <a href={buildTelHref(clinic.phone)}>{clinic.phone || "Consulte online"}</a>
                  </span>
                </p>
              </div>

              <div>
                <MapPin size={22} strokeWidth={2} className="cl-dados-ico" aria-hidden="true" />
                <p>
                  <b>Endereço</b>
                  <span>
                    {[clinic.address, cityState].filter(Boolean).join(" · ")}{" "}
                    {clinic.mapsUrl && (
                      <>
                        ·{" "}
                        <a href={clinic.mapsUrl} target="_blank" rel="noopener noreferrer">
                          Como chegar
                        </a>
                      </>
                    )}
                  </span>
                </p>
              </div>

              <div>
                <Clock size={22} strokeWidth={2} className="cl-dados-ico" aria-hidden="true" />
                <p>
                  <b>Horário de atendimento</b>
                  <span>
                    {clinic.openingHoursLabel || "Segunda a sexta, 8h às 19h · Sábado, 8h às 13h"}
                  </span>
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* RODAPE INSTITUCIONAL + SELETORES DISCRETOS DE PALETA E UNIDADE */}
      <footer className="cl-rodape">
        <div className="cl-rodape-dentro">
          <div>
            <p className="cl-rodape-nome">{clinic.name}</p>
            <p>{[clinic.specialty, cityState].filter(Boolean).join(" · ")}</p>
          </div>

          <div className="cl-rodape-tools" role="group" aria-label="Paletas curadas da clínica">
            {PALETTE_OPTIONS.map((pal) => (
              <button
                key={pal.id}
                type="button"
                className={`cl-palette-pill ${activePalette === pal.id ? "is-active" : ""}`}
                onClick={() => setSelectedPalette(pal.id)}
                aria-pressed={activePalette === pal.id}
              >
                <span>{pal.label}</span>
              </button>
            ))}
          </div>

          {!previewMode && (
            <div className="cl-rodape-tools">
              {otherClinics.length > 1 &&
                otherClinics.map((item) => (
                  <a
                    key={item.id}
                    href={`/c/${item.slug}`}
                    className={`cl-palette-pill ${item.slug === clinic.slug ? "is-active" : ""}`}
                    onClick={(e) => {
                      e.preventDefault();
                      setSelectedPalette(null);
                      navigate(`/c/${item.slug}`);
                    }}
                  >
                    <span>{item.name}</span>
                  </a>
                ))}

              <a
                href="/admin"
                className="cl-palette-pill"
                onClick={(e) => {
                  e.preventDefault();
                  navigate("/admin");
                }}
              >
                <LayoutDashboard size={15} strokeWidth={2} aria-hidden="true" />
                <span>Painel da clínica</span>
              </a>
            </div>
          )}
        </div>
      </footer>

      {/* BARRA FIXA MOBILE */}
      {!previewMode && (
        <div className="cl-barra">
          <button type="button" className="cl-cta" onClick={() => handleTriggerBooking()}>
            <CalendarCheck size={18} strokeWidth={2} aria-hidden="true" />
            <span>Agendar consulta</span>
          </button>
        </div>
      )}

      {/* WIDGET DE AGENDAMENTO DIRETO EM 4 PASSOS + PIX ANTI-FALTA + ICS */}
      {!onOpenBooking && bookingOpen && (
        <Suspense fallback={null}>
          <BookingDrawer
            open={bookingOpen}
            clinic={clinic}
            services={services}
            professionals={professionals}
            initialServiceId={bookingServiceId}
            initialProfessionalId={bookingProfessionalId}
            onClose={() => setBookingOpen(false)}
            onBooked={handleBookedRefresh}
          />
        </Suspense>
      )}
    </div>
  );
};
