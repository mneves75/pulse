import React, { useCallback, useEffect, useState } from "react";
import { ShieldCheck, Plus, LoaderCircle, CircleCheck, CircleX, Clock } from "lucide-react";
import { api, ApiError } from "../lib/api";

type ConsentItem = {
  id: string;
  patientId: string;
  category: string;
  status: "granted" | "revoked" | "declined";
  termVersion: string;
  legalBasis: string;
  scopeDetail: string;
  guardianName: string;
  guardianDocument: string;
  evidenceChannel: string;
  recordedBy: string;
  recordedAt: string;
  revocationReason: string;
};

const CATEGORY_LABELS: Record<string, { label: string; hint: string; defaultBasis: string }> = {
  privacy_notice: {
    label: "Ciência do aviso de privacidade",
    hint: "Informação sobre tratamento de dados de saúde (base legal: tutela da saúde).",
    defaultBasis: "tutela_saude",
  },
  procedure: {
    label: "Consentimento informado por procedimento",
    hint: "Exige especificar o procedimento ou exame realizado.",
    defaultBasis: "consent",
  },
  communication_whatsapp: {
    label: "Comunicação via WhatsApp",
    hint: "Lembretes de consulta, orientações e acompanhamento.",
    defaultBasis: "consent",
  },
  communication_email: {
    label: "Comunicação via E-mail",
    hint: "Envio de orientações, recibos e comunicações.",
    defaultBasis: "consent",
  },
  ai_processing: {
    label: "Apoio de IA no atendimento",
    hint: "Ciência/consentimento específico para envio de texto a provedores de IA.",
    defaultBasis: "consent",
  },
  data_sharing: {
    label: "Compartilhamento com terceiros/convênio",
    hint: "Envio de laudos ou dados a outros serviços mediante solicitação.",
    defaultBasis: "consent",
  },
};

const LEGAL_BASIS_LABELS: Record<string, string> = {
  tutela_saude: "Tutela da saúde (LGPD art. 7º, VIII / 11, II, f)",
  consent: "Consentimento do titular (LGPD art. 7º, I / 11, I)",
  obrigacao_legal: "Obrigação legal/regulatória",
  execucao_contrato: "Execução de contrato",
};

const STATUS_LABELS: Record<string, { text: string; color: string }> = {
  granted: { text: "Concedido / Ciente", color: "#0f766e" },
  revoked: { text: "Revogado", color: "#b91c1c" },
  declined: { text: "Recusado", color: "#92400e" },
};

function fmtDate(iso: string) {
  try {
    return new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  } catch {
    return iso;
  }
}

