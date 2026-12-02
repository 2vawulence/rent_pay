/**
 * RENT PAY — Serveur Privé (Connexion Boss + Session 10 min + Anti-Indexation + Webhooks Jèko)
 * Démarrage : node server.js
 * Connexion : http://localhost:3000/login (identifiants configurables dans .env)
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT_DIR = __dirname;
const PORT = Number(process.env.PORT) || 3000;
const WEBHOOK_LOG_FILE = path.join(ROOT_DIR, 'jeko-webhooks.json');
const SESSION_COOKIE_NAME = 'rentpay_session';
const MAGIC_COOKIE_NAME = 'rentpay_auth';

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

const AUTH_USERNAME = (process.env.AUTH_USERNAME || 'boss').trim();
const AUTH_PASSWORD = process.env.AUTH_PASSWORD || '';
const AUTH_PASSWORD_SALT = process.env.AUTH_PASSWORD_SALT || 'rentpay_ahyi_2026_v1';
const AUTH_PASSWORD_HASH = (
  process.env.AUTH_PASSWORD_HASH ||
  '911dd264402384f8b9dc75c3e1c8e237d8b1bfeacc4428e6ed8e526711af4b42'
).toLowerCase();
const SESSION_DURATION_MINUTES = Math.max(1, Number(process.env.SESSION_DURATION_MINUTES) || 10);
const SESSION_MAX_AGE_SECONDS = SESSION_DURATION_MINUTES * 60;
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

const ACCESS_TOKEN = process.env.ACCESS_TOKEN || '';
const JEKO_WEBHOOK_SECRET = process.env.JEKO_WEBHOOK_SECRET || '';

// Limiteur anti-force brute en mémoire (5 tentatives échouées -> blocage 60s)
const loginAttemptsByIp = new Map();
const MAX_ATTEMPTS = 5;
const LOCKOUT_MS = 60 * 1000;

const ALLOWED_FILES = new Map([
  ['/',               { file: 'index.html',     type: 'text/html; charset=utf-8' }],
  ['/index.html',     { file: 'index.html',     type: 'text/html; charset=utf-8' }],
  ['/style.css',      { file: 'style.css',      type: 'text/css; charset=utf-8' }],
  ['/auth-config.js', { file: 'auth-config.js', type: 'application/javascript; charset=utf-8' }],
  ['/auth.js',        { file: 'auth.js',        type: 'application/javascript; charset=utf-8' }],
  ['/app.js',         { file: 'app.js',         type: 'application/javascript; charset=utf-8' }],
  ['/DESIGN.md',      { file: 'DESIGN.md',      type: 'text/markdown; charset=utf-8' }],
  ['/README.md',      { file: 'README.md',      type: 'text/markdown; charset=utf-8' }],
]);

const LOGIN_HTML = `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex, nofollow" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'self';" />
  <title>Connexion — Rent Pay</title>
  <link rel="stylesheet" href="/style.css" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet" />
</head>
<body>
  <section class="login-screen" aria-label="Connexion RentPay">
    <div class="editorial-strip">
      <span class="editorial-dot"></span>
      <span>BUREAU FINANCIER &amp; PATRIMOINE — ACCÈS PRIVÉ</span>
    </div>
    <div class="login-stage">
      <div class="login-card">
        <div class="login-card-banner">
          <div class="brand">
            <div class="brand-logo">RP</div>
            <div>
              <h1 class="brand-title">Rent<span>Pay</span></h1>
              <p class="brand-sub">Gestion locative &amp; Patrimoine</p>
            </div>
          </div>
        </div>
        <div class="login-card-body">
          <form id="srv-login-form" class="login-form" autocomplete="on" novalidate>
            <div class="login-field">
              <label for="srv-username">Nom d'utilisateur</label>
              <input type="text" id="srv-username" name="username" class="input-field" placeholder="Ex : boss" autocomplete="username" required />
            </div>
            <div class="login-field">
              <label for="srv-password">Mot de passe</label>
              <div class="login-pw-wrap">
                <input type="password" id="srv-password" name="password" class="input-field" placeholder="••••••••" autocomplete="current-password" required />
                <button type="button" id="srv-toggle-pw" class="login-pw-toggle" aria-pressed="false">Afficher</button>
              </div>
            </div>
            <div id="srv-login-alert" class="login-alert" role="alert" hidden></div>
            <button type="submit" id="srv-submit-btn" class="btn btn-primary login-submit-btn">🔒 Ouvrir la session</button>
          </form>
          <div class="login-card-footer">
            <span>Fermeture auto : ${SESSION_DURATION_MINUTES}:00</span>
          </div>
        </div>
      </div>
    </div>
  </section>
  <script>
    (function () {
      const form = document.getElementById('srv-login-form');
      const alertBox = document.getElementById('srv-login-alert');
      const pwInput = document.getElementById('srv-password');
      const toggleBtn = document.getElementById('srv-toggle-pw');

      function showAlert(msg, kind) {
        if (!msg) { alertBox.hidden = true; alertBox.textContent = ''; return; }
        alertBox.hidden = false;
        alertBox.textContent = msg;
        alertBox.className = 'login-alert ' + (kind === 'warn' ? 'login-alert-warn' : 'login-alert-error');
      }

      if (new URLSearchParams(window.location.search).get('expired') === '1') {
        showAlert('Votre session de ${SESSION_DURATION_MINUTES} minutes a expiré. Veuillez vous reconnecter.', 'warn');
      }

      toggleBtn.addEventListener('click', function () {
        const show = pwInput.type === 'password';
        pwInput.type = show ? 'text' : 'password';
        toggleBtn.textContent = show ? 'Masquer' : 'Afficher';
        toggleBtn.setAttribute('aria-pressed', show ? 'true' : 'false');
      });

      form.addEventListener('submit', async function (e) {
        e.preventDefault();
        const username = document.getElementById('srv-username').value.trim();
        const password = pwInput.value;
        if (!username || !password) {
          showAlert('Veuillez saisir votre nom d’utilisateur et votre mot de passe.', 'error');
          return;
        }
        try {
          const res = await fetch('/api/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password })
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok && data.authenticated) {
            window.location.replace('/');
            return;
          }
          showAlert(data.error || 'Identifiants incorrects.', 'error');
          pwInput.value = '';
          pwInput.focus();
        } catch (_) {
          showAlert('Erreur de communication avec le serveur.', 'error');
        }
      });
    })();
  </script>
</body>
</html>`;

function safeEqual(aStr, bStr) {
  if (aStr == null || bStr == null) return false;
  const a = Buffer.from(String(aStr), 'utf8');
  const b = Buffer.from(String(bStr), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function sha256Salted(password) {
  return crypto.createHash('sha256').update(`${AUTH_PASSWORD_SALT}:${password}`, 'utf8').digest('hex');
}

function verifyCredentials(username, password) {
  const userOk = safeEqual(String(username || '').trim().toLowerCase(), AUTH_USERNAME.toLowerCase());
  let passOk = false;
  if (AUTH_PASSWORD) {
    passOk = safeEqual(String(password || ''), AUTH_PASSWORD);
  } else {
    passOk = safeEqual(sha256Salted(String(password || '')), AUTH_PASSWORD_HASH);
  }
  return userOk && passOk;
}

function createSignedSessionToken(username) {
  const now = Date.now();
  const exp = now + SESSION_MAX_AGE_SECONDS * 1000;
  const payload = Buffer.from(JSON.stringify({ u: username, iat: now, exp }), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return { token: `${payload}.${sig}`, expiresAt: exp };
}

function verifySignedSessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payloadB64).digest('base64url');
  if (!safeEqual(sigB64, expectedSig)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!parsed || !parsed.u || !parsed.exp || Date.now() >= Number(parsed.exp)) return null;
    return parsed;
  } catch (_) {
    return null;
  }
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

function buildCookie(name, value, maxAgeSeconds, req) {
  const isHttps = req.headers['x-forwarded-proto'] === 'https' || req.socket?.encrypted;
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
    'HttpOnly',
    'SameSite=Strict'
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

function readJsonBody(req, maxBytes = 16 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('Body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (_) {
        resolve({});
      }
    });
    req.on('error', reject);
  });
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

function sendLoginPage(res, statusCode = 200) {
  res.writeHead(statusCode, baseHeaders({
    'Content-Type': 'text/html; charset=utf-8'
  }));
  res.end(LOGIN_HTML);
}

function handleRequest(req, res) {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;

  // 1. Fichier robots.txt public
  if (pathname === '/robots.txt' && req.method === 'GET') {
    res.writeHead(200, baseHeaders({
      'Content-Type': 'text/plain; charset=utf-8'
    }));
    res.end('User-agent: *\nDisallow: /\n');
    return;
  }

  // 2. Feuille de style publique pour afficher la page de connexion dans le même bleu
  if (pathname === '/style.css' && req.method === 'GET') {
    const cssPath = path.join(ROOT_DIR, 'style.css');
    res.writeHead(200, baseHeaders({ 'Content-Type': 'text/css; charset=utf-8' }));
    res.end(fs.readFileSync(cssPath));
    return;
  }

  // 3. Endpoint Webhook Jèko (/webhooks/jeko — authentifié par HMAC-SHA256)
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

  // 4. Routes d'authentification (Page /login, POST /api/login, POST /api/logout, GET /api/session)
  if (pathname === '/login' && req.method === 'GET') {
    return sendLoginPage(res, 200);
  }

  if (pathname === '/api/login' && req.method === 'POST') {
    const ip = getClientIp(req);
    const now = Date.now();
    const record = loginAttemptsByIp.get(ip) || { count: 0, lockedUntil: 0 };

    if (record.lockedUntil > now) {
      const waitSec = Math.ceil((record.lockedUntil - now) / 1000);
      return sendJson(res, 429, {
        authenticated: false,
        error: `Trop de tentatives échouées. Réessayez dans ${waitSec} s.`
      });
    }

    readJsonBody(req).then(body => {
      const username = body?.username || '';
      const password = body?.password || '';

      if (!verifyCredentials(username, password)) {
        const nextCount = (record.lockedUntil && record.lockedUntil <= now ? 0 : record.count) + 1;
        if (nextCount >= MAX_ATTEMPTS) {
          loginAttemptsByIp.set(ip, { count: nextCount, lockedUntil: now + LOCKOUT_MS });
          return sendJson(res, 429, {
            authenticated: false,
            error: `Trop de tentatives échouées. Compte bloqué pendant ${LOCKOUT_MS / 1000} s.`
          });
        }
        loginAttemptsByIp.set(ip, { count: nextCount, lockedUntil: 0 });
        return sendJson(res, 401, {
          authenticated: false,
          error: `Identifiants incorrects. (${MAX_ATTEMPTS - nextCount} tentative(s) restante(s))`
        });
      }

      loginAttemptsByIp.delete(ip);
      const session = createSignedSessionToken(AUTH_USERNAME);
      return sendJson(
        res,
        200,
        {
          authenticated: true,
          username: AUTH_USERNAME,
          expiresAt: session.expiresAt,
          durationSeconds: SESSION_MAX_AGE_SECONDS
        },
        { 'Set-Cookie': buildCookie(SESSION_COOKIE_NAME, session.token, SESSION_MAX_AGE_SECONDS, req) }
      );
    }).catch(() => {
      sendJson(res, 400, { authenticated: false, error: 'Requête invalide' });
    });
    return;
  }

  if (pathname === '/api/logout' && req.method === 'POST') {
    return sendJson(
      res,
      200,
      { authenticated: false },
      { 'Set-Cookie': buildCookie(SESSION_COOKIE_NAME, '', 0, req) }
    );
  }

  // 5. Vérification de session (Cookie signé 10 min OU Magic Link ACCESS_TOKEN si configuré)
  const cookies = parseCookies(req.headers.cookie || '');
  const sessionData = verifySignedSessionToken(cookies[SESSION_COOKIE_NAME]);

  const queryToken = parsedUrl.searchParams.get('token');
  const magicCookieToken = cookies[MAGIC_COOKIE_NAME];
  const isMagicValid = Boolean(
    ACCESS_TOKEN &&
    ((queryToken && safeEqual(queryToken, ACCESS_TOKEN)) ||
     (magicCookieToken && safeEqual(magicCookieToken, ACCESS_TOKEN)))
  );

  if (pathname === '/api/session' && req.method === 'GET') {
    if (sessionData) {
      return sendJson(res, 200, {
        authenticated: true,
        username: sessionData.u,
        expiresAt: sessionData.exp
      });
    }
    if (isMagicValid) {
      return sendJson(res, 200, {
        authenticated: true,
        username: AUTH_USERNAME,
        expiresAt: Date.now() + SESSION_MAX_AGE_SECONDS * 1000
      });
    }
    return sendJson(res, 401, { authenticated: false });
  }

  if (!sessionData && !isMagicValid) {
    if (pathname === '/' || pathname === '/index.html') {
      res.writeHead(302, baseHeaders({ Location: '/login' }));
      res.end();
      return;
    }
    return sendJson(res, 401, { error: 'Session requise ou expirée' });
  }

  const extraHeaders = {};
  if (ACCESS_TOKEN && queryToken && safeEqual(queryToken, ACCESS_TOKEN)) {
    extraHeaders['Set-Cookie'] = buildCookie(MAGIC_COOKIE_NAME, ACCESS_TOKEN, SESSION_MAX_AGE_SECONDS, req);
  }

  // 6. API interne : liste des webhooks Jèko reçus
  if (pathname === '/api/jeko/webhooks' && req.method === 'GET') {
    return sendJson(res, 200, {
      merchant: 'Ahyi Rent',
      hmacConfigured: Boolean(JEKO_WEBHOOK_SECRET),
      events: loadWebhookEvents()
    }, extraHeaders);
  }

  // 7. Fichiers protégés de l'application Rent Pay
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
    console.log(`  Connexion : http://localhost:${PORT}/login`);
    console.log(`  Utilisateur : ${AUTH_USERNAME} · Session : ${SESSION_DURATION_MINUTES} min`);
    console.log(`============================================================`);
  });
}

module.exports = handleRequest;
