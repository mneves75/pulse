import React, { Suspense, lazy, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, FilePlusCorner, RotateCcw, FaceSlightlySmiling, Sparkles, Trash, X } from "lucide-react";
import {
  TOOTH_FACE_LABEL,
  TOOTH_STATUS_META,
  type OdontoData,
  type ToothEntry,
  type ToothFace,
  type ToothStatus,
} from "../../lib/especialidades";
import "../../styles/especialidades.css";

const Mouth3D = lazy(() => import("./Mouth3D").then((m) => ({ default: m.Mouth3D })));

const PERM_UPPER_R = ["18", "17", "16", "15", "14", "13", "12", "11"];
const PERM_UPPER_L = ["21", "22", "23", "24", "25", "26", "27", "28"];
const PERM_LOWER_R = ["48", "47", "46", "45", "44", "43", "42", "41"];
const PERM_LOWER_L = ["31", "32", "33", "34", "35", "36", "37", "38"];

const DEC_UPPER_R = ["55", "54", "53", "52", "51"];
const DEC_UPPER_L = ["61", "62", "63", "64", "65"];
const DEC_LOWER_R = ["85", "84", "83", "82", "81"];
const DEC_LOWER_L = ["71", "72", "73", "74", "75"];

const STATUSES: ToothStatus[] = [
  "higido",
  "carie",
  "restaurado",
  "canal",
  "extracao",
  "implante",
  "protese",
  "ausente",
];

const FACES: ToothFace[] = ["V", "M", "O", "D", "L"];

const PROC_SUGGESTIONS: Record<ToothStatus, string> = {
  higido: "",
  carie: "Restauração em resina composta",
  restaurado: "Polimento / revisão de restauração",
  canal: "Tratamento endodôntico",
  extracao: "Exodontia simples",
  implante: "Implante osseointegrável",
  protese: "Coroa / prótese fixa",
  ausente: "Avaliação protética / implante",
};

const ToothSvg: React.FC<{ entry?: ToothEntry; selected: boolean }> = ({ entry, selected }) => {
  const status = entry?.status || "higido";
  const color = TOOTH_STATUS_META[status]?.color || "#94a3b8";
  const faces = new Set<ToothFace>(entry?.faces || []);
  const fillFace = (f: ToothFace) => {
    if (status === "ausente") return "transparent";
    if (faces.size > 0) return faces.has(f) ? color : "var(--papel)";
    return status === "higido" ? "var(--papel)" : color + "33";
  };
  const stroke = selected ? "var(--tinta)" : status === "higido" ? "var(--linha)" : color;

  return (
    <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true">
      <polygon points="2,2 30,2 23,9 9,9" fill={fillFace("V")} stroke={stroke} strokeWidth="1.2" />
      <polygon points="9,23 23,23 30,30 2,30" fill={fillFace("L")} stroke={stroke} strokeWidth="1.2" />
      <polygon points="2,2 9,9 9,23 2,30" fill={fillFace("M")} stroke={stroke} strokeWidth="1.2" />
      <polygon points="30,2 30,30 23,23 23,9" fill={fillFace("D")} stroke={stroke} strokeWidth="1.2" />
      <rect x="9" y="9" width="14" height="14" fill={fillFace("O")} stroke={stroke} strokeWidth="1.2" />
      {status === "extracao" && (
        <>
          <line x1="4" y1="4" x2="28" y2="28" stroke="#991b1b" strokeWidth="2.4" />
          <line x1="28" y1="4" x2="4" y2="28" stroke="#991b1b" strokeWidth="2.4" />
        </>
      )}
      {status === "ausente" && (
        <line x1="5" y1="16" x2="27" y2="16" stroke="#64748b" strokeWidth="2" strokeDasharray="3 2" />
      )}
      {status === "canal" && <circle cx="16" cy="16" r="4" fill="#ea580c" />}
    </svg>
  );
};

