import { createMidiaRouter, createMidiaStatic, ensureMidiaSchema } from "./midia.mjs";
import { createGestaoRouter } from "./routes-gestao.mjs";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express from "express";
import { createActiveClinicMiddleware, createAuthRouter, createRateLimiter, createRequireAuth, hardenInstallation } from "./auth.mjs";
import { createClinicalRedactor, createFilaRouter } from "./fila.mjs";
import { backfillClinicMembers, getDb, openDatabase } from "./db.mjs";
import { createAdminRouter } from "./routes-admin.mjs";
import { createGrowthAdminRouter, createPublicApiV1Router } from "./routes-growth.mjs";
import { createPublicRouter } from "./routes-public.mjs";
import { createWhatsAppAdminRouter, createWhatsAppWebhookRouter } from "./routes-whatsapp.mjs";
import { createWhatsAppService } from "./whatsapp.mjs";
import { createAiService } from "./ai.mjs";
import { createAtendimentoService } from "./atendimento.mjs";
import { seedDatabase } from "./seed.mjs";
import { isProduction } from "./security.mjs";
import { createPrimeiroAcessoRouter, ensurePrimeiroAcessoSchema } from "./primeiro-acesso.mjs";
import {
  buildAllowedOrigins,
  createAuditMiddleware,
  createCsrfGuard,
  getTrustProxySetting,
  isCorsOriginAllowed,
  isDemoEnabled,
  securityHeaders,
} from "./security.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(PROJECT_ROOT, "public");
const CLINICA_ASSETS_DIR = path.join(PUBLIC_DIR, "clinica");
const DIST_DIR = path.join(PROJECT_ROOT, "dist");

const brotliAsync = promisify(zlib.brotliCompress);
const gzipAsync = promisify(zlib.gzip);
const COMPRESSIBLE_CONTENT_TYPE = /^(?:text\/|application\/(?:json|javascript|xml|wasm)|image\/svg\+xml)/i;
const MIME_BY_EXT = {
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".wasm": "application/wasm",
  ".glb": "model/gltf-binary",
};

export function negotiateEncoding(req) {
  const accept = String(req.headers["accept-encoding"] || "").toLowerCase();
  if (!accept) return null;
  const prefs = { br: null, gzip: null };
  for (const part of accept.split(",")) {
    const [rawName, ...params] = part.trim().split(";").map((s) => s.trim());
    if (rawName !== "br" && rawName !== "gzip") continue;
    let q = 1;
    for (const p of params) {
      const m = p.match(/^q=(\d+(?:\.\d+)?)$/);
      if (m) q = Number(m[1]);
    }
    if (Number.isFinite(q)) prefs[rawName] = Math.max(0, Math.min(1, q));
  }
  const candidates = ["br", "gzip"]
    .map((enc, idx) => ({ enc, q: prefs[enc], order: idx }))
    .filter((c) => c.q !== null && c.q > 0)
    .sort((a, b) => (b.q !== a.q ? b.q - a.q : a.order - b.order));
  return candidates[0]?.enc || null;
}

function appendVary(res, value) {
  const cur = String(res.getHeader("Vary") || "");
  if (!cur) {
    res.setHeader("Vary", value);
  } else if (!cur.toLowerCase().split(",").map((s) => s.trim()).includes(value.toLowerCase())) {
    res.setHeader("Vary", `${cur}, ${value}`);
  }
}

function createResponseCompressionMiddleware() {
  return (req, res, next) => {
    const encoding = negotiateEncoding(req);
    if (!encoding || req.method === "HEAD") return next();
    const origSend = res.send.bind(res);
    res.send = function compressedSend(body) {
      if (res.headersSent || res.statusCode === 204 || res.statusCode === 304 || res.getHeader("Content-Encoding")) {
        return origSend(body);
      }
      const buf = Buffer.isBuffer(body) ? body : typeof body === "string" ? Buffer.from(body) : null;
      if (!buf || buf.length < 512) return origSend(body);
      const ct = String(res.getHeader("Content-Type") || "");
      if (!COMPRESSIBLE_CONTENT_TYPE.test(ct)) return origSend(body);
      const compress = encoding === "br"
        ? brotliAsync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } })
        : gzipAsync(buf, { level: 6 });
      compress
        .then((out) => {
          if (res.headersSent) return;
          appendVary(res, "Accept-Encoding");
          if (out.length < buf.length) {
            res.setHeader("Content-Encoding", encoding);
            res.removeHeader("Content-Length");
            origSend(out);
          } else {
            origSend(buf);
          }
        })
        .catch(() => {
          if (!res.headersSent) origSend(body);
        });
      return res;
    };
    return next();
  };
}

