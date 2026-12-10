import React, { useMemo, useState } from "react";
import { Download, Printer, ShieldCheck, X } from "lucide-react";
import { api } from "../lib/api";
import { summarizeOdontoLines, type OdontoData } from "../lib/especialidades";
import "../styles/documento-clinico.css";

export type DocKind = "receita" | "atestado" | "guia" | "relatorio";

export type DocPrescriptionType =
  | "simples"
  | "antimicrobiano"
  | "controle_especial_c1"
  | "notificacao_b"
  | "notificacao_a";

export interface DocPrescriptionItem {
  drug?: string;
  medication?: string;
  dcbCode?: string;
  activeIngredient?: string;
  concentration?: string;
  pharmaceuticalForm?: string;
  dosage: string;
  route?: string;
  frequency?: string;
  duration?: string;
  quantity?: string;
  continuousUse?: boolean;
  prescriptionType?: DocPrescriptionType;
  anvisaList?: string;
  notificationNumber?: string;
  instructions: string;
}

export interface DocNote {
  id: string;
  createdAt: string;
  professionalName?: string;
  professionalRole?: string;
  professionalRegistry?: string;
  subjective?: string;
  objective?: string;
  assessment?: string;
  plan?: string;
  cidCode?: string;
  cidLabel?: string;
  prescription?: DocPrescriptionItem[];
  specialtyData?: OdontoData;
}

export interface DocClinic {
  name?: string;
  logoUrl?: string;
  specialty?: string;
  address?: string;
  city?: string;
  state?: string;
  phone?: string;
  email?: string;
  cnpj?: string;
}

export interface DocPatient {
  id?: string;
  name: string;
  cpf?: string;
  birthDate?: string;
  phone?: string;
  address?: string;
}

