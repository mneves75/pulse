import { defineConfig, devices } from "@playwright/test";

// E2E no Chrome real contra o servidor de verdade em modo demo, com banco e arquivos
// próprios em .e2e-data (apagado a cada execução).
const PORT = Number(process.env.E2E_PORT || 4399);
const DATA = ".e2e-data";

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    locale: "pt-BR",
    timezoneId: "America/Sao_Paulo",
  },
  projects: [
    { name: "setup", testMatch: /login\.setup\.ts/, use: { channel: process.env.CI ? undefined : "chrome" } },
    { name: "desktop", dependencies: ["setup"], use: { ...devices["Desktop Chrome"], channel: process.env.CI ? undefined : "chrome", viewport: { width: 1440, height: 900 }, storageState: `${DATA}/sessao.json` } },
    { name: "mobile", dependencies: ["setup"], use: { ...devices["Pixel 7"], channel: process.env.CI ? undefined : "chrome", storageState: `${DATA}/sessao.json` } },
  ],
  webServer: {
    command: `rm -rf ${DATA} && mkdir -p ${DATA} && node server/index.mjs --demo`,
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      PORT: String(PORT),
      PULSO_DB_PATH: `${DATA}/pulso.sqlite`,
      PULSO_WHATSAPP_DIR: `${DATA}/whatsapp`,
      PULSO_EXAMES_DIR: `${DATA}/exames`,
      PULSO_MIDIA_DIR: `${DATA}/midia`,
      PULSO_SECRET_KEY_FILE: `${DATA}/.secret.key`,
      PULSO_PUBLIC_RATE_MAX: "500",
    },
  },
});