export const ConsentimentosPanel: React.FC<{ patientId: string }> = ({ patientId }) => {
  const [items, setItems] = useState<ConsentItem[]>([]);
  const [latest, setLatest] = useState<Record<string, ConsentItem>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openForm, setOpenForm] = useState(false);
  const [saving, setSaving] = useState(false);

  const [category, setCategory] = useState("privacy_notice");
  const [status, setStatus] = useState<"granted" | "revoked" | "declined">("granted");
  const [legalBasis, setLegalBasis] = useState("tutela_saude");
  const [termVersion, setTermVersion] = useState("2026-12-06");
  const [scopeDetail, setScopeDetail] = useState("");
  const [guardianName, setGuardianName] = useState("");
  const [guardianDocument, setGuardianDocument] = useState("");
  const [evidenceChannel, setEvidenceChannel] = useState("presencial");
  const [revocationReason, setRevocationReason] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.admin.listPatientConsents(patientId);
      setItems(res.items || []);
      setLatest(res.latestByCategory || {});
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Não foi possível carregar consentimentos.");
    } finally {
      setLoading(false);
    }
  }, [patientId]);

  useEffect(() => {
    void load();
  }, [load]);

  const onCategoryChange = (next: string) => {
    setCategory(next);
    const meta = CATEGORY_LABELS[next];
    if (meta) setLegalBasis(meta.defaultBasis);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await api.admin.recordPatientConsent(patientId, {
        category,
        status,
        legalBasis,
        termVersion,
        scopeDetail,
        guardianName,
        guardianDocument,
        evidenceChannel,
        revocationReason: status === "revoked" ? revocationReason : "",
      });
      setScopeDetail("");
      setRevocationReason("");
      setOpenForm(false);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Erro ao registrar consentimento.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ marginTop: 18, paddingTop: 14, borderTop: "1px solid var(--border, #e2e8f0)" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 10 }}>
        <div>
          <div className="p360-section-title" style={{ display: "flex", alignItems: "center", gap: 6, margin: 0 }}>
            <ShieldCheck size={15} aria-hidden="true" /> Consentimentos & Preferências (LGPD)
          </div>
          <p className="field-hint" style={{ margin: "2px 0 0" }}>
            Registro versionado e imutável separando ciência de privacidade, procedimento, comunicação e IA.
          </p>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpenForm((v) => !v)}>
          <Plus size={14} /> {openForm ? "Fechar" : "Registrar"}
        </button>
      </div>

      {error && (
        <div className="p360-feedback is-err" style={{ marginBottom: 10 }}>
          {error}
        </div>
      )}

      {openForm && (
        <form
          onSubmit={handleSubmit}
          style={{
            background: "var(--surface-2, #f8fafc)",
            border: "1px solid var(--border, #e2e8f0)",
            borderRadius: 10,
            padding: 12,
            marginBottom: 12,
            display: "grid",
            gap: 10,
          }}
        >
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div className="field">
              <label className="field-label">Finalidade / Categoria</label>
              <select className="select" value={category} onChange={(e) => onCategoryChange(e.target.value)}>
                {Object.entries(CATEGORY_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>{v.label}</option>
                ))}
              </select>
              <span className="field-hint">{CATEGORY_LABELS[category]?.hint}</span>
            </div>
            <div className="field">
              <label className="field-label">Decisão</label>
              <select className="select" value={status} onChange={(e) => setStatus(e.target.value as "granted" | "revoked" | "declined")}>
                <option value="granted">Concedido / Ciente</option>
                <option value="revoked">Revogado pelo titular</option>
                <option value="declined">Recusado</option>
              </select>
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10 }}>
            <div className="field">
              <label className="field-label">Base legal</label>
              <select className="select" value={legalBasis} onChange={(e) => setLegalBasis(e.target.value)}>
                {Object.entries(LEGAL_BASIS_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="field-label">Canal de coleta</label>
              <select className="select" value={evidenceChannel} onChange={(e) => setEvidenceChannel(e.target.value)}>
                <option value="presencial">Presencial / Assinado</option>
                <option value="triage_web">Pré-triagem online</option>
                <option value="whatsapp">WhatsApp</option>
                <option value="portal">Portal</option>
              </select>
            </div>
            <div className="field">
              <label className="field-label">Versão do termo</label>
              <input className="input" value={termVersion} onChange={(e) => setTermVersion(e.target.value)} maxLength={40} />
            </div>
          </div>

          <div className="field">
            <label className="field-label">
              {category === "procedure" ? "Procedimento específico (obrigatório)" : "Detalhe / Escopo (opcional)"}
            </label>
            <input
              className="input"
              placeholder={category === "procedure" ? "Ex.: Biópsia ambulatorial, sedação, implante dentário..." : "Ex.: Apenas lembretes de consulta"}
              value={scopeDetail}
              onChange={(e) => setScopeDetail(e.target.value)}
              required={category === "procedure"}
              maxLength={300}
            />
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div className="field">
              <label className="field-label">Responsável legal (se menor/incapaz)</label>
              <input className="input" placeholder="Nome do responsável" value={guardianName} onChange={(e) => setGuardianName(e.target.value)} maxLength={140} />
            </div>
            <div className="field">
              <label className="field-label">Documento do responsável (CPF/RG)</label>
              <input className="input" placeholder="Opcional" value={guardianDocument} onChange={(e) => setGuardianDocument(e.target.value)} maxLength={40} />
            </div>
          </div>

          {status === "revoked" && (
            <div className="field">
              <label className="field-label">Motivo da revogação (opcional)</label>
              <input className="input" placeholder="Ex.: Paciente solicitou cancelamento de mensagens" value={revocationReason} onChange={(e) => setRevocationReason(e.target.value)} maxLength={300} />
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpenForm(false)}>Cancelar</button>
            <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
              {saving ? <LoaderCircle size={14} className="spin" /> : null} Salvar registro
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="field-hint">Carregando consentimentos...</div>
      ) : (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))", gap: 8, marginBottom: 10 }}>
            {Object.entries(CATEGORY_LABELS).map(([key, meta]) => {
              const cur = latest[key];
              const st = cur ? STATUS_LABELS[cur.status] : null;
              return (
                <div
                  key={key}
                  style={{
                    border: "1px solid var(--border, #e2e8f0)",
                    borderRadius: 8,
                    padding: "8px 10px",
                    background: "#fff",
                    fontSize: 12,
                  }}
                >
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>{meta.label}</div>
                  {cur ? (
                    <>
                      <div style={{ display: "flex", alignItems: "center", gap: 4, color: st?.color || "#334155", fontWeight: 600 }}>
                        {cur.status === "granted" ? <CircleCheck size={13} /> : <CircleX size={13} />}
                        {st?.text || cur.status} · v{cur.termVersion}
                      </div>
                      <div style={{ color: "#64748b", fontSize: 11, marginTop: 2 }}>
                        {fmtDate(cur.recordedAt)} · {cur.evidenceChannel}
                      </div>
                      {cur.scopeDetail && (
                        <div style={{ color: "#334155", fontSize: 11, marginTop: 2 }}>{cur.scopeDetail}</div>
                      )}
                    </>
                  ) : (
                    <div style={{ color: "#94a3b8", display: "flex", alignItems: "center", gap: 4 }}>
                      <Clock size={12} /> Sem registro
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {items.length > 0 && (
            <details style={{ fontSize: 12 }}>
              <summary style={{ cursor: "pointer", color: "#475569", fontWeight: 500 }}>
                Histórico completo ({items.length} registro{items.length > 1 ? "s" : ""})
              </summary>
              <ul style={{ listStyle: "none", padding: 0, margin: "8px 0 0", display: "grid", gap: 6 }}>
                {items.map((it) => (
                  <li key={it.id} style={{ padding: "6px 8px", borderRadius: 6, background: "#f8fafc", border: "1px solid #e2e8f0" }}>
                    <strong>{CATEGORY_LABELS[it.category]?.label || it.category}</strong> —{" "}
                    <span style={{ color: STATUS_LABELS[it.status]?.color }}>{STATUS_LABELS[it.status]?.text || it.status}</span>{" "}
                    <span style={{ color: "#64748b" }}>
                      (v{it.termVersion} · {it.evidenceChannel} · {fmtDate(it.recordedAt)} · por {it.recordedBy || "Equipe"})
                    </span>
                    {it.scopeDetail && <div>Escopo: {it.scopeDetail}</div>}
                    {it.guardianName && <div>Responsável: {it.guardianName}{it.guardianDocument ? ` (${it.guardianDocument})` : ""}</div>}
                    {it.revocationReason && <div>Motivo revogação: {it.revocationReason}</div>}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </div>
  );
};
