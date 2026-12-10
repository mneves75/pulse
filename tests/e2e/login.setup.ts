import { expect, test as setup } from "@playwright/test";

// Um único login demo para toda a suíte: o servidor limita tentativas de login por IP.
setup("login demo", async ({ page }) => {
  const login = page.waitForResponse((r) => r.url().includes("/api/auth/demo-login") && r.ok());
  await page.goto("/admin?demo");
  await login;
  await expect(page.getByRole("heading", { level: 1, name: /Raio-X/ })).toBeVisible();
  await page.context().storageState({ path: ".e2e-data/sessao.json" });
});
