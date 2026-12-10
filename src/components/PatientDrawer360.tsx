import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  TriangleExclamationPoint,
  ArrowLeft,
  Calendar,
  Check,
  Copy,
  Download,
  FileText,
  FlaskConical,
  LayoutDashboard,
  MessageCircle,
  Paperclip,
  Plus,
  Printer,
  Save,
  ShieldExclamationPoint,
  Stethoscope,
  Trash,
  Wallet,
  X,
} from "lucide-react";
import {
  api,
  ApiError,
  formatCurrency,
  formatDateBr,
  type AdminContextResponse,
} from "../lib/api";
import { ExamesPanel } from "./ExamesPanel";
import { AnexosPanel } from "./AnexosPanel";
import { ProblemasPanel } from "./ProblemasPanel";
import { FolhaDeRosto } from "./FolhaDeRosto";
import { ConsentimentosPanel } from "./ConsentimentosPanel";
import { DocumentoClinico, type DocPrescriptionItem } from "./DocumentoClinico";
import { OdontogramaPanel } from "./especialidades/OdontogramaPanel";
import { SpecialtySummary } from "./especialidades/SpecialtySummary";
import { ClinicalProvenancePanel } from "./especialidades/ClinicalProvenancePanel";
import type { ContractPayer, StructuredAllergy, StructuredMedication } from "../lib/api";
import { checkPrescriptionCds, type PrescriptionType, type RxDraftItem } from "../lib/cds-farmaco";
import { SOAP_LABELS, hasOdontoContent, type OdontoData } from "../lib/especialidades";
import { searchCid10Odonto } from "../lib/cid10-odonto.mjs";
import { accessesOf, canSeeClinical } from "../lib/spaces";
import { CidPicker } from "./CidPicker";

interface PatientDetailPayload {
  clinic?: {
    name?: string;
    logoUrl?: string;
    specialty?: string;
    address?: string;
    city?: string;
    state?: string;
    phone?: string;
    email?: string;
  };
  patient: {
    id: string;
    name: string;
    phone: string;
    email?: string;
    cpf?: string;
    birthDate?: string;
    sex?: string;
    /** Convênio padrão: as consultas já nascem com esse "Pago por". */
    contractId?: string | null;
    motherName?: string;
    socialName?: string;
    address?: {
      cep?: string;
      street?: string;
      number?: string;
      complement?: string;
      neighborhood?: string;
      city?: string;
      state?: string;
    };
    addressLine?: string;
    emergencyContact?: {
      name?: string;
      relationship?: string;
      phone?: string;
      isLegalGuardian?: boolean;
    };
    stage: string;
    estimatedValueCents: number;
    source?: string;
    allergies?: string;
    medications?: string;
    bloodType?: string;
    chiefComplaint?: string;
    triage?: Record<string, unknown>;
    tags?: string[];
    notes?: string;
    whatsappUrl?: string;
  };
  redacted?: boolean;
  structuredAllergies?: StructuredAllergy[];
  structuredMedications?: StructuredMedication[];
  appointments?: Array<{
    id: string;
    startsAt: string;
    status: string;
    serviceTitle?: string;
    professionalName?: string;
    priceCents?: number;
    depositStatus?: string;
  }>;
  notes?: Array<{
    id: string;
    createdAt: string;
    professionalName?: string;
    professionalRole?: string;
    professionalRegistry?: string;
    type?: string;
    subjective?: string;
    objective?: string;
    assessment?: string;
    plan?: string;
    cidCode?: string;
    cidLabel?: string;
    prescription?: DocPrescriptionItem[];
    specialtyData?: OdontoData;
    status?: "draft" | "finalized";
    finalizedAt?: string | null;
    finalizedByUserId?: string | null;
    parentNoteId?: string | null;
    amendmentReason?: string;
    encounterAt?: string | null;
    encounterModality?: "presencial" | "telemedicina" | null;
    content?: string;
    noteType?: string;
  }>;
  proposals?: Array<{
    id: string;
    token: string;
    title: string;
    status: string;
    totalCents: number;
    createdAt: string;
    publicUrl?: string;
    items?: Array<{ title: string; qty?: number; unitCents?: number; totalCents?: number }>;
  }>;
  transactions?: Array<{
    id: string;
    description: string;
    type: string;
    status: string;
    amountCents: number;
    method?: string;
    dueDate?: string;
    paidAt?: string | null;
  }>;
}

const STAGES = [
  { key: "lead_site", label: "Lead do Site" },
  { key: "agendado", label: "Agendado" },
  { key: "confirmado_pix", label: "Confirmado (Pix)" },
  { key: "avaliado", label: "Avaliado" },
  { key: "em_tratamento", label: "Em Tratamento" },
  { key: "retorno_vip", label: "Retorno VIP" },
];

type DrawerTab = "folha" | "resumo" | "prontuario" | "exames" | "anexos" | "propostas" | "financeiro";

type DesfechoTipo = "liberar" | "retorno" | "encaminhar";

interface CidMatch {
  code: string;
  label: string;
}

