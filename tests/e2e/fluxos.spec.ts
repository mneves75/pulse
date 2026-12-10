import { expect, test, type Page } from "@playwright/test";

// Fluxos principais da clínica no Chrome real, contra o servidor em modo demo.
// Cada teste falha se a página lançar erro de JavaScript.

function semErros(page: Page) {
  const erros: string[] = [];
  page.on("pageerror", (e) => erros.push(e.message));
  return erros;
}

// A sessão demo vem do projeto "setup" (login.setup.ts).
async function entrarNoPainel(page: Page, secao = "dashboard") {
  await page.goto(`/admin/${secao}`);
}

test("paciente agenda pelo site: dados em branco são recusados e a reserva gera o Pix", async ({ page }) => {
  const erros = semErros(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Agendar agora" }).first().click();
  await page.getByRole("radio", { name: /Avaliação odontológica/ }).click();
  await page.getByRole("button", { name: "Ver horários livres" }).click();
  const dia = page.getByRole("tab", { name: /livres/ }).last();
  await dia.click();
  const horarios = page.getByRole("button", { name: /^\d{2}:\d{2}$/ });
  if (test.info().project.name === "mobile") {
    await horarios.last().click();
  } else {
    await horarios.first().click();
  }
  await page.getByRole("button", { name: /^Continuar/ }).click();

  const reservar = page.getByRole("button", { name: /^Reservar/ });
  await reservar.click();
  await expect(page.getByText("Informe seu nome completo")).toBeVisible();

  await page.getByRole("textbox", { name: /Nome completo/ }).fill("Paciente E2E " + test.info().project.name);
  await page.getByRole("textbox", { name: /WhatsApp/ }).fill("61988880000");
  await reservar.click();
  await expect(page.getByText(/copia e cola|Pix copia/i).first()).toBeVisible();
  expect(erros).toEqual([]);
});

test("dentista registra evolução com CID odontológico no prontuário", async ({ page }, testInfo) => {
  const erros = semErros(page);
  await entrarNoPainel(page, "pacientes");
  const paciente = testInfo.project.name === "mobile" ? "Mariana Albuquerque" : "Laura Mendes";
  await page.getByRole("button", { name: paciente }).first().click();
  const aba = page.getByRole("tab", { name: /^Prontuário/ });
  await aba.click();
  const antes = Number((await aba.textContent())?.match(/\((\d+)\)/)?.[1] ?? 0);
  await expect(page.getByRole("heading", { name: /Odontograma/ })).toBeVisible();

  await page.getByRole("textbox", { name: /Buscar CID/ }).fill("K02");
  await page.getByText(/K02\.\d/).first().click();
  await page.getByRole("textbox", { name: "Queixa odontológica principal" }).fill("Sensibilidade ao frio no 36");
  await page.getByRole("textbox", { name: "Procedimentos realizados hoje e próximas etapas" }).fill(`Restauração em resina no 36 (${testInfo.project.name})`);
  const saveResp = page.waitForResponse((r) => r.url().includes("/notes") && r.request().method() === "POST" && r.status() === 201);
  await page.getByRole("button", { name: "Registrar evolução" }).click();
  await saveResp;
  await expect(aba).toHaveText(new RegExp(`\\(${antes + 1}\\)`));
  expect(erros).toEqual([]);
});

test("recepção recebe em dinheiro e o troco aparece", async ({ page }) => {
  const erros = semErros(page);
  await entrarNoPainel(page, "atendimentos");
  await expect(page.getByRole("heading", { name: "Atendimentos do dia" })).toBeVisible();
  await page.getByRole("button", { name: /^Receber R\$/ }).last().click();
  await expect(page.getByRole("heading", { name: "Receber pela consulta" })).toBeVisible();
  await page.getByRole("radio", { name: "Dinheiro" }).check();
  const valor = await page.getByRole("textbox", { name: /Valor da consulta/ }).inputValue();
  const centavos = Math.round(Number(valor.replace(/\./g, "").replace(",", ".")) * 100);
  await page.getByRole("textbox", { name: /Paciente entregou/ }).fill(((centavos + 5000) / 100).toFixed(2).replace(".", ","));
  await expect(page.getByText(/Troco/i).first()).toBeVisible();
  await page.getByRole("button", { name: "Confirmar recebimento" }).click();
  await expect(page.getByRole("heading", { name: "Receber pela consulta" })).toBeHidden();
  expect(erros).toEqual([]);
});

for (const [secao, titulo] of [
  ["dashboard", /Raio-X/],
  ["agenda", /Hoje|Agenda/],
  ["pacientes", /Pacientes/],
  ["financeiro", /Financeiro/],
  ["conversas", /Conversas/],
  ["crm", /CRM|Funil/],
  ["recuperacao", /Recupera/i],
  ["contratos", /Contratos/],
  ["servicos", /Serviços/],
  ["relatorios", /Relatórios/],
  ["site", /Site|Estúdio/],
  ["configuracoes", /Configura/],
] as const) {
  test(`painel abre ${secao} sem erro`, async ({ page }) => {
    const erros = semErros(page);
    await entrarNoPainel(page, secao);
    await expect(page.getByRole("heading", { level: 1, name: titulo })).toBeVisible();
    expect(erros).toEqual([]);
  });
}
