import React, { useEffect, useState } from "react";
import { Banknote, CircleCheck, KeyRound, QrCode, Smartphone } from "lucide-react";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { api, ApiError } from "../lib/api";

const TIPOS: Array<[string, string]> = [
  ["cnpj", "CNPJ"],
  ["cpf", "CPF"],
  ["email", "E-mail"],
  ["telefone", "Celular"],
  ["aleatoria", "Chave aleatória"],
];

/**
 * Pix da clínica: onde fica a chave e como o Pix funciona de verdade.
 * A chave é a da conta da clínica; o Pulso só monta o código no padrão do Banco Central.
 */
export interface PixClinicaConfig {
  pixKey: string;
  pixKeyType: string;
  pixMerchantName: string;
  pixMerchantCity: string;
  depositRequired: boolean;
  payAtClinic: boolean;
}

export const PixDaClinica: React.FC<{ onSalvo?: () => void; initialConfig?: PixClinicaConfig | null }> = ({
  onSalvo,
  initialConfig,
}) => {
  const [f, setF] = useState<{ pixKey: string; pixKeyType: string; pixMerchantName: string; pixMerchantCity: string } | null>(
    () =>
      initialConfig
        ? {
            pixKey: initialConfig.pixKey,
            pixKeyType: initialConfig.pixKeyType,
            pixMerchantName: initialConfig.pixMerchantName,
            pixMerchantCity: initialConfig.pixMerchantCity,
          }
        : null,
  );
  const [abrir, setAbrir] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const [regras, setRegras] = useState<{ sinal: boolean; naClinica: boolean }>(() => ({
    sinal: initialConfig ? initialConfig.depositRequired : true,
    naClinica: initialConfig ? initialConfig.payAtClinic : true,
  }));

  useEffect(() => {
    if (initialConfig !== undefined) {
      if (initialConfig) {
        setRegras({ sinal: initialConfig.depositRequired, naClinica: initialConfig.payAtClinic });
        setF({
          pixKey: initialConfig.pixKey,
          pixKeyType: initialConfig.pixKeyType,
          pixMerchantName: initialConfig.pixMerchantName,
          pixMerchantCity: initialConfig.pixMerchantCity,
        });
      }
      return;
    }
    api.growth
      .getStudio()
      .then((r) => {
        const c = (r as { clinic?: Record<string, unknown> }).clinic || {};
        setRegras({ sinal: c.depositRequired !== false, naClinica: c.payAtClinic !== false });
        setF({
          pixKey: String(c.pixKey || ""),
          pixKeyType: String(c.pixKeyType || "aleatoria"),
          pixMerchantName: String(c.pixMerchantName || c.name || ""),
          pixMerchantCity: String(c.pixMerchantCity || c.city || ""),
        });
      })
      .catch(() => setF({ pixKey: "", pixKeyType: "aleatoria", pixMerchantName: "", pixMerchantCity: "" }));
  }, [initialConfig]);

  if (!f) {
    return (
      <section className="pxc" aria-label="Pix da clínica" style={{ minHeight: 360 }}>
        <header className="pxc-head">
          <h2>Pix da clínica</h2>
          <p className="panel-sub">Carregando configuração Pix…</p>
        </header>
      </section>
    );
  }
  const tem = f.pixKey.trim().length > 0;

  async function trocarRegra(k: "sinal" | "naClinica", checked: boolean) {
    const n = { ...regras, [k]: checked };
    setRegras(n);
    try {
      await api.growth.updateStudioClinic(k === "sinal" ? { depositRequired: n.sinal } : { payAtClinic: n.naClinica });
      setMsg({ ok: true, t: "Salvo. O agendamento online já segue essa regra." });
    } catch (err) {
      setRegras(regras);
      setMsg({ ok: false, t: err instanceof ApiError ? err.message : "Não deu para salvar." });
    }
  }

  async function salvar(e: React.FormEvent) {
    e.preventDefault();
    if (!f) return;
    setBusy(true);
    setMsg(null);
    try {
      await api.growth.updateStudioClinic({
        pixKey: f.pixKey.trim(),
        pixKeyType: f.pixKeyType,
        pixMerchantName: f.pixMerchantName.trim(),
        pixMerchantCity: f.pixMerchantCity.trim(),
      });
      setMsg({ ok: true, t: "Chave salva. Os próximos Pix já saem com ela." });
      setAbrir(false);
      onSalvo?.();
    } catch (err) {
      setMsg({ ok: false, t: err instanceof ApiError ? err.message : "Não deu para salvar." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="pxc" aria-label="Pix da clínica">
      <header className="pxc-head">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <h2 style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <KeyRound size={17} aria-hidden="true" /> Pix da clínica
          </h2>
          <button type="button" className={`btn ${tem ? "btn-secondary" : "btn-primary"} btn-sm`} onClick={() => setAbrir((v) => !v)}>
            {abrir ? "Fechar" : tem ? "Trocar chave" : "Pôr a chave Pix"}
          </button>
        </div>
        {tem ? (
          <p className="panel-sub">
            Chave <strong>{f.pixKey}</strong> · {f.pixMerchantName || "—"}
            {f.pixMerchantCity ? `, ${f.pixMerchantCity}` : ""}
          </p>
        ) : (
          <p className="panel-sub">Sem chave cadastrada para gerar QR e copia e cola.</p>
        )}
      </header>

      {msg && (
        <p className={msg.ok ? "p360-feedback-ok" : "p360-feedback-err"} role="status">
          {msg.ok && <CircleCheck size={14} />} {msg.t}
        </p>
      )}

      {abrir && (
        <form className="pxc-form" onSubmit={(e) => void salvar(e)}>
          <label>
            <span>Tipo de chave</span>
            <select className="select" value={f.pixKeyType} onChange={(e) => setF({ ...f, pixKeyType: e.target.value })}>
              {TIPOS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Chave</span>
            <input className="input" value={f.pixKey} onChange={(e) => setF({ ...f, pixKey: e.target.value })} placeholder="A chave da conta da clínica" maxLength={140} />
          </label>
          <label>
            <span>Nome de quem recebe</span>
            <input className="input" value={f.pixMerchantName} onChange={(e) => setF({ ...f, pixMerchantName: e.target.value })} maxLength={25} />
            <small>Até 25 letras. Aparece para o paciente na hora de pagar.</small>
          </label>
          <label>
            <span>Cidade</span>
            <input className="input" value={f.pixMerchantCity} onChange={(e) => setF({ ...f, pixMerchantCity: e.target.value })} maxLength={15} />
          </label>
          <button type="submit" className="btn btn-primary" disabled={busy || !f.pixKey.trim()}>
            {busy ? "Salvando…" : "Salvar chave"}
          </button>
        </form>
      )}

      <div className="pxc-regras" aria-label="Como o paciente paga no agendamento online">
        <label className="pxc-regra-row">
          <span className="pxc-regra-copy">
            <strong>Pedir sinal no Pix</strong>
            <span>Reserva o horário no agendamento online.</span>
          </span>
          <Switch checked={regras.sinal} onCheckedChange={(v) => void trocarRegra("sinal", v)}>
            <SwitchThumb />
          </Switch>
        </label>
        <label className="pxc-regra-row">
          <span className="pxc-regra-copy">
            <strong>Deixar pagar na clínica</strong>
            <span>{regras.sinal ? "Paciente escolhe entre sinal Pix ou pagar no dia." : "Sem sinal, tudo é pago na clínica."}</span>
          </span>
          <Switch checked={regras.naClinica && regras.sinal} disabled={!regras.sinal} onCheckedChange={(v) => void trocarRegra("naClinica", v)}>
            <SwitchThumb />
          </Switch>
        </label>
      </div>

      <ol className="pxc-passos">
        <li>
          <QrCode size={15} aria-hidden="true" />
          <div>
            <strong>Código padrão Banco Central</strong>
            <p>QR e copia e cola gerados com a chave da clínica.</p>
          </div>
        </li>
        <li>
          <Smartphone size={15} aria-hidden="true" />
          <div>
            <strong>Paciente paga direto no banco</strong>
            <p>Nome da clínica e valor aparecem antes de confirmar.</p>
          </div>
        </li>
        <li>
          <Banknote size={15} aria-hidden="true" />
          <div>
            <strong>Cai direto na conta da clínica</strong>
            <p>Sem intermediário e sem taxa de plataforma.</p>
          </div>
        </li>
        <li>
          <CircleCheck size={15} aria-hidden="true" />
          <div>
            <strong>Baixa ao conferir no extrato</strong>
            <p>Clique em "Recebi" após confirmar o crédito no banco.</p>
          </div>
        </li>
      </ol>
    </section>
  );
};