export const PatientDrawer360: React.FC<{
  patientId: string | null;
  context: AdminContextResponse | null;
  onClose: () => void;
  onChanged: () => void;
  /** Aberta pela fila: o profissional esta atendendo esta consulta e finaliza por aqui. */
  atendimento?: { appointmentId: string; onFinished?: () => void } | null;
  /** Tela cheia (pagina do atendimento), em vez da gaveta por cima da lista. */
  asPage?: boolean;
}> = ({ patientId, context, onClose, onChanged, atendimento = null, asPage = false }) => {
  const accesses = accessesOf(context?.clinics, context?.clinic?.id);
  const isGestao = accesses.includes("gestao");
  const canMoney = isGestao || accesses.includes("recepcao");
  const canPlans = canMoney || accesses.includes("profissional");
  const canProblems = isGestao || accesses.includes("profissional");
  const myProfessionalId = context?.clinics?.find((c) => c.id === context?.clinic?.id)?.professionalId || "";
  const [data, setData] = useState<PatientDetailPayload | null>(null);
  const [payers, setPayers] = useState<ContractPayer[]>([]);
  useEffect(() => {
    if (!patientId) return;
    let live = true;
    api.gestao.payers().then((r) => live && setPayers(r.payers)).catch(() => undefined);
    return () => { live = false; };
  }, [patientId]);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<DrawerTab>("resumo");
  const [desfecho, setDesfecho] = useState<{ open: boolean; tipo: DesfechoTipo; retornoDias: string; encaminhamento: string; recado: string; busy: boolean }>({
    open: false,
    tipo: "liberar",
    retornoDias: "30",
    encaminhamento: "",
    recado: "",
    busy: false,
  });
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; msg: string } | null>(null);

  // Resumo editable form
  const [form, setForm] = useState({
    name: "",
    phone: "",
    email: "",
    cpf: "",
    birthDate: "",
    sex: "",
    contractId: "",
    motherName: "",
    socialName: "",
    addrCep: "",
    addrStreet: "",
    addrNumber: "",
    addrComplement: "",
    addrNeighborhood: "",
    addrCity: "",
    addrState: "",
    emergName: "",
    emergRelationship: "",
    emergPhone: "",
    emergIsLegalGuardian: false,
    bloodType: "",
    allergies: "",
    medications: "",
    chiefComplaint: "",
    estimatedValueReais: "",
    notes: "",
  });

  // Prontuário SOAP + CID-10 + odontograma
  const [soap, setSoap] = useState({
    type: "evolucao",
    professionalId: "",
    subjective: "",
    objective: "",
    assessment: "",
    plan: "",
  });
  const [encounterAt, setEncounterAt] = useState("");
  const [encounterModality, setEncounterModality] = useState("");
  const [telemedicineAcknowledged, setTelemedicineAcknowledged] = useState(false);
  // Assistente de IA do atendimento: lê o rascunho e põe texto num campo do SOAP.
  const soapRef = useRef(soap);
  soapRef.current = soap;
  useEffect(() => {
    const pedir = (e: Event) => {
      const d = (e as CustomEvent<{ soap?: Record<string, string> }>).detail;
      if (d) d.soap = { subjective: soapRef.current.subjective, objective: soapRef.current.objective, assessment: soapRef.current.assessment, plan: soapRef.current.plan };
    };
    const inserir = (e: Event) => {
      const { campo, texto } = (e as CustomEvent<{ campo: "subjective" | "objective" | "assessment" | "plan"; texto: string }>).detail || {};
      if (!campo || !texto) return;
      setSoap((prev) => ({ ...prev, [campo]: prev[campo] ? `${prev[campo].trimEnd()}\n${texto}` : texto }));
    };
    window.addEventListener("pulso:soap-pedir", pedir);
    window.addEventListener("pulso:soap-inserir", inserir);
    return () => {
      window.removeEventListener("pulso:soap-pedir", pedir);
      window.removeEventListener("pulso:soap-inserir", inserir);
    };
  }, []);
  const [cidQuery, setCidQuery] = useState("");
  const [selectedCid, setSelectedCid] = useState<CidMatch | null>(null);
  // Busca local na lista odontológica (K00–K14, S02.5, S03.2): não depende do servidor.
  const cidMatches = useMemo<CidMatch[]>(() => (cidQuery.trim().length < 2 ? [] : searchCid10Odonto(cidQuery, 8)), [cidQuery]);
  const [specialtyData, setSpecialtyData] = useState<OdontoData>({});
  const [amendFor, setAmendFor] = useState<string | null>(null);
  const [amendReason, setAmendReason] = useState("");
  const [amendContent, setAmendContent] = useState("");
  // Retificação do CID no adendo: só o profissional que atendeu.
  const [amendCid, setAmendCid] = useState({ code: "", name: "" });
  const [amendCidOpen, setAmendCidOpen] = useState(false);
  const emptyRxItem = (): RxDraftItem => ({
    drug: "",
    dcbCode: "",
    activeIngredient: "",
    concentration: "",
    pharmaceuticalForm: "",
    route: "Oral",
    dosage: "",
    frequency: "",
    duration: "",
    quantity: "",
    continuousUse: false,
    prescriptionType: "simples",
    anvisaList: "",
    notificationNumber: "",
    instructions: "",
  });
  const [rxItems, setRxItems] = useState<RxDraftItem[]>([emptyRxItem()]);
  const [dcbSuggestions, setDcbSuggestions] = useState<Record<number, Array<{
    dcbCode: string;
    dcbName: string;
    synonyms: string[];
    defaultConcentration: string;
    defaultForm: string;
    defaultRoute: string;
    prescriptionType: PrescriptionType;
    anvisaList: string;
  }>>>({});
  const [cdsOverrideReason, setCdsOverrideReason] = useState("");

  // Nova Proposta
  const [propTitle, setPropTitle] = useState("");
  const [propNotes, setPropNotes] = useState("");
  const [propItems, setPropItems] = useState<Array<{ title: string; qty: number; unitReais: string }>>([
    { title: "", qty: 1, unitReais: "" },
  ]);
  const [copiedToken, setCopiedToken] = useState<string | null>(null);

  // Acesso emergencial (break-glass) quando a clínica usa escopo restrito por profissional
  const [scopeRestricted, setScopeRestricted] = useState<string | null>(null);
  const [breakGlassReason, setBreakGlassReason] = useState("");
  const [breakGlassHours, setBreakGlassHours] = useState(4);
  const [breakGlassBusy, setBreakGlassBusy] = useState(false);

  // Impressão A4
  const [printDoc, setPrintDoc] = useState<{
    kind: "receita" | "atestado" | "guia" | "relatorio";
    note: NonNullable<PatientDetailPayload["notes"]>[number];
  } | null>(null);

  const loadPatient = useCallback(async () => {
    if (!patientId) return;
    setLoading(true);
    try {
      const raw = (await api.admin.getPatient(patientId)) as unknown as PatientDetailPayload & {
        clinicalNotes?: PatientDetailPayload["notes"];
      };
      // O servidor devolve as evolucoes em "clinicalNotes".
      const res: PatientDetailPayload = { ...raw, notes: raw.notes || raw.clinicalNotes || [] };
      setScopeRestricted(null);
      setData(res);
      const p = res.patient;
      setForm({
        name: p.name || "",
        phone: p.phone || "",
        email: p.email || "",
        cpf: p.cpf || "",
        birthDate: p.birthDate || "",
        sex: p.sex || "",
        contractId: p.contractId || "",
        motherName: p.motherName || "",
        socialName: p.socialName || "",
        addrCep: p.address?.cep || "",
        addrStreet: p.address?.street || "",
        addrNumber: p.address?.number || "",
        addrComplement: p.address?.complement || "",
        addrNeighborhood: p.address?.neighborhood || "",
        addrCity: p.address?.city || "",
        addrState: p.address?.state || "",
        emergName: p.emergencyContact?.name || "",
        emergRelationship: p.emergencyContact?.relationship || "",
        emergPhone: p.emergencyContact?.phone || "",
        emergIsLegalGuardian: Boolean(p.emergencyContact?.isLegalGuardian),
        bloodType: p.bloodType || "",
        allergies: p.allergies || "",
        medications: p.medications || "",
        chiefComplaint: p.chiefComplaint || "",
        estimatedValueReais: p.estimatedValueCents ? (p.estimatedValueCents / 100).toFixed(2) : "",
        notes: p.notes || "",
      });
      const activeProfId = soap.professionalId || myProfessionalId || context?.professionals?.[0]?.id || "";
      if (!soap.professionalId && activeProfId) {
        setSoap((prev) => ({ ...prev, professionalId: activeProfId }));
      }
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.status === 403 &&
        (err.code === "PROFESSIONAL_SCOPE_RESTRICTED" || /break-glass|carteira/i.test(err.message))
      ) {
        setData(null);
        setScopeRestricted(err.message);
        setFeedback(null);
      } else {
        setScopeRestricted(null);
        setFeedback({
          kind: "err",
          msg: err instanceof Error ? err.message : "Erro ao carregar ficha do paciente.",
        });
      }
    } finally {
      setLoading(false);
    }
  }, [patientId, context]);

  const handleBreakGlass = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!patientId || breakGlassBusy) return;
    const reason = breakGlassReason.trim();
    if (reason.length < 10) {
      setFeedback({ kind: "err", msg: "Informe justificativa clínica com pelo menos 10 caracteres." });
      return;
    }
    setBreakGlassBusy(true);
    setFeedback(null);
    try {
      const res = await api.admin.breakGlass(patientId, reason, breakGlassHours);
      setBreakGlassReason("");
      setScopeRestricted(null);
      setFeedback({
        kind: "ok",
        msg: `Acesso emergencial (break-glass) registrado e auditado por ${res.breakGlass.durationHours}h.`,
      });
      await loadPatient();
    } catch (err) {
      setFeedback({
        kind: "err",
        msg: err instanceof Error ? err.message : "Não foi possível liberar o acesso emergencial.",
      });
    } finally {
      setBreakGlassBusy(false);
    }
  };

  useEffect(() => {
    if (patientId) {
      setTab(canSeeClinical(accesses) ? (atendimento ? "prontuario" : "folha") : "resumo");
      setDesfecho((d) => ({ ...d, open: false, tipo: "liberar", recado: "", encaminhamento: "" }));
      setFeedback(null);
      setEncounterAt("");
      setEncounterModality("");
      setTelemedicineAcknowledged(false);
      loadPatient();
    }
  }, [patientId, loadPatient]);

  if (!patientId) return null;

  const patient = data?.patient;
  const hasRealAllergy =
    Boolean(patient?.allergies) &&
    !/^(nenhuma|nao|não|sem alergia|nada|n\/a)/i.test((patient?.allergies || "").trim());

  // LGPD: o paciente pode pedir os dados dele e pedir para sair do cadastro.
  const baixarDados = async () => {
    if (!patient) return;
    try {
      const dados = await api.admin.exportPatient(patient.id);
      const url = URL.createObjectURL(new Blob([JSON.stringify(dados, null, 2)], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `dados-${patient.name.normalize("NFD").replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase()}.json`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
      setFeedback({ kind: "ok", msg: "Arquivo baixado. Entregue ao paciente por um canal seguro." });
    } catch (err) {
      setFeedback({ kind: "err", msg: err instanceof Error ? err.message : "Não deu para gerar o arquivo." });
    }
  };

  const removerPaciente = async () => {
    if (!patient) return;
    const ok = window.confirm(
      `Remover ${patient.name} do cadastro?\n\nSe já foi atendido, a ficha é arquivada: some das listas e do CRM, e o prontuário fica guardado por 20 anos (lei). Se nunca foi atendido, os dados são apagados.`,
    );
    if (!ok) return;
    try {
      const r = await api.admin.deletePatient(patient.id);
      window.alert(r.message);
      onChanged();
      onClose();
    } catch (err) {
      setFeedback({ kind: "err", msg: err instanceof Error ? err.message : "Não deu para remover." });
    }
  };

  const handleStageChange = async (newStage: string) => {
    if (!patient) return;
    try {
      await api.admin.movePatientStage(patient.id, newStage);
      setFeedback({ kind: "ok", msg: "Etapa atualizada no funil." });
      await loadPatient();
      onChanged();
    } catch (err) {
      setFeedback({ kind: "err", msg: err instanceof Error ? err.message : "Erro ao mudar etapa." });
    }
  };

  const handleSaveResumo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!patient) return;
    try {
      const valCents = Math.round(
        (parseFloat(form.estimatedValueReais.replace(",", ".")) || 0) * 100,
      );
      const cadastro: Record<string, unknown> = {
        name: form.name,
        phone: form.phone,
        email: form.email,
        cpf: form.cpf,
        birthDate: form.birthDate,
        sex: form.sex,
        ...(payers.length || form.contractId ? { contractId: form.contractId || null } : {}),
        motherName: form.motherName,
        socialName: form.socialName,
        address: {
          cep: form.addrCep,
          street: form.addrStreet,
          number: form.addrNumber,
          complement: form.addrComplement,
          neighborhood: form.addrNeighborhood,
          city: form.addrCity,
          state: form.addrState,
        },
        emergencyContact: {
          name: form.emergName,
          relationship: form.emergRelationship,
          phone: form.emergPhone,
          isLegalGuardian: form.emergIsLegalGuardian,
        },
      };
      if (canMoney) cadastro.estimatedValueCents = valCents;
      if (clinical) {
        Object.assign(cadastro, {
          bloodType: form.bloodType,
          allergies: form.allergies,
          medications: form.medications,
          chiefComplaint: form.chiefComplaint,
          notes: form.notes,
        });
      }
      await api.admin.updatePatient(patient.id, cadastro);
      setFeedback({ kind: "ok", msg: clinical ? "Ficha salva." : "Cadastro salvo." });
      await loadPatient();
      onChanged();
    } catch (err) {
      setFeedback({ kind: "err", msg: err instanceof Error ? err.message : "Erro ao salvar." });
    }
  };

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!patient) return;
    const hasEsp = hasOdontoContent(specialtyData);
    if (!soap.subjective.trim() && !soap.objective.trim() && !soap.assessment.trim() && !soap.plan.trim() && !hasEsp) {
      setFeedback({ kind: "err", msg: "Preencha ao menos um campo da evolução ou do odontograma." });
      return;
    }
    try {
      const cdsFlagged = checkPrescriptionCds(rxItems, patient.allergies, patient.medications);
      const cleanRx = rxItems
        .filter((r) => r.drug.trim() || (r.activeIngredient || "").trim())
        .map((r) => {
          const med = (r.drug || r.activeIngredient || "").trim();
          return {
            medication: med,
            dcbCode: r.dcbCode || "",
            activeIngredient: (r.activeIngredient || "").trim(),
            concentration: (r.concentration || "").trim(),
            pharmaceuticalForm: (r.pharmaceuticalForm || "").trim(),
            route: (r.route || "").trim(),
            dosage: (r.dosage || "").trim(),
            frequency: (r.frequency || "").trim(),
            duration: (r.duration || "").trim(),
            quantity: (r.quantity || "").trim(),
            continuousUse: Boolean(r.continuousUse),
            prescriptionType: r.prescriptionType || "simples",
            anvisaList: (r.anvisaList || "").trim(),
            notificationNumber: (r.notificationNumber || "").trim(),
            instructions: (r.instructions || "").trim(),
            overrideReason: cdsFlagged.some((a) => a.drug === med) ? cdsOverrideReason.trim() : "",
          };
        });
      await api.admin.addClinicalNote(patient.id, {
        type: soap.type,
        appointmentId: atendimento?.appointmentId,
        encounterAt: encounterAt ? new Date(encounterAt).toISOString() : undefined,
        encounterModality: encounterModality || undefined,
        telemedicineAcknowledged,
        professionalId: soap.professionalId || context?.professionals?.[0]?.id,
        subjective: soap.subjective,
        objective: soap.objective,
        assessment: soap.assessment,
        plan: soap.plan,
        cidCode: selectedCid?.code || "",
        cidLabel: selectedCid?.label || "",
        prescription: cleanRx,
        specialtyData: hasEsp ? specialtyData : {},
      });
      setSoap((s) => ({ ...s, subjective: "", objective: "", assessment: "", plan: "" }));
      setEncounterAt("");
      setEncounterModality("");
      setTelemedicineAcknowledged(false);
      setSelectedCid(null);
      setCidQuery("");
      setRxItems([emptyRxItem()]);
      setDcbSuggestions({});
      setCdsOverrideReason("");
      setSpecialtyData({});
      setFeedback({ kind: "ok", msg: "Evolução registrada no prontuário." });
      await loadPatient();
      onChanged();
    } catch (err) {
      setFeedback({ kind: "err", msg: err instanceof Error ? err.message : "Erro ao registrar nota." });
    }
  };

  const handleCreateProposal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!patient) return;
    const validItems = propItems
      .filter((it) => it.title.trim())
      .map((it) => ({
        title: it.title.trim(),
        qty: Math.max(1, Number(it.qty) || 1),
        unitCents: Math.round((parseFloat(it.unitReais.replace(",", ".")) || 0) * 100),
      }));
    if (!propTitle.trim() || validItems.length === 0) {
      setFeedback({ kind: "err", msg: "Informe o título e ao menos um item do plano." });
      return;
    }
    try {
      await api.admin.createProposal(patient.id, {
        title: propTitle.trim(),
        notes: propNotes.trim(),
        items: validItems,
      });
      setPropTitle("");
      setPropNotes("");
      setPropItems([{ title: "", qty: 1, unitReais: "" }]);
      setFeedback({ kind: "ok", msg: "Proposta criada com link Pix pronto." });
      await loadPatient();
      onChanged();
    } catch (err) {
      setFeedback({ kind: "err", msg: err instanceof Error ? err.message : "Erro ao criar proposta." });
    }
  };

  const copyProposalLink = (token: string) => {
    const url = `${window.location.origin}/p/${token}`;
    navigator.clipboard?.writeText(url).catch(() => {});
    setCopiedToken(token);
    window.setTimeout(() => setCopiedToken(null), 2000);
  };

  const finalizar = async () => {
    if (!atendimento) return;
    if (desfecho.tipo === "encaminhar" && !desfecho.encaminhamento.trim()) {
      setFeedback({ kind: "err", msg: "Diga para onde o paciente vai ser encaminhado." });
      return;
    }
    setDesfecho((d) => ({ ...d, busy: true }));
    try {
      await api.fila.finalizar(atendimento.appointmentId, {
        tipo: desfecho.tipo,
        retornoDias: desfecho.tipo === "retorno" ? Number(desfecho.retornoDias) || 30 : undefined,
        encaminhamento: desfecho.encaminhamento,
        recado: desfecho.recado,
      });
      atendimento.onFinished?.();
      onChanged();
      onClose();
    } catch (err) {
      setFeedback({ kind: "err", msg: err instanceof Error ? err.message : "Não deu para finalizar." });
      setDesfecho((d) => ({ ...d, busy: false }));
    }
  };

  const clinical = canSeeClinical(accesses) && !data?.redacted;

  const totalPaidCents = (data?.transactions || [])
    .filter((t) => t.type === "income" && t.status === "paid")
    .reduce((acc, t) => acc + t.amountCents, 0);

  return (
    <>
      <div
        className={asPage ? "p360-page" : "drawer-backdrop"}
        onMouseDown={(e) => {
          if (!asPage && e.target === e.currentTarget) onClose();
        }}
      >
        <div
          className={`drawer drawer-360${asPage ? " is-page" : ""}`}
          role={asPage ? "region" : "dialog"}
          aria-modal={asPage ? undefined : true}
          aria-label={asPage ? "Atendimento" : "Ficha 360 do paciente"}
        >
          <div className="drawer-head">
            <div className="p360-head-stack">
              <div className="p360-head-top">
                <div className="p360-title-wrap">
                  <h2 className="p360-name">
                    {patient?.name || (scopeRestricted ? "Acesso restrito — carteira profissional" : "Carregando ficha...")}
                  </h2>
                  <div className="p360-contact-line">
                    <span className="mono">{patient?.phone || "—"}</span>
                    {patient?.email && <span>· {patient.email}</span>}
                    {patient?.cpf && <span className="mono">· CPF {patient.cpf}</span>}
                  </div>
                </div>
                {asPage ? (
                  <button type="button" className="btn btn-secondary btn-sm p360-back" onClick={onClose}>
                    <ArrowLeft size={15} /> Voltar para a fila
                  </button>
                ) : (
                  <button type="button" className="pulso-icon-btn" onClick={onClose} aria-label="Fechar ficha">
                    <X size={18} />
                  </button>
                )}
              </div>

              {patient && (
                <div className="p360-stage-row">
                  <div className="p360-stage-picker">
                    <label htmlFor="p360-stage" className="field-label" style={{ margin: 0 }}>
                      Etapa:
                    </label>
                    <select
                      id="p360-stage"
                      className="p360-stage-select"
                      value={patient.stage}
                      onChange={(e) => handleStageChange(e.target.value)}
                    >
                      {STAGES.map((s) => (
                        <option key={s.key} value={s.key}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  {isGestao && (
                    <>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={baixarDados} title="Cópia de tudo o que a clínica guarda deste paciente (LGPD)">
                        <Download size={14} />
                        Baixar dados
                      </button>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={removerPaciente} title="O paciente pediu para sair do cadastro">
                        <Trash size={14} />
                        Remover
                      </button>
                    </>
                  )}

                  {patient.whatsappUrl && (
                    <a
                      href={patient.whatsappUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="btn btn-secondary btn-sm"
                    >
                      <MessageCircle size={14} />
                      WhatsApp
                    </a>
                  )}
                </div>
              )}

              {clinical && hasRealAllergy && (
                <div className="p360-allergy-banner" role="alert">
                  <TriangleExclamationPoint size={16} />
                  <span>
                    <strong>Alergia registrada:</strong> {patient?.allergies}
                  </span>
                </div>
              )}
            </div>
          </div>

          <div className="p360-tabs" role="tablist">
            {clinical && (
              <button
                type="button"
                role="tab"
                aria-selected={tab === "folha"}
                className={`p360-tab${tab === "folha" ? " is-active" : ""}`}
                onClick={() => setTab("folha")}
              >
                <LayoutDashboard size={14} /> Folha de rosto
              </button>
            )}
            <button
              type="button"
              role="tab"
              aria-selected={tab === "resumo"}
              className={`p360-tab${tab === "resumo" ? " is-active" : ""}`}
              onClick={() => setTab("resumo")}
            >
              {clinical ? "Cadastro & Triagem" : "Cadastro"}
            </button>
            {clinical && (
              <button
                type="button"
                role="tab"
                aria-selected={tab === "prontuario"}
                className={`p360-tab${tab === "prontuario" ? " is-active" : ""}`}
                onClick={() => setTab("prontuario")}
              >
                <Stethoscope size={14} /> Prontuário ({data?.notes?.length || 0})
              </button>
            )}
            <button
              type="button"
              role="tab"
              aria-selected={tab === "exames"}
              className={`p360-tab${tab === "exames" ? " is-active" : ""}`}
              onClick={() => setTab("exames")}
            >
              <FlaskConical size={14} /> Exames
            </button>
            {clinical && (
              <button
                type="button"
                role="tab"
                aria-selected={tab === "anexos"}
                className={`p360-tab${tab === "anexos" ? " is-active" : ""}`}
                onClick={() => setTab("anexos")}
              >
                <Paperclip size={14} /> Anexos
              </button>
            )}
            {canPlans && (
            <button
              type="button"
              role="tab"
              aria-selected={tab === "propostas"}
              className={`p360-tab${tab === "propostas" ? " is-active" : ""}`}
              onClick={() => setTab("propostas")}
            >
              <FileText size={14} /> Planos ({data?.proposals?.length || 0})
            </button>
            )}
            {canMoney && (
            <button
              type="button"
              role="tab"
              aria-selected={tab === "financeiro"}
              className={`p360-tab${tab === "financeiro" ? " is-active" : ""}`}
              onClick={() => setTab("financeiro")}
            >
              <Wallet size={14} /> Financeiro
            </button>
            )}
          </div>

          <div className="drawer-body">
            {feedback && (
              <div className={feedback.kind === "ok" ? "p360-feedback-ok" : "p360-feedback-err"}>
                {feedback.msg}
              </div>
            )}

            {loading && !data ? (
              <div style={{ padding: 24, color: "var(--tinta-2)" }}>Carregando histórico 360°...</div>
            ) : scopeRestricted && !data ? (
              <form
                onSubmit={handleBreakGlass}
                style={{
                  margin: 16,
                  padding: 20,
                  borderRadius: 12,
                  border: "1px solid rgba(217, 119, 6, 0.35)",
                  background: "rgba(217, 119, 6, 0.06)",
                  display: "grid",
                  gap: 12,
                }}
              >
                <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
                  <ShieldExclamationPoint size={20} style={{ color: "#b45309", flexShrink: 0, marginTop: 2 }} />
                  <div>
                    <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>
                      Prontuário fora da sua carteira profissional
                    </h3>
                    <p style={{ margin: "4px 0 0", fontSize: 13, color: "var(--tinta-2)" }}>
                      {scopeRestricted}
                    </p>
                  </div>
                </div>
                <div className="field" style={{ margin: 0 }}>
                  <label className="field-label" htmlFor="p360-bg-reason">
                    Justificativa clínica para acesso emergencial (break-glass)
                  </label>
                  <textarea
                    id="p360-bg-reason"
                    className="textarea"
                    rows={3}
                    required
                    minLength={10}
                    placeholder="Ex.: Intercorrência aguda em plantão / substituição de colega ausente / avaliação conjunta solicitada."
                    value={breakGlassReason}
                    onChange={(e) => setBreakGlassReason(e.target.value)}
                  />
                </div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                  <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                    <span>Duração da liberação:</span>
                    <select
                      className="select"
                      value={breakGlassHours}
                      onChange={(e) => setBreakGlassHours(Number(e.target.value))}
                      style={{ width: "auto" }}
                    >
                      <option value={2}>2 horas</option>
                      <option value={4}>4 horas (padrão)</option>
                      <option value={8}>8 horas</option>
                    </select>
                  </label>
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={breakGlassBusy || breakGlassReason.trim().length < 10}
                  >
                    {breakGlassBusy ? "Registrando…" : "Registrar justificativa e abrir prontuário"}
                  </button>
                </div>
                <p style={{ margin: 0, fontSize: 12, color: "var(--tinta-2)" }}>
                  Este acesso é gravado na trilha de auditoria (usuário, data/hora, validade e justificativa) conforme política LGPD da clínica.
                </p>
              </form>
            ) : (
              <>
                {canMoney && (
                <div className="p360-kpi-strip">
                  <div className="p360-kpi-cell">
                    <span className="p360-kpi-label">Valor em Jogo</span>
                    <span className="p360-kpi-val mono">
                      {formatCurrency(patient?.estimatedValueCents || 0)}
                    </span>
                  </div>
                  <div className="p360-kpi-cell">
                    <span className="p360-kpi-label">Já Pago</span>
                    <span className="p360-kpi-val mono">{formatCurrency(totalPaidCents)}</span>
                  </div>
                  <div className="p360-kpi-cell">
                    <span className="p360-kpi-label">Consultas</span>
                    <span className="p360-kpi-val mono">{data?.appointments?.length || 0}</span>
                  </div>
                </div>
                )}

                {tab === "folha" && clinical && patient && (
                  <FolhaDeRosto
                    patientId={patient.id}
                    allergies={patient.allergies}
                    medications={patient.medications}
                    bloodType={patient.bloodType}
                    notes={data?.notes || []}
                    onOpenTab={(t) => setTab(t)}
                    canEditProblems={canProblems}
                  />
                )}

                {tab === "exames" && patient && (
                  <ExamesPanel patientId={patient.id} accesses={accesses} appointmentId={atendimento?.appointmentId} />
                )}

                {tab === "anexos" && patient && clinical && (
                  <AnexosPanel patientId={patient.id} appointmentId={atendimento?.appointmentId} canDeleteAll={isGestao} />
                )}

                {tab === "resumo" && (
                  <form className="p360-section" onSubmit={handleSaveResumo}>
                    <div className="p360-section-head">
                      <h3 className="p360-section-title">{clinical ? "Cadastro e dados clínicos" : "Cadastro do paciente"}</h3>
                      <button type="submit" className="btn btn-primary btn-sm">
                        <Save size={14} /> Salvar ficha
                      </button>
                    </div>
                    <div className="p360-form-grid">
                      <div>
                        <label className="field-label">Nome completo</label>
                        <input
                          className="input"
                          value={form.name}
                          onChange={(e) => setForm({ ...form, name: e.target.value })}
                          required
                        />
                      </div>
                      <div>
                        <label className="field-label">Telefone / WhatsApp</label>
                        <input
                          className="input mono"
                          value={form.phone}
                          onChange={(e) => setForm({ ...form, phone: e.target.value })}
                        />
                      </div>
                      <div>
                        <label className="field-label">E-mail</label>
                        <input
                          className="input"
                          value={form.email}
                          onChange={(e) => setForm({ ...form, email: e.target.value })}
                        />
                      </div>
                      <div>
                        <label className="field-label">CPF</label>
                        <input
                          className="input mono"
                          value={form.cpf}
                          onChange={(e) => setForm({ ...form, cpf: e.target.value })}
                        />
                      </div>
                      <div>
                        <label className="field-label">Nascimento</label>
                        <input
                          type="date"
                          className="input"
                          value={form.birthDate}
                          onChange={(e) => setForm({ ...form, birthDate: e.target.value })}
                        />
                      </div>
                      <div>
                        <label className="field-label">Sexo biológico</label>
                        <select
                          className="select"
                          value={form.sex}
                          onChange={(e) => setForm({ ...form, sex: e.target.value })}
                        >
                          <option value="">Não informado</option>
                          <option value="F">Feminino</option>
                          <option value="M">Masculino</option>
                          <option value="I">Indeterminado / Outro</option>
                        </select>
                      </div>
                      {(payers.length > 0 || form.contractId) && (
                        <div>
                          <label className="field-label">Convênio</label>
                          <select className="select" value={form.contractId} onChange={(e) => setForm({ ...form, contractId: e.target.value })}>
                            <option value="">Particular</option>
                            {payers.map((pg) => (
                              <option key={pg.id} value={pg.id}>{pg.name}</option>
                            ))}
                            {form.contractId && !payers.some((pg) => pg.id === form.contractId) && <option value={form.contractId}>Contrato encerrado</option>}
                          </select>
                          <span className="field-hint">As próximas consultas já saem com este convênio como pagador.</span>
                        </div>
                      )}
                      <div>
                        <label className="field-label">Nome da mãe</label>
                        <input
                          className="input"
                          value={form.motherName}
                          onChange={(e) => setForm({ ...form, motherName: e.target.value })}
                        />
                      </div>
                      <div>
                        <label className="field-label">Nome social (opcional)</label>
                        <input
                          className="input"
                          value={form.socialName}
                          onChange={(e) => setForm({ ...form, socialName: e.target.value })}
                        />
                      </div>

                      <div className="p360-span-2" style={{ marginTop: 8, paddingTop: 10, borderTop: "1px solid var(--border, #e5e7eb)" }}>
                        <strong style={{ fontSize: 12, color: "var(--muted, #64748b)", textTransform: "uppercase", letterSpacing: 0.4 }}>
                          Endereço do paciente (receita de controle especial)
                        </strong>
                      </div>
                      <div>
                        <label className="field-label">CEP</label>
                        <input
                          className="input mono"
                          placeholder="00000000"
                          maxLength={8}
                          value={form.addrCep}
                          onChange={(e) => setForm({ ...form, addrCep: e.target.value.replace(/\D/g, "") })}
                        />
                      </div>
                      <div>
                        <label className="field-label">Logradouro</label>
                        <input
                          className="input"
                          placeholder="Rua, Avenida..."
                          value={form.addrStreet}
                          onChange={(e) => setForm({ ...form, addrStreet: e.target.value })}
                        />
                      </div>
                      <div>
                        <label className="field-label">Número</label>
                        <input
                          className="input"
                          placeholder="S/N ou número"
                          value={form.addrNumber}
                          onChange={(e) => setForm({ ...form, addrNumber: e.target.value })}
                        />
                      </div>
                      <div>
                        <label className="field-label">Complemento</label>
                        <input
                          className="input"
                          placeholder="Apto, bloco..."
                          value={form.addrComplement}
                          onChange={(e) => setForm({ ...form, addrComplement: e.target.value })}
                        />
                      </div>
                      <div>
                        <label className="field-label">Bairro</label>
                        <input
                          className="input"
                          value={form.addrNeighborhood}
                          onChange={(e) => setForm({ ...form, addrNeighborhood: e.target.value })}
                        />
                      </div>
                      <div>
                        <label className="field-label">Município</label>
                        <input
                          className="input"
                          value={form.addrCity}
                          onChange={(e) => setForm({ ...form, addrCity: e.target.value })}
                        />
                      </div>
                      <div>
                        <label className="field-label">UF</label>
                        <select
                          className="select"
                          value={form.addrState}
                          onChange={(e) => setForm({ ...form, addrState: e.target.value })}
                        >
                          <option value="">UF</option>
                          {["AC","AL","AP","AM","BA","CE","DF","ES","GO","MA","MT","MS","MG","PA","PB","PR","PE","PI","RJ","RN","RS","RO","RR","SC","SP","SE","TO"].map((uf) => (
                            <option key={uf} value={uf}>{uf}</option>
                          ))}
                        </select>
                      </div>

                      <div className="p360-span-2" style={{ marginTop: 8, paddingTop: 10, borderTop: "1px solid var(--border, #e5e7eb)" }}>
                        <strong style={{ fontSize: 12, color: "var(--muted, #64748b)", textTransform: "uppercase", letterSpacing: 0.4 }}>
                          Contato de emergência / Responsável legal
                        </strong>
                      </div>
                      <div>
                        <label className="field-label">Nome do contato / responsável</label>
                        <input
                          className="input"
                          value={form.emergName}
                          onChange={(e) => setForm({ ...form, emergName: e.target.value })}
                        />
                      </div>
                      <div>
                        <label className="field-label">Vínculo / parentesco</label>
                        <input
                          className="input"
                          placeholder="Ex: Mãe, Cônjuge, Curador"
                          value={form.emergRelationship}
                          onChange={(e) => setForm({ ...form, emergRelationship: e.target.value })}
                        />
                      </div>
                      <div>
                        <label className="field-label">Telefone de emergência</label>
                        <input
                          className="input mono"
                          value={form.emergPhone}
                          onChange={(e) => setForm({ ...form, emergPhone: e.target.value })}
                        />
                      </div>
                      <div style={{ display: "flex", alignItems: "flex-end", paddingBottom: 6 }}>
                        <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, cursor: "pointer" }}>
                          <input
                            type="checkbox"
                            checked={form.emergIsLegalGuardian}
                            onChange={(e) => setForm({ ...form, emergIsLegalGuardian: e.target.checked })}
                          />
                          Responsável legal (menor / curatelado)
                        </label>
                      </div>
                      {canMoney && (
                      <div>
                        <label className="field-label">Valor estimado (R$)</label>
                        <input
                          className="input mono"
                          value={form.estimatedValueReais}
                          onChange={(e) => setForm({ ...form, estimatedValueReais: e.target.value })}
                        />
                      </div>
                      )}
                      {clinical && (
                      <>
                      <div className="p360-span-2">
                        <label className="field-label">Alergias (destaque vermelho no topo)</label>
                        <input
                          className="input"
                          value={form.allergies}
                          onChange={(e) => setForm({ ...form, allergies: e.target.value })}
                          placeholder="Ex: Dipirona, Penicilina ou Nenhuma conhecida"
                        />
                      </div>
                      <div className="p360-span-2">
                        <label className="field-label">Medicamentos em uso</label>
                        <input
                          className="input"
                          value={form.medications}
                          onChange={(e) => setForm({ ...form, medications: e.target.value })}
                        />
                      </div>
                      <div className="p360-span-2">
                        <label className="field-label">Queixa principal</label>
                        <textarea
                          className="textarea"
                          rows={2}
                          value={form.chiefComplaint}
                          onChange={(e) => setForm({ ...form, chiefComplaint: e.target.value })}
                        />
                      </div>
                      </>
                      )}
                    </div>

                    {!clinical && (
                      <p className="ex-privacy">
                        Alergias, queixa, triagem e prontuário ficam com a equipe clínica. A recepção cuida do cadastro.
                      </p>
                    )}

                    {clinical && patient?.triage && Object.keys(patient.triage).length > 0 && (
                      <div className="p360-triage-box">
                        <div className="p360-section-title" style={{ marginBottom: 8 }}>
                          Pré-Triagem Digital Preenchida
                        </div>
                        <div className="p360-triage-grid">
                          {Object.entries(patient.triage).map(([k, v]) => (
                            <div key={k}>
                              <span className="p360-triage-key">{k}: </span>
                              <span>{String(v)}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </form>
                )}

                {tab === "resumo" && patient?.id && (
                  <ConsentimentosPanel patientId={patient.id} />
                )}

                {tab === "prontuario" && clinical && (
                  <div className="p360-section">
                    {patient && (
                      <ClinicalProvenancePanel
                        patientId={patient.id}
                        allergies={data?.structuredAllergies || []}
                        medications={data?.structuredMedications || []}
                        legacyAllergies={patient.allergies}
                        legacyMedications={patient.medications}
                        canEdit={canProblems}
                        onChanged={() => {
                          void loadPatient();
                        }}
                      />
                    )}
                    <section className="p360-section p360-problemas">
                      <div className="p360-section-head">
                        <h3 className="p360-section-title">Problemas do paciente</h3>
                        <span className="p360-hint">Marque “Resolvido” quando a queixa acabar. O histórico fica guardado.</span>
                      </div>
                      {patient && <ProblemasPanel patientId={patient.id} canEdit={canProblems} refreshKey={data?.notes?.length || 0} />}
                    </section>
                    <form onSubmit={handleAddNote} className="p360-section">
                      <div className="p360-section-head">
                        <h3 className="p360-section-title">Nova evolução</h3>
                        <button type="submit" className="btn btn-primary btn-sm">
                          <Plus size={14} /> Registrar evolução
                        </button>
                      </div>

                      <OdontogramaPanel
                        value={specialtyData}
                        onChange={(next) => setSpecialtyData(next)}
                        historyTeeth={(data?.notes || []).find((n) => Object.keys(n.specialtyData?.teeth || {}).length > 0)?.specialtyData?.teeth}
                        onCreateProposalFromTeeth={(items) => {
                          setPropTitle(`Plano Odontológico — ${patient?.name || "Paciente"}`);
                          setPropItems(items);
                          setTab("propostas");
                          setFeedback({ kind: "ok", msg: `${items.length} procedimento(s) enviados para Planos. Revise os valores e salve.` });
                        }}
                      />

                      <div className="p360-form-grid">
                        <label className="field">
                          <span className="field-label">Data e hora do atendimento</span>
                          <input
                            className="input"
                            type="datetime-local"
                            value={encounterAt}
                            required={Boolean(encounterModality)}
                            onChange={(e) => {
                              setEncounterAt(e.target.value);
                              setTelemedicineAcknowledged(false);
                            }}
                          />
                        </label>
                        <label className="field">
                          <span className="field-label">Modalidade do atendimento</span>
                          <select
                            className="input"
                            value={encounterModality}
                            required={Boolean(encounterAt)}
                            onChange={(e) => {
                              setEncounterModality(e.target.value);
                              setTelemedicineAcknowledged(false);
                            }}
                          >
                            <option value="">Selecionar modalidade</option>
                            <option value="presencial">Presencial</option>
                            <option value="telemedicina">Telemedicina</option>
                          </select>
                        </label>
                      </div>
                      {encounterModality === "telemedicina" && (
                        <label className="field-label">
                          <input
                            type="checkbox"
                            required
                            checked={telemedicineAcknowledged}
                            onChange={(e) => setTelemedicineAcknowledged(e.target.checked)}
                          />{" "}
                          Registrei a ciência do paciente ou responsável sobre o teleatendimento.
                        </label>
                      )}

                      <div className="p360-form-grid">
                        <div className="p360-cid-field p360-span-2">
                          <label className="field-label">CID-10 odontológico</label>
                          {selectedCid ? (
                            <div className="p360-selected-chip">
                              <span className="mono">{selectedCid.code}</span> — {selectedCid.label}
                              <button
                                type="button"
                                className="p360-chip-clear"
                                onClick={() => setSelectedCid(null)}
                              >
                                <X size={13} />
                              </button>
                            </div>
                          ) : (
                            <>
                              <input
                                className="input"
                                placeholder="Buscar CID (ex.: K02, cárie, gengivite)"
                                value={cidQuery}
                                onChange={(e) => setCidQuery(e.target.value)}
                              />
                              {cidMatches.length > 0 && (
                                <div className="p360-cid-dropdown">
                                  {cidMatches.map((m) => (
                                    <button
                                      key={m.code}
                                      type="button"
                                      className="p360-cid-opt"
                                      onClick={() => {
                                        setSelectedCid(m);
                                        setCidQuery("");
                                      }}
                                    >
                                      <div className="p360-cid-opt-main">
                                        <span className="p360-cid-code">{m.code}</span>
                                        <span className="p360-cid-desc">{m.label}</span>
                                      </div>
                                    </button>
                                  ))}
                                </div>
                              )}
                            </>
                          )}
                        </div>

                        <label>
                          <span className="field-label">{SOAP_LABELS.s}</span>
                          <textarea
                            className="textarea"
                            rows={2}
                            value={soap.subjective}
                            onChange={(e) => setSoap({ ...soap, subjective: e.target.value })}
                          />
                        </label>
                        <label>
                          <span className="field-label">{SOAP_LABELS.o}</span>
                          <textarea
                            className="textarea"
                            rows={2}
                            value={soap.objective}
                            onChange={(e) => setSoap({ ...soap, objective: e.target.value })}
                          />
                        </label>
                        <label>
                          <span className="field-label">{SOAP_LABELS.a}</span>
                          <textarea
                            className="textarea"
                            rows={2}
                            value={soap.assessment}
                            onChange={(e) => setSoap({ ...soap, assessment: e.target.value })}
                          />
                        </label>
                        <label>
                          <span className="field-label">{SOAP_LABELS.p}</span>
                          <textarea
                            className="textarea"
                            rows={2}
                            value={soap.plan}
                            onChange={(e) => setSoap({ ...soap, plan: e.target.value })}
                          />
                        </label>
                      </div>

                      {(() => {
                        const cdsAlerts = checkPrescriptionCds(rxItems, patient?.allergies, patient?.medications);
                        const hasHard = cdsAlerts.some((a) => a.severity === "hard");
                        if (cdsAlerts.length === 0) return null;
                        return (
                          <div className="esp-alerts" style={{ marginTop: 10 }}>
                            {cdsAlerts.map((a) => (
                              <div key={a.id} className={`esp-alert ${a.severity === "hard" ? "is-err" : "is-warn"}`}>
                                <div>
                                  <strong>{a.title}</strong>
                                  <div className="esp-card-sub">{a.detail}</div>
                                </div>
                              </div>
                            ))}
                            <div className="esp-card-sub" style={{ padding: "2px 4px" }}>
                              <strong>Governança clínica:</strong> alertas de apoio à decisão (regras iniciais demonstrativas — exigem revisão e validação pelo responsável técnico/clínico; não bloqueiam a prescrição).
                            </div>
                            {hasHard && (
                              <input
                                className="input"
                                placeholder="Observação / justificativa clínica opcional (registrada na auditoria se preenchida)..."
                                value={cdsOverrideReason}
                                onChange={(e) => setCdsOverrideReason(e.target.value)}
                              />
                            )}
                          </div>
                        );
                      })()}

                      <div className="p360-rx-editor">
                        <div className="p360-section-head">
                          <span className="field-label" style={{ margin: 0 }}>
                            Prescrição estruturada (DCB/ANVISA · Receita Simples ou Controlada)
                          </span>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => setRxItems([...rxItems, emptyRxItem()])}
                          >
                            <Plus size={13} /> Item
                          </button>
                        </div>
                        {rxItems.map((rx, idx) => {
                          const suggestions = dcbSuggestions[idx] || [];
                          const isNotif = rx.prescriptionType === "notificacao_a" || rx.prescriptionType === "notificacao_b";
                          return (
                            <div
                              key={idx}
                              style={{
                                display: "grid",
                                gap: 6,
                                padding: 10,
                                borderRadius: 10,
                                border: "1px solid var(--borda)",
                                background: "var(--superficie)",
                                marginBottom: 8,
                              }}
                            >
                              <div style={{ display: "grid", gridTemplateColumns: "1.6fr 1fr auto", gap: 6, alignItems: "center" }}>
                                <div style={{ position: "relative" }}>
                                  <input
                                    className="input"
                                    placeholder="Princípio ativo (DCB) ou nome comercial (ex.: Amoxicilina, Rivotril)..."
                                    value={rx.drug}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      const next = [...rxItems];
                                      next[idx] = { ...rx, drug: val };
                                      setRxItems(next);
                                      if (val.trim().length >= 2) {
                                        api.admin
                                          .searchDcb(val.trim(), 8)
                                          .then((res) => setDcbSuggestions((prev) => ({ ...prev, [idx]: res.items || [] })))
                                          .catch(() => {});
                                      } else {
                                        setDcbSuggestions((prev) => ({ ...prev, [idx]: [] }));
                                      }
                                    }}
                                  />
                                  {suggestions.length > 0 && (
                                    <div
                                      style={{
                                        position: "absolute",
                                        zIndex: 30,
                                        left: 0,
                                        right: 0,
                                        top: "100%",
                                        marginTop: 2,
                                        background: "var(--superficie)",
                                        border: "1px solid var(--borda)",
                                        borderRadius: 8,
                                        boxShadow: "0 8px 24px rgba(0,0,0,0.14)",
                                        maxHeight: 200,
                                        overflowY: "auto",
                                      }}
                                    >
                                      {suggestions.map((s) => (
                                        <button
                                          key={s.dcbCode}
                                          type="button"
                                          style={{
                                            width: "100%",
                                            textAlign: "left",
                                            padding: "7px 10px",
                                            border: 0,
                                            borderBottom: "1px solid var(--borda)",
                                            background: "transparent",
                                            cursor: "pointer",
                                            fontSize: 12.5,
                                          }}
                                          onClick={() => {
                                            const next = [...rxItems];
                                            next[idx] = {
                                              ...rx,
                                              drug: s.dcbName,
                                              activeIngredient: s.dcbName,
                                              dcbCode: s.dcbCode,
                                              concentration: rx.concentration || s.defaultConcentration,
                                              pharmaceuticalForm: rx.pharmaceuticalForm || s.defaultForm,
                                              route: rx.route || s.defaultRoute,
                                              prescriptionType: s.prescriptionType,
                                              anvisaList: s.anvisaList,
                                            };
                                            setRxItems(next);
                                            setDcbSuggestions((prev) => ({ ...prev, [idx]: [] }));
                                          }}
                                        >
                                          <div style={{ fontWeight: 700 }}>
                                            {s.dcbName}{" "}
                                            <span style={{ fontWeight: 500, opacity: 0.7 }}>· DCB {s.dcbCode}</span>
                                          </div>
                                          <div style={{ fontSize: 11, color: "var(--tinta-2)" }}>
                                            {s.defaultConcentration} · {s.defaultForm} · {s.anvisaList}
                                          </div>
                                        </button>
                                      ))}
                                    </div>
                                  )}
                                </div>
                                <select
                                  className="input"
                                  aria-label="Tipo de receita"
                                  value={rx.prescriptionType || "simples"}
                                  onChange={(e) => {
                                    const next = [...rxItems];
                                    next[idx] = { ...rx, prescriptionType: e.target.value as PrescriptionType };
                                    setRxItems(next);
                                  }}
                                >
                                  <option value="simples">Receita Simples</option>
                                  <option value="antimicrobiano">Antimicrobiano (RDC 471)</option>
                                  <option value="controle_especial_c1">Controle Especial C1 (2 vias)</option>
                                  <option value="notificacao_b">Notificação B (Azul)</option>
                                  <option value="notificacao_a">Notificação A (Amarela)</option>
                                </select>
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  title="Remover item da prescrição"
                                  aria-label="Remover item da prescrição"
                                  onClick={() => {
                                    if (rxItems.length <= 1) {
                                      setRxItems([emptyRxItem()]);
                                    } else {
                                      setRxItems(rxItems.filter((_, i) => i !== idx));
                                    }
                                    setDcbSuggestions((prev) => ({ ...prev, [idx]: [] }));
                                  }}
                                >
                                  <Trash size={13} />
                                </button>
                              </div>
                              <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 6 }}>
                                <input
                                  className="input"
                                  placeholder="Concentração (500 mg)"
                                  value={rx.concentration || ""}
                                  onChange={(e) => {
                                    const next = [...rxItems];
                                    next[idx] = { ...rx, concentration: e.target.value };
                                    setRxItems(next);
                                  }}
                                />
                                <input
                                  className="input"
                                  placeholder="Forma (Comprimido)"
                                  value={rx.pharmaceuticalForm || ""}
                                  onChange={(e) => {
                                    const next = [...rxItems];
                                    next[idx] = { ...rx, pharmaceuticalForm: e.target.value };
                                    setRxItems(next);
                                  }}
                                />
                                <input
                                  className="input"
                                  placeholder="Via (Oral)"
                                  value={rx.route || ""}
                                  onChange={(e) => {
                                    const next = [...rxItems];
                                    next[idx] = { ...rx, route: e.target.value };
                                    setRxItems(next);
                                  }}
                                />
                                <input
                                  className="input"
                                  placeholder="Qtd. (1 caixa / 30 cp)"
                                  value={rx.quantity || ""}
                                  onChange={(e) => {
                                    const next = [...rxItems];
                                    next[idx] = { ...rx, quantity: e.target.value };
                                    setRxItems(next);
                                  }}
                                />
                              </div>
                              <div style={{ display: "grid", gridTemplateColumns: "1.2fr 1fr 0.9fr 1.2fr", gap: 6 }}>
                                <input
                                  className="input"
                                  placeholder="Posologia (ex.: 1 cp)"
                                  value={rx.dosage}
                                  onChange={(e) => {
                                    const next = [...rxItems];
                                    next[idx] = { ...rx, dosage: e.target.value };
                                    setRxItems(next);
                                  }}
                                />
                                <input
                                  className="input"
                                  placeholder="Frequência (8/8h)"
                                  value={rx.frequency || ""}
                                  onChange={(e) => {
                                    const next = [...rxItems];
                                    next[idx] = { ...rx, frequency: e.target.value };
                                    setRxItems(next);
                                  }}
                                />
                                <input
                                  className="input"
                                  placeholder="Duração (7 dias)"
                                  value={rx.duration || ""}
                                  onChange={(e) => {
                                    const next = [...rxItems];
                                    next[idx] = { ...rx, duration: e.target.value };
                                    setRxItems(next);
                                  }}
                                />
                                <input
                                  className="input"
                                  placeholder="Orientação adicional"
                                  value={rx.instructions}
                                  onChange={(e) => {
                                    const next = [...rxItems];
                                    next[idx] = { ...rx, instructions: e.target.value };
                                    setRxItems(next);
                                  }}
                                />
                              </div>
                              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, fontSize: 12 }}>
                                {rx.dcbCode && <span className="badge badge-neutral">DCB {rx.dcbCode}</span>}
                                {rx.anvisaList && <span className="badge badge-warn">{rx.anvisaList}</span>}
                                <label style={{ display: "inline-flex", alignItems: "center", gap: 5, cursor: "pointer" }}>
                                  <input
                                    type="checkbox"
                                    checked={Boolean(rx.continuousUse)}
                                    onChange={(e) => {
                                      const next = [...rxItems];
                                      next[idx] = { ...rx, continuousUse: e.target.checked };
                                      setRxItems(next);
                                    }}
                                  />
                                  Uso contínuo
                                </label>
                                {isNotif && (
                                  <input
                                    className="input"
                                    style={{ maxWidth: 220, height: 28, fontSize: 12 }}
                                    placeholder="Nº Notificação VISA (obrigatório A/B)"
                                    value={rx.notificationNumber || ""}
                                    onChange={(e) => {
                                      const next = [...rxItems];
                                      next[idx] = { ...rx, notificationNumber: e.target.value };
                                      setRxItems(next);
                                    }}
                                  />
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </form>

                    <div className="p360-list" style={{ marginTop: 16 }}>
                      {(data?.notes || []).length === 0 ? (
                        <div style={{ color: "var(--tinta-2)", padding: 12 }}>
                          Nenhuma evolução clínica registrada ainda.
                        </div>
                      ) : (
                        (data?.notes || []).map((n) => (
                          <div key={n.id} className="p360-list-row">
                            <div className="p360-row-top">
                              <strong>
                                {n.encounterAt ? "Registro em " : ""}{formatDateBr(n.createdAt)} · {n.professionalName || "Profissional"}
                                {n.parentNoteId ? (
                                  <span className="badge badge-warn" style={{ marginLeft: 8 }}>Adendo / Retificação</span>
                                ) : n.status !== "draft" ? (
                                  <span className="badge badge-ok" style={{ marginLeft: 8 }}>Finalizada</span>
                                ) : (
                                  <span className="badge badge-neutral" style={{ marginLeft: 8 }}>Rascunho</span>
                                )}
                              </strong>
                              <div className="p360-inline-actions">
                                {!n.parentNoteId && n.status !== "draft" && (
                                  <button
                                    type="button"
                                    className="btn btn-secondary btn-sm"
                                    onClick={() => {
                                      setAmendFor(amendFor === n.id ? null : n.id);
                                      setAmendReason("");
                                      setAmendContent("");
                                    }}
                                  >
                                    + Adendo
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => setPrintDoc({ kind: "relatorio", note: n })}
                                >
                                  <Printer size={13} /> Relatório
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => setPrintDoc({ kind: "receita", note: n })}
                                >
                                  Receita
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => setPrintDoc({ kind: "atestado", note: n })}
                                >
                                  Atestado
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => setPrintDoc({ kind: "guia", note: n })}
                                >
                                  Guia
                                </button>
                              </div>
                            </div>
                            {n.encounterAt && (
                              <div>
                                Atendimento {n.encounterModality === "telemedicina" ? "por telemedicina" : "presencial"} ·{" "}
                                {new Date(n.encounterAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}
                              </div>
                            )}
                            {n.cidCode && (
                              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 6 }}>
                                <span className="badge badge-info mono">
                                  CID {n.cidCode} {n.cidLabel ? `· ${n.cidLabel}` : ""}
                                </span>
                              </div>
                            )}
                            <SpecialtySummary specialtyData={n.specialtyData} />
                            {n.parentNoteId && (
                              <div className="p360-soap-block">
                                {n.amendmentReason && (
                                  <div className="p360-soap-line">
                                    <strong>Motivo:</strong> {n.amendmentReason}
                                  </div>
                                )}
                                {n.content && (
                                  <div className="p360-soap-line">
                                    <strong>Adendo:</strong> {n.content}
                                  </div>
                                )}
                              </div>
                            )}
                            {amendFor === n.id && (
                              <div className="odonto-editor" style={{ marginTop: 8 }}>
                                <div className="esp-subbox-head">
                                  <span>Novo adendo ou retificação (o registro original não muda)</span>
                                </div>
                                <input
                                  className="input"
                                  placeholder="Motivo do adendo (ex: Resultado de exame complementar)"
                                  value={amendReason}
                                  onChange={(e) => setAmendReason(e.target.value)}
                                />
                                <textarea
                                  className="textarea"
                                  rows={2}
                                  placeholder="Texto do adendo ou retificação..."
                                  value={amendContent}
                                  onChange={(e) => setAmendContent(e.target.value)}
                                />
                                {myProfessionalId &&
                                  (!amendCidOpen ? (
                                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAmendCidOpen(true)}>
                                      Corrigir o CID desta evolução
                                    </button>
                                  ) : (
                                    <div className="p360-amend-cid">
                                      <span className="field-hint">
                                        A evolução original fica guardada como está. Deixe em branco se o CID não muda.
                                        {n.cidCode ? ` Hoje: CID ${n.cidCode}.` : ""}
                                      </span>
                                      <label className="field-label">CID-10 correto</label>
                                      <CidPicker code={amendCid.code} name={amendCid.name} onPick={(code, name) => setAmendCid({ code, name })} />
                                    </div>
                                  ))}
                                <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setAmendFor(null); setAmendCidOpen(false); setAmendCid({ code: "", name: "" }); }}>
                                    Cancelar
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-primary btn-sm"
                                    onClick={async () => {
                                      if (!patient) return;
                                      try {
                                        await api.admin.addNoteAmendment(patient.id, n.id, {
                                          reason: amendReason,
                                          content: amendContent,
                                          ...(amendCid.code ? { cidCode: amendCid.code, cidLabel: amendCid.name } : {}),
                                        });
                                        const corrigiu = Boolean(amendCid.code);
                                        setAmendFor(null);
                                        setAmendReason("");
                                        setAmendContent("");
                                        setAmendCidOpen(false);
                                        setAmendCid({ code: "", name: "" });
                                        setFeedback({
                                          kind: "ok",
                                          msg: corrigiu
                                            ? "Retificação registrada. O CID corrigido passa a valer; o original continua guardado."
                                            : "Adendo registrado e vinculado à evolução original.",
                                        });
                                        await loadPatient();
                                        onChanged();
                                      } catch (err) {
                                        setFeedback({ kind: "err", msg: err instanceof Error ? err.message : "Erro ao registrar adendo." });
                                      }
                                    }}
                                  >
                                    Salvar adendo
                                  </button>
                                </div>
                              </div>
                            )}
                            <div className="p360-soap-block">
                              {n.subjective && (
                                <div className="p360-soap-line">
                                  <strong>S:</strong> {n.subjective}
                                </div>
                              )}
                              {n.objective && (
                                <div className="p360-soap-line">
                                  <strong>O:</strong> {n.objective}
                                </div>
                              )}
                              {n.assessment && (
                                <div className="p360-soap-line">
                                  <strong>A:</strong> {n.assessment}
                                </div>
                              )}
                              {n.plan && (
                                <div className="p360-soap-line">
                                  <strong>P:</strong> {n.plan}
                                </div>
                              )}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}

                {tab === "propostas" && canPlans && (
                  <div className="p360-section">
                    <form onSubmit={handleCreateProposal} className="p360-section">
                      <div className="p360-section-head">
                        <h3 className="p360-section-title">Novo Plano / Orçamento com Pix</h3>
                        <button type="submit" className="btn btn-primary btn-sm">
                          <Plus size={14} /> Gerar proposta
                        </button>
                      </div>
                      <div className="p360-form-grid">
                        <div className="p360-span-2">
                          <label className="field-label">Título do plano</label>
                          <input
                            className="input"
                            placeholder="Ex: Protocolo Longevidade 90 dias"
                            value={propTitle}
                            onChange={(e) => setPropTitle(e.target.value)}
                          />
                        </div>
                      </div>
                      {propItems.map((it, idx) => (
                        <div key={idx} className="p360-prop-item-row">
                          <input
                            className="input"
                            placeholder="Procedimento / etapa"
                            value={it.title}
                            onChange={(e) => {
                              const next = [...propItems];
                              next[idx] = { ...it, title: e.target.value };
                              setPropItems(next);
                            }}
                          />
                          <input
                            type="number"
                            min={1}
                            className="input mono"
                            value={it.qty}
                            onChange={(e) => {
                              const next = [...propItems];
                              next[idx] = { ...it, qty: Number(e.target.value) || 1 };
                              setPropItems(next);
                            }}
                          />
                          <input
                            className="input mono"
                            placeholder="Valor R$"
                            value={it.unitReais}
                            onChange={(e) => {
                              const next = [...propItems];
                              next[idx] = { ...it, unitReais: e.target.value };
                              setPropItems(next);
                            }}
                          />
                          {propItems.length > 1 && (
                            <button
                              type="button"
                              className="pulso-icon-btn"
                              onClick={() => setPropItems(propItems.filter((_, i) => i !== idx))}
                            >
                              <Trash size={14} />
                            </button>
                          )}
                        </div>
                      ))}
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        style={{ alignSelf: "flex-start" }}
                        onClick={() =>
                          setPropItems([...propItems, { title: "", qty: 1, unitReais: "" }])
                        }
                      >
                        <Plus size={13} /> Adicionar item
                      </button>
                    </form>

                    <div className="p360-list" style={{ marginTop: 16 }}>
                      {(data?.proposals || []).length === 0 ? (
                        <div style={{ color: "var(--tinta-2)", padding: 12 }}>
                          Nenhum orçamento enviado para este paciente.
                        </div>
                      ) : (
                        (data?.proposals || []).map((pr) => (
                          <div key={pr.id} className="p360-list-row">
                            <div className="p360-row-top">
                              <div>
                                <strong>{pr.title}</strong>
                                <div style={{ fontSize: 12, color: "var(--tinta-2)" }}>
                                  {formatDateBr(pr.createdAt)} ·{" "}
                                  <span className="mono">{formatCurrency(pr.totalCents)}</span>
                                </div>
                              </div>
                              <div className="p360-inline-actions">
                                <span className="badge badge-neutral">{pr.status}</span>
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => copyProposalLink(pr.token)}
                                >
                                  {copiedToken === pr.token ? <Check size={13} /> : <Copy size={13} />}
                                  {copiedToken === pr.token ? "Copiado" : "Link /p/"}
                                </button>
                              </div>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}

                {tab === "financeiro" && canMoney && (
                  <div className="p360-section">
                    <h3 className="p360-section-title">Agendamentos ({data?.appointments?.length || 0})</h3>
                    <div className="p360-list">
                      {(data?.appointments || []).map((a) => (
                        <div key={a.id} className="p360-list-row">
                          <div className="p360-row-top">
                            <span>
                              <Calendar size={13} style={{ verticalAlign: "middle", marginRight: 6 }} />
                              <strong>{a.serviceTitle || "Consulta"}</strong> · {formatDateBr(a.startsAt)}
                            </span>
                            <span className="badge badge-neutral">{a.status}</span>
                          </div>
                        </div>
                      ))}
                    </div>

                    <h3 className="p360-section-title" style={{ marginTop: 16 }}>
                      Transações ({data?.transactions?.length || 0})
                    </h3>
                    <div className="p360-list">
                      {(data?.transactions || []).map((tx) => (
                        <div key={tx.id} className="p360-list-row">
                          <div className="p360-row-top">
                            <div>
                              <strong>{tx.description}</strong>
                              <div style={{ fontSize: 12, color: "var(--tinta-2)" }}>
                                {tx.method || "pix"} · {tx.dueDate ? formatDateBr(tx.dueDate) : "—"}
                              </div>
                            </div>
                            <div style={{ textAlign: "right" }}>
                              <div className="mono" style={{ fontWeight: 700 }}>
                                {formatCurrency(tx.amountCents)}
                              </div>
                              <span
                                className={`badge ${tx.status === "paid" ? "badge-ok" : "badge-warn"}`}
                              >
                                {tx.status === "paid" ? "Pago" : "Pendente"}
                              </span>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          {atendimento && clinical && (
            <div className={`p360-atend${desfecho.open ? " is-open" : ""}`}>
              {!desfecho.open ? (
                <div className="p360-atend-bar">
                  <span className="p360-atend-live" aria-hidden="true" />
                  <span className="p360-atend-text">
                    <strong>Em atendimento</strong>
                    <span>Registre a evolução e finalize quando terminar.</span>
                  </span>
                  {(data?.notes || []).length > 0 && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => setPrintDoc({ kind: "relatorio", note: (data?.notes || [])[0] })}
                      title="Relatório da última evolução, para imprimir ou salvar em PDF"
                    >
                      <Printer size={16} /> Relatório
                    </button>
                  )}
                  <button type="button" className="btn btn-primary" onClick={() => setDesfecho((d) => ({ ...d, open: true }))}>
                    <Check size={16} /> Finalizar atendimento
                  </button>
                </div>
              ) : (
                <div className="p360-desfecho">
                  <div className="p360-desfecho-head">
                    <strong>Desfecho</strong>
                    <span>O que a recepção faz depois</span>
                  </div>
                  <div className="p360-desfecho-opts" role="radiogroup" aria-label="Desfecho do atendimento">
                    {(
                      [
                        ["liberar", "Liberar", "Atendimento concluído"],
                        ["retorno", "Retorno", "A recepção agenda"],
                        ["encaminhar", "Encaminhar", "Outro serviço"],
                      ] as Array<[DesfechoTipo, string, string]>
                    ).map(([k, label, hint]) => (
                      <button
                        key={k}
                        type="button"
                        role="radio"
                        aria-checked={desfecho.tipo === k}
                        className={`p360-desfecho-opt${desfecho.tipo === k ? " is-on" : ""}`}
                        onClick={() => setDesfecho((d) => ({ ...d, tipo: k }))}
                      >
                        <strong>{label}</strong>
                        <span>{hint}</span>
                      </button>
                    ))}
                  </div>
                  {desfecho.tipo === "retorno" && (
                    <div className="p360-desfecho-row">
                      <label className="field-label" htmlFor="ret-dias">
                        Retorno em
                      </label>
                      <div className="p360-ret-chips">
                        {["7", "15", "30", "60", "90", "180"].map((d) => (
                          <button
                            key={d}
                            type="button"
                            className={`ex-chip${desfecho.retornoDias === d ? " is-on" : ""}`}
                            onClick={() => setDesfecho((x) => ({ ...x, retornoDias: d }))}
                          >
                            {d} dias
                          </button>
                        ))}
                        <input
                          id="ret-dias"
                          className="input mono p360-ret-input"
                          inputMode="numeric"
                          value={desfecho.retornoDias}
                          onChange={(e) => setDesfecho((x) => ({ ...x, retornoDias: e.target.value.replace(/\D/g, "").slice(0, 3) }))}
                          aria-label="Dias até o retorno"
                        />
                      </div>
                    </div>
                  )}
                  {desfecho.tipo === "encaminhar" && (
                    <div className="p360-desfecho-row">
                      <label className="field-label" htmlFor="encaminha">
                        Encaminhar para
                      </label>
                      <input
                        id="encaminha"
                        className="input"
                        value={desfecho.encaminhamento}
                        onChange={(e) => setDesfecho((x) => ({ ...x, encaminhamento: e.target.value }))}
                        placeholder="Ex.: Ortodontia, cirurgia bucomaxilofacial"
                      />
                    </div>
                  )}
                  <div className="p360-desfecho-row">
                    <label className="field-label" htmlFor="recado-rec">
                      Recado para a recepção (sem dado clínico)
                    </label>
                    <input
                      id="recado-rec"
                      className="input"
                      value={desfecho.recado}
                      onChange={(e) => setDesfecho((x) => ({ ...x, recado: e.target.value }))}
                      placeholder="Ex: trazer os exames no retorno"
                    />
                  </div>
                  <div className="p360-desfecho-foot">
                    <button type="button" className="btn btn-ghost" onClick={() => setDesfecho((d) => ({ ...d, open: false }))}>
                      Voltar
                    </button>
                    <button type="button" className="btn btn-primary" disabled={desfecho.busy} onClick={() => void finalizar()}>
                      <Check size={16} /> {desfecho.busy ? "Finalizando…" : "Finalizar e avisar a recepção"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {printDoc && patient && (
        <DocumentoClinico
          kind={printDoc.kind}
          note={printDoc.note}
          clinic={data?.clinic}
          patient={{ id: patient.id, name: patient.name, cpf: patient.cpf, birthDate: patient.birthDate, phone: patient.phone, address: patient.addressLine || "" }}
          onClose={() => setPrintDoc(null)}
        />
      )}
    </>
  );
};

