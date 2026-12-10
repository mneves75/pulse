import React, { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import { api, formatCurrency, type GastosIa } from "../lib/api";
import { navigate } from "../lib/router";

const MES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

export const GastosIaCard: React.FC = () => {
  const [g, setG] = useState<GastosIa | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    api.whatsapp
      .gastosIa()
      .then((res) => {
        setG(res);
        setLoaded(true);
      })
      .catch(() => {
        setG(null);
        setLoaded(true);
      });
  }, []);

  if (!loaded) {
    return (
      <section className="gia" aria-label="Gastos com IA" style={{ minHeight: 210 }}>
        <h2 style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <Sparkles size={16} aria-hidden="true" /> Gastos com IA
        </h2>
        <p className="panel-sub">Carregando consumo…</p>
      </section>
    );
  }

  if (!g) return null;
  const max = Math.max(1, ...g.meses.map((m) => m.cents));
  const usoTeto = g.tetoCents ? Math.min(1, g.mesCents / g.tetoCents) : null;

  return (
    <section className="gia" aria-label="Gastos com IA">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <h2 style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <Sparkles size={16} aria-hidden="true" /> Gastos com IA
        </h2>
        <strong className="gia-valor num">{formatCurrency(g.mesCents)}</strong>
      </div>
      <p className="panel-sub">
        {g.chamadas} chamadas este mês · mês passado {formatCurrency(g.mesAnteriorCents)}
      </p>
      <div className="gia-barras" aria-hidden="true">
        {g.meses.map((m, i) => (
          <span key={m.mes} className={i === g.meses.length - 1 ? "is-atual" : ""}>
            <i style={{ height: `${Math.max(4, (m.cents / max) * 100)}%` }} />
            <small>{MES[Number(m.mes.slice(5, 7)) - 1]}</small>
          </span>
        ))}
      </div>
      {g.porUso.length > 0 && (
        <ul className="gia-uso">
          {g.porUso.map((u) => (
            <li key={u.id}>
              <span>{u.nome}</span>
              <strong className="num">{formatCurrency(u.cents)}</strong>
            </li>
          ))}
        </ul>
      )}
      {usoTeto !== null && (
        <div className="gia-teto">
          <span className="gia-teto-trilho">
            <span style={{ width: `${usoTeto * 100}%` }} />
          </span>
          <small>
            {Math.round(usoTeto * 100)}% do teto de {formatCurrency(g.tetoCents)}
          </small>
        </div>
      )}
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => navigate("/admin/ia")}>
        Modelos, teto e preços
      </button>
    </section>
  );
};
