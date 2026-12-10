import { Paginacao, usePaginacao } from "../components/Paginacao";
import { ReceberComo } from "../components/FormaPagamento";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  CircleExclamationPoint,
  BuildingComplex,
  Check,
  CircleCheck,
  Copy,
  MessageCircle,
  QrCode,
  FilePenLine,
  LoaderCircle,
  Plus,
  Printer,
  Receipt,
  Save,
  Search,
  Trash,
  User,
  X,
} from "lucide-react";
import {
  api,
  ApiError,
  formatCurrency,
  formatDateBr,
  type AdminContextResponse,
  type Contract,
  type ContractClinic,
  type ContractDetail,
  type ContractItem,
  type ContractKind,
  type ContractStatus,
} from "../lib/api";
import { reaisToCents } from "../lib/money";
import { openContract } from "../lib/contrato-a4";
import "../styles/equipes.css";
import "../styles/servicos.css";
import "../styles/contratos.css";

interface Servico {
  id: string;
  name: string;
  priceCents: number;
  active: boolean;
}

interface Proposta {
  id: string;
  title: string;
  status: string;
  finalCents: number;
  items: { name: string; qty: number; unitCents: number }[];
}

const STATUS_LABEL: Record<ContractStatus, string> = {
  rascunho: "Rascunho",
  ativo: "Ativo",
  encerrado: "Encerrado",
  cancelado: "Cancelado",
};
const STATUS_BADGE: Record<ContractStatus, string> = {
  rascunho: "badge-neutral",
  ativo: "badge-ok",
  encerrado: "badge-info",
  cancelado: "badge-err",
};
const CLIENT_TYPES = [
  { v: "convenio", l: "Convênio" },
  { v: "empresa", l: "Empresa" },
] as const;
const METHODS = [
  { v: "pix", l: "Pix" },
  { v: "cartao_credito", l: "Cartão de crédito" },
  { v: "cartao_debito", l: "Cartão de débito" },
  { v: "boleto", l: "Boleto" },
  { v: "dinheiro", l: "Dinheiro" },
  { v: "transferencia", l: "Transferência" },
];

const hoje = () => new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
const reais = (c: number) => (c / 100).toFixed(2).replace(".", ",");
const thisMonth = () => hoje().slice(0, 7);

interface ItemRow {
  key: string;
  serviceId: string;
  name: string;
  qty: string;
  price: string;
}

interface Form {
  id?: string;
  kind: ContractKind;
  status: ContractStatus;
  title: string;
  patientId: string;
  patientName: string;
  proposalId: string;
  clientType: string;
  clientName: string;
  clientDoc: string;
  clientContact: string;
  clientEmail: string;
  clientPhone: string;
  items: ItemRow[];
  total: string;
  totalTouched: boolean;
  installments: string;
  firstDueDate: string;
  method: string;
  monthlyCap: string;
  billingDay: string;
  startsOn: string;
  endsOn: string;
  terms: string;
  notes: string;
}

let rowSeq = 0;
const newRow = (it?: Partial<ContractItem>): ItemRow => ({
  key: `r${++rowSeq}`,
  serviceId: it?.serviceId || "",
  name: it?.name || "",
  qty: String(it?.qty || 1),
  price: it?.unitCents !== undefined ? reais(it.unitCents) : "",
});

function emptyForm(kind: ContractKind): Form {
  return {
    kind,
    status: "rascunho",
    title: "",
    patientId: "",
    patientName: "",
    proposalId: "",
    clientType: "convenio",
    clientName: "",
    clientDoc: "",
    clientContact: "",
    clientEmail: "",
    clientPhone: "",
    items: [newRow()],
    total: "",
    totalTouched: false,
    installments: "1",
    firstDueDate: hoje(),
    method: "pix",
    monthlyCap: "",
    billingDay: "10",
    startsOn: hoje(),
    endsOn: "",
    terms: "",
    notes: "",
  };
}

function formFrom(c: ContractDetail): Form {
  return {
    id: c.id,
    kind: c.kind,
    status: c.status,
    title: c.title,
    patientId: c.patientId || "",
    patientName: c.patientName,
    proposalId: c.proposalId || "",
    clientType: c.clientType || "convenio",
    clientName: c.clientName,
    clientDoc: c.clientDoc,
    clientContact: c.clientContact,
    clientEmail: c.clientEmail,
    clientPhone: c.clientPhone,
    items: c.items.length ? c.items.map((i) => newRow(i)) : [newRow()],
    total: reais(c.totalCents),
    totalTouched: true,
    installments: String(c.installments),
    firstDueDate: c.firstDueDate || c.startsOn,
    method: c.method,
    monthlyCap: c.monthlyCapCents ? reais(c.monthlyCapCents) : "",
    billingDay: String(c.billingDay),
    startsOn: c.startsOn,
    endsOn: c.endsOn || "",
    terms: c.terms,
    notes: c.notes,
  };
}

