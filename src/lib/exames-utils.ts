import type { Exame } from "./api";

export const EXAME_STATUS_LABEL: Record<Exame["status"], string> = {
  pedido: "Pedido",
  chegou: "Chegou · aguardando avaliação",
  avaliado: "Avaliado",
  entregue: "Entregue",
};

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] || "");
    r.onerror = () => reject(new Error("Não deu para ler o arquivo."));
    r.readAsDataURL(file);
  });
}