const EXTENSO = ["zero", "um", "dois", "três", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez", "onze", "doze", "treze", "catorze", "quinze", "dezesseis", "dezessete", "dezoito", "dezenove", "vinte"];
const porExtenso = (n: number) => (n <= 20 ? EXTENSO[n] : n === 30 ? "trinta" : n < 30 ? `vinte e ${EXTENSO[n - 20]}` : String(n));

const dataLonga = (d: Date) => d.toLocaleDateString("pt-BR", { day: "numeric", month: "long", year: "numeric" });
const dataCurta = (d: Date) => d.toLocaleDateString("pt-BR");
const horaDe = (d: Date) => d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const idadeDe = (iso?: string) => {
  if (!iso) return null;
  const b = new Date(`${iso.slice(0, 10)}T12:00:00`);
  if (Number.isNaN(b.getTime())) return null;
  const h = new Date();
  let a = h.getFullYear() - b.getFullYear();
  if (h.getMonth() < b.getMonth() || (h.getMonth() === b.getMonth() && h.getDate() < b.getDate())) a -= 1;
  return a >= 0 && a < 130 ? a : null;
};
const somaDias = (d: Date, n: number) => {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
};
const isoDia = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const TITULO: Record<DocKind, string> = {
  receita: "Receituário",
  atestado: "Atestado",
  guia: "Guia de encaminhamento",
  relatorio: "Relatório do atendimento",
};

type TipoAtestado = "comparecimento" | "afastamento" | "acompanhante";

/**
 * Documento do atendimento em A4: atestado, receita, guia e relatório.
 * À esquerda, o que muda o texto (tipo de atestado, dias, horário, destino...);
 * à direita, a folha pronta para imprimir ou salvar em PDF.
 */
export const DocumentoClinico: React.FC<{
  kind: DocKind;
  note: DocNote;
  clinic?: DocClinic;
  patient: DocPatient;
  onClose: () => void;
}> = ({ kind, note, clinic, patient, onClose }) => {
  const atendido = useMemo(() => new Date(note.createdAt), [note.createdAt]);
  const idade = idadeDe(patient.birthDate);

  // Atestado
  const [tipo, setTipo] = useState<TipoAtestado>("comparecimento");
  const [chegada, setChegada] = useState(() => horaDe(atendido));
  const [saida, setSaida] = useState(() => horaDe(new Date(atendido.getTime() + 60 * 60_000)));
  const [dias, setDias] = useState(1);
  const [inicio, setInicio] = useState(() => isoDia(atendido));
  const [comCid, setComCid] = useState(false);
  const [acompanhante, setAcompanhante] = useState("");
  // Guia
  const [destino, setDestino] = useState("");
  const [prioridade, setPrioridade] = useState<"Eletiva" | "Prioritária" | "Urgente">("Eletiva");
  const [motivo, setMotivo] = useState(() => note.assessment || "");
  const [resumo, setResumo] = useState(() => [note.subjective, note.objective].filter(Boolean).join("\n\n"));
  // Receita (DCB / Controlada)
  const detectedRxType = useMemo<DocPrescriptionType>(() => {
    const prio: Record<DocPrescriptionType, number> = {
      simples: 0,
      antimicrobiano: 1,
      controle_especial_c1: 2,
      notificacao_b: 3,
      notificacao_a: 4,
    };
    let best: DocPrescriptionType = "simples";
    for (const item of note.prescription || []) {
      const t = item.prescriptionType || "simples";
      if ((prio[t] ?? 0) > (prio[best] ?? 0)) best = t;
    }
    return best;
  }, [note.prescription]);
  const [rxModel, setRxModel] = useState<DocPrescriptionType>(detectedRxType);
  const [patientAddress, setPatientAddress] = useState(() => patient.address || "");
  const [notifNumber, setNotifNumber] = useState(() => {
    const found = (note.prescription || []).find((i) => i.notificationNumber);
    return found?.notificationNumber || "";
  });
  const [notifUf, setNotifUf] = useState(() => clinic?.state || "SP");
  const [prescricaoLivre, setPrescricaoLivre] = useState(() => ((note.prescription || []).length ? "" : note.plan || ""));
  // Todos
  const [obs, setObs] = useState("");
  const [seal, setSeal] = useState<{
    verifyCode: string;
    sha256: string;
    signerName: string;
    signerRegistry: string;
    icpStatus: string;
    cryptoSigned?: boolean;
    cryptoVerified?: boolean;
    signatureScope?: string;
    pdfSignature?: string;
    signatureAlg?: string;
    signedAt?: string | null;
    certificate?: {
      subject: string;
      issuer: string;
      serialNumber: string;
      fingerprint256: string;
      isIcpBrasil: boolean;
    } | null;
    notice?: string;
    verifyPath: string;
    issuedAt: string;
  } | null>(null);
  const [sealing, setSealing] = useState(false);
  const [sealError, setSealError] = useState("");
  const [pdfGenerating, setPdfGenerating] = useState(false);
  const [pdfError, setPdfError] = useState("");

  const baixarPdf = async () => {
    if (pdfGenerating) return;
    const sheet = document.querySelector<HTMLElement>(".dc-sheets-stack");
    if (!sheet) {
      setPdfError("A folha do documento não está disponível para exportação.");
      return;
    }
    setPdfGenerating(true);
    setPdfError("");
    try {
      const { default: html2pdf } = await import("html2pdf.js");
      const blob = await html2pdf().set({
        margin: [8, 8, 8, 8],
        image: { type: "png" },
        html2canvas: { scale: 2, useCORS: true, backgroundColor: "#ffffff" },
        jsPDF: { unit: "mm", format: "a4", orientation: "portrait" },
      }).from(sheet).outputPdf("blob") as Blob;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `pulso-${kind}-${patient.name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-|-$/g, "") || "documento"}.pdf`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setPdfError(err instanceof Error ? err.message : "Não foi possível gerar o PDF.");
    } finally {
      setPdfGenerating(false);
    }
  };

  const gerarSelo = async () => {
    if (!patient.id || !note.id || sealing) return;
    setSealing(true);
    setSealError("");
    try {
      const res = await api.admin.sealDocument(patient.id, note.id, kind);
      setSeal(res.document);
    } catch (err) {
      setSealError(err instanceof Error ? err.message : "Não foi possível gerar o selo de integridade.");
    } finally {
      setSealing(false);
    }
  };

  const cid = note.cidCode ? `${note.cidCode}${note.cidLabel ? ` · ${note.cidLabel}` : ""}` : "";
  const inicioData = new Date(`${inicio}T12:00:00`);
  const fimData = somaDias(inicioData, Math.max(1, dias) - 1);
  const cpf = patient.cpf ? `, CPF ${patient.cpf},` : "";

  const textoAtestado = (() => {
    if (tipo === "comparecimento")
      return `Declaro, para os devidos fins, que ${patient.name}${cpf} esteve em atendimento neste serviço no dia ${dataCurta(atendido)}, das ${chegada} às ${saida}.`;
    if (tipo === "acompanhante")
      return `Declaro, para os devidos fins, que ${acompanhante.trim() || "________________________"} esteve neste serviço no dia ${dataCurta(atendido)}, das ${chegada} às ${saida}, acompanhando ${patient.name}${cpf ? cpf.replace(/,$/, "") : ""} em atendimento.`;
    const n = Math.max(1, dias);
    return `Atesto, para os devidos fins, que ${patient.name}${cpf} esteve sob meus cuidados profissionais no dia ${dataCurta(atendido)} e necessita de ${n} (${porExtenso(n)}) dia${n > 1 ? "s" : ""} de afastamento de suas atividades, ${n > 1 ? `de ${dataCurta(inicioData)} a ${dataCurta(fimData)}` : `no dia ${dataCurta(inicioData)}`}.`;
  })();

  const RX_TITULO: Record<DocPrescriptionType, string> = {
    simples: "Receituário",
    antimicrobiano: "Receituário de Antimicrobiano (RDC 471/2021)",
    controle_especial_c1: "Receituário de Controle Especial — Lista C1",
    notificacao_b: "Notificação de Receita B (Psicotrópicos)",
    notificacao_a: "Notificação de Receita A (Entorpecentes)",
  };
  const tituloFolha =
    kind === "atestado"
      ? tipo === "afastamento"
        ? "Atestado"
        : tipo === "acompanhante"
          ? "Declaração de acompanhante"
          : "Declaração de comparecimento"
      : kind === "receita"
        ? RX_TITULO[rxModel]
        : TITULO[kind];
  const isTwoCopies = kind === "receita" && (rxModel === "controle_especial_c1" || rxModel === "antimicrobiano");
  const isControlled = kind === "receita" && rxModel !== "simples";
  const isNotificationAB = kind === "receita" && (rxModel === "notificacao_a" || rxModel === "notificacao_b");

  const rx = note.prescription || [];
  const assinatura = [note.professionalRole, note.professionalRegistry].filter(Boolean).join(" · ");
  const local = clinic?.city ? `${clinic.city}${clinic.state ? `/${clinic.state}` : ""}, ${dataLonga(new Date())}.` : `${dataLonga(new Date())}.`;

  return (
    <div className="print-a4-overlay dc-overlay">
      <div className="print-a4-toolbar dc-toolbar no-print">
        <strong>{TITULO[kind]} · {patient.name}</strong>
        <div className="dc-toolbar-btns">
          {patient.id && note.id && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={gerarSelo} disabled={sealing}>
              <ShieldCheck size={14} /> {sealing ? "Assinando..." : seal?.cryptoSigned ? "Conteúdo assinado" : seal ? "Selo SHA-256 ativo" : "Assinar / Selar documento"}
            </button>
          )}
          <button type="button" className="btn btn-primary btn-sm" onClick={() => window.print()}>
            <Printer size={14} /> Imprimir ou salvar PDF
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={baixarPdf} disabled={pdfGenerating}>
            <Download size={14} /> {pdfGenerating ? "Gerando PDF..." : "Baixar PDF"}
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Fechar">
            <X size={16} />
          </button>
        </div>
        {pdfError && <p className="dc-hint" role="alert">{pdfError}</p>}
        <p className="dc-hint">O PDF baixado é uma representação visual do documento e não contém assinatura PAdES.</p>
      </div>

      <div className="dc-wrap">
        <aside className="dc-side no-print" aria-label="Ajustes do documento">
          {kind === "atestado" && (
            <>
              <span className="dc-label">Tipo</span>
              <div className="dc-seg" role="radiogroup">
                {(
                  [
                    ["comparecimento", "Presença"],
                    ["afastamento", "Afastamento"],
                    ["acompanhante", "Acompanhante"],
                  ] as const
                ).map(([v, l]) => (
                  <button key={v} type="button" role="radio" aria-checked={tipo === v} className={tipo === v ? "is-on" : ""} onClick={() => setTipo(v)}>
                    {l}
                  </button>
                ))}
              </div>
              {tipo !== "afastamento" ? (
                <div className="dc-row">
                  <label>
                    <span className="dc-label">Chegou</span>
                    <input className="input" type="time" value={chegada} onChange={(e) => setChegada(e.target.value)} />
                  </label>
                  <label>
                    <span className="dc-label">Saiu</span>
                    <input className="input" type="time" value={saida} onChange={(e) => setSaida(e.target.value)} />
                  </label>
                </div>
              ) : (
                <div className="dc-row">
                  <label>
                    <span className="dc-label">Dias</span>
                    <input className="input" type="number" min={1} max={30} value={dias} onChange={(e) => setDias(Math.min(30, Math.max(1, Number(e.target.value) || 1)))} />
                  </label>
                  <label>
                    <span className="dc-label">A partir de</span>
                    <input className="input" type="date" value={inicio} onChange={(e) => setInicio(e.target.value || isoDia(atendido))} />
                  </label>
                </div>
              )}
              {tipo === "acompanhante" && (
                <label>
                  <span className="dc-label">Nome do acompanhante</span>
                  <input className="input" value={acompanhante} onChange={(e) => setAcompanhante(e.target.value)} placeholder="Quem veio junto" />
                </label>
              )}
              {cid && tipo === "afastamento" && (
                <label className="dc-check">
                  <input type="checkbox" checked={comCid} onChange={(e) => setComCid(e.target.checked)} />
                  <span>
                    Pôr o CID ({note.cidCode})
                    <small>Só com autorização do paciente (CFM 1.658/2002).</small>
                  </span>
                </label>
              )}
            </>
          )}

          {kind === "guia" && (
            <>
              <label>
                <span className="dc-label">Encaminhar para</span>
                <input className="input" value={destino} onChange={(e) => setDestino(e.target.value)} placeholder="Ex.: Ortodontia, cirurgia bucomaxilofacial, tomografia" />
              </label>
              <span className="dc-label">Prioridade</span>
              <div className="dc-seg">
                {(["Eletiva", "Prioritária", "Urgente"] as const).map((p) => (
                  <button key={p} type="button" className={prioridade === p ? "is-on" : ""} onClick={() => setPrioridade(p)}>
                    {p}
                  </button>
                ))}
              </div>
              <label>
                <span className="dc-label">Motivo</span>
                <textarea className="input" rows={3} value={motivo} onChange={(e) => setMotivo(e.target.value)} />
              </label>
              <label>
                <span className="dc-label">Resumo clínico</span>
                <textarea className="input" rows={5} value={resumo} onChange={(e) => setResumo(e.target.value)} />
              </label>
            </>
          )}

          {kind === "receita" && (
            <>
              <label>
                <span className="dc-label">Modelo regulatório da receita</span>
                <select className="input" value={rxModel} onChange={(e) => setRxModel(e.target.value as DocPrescriptionType)}>
                  <option value="simples">Receita Simples (1 via)</option>
                  <option value="antimicrobiano">Antimicrobiano — RDC 471/2021 (2 vias · 10 dias)</option>
                  <option value="controle_especial_c1">Controle Especial C1 — Port. 344/98 (2 vias · 30 dias)</option>
                  <option value="notificacao_b">Notificação de Receita B — Azul (30 dias)</option>
                  <option value="notificacao_a">Notificação de Receita A — Amarela (30 dias)</option>
                </select>
              </label>
              {isControlled && (
                <label>
                  <span className="dc-label">Endereço do paciente (obrigatório em controlados)</span>
                  <input className="input" value={patientAddress} onChange={(e) => setPatientAddress(e.target.value)} placeholder="Rua, nº, bairro, cidade/UF" />
                </label>
              )}
              {isNotificationAB && (
                <div className="dc-row">
                  <label>
                    <span className="dc-label">Nº Notificação (VISA)</span>
                    <input className="input" value={notifNumber} onChange={(e) => setNotifNumber(e.target.value)} placeholder="Ex.: 001234-B" />
                  </label>
                  <label>
                    <span className="dc-label">UF</span>
                    <input className="input" maxLength={2} value={notifUf} onChange={(e) => setNotifUf(e.target.value.toUpperCase())} placeholder="SP" />
                  </label>
                </div>
              )}
              {rx.length === 0 && (
                <label>
                  <span className="dc-label">Prescrição</span>
                  <textarea className="input" rows={8} value={prescricaoLivre} onChange={(e) => setPrescricaoLivre(e.target.value)} placeholder={"1. Remédio 500 mg — 1 comprimido de 8 em 8 horas por 5 dias"} />
                </label>
              )}
            </>
          )}

          <label>
            <span className="dc-label">{kind === "receita" ? "Orientações" : "Observação"} (opcional)</span>
            <textarea className="input" rows={3} value={obs} onChange={(e) => setObs(e.target.value)} />
          </label>
          <p className="dc-hint">O que você muda aqui aparece na folha na hora.</p>
          {sealError && <p className="dc-hint" style={{ color: "#b91c1c" }}>{sealError}</p>}
        </aside>

        <div className="dc-sheets-stack">
          {(isTwoCopies ? [1, 2] : [1]).map((viaNum) => (
            <article key={viaNum} className={`print-a4-sheet dc-sheet${viaNum === 2 ? " dc-sheet-copy-2" : ""}`}>
              <header className="dc-head">
                <div className="dc-brand">
                  {clinic?.logoUrl && <img src={clinic.logoUrl} alt="" />}
                  <div>
                    <strong>{clinic?.name || "Clínica"}</strong>
                    {clinic?.specialty && <span>{clinic.specialty}</span>}
                  </div>
                </div>
                <div className="dc-contato">
                  {clinic?.address && <span>{clinic.address}</span>}
                  {clinic?.city && (
                    <span>
                      {clinic.city}
                      {clinic.state ? `/${clinic.state}` : ""}
                    </span>
                  )}
                  {clinic?.phone && <span>{clinic.phone}</span>}
                  {clinic?.email && <span>{clinic.email}</span>}
                  {clinic?.cnpj && <span>CNPJ: {clinic.cnpj}</span>}
                </div>
              </header>

              {isTwoCopies && (
                <div className="dc-via-badge">
                  {viaNum === 1 ? "1ª Via — Retenção da Farmácia" : "2ª Via — Orientação ao Paciente"}
                </div>
              )}

              {isControlled && (
                <div className={`dc-rx-banner ${rxModel === "notificacao_b" ? "is-blue" : rxModel === "notificacao_a" ? "is-yellow" : "is-c1"}`}>
                  <div className="dc-rx-banner-head">
                    <span>{RX_TITULO[rxModel]}</span>
                    {isNotificationAB && (
                      <span>
                        Nº {notifNumber.trim() || "____________________"} · UF: {notifUf || "__"}
                      </span>
                    )}
                  </div>
                  <div className="dc-rx-banner-meta">
                    {rxModel === "antimicrobiano"
                      ? "RDC ANVISA nº 471/2021 · Validade: 10 dias a partir da data de emissão · Emissão em 2 vias."
                      : rxModel === "controle_especial_c1"
                        ? "Portaria SVS/MS nº 344/1998 (Lista C1) · Validade: 30 dias · Emissão em 2 vias (1ª Retenção Farmácia / 2ª Paciente)."
                        : rxModel === "notificacao_b"
                          ? "Portaria SVS/MS nº 344/1998 (Listas B1/B2 — Psicotrópicos) · Validade: 30 dias · Uso exclusivo com numeração de talonário autorizada pela Vigilância Sanitária."
                          : "Portaria SVS/MS nº 344/1998 (Listas A1/A2/A3 — Entorpecentes) · Validade: 30 dias · Uso exclusivo com numeração de talonário autorizada pela Vigilância Sanitária."}
                  </div>
                </div>
              )}

              <h1 className="dc-title">{tituloFolha}</h1>

              {kind !== "atestado" && (
                <dl className="dc-paciente">
                  <div>
                    <dt>Paciente</dt>
                    <dd>{patient.name}</dd>
                  </div>
                  {patient.cpf && (
                    <div>
                      <dt>CPF</dt>
                      <dd>{patient.cpf}</dd>
                    </div>
                  )}
                  {idade !== null && (
                    <div>
                      <dt>Idade</dt>
                      <dd>{idade} anos</dd>
                    </div>
                  )}
                  <div>
                    <dt>Atendimento</dt>
                    <dd>
                      {dataCurta(atendido)} às {horaDe(atendido)}
                    </dd>
                  </div>
                  {isControlled && (
                    <div style={{ gridColumn: "1 / -1" }}>
                      <dt>Endereço do paciente</dt>
                      <dd>{patientAddress.trim() || "____________________________________________________________"}</dd>
                    </div>
                  )}
                </dl>
              )}

              <div className="dc-body">
                {kind === "atestado" && (
                  <>
                    <p className="dc-texto">{textoAtestado}</p>
                    {tipo === "afastamento" && comCid && cid && <p className="dc-texto">CID-10: {cid}, informado com autorização do paciente.</p>}
                  </>
                )}

                {kind === "receita" && (
                  <>
                    <p className="dc-uso">Uso conforme orientação abaixo</p>
                    {rx.length > 0 ? (
                      <ol className="dc-rx">
                        {rx.map((r, i) => {
                          const mainName = r.activeIngredient || r.medication || r.drug || "";
                          const tradeNote =
                            r.activeIngredient && r.medication && r.medication.toLowerCase() !== r.activeIngredient.toLowerCase()
                              ? ` (${r.medication})`
                              : "";
                          const specParts = [r.concentration, r.pharmaceuticalForm, r.route ? `Via ${r.route}` : ""].filter(Boolean);
                          const posoParts = [r.dosage, r.frequency, r.duration ? `por ${r.duration}` : ""].filter(Boolean);
                          return (
                            <li key={i}>
                              <div className="dc-rx-linha">
                                <strong>
                                  {mainName}
                                  {tradeNote}
                                  {specParts.length > 0 ? ` — ${specParts.join(" · ")}` : ""}
                                </strong>
                                <span className="dc-rx-fio" aria-hidden="true" />
                                <span>{r.quantity || r.dosage}</span>
                              </div>
                              {(r.dcbCode || r.anvisaList || r.continuousUse) && (
                                <div className="dc-rx-meta">
                                  {r.dcbCode && <span className="dc-rx-chip">DCB {r.dcbCode}</span>}
                                  {r.anvisaList && <span className="dc-rx-chip">{r.anvisaList}</span>}
                                  {r.continuousUse && <span className="dc-rx-chip">Uso contínuo</span>}
                                </div>
                              )}
                              {posoParts.length > 0 && <p>{posoParts.join(" · ")}</p>}
                              {r.instructions && <p>{r.instructions}</p>}
                            </li>
                          );
                        })}
                      </ol>
                    ) : (
                      <p className="dc-texto dc-pre">{prescricaoLivre || "—"}</p>
                    )}

                    {isNotificationAB && (
                      <div className="dc-reg-warn">
                        <strong>Aviso regulatório (Portaria SVS/MS nº 344/1998):</strong> Notificações de Receita A (amarela) e B (azul) em meio físico exigem talonário oficial numerado e autorizado pela Vigilância Sanitária local (ou integração SNCR/ANVISA habilitada). Este documento auxilia o preenchimento estruturado e não substitui a numeração oficial da VISA.
                      </div>
                    )}
                  </>
                )}

                {kind === "guia" && (
                  <>
                    <p className="dc-texto">
                      Encaminho {patient.name} para {destino.trim() ? <strong>{destino.trim()}</strong> : "avaliação especializada"}, com prioridade{" "}
                      <strong>{prioridade.toLowerCase()}</strong>.
                    </p>
                    {motivo.trim() && (
                      <section>
                        <h2>Motivo</h2>
                        <p className="dc-pre">{motivo}</p>
                      </section>
                    )}
                    {resumo.trim() && (
                      <section>
                        <h2>Resumo clínico</h2>
                        <p className="dc-pre">{resumo}</p>
                      </section>
                    )}
                    {cid && (
                      <section>
                        <h2>Códigos</h2>
                        <p>CID-10: {cid}</p>
                      </section>
                    )}
                  </>
                )}

                {kind === "relatorio" && (() => {
                  const espLines = summarizeOdontoLines(note.specialtyData);
                  return espLines.length > 0 ? (
                    <section>
                      <h2>Odontograma</h2>
                      <ul>
                        {espLines.map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    </section>
                  ) : null;
                })()}
                {kind === "relatorio" && (
                  <>
                    {(
                      [
                        ["Queixa e história", note.subjective],
                        ["Exame clínico", note.objective],
                        ["Avaliação", note.assessment],
                        ["Conduta", note.plan],
                      ] as Array<[string, string | undefined]>
                    )
                      .filter(([, v]) => v && v.trim())
                      .map(([t, v]) => (
                        <section key={t}>
                          <h2>{t}</h2>
                          <p className="dc-pre">{v}</p>
                        </section>
                      ))}
                    {cid && (
                      <section>
                        <h2>Diagnóstico</h2>
                        <p>CID-10: {cid}</p>
                      </section>
                    )}
                    {rx.length > 0 && (
                      <section>
                        <h2>Prescrição</h2>
                        {rx.map((r, i) => (
                          <p key={i}>
                            {i + 1}. <strong>{r.activeIngredient || r.medication || r.drug}</strong>
                            {r.concentration ? ` ${r.concentration}` : ""} — {r.dosage}
                            {r.instructions ? `. ${r.instructions}` : ""}
                          </p>
                        ))}
                      </section>
                    )}
                  </>
                )}

                {obs.trim() && (
                  <section>
                    <h2>{kind === "receita" ? "Orientações" : "Observação"}</h2>
                    <p className="dc-pre">{obs}</p>
                  </section>
                )}
              </div>

              <footer className="dc-foot">
                <p className="dc-local">{local}</p>
                <div className="dc-assina">
                  <span className="dc-linha" />
                  <strong>{note.professionalName || "Profissional responsável"}</strong>
                  {assinatura && <span>{assinatura}</span>}
                </div>

                {isControlled && (
                  <div className="dc-controlled-grid">
                    <div className="dc-controlled-box">
                      <h3>Identificação do Comprador</h3>
                      <div className="dc-controlled-line"><span>Nome:</span><span className="dc-controlled-fill" /></div>
                      <div className="dc-controlled-line"><span>Identidade (RG):</span><span className="dc-controlled-fill" /><span>Órg. Emissor:</span><span className="dc-controlled-fill" style={{ maxWidth: 64 }} /></div>
                      <div className="dc-controlled-line"><span>Endereço:</span><span className="dc-controlled-fill" /></div>
                      <div className="dc-controlled-line"><span>Cidade/UF:</span><span className="dc-controlled-fill" /><span>Tel.:</span><span className="dc-controlled-fill" style={{ maxWidth: 90 }} /></div>
                    </div>
                    <div className="dc-controlled-box">
                      <h3>Identificação do Fornecedor</h3>
                      <div className="dc-controlled-line"><span>Farmácia / CNPJ:</span><span className="dc-controlled-fill" /></div>
                      <div className="dc-controlled-line"><span>Lote / Qtd.:</span><span className="dc-controlled-fill" /></div>
                      <div className="dc-controlled-line"><span>Assinatura Farmacêutico (CRF):</span><span className="dc-controlled-fill" /></div>
                      <div className="dc-controlled-line"><span>Data da dispensação:</span><span className="dc-controlled-fill" /></div>
                    </div>
                  </div>
                )}

                {kind === "receita" && (
                  <p className="dc-mini">
                    {rxModel === "antimicrobiano"
                      ? "Receita de antimicrobiano válida por 10 dias a partir da data de emissão (RDC ANVISA nº 471/2021)."
                      : isControlled
                        ? "Receita controlada válida por 30 dias a partir da data de emissão (Portaria SVS/MS nº 344/1998)."
                        : "Receita válida por 30 dias a partir da data de emissão, salvo indicação diferente."}
                  </p>
                )}

                {seal && (
                  <div className="dc-seal">
                    <div className="dc-seal-row">
                      <strong>
                        {seal.icpStatus === "assinado_icp_brasil_a1"
                          ? "Conteúdo assinado · certificado ICP-Brasil A1"
                          : seal.cryptoSigned
                            ? "Conteúdo assinado · certificado A1 (não ICP-Brasil)"
                            : "Selo de integridade SHA-256"}
                      </strong>
                      <code>{seal.verifyCode}</code>
                    </div>
                    <p className="dc-seal-meta">
                      Hash: <code title={seal.sha256}>{seal.sha256.slice(0, 24)}…</code>
                      {seal.signatureAlg ? ` · Algoritmo: ${seal.signatureAlg}` : ""} · Emitido em {dataCurta(new Date(seal.issuedAt))} às {horaDe(new Date(seal.issuedAt))} · Consulta pública: <code>{seal.verifyPath}</code>
                    </p>
                    {seal.certificate && (
                      <p className="dc-seal-meta">
                        Certificado: <strong>{seal.certificate.subject}</strong> · Emissor: {seal.certificate.issuer} · Série: <code>{seal.certificate.serialNumber}</code>
                      </p>
                    )}
                    <p className="dc-seal-notice">
                      {seal.notice || "Selo local verificável sem exposição de dados pessoais (LGPD). Assinatura digital ICP-Brasil (A1/A3/nuvem) pendente — não substitui certificado ICP-Brasil para validade jurídica sem papel (CFM 1.821/2.299)."}
                    </p>
                    {seal.cryptoSigned && seal.pdfSignature === "not_pades" && (
                      <p className="dc-seal-notice">A assinatura verifica o conteúdo clínico canônico; este arquivo PDF não contém assinatura PAdES.</p>
                    )}
                  </div>
                )}
              </footer>
            </article>
          ))}
        </div>
      </div>
    </div>
  );
};
