/**
 * Prontuário odontológico: rótulos do SOAP, odontograma (numeração FDI, faces e situação de cada dente)
 * e o resumo em linhas usado no histórico, na folha de rosto e na impressão A4.
 */

export const SOAP_LABELS = {
  s: "Queixa odontológica principal",
  o: "Exame intraoral / extraoral e tecidos moles",
  a: "Diagnóstico odontológico",
  p: "Procedimentos realizados hoje e próximas etapas",
} as const;

export type ToothStatus =
  | "higido"
  | "carie"
  | "restaurado"
  | "canal"
  | "extracao"
  | "implante"
  | "protese"
  | "ausente";

export type ToothFace = "V" | "M" | "O" | "D" | "L";

export interface ToothEntry {
  status: ToothStatus;
  faces?: ToothFace[];
  procedure?: string;
  priceReais?: string;
  note?: string;
}

export interface OdontoData {
  dentition?: "permanente" | "decidua";
  teeth?: Record<string, ToothEntry>;
  anamnese?: {
    sangramentoGengival?: boolean;
    sensibilidade?: boolean;
    bruxismo?: boolean;
    alergiaAnestesico?: boolean;
    gestante?: boolean;
    higiene?: string;
  };
}

export const TOOTH_STATUS_META: Record<
  ToothStatus,
  { label: string; short: string; color: string }
> = {
  higido: { label: "Hígido", short: "OK", color: "#94a3b8" },
  carie: { label: "Cárie", short: "C", color: "#dc2626" },
  restaurado: { label: "Restauração", short: "R", color: "#2563eb" },
  canal: { label: "Endodontia (Canal)", short: "E", color: "#ea580c" },
  extracao: { label: "Extração indicada", short: "X", color: "#991b1b" },
  implante: { label: "Implante", short: "I", color: "#7c3aed" },
  protese: { label: "Prótese / Coroa", short: "P", color: "#b45309" },
  ausente: { label: "Ausente", short: "—", color: "#64748b" },
};

export const TOOTH_FACE_LABEL: Record<ToothFace, string> = {
  V: "Vestibular",
  M: "Mesial",
  O: "Oclusal / Incisal",
  D: "Distal",
  L: "Lingual / Palatina",
};


export function hasOdontoContent(data: OdontoData | undefined | null): boolean {
  if (!data || typeof data !== "object") return false;
  const teethCount = Object.values(data.teeth || {}).filter((t) => t && t.status && t.status !== "higido").length;
  const anam = data.anamnese && Object.values(data.anamnese).some((v) => Boolean(v));
  return teethCount > 0 || Boolean(anam);
}

/** Gera linhas legíveis para resumo no histórico e impressão A4. */
export function summarizeOdontoLines(data: OdontoData | undefined | null): string[] {
  if (!data || !hasOdontoContent(data)) return [];
  const lines: string[] = [];
  const entries = Object.entries(data.teeth || {}).filter(([, t]) => t.status && t.status !== "higido");
  for (const [num, t] of entries) {
    const st = TOOTH_STATUS_META[t.status]?.label || t.status;
    const faces = t.faces?.length ? ` (faces ${t.faces.join("")})` : "";
    const proc = t.procedure ? ` — ${t.procedure}` : "";
    const price = t.priceReais ? ` (R$ ${t.priceReais})` : "";
    const note = t.note ? `: ${t.note}` : "";
    lines.push(`Dente ${num}: ${st}${faces}${proc}${price}${note}`);
  }
  const flags: string[] = [];
  if (data.anamnese?.sangramentoGengival) flags.push("Sangramento gengival");
  if (data.anamnese?.sensibilidade) flags.push("Sensibilidade");
  if (data.anamnese?.bruxismo) flags.push("Bruxismo");
  if (data.anamnese?.alergiaAnestesico) flags.push("Alergia a anestésico");
  if (data.anamnese?.gestante) flags.push("Gestante");
  if (flags.length) lines.push(`Anamnese odonto: ${flags.join(", ")}`);
  return lines;
}

// Lista do CFO compartilhada com o servidor (que valida com ela).
export { ESPECIALIDADES_ODONTO, ESPECIALIDADE_PADRAO, especialidadeOdonto } from "../../server/especialidades-odonto.mjs";