function createPrecompressedStatic(rootDir) {
  return (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    const encoding = negotiateEncoding(req);
    if (!encoding) return next();
    let relPath;
    try {
      relPath = decodeURIComponent(req.path);
    } catch {
      return next();
    }
    if (!relPath || relPath === "/" || relPath === "/index.html" || relPath.includes("\0")) return next();
    const ext = path.extname(relPath).toLowerCase();
    const contentType = MIME_BY_EXT[ext];
    if (!contentType) return next();
    const resolved = path.resolve(rootDir, `.${relPath}`);
    if (!resolved.startsWith(rootDir + path.sep)) return next();
    const extSuffix = encoding === "br" ? "br" : "gz";
    const compressedPath = `${resolved}.${extSuffix}`;
    if (!fs.existsSync(compressedPath)) return next();
    appendVary(res, "Accept-Encoding");
    const relCompressed = `${relPath.replace(/^\/+/, "")}.${extSuffix}`;
    const isHashedAsset = relPath.startsWith("/assets/");
    return res.sendFile(relCompressed, {
      root: rootDir,
      headers: {
        "Content-Type": contentType,
        "Content-Encoding": encoding,
        "Cache-Control": isHashedAsset ? "public, max-age=31536000, immutable" : "public, max-age=3600",
      },
    });
  };
}

