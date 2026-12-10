import React, { useMemo, useState } from "react";
import { Search, Stethoscope } from "lucide-react";
import { searchCid10Odonto } from "../lib/cid10-odonto.mjs";
import "../styles/equipes.css";
import "../styles/servicos.css";

/** Busca no CID-10 odontológico (K00–K14, S02.5, S03.2), que vem junto com o app. */
export const CidPicker: React.FC<{ code: string; name: string; onPick: (code: string, name: string) => void }> = ({ code, name, onPick }) => {
  const [q, setQ] = useState("");
  const rows = useMemo(() => (q.trim().length >= 2 ? searchCid10Odonto(q) : []), [q]);

  if (code) {
    return (
      <div className="sv-busca-on">
        <Stethoscope size={16} aria-hidden="true" />
        <span>
          <strong className="mono">{code}</strong>
          <span>{name || "CID-10"}</span>
        </span>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => onPick("", "")}>
          Trocar
        </button>
      </div>
    );
  }

  return (
    <div className="sv-busca">
      <div className="at-search">
        <Search size={15} />
        <input
          className="input"
          placeholder="Buscar CID-10: código ou nome (ex.: K02, cárie)"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Buscar CID-10"
        />
      </div>
      {rows.length > 0 && (
        <ul className="at-results">
          {rows.map((r) => (
            <li key={r.code}>
              <button
                type="button"
                onClick={() => {
                  onPick(r.code, r.label);
                  setQ("");
                }}
              >
                <span>
                  <span className="mono sv-code">{r.code}</span> {r.label}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {q.trim().length >= 2 && rows.length === 0 && <p className="field-hint">Nada encontrado no CID-10 odontológico.</p>}
    </div>
  );
};
