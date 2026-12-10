import { useState } from "react";
import { TriangleExclamationPoint, CircleCheck, Pill, Plus, RefreshCw, ShieldExclamationPoint } from "lucide-react";
import { api, type StructuredAllergy, type StructuredMedication } from "../../lib/api";

interface Props {
  patientId: string;
  allergies: StructuredAllergy[];
  medications: StructuredMedication[];
  legacyAllergies?: string;
  legacyMedications?: string;
  canEdit: boolean;
  onChanged: () => void;
}

function fmtDate(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString("pt-BR");
}

function severityStyle(severity: string): { bg: string; color: string; label: string } {
  if (severity === "grave") return { bg: "rgba(220,38,38,0.14)", color: "#b91c1c", label: "Grave" };
  if (severity === "leve") return { bg: "rgba(234,179,8,0.16)", color: "#a16207", label: "Leve" };
  return { bg: "rgba(234,88,12,0.14)", color: "#c2410c", label: "Moderada" };
}

export function ClinicalProvenancePanel({
  patientId,
  allergies,
  medications,
  legacyAllergies,
  legacyMedications,
  canEdit,
  onChanged,
}: Props) {
  const [showAddAllergy, setShowAddAllergy] = useState(false);
  const [showAddMed, setShowAddMed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Allergy form
  const [substance, setSubstance] = useState("");
  const [reaction, setReaction] = useState("");
  const [severity, setSeverity] = useState<"leve" | "moderada" | "grave">("moderada");

  // Medication form
  const [medName, setMedName] = useState("");
  const [dosage, setDosage] = useState("");
  const [route, setRoute] = useState("VO");
  const [frequency, setFrequency] = useState("");

  async function handleAddAllergy(e: React.FormEvent) {
    e.preventDefault();
    if (!substance.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      await api.admin.addAllergy(patientId, {
        substance: substance.trim(),
        reaction: reaction.trim(),
        severity,
      });
      setSubstance("");
      setReaction("");
      setSeverity("moderada");
      setShowAddAllergy(false);
      onChanged();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Erro ao registrar alergia");
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdateAllergy(
    id: string,
    patch: { status?: "ativo" | "inativo" | "descartado"; verify?: boolean },
  ) {
    setBusy(true);
    setErr(null);
    try {
      await api.admin.updateAllergy(patientId, id, patch);
      onChanged();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Erro ao atualizar alergia");
    } finally {
      setBusy(false);
    }
  }

  async function handleAddMed(e: React.FormEvent) {
    e.preventDefault();
    if (!medName.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      await api.admin.addMedication(patientId, {
        name: medName.trim(),
        dosage: dosage.trim(),
        route: route.trim() || "VO",
        frequency: frequency.trim(),
      });
      setMedName("");
      setDosage("");
      setRoute("VO");
      setFrequency("");
      setShowAddMed(false);
      onChanged();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Erro ao registrar medicamento");
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdateMed(
    id: string,
    patch: { status?: "ativo" | "suspenso" | "concluido"; verify?: boolean },
  ) {
    setBusy(true);
    setErr(null);
    try {
      await api.admin.updateMedication(patientId, id, patch);
      onChanged();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Erro ao atualizar medicamento");
    } finally {
      setBusy(false);
    }
  }

  const activeAllergies = allergies.filter((a) => a.status === "ativo");
  const activeMeds = medications.filter((m) => m.status === "ativo");

  return (
    <section className="p360-section" style={{ display: "grid", gap: "12px" }}>
      <div className="p360-section-head">
        <h3 className="p360-section-title" style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          <ShieldExclamationPoint size={15} /> Alergias e Medicamentos em Uso (com Proveniência)
        </h3>
        <span className="p360-hint">
          Histórico preservado sem exclusão · sincroniza automaticamente com alertas farmacológicos (CDS)
        </span>
      </div>

      {err && (
        <div
          style={{
            padding: "8px 10px",
            borderRadius: "8px",
            background: "rgba(220,38,38,0.1)",
            color: "#b91c1c",
            fontSize: "12px",
          }}
        >
          {err}
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: "12px" }}>
        {/* ALERGIAS */}
        <div
          style={{
            border: "1px solid var(--border, #e5e7eb)",
            borderRadius: "10px",
            padding: "10px 12px",
            background: "var(--surface, #fff)",
            display: "grid",
            gap: "8px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
            <strong style={{ fontSize: "13px", display: "flex", alignItems: "center", gap: "6px" }}>
              <TriangleExclamationPoint size={14} color={activeAllergies.length > 0 ? "#dc2626" : "#64748b"} />
              Alergias ({activeAllergies.length} ativas)
            </strong>
            {canEdit && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setShowAddAllergy((v) => !v)}
                disabled={busy}
              >
                <Plus size={12} /> Alergia
              </button>
            )}
          </div>

          {showAddAllergy && canEdit && (
            <form onSubmit={handleAddAllergy} style={{ display: "grid", gap: "6px", padding: "8px", borderRadius: "8px", background: "var(--surface-2, #f8fafc)" }}>
              <input
                className="input"
                placeholder="Substância (ex.: Dipirona, Penicilina, Látex)"
                value={substance}
                onChange={(e) => setSubstance(e.target.value)}
                required
              />
              <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: "6px" }}>
                <input
                  className="input"
                  placeholder="Reação (ex.: urticária, angioedema)"
                  value={reaction}
                  onChange={(e) => setReaction(e.target.value)}
                />
                <select
                  className="input"
                  value={severity}
                  onChange={(e) => setSeverity(e.target.value as "leve" | "moderada" | "grave")}
                >
                  <option value="leve">Leve</option>
                  <option value="moderada">Moderada</option>
                  <option value="grave">Grave</option>
                </select>
              </div>
              <div style={{ display: "flex", gap: "6px", justifyContent: "flex-end" }}>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowAddAllergy(false)}>
                  Cancelar
                </button>
                <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !substance.trim()}>
                  Salvar alergia
                </button>
              </div>
            </form>
          )}

          {allergies.length === 0 ? (
            <div style={{ fontSize: "12px", color: "var(--muted, #64748b)" }}>
              {legacyAllergies ? (
                <span>Registro textual legado: <strong>{legacyAllergies}</strong></span>
              ) : (
                <span>Nenhuma alergia estruturada registrada.</span>
              )}
            </div>
          ) : (
            <div style={{ display: "grid", gap: "6px" }}>
              {allergies.map((a) => {
                const sev = severityStyle(a.severity);
                const inactive = a.status !== "ativo";
                return (
                  <div
                    key={a.id}
                    style={{
                      border: "1px solid var(--border, #e5e7eb)",
                      borderRadius: "8px",
                      padding: "8px",
                      opacity: inactive ? 0.65 : 1,
                      display: "grid",
                      gap: "4px",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px", flexWrap: "wrap" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                        <strong style={{ fontSize: "13px", textDecoration: inactive ? "line-through" : "none" }}>
                          {a.substance}
                        </strong>
                        <span
                          style={{
                            fontSize: "11px",
                            fontWeight: 600,
                            padding: "1px 6px",
                            borderRadius: "999px",
                            background: sev.bg,
                            color: sev.color,
                          }}
                        >
                          {sev.label}
                        </span>
                        {inactive && (
                          <span style={{ fontSize: "11px", color: "#64748b" }}>({a.status})</span>
                        )}
                      </div>
                      {canEdit && (
                        <div style={{ display: "flex", gap: "4px" }}>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            title="Revalidar verificação hoje"
                            disabled={busy}
                            onClick={() => handleUpdateAllergy(a.id, { verify: true })}
                            style={{ padding: "2px 6px", fontSize: "11px" }}
                          >
                            <CircleCheck size={11} /> Revalidar
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={busy}
                            onClick={() =>
                              handleUpdateAllergy(a.id, { status: inactive ? "ativo" : "inativo" })
                            }
                            style={{ padding: "2px 6px", fontSize: "11px" }}
                          >
                            {inactive ? "Reativar" : "Inativar"}
                          </button>
                        </div>
                      )}
                    </div>
                    {a.reaction && (
                      <div style={{ fontSize: "12px", color: "var(--text, #334155)" }}>Reação: {a.reaction}</div>
                    )}
                    <div style={{ fontSize: "11px", color: "var(--muted, #64748b)" }}>
                      Por {a.recordedBy || "Profissional"}
                      {a.recordedRegistry ? ` (${a.recordedRegistry})` : ""} · Verificado em {fmtDate(a.verifiedAt)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* MEDICAMENTOS */}
        <div
          style={{
            border: "1px solid var(--border, #e5e7eb)",
            borderRadius: "10px",
            padding: "10px 12px",
            background: "var(--surface, #fff)",
            display: "grid",
            gap: "8px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
            <strong style={{ fontSize: "13px", display: "flex", alignItems: "center", gap: "6px" }}>
              <Pill size={14} color="#0284c7" />
              Medicamentos contínuos ({activeMeds.length} ativos)
            </strong>
            {canEdit && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setShowAddMed((v) => !v)}
                disabled={busy}
              >
                <Plus size={12} /> Medicamento
              </button>
            )}
          </div>

          {showAddMed && canEdit && (
            <form onSubmit={handleAddMed} style={{ display: "grid", gap: "6px", padding: "8px", borderRadius: "8px", background: "var(--surface-2, #f8fafc)" }}>
              <input
                className="input"
                placeholder="Medicamento (ex.: Losartana, Varfarina, Metformina)"
                value={medName}
                onChange={(e) => setMedName(e.target.value)}
                required
              />
              <div style={{ display: "grid", gridTemplateColumns: "1fr 70px 1fr", gap: "6px" }}>
                <input
                  className="input"
                  placeholder="Dose (ex.: 50 mg)"
                  value={dosage}
                  onChange={(e) => setDosage(e.target.value)}
                />
                <input
                  className="input"
                  placeholder="Via"
                  value={route}
                  onChange={(e) => setRoute(e.target.value)}
                />
                <input
                  className="input"
                  placeholder="Posologia (ex.: 1x/dia)"
                  value={frequency}
                  onChange={(e) => setFrequency(e.target.value)}
                />
              </div>
              <div style={{ display: "flex", gap: "6px", justifyContent: "flex-end" }}>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowAddMed(false)}>
                  Cancelar
                </button>
                <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !medName.trim()}>
                  Salvar medicamento
                </button>
              </div>
            </form>
          )}

          {medications.length === 0 ? (
            <div style={{ fontSize: "12px", color: "var(--muted, #64748b)" }}>
              {legacyMedications ? (
                <span>Registro textual legado: <strong>{legacyMedications}</strong></span>
              ) : (
                <span>Nenhum medicamento contínuo estruturado registrado.</span>
              )}
            </div>
          ) : (
            <div style={{ display: "grid", gap: "6px" }}>
              {medications.map((m) => {
                const inactive = m.status !== "ativo";
                return (
                  <div
                    key={m.id}
                    style={{
                      border: "1px solid var(--border, #e5e7eb)",
                      borderRadius: "8px",
                      padding: "8px",
                      opacity: inactive ? 0.65 : 1,
                      display: "grid",
                      gap: "4px",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px", flexWrap: "wrap" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                        <strong style={{ fontSize: "13px", textDecoration: inactive ? "line-through" : "none" }}>
                          {m.name}
                        </strong>
                        {(m.dosage || m.route || m.frequency) && (
                          <span style={{ fontSize: "12px", color: "var(--text, #334155)" }}>
                            {[m.dosage, m.route, m.frequency].filter(Boolean).join(" · ")}
                          </span>
                        )}
                        {inactive && (
                          <span style={{ fontSize: "11px", color: "#64748b" }}>({m.status})</span>
                        )}
                      </div>
                      {canEdit && (
                        <div style={{ display: "flex", gap: "4px" }}>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            title="Revalidar reconciliação hoje"
                            disabled={busy}
                            onClick={() => handleUpdateMed(m.id, { verify: true })}
                            style={{ padding: "2px 6px", fontSize: "11px" }}
                          >
                            <RefreshCw size={11} /> Revalidar
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={busy}
                            onClick={() =>
                              handleUpdateMed(m.id, { status: inactive ? "ativo" : "suspenso" })
                            }
                            style={{ padding: "2px 6px", fontSize: "11px" }}
                          >
                            {inactive ? "Reativar" : "Suspender"}
                          </button>
                        </div>
                      )}
                    </div>
                    <div style={{ fontSize: "11px", color: "var(--muted, #64748b)" }}>
                      Por {m.recordedBy || "Profissional"}
                      {m.recordedRegistry ? ` (${m.recordedRegistry})` : ""} · Verificado em {fmtDate(m.verifiedAt)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