const itemsSum = (rows: ItemRow[]) => rows.reduce((n, r) => n + reaisToCents(r.price) * Math.max(1, Number(r.qty) || 1), 0);

/** Busca de paciente por nome. */
const PatientPicker: React.FC<{ name: string; onPick: (id: string, name: string) => void; locked?: boolean }> = ({ name, onPick, locked }) => {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<{ id: string; name: string; phone: string }[]>([]);
  useEffect(() => {
    if (q.trim().length < 2) {
      setRows([]);
      return;
    }
    const t = window.setTimeout(async () => {
      try {
        const res = (await api.admin.listPatients({ q: q.trim(), limit: 8 })) as unknown as { patients: { id: string; name: string; phone: string }[] };
        setRows(res.patients || []);
      } catch {
        setRows([]);
      }
    }, 220);
    return () => window.clearTimeout(t);
  }, [q]);

  if (name) {
    return (
      <div className="ct-picked">
        <User size={15} aria-hidden="true" />
        <strong>{name}</strong>
        {!locked && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onPick("", "")}>
            Trocar
          </button>
        )}
      </div>
    );
  }
  return (
    <div className="sv-busca">
      <div className="at-search">
        <Search size={15} />
        <input className="input" placeholder="Buscar paciente pelo nome" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar paciente" />
      </div>
      {rows.length > 0 && (
        <ul className="at-results">
          {rows.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => onPick(r.id, r.name)}>
                <span>{r.name}</span>
                <span className="mono">{r.phone}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

/** Formulário de contrato (rascunho, ou convênio ativo: só a tabela e os dados do cliente). */
const ContractForm: React.FC<{
  initial: Form;
  services: Servico[];
  onCancel: () => void;
  onSaved: (c: ContractDetail, msg: string) => void;
}> = ({ initial, services, onCancel, onSaved }) => {
  const [f, setF] = useState<Form>(initial);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [proposals, setProposals] = useState<Proposta[]>([]);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const isPatient = f.kind === "paciente";
  const moneyLocked = isPatient && f.status === "ativo";

  useEffect(() => {
    if (!isPatient || !f.patientId) {
      setProposals([]);
      return;
    }
    let alive = true;
    api.admin
      .listProposals({ patientId: f.patientId })
      .then((r) => alive && setProposals(((r as unknown as { proposals: Proposta[] }).proposals || []).filter((p) => p.status !== "rejected")))
      .catch(() => alive && setProposals([]));
    return () => {
      alive = false;
    };
  }, [isPatient, f.patientId]);

  const sum = itemsSum(f.items);
  const total = f.totalTouched ? reaisToCents(f.total) : sum;
  const n = Math.max(1, Number(f.installments) || 1);

  function setRow(key: string, patch: Partial<ItemRow>) {
    setF((x) => ({ ...x, items: x.items.map((r) => (r.key === key ? { ...r, ...patch } : r)) }));
  }

  function pickService(key: string, sid: string) {
    const s = services.find((x) => x.id === sid);
    setRow(key, { serviceId: sid, name: s?.name || "", price: s ? reais(s.priceCents) : "" });
  }

  function applyProposal(pid: string) {
    const p = proposals.find((x) => x.id === pid);
    if (!p) {
      set("proposalId", "");
      return;
    }
    setF((x) => ({
      ...x,
      proposalId: p.id,
      title: x.title || p.title,
      items: p.items.map((i) => {
        const svc = services.find((s) => s.name.toLowerCase() === i.name.toLowerCase());
        return newRow({ serviceId: svc?.id || null, name: i.name, qty: i.qty, unitCents: i.unitCents });
      }),
      total: reais(p.finalCents),
      totalTouched: true,
    }));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    const items = f.items
      .filter((r) => r.serviceId || r.name.trim())
      .map((r) => ({ serviceId: r.serviceId || null, name: r.name.trim(), qty: Math.max(1, Number(r.qty) || 1), unitCents: reaisToCents(r.price) }));
    const body: Record<string, unknown> = {
      kind: f.kind,
      title: f.title.trim(),
      items,
      startsOn: f.startsOn,
      endsOn: f.endsOn || null,
      terms: f.terms,
      notes: f.notes,
    };
    if (isPatient) {
      Object.assign(body, {
        patientId: f.patientId,
        proposalId: f.proposalId || null,
        totalCents: total,
        installments: n,
        firstDueDate: f.firstDueDate || f.startsOn,
        method: f.method,
      });
    } else {
      Object.assign(body, {
        clientType: f.clientType,
        clientName: f.clientName.trim(),
        clientDoc: f.clientDoc,
        clientContact: f.clientContact,
        clientEmail: f.clientEmail,
        clientPhone: f.clientPhone,
        monthlyCapCents: reaisToCents(f.monthlyCap),
        billingDay: Number(f.billingDay) || 10,
      });
    }
    if (isPatient && !f.patientId) return setErr("Escolha o paciente.");
    setBusy(true);
    try {
      const res = f.id ? await api.gestao.updateContract(f.id, body) : await api.gestao.createContract(body);
      onSaved(res.contract, f.id ? "Contrato salvo." : "Contrato criado como rascunho. Confira e ative quando assinar.");
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : "Não foi possível salvar.");
    } finally {
      setBusy(false);
    }
  }

  const activeServices = services.filter((s) => s.active || f.items.some((r) => r.serviceId === s.id));

  return (
    <form className="at-modal-body ct-form" onSubmit={submit}>
      {isPatient ? (
        <>
          <span className="field-label">Paciente</span>
          <PatientPicker name={f.patientName} locked={moneyLocked} onPick={(id, name) => setF((x) => ({ ...x, patientId: id, patientName: name, proposalId: "" }))} />
          {proposals.length > 0 && !moneyLocked && (
            <>
              <label className="field-label" htmlFor="ct-prop">A partir de uma proposta (opcional)</label>
              <select id="ct-prop" className="select" value={f.proposalId} onChange={(e) => applyProposal(e.target.value)}>
                <option value="">Sem proposta</option>
                {proposals.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title} · {formatCurrency(p.finalCents)} {p.status === "accepted" ? "(aceita)" : ""}
                  </option>
                ))}
              </select>
              <span className="field-hint">Preenche os itens e o valor. Se a proposta já tem cobrança no Financeiro, ela entra como parte do pagamento.</span>
            </>
          )}
        </>
      ) : (
        <>
          <div className="at-two">
            <div>
              <label className="field-label" htmlFor="ct-ctype">Tipo de cliente</label>
              <select id="ct-ctype" className="select" value={f.clientType} onChange={(e) => set("clientType", e.target.value)}>
                {CLIENT_TYPES.map((t) => (
                  <option key={t.v} value={t.v}>
                    {t.l}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="field-label" htmlFor="ct-cname">Nome</label>
              <input id="ct-cname" className="input" placeholder="Ex.: Convênio Odonto Exemplo" value={f.clientName} onChange={(e) => set("clientName", e.target.value)} maxLength={160} />
            </div>
          </div>
          <div className="at-two">
            <div>
              <label className="field-label" htmlFor="ct-cdoc">CNPJ</label>
              <input id="ct-cdoc" className="input mono" value={f.clientDoc} onChange={(e) => set("clientDoc", e.target.value)} maxLength={30} />
            </div>
            <div>
              <label className="field-label" htmlFor="ct-ccontact">Responsável</label>
              <input id="ct-ccontact" className="input" value={f.clientContact} onChange={(e) => set("clientContact", e.target.value)} maxLength={120} />
            </div>
          </div>
          <div className="at-two">
            <div>
              <label className="field-label" htmlFor="ct-cmail">E-mail</label>
              <input id="ct-cmail" className="input" type="email" value={f.clientEmail} onChange={(e) => set("clientEmail", e.target.value)} maxLength={160} />
            </div>
            <div>
              <label className="field-label" htmlFor="ct-cphone">Telefone</label>
              <input id="ct-cphone" className="input" value={f.clientPhone} onChange={(e) => set("clientPhone", e.target.value)} maxLength={40} />
            </div>
          </div>
        </>
      )}

      <label className="field-label" htmlFor="ct-title">Nome do contrato</label>
      <input
        id="ct-title"
        className="input"
        placeholder={isPatient ? "Ex.: Tratamento ortodôntico com aparelho fixo" : "Ex.: Atendimento odontológico para os funcionários"}
        value={f.title}
        onChange={(e) => set("title", e.target.value)}
        maxLength={180}
      />

      <span className="field-label">{isPatient ? "Serviços do pacote" : "Tabela de preços (valor por atendimento)"}</span>
      <div className="ct-items">
        {f.items.map((r) => (
          <div key={r.key} className={`ct-item ${isPatient ? "" : "is-table"}`}>
            <select
              className="select"
              value={r.serviceId}
              onChange={(e) => pickService(r.key, e.target.value)}
              aria-label="Serviço"
              disabled={moneyLocked}
            >
              <option value="">{r.name && !r.serviceId ? r.name : "Escolha o serviço"}</option>
              {activeServices.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            {isPatient && (
              <input
                className="input mono"
                inputMode="numeric"
                value={r.qty}
                onChange={(e) => setRow(r.key, { qty: e.target.value.replace(/\D/g, "") })}
                aria-label="Sessões"
                title="Sessões"
                disabled={moneyLocked}
              />
            )}
            <input
              className="input mono"
              inputMode="decimal"
              placeholder="0,00"
              value={r.price}
              onChange={(e) => setRow(r.key, { price: e.target.value })}
              aria-label="Valor"
              disabled={moneyLocked}
            />
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              aria-label="Tirar serviço"
              disabled={moneyLocked || f.items.length === 1}
              onClick={() => setF((x) => ({ ...x, items: x.items.filter((y) => y.key !== r.key) }))}
            >
              <Trash size={15} />
            </button>
          </div>
        ))}
        {!moneyLocked && (
          <button type="button" className="btn btn-ghost btn-sm ct-add" onClick={() => setF((x) => ({ ...x, items: [...x.items, newRow()] }))}>
            <Plus size={15} /> Serviço
          </button>
        )}
        {isPatient && <span className="field-hint">Sessões feitas contam sozinhas: atendimentos concluídos deste paciente nesses serviços, dentro da vigência.</span>}
      </div>

      {isPatient ? (
        <>
          <div className="at-two">
            <div>
              <label className="field-label" htmlFor="ct-total">Valor total (R$)</label>
              <input
                id="ct-total"
                className="input mono"
                inputMode="decimal"
                value={f.totalTouched ? f.total : reais(sum)}
                onChange={(e) => setF((x) => ({ ...x, total: e.target.value, totalTouched: true }))}
                disabled={moneyLocked}
              />
              {f.totalTouched && total !== sum && sum > 0 && !moneyLocked && (
                <span className="field-hint">
                  Itens somam {formatCurrency(sum)}.{" "}
                  <button type="button" className="sm-link" onClick={() => setF((x) => ({ ...x, total: reais(sum), totalTouched: false }))}>
                    Usar a soma
                  </button>
                </span>
              )}
            </div>
            <div>
              <label className="field-label" htmlFor="ct-method">Forma de pagamento</label>
              <select id="ct-method" className="select" value={f.method} onChange={(e) => set("method", e.target.value)} disabled={moneyLocked}>
                {METHODS.map((m) => (
                  <option key={m.v} value={m.v}>
                    {m.l}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="at-two">
            <div>
              <label className="field-label" htmlFor="ct-n">Parcelas</label>
              <input id="ct-n" className="input mono" inputMode="numeric" value={f.installments} onChange={(e) => set("installments", e.target.value.replace(/\D/g, ""))} disabled={moneyLocked} />
              {total > 0 && <span className="field-hint">{n > 1 ? `${n} × ${formatCurrency(Math.floor(total / n))}, todo mês` : "Parcela única"}</span>}
            </div>
            <div>
              <label className="field-label" htmlFor="ct-due">1º vencimento</label>
              <input id="ct-due" className="input" type="date" value={f.firstDueDate} onChange={(e) => set("firstDueDate", e.target.value)} disabled={moneyLocked} />
            </div>
          </div>
        </>
      ) : (
        <div className="at-two">
          <div>
            <label className="field-label" htmlFor="ct-cap">Teto por mês (R$, opcional)</label>
            <input id="ct-cap" className="input mono" inputMode="decimal" placeholder="Sem teto" value={f.monthlyCap} onChange={(e) => set("monthlyCap", e.target.value)} />
          </div>
          <div>
            <label className="field-label" htmlFor="ct-bday">Dia do pagamento (mês seguinte)</label>
            <input id="ct-bday" className="input mono" inputMode="numeric" value={f.billingDay} onChange={(e) => set("billingDay", e.target.value.replace(/\D/g, "").slice(0, 2))} />
          </div>
        </div>
      )}

      <div className="at-two">
        <div>
          <label className="field-label" htmlFor="ct-start">Início</label>
          <input id="ct-start" className="input" type="date" value={f.startsOn} onChange={(e) => set("startsOn", e.target.value)} />
        </div>
        <div>
          <label className="field-label" htmlFor="ct-end">Fim (opcional)</label>
          <input id="ct-end" className="input" type="date" value={f.endsOn} onChange={(e) => set("endsOn", e.target.value)} />
        </div>
      </div>

      <label className="field-label" htmlFor="ct-terms">Cláusulas adicionais (opcional)</label>
      <textarea
        id="ct-terms"
        className="input"
        rows={3}
        maxLength={12000}
        placeholder="Entram no contrato impresso depois das cláusulas padrão."
        value={f.terms}
        onChange={(e) => set("terms", e.target.value)}
      />
      <label className="field-label" htmlFor="ct-notes">Observações internas</label>
      <textarea id="ct-notes" className="input" rows={2} maxLength={2000} value={f.notes} onChange={(e) => set("notes", e.target.value)} />

      {moneyLocked && <p className="field-hint">Contrato ativo: valor, parcelas e paciente ficam travados. Para mudar, cancele e faça outro.</p>}
      {err && (
        <p className="sv-err" role="alert">
          <CircleExclamationPoint size={14} /> {err}
        </p>
      )}
      <footer className="at-modal-foot">
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          Cancelar
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy || f.title.trim().length < 3}>
          <Save size={16} /> {f.id ? "Salvar" : "Criar rascunho"}
        </button>
      </footer>
    </form>
  );
};

/** Ficha do contrato: situação, parcelas ou produção do mês, e as ações. */
const ContractView: React.FC<{
  c: ContractDetail;
  clinic: ContractClinic | null;
  month: string;
  onMonth: (m: string) => void;
  onChanged: (c: ContractDetail | null, msg: string) => void;
  onEdit: () => void;
}> = ({ c, clinic, month, onMonth, onChanged, onEdit }) => {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const isPatient = c.kind === "paciente";
  const prod = c.production;

  async function run(fn: () => Promise<{ contract: ContractDetail } | { ok: boolean }>, msg: string) {
    setBusy(true);
    setErr("");
    try {
      const r = await fn();
      onChanged("contract" in r ? r.contract : null, msg);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Não deu certo.");
    } finally {
      setBusy(false);
    }
  }

  const ask = (text: string) => window.confirm(text);
  const [baixa, setBaixa] = useState<{ contractId: string; txId: string; cents: number; titulo: string } | null>(null);
  const [pix, setPix] = useState<{ payload: string; qrDataUrl: string; amountCents: number; whatsappUrl: string } | null>(null);
  const [copiado, setCopiado] = useState(false);
  async function cobrarPix(txId: string) {
    setBusy(true);
    setErr("");
    setCopiado(false);
    try {
      setPix(await api.gestao.parcelaPix(c.id, txId));
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Não deu para gerar o Pix.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="at-modal-body ct-view">
      {baixa && (
        <ReceberComo
          titulo={baixa.titulo}
          valorCents={baixa.cents}
          onConfirmar={async (m) => {
            const b = baixa;
            setBaixa(null);
            await run(() => api.gestao.parcelaRecebida(b.contractId, b.txId, m), "Parcela recebida.");
          }}
          onFechar={() => setBaixa(null)}
        />
      )}
      <div className="ct-facts">
        <div>
          <span>Contratante</span>
          <strong>{isPatient ? c.patientName : c.clientName}</strong>
        </div>
        <div>
          <span>Vigência</span>
          <strong>
            {formatDateBr(c.startsOn)} {c.endsOn ? `a ${formatDateBr(c.endsOn)}` : "· sem data de fim"}
          </strong>
        </div>
        {isPatient ? (
          <div>
            <span>Valor</span>
            <strong className="mono">
              {formatCurrency(c.totalCents)} <small>{c.installments > 1 ? `em ${c.installments}x` : "à vista"}</small>
            </strong>
          </div>
        ) : (
          <div>
            <span>Teto por mês</span>
            <strong className="mono">{c.monthlyCapCents ? formatCurrency(c.monthlyCapCents) : "Sem teto"}</strong>
          </div>
        )}
      </div>

      {c.expired && <p className="sm-warn"><CircleExclamationPoint size={14} /> <span>A vigência acabou. Encerre o contrato ou faça um novo.</span></p>}

      <table className="ct-table">
        <thead>
          <tr>
            <th>Serviço</th>
            {isPatient && <th>Sessões</th>}
            <th>{isPatient ? "Valor" : "Por atendimento"}</th>
          </tr>
        </thead>
        <tbody>
          {c.items.map((i, k) => (
            <tr key={k}>
              <td>{i.name}</td>
              {isPatient && <td className="mono">{i.qty}</td>}
              <td className="mono">{formatCurrency(i.unitCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {isPatient && c.sessions && c.sessions.total > 0 && (
        <div className="ct-progress">
          <div className="ct-progress-top">
            <span>Sessões feitas</span>
            <strong className="mono">
              {c.sessions.used} de {c.sessions.total}
            </strong>
          </div>
          <div className="ct-progress-bar">
            <span style={{ width: `${Math.min(100, (c.sessions.used / c.sessions.total) * 100)}%` }} />
          </div>
        </div>
      )}

      {isPatient && c.status !== "rascunho" && (
        <>
          <div className="ct-progress-top">
            <span>Pagamento</span>
            <strong className="mono">
              {formatCurrency(c.paidCents)} de {formatCurrency(c.totalCents)}
            </strong>
          </div>
          <table className="ct-table">
            <thead>
              <tr>
                <th>Parcela</th>
                <th>Vencimento</th>
                <th>Valor</th>
                <th>Situação</th>
                {c.status === "ativo" && <th aria-label="Ações" />}
              </tr>
            </thead>
            <tbody>
              {c.schedule.map((t) => (
                <tr key={t.id}>
                  <td>{t.description.split(" · ")[0]}</td>
                  <td className="mono">{formatDateBr(t.dueDate)}</td>
                  <td className="mono">{formatCurrency(t.amountCents)}</td>
                  <td>
                    <span className={`badge ${t.status === "paid" ? "badge-ok" : t.status === "cancelled" ? "badge-neutral" : t.dueDate < hoje() ? "badge-err" : "badge-warn"}`}>
                      {t.status === "paid" ? "Recebido" : t.status === "cancelled" ? "Cancelada" : t.dueDate < hoje() ? "Atrasada" : "A receber"}
                    </span>
                  </td>
                  {c.status === "ativo" && (
                    <td className="ct-acts">
                      {t.status === "pending" && (
                        <>
                          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void cobrarPix(t.id)}>
                            <QrCode size={13} /> Cobrar no Pix
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={busy}
                            onClick={() => setBaixa({ contractId: c.id, txId: t.id, cents: t.amountCents, titulo: `Parcela de ${(isPatient ? c.patientName : c.clientName) || "contrato"}` })}
                          >
                            <Check size={13} /> Recebi
                          </button>
                        </>
                      )}
                    </td>
                  )}
                </tr>
              ))}
              {!c.schedule.length && (
                <tr>
                  <td colSpan={4} className="rel-empty">
                    Nenhuma parcela.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <span className="field-hint">As parcelas também aparecem no Financeiro.</span>
          {pix && (
            <div className="ct-pix" role="dialog" aria-label="Pix da parcela">
              <img src={pix.qrDataUrl} alt="QR Code do Pix" />
              <div className="ct-pix-info">
                <strong>{formatCurrency(pix.amountCents)}</strong>
                <span>Mostre o QR para o paciente pagar aqui, ou mande pelo WhatsApp.</span>
                <code>{pix.payload}</code>
                <div className="ct-pix-btns">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      void navigator.clipboard?.writeText(pix.payload);
                      setCopiado(true);
                    }}
                  >
                    <Copy size={13} /> {copiado ? "Copiado" : "Copiar Pix"}
                  </button>
                  {pix.whatsappUrl && (
                    <a className="btn btn-primary btn-sm" href={pix.whatsappUrl} target="_blank" rel="noreferrer">
                      <MessageCircle size={13} /> Mandar no WhatsApp
                    </a>
                  )}
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPix(null)}>
                    Fechar
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {!isPatient && prod && (
        <div className="ct-prod">
          <div className="ct-prod-head">
            <strong>Produção do mês</strong>
            <input type="month" className="input" value={month} max={thisMonth()} onChange={(e) => e.target.value && onMonth(e.target.value)} aria-label="Mês da produção" />
          </div>
          {prod.appointments.length ? (
            <table className="ct-table">
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Paciente</th>
                  <th>Serviço</th>
                  <th>Situação</th>
                  <th>Valor</th>
                </tr>
              </thead>
              <tbody>
                {prod.appointments.map((a) => (
                  <tr key={a.appointmentId} className={a.status === "completed" ? "" : "is-off"}>
                    <td className="mono">{formatDateBr(a.date)}</td>
                    <td>{a.patientName}</td>
                    <td>
                      {a.serviceName}
                      {!a.inTable && <small className="ct-warn"> fora da tabela</small>}
                    </td>
                    <td>{a.status === "completed" ? "Feito" : a.status === "no_show" ? "Faltou" : a.status === "cancelled" ? "Cancelado" : "Marcado"}</td>
                    <td className="mono">{a.status === "completed" ? formatCurrency(a.valueCents) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="field-hint">
              Nenhum atendimento deste convênio em {prod.label}. Na agenda, abra o atendimento e escolha "Pago por: {c.clientName}".
            </p>
          )}
          <div className="ct-prod-foot">
            <span>
              {prod.completed} feito(s) · <strong className="mono">{formatCurrency(prod.totalCents)}</strong>
              {prod.overCapCents > 0 && <small className="ct-warn"> ({formatCurrency(prod.overCapCents)} acima do teto)</small>}
            </span>
            {prod.charge ? (
              <span className="badge badge-ok">
                <CircleCheck size={12} /> Cobrança lançada: {formatCurrency(prod.charge.amountCents)}
              </span>
            ) : (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy || prod.billableCents <= 0 || c.status === "rascunho" || c.status === "cancelado"}
                onClick={() =>
                  ask(`Lançar no Financeiro a cobrança de ${formatCurrency(prod.billableCents)} para ${c.clientName}, referente a ${prod.label}?`) &&
                  void run(() => api.gestao.billContract(c.id, month), "Cobrança lançada no Financeiro como a receber.")
                }
              >
                <Receipt size={14} /> Lançar cobrança de {formatCurrency(prod.billableCents)}
              </button>
            )}
          </div>
        </div>
      )}

      {c.notes && <p className="ct-notes">{c.notes}</p>}

      {err && (
        <p className="sv-err" role="alert">
          <CircleExclamationPoint size={14} /> {err}
        </p>
      )}

      <footer className="at-modal-foot ct-actions">
        <button type="button" className="btn btn-ghost" onClick={() => openContract(c, clinic)}>
          <Printer size={15} /> Imprimir contrato
        </button>
        <span className="ct-spacer" />
        {c.status === "rascunho" && (
          <>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy}
              onClick={() => ask(`Apagar o rascunho ${c.number}?`) && void run(() => api.gestao.deleteContract(c.id), "Rascunho apagado.")}
            >
              <Trash size={15} /> Apagar
            </button>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={onEdit}>
              Editar
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() =>
                ask(
                  isPatient
                    ? `Ativar o contrato? As ${c.installments} parcela(s) de ${formatCurrency(c.totalCents)} entram no Financeiro como a receber.`
                    : "Ativar o contrato? Ele passa a aparecer na agenda como opção de pagamento.",
                ) && void run(() => api.gestao.setContractStatus(c.id, "ativo"), isPatient ? "Contrato ativo. Parcelas lançadas no Financeiro." : "Contrato ativo.")
              }
            >
              <CircleCheck size={15} /> Ativar
            </button>
          </>
        )}
        {c.status === "ativo" && (
          <>
            {!isPatient && (
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={onEdit}>
                Editar
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy}
              onClick={() =>
                ask(
                  isPatient
                    ? "Cancelar o contrato? As parcelas ainda não pagas são canceladas no Financeiro. As já recebidas ficam."
                    : "Cancelar o convênio? Ele sai da agenda. As cobranças já lançadas ficam no Financeiro.",
                ) && void run(() => api.gestao.setContractStatus(c.id, "cancelado"), "Contrato cancelado.")
              }
            >
              Cancelar contrato
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => ask("Encerrar o contrato? Ele fica no histórico e não muda mais.") && void run(() => api.gestao.setContractStatus(c.id, "encerrado"), "Contrato encerrado.")}
            >
              Encerrar
            </button>
          </>
        )}
      </footer>
    </div>
  );
};

/** Contratos da clínica: com paciente (tratamento, plano) e com convênio ou empresa. */
export const AdminContratos: React.FC<{ context: AdminContextResponse; soPaciente?: boolean }> = ({ context, soPaciente = false }) => {
  const [tab, setTab] = useState<ContractKind>("paciente");
  const [list, setList] = useState<Contract[] | null>(null);
  const [services, setServices] = useState<Servico[]>([]);
  const [open, setOpen] = useState<{ c: ContractDetail | null; clinic: ContractClinic | null; form: Form | null } | null>(null);
  const [month, setMonth] = useState(thisMonth);
  const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const flash = useCallback((tone: "ok" | "err", text: string) => {
    setNotice({ tone, text });
    window.setTimeout(() => setNotice((n) => (n?.text === text ? null : n)), 4500);
  }, []);

  const load = useCallback(async () => {
    try {
      const r = await api.gestao.listContracts();
      setList(r.contracts);
    } catch (e) {
      flash("err", e instanceof ApiError ? e.message : "Não foi possível carregar os contratos.");
      setList([]);
    }
  }, [flash]);

  useEffect(() => {
    void load();
    api.growth
      .listServices()
      .then((r) => setServices((r as unknown as { services: Servico[] }).services || []))
      .catch(() => setServices([]));
  }, [load, context.clinic?.id]);

  async function openContractView(id: string, m = month) {
    try {
      const r = await api.gestao.getContract(id, m);
      setOpen({ c: r.contract, clinic: r.clinic, form: null });
    } catch (e) {
      flash("err", e instanceof ApiError ? e.message : "Não foi possível abrir o contrato.");
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const shown = useMemo(() => (list || []).filter((c) => c.kind === tab), [list, tab]);
  const pagCt = usePaginacao(shown, tab, 15);
  const count = (k: ContractKind) => (list || []).filter((c) => c.kind === k && (c.status === "ativo" || c.status === "rascunho")).length;

  const title = open?.form ? (open.form.id ? "Editar contrato" : open.form.kind === "paciente" ? "Novo contrato de paciente" : "Novo contrato de convênio") : open?.c ? `${open.c.number} · ${open.c.title}` : "";

  return (
    <div className="sv-page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Contratos</h1>
          <p className="page-sub">
            {soPaciente
              ? "Feche pacotes e planos com o paciente, cobre as parcelas no Pix e marque o que recebeu."
              : "Tratamentos e planos de pacientes, e contratos com convênio ou empresa."}
          </p>
        </div>
        <div className="page-actions">
          {!soPaciente && (
            <button type="button" className="btn btn-secondary" onClick={() => setOpen({ c: null, clinic: null, form: emptyForm("convenio") })}>
              <BuildingComplex size={15} /> Novo convênio
            </button>
          )}
          <button type="button" className="btn btn-primary" onClick={() => setOpen({ c: null, clinic: null, form: emptyForm("paciente") })}>
            <Plus size={15} /> Contrato de paciente
          </button>
        </div>
      </div>

      {notice && (
        <div className={`fin-notice is-${notice.tone}`} role={notice.tone === "err" ? "alert" : "status"}>
          <span>{notice.text}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setNotice(null)} aria-label="Fechar aviso">
            ×
          </button>
        </div>
      )}

      <div className="ct-tabs" role="tablist" aria-label="Tipo de contrato">
        <button type="button" role="tab" aria-selected={tab === "paciente"} className={tab === "paciente" ? "is-active" : ""} onClick={() => setTab("paciente")}>
          <User size={15} /> Pacientes <span>{count("paciente")}</span>
        </button>
        {!soPaciente && (
          <button type="button" role="tab" aria-selected={tab === "convenio"} className={tab === "convenio" ? "is-active" : ""} onClick={() => setTab("convenio")}>
            <BuildingComplex size={15} /> Convênios e empresas <span>{count("convenio")}</span>
          </button>
        )}
      </div>

      <div className="panel sv-panel">
        {list === null ? (
          <p className="field-hint">
            <LoaderCircle size={14} className="wa-spin" /> Carregando…
          </p>
        ) : shown.length === 0 ? (
          <div className="ct-empty">
            <FilePenLine size={22} aria-hidden="true" />
            <p>
              {tab === "paciente"
                ? "Nenhum contrato de paciente. Use para pacotes de sessões e planos de tratamento: as parcelas vão para o Financeiro e as sessões contam sozinhas."
                : "Nenhum convênio. Cadastre a tabela de preços; na agenda, o atendimento fica \"pago por\" o convênio e a cobrança do mês sai pronta."}
            </p>
          </div>
        ) : (
          <ul className="sv-list">
            {pagCt.itens.map((c) => (
              <li key={c.id}>
                <button type="button" className={`sv-row ct-row ${c.status === "cancelado" || c.status === "encerrado" ? "is-off" : ""}`} onClick={() => void openContractView(c.id)}>
                  <span className="sv-main">
                    <strong>{c.kind === "paciente" ? c.patientName : c.clientName}</strong>
                    <span className="sv-meta">
                      <span className="mono">{c.number}</span>
                      <span>{c.title}</span>
                      <span>
                        {formatDateBr(c.startsOn)}
                        {c.endsOn ? ` a ${formatDateBr(c.endsOn)}` : ""}
                      </span>
                    </span>
                  </span>
                  <span className="ct-row-mid">
                    {c.kind === "paciente" && c.sessions && c.sessions.total > 0 && (
                      <span className="ct-mini-progress" title="Sessões feitas">
                        <span style={{ width: `${Math.min(100, (c.sessions.used / c.sessions.total) * 100)}%` }} />
                        <small>
                          {c.sessions.used}/{c.sessions.total} sessões
                        </small>
                      </span>
                    )}
                    {c.kind === "convenio" && c.status === "ativo" && (
                      <small>
                        Este mês: {c.monthCompleted || 0} atend. · {formatCurrency(c.monthTotalCents || 0)}
                      </small>
                    )}
                  </span>
                  <span className="sv-money">
                    <strong>{c.kind === "paciente" ? formatCurrency(c.totalCents) : c.monthlyCapCents ? `Teto ${formatCurrency(c.monthlyCapCents)}` : "Por tabela"}</strong>
                    {c.kind === "paciente" && c.status !== "rascunho" && <span>recebido {formatCurrency(c.paidCents)}</span>}
                  </span>
                  <span className={`badge ${c.expired ? "badge-warn" : STATUS_BADGE[c.status]}`}>{c.expired ? "Vencido" : STATUS_LABEL[c.status]}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <Paginacao pagina={pagCt.pagina} paginas={pagCt.paginas} total={pagCt.total} porPagina={pagCt.porPagina} onPagina={pagCt.setPagina} onPorPagina={pagCt.setPorPagina} rotulo="contratos" />
      </div>

      {open && (
        <div className="at-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setOpen(null)}>
          <div className="at-modal is-wide ct-modal" role="dialog" aria-modal="true" aria-label={title}>
            <header className="at-modal-head">
              <div>
                <h2>{title}</h2>
                {open.c && !open.form && (
                  <p>
                    <span className={`badge ${open.c.expired ? "badge-warn" : STATUS_BADGE[open.c.status]}`}>{open.c.expired ? "Vencido" : STATUS_LABEL[open.c.status]}</span>{" "}
                    {open.c.kind === "paciente" ? "Contrato de paciente" : "Convênio ou empresa"}
                  </p>
                )}
              </div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(null)} aria-label="Fechar">
                <X size={18} />
              </button>
            </header>
            {open.form ? (
              <ContractForm
                initial={open.form}
                services={services}
                onCancel={() => (open.c ? setOpen({ ...open, form: null }) : setOpen(null))}
                onSaved={(c, msg) => {
                  flash("ok", msg);
                  setTab(c.kind);
                  void load();
                  void openContractView(c.id);
                }}
              />
            ) : open.c ? (
              <ContractView
                c={open.c}
                clinic={open.clinic}
                month={month}
                onMonth={(m) => {
                  setMonth(m);
                  if (open.c) void openContractView(open.c.id, m);
                }}
                onEdit={() => open.c && setOpen({ ...open, form: formFrom(open.c) })}
                onChanged={(c, msg) => {
                  flash("ok", msg);
                  void load();
                  if (c) setOpen({ ...open, c, form: null });
                  else setOpen(null);
                }}
              />
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminContratos;
