import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  TriangleExclamationPoint,
  CircleCheck,
  Copy,
  LoaderCircle,
  LogOut,
  MessageCircle,
  QrCode,
  RefreshCw,
  Save,
  ShieldCheck,
  ChevronDown,
  Bot,
  Headset,
  KeyRound,
  UsersRound,
  Trash,
  Wifi,
  WifiOff,
} from "lucide-react";
import {
  api,
  ApiError,
  type AdminContextResponse,
  type WaConfig,
  type WaProviderId,
  type WaStatus,
} from "../lib/api";
import { navigate } from "../lib/router";
import { AiAssistantPanel } from "../components/AiAssistantPanel";
import { AcessosPanel } from "../components/AcessosPanel";
import { TeamPanel } from "../components/TeamPanel";
import { IntegracoesPanel } from "../components/IntegracoesPanel";
import "../styles/whatsapp.css";
import "../styles/configuracoes.css";

const PROVIDER_ORDER: WaProviderId[] = ["baileys", "meta", "evolution", "zapi", "uazapi", "waha"];

const PROVIDER_HINT: Record<WaProviderId, string> = {
  baileys: "Lê o QR com o celular da clínica, como no WhatsApp Web. Grátis, mas não é oficial.",
  meta: "Número verificado na Meta. O jeito certo para volume alto e para não correr risco de bloqueio.",
  evolution: "Servidor Evolution API que você já tem rodando.",
  zapi: "Instância contratada na Z-API.",
  uazapi: "Instância contratada na UAZAPI.",
  waha: "Servidor WAHA (WhatsApp HTTP API) que você já tem rodando.",
};

const STATUS_LABEL: Record<WaStatus["status"], string> = {
  connected: "Conectado",
  connecting: "Conectando…",
  qr: "Aguardando leitura do QR",
  disconnected: "Desconectado",
};

type BlocoId = "acessos" | "whatsapp" | "equipe" | "ia" | "integracoes";

/** Bloco de configuração: vem fechado; abre ao clicar ou quando o link aponta para ele (#whatsapp, #equipe…). */
const Bloco: React.FC<{
  id: BlocoId;
  icon: React.ReactNode;
  title: string;
  desc: string;
  status?: React.ReactNode;
  open: boolean;
  onToggle: (id: BlocoId, open: boolean) => void;
  children: React.ReactNode;
}> = ({ id, icon, title, desc, status, open, onToggle, children }) => (
  <details
    className="cfg-bloco"
    id={id}
    open={open}
    onToggle={(e) => onToggle(id, (e.currentTarget as HTMLDetailsElement).open)}
  >
    <summary className="cfg-bloco-head">
      <span className="cfg-bloco-icon" aria-hidden="true">{icon}</span>
      <span className="cfg-bloco-copy">
        <strong>{title}</strong>
        <span>{desc}</span>
      </span>
      {status && <span className="cfg-bloco-status">{status}</span>}
      <ChevronDown size={18} className="cfg-bloco-chevron" aria-hidden="true" />
    </summary>
    {/* Fechado, o conteúdo nem é montado: nada carrega nem fica aberto à toa. */}
    {open && <div className="cfg-bloco-body">{children}</div>}
  </details>
);

const BLOCOS: BlocoId[] = ["acessos", "whatsapp", "equipe", "ia", "integracoes"];
const fromHash = (): BlocoId | null => {
  const h = window.location.hash.replace("#", "") as BlocoId;
  return BLOCOS.includes(h) ? h : null;
};

