import React, { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import {
  TriangleExclamationPoint,
  ChevronLeft,
  ChevronRight,
  MessageCircle,
  Plus,
  RefreshCw,
  Search,
  UserPlus,
  X,
} from "lucide-react";
import {
  api,
  formatCurrency,
  formatDateBr,
  type AdminContextResponse,
} from "../lib/api";

const PatientDrawer360 = lazy(() =>
  import("../components/PatientDrawer360").then((m) => ({ default: m.PatientDrawer360 })),
);

interface CrmStage {
  key: string;
  label: string;
  order: number;
  count: number;
  estimatedValueCents: number;
}

interface CrmPatient {
  id: string;
  name: string;
  phone: string;
  email?: string;
  stage: string;
  estimatedValueCents: number;
  source?: string;
  allergies?: string;
  chiefComplaint?: string;
  tags?: string[];
  appointmentsCount?: number;
  openProposalsCount?: number;
  openProposalsCents?: number;
  totalPaidCents?: number;
  nextAppointmentAt?: string | null;
  whatsappUrl?: string;
}

interface PatientsPayload {
  total: number;
  stages: CrmStage[];
  patients: CrmPatient[];
}

export const AdminCrm: React.FC<{
  context: AdminContextResponse | null;
  onRefreshContext?: () => void;
}> = ({ context, onRefreshContext }) => {
  const [data, setData] = useState<PatientsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [selectedPatientId, setSelectedPatientId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropStage, setDropStage] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [newForm, setNewForm] = useState({
    name: "",
    phone: "",
    email: "",
    stage: "lead_site",
    estimatedValueReais: "450",
    chiefComplaint: "",
  });

  const loadPatients = useCallback(async () => {
    setLoading(true);
    try {
      const res = (await api.admin.listPatients()) as unknown as PatientsPayload;
      setData(res);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPatients();
  }, [loadPatients, context?.clinic?.id]);

  const stages = useMemo(
    () =>
      data?.stages || [
        { key: "lead_site", label: "Lead do Site", order: 0, count: 0, estimatedValueCents: 0 },
        { key: "agendado", label: "Agendado", order: 1, count: 0, estimatedValueCents: 0 },
        { key: "avaliado", label: "Avaliado", order: 2, count: 0, estimatedValueCents: 0 },
        { key: "proposta_enviada", label: "Proposta Enviada", order: 3, count: 0, estimatedValueCents: 0 },
        { key: "em_tratamento", label: "Em Tratamento", order: 4, count: 0, estimatedValueCents: 0 },
        { key: "recorrente", label: "Recorrente", order: 5, count: 0, estimatedValueCents: 0 },
      ],
    [data],
  );

  const sources = useMemo(() => {
    const s = new Set<string>();
    (data?.patients || []).forEach((p) => {
      if (p.source) s.add(p.source);
    });
    return Array.from(s);
  }, [data]);

  const filteredPatients = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.patients || []).filter((p) => {
      if (sourceFilter && p.source !== sourceFilter) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.phone || "").toLowerCase().includes(q) ||
        (p.chiefComplaint || "").toLowerCase().includes(q) ||
        (p.email || "").toLowerCase().includes(q)
      );
    });
  }, [data, search, sourceFilter]);

  const totalPipelineCents = useMemo(
    () => filteredPatients.reduce((acc, p) => acc + (p.estimatedValueCents || 0), 0),
    [filteredPatients],
  );

  const moveStage = async (patientId: string, targetStage: string) => {
    setData((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        patients: prev.patients.map((p) =>
          p.id === patientId ? { ...p, stage: targetStage } : p,
        ),
      };
    });
    try {
      await api.admin.movePatientStage(patientId, targetStage);
      await loadPatients();
      onRefreshContext?.();
    } catch {
      await loadPatients();
    }
  };

  const handleCreatePatient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newForm.name.trim()) return;
    await api.admin.createPatient({
      name: newForm.name.trim(),
      phone: newForm.phone.trim(),
      email: newForm.email.trim(),
      stage: newForm.stage,
      estimatedValueCents: Math.round(
        (parseFloat(newForm.estimatedValueReais.replace(",", ".")) || 0) * 100,
      ),
      chiefComplaint: newForm.chiefComplaint.trim(),
    });
    setNewOpen(false);
    setNewForm({
      name: "",
      phone: "",
      email: "",
      stage: "lead_site",
      estimatedValueReais: "450",
      chiefComplaint: "",
    });
    await loadPatients();
    onRefreshContext?.();
  };

  return (
    <div className="crm-page">
      <div className="page-head">
        <div>
          <h1 className="page-title">CRM Kanban</h1>
          <p className="page-sub">
            Arraste pacientes entre etapas, acompanhe o dinheiro em jogo por coluna e abra a Ficha 360° com odontograma e CID-10.
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-secondary" onClick={loadPatients}>
            <RefreshCw size={15} /> Atualizar
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setNewOpen(true)}>
            <UserPlus size={15} /> Novo paciente
          </button>
        </div>
      </div>

      <div className="crm-toolbar">
        <div className="crm-search-wrap">
          <Search size={16} className="crm-search-icon" />
          <input
            className="input"
            type="text"
            placeholder="Buscar paciente por nome, WhatsApp ou queixa..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        <select
          className="select"
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value)}
          aria-label="Filtrar por origem"
        >
          <option value="">Todas as origens</option>
          {sources.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>

        <div className="crm-pipeline-bar">
          <div className="crm-pipeline-total">
            <span className="crm-pipeline-label">Em jogo no funil</span>
            <span className="crm-pipeline-value">{formatCurrency(totalPipelineCents)}</span>
          </div>
          <span className="badge badge-neutral mono">{filteredPatients.length} pacientes</span>
        </div>
      </div>

      {loading && !data ? (
        <div className="crm-board-scroll" aria-busy="true">
          <div className="crm-board">
            {[0, 1, 2, 3, 4].map((i) => (
              <section key={i} className="crm-col" style={{ minHeight: 420 }}>
                <div className="crm-col-head">
                  <span className="sk sk-line w-48" />
                </div>
                <div className="crm-col-list">
                  <div className="sk sk-card" />
                  <div className="sk sk-card" />
                </div>
              </section>
            ))}
          </div>
        </div>
      ) : (
        <div className="crm-board-scroll">
          <div className="crm-board">
            {stages.map((st, stageIdx) => {
              const colPatients = filteredPatients.filter((p) => p.stage === st.key);
              const colSum = colPatients.reduce((acc, p) => acc + (p.estimatedValueCents || 0), 0);

              return (
                <section
                  key={st.key}
                  className={`crm-col${dropStage === st.key ? " is-drop-target" : ""}`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDropStage(st.key);
                  }}
                  onDragLeave={() => setDropStage(null)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDropStage(null);
                    const id = e.dataTransfer.getData("text/plain") || draggingId;
                    setDraggingId(null);
                    if (id) moveStage(id, st.key);
                  }}
                >
                  <div className="crm-col-head">
                    <div className="crm-col-top">
                      <span className="crm-col-name">{st.label}</span>
                      <span className="crm-col-count">{colPatients.length}</span>
                    </div>
                    <div className="crm-col-sum">{formatCurrency(colSum)}</div>
                  </div>

                  <div className="crm-col-list">
                    {colPatients.length === 0 ? (
                      <div className="crm-col-empty">Solte um paciente aqui</div>
                    ) : (
                      colPatients.map((p) => {
                        const hasAllergy =
                          Boolean(p.allergies) &&
                          !/^(nenhuma|nao|não|sem alergia|nada|n\/a)/i.test(p.allergies!.trim());
                        return (
                          <article
                            key={p.id}
                            draggable
                            onDragStart={(e) => {
                              setDraggingId(p.id);
                              e.dataTransfer.setData("text/plain", p.id);
                            }}
                            onDragEnd={() => {
                              setDraggingId(null);
                              setDropStage(null);
                            }}
                            className={`crm-card${draggingId === p.id ? " is-dragging" : ""}`}
                          >
                            <button
                              type="button"
                              className="crm-card-open"
                              onClick={() => setSelectedPatientId(p.id)}
                            >
                              <div className="crm-card-header">
                                <span className="crm-card-name">{p.name}</span>
                                <span className="crm-card-value">
                                  {formatCurrency(p.estimatedValueCents || 0)}
                                </span>
                              </div>
                              <div className="crm-card-meta">
                                <span>{p.source || "direto"}</span>
                                {p.nextAppointmentAt && (
                                  <span>· Próx: {formatDateBr(p.nextAppointmentAt)}</span>
                                )}
                              </div>
                              {p.chiefComplaint && (
                                <p className="crm-card-complaint">{p.chiefComplaint}</p>
                              )}
                              <div className="crm-card-badges">
                                {hasAllergy && (
                                  <span className="badge badge-err">
                                    <TriangleExclamationPoint size={11} /> Alergia
                                  </span>
                                )}
                                {(p.openProposalsCount || 0) > 0 && (
                                  <span className="badge badge-warn">
                                    Proposta {formatCurrency(p.openProposalsCents || 0)}
                                  </span>
                                )}
                                {(p.totalPaidCents || 0) > 0 && (
                                  <span className="badge badge-ok">
                                    Pago {formatCurrency(p.totalPaidCents || 0)}
                                  </span>
                                )}
                              </div>
                            </button>

                            <div className="crm-card-footer">
                              <div className="crm-step-btns">
                                <button
                                  type="button"
                                  className="crm-mini-btn"
                                  disabled={stageIdx === 0}
                                  onClick={() => moveStage(p.id, stages[stageIdx - 1].key)}
                                  title="Voltar etapa"
                                  aria-label="Voltar etapa"
                                >
                                  <ChevronLeft size={13} />
                                </button>
                                <button
                                  type="button"
                                  className="crm-mini-btn"
                                  disabled={stageIdx === stages.length - 1}
                                  onClick={() => moveStage(p.id, stages[stageIdx + 1].key)}
                                  title="Avançar etapa"
                                  aria-label="Avançar etapa"
                                >
                                  <ChevronRight size={13} />
                                </button>
                              </div>
                              {p.whatsappUrl && (
                                <a
                                  href={p.whatsappUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="crm-mini-btn"
                                  title="Abrir WhatsApp"
                                >
                                  <MessageCircle size={13} />
                                </a>
                              )}
                            </div>
                          </article>
                        );
                      })
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        </div>
      )}

      <Dialog open={newOpen} onOpenChange={setNewOpen}>
        <DialogBackdrop className="drawer-backdrop" />
        <DialogContent className="drawer" aria-label="Novo paciente">
          <div className="drawer-head">
            <DialogTitle>Novo paciente no CRM</DialogTitle>
            <button type="button" className="pulso-icon-btn" onClick={() => setNewOpen(false)} aria-label="Fechar">
              <X size={18} />
            </button>
          </div>
          <form className="drawer-body" onSubmit={handleCreatePatient} style={{ display: "grid", gap: 12 }}>
            <div>
              <label className="field-label">Nome completo *</label>
              <input
                className="input"
                required
                value={newForm.name}
                onChange={(e) => setNewForm({ ...newForm, name: e.target.value })}
              />
            </div>
            <div>
              <label className="field-label">WhatsApp</label>
              <input
                className="input mono"
                placeholder="5511999990000"
                value={newForm.phone}
                onChange={(e) => setNewForm({ ...newForm, phone: e.target.value })}
              />
            </div>
            <div>
              <label className="field-label">E-mail</label>
              <input
                className="input"
                value={newForm.email}
                onChange={(e) => setNewForm({ ...newForm, email: e.target.value })}
              />
            </div>
            <div>
              <label className="field-label">Etapa inicial</label>
              <select
                className="select"
                value={newForm.stage}
                onChange={(e) => setNewForm({ ...newForm, stage: e.target.value })}
              >
                {stages.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="field-label">Valor potencial (R$)</label>
              <input
                className="input mono"
                value={newForm.estimatedValueReais}
                onChange={(e) => setNewForm({ ...newForm, estimatedValueReais: e.target.value })}
              />
            </div>
            <div>
              <label className="field-label">Queixa / Interesse</label>
              <textarea
                className="textarea"
                rows={2}
                value={newForm.chiefComplaint}
                onChange={(e) => setNewForm({ ...newForm, chiefComplaint: e.target.value })}
              />
            </div>
            <button type="submit" className="btn btn-primary">
              <Plus size={15} /> Salvar paciente
            </button>
          </form>
        </DialogContent>
      </Dialog>

      {selectedPatientId && (
        <Suspense fallback={null}>
          <PatientDrawer360
            patientId={selectedPatientId}
            context={context}
            onClose={() => setSelectedPatientId(null)}
            onChanged={() => {
              loadPatients();
              onRefreshContext?.();
            }}
          />
        </Suspense>
      )}
    </div>
  );
};
