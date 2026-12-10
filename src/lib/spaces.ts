import { readVerComo } from "./ver-como";
import type { AdminSection } from "./router";

/** Acessos por equipe ("enfermagem" é a auxiliar ASB/TSB). O espaco escolhido so muda o menu. */
export type Access = "recepcao" | "enfermagem" | "profissional" | "gestao";

export interface SpaceDef {
  id: Access;
  label: string;
  hint: string;
  color: "menta" | "sol" | "azul" | "coral";
  sections: AdminSection[];
  home: AdminSection;
}

export const SPACES: Record<Access, SpaceDef> = {
  recepcao: {
    id: "recepcao",
    label: "Recepção",
    hint: "Fila, agenda, conversas, contratos e Pix",
    color: "menta",
    sections: ["atendimentos", "agenda", "conversas", "pacientes", "contratos", "crm", "perfil"],
    home: "atendimentos",
  },
  enfermagem: {
    id: "enfermagem",
    label: "Auxiliar (ASB/TSB)",
    hint: "Fila, agenda e apoio ao dentista",
    color: "sol",
    sections: ["atendimentos", "pacientes", "agenda", "perfil"],
    home: "atendimentos",
  },
  profissional: {
    id: "profissional",
    label: "Consultório",
    hint: "Minha fila, prontuário e odontograma",
    color: "azul",
    sections: ["atendimentos", "agenda", "pacientes", "perfil"],
    home: "atendimentos",
  },
  gestao: {
    id: "gestao",
    label: "Gestão",
    hint: "Caixa, indicadores e configurações",
    color: "coral",
    sections: [
      "dashboard",
      "atendimentos",
      "agenda",
      "crm",
      "pacientes",
      "conversas",
      "radar",
      "financeiro",
      "servicos",
      "contratos",
      "relatorios",
      "site",
      "configuracoes",
      "ia",
      "perfil",
    ],
    home: "dashboard",
  },
};

const ORDER: Access[] = ["gestao", "profissional", "enfermagem", "recepcao"];

export function accessesOf(
  clinics: { id: string; role?: string; accesses?: string[] }[] | undefined,
  clinicId: string | undefined,
): Access[] {
  const ver = readVerComo();
  if (ver && ver.clinicId === clinicId) return [ver.access];
  const c = clinics?.find((x) => x.id === clinicId);
  const list = (c?.accesses || []).filter((a): a is Access => a in SPACES);
  if (list.length) return ORDER.filter((a) => list.includes(a));
  if (!c) return ["gestao"];
  return c.role === "atendente" ? ["recepcao"] : ["gestao"];
}

export function professionalIdOf(clinics: { id: string; professionalId?: string | null }[] | undefined, clinicId: string | undefined) {
  const ver = readVerComo();
  if (ver && ver.clinicId === clinicId) return ver.professionalId || null;
  return clinics?.find((x) => x.id === clinicId)?.professionalId || null;
}

/** Ve prontuario, alergia e resultado de exame. */
export function canSeeClinical(accesses: Access[]) {
  return accesses.some((a) => a === "gestao" || a === "profissional" || a === "enfermagem");
}

export function sectionAllowed(accesses: Access[], section: AdminSection) {
  return accesses.some((a) => SPACES[a].sections.includes(section));
}

const KEY = (clinicId: string) => `pulso_space_${clinicId}`;

export function readSpace(clinicId: string | undefined, accesses: Access[]): Access {
  try {
    const saved = clinicId ? (window.localStorage.getItem(KEY(clinicId)) as Access | null) : null;
    if (saved && accesses.includes(saved)) return saved;
  } catch {
    /* sem localStorage */
  }
  return accesses[0] || "recepcao";
}

export function saveSpace(clinicId: string | undefined, space: Access) {
  try {
    if (clinicId) window.localStorage.setItem(KEY(clinicId), space);
  } catch {
    /* sem localStorage */
  }
}
