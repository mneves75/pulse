import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  CircleExclamationPoint,
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  CircleCheck,
  ClipboardCheck,
  PenLine,
  HeartPulse,
  LoaderCircle,
  Lock,
  ShieldCheck,
} from "lucide-react";
import { PulsoLogo } from "../components/PulsoLogo";
import {
  api,
  formatDateBr,
  formatTimeBr,
  type PublicTriageResponse,
} from "../lib/api";
import { navigate } from "../lib/router";

interface TriagePageProps {
  token: string;
}

const DURATION_PRESETS = [
  "Hoje / início agudo",
  "Alguns dias",
  "Algumas semanas",
  "Meses ou recorrente",
  "Revisão / prevenção",
];

const CONDITION_OPTIONS = [
  "Hipertensão",
  "Diabetes",
  "Asma / respiratório",
  "Cardiopatia",
  "Alteração de tireoide",
  "Ansiedade / sono",
  "Gastrite / refluxo",
  "Enxaqueca",
];

const BLOOD_TYPES = ["Não sei", "A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"];

function normalizePalette(raw?: string): string {
  const v = String(raw || "azul").toLowerCase();
  if (v === "verde" || v === "botanico") return "verde";
  if (v === "grafite" || v === "editorial") return "grafite";
  return "azul";
}

function formatCpfMask(raw: string): string {
  const digits = raw.replace(/\D/g, "").slice(0, 11);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 3)}.${digits.slice(3)}`;
  if (digits.length <= 9) return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6)}`;
  return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
}

function describePain(level: number | null): string {
  if (level === null) return "Toque em um número para informar se há dor ou desconforto.";
  if (level === 0) return "0 — Sem dor ou desconforto no momento.";
  if (level <= 3) return `${level} — Desconforto leve.`;
  if (level <= 6) return `${level} — Dor moderada que incomoda no dia a dia.`;
  if (level <= 8) return `${level} — Dor forte.`;
  return `${level} — Dor intensa que limita atividades.`;
}