export function createApp({
  db: providedDb = null,
  dbPath = process.env.PULSO_DB_PATH,
  autoSeed = true,
  rateLimiter = createRateLimiter(),
  silent = false,
  whatsappDir = undefined,
  examesDir = process.env.PULSO_EXAMES_DIR || path.join(PROJECT_ROOT, "data", "exames"),
  midiaDir = process.env.PULSO_MIDIA_DIR || path.join(PROJECT_ROOT, "data", "midia"),
  distDir = DIST_DIR,
} = {}) {
  const db = providedDb || (dbPath ? openDatabase(dbPath) : getDb());
  if (autoSeed) {
    // A clinica de exemplo sempre e criada; o login demo (senha publica) so no modo demo.
    seedDatabase(db, { withDemoUser: isDemoEnabled() });
  }
  backfillClinicMembers(db);
  ensurePrimeiroAcessoSchema(db);
  ensureMidiaSchema(db);
  hardenInstallation(db, { log: silent ? {} : console });
  const wa = createWhatsAppService(db, { ...(whatsappDir ? { dataDir: whatsappDir } : {}), log: silent ? {} : console });
  const ai = createAiService(db, wa, { log: silent ? {} : console });
  const team = createAtendimentoService(db, wa, { ai });

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", getTrustProxySetting());

  app.use(securityHeaders);
  app.use(createResponseCompressionMiddleware());

  const extraOrigins = buildAllowedOrigins();
  app.use(
    cors({
      origin(origin, callback) {
        return callback(null, isCorsOriginAllowed(origin, extraOrigins));
      },
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", "X-Clinic-Id", "X-API-Key"],
    }),
  );

  // Resultado de exame vem com o arquivo (ate 8 MB) dentro do JSON: limite proprio so nesta rota.
  app.use("/api/admin/exames", express.json({ limit: "12mb" }));
  app.use("/api/admin/anexos", express.json({ limit: "12mb" }));
  app.use("/api/admin/midia", express.json({ limit: "8mb" }));

  // So JSON: sem parser de formulario, um <form> de outro site nao consegue postar na API.
  app.use(
    express.json({
      limit: "2mb",
      // Corpo cru do webhook do WhatsApp: a assinatura da Meta e conferida sobre ele.
      verify: (req, _res, buf) => {
        if (req.originalUrl.startsWith("/api/public/whatsapp/")) req.rawBody = buf;
      },
    }),
  );

  const csrfGuard = createCsrfGuard(extraOrigins);
  app.use("/api/auth", csrfGuard);
  app.use("/api/admin", csrfGuard);
  app.use("/api/admin", createAuditMiddleware(db));

  // Healthcheck
  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, service: "pulso", time: new Date().toISOString() });
  });

  // Rotas de autenticacao e rotas publicas
  app.use("/api/auth", createAuthRouter(db, { rateLimiter }));
  app.use("/api/public/whatsapp", createWhatsAppWebhookRouter(db, wa));
  app.use("/api/public", createPublicRouter(db));
  app.use("/api/admin", createClinicalRedactor());
  app.use(
    "/api/admin",
    createFilaRouter(db, { requireAuth: createRequireAuth(db), activeClinic: createActiveClinicMiddleware(db), examesDir, ai }),
  );
  app.use("/api/admin/primeiro-acesso", createPrimeiroAcessoRouter(db));
  app.use("/api/admin/whatsapp", createWhatsAppAdminRouter(db, wa, ai, team));
  app.use("/api/admin", createAdminRouter(db));
  app.use("/api/admin", createGrowthAdminRouter(db));
  app.use("/api/admin", createGestaoRouter(db));
  app.use("/api/admin/midia", createMidiaRouter(db, { midiaDir }));
  app.use("/api/v1", createPublicApiV1Router(db));

  // 404 explicito para qualquer rota /api nao encontrada
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Endpoint nao encontrado.", code: "NOT_FOUND" });
  });

  // Fotos que a clínica sobe (logo, site, equipe): só imagem, servidas sem rodar nada.
  app.use("/midia", createMidiaStatic(midiaDir));

  // Arquivos estaticos de /clinica e favicon
  if (fs.existsSync(CLINICA_ASSETS_DIR)) {
    app.use(
      "/clinica",
      express.static(CLINICA_ASSETS_DIR, {
        maxAge: "7d",
        etag: true,
      }),
    );
  }
  const faviconPath = path.join(PUBLIC_DIR, "favicon.svg");
  if (fs.existsSync(faviconPath)) {
    app.get("/favicon.svg", (_req, res) => {
      res.type("image/svg+xml").sendFile("favicon.svg", { root: PUBLIC_DIR });
    });
  }

  // Build estatico do frontend (/dist) + SPA fallback
  if (fs.existsSync(distDir)) {
    app.use(createPrecompressedStatic(distDir));
    const distAssetsDir = path.join(distDir, "assets") + path.sep;
    app.use(
      express.static(distDir, {
        maxAge: "1h",
        index: false,
        setHeaders(res, filePath) {
          if (filePath.startsWith(distAssetsDir)) {
            res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          }
        },
      }),
    );
    const indexHtml = path.join(distDir, "index.html");
    if (fs.existsSync(indexHtml)) {
      // Página pública da clínica: o título e a prévia do link já saem com o nome da clínica
      // (não "Pulso"). O painel (/admin) continua com o nome do sistema.
      // Relê o index.html quando o build muda (sem reiniciar o servidor).
      let htmlCache = { mtime: 0, text: "" };
      const lerHtml = () => {
        const mtime = fs.statSync(indexHtml).mtimeMs;
        if (mtime !== htmlCache.mtime) htmlCache = { mtime, text: fs.readFileSync(indexHtml, "utf8") };
        return htmlCache.text;
      };
      const esc = (t) => String(t || "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
      app.get(/^\/(?!api\/).*/, (req, res) => {
        // Barras duplicadas, /api* fora do roteador, dotfiles e caminhos com extensão são 404, nunca index.html.
        if (req.path.startsWith("//") || /^\/+api(?:\/|;|$)/i.test(req.path) || /(^|\/)\./.test(req.path) || path.posix.extname(req.path) !== "") {
          return res.status(404).type("text/plain").send("Nao encontrado.");
        }
        res.set("Cache-Control", "no-cache");
        const m = req.path.match(/^\/(?:c\/([^/]+)\/?)?$/);
        if (!m) return res.type("html").send(lerHtml());
        let slug = "";
        if (m[1]) {
          try {
            slug = decodeURIComponent(m[1]);
          } catch {
            return res.status(400).type("text/plain").send("Caminho invalido.");
          }
        }
        const clinic = slug
          ? db.prepare("SELECT name, city, state, tagline, specialty, logo_url FROM clinics WHERE slug = ?").get(slug)
          : db.prepare("SELECT name, city, state, tagline, specialty, logo_url FROM clinics ORDER BY is_demo DESC, created_at ASC LIMIT 1").get();
        if (!clinic) return res.type("html").send(lerHtml());
        const lugar = [clinic.city, clinic.state].filter(Boolean).join("/");
        const titulo = esc(lugar ? `${clinic.name} · ${lugar}` : clinic.name);
        const desc = esc(clinic.tagline || clinic.specialty || `Agende sua consulta na ${clinic.name}.`);
        const html = lerHtml()
          .replace(/<title>[^<]*<\/title>/, `<title>${titulo}</title>\n    <meta property="og:title" content="${titulo}" />\n    <meta property="og:description" content="${desc}" />`)
          .replace(/<meta name="description" content="[^"]*" \/>/, `<meta name="description" content="${desc}" />`)
          .replace(/<link rel="icon"[^>]*\/>/, (tag) => (/^\/midia\/[\w-]+\/img_[\w-]+\.(png|jpg|webp)$/.test(clinic.logo_url || "") ? `<link rel="icon" href="${esc(clinic.logo_url)}" />` : tag));
        return res.type("html").send(html);
      });
    }
  } else {
    app.get("/", (_req, res) => {
      res.status(200).type("text/html; charset=utf-8").send(`<!doctype html>
<html lang="pt-BR">
<head><meta charset="utf-8"><title>Pulso API</title></head>
<body style="font-family:system-ui,sans-serif;max-width:600px;margin:48px auto;padding:0 20px;color:#111318;">
  <h1>Pulso · Servidor ativo</h1>
  <p>A API esta rodando na porta 4320. Compile a interface com <code>npm run build</code> ou rode <code>npm run dev</code>.</p>
  <p><a href="/api/health">/api/health</a></p>
</body>
</html>`);
    });
  }

  // Tratamento global de erros
  app.use((err, req, res, _next) => {
    if (err && err.type === "entity.parse.failed") {
      return res.status(400).json({
        error: "JSON invalido no corpo da requisicao.",
        code: "INVALID_JSON",
      });
    }
    if (err?.message === "DUPLICATE_PATIENT_CPF") {
      return res.status(409).json({
        error: "Já existe um cadastro com este documento na clínica.",
        code: "DUPLICATE_PATIENT_IDENTIFIER",
      });
    }
    const status = Number(err?.status || err?.statusCode) || 500;
    const isProd = process.env.NODE_ENV === "production";
    if (req.path.startsWith("/api/")) {
      return res.status(status).json({
        error: status >= 500 && isProd ? "Erro interno no servidor." : String(err?.message || "Erro interno."),
        code: err?.code || "INTERNAL_ERROR",
      });
    }
    return res.status(status).type("text/plain").send("Erro interno no servidor.");
  });

  return { app, db, wa, ai, team };
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const port = Number(process.env.PORT || 4320);
  const host = process.env.HOST || "127.0.0.1";
  const { app, wa } = createApp();
  app.listen(port, host, () => {
    console.log(`Pulso rodando em http://${host}:${port}`);
    // Avisos de configuração que mais pesam numa instalação de verdade.
    if (isProduction() && !String(process.env.PULSO_TRUST_PROXY || "").trim()) {
      console.warn("[pulso] Atenção: produção sem PULSO_TRUST_PROXY. Atrás de Traefik/Caddy/Dokploy, defina (ex.: PULSO_TRUST_PROXY=1) para o limite de login, a auditoria e o cookie Secure usarem o IP real.");
    }
    if (!isProduction() && host !== "127.0.0.1" && host !== "localhost") {
      console.warn("[pulso] Atenção: aberto na rede sem NODE_ENV=production. Para uso real, rode com NODE_ENV=production.");
    }
    wa.resumeSavedSessions().catch(() => {});
  });
}
