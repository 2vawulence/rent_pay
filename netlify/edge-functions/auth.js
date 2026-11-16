const AUTH_COOKIE_NAME = 'rentpay_auth';
const COOKIE_MAX_AGE_SECONDS = 7 * 24 * 60 * 60; // 7 jours

const FORBIDDEN_HTML = `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex, nofollow" />
  <title>403 Forbidden — Accès refusé</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f2f7fc; color: #081c33; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 24px; }
    .box { background: #ffffff; border: 1px solid #cfe2f5; border-radius: 16px; padding: 32px; max-width: 440px; width: 100%; text-align: center; }
    .code { display: inline-block; font-size: 0.75rem; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: #be123c; background: rgba(190, 18, 60, 0.09); border: 1px solid rgba(190, 18, 60, 0.25); padding: 4px 10px; border-radius: 6px; margin-bottom: 12px; }
    h1 { font-size: 1.35rem; font-weight: 500; margin: 0 0 8px; letter-spacing: -0.02em; }
    p { font-size: 0.88rem; color: #567699; line-height: 1.5; margin: 0; }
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

export default async (request, context) => {
  const url = new URL(request.url);

  if (url.pathname === '/robots.txt') {
    return new Response('User-agent: *\nDisallow: /\n', {
      status: 200,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Robots-Tag': 'noindex, nofollow'
      }
    });
  }

  const expectedToken = Netlify.env.get('ACCESS_TOKEN') || '';
  const queryToken = url.searchParams.get('token');
  const cookieToken = context.cookies.get(AUTH_COOKIE_NAME);

  const isQueryValid = Boolean(expectedToken && queryToken && queryToken === expectedToken);
  const isCookieValid = Boolean(expectedToken && cookieToken && cookieToken === expectedToken);

  if (!isQueryValid && !isCookieValid) {
    return new Response(FORBIDDEN_HTML, {
      status: 403,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'X-Robots-Tag': 'noindex, nofollow',
        'Cache-Control': 'no-store, no-cache, must-revalidate, private'
      }
    });
  }

  const response = await context.next();
  response.headers.set('X-Robots-Tag', 'noindex, nofollow');

  if (isQueryValid) {
    context.cookies.set({
      name: AUTH_COOKIE_NAME,
      value: expectedToken,
      path: '/',
      maxAge: COOKIE_MAX_AGE_SECONDS,
      httpOnly: true,
      sameSite: 'Strict',
      secure: url.protocol === 'https:'
    });
  }

  return response;
};
