/* ============================================================
   RENT PAY — MODULE D'AUTHENTIFICATION & SESSION DE 10 MINUTES
   auth.js
   ============================================================ */

(function () {
  'use strict';

  const SESSION_KEY = 'rentPay_session_v1';
  const RATE_LIMIT_KEY = 'rentPay_auth_ratelimit_v1';

  let sessionTimerId = null;
  let lockoutTimerId = null;
  let activeExpiresAt = 0;
  let serverAuthMode = false;

  /* ── UTILITAIRES CRYPTO (SHA-256 + COMPARAISON TEMPS CONSTANT) ── */
  function sha256Fallback(ascii) {
    function rightRotate(value, amount) {
      return (value >>> amount) | (value << (32 - amount));
    }
    const maxWord = Math.pow(2, 32);
    const words = [];
    const utf8 = unescape(encodeURIComponent(ascii));
    const asciiBitLength = utf8.length * 8;
    const hash = [];
    const k = [];
    let primeCounter = 0;
    const isComposite = {};

    for (let candidate = 2; primeCounter < 64; candidate++) {
      if (!isComposite[candidate]) {
        for (let i = 0; i < 313; i += candidate) isComposite[i] = candidate;
        hash[primeCounter] = (Math.pow(candidate, 0.5) * maxWord) | 0;
        k[primeCounter++] = (Math.pow(candidate, 1 / 3) * maxWord) | 0;
      }
    }

    let padded = utf8 + '\x80';
    while ((padded.length % 64) - 56) padded += '\x00';
    for (let i = 0; i < padded.length; i++) {
      const j = padded.charCodeAt(i);
      if (j >> 8) return '';
      words[i >> 2] |= j << (((3 - i) % 4) * 8);
    }
    words[words.length] = (asciiBitLength / maxWord) | 0;
    words[words.length] = asciiBitLength;

    for (let j = 0; j < words.length;) {
      const w = words.slice(j, (j += 16));
      const oldHash = hash.slice(0);
      for (let i = 0; i < 64; i++) {
        const w15 = w[i - 15];
        const w2 = w[i - 2];
        const a = hash[0];
        const e = hash[4];
        const temp1 =
          hash[7] +
          (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) +
          ((e & hash[5]) ^ (~e & hash[6])) +
          k[i] +
          (w[i] =
            i < 16
              ? w[i]
              : (w[i - 16] +
                  (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3)) +
                  w[i - 7] +
                  (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))) |
                0);
        const temp2 =
          (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) +
          ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
        hash.unshift((temp1 + temp2) | 0);
        hash[4] = (hash[4] + temp1) | 0;
        hash.pop();
      }
      for (let i = 0; i < 8; i++) hash[i] = (hash[i] + oldHash[i]) | 0;
    }

    let result = '';
    for (let i = 0; i < 8; i++) {
      for (let j = 3; j + 1; j--) {
        const b = (hash[i] >> (j * 8)) & 255;
        result += (b < 16 ? '0' : '') + b.toString(16);
      }
    }
    return result;
  }

  async function sha256Hex(text) {
    const str = String(text ?? '');
    if (window.crypto && window.crypto.subtle && typeof TextEncoder !== 'undefined') {
      try {
        const buf = new TextEncoder().encode(str);
        const digest = await window.crypto.subtle.digest('SHA-256', buf);
        return Array.from(new Uint8Array(digest))
          .map(b => b.toString(16).padStart(2, '0'))
          .join('');
      } catch (_) {
        // Repli sur l'implémentation JS pure si contexte non sécurisé
      }
    }
    return sha256Fallback(str);
  }

  function timingSafeEqualStr(a, b) {
    const sa = String(a ?? '');
    const sb = String(b ?? '');
    let diff = sa.length ^ sb.length;
    const maxLen = Math.max(sa.length, sb.length);
    for (let i = 0; i < maxLen; i++) {
      const ca = i < sa.length ? sa.charCodeAt(i) : 0;
      const cb = i < sb.length ? sb.charCodeAt(i) : 0;
      diff |= ca ^ cb;
    }
    return diff === 0;
  }

  function randomNonce() {
    if (window.crypto && window.crypto.getRandomValues) {
      const arr = new Uint8Array(16);
      window.crypto.getRandomValues(arr);
      return Array.from(arr, b => b.toString(16).padStart(2, '0')).join('');
    }
    return Math.random().toString(36).slice(2) + Date.now().toString(36);
  }

  /* ── LECTURE CONFIGURATION ──────────────────────────────── */
  function getConfig() {
    const cfg = window.RENTPAY_AUTH_CONFIG || {};
    const minutes = Math.max(1, Number(cfg.sessionDurationMinutes) || 10);
    return {
      username: String(cfg.username || 'boss').trim(),
      passwordSalt: String(cfg.passwordSalt || 'rentpay_ahyi_2026_v1'),
      passwordHash: String(cfg.passwordHash || '').trim().toLowerCase(),
      passwordPlain: String(cfg.passwordPlain || ''),
      sessionDurationMs: minutes * 60 * 1000,
      sessionDurationMinutes: minutes,
      maxAttempts: Math.max(1, Number(cfg.maxAttempts) || 5),
      lockoutSeconds: Math.max(10, Number(cfg.lockoutSeconds) || 60)
    };
  }

  async function computePasswordDigest(password) {
    const cfg = getConfig();
    return sha256Hex(`${cfg.passwordSalt}:${password}`);
  }

  async function getExpectedDigest() {
    const cfg = getConfig();
    if (cfg.passwordPlain) {
      return sha256Hex(`${cfg.passwordSalt}:${cfg.passwordPlain}`);
    }
    return cfg.passwordHash;
  }

  async function signSession(username, iat, exp, nonce) {
    const expectedDigest = await getExpectedDigest();
    return sha256Hex(`session:${expectedDigest}:${username}:${iat}:${exp}:${nonce}`);
  }

  /* ── ANTI-FORCE BRUTE ───────────────────────────────────── */
  function loadRateLimit() {
    try {
      const raw = localStorage.getItem(RATE_LIMIT_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          attempts: Number(parsed.attempts) || 0,
          lockedUntil: Number(parsed.lockedUntil) || 0
        };
      }
    } catch (_) {}
    return { attempts: 0, lockedUntil: 0 };
  }

  function saveRateLimit(state) {
    try {
      localStorage.setItem(RATE_LIMIT_KEY, JSON.stringify(state));
    } catch (_) {}
  }

  function resetRateLimit() {
    try {
      localStorage.removeItem(RATE_LIMIT_KEY);
    } catch (_) {}
  }

  function startLockoutCountdown(lockedUntil) {
    if (lockoutTimerId) clearInterval(lockoutTimerId);
    const submitBtn = document.getElementById('login-submit-btn');

    const tick = () => {
      const remainingSec = Math.ceil((lockedUntil - Date.now()) / 1000);
      if (remainingSec <= 0) {
        clearInterval(lockoutTimerId);
        lockoutTimerId = null;
        if (submitBtn) submitBtn.disabled = false;
        showLoginAlert('', '');
        return;
      }
      if (submitBtn) submitBtn.disabled = true;
      showLoginAlert(
        `Trop de tentatives échouées. Accès temporairement bloqué (${remainingSec} s).`,
        'error'
      );
    };

    tick();
    lockoutTimerId = setInterval(tick, 500);
  }

  /* ── AFFICHAGE UI (LOGIN VS APPLICATION) ────────────────── */
  function showLoginAlert(message, type) {
    const box = document.getElementById('login-alert');
    if (!box) return;
    if (!message) {
      box.hidden = true;
      box.textContent = '';
      box.className = 'login-alert';
      return;
    }
    box.hidden = false;
    box.textContent = message;
    box.className = `login-alert ${type === 'warn' ? 'login-alert-warn' : 'login-alert-error'}`;
  }

  function formatMMSS(ms) {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function updateSessionBadge() {
    const pill = document.getElementById('session-pill');
    const countdownEl = document.getElementById('session-countdown');
    if (!pill || !countdownEl || !activeExpiresAt) return;

    const remaining = activeExpiresAt - Date.now();
    if (remaining <= 0) {
      lockApp('expired');
      return;
    }

    countdownEl.textContent = formatMMSS(remaining);
    pill.classList.remove('session-warn', 'session-danger');
    if (remaining <= 30 * 1000) {
      pill.classList.add('session-danger');
    } else if (remaining <= 2 * 60 * 1000) {
      pill.classList.add('session-warn');
    }
  }

  function stopSessionTimer() {
    if (sessionTimerId) {
      clearInterval(sessionTimerId);
      sessionTimerId = null;
    }
  }

  function startSessionTimer(expiresAt) {
    stopSessionTimer();
    activeExpiresAt = expiresAt;
    updateSessionBadge();
    sessionTimerId = setInterval(() => {
      if (Date.now() >= activeExpiresAt) {
        lockApp('expired');
      } else {
        updateSessionBadge();
      }
    }, 1000);
  }

  function unlockApp(username, expiresAt) {
    const loginScreen = document.getElementById('login-screen');
    const appShell = document.getElementById('app-shell');
    const userLabel = document.getElementById('session-user-label');

    if (userLabel) userLabel.textContent = username || 'boss';
    if (loginScreen) {
      loginScreen.hidden = true;
      loginScreen.style.display = 'none';
    }
    if (appShell) {
      appShell.hidden = false;
      appShell.style.display = '';
    }

    const pwInput = document.getElementById('login-password');
    if (pwInput) pwInput.value = '';
    showLoginAlert('', '');

    startSessionTimer(expiresAt);

    if (typeof window.initRentPayApp === 'function') {
      window.initRentPayApp();
    }
  }

  async function lockApp(reason) {
    stopSessionTimer();
    activeExpiresAt = 0;

    try {
      sessionStorage.removeItem(SESSION_KEY);
    } catch (_) {}

    if (serverAuthMode) {
      try {
        await fetch('/api/logout', { method: 'POST', cache: 'no-store' });
      } catch (_) {}
      // En mode serveur (Node/Netlify), recharger renvoie la page de connexion protégée
      if (reason === 'manual' || reason === 'expired') {
        const q = reason === 'expired' ? '?expired=1' : '';
        window.location.replace('/login' + q);
        return;
      }
    }

    // Fermer toutes les modales ouvertes et nettoyer l'affichage sensible
    document.querySelectorAll('.modal-overlay.open').forEach(m => m.classList.remove('open'));
    if (typeof window.clearRentPaySensitiveDOM === 'function') {
      window.clearRentPaySensitiveDOM();
    }

    const appShell = document.getElementById('app-shell');
    const loginScreen = document.getElementById('login-screen');
    if (appShell) {
      appShell.hidden = true;
      appShell.style.display = 'none';
    }
    if (loginScreen) {
      loginScreen.hidden = false;
      loginScreen.style.display = 'flex';
    }

    const pwInput = document.getElementById('login-password');
    if (pwInput) pwInput.value = '';

    if (reason === 'expired') {
      showLoginAlert(
        'Votre session de 10 minutes a expiré. Par sécurité, veuillez vous reconnecter.',
        'warn'
      );
    } else if (reason === 'manual') {
      showLoginAlert('Session verrouillée avec succès.', 'warn');
    } else {
      showLoginAlert('', '');
    }

    const userInput = document.getElementById('login-username');
    if (userInput) userInput.focus();
  }

  /* ── VÉRIFICATION DE SESSION EXISTANTE ──────────────────── */
  async function checkExistingSession() {
    // 1. Vérifier si un serveur HTTP (server.js / Netlify Edge) gère déjà la session
    if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
      try {
        const res = await fetch('/api/session', { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          if (data && data.authenticated && Number(data.expiresAt) > Date.now()) {
            serverAuthMode = true;
            unlockApp(data.username || 'boss', Number(data.expiresAt));
            return;
          }
        }
      } catch (_) {
        // Pas de backend API -> mode statique normal
      }
    }

    // 2. Mode statique (file:// ou hébergement statique)
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) {
        lockApp('');
        return;
      }
      const sess = JSON.parse(raw);
      if (!sess || !sess.u || !sess.iat || !sess.exp || !sess.n || !sess.sig) {
        lockApp('');
        return;
      }
      if (Date.now() >= Number(sess.exp)) {
        lockApp('expired');
        return;
      }
      const expectedSig = await signSession(sess.u, sess.iat, sess.exp, sess.n);
      if (!timingSafeEqualStr(sess.sig, expectedSig)) {
        lockApp('');
        return;
      }
      unlockApp(sess.u, Number(sess.exp));
    } catch (_) {
      lockApp('');
    }
  }

  /* ── SOUMISSION DU FORMULAIRE DE CONNEXION ──────────────── */
  async function handleLoginSubmit(e) {
    e.preventDefault();

    const rl = loadRateLimit();
    if (rl.lockedUntil > Date.now()) {
      startLockoutCountdown(rl.lockedUntil);
      return;
    }

    const cfg = getConfig();
    const userInput = document.getElementById('login-username');
    const pwInput = document.getElementById('login-password');
    const enteredUser = String(userInput?.value || '').trim();
    const enteredPass = String(pwInput?.value || '');

    if (!enteredUser || !enteredPass) {
      showLoginAlert('Veuillez saisir votre nom d’utilisateur et votre mot de passe.', 'error');
      return;
    }

    // Si on est sur un serveur HTTP qui expose /api/login, tenter d'abord l'auth serveur
    if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
      try {
        const res = await fetch('/api/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: enteredUser, password: enteredPass })
        });
        const ct = res.headers.get('content-type') || '';
        if (ct.includes('application/json') && (res.ok || res.status === 401 || res.status === 429)) {
          const data = await res.json().catch(() => ({}));
          if (res.ok && data.authenticated) {
            serverAuthMode = true;
            resetRateLimit();
            unlockApp(data.username || enteredUser, Number(data.expiresAt));
            return;
          }
          if (res.status === 429) {
            showLoginAlert(data.error || 'Trop de tentatives. Réessayez plus tard.', 'error');
            return;
          }
          if (typeof data.authenticated === 'boolean') {
            showLoginAlert(data.error || 'Nom d’utilisateur ou mot de passe incorrect.', 'error');
            if (pwInput) pwInput.value = '';
            return;
          }
        }
      } catch (_) {
        // Pas d'API serveur -> validation locale
      }
    }

    const enteredDigest = await computePasswordDigest(enteredPass);
    const expectedDigest = await getExpectedDigest();

    const userOk = timingSafeEqualStr(enteredUser.toLowerCase(), cfg.username.toLowerCase());
    const passOk = Boolean(expectedDigest) && timingSafeEqualStr(enteredDigest, expectedDigest);

    if (!userOk || !passOk) {
      const nextAttempts = (rl.lockedUntil && rl.lockedUntil <= Date.now() ? 0 : rl.attempts) + 1;
      if (nextAttempts >= cfg.maxAttempts) {
        const lockedUntil = Date.now() + cfg.lockoutSeconds * 1000;
        saveRateLimit({ attempts: nextAttempts, lockedUntil });
        startLockoutCountdown(lockedUntil);
      } else {
        saveRateLimit({ attempts: nextAttempts, lockedUntil: 0 });
        const left = cfg.maxAttempts - nextAttempts;
        showLoginAlert(
          `Identifiants incorrects. (${left} tentative${left > 1 ? 's' : ''} restante${left > 1 ? 's' : ''})`,
          'error'
        );
      }
      if (pwInput) {
        pwInput.value = '';
        pwInput.focus();
      }
      return;
    }

    resetRateLimit();
    const now = Date.now();
    const exp = now + cfg.sessionDurationMs;
    const nonce = randomNonce();
    const sig = await signSession(cfg.username, now, exp, nonce);

    try {
      sessionStorage.setItem(
        SESSION_KEY,
        JSON.stringify({ u: cfg.username, iat: now, exp, n: nonce, sig })
      );
    } catch (_) {}

    unlockApp(cfg.username, exp);
  }

  /* ── BOUTON AFFICHER / MASQUER MOT DE PASSE ──────────────── */
  function togglePasswordVisibility() {
    const pwInput = document.getElementById('login-password');
    const toggleBtn = document.getElementById('login-toggle-pw');
    if (!pwInput || !toggleBtn) return;
    const show = pwInput.type === 'password';
    pwInput.type = show ? 'text' : 'password';
    toggleBtn.textContent = show ? 'Masquer' : 'Afficher';
    toggleBtn.setAttribute('aria-pressed', show ? 'true' : 'false');
  }

  /* ── SURVEILLANCE VEILLE / CHANGEMENT D'ONGLET ──────────── */
  function verifyActiveTimeout() {
    if (activeExpiresAt > 0 && Date.now() >= activeExpiresAt) {
      lockApp('expired');
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) verifyActiveTimeout();
  });
  window.addEventListener('focus', verifyActiveTimeout);

  document.addEventListener('DOMContentLoaded', () => {
    const form = document.getElementById('login-form');
    if (form) form.addEventListener('submit', handleLoginSubmit);

    const toggleBtn = document.getElementById('login-toggle-pw');
    if (toggleBtn) toggleBtn.addEventListener('click', togglePasswordVisibility);

    const rl = loadRateLimit();
    if (rl.lockedUntil > Date.now()) {
      startLockoutCountdown(rl.lockedUntil);
    }

    checkExistingSession();
  });

  /* ── API PUBLIQUE (UTILISABLE EN CONSOLE POUR GÉNÉRER UN HASH) ── */
  window.RentPayAuth = {
    logout: (reason = 'manual') => lockApp(reason),
    isAuthenticated: () => activeExpiresAt > 0 && Date.now() < activeExpiresAt,
    getRemainingSeconds: () => Math.max(0, Math.ceil((activeExpiresAt - Date.now()) / 1000)),
    generateHash: async newPassword => {
      const cfg = getConfig();
      const hash = await sha256Hex(`${cfg.passwordSalt}:${String(newPassword || '')}`);
      console.log('Nouveau passwordHash à coller dans auth-config.js :\n' + hash);
      return hash;
    }
  };
})();
