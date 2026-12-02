const SESSION_COOKIE_NAME = 'rentpay_session';
const DEFAULT_SALT = 'rentpay_ahyi_2026_v1';
const DEFAULT_PASSWORD_HASH = '911dd264402384f8b9dc75c3e1c8e237d8b1bfeacc4428e6ed8e526711af4b42';

function baseHeaders(extra = {}) {
  return {
    'X-Robots-Tag': 'noindex, nofollow',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    ...extra
  };
}

async function sha256Hex(str) {
  const bytes = new TextEncoder().encode(str);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

async function signPayload(payloadB64, secret) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payloadB64));
  return btoa(String.fromCharCode(...new Uint8Array(sig)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function toBase64Url(str) {
  return btoa(unescape(encodeURIComponent(str)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(b64) {
  const padded = b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4);
  return decodeURIComponent(escape(atob(padded)));
}

function timingSafeEqual(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  let diff = sa.length ^ sb.length;
  const maxLen = Math.max(sa.length, sb.length);
  for (let i = 0; i < maxLen; i++) {
    diff |= (i < sa.length ? sa.charCodeAt(i) : 0) ^ (i < sb.length ? sb.charCodeAt(i) : 0);
  }
  return diff === 0;
}

function buildLoginHtml(durationMinutes) {
  return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex, nofollow" />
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
          <form id="edge-login-form" class="login-form" autocomplete="on" novalidate>
            <div class="login-field">
              <label for="edge-username">Nom d'utilisateur</label>
              <input type="text" id="edge-username" name="username" class="input-field" placeholder="Ex : boss" autocomplete="username" required />
            </div>
            <div class="login-field">
              <label for="edge-password">Mot de passe</label>
              <div class="login-pw-wrap">
                <input type="password" id="edge-password" name="password" class="input-field" placeholder="••••••••" autocomplete="current-password" required />
                <button type="button" id="edge-toggle-pw" class="login-pw-toggle" aria-pressed="false">Afficher</button>
              </div>
            </div>
            <div id="edge-login-alert" class="login-alert" role="alert" hidden></div>
            <button type="submit" class="btn btn-primary login-submit-btn">🔒 Ouvrir la session</button>
          </form>
          <div class="login-card-footer">
            <span>Fermeture auto : ${durationMinutes}:00</span>
          </div>
        </div>
      </div>
    </div>
  </section>
  <script>
    (function () {
      const form = document.getElementById('edge-login-form');
      const alertBox = document.getElementById('edge-login-alert');
      const pwInput = document.getElementById('edge-password');
      const toggleBtn = document.getElementById('edge-toggle-pw');
      function showAlert(msg, kind) {
        if (!msg) { alertBox.hidden = true; alertBox.textContent = ''; return; }
        alertBox.hidden = false;
        alertBox.textContent = msg;
        alertBox.className = 'login-alert ' + (kind === 'warn' ? 'login-alert-warn' : 'login-alert-error');
      }
      if (new URLSearchParams(window.location.search).get('expired') === '1') {
        showAlert('Votre session de ${durationMinutes} minutes a expiré. Veuillez vous reconnecter.', 'warn');
      }
      toggleBtn.addEventListener('click', function () {
        const show = pwInput.type === 'password';
        pwInput.type = show ? 'text' : 'password';
        toggleBtn.textContent = show ? 'Masquer' : 'Afficher';
      });
      form.addEventListener('submit', async function (e) {
        e.preventDefault();
        const username = document.getElementById('edge-username').value.trim();
        const password = pwInput.value;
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
        } catch (_) {
          showAlert('Erreur réseau.', 'error');
        }
      });
    })();
  </script>
</body>
</html>`;
}

export default async (request, context) => {
  const url = new URL(request.url);
  const authUsername = (Netlify.env.get('AUTH_USERNAME') || 'boss').trim();
  const authPassword = Netlify.env.get('AUTH_PASSWORD') || '';
  const authSalt = Netlify.env.get('AUTH_PASSWORD_SALT') || DEFAULT_SALT;
  const authHash = (Netlify.env.get('AUTH_PASSWORD_HASH') || DEFAULT_PASSWORD_HASH).toLowerCase();
  const durationMin = Math.max(1, Number(Netlify.env.get('SESSION_DURATION_MINUTES')) || 10);
  const maxAgeSeconds = durationMin * 60;
  const sessionSecret = Netlify.env.get('SESSION_SECRET') || `${authHash}:netlify_edge_secret`;

  if (url.pathname === '/robots.txt') {
    return new Response('User-agent: *\nDisallow: /\n', {
      status: 200,
      headers: baseHeaders({ 'Content-Type': 'text/plain; charset=utf-8' })
    });
  }

  if (url.pathname === '/style.css' && request.method === 'GET') {
    const res = await context.next();
    return res;
  }

  if (url.pathname === '/login' && request.method === 'GET') {
    return new Response(buildLoginHtml(durationMin), {
      status: 200,
      headers: baseHeaders({ 'Content-Type': 'text/html; charset=utf-8' })
    });
  }

  if (url.pathname === '/api/login' && request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const userOk = timingSafeEqual(String(body.username || '').trim().toLowerCase(), authUsername.toLowerCase());
    const passOk = authPassword
      ? timingSafeEqual(String(body.password || ''), authPassword)
      : timingSafeEqual(await sha256Hex(`${authSalt}:${String(body.password || '')}`), authHash);

    if (!userOk || !passOk) {
      return new Response(JSON.stringify({ authenticated: false, error: 'Identifiants incorrects.' }), {
        status: 401,
        headers: baseHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
      });
    }

    const now = Date.now();
    const exp = now + maxAgeSeconds * 1000;
    const payloadB64 = toBase64Url(JSON.stringify({ u: authUsername, iat: now, exp }));
    const sig = await signPayload(payloadB64, sessionSecret);

    context.cookies.set({
      name: SESSION_COOKIE_NAME,
      value: `${payloadB64}.${sig}`,
      path: '/',
      maxAge: maxAgeSeconds,
      httpOnly: true,
      sameSite: 'Strict',
      secure: url.protocol === 'https:'
    });

    return new Response(JSON.stringify({ authenticated: true, username: authUsername, expiresAt: exp }), {
      status: 200,
      headers: baseHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
    });
  }

  if (url.pathname === '/api/logout' && request.method === 'POST') {
    context.cookies.delete({ name: SESSION_COOKIE_NAME, path: '/' });
    return new Response(JSON.stringify({ authenticated: false }), {
      status: 200,
      headers: baseHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
    });
  }

  // Vérification du cookie de session
  let validSession = null;
  const cookieVal = context.cookies.get(SESSION_COOKIE_NAME);
  if (cookieVal && cookieVal.includes('.')) {
    const [payloadB64, sigB64] = cookieVal.split('.');
    const expectedSig = await signPayload(payloadB64, sessionSecret);
    if (timingSafeEqual(sigB64, expectedSig)) {
      try {
        const parsed = JSON.parse(fromBase64Url(payloadB64));
        if (parsed && parsed.u && Date.now() < Number(parsed.exp)) {
          validSession = parsed;
        }
      } catch (_) {}
    }
  }

  if (url.pathname === '/api/session' && request.method === 'GET') {
    if (!validSession) {
      return new Response(JSON.stringify({ authenticated: false }), {
        status: 401,
        headers: baseHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
      });
    }
    return new Response(JSON.stringify({
      authenticated: true,
      username: validSession.u,
      expiresAt: validSession.exp
    }), {
      status: 200,
      headers: baseHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
    });
  }

  if (!validSession) {
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return Response.redirect(new URL('/login', url.origin).toString(), 302);
    }
    return new Response(JSON.stringify({ error: 'Session requise ou expirée' }), {
      status: 401,
      headers: baseHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
    });
  }

  const response = await context.next();
  response.headers.set('X-Robots-Tag', 'noindex, nofollow');
  return response;
};
