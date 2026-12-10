import React from "react";
import { FaceSlightlySmiling } from "lucide-react";
import { summarizeOdontoLines, type OdontoData } from "../../lib/especialidades";
import "../../styles/especialidades.css";

/** Resumo do odontograma de uma evolução (dentes com achado e anamnese). */
export const SpecialtySummary: React.FC<{ specialtyData?: OdontoData }> = ({ specialtyData }) => {
  const lines = summarizeOdontoLines(specialtyData);
  if (lines.length === 0) return null;

  return (
    <div className="esp-summary">
      <span className="esp-summary-badge">
        <FaceSlightlySmiling size={12} /> Odontograma
      </span>
      <ul className="esp-summary-list">
        {lines.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
    </div>
  );
};
