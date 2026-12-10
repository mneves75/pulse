export interface EspecialidadeOdonto {
  id: string;
  label: string;
}
export declare const ESPECIALIDADES_ODONTO: ReadonlyArray<EspecialidadeOdonto>;
export declare const ESPECIALIDADE_PADRAO: string;
export declare function especialidadeOdonto(id: unknown): EspecialidadeOdonto | null;
