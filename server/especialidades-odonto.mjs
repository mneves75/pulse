/**
 * Especialidade do cirurgião-dentista no cadastro do profissional.
 *
 * Lista oficial do CFO: "Especialidades reconhecidas pelo CFO (artigo 39)" no Manual do
 * Sistema de Gestão de Curso de Especialização do CFO, versão 2022
 * (website.cfo.org.br/wp-content/uploads/2022/01/Manual-especializacao_versao_2022.pdf, p. 8–9),
 * mais Cirurgia Estética Orofacial, reconhecida pela Resolução CFO-SEC-286, de 20/03/2026.
 * Conferido em 2026-12-10. "Clínico geral" não é especialidade: é quem atende sem título de especialista.
 *
 * Módulo compartilhado: o servidor valida com ele e a interface monta o seletor com ele.
 */
export const ESPECIALIDADES_ODONTO = [
  { id: "clinico_geral", label: "Clínico geral" },
  { id: "acupuntura", label: "Acupuntura" },
  { id: "cirurgia_bucomaxilofacial", label: "Cirurgia e Traumatologia Bucomaxilofacial" },
  { id: "cirurgia_estetica_orofacial", label: "Cirurgia Estética Orofacial" },
  { id: "dentistica", label: "Dentística" },
  { id: "dtm_dor_orofacial", label: "Disfunção Temporomandibular e Dor Orofacial" },
  { id: "endodontia", label: "Endodontia" },
  { id: "estomatologia", label: "Estomatologia" },
  { id: "harmonizacao_orofacial", label: "Harmonização Orofacial" },
  { id: "homeopatia", label: "Homeopatia" },
  { id: "implantodontia", label: "Implantodontia" },
  { id: "odontogeriatria", label: "Odontogeriatria" },
  { id: "odontologia_esporte", label: "Odontologia do Esporte" },
  { id: "odontologia_trabalho", label: "Odontologia do Trabalho" },
  { id: "odontologia_legal", label: "Odontologia Legal" },
  { id: "pacientes_especiais", label: "Odontologia para Pacientes com Necessidades Especiais" },
  { id: "odontopediatria", label: "Odontopediatria" },
  { id: "ortodontia", label: "Ortodontia" },
  { id: "ortopedia_funcional_maxilares", label: "Ortopedia Funcional dos Maxilares" },
  { id: "patologia_oral", label: "Patologia Oral e Maxilofacial" },
  { id: "periodontia", label: "Periodontia" },
  { id: "protese_bucomaxilofacial", label: "Prótese Bucomaxilofacial" },
  { id: "protese_dentaria", label: "Prótese Dentária" },
  { id: "radiologia_odontologica", label: "Radiologia Odontológica e Imaginologia" },
  { id: "saude_coletiva", label: "Saúde Coletiva" },
];

export const ESPECIALIDADE_PADRAO = "clinico_geral";

const POR_ID = new Map(ESPECIALIDADES_ODONTO.map((e) => [e.id, e]));

/** A especialidade da lista ou null (valor fora da lista não entra no cadastro). */
export function especialidadeOdonto(id) {
  return POR_ID.get(String(id || "").trim()) || null;
}