export const TriagePage: React.FC<TriagePageProps> = ({ token }) => {
  const [data, setData] = useState<PublicTriageResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // Campos da ficha de pre-triagem
  const [chiefComplaint, setChiefComplaint] = useState("");
  const [symptomsDuration, setSymptomsDuration] = useState("");
  const [painLevel, setPainLevel] = useState<number | null>(null);
  const [allergies, setAllergies] = useState("");
  const [medications, setMedications] = useState("");
  const [bloodType, setBloodType] = useState("Não sei");
  const [conditions, setConditions] = useState<string[]>([]);
  const [pregnant, setPregnant] = useState(false);
  const [smoker, setSmoker] = useState(false);
  const [cpf, setCpf] = useState("");
  const [birthDate, setBirthDate] = useState("");
  const [surgeries, setSurgeries] = useState("");
  const [consentLgpd, setConsentLgpd] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [completedAt, setCompletedAt] = useState<string | null>(null);
  const [editing, setEditing] = useState(true);

  const loadTriage = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await api.pub.getTriage(token);
      setData(res);

      const saved = res.patient.triage || {};
      setChiefComplaint(
        res.appointment.chiefComplaint || res.patient.chiefComplaint || saved.chiefComplaint || "",
      );
      setSymptomsDuration(saved.symptomsDuration || "");
      setPainLevel(typeof saved.painLevel === "number" ? saved.painLevel : null);
      setAllergies(res.patient.allergies || saved.allergies || "");
      setMedications(res.patient.medications || saved.medications || "");
      setBloodType(res.patient.bloodType || saved.bloodType || "Não sei");
      setConditions(Array.isArray(saved.conditions) ? saved.conditions : []);
      setPregnant(Boolean(saved.pregnant));
      setSmoker(Boolean(saved.smoker));
      setCpf(res.patient.cpf ? formatCpfMask(res.patient.cpf) : "");
      setBirthDate(res.patient.birthDate || "");
      setSurgeries(saved.surgeries || "");
      setConsentLgpd(saved.consentLgpd === true);

      if (res.appointment.triageCompletedAt) {
        setCompletedAt(res.appointment.triageCompletedAt);
        setEditing(false);
      } else {
        setCompletedAt(null);
        setEditing(true);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Link de pré-triagem não encontrado ou expirado.",
      );
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadTriage();
  }, [loadTriage]);

  useEffect(() => {
    if (data?.clinic?.name) {
      document.title = `Pré-triagem digital · ${data.clinic.name}`;
    }
  }, [data?.clinic?.name]);

  const toggleCondition = (label: string) => {
    setConditions((prev) =>
      prev.includes(label) ? prev.filter((item) => item !== label) : [...prev, label],
    );
  };

  const progressPct = useMemo(() => {
    let score = 0;
    if (chiefComplaint.trim().length >= 3) score += 35;
    if (symptomsDuration.trim().length > 0) score += 15;
    if (painLevel !== null) score += 10;
    if (allergies.trim().length > 0) score += 15;
    if (medications.trim().length > 0) score += 15;
    if (consentLgpd) score += 10;
    return Math.min(100, score);
  }, [chiefComplaint, symptomsDuration, painLevel, allergies, medications, consentLgpd]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitError("");

    if (chiefComplaint.trim().length < 3) {
      setSubmitError("Descreva em poucas palavras o motivo principal da sua consulta.");
      return;
    }
    if (!consentLgpd) {
      setSubmitError("Marque a autorização de privacidade LGPD para enviar sua pré-triagem.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.pub.postTriage(token, {
        chiefComplaint: chiefComplaint.trim(),
        symptomsDuration: symptomsDuration.trim(),
        painLevel,
        allergies: allergies.trim(),
        medications: medications.trim(),
        bloodType: bloodType === "Não sei" ? "" : bloodType,
        conditions,
        pregnant,
        smoker,
        cpf: cpf.trim(),
        birthDate: birthDate.trim(),
        surgeries: surgeries.trim(),
        consentLgpd,
      });
      setCompletedAt(res.triageCompletedAt || new Date().toISOString());
      setEditing(false);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : "Não foi possível salvar a pré-triagem agora.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const palette = normalizePalette(data?.clinic?.palette);

  if (loading) {
    return (
      <div className="cl cl-pt" data-palette="azul">
        <div className="cl-pt-wrap cl-pt-wrap--narrow">
          <div className="cl-pt-sheet cl-pt-empty">
            <LoaderCircle size={28} className="cl-spin" aria-hidden="true" />
            <h1 className="cl-pt-sec-title">Abrindo sua ficha de pré-triagem...</h1>
            <p className="cl-pt-sub">Conectando com o prontuário seguro da clínica.</p>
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
            <h1 className="cl-pt-sec-title">Ficha de pré-triagem indisponível</h1>
            <p className="cl-pt-sub">{error || "Não encontramos esta ficha."}</p>
            <button type="button" className="cl-cta" onClick={() => navigate("/")}>
              <span>Ir para a página da clínica</span>
              <ArrowRight size={18} />
            </button>
          </div>
        </div>
      </div>
    );
  }

  const { appointment, clinic, professional, patient } = data;
  const firstName = String(patient.name || "Paciente").trim().split(/\s+/)[0];
  const confirmLink = appointment.confirmToken ? `/confirmar/${appointment.confirmToken}` : null;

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
                Pré-triagem digital · Prontuário protegido
              </span>
            </span>
          </button>

          <button
            type="button"
            className="cl-pt-back"
            onClick={() => navigate(confirmLink || `/c/${clinic.slug}`)}
          >
            <ArrowLeft size={16} />
            <span>{confirmLink ? "Minha consulta" : "Site da clínica"}</span>
          </button>
        </div>
      </header>

      <main className="cl-pt-wrap cl-pt-wrap--narrow">
        <section className="cl-pt-hero">
          <div className="cl-pt-hero-text">
            <p className="cl-pt-eyebrow">Anamnese rápida · ~2 minutos</p>
            <h1 className="cl-pt-title">Prepare sua consulta, {firstName}.</h1>
            <p className="cl-pt-sub">
              Suas respostas vão direto para o prontuário de <strong>{professional.name}</strong>{" "}
              antes de você entrar na sala — sem prancheta de papel na recepção.
            </p>
          </div>
          <span className="cl-pt-status cl-pt-status--info">
            <Calendar size={15} />
            <span className="mono">
              {formatDateBr(appointment.startsAt)} · {formatTimeBr(appointment.startsAt)}
            </span>
          </span>
        </section>

        {!editing && completedAt ? (
          <section className="cl-pt-sheet" aria-label="Pré-triagem concluída">
            <div className="cl-pt-banner cl-pt-banner--ok">
              <CircleCheck size={20} style={{ flex: "none", marginTop: 2 }} />
              <span>
                <strong>Pré-triagem salva direto no prontuário!</strong> Recebida em{" "}
                {formatDateBr(completedAt)} às {formatTimeBr(completedAt)}. {professional.name} já
                terá seu resumo antes da chamada.
              </span>
            </div>

            <div className="cl-pt-meta-list">
              <div className="cl-pt-meta-item" style={{ gridColumn: "1 / -1" }}>
                <span className="cl-pt-meta-label">Motivo principal</span>
                <span className="cl-pt-meta-val">{chiefComplaint}</span>
                {symptomsDuration && (
                  <span className="cl-pt-hint">Tempo de sintomas: {symptomsDuration}</span>
                )}
              </div>

              <div className="cl-pt-meta-item">
                <span className="cl-pt-meta-label">Alergias</span>
                <span className="cl-pt-meta-val">{allergies || "Nenhuma informada"}</span>
              </div>

              <div className="cl-pt-meta-item">
                <span className="cl-pt-meta-label">Medicações em uso</span>
                <span className="cl-pt-meta-val">{medications || "Nenhuma informada"}</span>
              </div>

              {painLevel !== null && (
                <div className="cl-pt-meta-item">
                  <span className="cl-pt-meta-label">Escala de dor</span>
                  <span className="cl-pt-meta-val mono">{painLevel} / 10</span>
                </div>
              )}

              {conditions.length > 0 && (
                <div className="cl-pt-meta-item">
                  <span className="cl-pt-meta-label">Condições informadas</span>
                  <span className="cl-pt-meta-val">{conditions.join(", ")}</span>
                </div>
              )}
            </div>

            <hr className="cl-pt-divider" />

            <div className="cl-pt-actions">
              {confirmLink && (
                <button
                  type="button"
                  className="cl-cta"
                  onClick={() => navigate(confirmLink)}
                >
                  <ClipboardCheck size={18} />
                  <span>Voltar à confirmação da consulta</span>
                </button>
              )}
              <button
                type="button"
                className="cl-sec"
                onClick={() => setEditing(true)}
              >
                <PenLine size={17} />
                <span>Atualizar respostas</span>
              </button>
            </div>
          </section>
        ) : (
          <form className="cl-pt-sheet" onSubmit={(e) => void handleSubmit(e)} noValidate>
            <div className="cl-pt-progress" aria-label="Progresso do preenchimento">
              <div className="cl-pt-progress-head">
                <span>Preenchimento da ficha clínica</span>
                <span className="mono">{progressPct}%</span>
              </div>
              <div className="cl-pt-progress-track">
                <div
                  className="cl-pt-progress-fill"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>

            {submitError && (
              <div role="alert" className="cl-pt-banner cl-pt-banner--err">
                <CircleExclamationPoint size={18} style={{ flex: "none", marginTop: 2 }} />
                <span>{submitError}</span>
              </div>
            )}

            {/* SECAO 01 */}
            <div className="cl-pt-sec-head">
              <h2 className="cl-pt-sec-title">Motivo da consulta</h2>
              <span className="cl-pt-sec-num">01 / 03</span>
            </div>

            <div className="cl-pt-field-grid">
              <div className="cl-pt-field cl-pt-field--full">
                <label htmlFor="triage-complaint" className="cl-pt-label">
                  O que motivou sua consulta hoje? *
                </label>
                <textarea
                  id="triage-complaint"
                  className="cl-pt-textarea"
                  value={chiefComplaint}
                  onChange={(e) => setChiefComplaint(e.target.value)}
                  placeholder="Ex.: dor de cabeça frequente à tarde, revisão anual de exames, avaliação de sensibilidade dentária..."
                  required
                />
              </div>

              <div className="cl-pt-field cl-pt-field--full">
                <span className="cl-pt-label">Há quanto tempo percebe isso?</span>
                <div className="cl-pt-chips-grid">
                  {DURATION_PRESETS.map((preset) => {
                    const active = symptomsDuration === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        className="cl-pt-toggle-chip"
                        aria-pressed={active}
                        onClick={() => setSymptomsDuration(active ? "" : preset)}
                      >
                        {active && <Check size={15} />}
                        <span>{preset}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="cl-pt-field cl-pt-field--full">
                <span className="cl-pt-label">Nível de dor ou desconforto atual (0 a 10)</span>
                <div className="cl-pt-pain-scale" role="group" aria-label="Escala de dor de 0 a 10">
                  {Array.from({ length: 11 }, (_, idx) => (
                    <button
                      key={idx}
                      type="button"
                      className="cl-pt-pain-btn"
                      aria-pressed={painLevel === idx}
                      onClick={() => setPainLevel(painLevel === idx ? null : idx)}
                    >
                      {idx}
                    </button>
                  ))}
                </div>
                <span className="cl-pt-hint">{describePain(painLevel)}</span>
              </div>
            </div>

            <hr className="cl-pt-divider" />

            {/* SECAO 02 */}
            <div className="cl-pt-sec-head">
              <h2 className="cl-pt-sec-title">Segurança clínica</h2>
              <span className="cl-pt-sec-num">02 / 03</span>
            </div>

            <div className="cl-pt-field-grid">
              <div className="cl-pt-field cl-pt-field--full">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <label htmlFor="triage-allergies" className="cl-pt-label">
                    Alergias a medicamentos, látex ou alimentos
                  </label>
                  <button
                    type="button"
                    className="cl-pt-ghost-btn"
                    style={{ minHeight: 36, fontSize: "var(--fs-xs)" }}
                    onClick={() => setAllergies("Nenhuma alergia conhecida")}
                  >
                    Marcar nenhuma
                  </button>
                </div>
                <input
                  id="triage-allergies"
                  type="text"
                  className="cl-pt-input"
                  value={allergies}
                  onChange={(e) => setAllergies(e.target.value)}
                  placeholder="Ex.: dipirona, penicilina, camarão — ou 'Nenhuma'"
                />
              </div>

              <div className="cl-pt-field cl-pt-field--full">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <label htmlFor="triage-meds" className="cl-pt-label">
                    Medicações ou suplementos em uso contínuo
                  </label>
                  <button
                    type="button"
                    className="cl-pt-ghost-btn"
                    style={{ minHeight: 36, fontSize: "var(--fs-xs)" }}
                    onClick={() => setMedications("Não uso medicação contínua")}
                  >
                    Não uso nenhum
                  </button>
                </div>
                <input
                  id="triage-meds"
                  type="text"
                  className="cl-pt-input"
                  value={medications}
                  onChange={(e) => setMedications(e.target.value)}
                  placeholder="Ex.: Losartana 50mg manhã, Vitamina D 2000 UI..."
                />
              </div>

              <div className="cl-pt-field">
                <label htmlFor="triage-blood" className="cl-pt-label">
                  Tipo sanguíneo
                </label>
                <select
                  id="triage-blood"
                  className="cl-pt-select"
                  value={bloodType}
                  onChange={(e) => setBloodType(e.target.value)}
                >
                  {BLOOD_TYPES.map((bt) => (
                    <option key={bt} value={bt}>
                      {bt}
                    </option>
                  ))}
                </select>
              </div>

              <div className="cl-pt-field">
                <span className="cl-pt-label">Indicadores rápidos</span>
                <div className="cl-pt-chips-grid">
                  <button
                    type="button"
                    className="cl-pt-toggle-chip"
                    aria-pressed={pregnant}
                    onClick={() => setPregnant((v) => !v)}
                  >
                    {pregnant && <Check size={15} />}
                    <span>Gestante / lactante</span>
                  </button>
                  <button
                    type="button"
                    className="cl-pt-toggle-chip"
                    aria-pressed={smoker}
                    onClick={() => setSmoker((v) => !v)}
                  >
                    {smoker && <Check size={15} />}
                    <span>Fumante</span>
                  </button>
                </div>
              </div>

              <div className="cl-pt-field cl-pt-field--full">
                <span className="cl-pt-label">Condições de saúde acompanhadas (toque nas que se aplicam)</span>
                <div className="cl-pt-chips-grid">
                  {CONDITION_OPTIONS.map((item) => {
                    const active = conditions.includes(item);
                    return (
                      <button
                        key={item}
                        type="button"
                        className="cl-pt-toggle-chip"
                        aria-pressed={active}
                        onClick={() => toggleCondition(item)}
                      >
                        {active && <Check size={15} />}
                        <span>{item}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <hr className="cl-pt-divider" />

            {/* SECAO 03 */}
            <div className="cl-pt-sec-head">
              <h2 className="cl-pt-sec-title">Cadastro rápido (opcional)</h2>
              <span className="cl-pt-sec-num">03 / 03</span>
            </div>

            <div className="cl-pt-field-grid">
              <div className="cl-pt-field">
                <label htmlFor="triage-cpf" className="cl-pt-label">
                  CPF (para recibo ou nota fiscal)
                </label>
                <input
                  id="triage-cpf"
                  type="text"
                  inputMode="numeric"
                  className="cl-pt-input mono"
                  value={cpf}
                  onChange={(e) => setCpf(formatCpfMask(e.target.value))}
                  placeholder="000.000.000-00"
                />
              </div>

              <div className="cl-pt-field">
                <label htmlFor="triage-birth" className="cl-pt-label">
                  Data de nascimento
                </label>
                <input
                  id="triage-birth"
                  type="date"
                  className="cl-pt-input"
                  value={birthDate}
                  onChange={(e) => setBirthDate(e.target.value)}
                />
              </div>

              <div className="cl-pt-field cl-pt-field--full">
                <label htmlFor="triage-surgeries" className="cl-pt-label">
                  Cirurgias ou internações relevantes
                </label>
                <textarea
                  id="triage-surgeries"
                  className="cl-pt-textarea"
                  style={{ minHeight: 74 }}
                  value={surgeries}
                  onChange={(e) => setSurgeries(e.target.value)}
                  placeholder="Se nunca passou por cirurgias relevantes, pode deixar em branco."
                />
              </div>
            </div>

            <label className="cl-pt-check-row">
              <input
                type="checkbox"
                checked={consentLgpd}
                onChange={(e) => setConsentLgpd(e.target.checked)}
              />
              <span style={{ fontSize: "var(--fs-sm)", lineHeight: 1.45 }}>
                <strong>Privacidade (LGPD):</strong> estes dados ficam com a equipe de{" "}
                <strong>{clinic.name}</strong> e servem só para o meu atendimento e o meu
                prontuário. Não são vendidos nem usados para propaganda. Li o{" "}
                <a href="/privacidade.html" target="_blank" rel="noopener noreferrer">aviso de privacidade</a>.
              </span>
            </label>

            <div className="cl-pt-actions">
              <button
                type="submit"
                className="cl-cta"
                disabled={submitting}
              >
                {submitting ? (
                  <LoaderCircle size={18} className="cl-spin" />
                ) : (
                  <HeartPulse size={18} />
                )}
                <span>Enviar pré-triagem ao profissional</span>
              </button>
              {completedAt && (
                <button
                  type="button"
                  className="cl-sec"
                  onClick={() => setEditing(false)}
                >
                  Cancelar edição
                </button>
              )}
            </div>

            <p className="cl-pt-hint" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Lock size={13} />
              <span>
                Seus dados ficam vinculados apenas à consulta de {appointment.title} na {clinic.name}.
              </span>
              <ShieldCheck size={13} />
            </p>
          </form>
        )}
      </main>
    </div>
  );
};
