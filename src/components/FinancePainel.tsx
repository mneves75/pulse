import React, { useState } from "react";
import { ClinicIcon, ClinicStat, type ClinicTone } from "./ClinicStat";
import type { ClinicIconName } from "../lib/clinic-icons";
import { formatCurrency, type FinancePainel as Painel } from "../lib/api";

const MES_CURTO = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const METODO: Record<string, string> = {
  pix: "Pix",
  cartao_credito: "Crédito",
  cartao_debito: "Débito",
  dinheiro: "Dinheiro",
  transferencia: "Transferência",
  boleto: "Boleto",
};
const TOM_METODO: Record<string, ClinicTone> = { pix: "menta", cartao_credito: "lilas", cartao_debito: "azul", dinheiro: "ambar", transferencia: "agua", boleto: "grafite" };

const curto = (cents: number) => {
  const r = cents / 100;
  if (Math.abs(r) >= 1000) return `R$ ${(r / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mil`;
  return formatCurrency(cents);
};

/** Chip de variação: verde quando é bom, vermelho quando é ruim (despesa subir é ruim). */
const Chip: React.FC<{ v: number | null; inverso?: boolean }> = ({ v, inverso }) => {
  if (v === null) return <span className="fp-chip is-neutro">novo</span>;
  const bom = inverso ? v <= 0 : v >= 0;
  return (
    <span className={`fp-chip ${bom ? "is-bom" : "is-ruim"} num`}>
      {v > 0 ? "+" : v < 0 ? "−" : ""}
      {Math.abs(v).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%
    </span>
  );
};

const Saldo: React.FC<{ icon: ClinicIconName; tone: ClinicTone; label: string; valor: number; v?: number | null; inverso?: boolean; sub: React.ReactNode }> = ({
  icon,
  tone,
  label,
  valor,
  v,
  inverso,
  sub,
}) => <ClinicStat icon={icon} tone={tone} label={label} value={formatCurrency(valor)} sub={sub} badge={v !== undefined ? <Chip v={v} inverso={inverso} /> : undefined} className="fp-stat" />;

export const FinancePainelView: React.FC<{ p: Painel; repasseCents?: number }> = ({ p, repasseCents }) => {
  const [foco, setFoco] = useState<number>(11);
  const max = Math.max(1, ...p.meses.map((m) => m.receitaCents));
  const nomeMes = (k: string) => MES_CURTO[Number(k.slice(5, 7)) - 1];
  const sel = p.meses[foco];
  const dia = Number(p.hoje.slice(8, 10));
  const ring = p.previstoMes.previstoCents > 0 ? p.previstoMes.recebidoCents / p.previstoMes.previstoCents : 0;
  const totMet = p.metodos.reduce((n, m) => n + m.cents, 0) || 1;
  const pacMax = Math.max(1, p.mesAteHoje.pacientes, p.mesmoPeriodoAnterior.pacientes);
  const resultadoAno = p.meses.reduce((n, m) => n + m.receitaCents - m.despesaCents, 0);
  const comparacao = `vs. 1 a ${dia} de ${nomeMes(p.meses[10].mes)}`;

  return (
    <div className="fp">
      <div className="fp-saldos">
        <Saldo icon="wallet" tone="azul" label="Recebido no mês" valor={p.mesAteHoje.receitaCents} v={p.variacao.receita} sub={comparacao} />
        <Saldo
          icon="receipt"
          tone="rosa"
          label="Despesas pagas"
          valor={p.mesAteHoje.despesaCents}
          v={p.variacao.despesa}
          inverso
          sub={repasseCents ? `Repasse da equipe: ${formatCurrency(repasseCents)}` : comparacao}
        />
        <Saldo
          icon="piggy"
          tone="menta"
          label="Sobrou no mês"
          valor={p.mesAteHoje.resultadoCents}
          v={p.variacao.resultado}
          sub={`${curto(resultadoAno)} nos últimos 12 meses`}
        />
        <Saldo
          icon="hourglass"
          tone="ambar"
          label="A receber"
          valor={p.aReceber.cents}
          sub={p.aReceber.nAtrasado ? `${formatCurrency(p.aReceber.atrasadoCents)} atrasado · ${p.aReceber.nAtrasado}` : `${p.aReceber.n} cobranças, nada atrasado`}
        />
      </div>

      <div className="fp-meio">
        <section className="fp-card fp-grafico" aria-label="Receita dos últimos 12 meses">
          <header className="fp-card-head">
            <div>
              <h2>Receita por mês</h2>
              <p>Últimos 12 meses. Toque numa barra para ver o mês.</p>
            </div>
            <div className="fp-foco">
              <span>
                {nomeMes(sel.mes)} {sel.mes.slice(0, 4)}
                {foco === 11 ? " · até hoje" : ""}
              </span>
              <strong>{formatCurrency(sel.receitaCents)}</strong>
              <small>
                despesas {formatCurrency(sel.despesaCents)} · sobrou {formatCurrency(sel.receitaCents - sel.despesaCents)}
              </small>
            </div>
          </header>
          <div className="fp-barras" role="list">
            {p.meses.map((m, i) => (
              <button
                key={m.mes}
                type="button"
                role="listitem"
                className={`fp-barra${i === foco ? " is-foco" : ""}${i === 11 ? " is-atual" : ""}`}
                onClick={() => setFoco(i)}
                onMouseEnter={() => setFoco(i)}
                aria-label={`${nomeMes(m.mes)}: ${formatCurrency(m.receitaCents)}`}
              >
                <span className="fp-barra-trilho">
                  <span className="fp-barra-v" style={{ height: `${Math.max(2, (m.receitaCents / max) * 100)}%` }} />
                </span>
                <span className="fp-barra-mes">{nomeMes(m.mes)}</span>
              </button>
            ))}
          </div>
        </section>

        <div className="fp-lado">
          <section className="fp-card fp-anel" aria-label="Previsto do mês">
            <div className="fp-anel-stat">
              <strong className="num">{Math.round(ring * 100)}%</strong>
              <small>recebido do previsto</small>
              <span className="cstat-bar" aria-hidden="true">
                <span style={{ width: `${Math.min(100, Math.round(ring * 100))}%` }} />
              </span>
            </div>
            <div className="fp-anel-txt">
              <h2>Previsto do mês</h2>
              <p>
                Entrou <strong className="num">{formatCurrency(p.previstoMes.recebidoCents)}</strong> de{" "}
                <span className="num">{formatCurrency(p.previstoMes.previstoCents)}</span> esperados até o fim de{" "}
                {nomeMes(p.mes)}.
              </p>
            </div>
          </section>

          <section className="fp-card fp-pac" aria-label="Pacientes que pagaram">
            <div className="fp-pac-head">
              <ClinicIcon name="usersThree" tone="lilas" size={36} />
              <div>
                <h2>Pacientes que pagaram</h2>
                <p>Ticket médio {formatCurrency(p.mesAteHoje.ticketCents)}</p>
              </div>
              <Chip v={p.variacao.pacientes} />
            </div>
            <div className="fp-pac-linhas">
              <div>
                <span>Este mês</span>
                <span className="fp-pac-trilho">
                  <span className="is-agora" style={{ width: `${(p.mesAteHoje.pacientes / pacMax) * 100}%` }} />
                </span>
                <strong>{p.mesAteHoje.pacientes}</strong>
              </div>
              <div>
                <span>Mês passado</span>
                <span className="fp-pac-trilho">
                  <span style={{ width: `${(p.mesmoPeriodoAnterior.pacientes / pacMax) * 100}%` }} />
                </span>
                <strong>{p.mesmoPeriodoAnterior.pacientes}</strong>
              </div>
            </div>
          </section>
        </div>
      </div>

      <div className="fp-baixo">
        <section className="fp-card fp-recentes" aria-label="Últimos recebimentos">
          <header className="fp-card-head">
            <div>
              <h2>Últimos recebimentos</h2>
              <p>O que caiu por último no caixa.</p>
            </div>
          </header>
          {p.recentes.length === 0 ? (
            <p className="fp-vazio">Nada recebido ainda.</p>
          ) : (
            <ul>
              {p.recentes.map((r) => {
                const nome = r.patientName || r.description;
                const ini = nome
                  .split(" ")
                  .filter(Boolean)
                  .slice(0, 2)
                  .map((x) => x[0])
                  .join("")
                  .toUpperCase();
                const quando = new Date(r.paidAt);
                return (
                  <li key={r.id}>
                    <span className={`fp-ini t-${TOM_METODO[r.method] || "azul"}`}>{ini}</span>
                    <div className="fp-rec-txt">
                      <strong>{nome}</strong>
                      <span>{r.description.replace(/\s*\([^)]*\)\s*$/, "")}</span>
                    </div>
                    <span className="fp-metodo">{METODO[r.method] || r.method}</span>
                    <div className="fp-rec-val">
                      <strong>+{formatCurrency(r.amountCents)}</strong>
                      <span>
                        {quando.toLocaleDateString("pt-BR", { day: "2-digit", month: "short" })} · {quando.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <div className="fp-lado">
          <section className="fp-card" aria-label="Como pagaram este mês">
            <header className="fp-card-head">
              <div>
                <h2>Como pagaram</h2>
                <p>Este mês.</p>
              </div>
            </header>
            <div className="fp-metodos-barra" aria-hidden="true">
              {p.metodos.map((m) => (
                <span key={m.method} className={`t-${TOM_METODO[m.method] || "grafite"}`} style={{ width: `${(m.cents / totMet) * 100}%` }} />
              ))}
            </div>
            <ul className="fp-metodos">
              {p.metodos.length === 0 && <li className="fp-vazio">Sem recebimentos este mês.</li>}
              {p.metodos.map((m) => (
                <li key={m.method}>
                  <i className={`t-${TOM_METODO[m.method] || "grafite"}`} />
                  <span>{METODO[m.method] || m.method}</span>
                  <strong>{Math.round((m.cents / totMet) * 100)}%</strong>
                  <small>{formatCurrency(m.cents)}</small>
                </li>
              ))}
            </ul>
          </section>

          <section className="fp-faixa" aria-label="Situação">
            <div className="is-destaque">
              <strong>{p.mesAteHoje.recebimentos}</strong>
              <span>recebimentos no mês</span>
            </div>
            <div>
              <strong>{p.aReceber.n - p.aReceber.nAtrasado}</strong>
              <span>a receber em dia</span>
            </div>
            <div>
              <strong>{p.aReceber.nAtrasado}</strong>
              <span>atrasados</span>
            </div>
            <div>
              <strong>{p.aPagar.n}</strong>
              <span>contas a pagar</span>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