export const AdminConexoes: React.FC<{ context: AdminContextResponse }> = ({ context }) => {
  const clinicId = context.clinic?.id;
  const [status, setStatus] = useState<WaStatus | null>(null);
  const [config, setConfig] = useState<WaConfig | null>(null);
  const [selected, setSelected] = useState<WaProviderId>("baileys");
  const [form, setForm] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const pollRef = useRef<number | null>(null);
  const [aberto, setAberto] = useState<Set<BlocoId>>(() => new Set(fromHash() ? [fromHash()!] : []));
  const toggle = useCallback((id: BlocoId, open: boolean) => {
    setAberto((prev) => {
      if (prev.has(id) === open) return prev;
      const next = new Set(prev);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const flash = useCallback((tone: "ok" | "err", text: string) => {
    setNotice({ tone, text });
    window.setTimeout(() => setNotice((n) => (n?.text === text ? null : n)), 5000);
  }, []);

  const load = useCallback(async () => {
    try {
      const [st, cfg] = await Promise.all([api.whatsapp.status(), api.whatsapp.getConfig()]);
      setStatus(st);
      setConfig(cfg);
      setSelected(cfg.activeProvider);
    } catch (err) {
      flash("err", err instanceof ApiError ? err.message : "Não foi possível carregar as conexões.");
    }
  }, [flash]);

  useEffect(() => {
    void load();
  }, [load, clinicId]);

  // Enquanto o QR estiver na tela, acompanha o status a cada 2 s.
  useEffect(() => {
    const waiting = status?.provider === "baileys" && (status.status === "qr" || status.status === "connecting");
    if (!waiting) return;
    pollRef.current = window.setInterval(async () => {
      try {
        setStatus(await api.whatsapp.status());
      } catch {}
    }, 2000);
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, [status?.provider, status?.status]);

  // Ao trocar de provedor, preenche o formulario com o que ja esta salvo (segredos ficam em branco).
  useEffect(() => {
    const info = config?.providers[selected];
    if (!info) return;
    setForm(Object.fromEntries(info.fields.map((f) => [f.key, f.value])));
  }, [selected, config]);

  async function run<T>(fn: () => Promise<T>, okText?: string): Promise<T | null> {
    setBusy(true);
    try {
      const out = await fn();
      if (okText) flash("ok", okText);
      return out;
    } catch (err) {
      flash("err", err instanceof ApiError ? err.message : "Algo deu errado.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function handleConnectQr() {
    const st = await run(() => api.whatsapp.connect());
    if (st) setStatus(st);
  }

  async function handleDisconnect(wipe: boolean) {
    const st = await run(
      () => api.whatsapp.disconnect(wipe),
      wipe ? "Sessão apagada. Para voltar, leia um QR novo." : "WhatsApp desconectado.",
    );
    if (st) setStatus(st);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    const cfg = await run(() => api.whatsapp.saveConfig(selected, form), "Conexão salva e ativada.");
    if (cfg) {
      await load();
    }
  }

  async function handleRotate() {
    if (!window.confirm("Gerar um novo token? A URL antiga para de funcionar e você precisa trocar no gateway.")) return;
    const ok = await run(() => api.whatsapp.rotateWebhookToken(), "Novo token gerado. Atualize a URL no gateway.");
    if (ok) await load();
  }

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      flash("ok", "Copiado.");
    } catch {
      flash("err", "Não foi possível copiar.");
    }
  }

  const info = config?.providers[selected];
  const isActive = config?.activeProvider === selected;
  const connected = status?.status === "connected";

  // Link direto (#whatsapp, #equipe…): abre o bloco e rola até ele, também quando o link muda com a página aberta.
  useEffect(() => {
    const go = () => {
      const id = fromHash();
      if (!id) return;
      setAberto((prev) => new Set(prev).add(id));
      window.setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }), 150);
    };
    go();
    window.addEventListener("hashchange", go);
    window.addEventListener("pulso:navigate", go);
    return () => {
      window.removeEventListener("hashchange", go);
      window.removeEventListener("pulso:navigate", go);
    };
  }, []);

  return (
    <div className="wa-page">
      <div className="page-head">
        <div className="page-head-copy">
          <span className="page-eyebrow">Gestão</span>
          <h1 className="page-title">Configurações</h1>
          <p className="page-sub">Tudo o que o dono e a gestão ajustam nesta clínica. Abra só o que for mexer.</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-secondary" onClick={() => navigate("/admin/conversas")}>
            <MessageCircle size={16} /> Conversas
          </button>
        </div>
      </div>

      {notice && (
        <div className={`wa-notice wa-notice-${notice.tone}`} role={notice.tone === "err" ? "alert" : "status"}>
          {notice.text}
        </div>
      )}

      <div className="cfg-blocos">
      <Bloco
        id="acessos"
        icon={<UsersRound size={18} />}
        title="Funcionários"
        desc="Cadastrar, escolher a equipe, trocar senha, apagar e ver como cada equipe."
        open={aberto.has("acessos")}
        onToggle={toggle}
      >
        <AcessosPanel
          clinicId={context.clinic?.id}
          meId={context.user?.id}
          isOwner={context.clinics?.find((c) => c.id === context.clinic?.id)?.role === "owner"}
          onNotice={flash}
        />
      </Bloco>

      <Bloco
        id="whatsapp"
        icon={<MessageCircle size={18} />}
        title="WhatsApp da clínica"
        desc="Conectar o número: QR Code, API oficial da Meta ou gateway."
        status={
          status ? (
            <span className={`cfg-pill ${connected ? "ok" : "off"}`}>{STATUS_LABEL[status.status]}</span>
          ) : undefined
        }
        open={aberto.has("whatsapp")}
        onToggle={toggle}
      >
      {status && (
        <div className={`panel wa-status ${connected ? "is-on" : "is-off"}`}>
          <span className="wa-status-icon" aria-hidden="true">
            {connected ? <Wifi size={20} /> : <WifiOff size={20} />}
          </span>
          <div className="wa-status-copy">
            <strong>
              WhatsApp · {STATUS_LABEL[status.status]}
            </strong>
            <span>
              {status.label}
              {status.connectedUser?.name ? ` · ${status.connectedUser.name}` : ""}
              {status.lastError && !connected ? ` · ${status.lastError}` : ""}
            </span>
          </div>
          {status.official ? (
            <span className="badge badge-ok">
              <ShieldCheck size={13} /> Oficial
            </span>
          ) : (
            <span className="badge badge-warn">Não oficial</span>
          )}
        </div>
      )}

      <div className="wa-providers" role="radiogroup" aria-label="Forma de conexão">
        {PROVIDER_ORDER.map((id) => {
          const p = config?.providers[id];
          if (!p) return null;
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={selected === id}
              className={`wa-provider ${selected === id ? "active" : ""}`}
              onClick={() => setSelected(id)}
            >
              <span className="wa-provider-top">
                <strong>{p.label}</strong>
                {config?.activeProvider === id && <CircleCheck size={16} aria-label="Em uso" />}
              </span>
              <span className="wa-provider-desc">{PROVIDER_HINT[id]}</span>
              <span className={`wa-provider-tag ${p.official ? "ok" : "warn"}`}>
                {p.official ? "Oficial" : "Risco de bloqueio"}
              </span>
            </button>
          );
        })}
      </div>

      {info && selected === "baileys" && (
        <div className="panel wa-config">
          <div className="wa-risk">
            <TriangleExclamationPoint size={18} />
            <p>
              O QR imita o WhatsApp Web e não tem aval da Meta. Use num número da clínica, para conversa normal com
              pacientes. Disparo em massa pode bloquear o número.
            </p>
          </div>

          {status?.provider === "baileys" && status.status === "qr" && status.qrDataUrl ? (
            <div className="wa-qr">
              <img src={status.qrDataUrl} alt="QR Code para conectar o WhatsApp" width={260} height={260} />
              <ol>
                <li>Abra o WhatsApp no celular da clínica.</li>
                <li>Toque em <strong>Aparelhos conectados</strong> → <strong>Conectar um aparelho</strong>.</li>
                <li>Aponte a câmera para este QR.</li>
              </ol>
            </div>
          ) : status?.provider === "baileys" && status.status === "connecting" ? (
            <p className="wa-wait">
              <LoaderCircle size={16} className="wa-spin" /> Gerando QR…
            </p>
          ) : null}

          <div className="wa-config-actions">
            {!(status?.provider === "baileys" && connected) && (
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handleConnectQr()}>
                <QrCode size={16} /> {status?.hasSavedSession ? "Reconectar" : "Conectar com QR"}
              </button>
            )}
            {status?.provider === "baileys" && (connected || status.status === "qr" || status.status === "connecting") && (
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void handleDisconnect(false)}>
                <LogOut size={16} /> Desconectar
              </button>
            )}
            {(status?.hasSavedSession || connected) && (
              <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void handleDisconnect(true)}>
                <Trash size={16} /> Sair do aparelho e apagar sessão
              </button>
            )}
          </div>
        </div>
      )}

      {info && selected !== "baileys" && (
        <form className="panel wa-config" onSubmit={handleSave}>
          <div className="wa-fields">
            {info.fields.map((f) => (
              <div className="field" key={f.key}>
                <label className="field-label" htmlFor={`wa-f-${f.key}`}>
                  {f.label}
                </label>
                <input
                  id={`wa-f-${f.key}`}
                  className="input"
                  type={f.secret ? "password" : "text"}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={f.secret && f.configured ? "•••••••• salvo (deixe em branco para manter)" : ""}
                  value={form[f.key] ?? ""}
                  onChange={(e) => setForm((prev) => ({ ...prev, [f.key]: e.target.value }))}
                />
              </div>
            ))}
          </div>
          <p className="field-hint">
            <ShieldCheck size={13} /> Tokens e chaves ficam criptografados no banco e nunca voltam para esta tela.
          </p>
          <div className="wa-config-actions">
            <button type="submit" className="btn btn-primary" disabled={busy}>
              <Save size={16} /> {isActive ? "Salvar" : "Salvar e usar esta conexão"}
            </button>
          </div>
        </form>
      )}

      {info && selected !== "baileys" && config?.webhook && (
        <div className="panel wa-config">
          <p className="panel-title">Receber mensagens (webhook)</p>
          <p className="panel-sub">
            {selected === "meta"
              ? "No painel da Meta, cadastre esta URL de callback e o mesmo verify token que você salvou acima. Salve também o App Secret: assim a assinatura de cada mensagem é conferida."
              : "Cadastre esta URL no seu gateway para as mensagens dos pacientes chegarem aqui. O token na URL é o que autoriza a entrada: trate como senha."}
          </p>
          <div className="wa-webhook">
            <code>{config.webhook.url}</code>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void copy(config.webhook!.url)}
            >
              <Copy size={14} /> Copiar
            </button>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void handleRotate()}>
            <RefreshCw size={14} /> Gerar novo token
          </button>
        </div>
      )}

      </Bloco>

      <Bloco
        id="equipe"
        icon={<Headset size={18} />}
        title="Atendimento no WhatsApp"
        desc="Quem atende, setores, distribuição das conversas e assinatura."
        open={aberto.has("equipe")}
        onToggle={toggle}
      >
        <TeamPanel clinicId={context.clinic?.id} onNotice={flash} />
      </Bloco>

      <Bloco
        id="ia"
        icon={<Bot size={18} />}
        title="Assistente de IA"
        desc="Responde pacientes no WhatsApp com os dados da clínica."
        open={aberto.has("ia")}
        onToggle={toggle}
      >
        <AiAssistantPanel clinicId={context.clinic?.id} onNotice={flash} />
      </Bloco>

      <Bloco
        id="integracoes"
        icon={<KeyRound size={18} />}
        title="API e webhooks"
        desc="Chaves da API v1 e avisos automáticos para n8n ou outro sistema."
        open={aberto.has("integracoes")}
        onToggle={toggle}
      >
        <IntegracoesPanel clinicId={context.clinic?.id} onNotice={flash} />
      </Bloco>
      </div>
    </div>
  );
};
