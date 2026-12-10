import React, { useCallback, useEffect, useState } from "react";
import { Check, Copy, Play, Plus, Trash2 } from "lucide-react";
import { api, ApiError } from "../lib/api";

interface ApiKeyItem {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
}

interface WebhookItem {
  id: string;
  name: string;
  url: string;
  events: string[];
  stats?: { totalDeliveries?: number; okDeliveries?: number };
}

const EVENTOS = ["appointment.created", "appointment.confirmed", "pix.paid", "proposal.accepted"];

/** Chaves da API v1 (pls_...) e webhooks assinados com HMAC-SHA256 para n8n, CRM externo etc. */
export const IntegracoesPanel: React.FC<{
  clinicId?: string;
  onNotice: (tone: "ok" | "err", text: string) => void;
}> = ({ clinicId, onNotice }) => {
  const [apiKeys, setApiKeys] = useState<ApiKeyItem[]>([]);
  const [webhooks, setWebhooks] = useState<WebhookItem[]>([]);
  const [keyName, setKeyName] = useState("");
  const [keyWrite, setKeyWrite] = useState(false);
  const [newKeyPlain, setNewKeyPlain] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [whName, setWhName] = useState("");
  const [whUrl, setWhUrl] = useState("");

  const falhou = useCallback(
    (err: unknown, texto: string) => onNotice("err", err instanceof ApiError ? err.message : texto),
    [onNotice],
  );

  const load = useCallback(async () => {
    try {
      const [k, w] = await Promise.all([api.growth.listApiKeys(), api.growth.listWebhooks()]);
      setApiKeys((k.apiKeys as ApiKeyItem[]) || []);
      setWebhooks((w.webhooks as WebhookItem[]) || []);
    } catch (err) {
      falhou(err, "Não foi possível carregar as integrações.");
    }
  }, [falhou]);

  useEffect(() => {
    void load();
  }, [load, clinicId]);

  const criarChave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!keyName.trim()) return;
    try {
      const res = await api.growth.createApiKey({ name: keyName.trim(), scopes: keyWrite ? ["read", "write"] : ["read"] });
      setKeyName("");
      setKeyWrite(false);
      setNewKeyPlain(String(res.plainKey || res.key || ""));
      await load();
    } catch (err) {
      falhou(err, "Não foi possível gerar a chave.");
    }
  };

  const criarWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!whName.trim() || !whUrl.trim()) return;
    try {
      await api.growth.createWebhook({ name: whName.trim(), url: whUrl.trim(), events: EVENTOS, active: true });
      setWhName("");
      setWhUrl("");
      await load();
      onNotice("ok", "Webhook criado com assinatura HMAC-SHA256.");
    } catch (err) {
      falhou(err, "Não foi possível criar o webhook.");
    }
  };

  const testar = async (id: string) => {
    try {
      const res = await api.growth.testWebhook(id);
      await load();
      if (res.ok) onNotice("ok", `Webhook respondeu (HTTP ${res.statusCode || 200}).`);
      else onNotice("err", `O teste falhou: ${String(res.error || "endereço indisponível")}`);
    } catch (err) {
      falhou(err, "Não foi possível testar o webhook.");
    }
  };

  const apagar = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      await load();
    } catch (err) {
      falhou(err, "Não foi possível apagar.");
    }
  };

  return (
    <div style={{ display: "grid", gap: 18 }}>
      <form onSubmit={criarChave} style={{ display: "flex", gap: 10, alignItems: "end", flexWrap: "wrap" }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <label className="field-label" htmlFor="int-key-nome">Nome da chave da API</label>
          <input id="int-key-nome" className="input" placeholder="Ex.: Fluxo n8n" value={keyName} onChange={(e) => setKeyName(e.target.value)} required />
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, paddingBottom: 10 }}>
          <input type="checkbox" checked={keyWrite} onChange={(e) => setKeyWrite(e.target.checked)} />
          Pode gravar (criar paciente e agendamento)
        </label>
        <button type="submit" className="btn btn-primary">
          <Plus size={15} /> Gerar chave
        </button>
      </form>

      {newKeyPlain && (
        <div className="p360-feedback-ok" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div>
            <strong>Copie agora, ela só aparece uma vez:</strong> <code className="mono">{newKeyPlain}</code>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              navigator.clipboard?.writeText(newKeyPlain).catch(() => {});
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1800);
            }}
          >
            {copied ? <Check size={14} /> : <Copy size={14} />} Copiar
          </button>
        </div>
      )}

      {apiKeys.length > 0 && (
        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th style={{ textAlign: "left", padding: "10px 14px" }}>Nome</th>
                <th style={{ textAlign: "left", padding: "10px 14px" }}>Prefixo</th>
                <th style={{ textAlign: "left", padding: "10px 14px" }}>Escopos</th>
                <th style={{ textAlign: "right", padding: "10px 14px" }}>Ações</th>
              </tr>
            </thead>
            <tbody>
              {apiKeys.map((k) => (
                <tr key={k.id} style={{ borderTop: "1px solid var(--borda)" }}>
                  <td style={{ padding: "10px 14px", fontWeight: 600 }}>{k.name}</td>
                  <td className="mono" style={{ padding: "10px 14px" }}>{k.keyPrefix}•••</td>
                  <td className="mono" style={{ padding: "10px 14px", fontSize: 12 }}>{(k.scopes || []).join(", ")}</td>
                  <td style={{ padding: "10px 14px", textAlign: "right" }}>
                    <button type="button" className="pulso-icon-btn" aria-label={`Apagar a chave ${k.name}`} onClick={() => void apagar(() => api.growth.deleteApiKey(k.id))}>
                      <Trash2 size={14} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <form className="inline-form-grid" onSubmit={criarWebhook}>
        <div>
          <label className="field-label" htmlFor="int-wh-nome">Nome do webhook</label>
          <input id="int-wh-nome" className="input" placeholder="Ex.: n8n" value={whName} onChange={(e) => setWhName(e.target.value)} required />
        </div>
        <div>
          <label className="field-label" htmlFor="int-wh-url">Endereço de destino</label>
          <input id="int-wh-url" className="input mono" placeholder="https://seu-n8n.com/webhook/pulso" value={whUrl} onChange={(e) => setWhUrl(e.target.value)} required />
        </div>
        <button type="submit" className="btn btn-primary">
          <Plus size={15} /> Adicionar
        </button>
      </form>

      {webhooks.map((w) => (
        <div key={w.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
          <div style={{ minWidth: 0 }}>
            <strong>{w.name}</strong>
            <div className="mono" style={{ fontSize: 12, color: "var(--tinta-2)", overflowWrap: "anywhere" }}>{w.url}</div>
            <div style={{ fontSize: 12, color: "var(--tinta-2)", marginTop: 4 }}>
              Eventos: {(w.events || []).join(", ")} · Entregas certas: {w.stats?.okDeliveries || 0}/{w.stats?.totalDeliveries || 0}
            </div>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void testar(w.id)}>
              <Play size={13} /> Testar
            </button>
            <button type="button" className="pulso-icon-btn" aria-label={`Apagar o webhook ${w.name}`} onClick={() => void apagar(() => api.growth.deleteWebhook(w.id))}>
              <Trash2 size={14} />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
};
