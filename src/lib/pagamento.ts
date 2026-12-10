/** Formas de pagamento do caixa (os nomes gravados no banco). */
export const FORMAS_PAGAMENTO = [
  { id: "dinheiro", label: "Dinheiro" },
  { id: "cartao_debito", label: "Débito" },
  { id: "cartao_credito", label: "Crédito" },
  { id: "pix", label: "Pix" },
  { id: "transferencia", label: "Transferência" },
] as const;

const NOMES: Record<string, string> = {
  dinheiro: "Dinheiro",
  cash: "Dinheiro",
  cartao_debito: "Cartão de débito",
  debit_card: "Cartão de débito",
  cartao_credito: "Cartão de crédito",
  credit_card: "Cartão de crédito",
  pix: "Pix",
  transferencia: "Transferência",
  transfer: "Transferência",
  boleto: "Boleto",
};

export const nomeDaForma = (m?: string | null) => NOMES[String(m || "")] || "Pix";
