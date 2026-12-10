import React, { useEffect, useState } from "react";
import { Banknote, CircleCheck, CreditCard, Landmark, QrCode, Wallet, X } from "lucide-react";
import { FORMAS_PAGAMENTO } from "../lib/pagamento";
import { formatCurrency } from "../lib/api";
import "../styles/forma-pagamento.css";

const ICONE: Record<string, React.ReactNode> = {
  dinheiro: <Banknote size={20} />,
  cartao_debito: <CreditCard size={20} />,
  cartao_credito: <CreditCard size={20} />,
  pix: <QrCode size={20} />,
  transferencia: <Landmark size={20} />,
};

/** Escolha da forma de pagamento: quatro (ou cinco) botões grandes, no centro. */
export const FormaPagamento: React.FC<{ valor: string; onChange: (m: string) => void; comTransferencia?: boolean }> = ({ valor, onChange, comTransferencia }) => (
  <div className="fpg" role="radiogroup" aria-label="Forma de pagamento">
    {FORMAS_PAGAMENTO.filter((f) => comTransferencia || f.id !== "transferencia").map((f) => (
      <button key={f.id} type="button" role="radio" aria-checked={valor === f.id} className={`fpg-op${valor === f.id ? " is-on" : ""}`} onClick={() => onChange(f.id)}>
        {ICONE[f.id]}
        <span>{f.label}</span>
      </button>
    ))}
  </div>
);

/** "Recebi": pergunta como o paciente pagou antes de dar baixa. */
export const ReceberComo: React.FC<{
  titulo: string;
  valorCents: number;
  sugestao?: string;
  despesa?: boolean;
  onConfirmar: (metodo: string) => Promise<void> | void;
  onFechar: () => void;
}> = ({ titulo, valorCents, sugestao, despesa, onConfirmar, onFechar }) => {
  const [m, setM] = useState(sugestao && sugestao !== "pix" ? sugestao : "");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onFechar();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onFechar]);
  return (
    <div className="fpg-fundo" role="presentation" onClick={onFechar}>
      <div className="fpg-caixa" role="dialog" aria-modal="true" aria-label={titulo} onClick={(e) => e.stopPropagation()}>
        <button type="button" className="fpg-fechar" aria-label="Fechar" onClick={onFechar}>
          <X size={16} />
        </button>
        <span className="fpg-selo">
          <Wallet size={22} />
        </span>
        <h2>{despesa ? "Como foi pago?" : "Como o paciente pagou?"}</h2>
        <p>{titulo}</p>
        <strong className="fpg-valor">{formatCurrency(valorCents)}</strong>
        <FormaPagamento valor={m} onChange={setM} comTransferencia />
        <button
          type="button"
          className="btn btn-primary fpg-ok"
          disabled={!m || busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onConfirmar(m);
            } finally {
              setBusy(false);
            }
          }}
        >
          <CircleCheck size={16} /> {busy ? "Registrando…" : m ? (despesa ? "Confirmar pagamento" : "Confirmar recebimento") : "Escolha a forma"}
        </button>
      </div>
    </div>
  );
};