export const OdontogramaPanel: React.FC<{
  value: OdontoData;
  onChange: (next: OdontoData) => void;
  historyTeeth?: Record<string, ToothEntry>;
  onCreateProposalFromTeeth?: (items: Array<{ title: string; qty: number; unitReais: string }>) => void;
}> = ({ value, onChange, historyTeeth, onCreateProposalFromTeeth }) => {
  const dentition = value.dentition || "permanente";
  const teeth = value.teeth || {};
  const anamnese = value.anamnese || {};
  const [selectedTooth, setSelectedTooth] = useState<string>("");
  const [open2d, setOpen2d] = useState(false);
  const [openAnam, setOpenAnam] = useState(false);

  const activeEntry: ToothEntry = (selectedTooth && teeth[selectedTooth]) || { status: "higido", faces: [] };

  const markedList = useMemo(
    () => Object.entries(teeth).filter(([, t]) => t && t.status !== "higido"),
    [teeth],
  );

  const anamCount = Object.values(anamnese).filter(Boolean).length;

  const updateTooth = (num: string, patch: Partial<ToothEntry>) => {
    if (!num) return;
    const cur = teeth[num] || { status: "higido", faces: [] };
    const nextEntry: ToothEntry = { ...cur, ...patch };
    const nextTeeth = { ...teeth };
    if (nextEntry.status === "higido" && !nextEntry.note && !nextEntry.procedure) {
      delete nextTeeth[num];
    } else {
      nextTeeth[num] = nextEntry;
    }
    onChange({ ...value, dentition, teeth: nextTeeth });
  };

  const toggleFace = (f: ToothFace) => {
    if (!selectedTooth) return;
    const set = new Set<ToothFace>(activeEntry.faces || []);
    if (set.has(f)) set.delete(f);
    else set.add(f);
    updateTooth(selectedTooth, { faces: Array.from(set) });
  };

  const toggleAnamnese = (key: keyof NonNullable<OdontoData["anamnese"]>) => {
    onChange({
      ...value,
      dentition,
      anamnese: { ...anamnese, [key]: !anamnese[key] },
    });
  };

  const handleLoadHistory = () => {
    if (!historyTeeth || Object.keys(historyTeeth).length === 0) return;
    onChange({ ...value, dentition, teeth: { ...historyTeeth, ...teeth } });
  };

  const handleSendToProposal = () => {
    if (!onCreateProposalFromTeeth) return;
    const items = markedList
      .filter(([, t]) => t.procedure || t.status !== "ausente")
      .map(([num, t]) => ({
        title: `Dente ${num} — ${t.procedure || PROC_SUGGESTIONS[t.status] || TOOTH_STATUS_META[t.status].label}`,
        qty: 1,
        unitReais: t.priceReais || "",
      }));
    if (items.length > 0) onCreateProposalFromTeeth(items);
  };

  const renderQuadrant = (nums: string[]) => (
    <div className="odonto-quadrant">
      {nums.map((num) => {
        const entry = teeth[num];
        const st = entry?.status || "higido";
        const meta = TOOTH_STATUS_META[st];
        return (
          <button
            key={num}
            type="button"
            className={`odonto-tooth${selectedTooth === num ? " is-selected" : ""}`}
            onClick={() => setSelectedTooth((prev) => (prev === num ? "" : num))}
            title={`Dente ${num} · ${meta.label}`}
          >
            <span className="odonto-tooth-num">{num}</span>
            <ToothSvg entry={entry} selected={selectedTooth === num} />
            {st !== "higido" && (
              <span className="odonto-tooth-badge" style={{ background: meta.color }}>
                {meta.short}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );

  const upperR = dentition === "permanente" ? PERM_UPPER_R : DEC_UPPER_R;
  const upperL = dentition === "permanente" ? PERM_UPPER_L : DEC_UPPER_L;
  const lowerR = dentition === "permanente" ? PERM_LOWER_R : DEC_LOWER_R;
  const lowerL = dentition === "permanente" ? PERM_LOWER_L : DEC_LOWER_L;

  return (
    <div className="esp-card">
      <div className="esp-card-head">
        <div>
          <h4 className="esp-card-title">
            <FaceSlightlySmiling size={16} /> Odontograma & Arcada 3D
          </h4>
          <span className="esp-card-sub">
            Clique em qualquer dente 3D para editar (clique fora para desmarcar).
          </span>
        </div>
        <div className="esp-chips">
          <button
            type="button"
            className={`esp-chip${dentition === "permanente" ? " is-on" : ""}`}
            onClick={() => {
              onChange({ ...value, dentition: "permanente" });
              setSelectedTooth("");
            }}
          >
            Permanentes (32)
          </button>
          <button
            type="button"
            className={`esp-chip${dentition === "decidua" ? " is-on" : ""}`}
            onClick={() => {
              onChange({ ...value, dentition: "decidua" });
              setOpen2d(true);
              setSelectedTooth("");
            }}
          >
            Decíduos (20)
          </button>
          {historyTeeth && Object.keys(historyTeeth).length > 0 && (
            <button type="button" className="esp-chip" onClick={handleLoadHistory} title="Copiar odontograma da última consulta">
              <RotateCcw size={12} /> Puxar anterior
            </button>
          )}
          {markedList.length > 0 && onCreateProposalFromTeeth && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={handleSendToProposal}>
              <FilePlusCorner size={13} /> Orçamento ({markedList.length})
            </button>
          )}
        </div>
      </div>

      {dentition === "permanente" && (
        <Suspense fallback={<div className="esp-3d-stage"><div className="esp-3d-overlay">Carregando Arcada Dentária 3D...</div></div>}>
          <Mouth3D
            teeth={teeth}
            selectedTooth={selectedTooth}
            onSelectTooth={(fdi) => setSelectedTooth((prev) => (!fdi || prev === fdi ? "" : fdi))}
          />
        </Suspense>
      )}

      {(anamnese.alergiaAnestesico || anamnese.gestante) && (
        <div className="esp-alerts">
          {anamnese.alergiaAnestesico && (
            <div className="esp-alert is-err">
              <div>
                <strong><Sparkles size={12} /> Alerta: Alergia a anestésico local</strong>
                <div className="esp-card-sub">Confirmar classe do anestésico e evitar vasoconstritor com sulfito se sensibilidade.</div>
              </div>
            </div>
          )}
          {anamnese.gestante && (
            <div className="esp-alert is-warn">
              <div>
                <strong><Sparkles size={12} /> Alerta: Paciente gestante</strong>
                <div className="esp-card-sub">Preferir lidocaína 2% com epinefrina 1:100.000, proteção radiológica dupla e evitar AINEs no 3º trimestre.</div>
              </div>
            </div>
          )}
        </div>
      )}

      {selectedTooth && (
        <div className="odonto-editor">
          <div className="esp-subbox-head">
            <span>Dente {selectedTooth}</span>
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              {teeth[selectedTooth] && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => updateTooth(selectedTooth, { status: "higido", faces: [], procedure: "", priceReais: "", note: "" })}
                >
                  <Trash size={12} /> Limpar dente
                </button>
              )}
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSelectedTooth("")} title="Fechar seleção">
                <X size={12} />
              </button>
            </div>
          </div>

          <div className="esp-chips">
            {STATUSES.map((st) => (
              <button
                key={st}
                type="button"
                className={`esp-chip${activeEntry.status === st ? " is-on" : ""}`}
                onClick={() =>
                  updateTooth(selectedTooth, {
                    status: st,
                    procedure: activeEntry.procedure || PROC_SUGGESTIONS[st],
                  })
                }
              >
                {TOOTH_STATUS_META[st].label}
              </button>
            ))}
          </div>

          {activeEntry.status !== "higido" && activeEntry.status !== "ausente" && (
            <div>
              <span className="field-label">Faces acometidas</span>
              <div className="esp-chips">
                {FACES.map((f) => (
                  <button
                    key={f}
                    type="button"
                    className={`esp-chip${activeEntry.faces?.includes(f) ? " is-on" : ""}`}
                    onClick={() => toggleFace(f)}
                  >
                    {f} · {TOOTH_FACE_LABEL[f]}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="esp-grid-3">
            <div>
              <label className="field-label">Procedimento planejado</label>
              <input
                className="input"
                placeholder="Ex: Restauração resina"
                value={activeEntry.procedure || ""}
                onChange={(e) => updateTooth(selectedTooth, { procedure: e.target.value })}
              />
            </div>
            <div>
              <label className="field-label">Valor estimado (R$)</label>
              <input
                className="input"
                placeholder="250,00"
                value={activeEntry.priceReais || ""}
                onChange={(e) => updateTooth(selectedTooth, { priceReais: e.target.value })}
              />
            </div>
            <div>
              <label className="field-label">Observação do dente</label>
              <input
                className="input"
                placeholder="Sensibilidade ao frio..."
                value={activeEntry.note || ""}
                onChange={(e) => updateTooth(selectedTooth, { note: e.target.value })}
              />
            </div>
          </div>
        </div>
      )}

      <div className="esp-acc">
        <button type="button" className="esp-acc-trigger" onClick={() => setOpen2d((o) => !o)} aria-expanded={open2d}>
          <span className="esp-acc-left">
            {open2d ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            Odontograma 2D (FDI) & Legenda
          </span>
          <span className="esp-acc-meta">
            {markedList.length > 0 ? `${markedList.length} dente(s) marcado(s)` : "Recolhido"}
          </span>
        </button>
        {open2d && (
          <div className="esp-acc-body">
            <div className="odonto-arches">
              <div className="odonto-arch-row">
                {renderQuadrant(upperR)}
                <div className="odonto-divider" />
                {renderQuadrant(upperL)}
              </div>
              <div className="odonto-arch-row">
                {renderQuadrant(lowerR)}
                <div className="odonto-divider" />
                {renderQuadrant(lowerL)}
              </div>
            </div>
            <div className="odonto-legend">
              {STATUSES.filter((s) => s !== "higido").map((s) => (
                <span key={s} className="odonto-legend-item">
                  <span className="odonto-dot" style={{ background: TOOTH_STATUS_META[s].color }} />
                  {TOOTH_STATUS_META[s].label}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="esp-acc">
        <button type="button" className="esp-acc-trigger" onClick={() => setOpenAnam((o) => !o)} aria-expanded={openAnam}>
          <span className="esp-acc-left">
            {openAnam ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            Anamnese odontológica rápida
          </span>
          <span className="esp-acc-meta">{anamCount > 0 ? `${anamCount} item(ns)` : "Recolhido"}</span>
        </button>
        {openAnam && (
          <div className="esp-acc-body">
            <div className="esp-chips">
              {(
                [
                  ["sangramentoGengival", "Sangramento gengival"],
                  ["sensibilidade", "Sensibilidade dentinária"],
                  ["bruxismo", "Bruxismo / apertamento"],
                  ["alergiaAnestesico", "Alergia a anestésico"],
                  ["gestante", "Gestante"],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  className={`esp-chip${anamnese[k] ? " is-on" : ""}`}
                  onClick={() => toggleAnamnese(k)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
