import React, { useCallback, useEffect, useRef, useState } from "react";
import { FileText, LoaderCircle, Paperclip, Trash, Upload } from "lucide-react";
import { api, ApiError, type Anexo } from "../lib/api";
import { fileToBase64 } from "../lib/exames-utils";

const ACEITA = ["application/pdf", "image/jpeg", "image/png"];
const MAX = 8 * 1024 * 1024;

function tamanho(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
}

function quando(iso: string) {
  return new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** Fotos, laudos e documentos do paciente. Arraste ou escolha; só a equipe clínica vê. */
export const AnexosPanel: React.FC<{
  patientId: string;
  appointmentId?: string | null;
  canDeleteAll?: boolean;
  onCount?: (n: number) => void;
}> = ({ patientId, appointmentId = null, canDeleteAll = false, onCount }) => {
  const [anexos, setAnexos] = useState<Anexo[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [over, setOver] = useState(false);
  const [apagar, setApagar] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.fila.anexos(patientId);
      setAnexos(r.anexos);
      onCount?.(r.anexos.length);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Não foi possível carregar os anexos.");
      setAnexos([]);
    }
  }, [patientId, onCount]);

  useEffect(() => {
    void load();
  }, [load]);

  const enviar = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (!list.length) return;
    setErr("");
    setBusy(true);
    try {
      for (const f of list) {
        if (!ACEITA.includes(f.type)) throw new Error(`${f.name}: envie PDF, JPG ou PNG.`);
        if (f.size > MAX) throw new Error(`${f.name}: maior que 8 MB.`);
        const dataBase64 = await fileToBase64(f);
        await api.fila.anexar({ patientId, appointmentId, file: { name: f.name, mime: f.type, dataBase64 } });
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Não deu para anexar.");
    } finally {
      setBusy(false);
      await load();
    }
  };

  const remover = async (id: string) => {
    setBusy(true);
    try {
      await api.fila.apagarAnexo(id);
      setApagar(null);
      await load();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Não deu para apagar.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="anx">
      <input
        ref={fileRef}
        type="file"
        accept={ACEITA.join(",")}
        multiple
        hidden
        onChange={(e) => {
          const f = e.target.files;
          e.target.value = "";
          if (f) void enviar(f);
        }}
      />
      <button
        type="button"
        className={`anx-drop${over ? " is-over" : ""}`}
        disabled={busy}
        onClick={() => fileRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          void enviar(e.dataTransfer.files);
        }}
      >
        {busy ? <LoaderCircle size={18} className="wa-spin" /> : <Upload size={18} />}
        <span>
          <strong>{busy ? "Enviando…" : "Anexar arquivo"}</strong>
          <span>Foto, laudo ou documento. PDF, JPG ou PNG até 8 MB. Pode arrastar para cá.</span>
        </span>
      </button>

      {err && (
        <p className="anx-err" role="alert">
          {err}
        </p>
      )}

      {anexos === null ? (
        <p className="anx-empty">
          <LoaderCircle size={14} className="wa-spin" /> Carregando…
        </p>
      ) : anexos.length === 0 ? (
        <p className="anx-empty">
          <Paperclip size={14} /> Nenhum arquivo anexado ainda.
        </p>
      ) : (
        <ul className="anx-grid">
          {anexos.map((a) => {
            const img = a.mime.startsWith("image/");
            const url = api.fila.anexoUrl(a.id);
            return (
              <li key={a.id} className="anx-item">
                <a className="anx-thumb" href={url} target="_blank" rel="noopener noreferrer" aria-label={`Abrir ${a.fileName}`}>
                  {img ? <img src={url} alt="" loading="lazy" /> : <FileText size={28} aria-hidden="true" />}
                </a>
                <div className="anx-meta">
                  <a href={url} target="_blank" rel="noopener noreferrer" className="anx-name" title={a.fileName}>
                    {a.title || a.fileName}
                  </a>
                  <span>
                    {quando(a.createdAt)} · {tamanho(a.sizeBytes)}
                    {a.appointmentId && a.appointmentId === appointmentId ? " · nesta consulta" : ""}
                  </span>
                  <span>{a.createdBy}</span>
                </div>
                {(a.mine || canDeleteAll) &&
                  (apagar === a.id ? (
                    <div className="anx-confirm">
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setApagar(null)}>
                        Manter
                      </button>
                      <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={() => void remover(a.id)}>
                        Apagar
                      </button>
                    </div>
                  ) : (
                    <button type="button" className="pulso-icon-btn anx-del" aria-label={`Apagar ${a.fileName}`} onClick={() => setApagar(a.id)}>
                      <Trash size={15} />
                    </button>
                  ))}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};
