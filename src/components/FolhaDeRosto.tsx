import React, { useEffect, useMemo, useState } from "react";
import { Droplet } from "lucide-react";
import { ProblemasPanel } from "./ProblemasPanel";
import { ClinicIcon } from "./ClinicStat";
import { api, type Exame } from "../lib/api";
import { hasOdontoContent, type OdontoData } from "../lib/especialidades";
import { SpecialtySummary } from "./especialidades/SpecialtySummary";
import { EXAME_STATUS_LABEL } from "../lib/exames-utils";

export interface FolhaNote {
  id: string;
  createdAt: string;
  professionalName?: string;
  type?: string;
  subjective?: string;
  assessment?: string;
  plan?: string;
  cidCode?: string;
  cidLabel?: string;
  prescription?: Array<{ drug?: string; medication?: string; dosage: string; instructions: string }>;
  specialtyData?: OdontoData;
}

function dataCurta(iso: string) {
  return new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "short", year: "2-digit" });
}

/**
 * Folha de rosto: o resumo que o profissional ve antes de atender.
 * Alergias, problemas ativos (CIDs), remedios, exames, odontograma atual e ultimos atendimentos.
 */
export const FolhaDeRosto: React.FC<{
  patientId: string;
  allergies?: string;
  medications?: string;
  bloodType?: string;
  notes: FolhaNote[];
  onOpenTab: (tab: "prontuario" | "exames") => void;
  /** Quem atende marca resolvido/voltou; a auxiliar só vê. */
  canEditProblems?: boolean;
}> = ({ patientId, allergies, medications, bloodType, notes, onOpenTab, canEditProblems = false }) => {
  const [exams, setExams] = useState<Exame[]>([]);
  useEffect(() => {
    api.fila
      .exames({ patientId })
      .then((r) => setExams(r.exams))
      .catch(() => setExams([]));
  }, [patientId]);

  const sorted = useMemo(() => [...notes].sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [notes]);

  const remedios = useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ name: string; dose: string; date: string }> = [];
    for (const n of sorted) {
      for (const r of n.prescription || []) {
        const name = (r.medication || r.drug || "").trim();
        if (!name || seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        out.push({ name, dose: [r.dosage, r.instructions].filter(Boolean).join(" · "), date: n.createdAt });
      }
    }
    return out.slice(0, 8);
  }, [sorted]);

  // Odontograma atual: a evolução mais recente que tem dente marcado ou anamnese.
  const ultimoOdonto = useMemo(() => sorted.find((n) => hasOdontoContent(n.specialtyData)) || null, [sorted]);

  const realAllergy = allergies && !/^(nenhum|nega|nkda|sem alerg)/i.test(allergies.trim()) ? allergies : "";
  const examesAbertos = exams.filter((e) => e.status !== "entregue");

  return (
    <div className="fr-grid">
      <section className={`fr-card fr-alerta${realAllergy ? " is-hot" : ""}`}>
        <header>
          <ClinicIcon name="warningCircle" tone={realAllergy ? "rosa" : "grafite"} size={34} /> Alergias
        </header>
        <p className="fr-big">{realAllergy || allergies || "Não informado"}</p>
        {bloodType && (
          <p className="fr-sub">
            <Droplet size={13} /> Tipo sanguíneo {bloodType}
          </p>
        )}
      </section>

      <section className="fr-card">
        <header>
          <ClinicIcon name="heartbeat" tone="azul" size={34} /> Problemas e condições
        </header>
        <ProblemasPanel patientId={patientId} canEdit={canEditProblems} compact refreshKey={notes.length} />
      </section>

      <section className="fr-card">
        <header>
          <ClinicIcon name="pill" tone="lilas" size={34} /> Medicamentos
        </header>
        {medications && <p className="fr-sub fr-uso">Em uso: {medications}</p>}
        {remedios.length === 0 ? (
          !medications && <p className="fr-empty">Nenhuma receita registrada.</p>
        ) : (
          <ul className="fr-list">
            {remedios.map((r) => (
              <li key={r.name}>
                <span className="fr-text">
                  <strong>{r.name}</strong>
                  {r.dose && <em> {r.dose}</em>}
                </span>
                <span className="fr-meta">{dataCurta(r.date)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="fr-card">
        <header>
          <ClinicIcon name="flask" tone="agua" size={34} /> Exames
          <button type="button" className="fr-link" onClick={() => onOpenTab("exames")}>
            ver todos
          </button>
        </header>
        {examesAbertos.length === 0 ? (
          <p className="fr-empty">Nenhum exame em aberto.</p>
        ) : (
          <ul className="fr-list">
            {examesAbertos.slice(0, 6).map((e) => (
              <li key={e.id}>
                <span className={`ex-dot s-${e.status}`} aria-hidden="true" />
                <span className="fr-text">{e.name}</span>
                <span className={`ex-status s-${e.status}`}>{EXAME_STATUS_LABEL[e.status].split(" · ")[0]}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="fr-card">
        <header>
          <ClinicIcon name="tooth" tone="menta" size={34} /> Odontograma atual
          <button type="button" className="fr-link" onClick={() => onOpenTab("prontuario")}>
            ir ao prontuário
          </button>
        </header>
        {!ultimoOdonto ? (
          <p className="fr-empty">Nenhum dente marcado ainda.</p>
        ) : (
          <>
            <SpecialtySummary specialtyData={ultimoOdonto.specialtyData} />
            <p className="fr-meta-line">
              {dataCurta(ultimoOdonto.createdAt)}
              {ultimoOdonto.professionalName ? ` · ${ultimoOdonto.professionalName}` : ""}
            </p>
          </>
        )}
      </section>

      <section className="fr-card fr-wide">
        <header>
          <ClinicIcon name="stethoscope" tone="azul" size={34} /> Últimos atendimentos
          <button type="button" className="fr-link" onClick={() => onOpenTab("prontuario")}>
            abrir prontuário
          </button>
        </header>
        {sorted.length === 0 ? (
          <p className="fr-empty">Primeiro atendimento deste paciente.</p>
        ) : (
          <ol className="fr-timeline">
            {sorted.slice(0, 4).map((n) => (
              <li key={n.id}>
                <span className="fr-when">{dataCurta(n.createdAt)}</span>
                <div>
                  <div className="fr-who">
                    {n.professionalName || "Profissional"}
                    {n.cidCode && <span className="fr-code">{n.cidCode}</span>}
                  </div>
                  <p>{n.assessment || n.subjective || n.plan || "Evolução sem texto (só odontograma ou receita)."}</p>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
};
