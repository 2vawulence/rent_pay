/**
 * RENT PAY — Serveur Privé (Magic Link + Anti-Indexation + Récepteur Webhooks Jèko)
 * Démarrage : node server.js
 * Accès autorisé uniquement via : http://localhost:3000/?token=<ACCESS_TOKEN>
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT_DIR = __dirname;
const PORT = Number(process.env.PORT) || 3000;
const WEBHOOK_LOG_FILE = path.join(ROOT_DIR, 'jeko-webhooks.json');
const AUTH_COOKIE_NAME = 'rentpay_auth';
const COOKIE_MAX_AGE_SECONDS = 7 * 24 * 60 * 60; // 7 jours (604800s)

// Chargement du fichier .env s'il existe
const envPath = path.join(ROOT_DIR, '.env');
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx > 0) {
      const key = trimmed.slice(0, eqIdx).trim();
      const val = trimmed.slice(eqIdx + 1).trim().replace(/^['"]|['"]$/g, '');
      if (!process.env[key]) process.env[key] = val;
    }
  }
}

const ACCESS_TOKEN = process.env.ACCESS_TOKEN || '';
const JEKO_WEBHOOK_SECRET = process.env.JEKO_WEBHOOK_SECRET || '';

const ALLOWED_FILES = new Map([
  ['/',             { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/index.html',   { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/style.css',    { file: 'style.css',  type: 'text/css; charset=utf-8' }],
  ['/app.js',       { file: 'app.js',     type: 'application/javascript; charset=utf-8' }],
  ['/DESIGN.md',    { file: 'DESIGN.md',  type: 'text/markdown; charset=utf-8' }],
  ['/README.md',    { file: 'README.md',  type: 'text/markdown; charset=utf-8' }],
]);

const FORBIDDEN_HTML = `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex, nofollow" />
  <title>403 Forbidden — Accès refusé</title>
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #f2f7fc;
      color: #081c33;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      margin: 0;
      padding: 24px;
    }
    .box {
      background: #ffffff;
      border: 1px solid #cfe2f5;
      border-radius: 16px;
      padding: 32px;
      max-width: 440px;
      width: 100%;
      text-align: center;
    }
    .code {
      display: inline-block;
      font-size: 0.75rem;
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: #be123c;
      background: rgba(190, 18, 60, 0.09);
      border: 1px solid rgba(190, 18, 60, 0.25);
      padding: 4px 10px;
      border-radius: 6px;
      margin-bottom: 12px;
    }
    h1 {
      font-size: 1.35rem;
      font-weight: 500;
      margin: 0 0 8px;
      letter-spacing: -0.02em;
    }
    p {
      font-size: 0.88rem;
      color: #567699;
      line-height: 1.5;
      margin: 0;
    }
  </style>
</head>
<body>
  <div class="box">
    <span class="code">403 Forbidden</span>
    <h1>Accès refusé</h1>
    <p>Cette application est strictement privée. Un lien d'accès valide est requis pour consulter cette page.</p>
  </div>
</body>
</html>`;

function safeEqual(aStr, bStr) {
  if (!aStr || !bStr) return false;
  const a = Buffer.from(String(aStr), 'utf8');
  const b = Buffer.from(String(bStr), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  cookieHeader.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      try {
        out[k] = decodeURIComponent(v);
      } catch (_) {
        out[k] = v;
      }
    }
  });
  return out;
}

function loadWebhookEvents() {
  try {
    if (fs.existsSync(WEBHOOK_LOG_FILE)) {
      return JSON.parse(fs.readFileSync(WEBHOOK_LOG_FILE, 'utf8'));
    }
  } catch (_) {}
  return [];
}

function saveWebhookEvents(events) {
  try {
    fs.writeFileSync(WEBHOOK_LOG_FILE, JSON.stringify(events.slice(0, 100), null, 2), 'utf8');
  } catch (_) {}
}

function verifyJekoSignature(rawBodyBuffer, signatureHeader, secret) {
  if (!secret) return { verified: false, mode: 'no-secret-configured' };
  if (!signatureHeader) return { verified: false, mode: 'missing-header' };
  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(rawBodyBuffer)
    .digest('hex');
  const cleanSig = String(signatureHeader).trim().replace(/^sha256=/i, '');
  const a = Buffer.from(expectedHex, 'utf8');
  const b = Buffer.from(cleanSig, 'utf8');
  if (a.length !== b.length) return { verified: false, mode: 'mismatch' };
  const match = crypto.timingSafeEqual(a, b);
  return { verified: match, mode: match ? 'hmac-sha256-verified' : 'mismatch' };
}

function baseHeaders(extra = {}) {
  return {
    'X-Robots-Tag': 'noindex, nofollow',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    ...extra
  };
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, baseHeaders({
    'Content-Type': 'application/json; charset=utf-8',
    ...extraHeaders
  }));
  res.end(body);
}

function sendForbidden(res) {
  res.writeHead(403, baseHeaders({
    'Content-Type': 'text/html; charset=utf-8'
  }));
  res.end(FORBIDDEN_HTML);
}

function handleRequest(req, res) {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;

  // 1. Fichier robots.txt public (Méthode 1 : Blocage d'indexation)
  if (pathname === '/robots.txt' && req.method === 'GET') {
    res.writeHead(200, baseHeaders({
      'Content-Type': 'text/plain; charset=utf-8'
    }));
    res.end('User-agent: *\nDisallow: /\n');
    return;
  }

  // 2. Endpoint Webhook Jèko (/webhooks/jeko — authentifié par HMAC-SHA256)
  if (pathname === '/webhooks/jeko' && req.method === 'POST') {
    const chunks = [];
    let totalBytes = 0;
    const MAX_BYTES = 64 * 1024;

    req.on('data', chunk => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BYTES) {
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const rawBody = Buffer.concat(chunks);
      const sigHeader = req.headers['jeko-signature'] || '';
      const eventHeader = req.headers['jeko-event'] || 'JEKO_WEBHOOK';
      const sigCheck = verifyJekoSignature(rawBody, sigHeader, JEKO_WEBHOOK_SECRET);

      if (JEKO_WEBHOOK_SECRET && !sigCheck.verified) {
        return sendJson(res, 401, { error: 'Invalid Jeko-Signature' });
      }

      let parsed = {};
      try {
        parsed = JSON.parse(rawBody.toString('utf8') || '{}');
      } catch (_) {
        parsed = { raw: rawBody.toString('utf8') };
      }

      const events = loadWebhookEvents();
      const entry = {
        id: 'WH-' + Date.now(),
        receivedAt: new Date().toISOString(),
        event: eventHeader,
        signatureVerification: sigCheck.mode,
        status: parsed.status || parsed?.data?.status || 'received',
        payload: parsed
      };
      events.unshift(entry);
      saveWebhookEvents(events);

      return sendJson(res, 200, { received: true, id: entry.id });
    });
    return;
  }

  // 3. Middleware Magic Link / Token Secret (Méthode 2)
  if (!ACCESS_TOKEN) {
    return sendForbidden(res);
  }

  const queryToken = parsedUrl.searchParams.get('token');
  const cookies = parseCookies(req.headers.cookie || '');
  const cookieToken = cookies[AUTH_COOKIE_NAME];

  const isQueryValid = queryToken ? safeEqual(queryToken, ACCESS_TOKEN) : false;
  const isCookieValid = cookieToken ? safeEqual(cookieToken, ACCESS_TOKEN) : false;

  if (!isQueryValid && !isCookieValid) {
    return sendForbidden(res);
  }

  const extraHeaders = {};
  if (isQueryValid) {
    const isHttps = req.headers['x-forwarded-proto'] === 'https' || req.socket?.encrypted;
    const cookieParts = [
      `${AUTH_COOKIE_NAME}=${encodeURIComponent(ACCESS_TOKEN)}`,
      'Path=/',
      `Max-Age=${COOKIE_MAX_AGE_SECONDS}`,
      'HttpOnly',
      'SameSite=Strict'
    ];
    if (isHttps) cookieParts.push('Secure');
    extraHeaders['Set-Cookie'] = cookieParts.join('; ');
  }

  // 4. API interne : liste des webhooks Jèko reçus
  if (pathname === '/api/jeko/webhooks' && req.method === 'GET') {
    return sendJson(res, 200, {
      merchant: 'Ahyi Rent',
      hmacConfigured: Boolean(JEKO_WEBHOOK_SECRET),
      events: loadWebhookEvents()
    }, extraHeaders);
  }

  // 5. Fichiers de l'application Rent Pay
  if (req.method === 'GET' && ALLOWED_FILES.has(pathname)) {
    const entry = ALLOWED_FILES.get(pathname);
    const fullPath = path.join(ROOT_DIR, entry.file);
    try {
      const content = fs.readFileSync(fullPath);
      res.writeHead(200, baseHeaders({
        'Content-Type': entry.type,
        ...extraHeaders
      }));
      res.end(content);
    } catch (_) {
      sendJson(res, 404, { error: 'File not found' }, extraHeaders);
    }
    return;
  }

  sendJson(res, 404, { error: 'Not found' }, extraHeaders);
}

const server = http.createServer(handleRequest);

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`============================================================`);
    console.log(`  RENT PAY (Ahyi Rent) — Serveur Privé Actif`);
    console.log(`  URL Magic Link : http://localhost:${PORT}/?token=${ACCESS_TOKEN}`);
    console.log(`============================================================`);
  });
}

module.exports = handleRequest;
