import React from "react";
import type { DadosProfissionalInput, ProfissionalDados } from "../lib/api";
import { ESPECIALIDADES_ODONTO, ESPECIALIDADE_PADRAO, especialidadeOdonto } from "../lib/especialidades";

export const UFS = ["AC", "AL", "AM", "AP", "BA", "CE", "DF", "ES", "GO", "MA", "MG", "MS", "MT", "PA", "PB", "PE", "PI", "PR", "RJ", "RN", "RO", "RR", "RS", "SC", "SE", "SP", "TO"];

export const dadosVazios = (): DadosProfissionalInput => ({
  specialtyKey: ESPECIALIDADE_PADRAO,
  professionalRole: "",
  councilUf: "",
  councilNumber: "",
});

export const dadosDe = (p?: Partial<ProfissionalDados> | null): DadosProfissionalInput => ({
  specialtyKey: p?.specialtyKey || ESPECIALIDADE_PADRAO,
  professionalRole: p?.role || "",
  councilUf: p?.councilUf || "",
  councilNumber: p?.councilNumber || "",
});

/** Dados do cirurgião-dentista para a agenda, o prontuário e o site: especialidade do CFO e inscrição no CRO. */
export const DadosProfissional: React.FC<{
  value: DadosProfissionalInput;
  onChange: (next: DadosProfissionalInput) => void;
  idPrefix: string;
}> = ({ value: d, onChange, idPrefix }) => {
  const set = (patch: Partial<DadosProfissionalInput>) => onChange({ ...d, ...patch });
  const labelAtual = especialidadeOdonto(d.specialtyKey)?.label || "";

  return (
    <div className="dp">
      <div className="dp-grid">
        <div className="field dp-wide">
          <label className="field-label" htmlFor={`${idPrefix}-esp-cfo`}>Especialidade (CFO)</label>
          <select
            id={`${idPrefix}-esp-cfo`}
            className="select"
            required
            value={d.specialtyKey}
            onChange={(e) => {
              const nova = especialidadeOdonto(e.target.value);
              // O nome na agenda acompanha a especialidade enquanto ninguém escreveu outro.
              const segue = !d.professionalRole || d.professionalRole === labelAtual;
              set({ specialtyKey: e.target.value, ...(segue && nova ? { professionalRole: nova.label } : {}) });
            }}
          >
            {ESPECIALIDADES_ODONTO.map((esp) => (
              <option key={esp.id} value={esp.id}>{esp.label}</option>
            ))}
          </select>
        </div>
        <div className="field dp-wide">
          <label className="field-label" htmlFor={`${idPrefix}-esp`}>Como aparece na agenda e no site</label>
          <input id={`${idPrefix}-esp`} className="input" placeholder="Ex.: Ortodontia e ortopedia facial" maxLength={120} value={d.professionalRole} onChange={(e) => set({ professionalRole: e.target.value })} />
        </div>
        <div className="field">
          <label className="field-label" htmlFor={`${idPrefix}-uf`}>UF do CRO</label>
          <select id={`${idPrefix}-uf`} className="select" value={d.councilUf} onChange={(e) => set({ councilUf: e.target.value })}>
            <option value="">—</option>
            {UFS.map((u) => <option key={u} value={u}>{u}</option>)}
          </select>
        </div>
        <div className="field">
          <label className="field-label" htmlFor={`${idPrefix}-num`}>Nº no CRO</label>
          <input id={`${idPrefix}-num`} className="input mono" maxLength={15} placeholder="12345" value={d.councilNumber} onChange={(e) => set({ councilNumber: e.target.value.toUpperCase() })} />
        </div>
      </div>
    </div>
  );
};
