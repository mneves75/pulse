/**
 * Contrato A4 no modelo do ZapFlow OS: "Contrato de Prestação de Serviços",
 * tema Jurídico Clássico (papel marfim, serifada), com faixa de título, quadro das partes,
 * cláusulas numeradas e assinatura dupla. Aqui com as cláusulas de clínica.
 */
import type { ContractDetail } from "./api";
import { escapeHtml, openHtmlPrintWindow } from "./a4-print";

type ClinicInfo = { name: string; address?: string; city?: string; state?: string; phone?: string; email?: string } | null;

const THEME = {
  font: "Georgia, 'Times New Roman', serif",
  pageBg: "#fcfbf8",
  text: "#1c1917",
  accent: "#334155",
  headerBg: "#f4f1ea",
  headerBorder: "#1c1917",
  cardBg: "#f7f5ef",
  cardBorder: "#d6d3cd",
};

const money = (cents: number) => (Number(cents || 0) / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const dateBr = (d?: string | null) => (d ? d.slice(0, 10).split("-").reverse().join("/") : "—");
const e = escapeHtml;

const METHOD_LABEL: Record<string, string> = {
  pix: "Pix",
  cartao_credito: "cartão de crédito",
  cartao_debito: "cartão de débito",
  boleto: "boleto",
  dinheiro: "dinheiro",
  transferencia: "transferência bancária",
};

const CLIENT_LABEL: Record<string, string> = { convenio: "Convênio", empresa: "Empresa" };

function itemsTable(c: ContractDetail): string {
  const isPatient = c.kind === "paciente";
  const rows = c.items
    .map(
      (i) => `<tr>
        <td>${e(i.name)}</td>
        ${isPatient ? `<td class="r">${i.qty}</td>` : ""}
        <td class="r">${money(i.unitCents)}</td>
        ${isPatient ? `<td class="r">${money(i.unitCents * i.qty)}</td>` : ""}
      </tr>`,
    )
    .join("");
  return `<table class="items">
    <thead><tr><th>Serviço</th>${isPatient ? '<th class="r">Sessões</th>' : ""}<th class="r">${isPatient ? "Valor unitário" : "Valor por atendimento"}</th>${isPatient ? '<th class="r">Subtotal</th>' : ""}</tr></thead>
    <tbody>${rows || `<tr><td colspan="4" class="mini">Sem itens.</td></tr>`}</tbody>
  </table>`;
}

function scheduleTable(c: ContractDetail): string {
  if (!c.schedule?.length) return "";
  return `<table class="items">
    <thead><tr><th>Parcela</th><th class="r">Vencimento</th><th class="r">Valor</th></tr></thead>
    <tbody>${c.schedule
      .map((t, i) => `<tr><td>${i + 1}ª</td><td class="r">${dateBr(t.dueDate)}</td><td class="r">${money(t.amountCents)}</td></tr>`)
      .join("")}</tbody>
  </table>`;
}

function patientClauses(c: ContractDetail, clinic: string): string {
  const n = c.installments;
  const parcela = n > 1 ? `em ${n} parcelas mensais, a primeira com vencimento em ${dateBr(c.firstDueDate)}` : `em parcela única com vencimento em ${dateBr(c.firstDueDate)}`;
  const sessoes = c.items.reduce((s, i) => s + i.qty, 0);
  return `
    <h3>Cláusula 1ª — Do Objeto</h3>
    <p>O presente instrumento tem por objeto a prestação, pela CONTRATADA ao CONTRATANTE, dos serviços de saúde abaixo descritos, referentes a <strong>${e(c.title)}</strong>${sessoes ? `, totalizando <strong>${sessoes} sessão(ões)</strong>` : ""}:</p>
    ${itemsTable(c)}
    <h3>Cláusula 2ª — Do Valor e da Forma de Pagamento</h3>
    <p>Pelos serviços contratados, o CONTRATANTE pagará à CONTRATADA o valor total de <strong>${money(c.totalCents)}</strong>, por ${e(METHOD_LABEL[c.method] || c.method)}, ${parcela}.</p>
    ${scheduleTable(c)}
    <p>O atraso no pagamento de qualquer parcela autoriza a CONTRATADA a suspender o agendamento de novas sessões até a regularização.</p>
    <h3>Cláusula 3ª — Do Agendamento, Faltas e Remarcações</h3>
    <p>As sessões serão agendadas conforme a disponibilidade da agenda da CONTRATADA. Remarcações devem ser solicitadas com antecedência mínima de 12 (doze) horas. A falta sem aviso prévio será considerada sessão realizada, para fins de contagem do pacote.</p>
    <h3>Cláusula 4ª — Da Vigência</h3>
    <p>Este contrato vigora de <strong>${dateBr(c.startsOn)}</strong> ${c.endsOn ? `até <strong>${dateBr(c.endsOn)}</strong>` : "até a realização de todas as sessões contratadas"}. Sessões não realizadas dentro da vigência por motivo do CONTRATANTE não geram direito a reembolso, salvo acordo por escrito entre as partes.</p>
    <h3>Cláusula 5ª — Da Responsabilidade Técnica</h3>
    <p>A CONTRATADA compromete-se a prestar os serviços com zelo e técnica, por profissionais habilitados nos respectivos conselhos. O CONTRATANTE declara ter recebido as orientações sobre o tratamento e compromete-se a informar alterações no seu estado de saúde, alergias e medicamentos em uso.</p>
    <h3>Cláusula 6ª — Da Confidencialidade e Proteção de Dados</h3>
    <p>Os dados pessoais e de saúde do CONTRATANTE serão tratados exclusivamente para a prestação dos serviços, guarda do prontuário e obrigações legais, com sigilo profissional e em observância à Lei Geral de Proteção de Dados (Lei nº 13.709/2018).</p>
    <h3>Cláusula 7ª — Da Rescisão e do Foro</h3>
    <p>Qualquer das partes pode rescindir este contrato mediante aviso por escrito. Em caso de rescisão pelo CONTRATANTE, serão devidas as sessões já realizadas, calculadas pelo valor unitário. Fica eleito o foro da comarca da sede da ${e(clinic)} para dirimir eventuais controvérsias.</p>`;
}

function convenioClauses(c: ContractDetail, clinic: string): string {
  const tipo = CLIENT_LABEL[c.clientType] || "Contratante";
  return `
    <h3>Cláusula 1ª — Do Objeto</h3>
    <p>O presente instrumento tem por objeto a prestação, pela CONTRATADA, de serviços de saúde aos beneficiários indicados pelo CONTRATANTE (${e(tipo.toLowerCase())}), referentes a <strong>${e(c.title)}</strong>, conforme a tabela de preços abaixo:</p>
    ${itemsTable(c)}
    <h3>Cláusula 2ª — Do Encaminhamento e do Atendimento</h3>
    <p>Os beneficiários serão atendidos mediante agendamento, conforme a disponibilidade da agenda da CONTRATADA. Cada atendimento será registrado em nome do CONTRATANTE e comporá a produção do mês.</p>
    <h3>Cláusula 3ª — Do Faturamento e do Pagamento</h3>
    <p>A CONTRATADA apresentará, ao fim de cada mês, a relação dos atendimentos realizados e o valor correspondente pela tabela acima${c.monthlyCapCents ? `, limitado ao teto mensal de <strong>${money(c.monthlyCapCents)}</strong>` : ""}. O CONTRATANTE efetuará o pagamento até o dia <strong>${c.billingDay}</strong> do mês seguinte, por transferência bancária ou Pix.</p>
    <h3>Cláusula 4ª — Da Vigência e do Reajuste</h3>
    <p>Este contrato vigora de <strong>${dateBr(c.startsOn)}</strong> ${c.endsOn ? `até <strong>${dateBr(c.endsOn)}</strong>` : "por prazo indeterminado"}, podendo ser prorrogado por termo aditivo. Os valores da tabela poderão ser reajustados anualmente, mediante comum acordo.</p>
    <h3>Cláusula 5ª — Da Responsabilidade Técnica</h3>
    <p>A CONTRATADA responde pela qualidade técnica dos serviços, prestados por profissionais habilitados, e manterá o prontuário de cada beneficiário pelo prazo legal.</p>
    <h3>Cláusula 6ª — Da Confidencialidade e Proteção de Dados</h3>
    <p>As partes tratarão os dados pessoais e de saúde dos beneficiários apenas para a execução deste contrato, com sigilo profissional e em observância à Lei Geral de Proteção de Dados (Lei nº 13.709/2018). Relatórios de faturamento conterão apenas os dados necessários à conferência.</p>
    <h3>Cláusula 7ª — Da Rescisão e do Foro</h3>
    <p>Qualquer das partes pode rescindir este contrato mediante aviso prévio escrito de 30 (trinta) dias, sendo devidos os atendimentos já realizados. Fica eleito o foro da comarca da sede da ${e(clinic)} para dirimir eventuais controvérsias.</p>`;
}

export function buildContractHtml(c: ContractDetail, clinic: ClinicInfo): string {
  const clinicName = clinic?.name || "Clínica";
  const clinicAddr = [clinic?.address, clinic?.city && `${clinic.city}${clinic.state ? `/${clinic.state}` : ""}`].filter(Boolean).join(", ");
  const isPatient = c.kind === "paciente";
  const contratante = isPatient ? c.patient?.name || c.patientName || "Paciente" : c.clientName;
  const valor = isPatient ? money(c.totalCents) : c.monthlyCapCents ? `Teto ${money(c.monthlyCapCents)}/mês` : "Conforme tabela";
  const emitido = new Date().toLocaleDateString("pt-BR");

  const contratanteTxt = isPatient
    ? `<strong>CONTRATANTE:</strong> ${e(contratante)}${c.patient?.cpf ? `, inscrito(a) no CPF sob o nº ${e(c.patient.cpf)}` : ""}${c.patient?.phone ? `, telefone ${e(c.patient.phone)}` : ""}${c.patient?.email ? `, e-mail ${e(c.patient.email)}` : ""}.`
    : `<strong>CONTRATANTE:</strong> ${e(contratante)} (${e(CLIENT_LABEL[c.clientType] || "")})${c.clientDoc ? `, inscrito(a) no CNPJ/CPF sob o nº ${e(c.clientDoc)}` : ""}${c.clientContact ? `, neste ato representado(a) por ${e(c.clientContact)}` : ""}${c.clientEmail ? `, e-mail ${e(c.clientEmail)}` : ""}${c.clientPhone ? `, telefone ${e(c.clientPhone)}` : ""}.`;

  const extra = c.terms.trim()
    ? `<h3>Cláusula 8ª — Disposições Adicionais</h3>${c.terms
        .trim()
        .split(/\n\s*\n/)
        .map((b) => `<p>${b.split("\n").map(e).join("<br/>")}</p>`)
        .join("")}`
    : "";

  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>${e(`Contrato ${c.number} · ${contratante}`)}</title>
  <style>
    @page { size: A4; margin: 22mm 22mm 24mm; }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: #e2e8f0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .sheet {
      width: 210mm; min-height: 297mm; margin: 24px auto; padding: 26mm 22mm 28mm;
      background: ${THEME.pageBg}; color: ${THEME.text}; font-family: ${THEME.font};
      font-size: 10.5pt; line-height: 1.52; box-shadow: 0 8px 32px rgba(15, 23, 42, 0.16); position: relative;
    }
    .head { position: absolute; top: 10mm; left: 22mm; right: 22mm; display: flex; justify-content: space-between; align-items: center;
      border-bottom: 1px solid #cbd5e1; padding-bottom: 6px; font-size: 8.5pt; color: #475569; }
    .head strong { color: ${THEME.text}; }
    .foot { position: absolute; bottom: 10mm; left: 22mm; right: 22mm; display: flex; justify-content: space-between;
      border-top: 1px solid #cbd5e1; padding-top: 6px; font-size: 8pt; color: #64748b; }
    .a4-banner { background: ${THEME.headerBg}; color: ${THEME.text}; border-bottom: 3px solid ${THEME.headerBorder}; padding: 18px 22px; border-radius: 10px; margin-bottom: 18px; }
    .a4-banner-sub { opacity: 0.78; font-size: 8.5pt; letter-spacing: 0.08em; text-transform: uppercase; }
    .a4-banner-title { font-size: 16pt; font-weight: 800; margin: 4px 0 0; letter-spacing: -0.02em; }
    .a4-meta-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin: 0 0 18px; }
    .a4-meta-card { background: ${THEME.cardBg}; border: 1px solid ${THEME.cardBorder}; border-radius: 8px; padding: 10px 12px; }
    .a4-meta-card span { display: block; font-size: 7.5pt; text-transform: uppercase; letter-spacing: 0.08em; opacity: 0.65; font-weight: 700; }
    .a4-meta-card strong { display: block; font-size: 10.5pt; margin-top: 3px; }
    .a4-callout { background: ${THEME.cardBg}; border: 1px solid ${THEME.cardBorder}; border-left: 3px solid ${THEME.accent}; border-radius: 0 8px 8px 0; padding: 12px 14px; margin: 12px 0; }
    .a4-callout p { margin: 0 0 6px; }
    .a4-callout p:last-child { margin: 0; }
    h3 { font-size: 11pt; font-weight: 800; border-left: 3px solid ${THEME.accent}; padding-left: 10px; margin: 16px 0 8px; text-transform: uppercase; letter-spacing: 0.04em; page-break-after: avoid; }
    p { margin: 0 0 10px; text-align: justify; }
    table.items { width: 100%; border-collapse: collapse; margin: 6px 0 12px; font-size: 9.5pt; page-break-inside: avoid; }
    table.items th { text-align: left; background: ${THEME.headerBg}; padding: 6px 8px; border-bottom: 1px solid ${THEME.cardBorder}; font-size: 8.5pt; text-transform: uppercase; letter-spacing: 0.04em; }
    table.items td { padding: 6px 8px; border-bottom: 1px solid ${THEME.cardBorder}; }
    .r { text-align: right; }
    .mini { font-size: 8pt; color: #64748b; }
    .sign { margin-top: 34px; display: grid; grid-template-columns: 1fr 1fr; gap: 32px; page-break-inside: avoid; }
    .sign div { text-align: center; }
    .sign strong { display: block; border-top: 1px solid #334155; padding-top: 6px; font-size: 9.5pt; }
    .sign span { font-size: 8.5pt; color: #64748b; }
    .place { margin-top: 22px; text-align: right; }
    @media print {
      html, body { background: ${THEME.pageBg}; }
      .sheet { margin: 0; box-shadow: none; width: auto; min-height: 0; padding: 0; }
      .head, .foot { display: none; }
    }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="head"><strong>${e(clinicName)}</strong><span>INSTRUMENTO PARTICULAR DE CONTRATO · ${e(c.number)}</span></div>
    <div class="a4-banner">
      <div class="a4-banner-sub">Instrumento particular de prestação de serviços de saúde</div>
      <div class="a4-banner-title">${e(c.title)}</div>
    </div>
    <div class="a4-meta-grid">
      <div class="a4-meta-card"><span>Contratante</span><strong>${e(contratante)}</strong></div>
      <div class="a4-meta-card"><span>Contratada</span><strong>${e(clinicName)}</strong></div>
      <div class="a4-meta-card"><span>${isPatient ? "Valor acordado" : "Valor"}</span><strong>${e(valor)}</strong></div>
    </div>
    <div class="a4-callout">
      <p><strong>CONTRATADA:</strong> ${e(clinicName)}${clinicAddr ? `, com sede em ${e(clinicAddr)}` : ""}${clinic?.phone ? `, telefone ${e(clinic.phone)}` : ""}${clinic?.email ? `, e-mail ${e(clinic.email)}` : ""}.</p>
      <p>${contratanteTxt}</p>
    </div>
    <p>As partes acima qualificadas têm, entre si, justo e contratado o presente instrumento, que se regerá pelas cláusulas a seguir.</p>
    ${isPatient ? patientClauses(c, clinicName) : convenioClauses(c, clinicName)}
    ${extra}
    <p class="place">${e(clinic?.city || "")}${clinic?.city ? ", " : ""}____ de ________________ de ______.</p>
    <div class="sign">
      <div><strong>${e(clinicName)}</strong><span>CONTRATADA</span></div>
      <div><strong>${e(contratante)}</strong><span>CONTRATANTE · Data: ____/____/______</span></div>
    </div>
    <div class="foot"><span>${e(clinicName)} · Contrato de Prestação de Serviços</span><span>Ref.: ${e(c.number)} · Emitido em ${emitido}</span></div>
  </div>
</body>
</html>`;
}

export function openContract(c: ContractDetail, clinic: ClinicInfo): boolean {
  return openHtmlPrintWindow(buildContractHtml(c, clinic));
}
