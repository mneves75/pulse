#!/usr/bin/env node
// Medidor congelado do hillclimb: carrega cada página no Chrome real com cache desligado e rede
// lenta (perfil "Slow 4G" do Lighthouse: 150 ms RTT, 1,6 Mbps de descida), em celular e desktop,
// e soma bytes trafegados, requisições, FCP, LCP, CLS e tempo até a rede assentar.
//
// Uso: node scripts/perf/measure.mjs [--base http://127.0.0.1:4320] [--runs 3] [--out arquivo.json]
// O servidor precisa estar no ar em modo demo (npm run demo).
import fs from "node:fs";
import { chromium } from "@playwright/test";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, all) => (cur.startsWith("--") ? [...acc, [cur.slice(2), all[i + 1]]] : acc), []),
);
const BASE = args.base || "http://127.0.0.1:4320";
const RUNS = Math.max(1, Number(args.runs) || 3);
const PAGES = (args.pages || "/,/admin/dashboard,/admin/agenda,/admin/atendimentos,/admin/pacientes,/admin/financeiro,/admin/conversas,/admin/crm,/admin/recuperacao,/admin/relatorios,/admin/contratos,/admin/servicos,/admin/site,/admin/configuracoes")
  .split(",")
  .filter(Boolean);
const VIEWPORTS = {
  mobile: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
};
const SLOW_4G = { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 };

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};

const VITALS = `
  window.__vitals = { cls: 0, lcp: 0, fcp: 0, shifts: [] };
  new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) {
    window.__vitals.cls += e.value;
    window.__vitals.shifts.push({ value: +e.value.toFixed(4), t: Math.round(e.startTime),
      nodes: (e.sources || []).map((s) => s.node ? (s.node.id ? '#' + s.node.id : (s.node.className && typeof s.node.className === 'string' ? s.node.nodeName.toLowerCase() + '.' + s.node.className.split(' ')[0] : s.node.nodeName)) : '?') });
  } }).observe({ type: 'layout-shift', buffered: true });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__vitals.lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.name === 'first-contentful-paint') window.__vitals.fcp = e.startTime; }).observe({ type: 'paint', buffered: true });
`;

function kindOf(type, url) {
  if (type === "Script") return "js";
  if (type === "Stylesheet") return "css";
  if (type === "Font") return "font";
  if (type === "Image") return "img";
  if (type === "Document") return "html";
  if (type === "XHR" || type === "Fetch") return "api";
  if (/\.(glb|gltf|bin)(\?|$)/.test(url)) return "model";
  return "other";
}

async function login(browser) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`${BASE}/admin?demo`, { waitUntil: "networkidle" });
  const skip = page.getByRole("button", { name: /Pular para o painel/i });
  if (await skip.count()) await skip.first().click();
  await page.waitForTimeout(500);
  const state = await ctx.storageState();
  await ctx.close();
  return state;
}

async function measureOnce(browser, storageState, vpName, path) {
  const ctx = await browser.newContext({ ...VIEWPORTS[vpName], storageState });
  await ctx.addInitScript(VITALS);
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  await cdp.send("Network.emulateNetworkConditions", SLOW_4G);
  const reqs = new Map();
  let errors = 0;
  cdp.on("Network.responseReceived", (e) => reqs.set(e.requestId, { url: e.response.url, kind: kindOf(e.type, e.response.url), status: e.response.status, bytes: 0 }));
  cdp.on("Network.loadingFinished", (e) => {
    const r = reqs.get(e.requestId);
    if (r) r.bytes = e.encodedDataLength;
  });
  cdp.on("Network.loadingFailed", () => errors++);
  page.on("pageerror", () => errors++);
  const t0 = Date.now();
  await page.goto(`${BASE}${path}`, { waitUntil: "load", timeout: 120000 });
  await page.waitForLoadState("networkidle", { timeout: 120000 }).catch(() => errors++);
  const settledMs = Date.now() - t0;
  await page.waitForTimeout(800);
  const vitals = await page.evaluate(() => window.__vitals);
  const byKind = {};
  let total = 0;
  for (const r of reqs.values()) {
    if (r.status >= 400) errors++;
    byKind[r.kind] = (byKind[r.kind] || 0) + r.bytes;
    total += r.bytes;
  }
  await ctx.close();
  return { total, requests: reqs.size, byKind, settledMs, fcp: vitals.fcp, lcp: vitals.lcp, cls: vitals.cls, shifts: vitals.shifts, errors };
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
const storageState = await login(browser);
const results = [];
for (const vp of Object.keys(VIEWPORTS)) {
  for (const path of PAGES) {
    const runs = [];
    for (let i = 0; i < RUNS; i++) runs.push(await measureOnce(browser, storageState, vp, path));
    const pick = (k) => median(runs.map((r) => r[k]));
    const row = {
      viewport: vp,
      path,
      bytes: pick("total"),
      requests: pick("requests"),
      settledMs: pick("settledMs"),
      fcp: Math.round(pick("fcp")),
      lcp: Math.round(pick("lcp")),
      cls: +pick("cls").toFixed(4),
      errors: Math.max(...runs.map((r) => r.errors)),
      byKind: runs[0].byKind,
      shifts: runs.find((r) => r.cls === pick("cls"))?.shifts || [],
    };
    results.push(row);
    console.log(`${vp.padEnd(7)} ${path.padEnd(24)} ${(row.bytes / 1024).toFixed(0).padStart(6)} KB ${String(row.requests).padStart(3)} req  LCP ${String(row.lcp).padStart(5)} ms  CLS ${row.cls.toFixed(3)}  pronto ${row.settledMs} ms  erros ${row.errors}`);
  }
}
await browser.close();
const sum = (k, vp) => results.filter((r) => r.viewport === vp).reduce((a, r) => a + r[k], 0);
const summary = {};
for (const vp of Object.keys(VIEWPORTS)) {
  summary[vp] = {
    pages: results.filter((r) => r.viewport === vp).length,
    totalKB: Math.round(sum("bytes", vp) / 1024),
    totalRequests: sum("requests", vp),
    sumSettledMs: sum("settledMs", vp),
    maxCls: Math.max(...results.filter((r) => r.viewport === vp).map((r) => r.cls)),
    errors: sum("errors", vp),
  };
}
console.log(JSON.stringify(summary));
if (args.out) fs.writeFileSync(args.out, JSON.stringify({ base: BASE, runs: RUNS, at: new Date().toISOString(), summary, results }, null, 2));
