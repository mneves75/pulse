import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Bell,
  Maximize2,
  Minimize2,
  Moon,
  RefreshCw,
  Sun,
  Volume2,
  VolumeX,
} from "lucide-react";
import { api } from "../lib/api";

interface TvCallItem {
  id: string;
  ticket: string;
  displayName: string;
  firstName: string;
  room: string;
  professionalName: string;
  serviceTitle: string;
  startsAt: string;
  status: string;
  checkedInAt?: string | null;
  calledAt?: string | null;
}

interface TvPayload {
  clinic: {
    id: string;
    slug: string;
    name: string;
    specialty: string;
    palette?: string;
    primaryColor?: string;
    tvNotice?: string;
  };
  today: string;
  serverTime: string;
  currentCall: TvCallItem | null;
  recentCalls: TvCallItem[];
  waitingQueue: TvCallItem[];
  stats?: {
    waitingCount?: number;
    calledToday?: number;
    completedToday?: number;
    avgWaitMin?: number;
  };
}

function playHospitalChime(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = [587.33, 880.0];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const start = ctx.currentTime + idx * 0.22;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.24, start + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.55);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.6);
    });
    window.setTimeout(() => {
      ctx.close().catch(() => {});
    }, 1400);
  } catch {
    // ignore audio block
  }
}

function speakAnnouncement(call: TvCallItem): void {
  try {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const text = `Senha ${call.ticket.replace("-", " ")}. ${call.firstName || call.displayName}, favor comparecer ao ${call.room || "consultório"}.`;
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = "pt-BR";
    utter.rate = 0.94;
    utter.pitch = 1.0;
    const voices = window.speechSynthesis.getVoices();
    const ptVoice = voices.find((v) => v.lang.toLowerCase().startsWith("pt"));
    if (ptVoice) utter.voice = ptVoice;
    window.speechSynthesis.speak(utter);
  } catch {
    // ignore speech error
  }
}

function formatClock(now: Date): { time: string; date: string } {
  const time = now.toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const date = now.toLocaleDateString("pt-BR", {
    weekday: "short",
    day: "2-digit",
    month: "short",
  });
  return { time, date };
}

// Hora da clínica (São Paulo), venha o horário em UTC ("Z") ou com fuso.
function formatHour(iso?: string | null): string {
  if (!iso) return "--:--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--:--";
  return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
}

const CHAVE_SOM = "pulso.tv.som";

