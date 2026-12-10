import React, { useState } from "react";
import { Banknote, CircleCheck, CreditCard, Landmark, QrCode, Wallet, X } from "lucide-react";
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { FORMAS_PAGAMENTO } from "../lib/pagamento";
import { formatCurrency } from "../lib/api";

const ICONE: Record<string, React.ReactNode> = {
  dinheiro: <Banknote size={20} />,
  cartao_debito: <CreditCard size={20} />,
  cartao_credito: <CreditCard size={20} />,
  pix: <QrCode size={20} />,
  transferencia: <Landmark size={20} />,
};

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

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onFechar(); }}>
      <DialogBackdrop />
      <DialogContent className="fpg-caixa" aria-label={titulo}>
        <div className="at-modal-head">
          <div>
            <DialogTitle>{despesa ? "Como foi pago?" : "Como o paciente pagou?"}</DialogTitle>
            <p>{titulo}</p>
          </div>
          <button type="button" className="pulso-icon-btn" aria-label="Fechar" onClick={onFechar}>
            <X size={16} />
          </button>
        </div>
        <div className="at-modal-body" style={{ alignItems: "center", textAlign: "center" }}>
          <span className="ci-bare t-azul" aria-hidden="true">
            <Wallet size={22} />
          </span>
          <strong className="fpg-valor num">{formatCurrency(valorCents)}</strong>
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
      </DialogContent>
    </Dialog>
  );
};
