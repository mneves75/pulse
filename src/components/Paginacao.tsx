import React, { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

/** Corta a lista em páginas. Volta para a página 1 quando o filtro muda (chave). */
export function usePaginacao<T>(lista: T[], chave: unknown, porPaginaInicial = 25) {
  const [pagina, setPagina] = useState(1);
  const [porPagina, setPorPagina] = useState(porPaginaInicial);
  const total = lista.length;
  const paginas = Math.max(1, Math.ceil(total / porPagina));
  useEffect(() => setPagina(1), [chave, porPagina]);
  useEffect(() => {
    if (pagina > paginas) setPagina(paginas);
  }, [pagina, paginas]);
  const itens = useMemo(() => lista.slice((pagina - 1) * porPagina, pagina * porPagina), [lista, pagina, porPagina]);
  return { itens, pagina, setPagina, porPagina, setPorPagina, total, paginas };
}

/** Números das páginas com reticências: 1 … 4 5 6 … 20 */
function numeros(atual: number, total: number): Array<number | "…"> {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const set = new Set([1, total, atual - 1, atual, atual + 1]);
  const ord = [...set].filter((n) => n >= 1 && n <= total).sort((a, b) => a - b);
  const out: Array<number | "…"> = [];
  ord.forEach((n, i) => {
    if (i && n - ord[i - 1] > 1) out.push("…");
    out.push(n);
  });
  return out;
}

export const Paginacao: React.FC<{
  pagina: number;
  paginas: number;
  total: number;
  porPagina: number;
  onPagina: (n: number) => void;
  onPorPagina?: (n: number) => void;
  rotulo?: string;
}> = ({ pagina, paginas, total, porPagina, onPagina, onPorPagina, rotulo = "itens" }) => {
  if (total === 0) return null;
  const de = (pagina - 1) * porPagina + 1;
  const ate = Math.min(total, pagina * porPagina);
  const ir = (n: number) => {
    onPagina(Math.min(paginas, Math.max(1, n)));
  };
  return (
    <nav className="pgn" aria-label="Páginas">
      <span className="pgn-info">
        <strong>
          {de}–{ate}
        </strong>{" "}
        de {total} {rotulo}
      </span>
      {paginas > 1 && (
        <div className="pgn-nums">
          <button type="button" className="pgn-btn" onClick={() => ir(pagina - 1)} disabled={pagina === 1} aria-label="Página anterior">
            <ChevronLeft size={16} />
          </button>
          {numeros(pagina, paginas).map((n, i) =>
            n === "…" ? (
              <span key={`r${i}`} className="pgn-gap" aria-hidden="true">
                …
              </span>
            ) : (
              <button key={n} type="button" className={`pgn-btn${n === pagina ? " is-on" : ""}`} onClick={() => ir(n)} aria-current={n === pagina ? "page" : undefined} aria-label={`Página ${n}`}>
                {n}
              </button>
            ),
          )}
          <button type="button" className="pgn-btn" onClick={() => ir(pagina + 1)} disabled={pagina === paginas} aria-label="Próxima página">
            <ChevronRight size={16} />
          </button>
        </div>
      )}
      {onPorPagina && (
        <label className="pgn-por">
          <select className="select" value={porPagina} onChange={(e) => onPorPagina(Number(e.target.value))} aria-label="Quantos por página">
            {[10, 25, 50, 100].map((n) => (
              <option key={n} value={n}>
                {n} por página
              </option>
            ))}
          </select>
        </label>
      )}
    </nav>
  );
};