export const TvPanelPage: React.FC<{ slug: string | null }> = ({ slug }) => {
  const [data, setData] = useState<TvPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  // Voz ligada por padrão; o painel lembra a escolha.
  const [soundOn, setSoundOn] = useState(() => {
    try {
      return localStorage.getItem(CHAVE_SOM) !== "0";
    } catch {
      return true;
    }
  });
  // O navegador só deixa tocar som depois de um toque na página.
  const [somLiberado, setSomLiberado] = useState(false);
  const [lightMode, setLightMode] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [pulsing, setPulsing] = useState(false);
  const [clock, setClock] = useState(() => formatClock(new Date()));
  // Na TV ninguém mexe no mouse: os botões somem e voltam quando o mouse se mexe.
  const [controlsIdle, setControlsIdle] = useState(false);
  useEffect(() => {
    let t = window.setTimeout(() => setControlsIdle(true), 5000);
    const wake = () => {
      setControlsIdle(false);
      window.clearTimeout(t);
      t = window.setTimeout(() => setControlsIdle(true), 5000);
    };
    window.addEventListener("mousemove", wake);
    window.addEventListener("keydown", wake);
    window.addEventListener("touchstart", wake);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("mousemove", wake);
      window.removeEventListener("keydown", wake);
      window.removeEventListener("touchstart", wake);
    };
  }, []);

  const lastAnnouncedKey = useRef<string>("");
  const soundOnRef = useRef(soundOn);
  soundOnRef.current = soundOn;

  const effectiveSlug = slug || "clinica-sorriso-demo";

  // A TV só abre com o código da clínica no link (?k=). Aberta pelo painel por quem é da recepção
  // ou da gestão, o código vem sozinho e entra no endereço: é esse link que vai para a TV.
  const [tvKey, setTvKey] = useState<string>(() => new URLSearchParams(window.location.search).get("k") || "");
  useEffect(() => {
    if (tvKey) return;
    let vivo = true;
    api.fila
      .tvChave(effectiveSlug)
      .then((r) => {
        if (!vivo) return;
        setTvKey(r.key);
        const u = new URL(window.location.href);
        u.searchParams.set("k", r.key);
        window.history.replaceState(null, "", u.toString());
      })
      .catch(() => {
        if (!vivo) return;
        setError("Esta TV precisa do link com o código. Abra pelo botão TV do painel e copie o endereço para a TV.");
        setLoading(false);
      });
    return () => {
      vivo = false;
    };
  }, [tvKey, effectiveSlug]);

  const triggerCallAudio = useCallback((call: TvCallItem) => {
    setPulsing(true);
    window.setTimeout(() => setPulsing(false), 3200);
    playHospitalChime();
    window.setTimeout(() => speakAnnouncement(call), 450);
  }, []);

  const loadTv = useCallback(async () => {
    try {
      if (!tvKey) return;
      const payload = (await api.pub.getTv(effectiveSlug, tvKey)) as unknown as TvPayload;
      setData(payload);
      setError("");
      setLoading(false);

      const cur = payload.currentCall;
      if (cur) {
        const key = `${cur.id}:${cur.calledAt || cur.startsAt}`;
        if (lastAnnouncedKey.current && lastAnnouncedKey.current !== key) {
          if (soundOnRef.current) {
            triggerCallAudio(cur);
          } else {
            setPulsing(true);
            window.setTimeout(() => setPulsing(false), 2600);
          }
        }
        lastAnnouncedKey.current = key;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível atualizar o painel TV.");
      setLoading(false);
    }
  }, [effectiveSlug, tvKey, triggerCallAudio]);

  useEffect(() => {
    loadTv();
    const poll = window.setInterval(loadTv, 3000);
    // "Chamar" no painel avisa a TV aberta neste computador na hora.
    let canal: BroadcastChannel | null = null;
    try {
      canal = new BroadcastChannel("pulso-tv");
      canal.onmessage = () => void loadTv();
    } catch {
      canal = null;
    }
    const aoVoltar = () => {
      if (document.visibilityState === "visible") void loadTv();
    };
    document.addEventListener("visibilitychange", aoVoltar);
    return () => {
      window.clearInterval(poll);
      canal?.close();
      document.removeEventListener("visibilitychange", aoVoltar);
    };
  }, [loadTv]);

  useEffect(() => {
    try {
      localStorage.setItem(CHAVE_SOM, soundOn ? "1" : "0");
    } catch {
      /* sem armazenamento */
    }
  }, [soundOn]);

  useEffect(() => {
    if (somLiberado) return;
    const liberar = () => {
      setSomLiberado(true);
      try {
        window.speechSynthesis?.speak(new SpeechSynthesisUtterance(""));
      } catch {
        /* sem voz */
      }
    };
    window.addEventListener("pointerdown", liberar, { once: true });
    window.addEventListener("keydown", liberar, { once: true });
    return () => {
      window.removeEventListener("pointerdown", liberar);
      window.removeEventListener("keydown", liberar);
    };
  }, [somLiberado]);

  useEffect(() => {
    const t = window.setInterval(() => setClock(formatClock(new Date())), 1000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  const handleToggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    if (next) {
      if (data?.currentCall) {
        triggerCallAudio(data.currentCall);
      } else {
        playHospitalChime();
      }
    }
  };

  const handleTestVoice = () => {
    const sample: TvCallItem = data?.currentCall || {
      id: "test",
      ticket: "P-01",
      displayName: "Paciente Teste",
      firstName: "Maria",
      room: "Consultório 01",
      professionalName: "Equipe Clínica",
      serviceTitle: "Consulta",
      startsAt: new Date().toISOString(),
      status: "called",
    };
    setSoundOn(true);
    triggerCallAudio(sample);
  };

  const handleToggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // ignore fullscreen restrictions
    }
  };

  const current = data?.currentCall || null;
  const nextQueue = (data?.waitingQueue || []).slice(0, 6);
  const waitingCount = data?.stats?.waitingCount ?? (data?.waitingQueue || []).length;
  // Cor da clínica no telão (a mesma do site), em vez de uma cor fixa.
  const brand = /^#[0-9a-f]{6}$/i.test(data?.clinic?.primaryColor || "") ? data!.clinic.primaryColor! : null;
  const brandStyle = brand ? ({ "--tv-destaque": brand, "--tv-destaque-texto": "#ffffff" } as React.CSSProperties) : undefined;
  const recentCalls = (data?.recentCalls || []).slice(0, 4);
  const clinicName = data?.clinic?.name || "Painel de Recepção";
  const initials = clinicName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();

  return (
    <div className={`tv-page${lightMode ? " tv-light" : ""}${controlsIdle ? " tv-idle" : ""}`} style={brandStyle}>
      <header className="tv-topbar">
        <div className="tv-brand">
          <div className="tv-brand-mark" aria-hidden="true">
            {initials || "PL"}
          </div>
          <div>
            <div className="tv-clinic-name">{clinicName}</div>
            <div className="tv-clinic-sub">
              <span className="tv-live-dot" aria-hidden="true" />
              <span>{data?.clinic?.specialty || "Painel de Chamada ao Vivo"}</span>
            </div>
          </div>
        </div>

        <div className="tv-controls-wrap">
          <button
            type="button"
            className={`tv-ctrl-btn${soundOn ? " is-active" : ""}`}
            onClick={handleToggleSound}
          >
            {soundOn ? <Volume2 size={16} /> : <VolumeX size={16} />}
            <span>{soundOn ? "Voz ativa" : "Ativar voz"}</span>
          </button>

          <button type="button" className="tv-ctrl-btn" onClick={handleTestVoice}>
            <Bell size={16} />
            <span>Testar som</span>
          </button>

          <button
            type="button"
            className="tv-ctrl-btn"
            onClick={() => setLightMode((v) => !v)}
            aria-label={lightMode ? "Usar painel escuro" : "Usar painel claro"}
          >
            {lightMode ? <Moon size={16} /> : <Sun size={16} />}
            <span>{lightMode ? "Escuro" : "Claro"}</span>
          </button>

          <button
            type="button"
            className="tv-ctrl-btn"
            onClick={handleToggleFullscreen}
            aria-label={isFullscreen ? "Sair da tela cheia" : "Tela cheia"}
          >
            {isFullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </button>

          <button
            type="button"
            className="tv-ctrl-btn"
            onClick={loadTv}
            aria-label="Atualizar agora"
          >
            <RefreshCw size={16} />
          </button>

          <div className="tv-clock-box">
            <div className="tv-clock-time">{clock.time}</div>
            <div className="tv-clock-date">{clock.date}</div>
          </div>
        </div>
      </header>

      {soundOn && !somLiberado && (
        <button type="button" className="tv-liberar" onClick={() => setSomLiberado(true)}>
          <Volume2 size={28} />
          <strong>Toque aqui para ligar a voz das chamadas</strong>
          <span>O navegador só deixa a TV falar depois de um toque. É uma vez por abertura.</span>
        </button>
      )}

      {error && (
        <div className="tv-notice-bar" role="alert">
          <Bell size={18} className="tv-notice-icon" />
          <span>{error}</span>
        </div>
      )}

      <main className="tv-main-grid">
        <section className={`tv-hero-stage${pulsing ? " is-pulsing" : ""}`} aria-live="polite">
          <div className="tv-stage-kicker">
            <span className="tv-stage-label">
              {current ? "Chamada atual" : "Aguardando próxima chamada"}
            </span>
            <span className="tv-stage-time">
              {current
                ? `Chamado às ${formatHour(current.calledAt || current.startsAt)}`
                : "Atualização automática 5s"}
            </span>
          </div>

          {loading ? (
            <div className="tv-call-body">
              <div className="tv-name-giant">Carregando painel...</div>
            </div>
          ) : current ? (
            <div className="tv-call-body">
              <div className="tv-ticket-row">
                <span className="tv-ticket-tag">SENHA</span>
                <span className="tv-ticket-giant">{current.ticket}</span>
              </div>
              <h1 className="tv-name-giant">{current.displayName}</h1>
              <div className="tv-room-strip">
                <div>
                  <div className="tv-room-kicker">Dirija-se para</div>
                  <div className="tv-room-name">{current.room || "Consultório 01"}</div>
                </div>
                <div className="tv-prof-meta">
                  <div className="tv-prof-name">{current.professionalName}</div>
                  <div className="tv-service-name">{current.serviceTitle}</div>
                </div>
              </div>
            </div>
          ) : (
            <div className="tv-call-body is-waiting">
              <div className="tv-ticket-row">
                <span className="tv-ticket-tag">Recepção</span>
              </div>
              <h1 className="tv-name-giant">Aguarde, você será chamado aqui</h1>
              <p className="tv-wait-hint">Seu nome e sua senha aparecem nesta tela, com aviso sonoro.</p>
            </div>
          )}

          <div className="tv-stage-stats">
            <div className="tv-stat-item">
              <span className="tv-stat-val">{waitingCount}</span>
              <span className="tv-stat-lbl">Na fila agora</span>
            </div>
            <div className="tv-stat-item">
              <span className="tv-stat-val">
                {data?.stats?.calledToday ?? recentCalls.length + (current ? 1 : 0)}
              </span>
              <span className="tv-stat-lbl">Chamados hoje</span>
            </div>
            <div className="tv-stat-item">
              <span className="tv-stat-val">{data?.stats?.completedToday ?? 0}</span>
              <span className="tv-stat-lbl">Atendidos hoje</span>
            </div>
          </div>
        </section>

        <aside className="tv-side-col">
          <div className="tv-side-panel">
            <div className="tv-side-title">Próximos na fila</div>
            <div className="tv-queue-list">
              {nextQueue.length === 0 ? (
                <div className="tv-queue-sub">Nenhum paciente aguardando na recepção agora.</div>
              ) : (
                nextQueue.map((item) => (
                  <div key={item.id} className="tv-queue-item">
                    <span className="tv-queue-ticket">{item.ticket}</span>
                    <div className="tv-queue-info">
                      <div className="tv-queue-name">{item.displayName}</div>
                      <div className="tv-queue-sub">
                        {item.professionalName} · {item.room || "Consultório"}
                      </div>
                    </div>
                    <div className="tv-queue-right">
                      <span className="tv-queue-time">{formatHour(item.startsAt)}</span>
                      <span className="tv-pill is-waiting">Aguardando</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="tv-side-panel">
            <div className="tv-side-title">Últimas chamadas</div>
            <div className="tv-queue-list">
              {recentCalls.length === 0 ? (
                <div className="tv-queue-sub">Sem chamadas anteriores hoje.</div>
              ) : (
                recentCalls.map((item) => (
                  <div key={item.id} className="tv-queue-item">
                    <span className="tv-queue-ticket">{item.ticket}</span>
                    <div className="tv-queue-info">
                      <div className="tv-queue-name">{item.displayName}</div>
                      <div className="tv-queue-sub">{item.room || item.professionalName}</div>
                    </div>
                    <div className="tv-queue-right">
                      <span className="tv-queue-time">
                        {formatHour(item.calledAt || item.startsAt)}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </aside>
      </main>

      <footer className="tv-notice-bar">
        <Bell size={18} className="tv-notice-icon" />
        <span>
          {data?.clinic?.tvNotice ||
            "Bem-vindo! Acompanhe sua chamada neste painel. Em caso de dúvida, procure a recepção."}
        </span>
      </footer>
    </div>
  );
};
