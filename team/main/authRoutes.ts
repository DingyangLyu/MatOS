// Adapted from MatOS main fc797082c, src/matos/gateway/authRoutes.ts.
import type { ServerResponse } from 'node:http'
import { escapeHtml, html } from './httpUtils.ts'
import { MATOS_LATTICE_SVG } from './adminLayout.ts'
import { MATOS_PRODUCT_NAME } from './brand.ts'

export function loginPage(
  res: ServerResponse,
  options: { registrationEnabled: boolean; redirect?: string },
): void {
  const redirect = gatewayLoginRedirect(options.redirect)
  html(
    res,
    200,
    authPage({
      title: `${MATOS_PRODUCT_NAME} Login`,
      eyebrow: `Secure ${MATOS_PRODUCT_NAME} access`,
      heading: `Welcome to ${MATOS_PRODUCT_NAME}`,
      subheading: 'Sign in to enter your personal agentic science workspace.',
      panelTitle: 'Sign in',
      panelBody: `<form method="post" action="/login" class="auth-form">
        ${redirect ? `<input type="hidden" name="redirect" value="${escapeHtml(redirect)}">` : ''}
        <label>
          <span>Email</span>
          <input name="email" autocomplete="username" placeholder="name@example.com" required>
        </label>
        <label>
          <span>Password</span>
          <input name="password" autocomplete="current-password" type="password" placeholder="Password" required>
        </label>
        <button type="submit">Sign in</button>
      </form>
      ${
        options.registrationEnabled
          ? '<p class="auth-footnote">No account yet? <a href="/register">Register with email</a></p>'
          : ''
      }`,
    }),
  )
}

// Login return targets are intentionally narrow. Invite tokens are bearer
// credentials, so accepting an arbitrary caller-provided redirect here would
// either create an open redirect or let a login POST trigger unrelated gateway
// actions. The native invite route is the only supported continuation.
export function gatewayLoginRedirect(value: string | null | undefined): string | undefined {
  const candidate = value?.trim()
  return candidate && /^\/(?:invite|asset-invite)\/[A-Za-z0-9_-]{16,128}$/.test(candidate)
    ? candidate
    : undefined
}

export function registerPage(res: ServerResponse): void {
  html(
    res,
    200,
    authPage({
      title: `${MATOS_PRODUCT_NAME} Registration`,
      eyebrow: `Request a ${MATOS_PRODUCT_NAME} workspace`,
      heading: 'Build inside an approved lab runtime',
      subheading:
        'Create your account request. An admin approval attaches your private scope and workspace container.',
      panelTitle: 'Register for MatOS',
      panelBody: `<form method="post" action="/register" class="auth-form">
        <label>
          <span>Email</span>
          <input name="email" autocomplete="username" type="email" placeholder="name@example.com" required>
        </label>
        <label>
          <span>Display name</span>
          <input name="displayName" autocomplete="name" placeholder="Your name">
        </label>
        <label>
          <span>Password</span>
          <input name="password" autocomplete="new-password" type="password" minlength="12" placeholder="At least 12 characters" required>
        </label>
        <label>
          <span>Confirm password</span>
          <input name="confirmPassword" autocomplete="new-password" type="password" minlength="12" placeholder="Repeat password" required>
        </label>
        <button type="submit">Request access</button>
      </form>
      <p class="auth-footnote">Your account will stay pending until a MatOS admin approves it.</p>
      <p class="auth-footnote"><a href="/login">Back to login</a></p>`,
    }),
  )
}

export function authPage(input: {
  title: string
  eyebrow: string
  heading: string
  subheading: string
  panelTitle: string
  panelBody: string
}): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
  <title>${input.title}</title>
  <style>
    /* Mirrors the MatOS Studio (Open Design) design language: warm paper
       background, serif display heading, terracotta accent, soft cards. */
    :root {
      color-scheme: light;
      --bg: #faf9f7;
      --panel: #fdfcfa;
      --panel-strong: #f3f1ec;
      --line: #e3e0d8;
      --line-strong: #cfcabf;
      --text: #1a1916;
      --text-strong: #0d0c0a;
      --muted: #74716b;
      --accent: #c96442;
      --accent-strong: #b45a3b;
      --accent-tint: #fbeee5;
      --serif: 'Source Serif Pro', 'Source Serif 4', 'Iowan Old Style', 'Apple Garamond', Georgia, 'Times New Roman', serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background:
        radial-gradient(52rem 30rem at 82% -8%, rgba(201, 100, 66, 0.07), transparent 62%),
        radial-gradient(40rem 26rem at -12% 108%, rgba(8, 145, 178, 0.06), transparent 60%),
        var(--bg);
      color: var(--text);
    }
    .matos-auth-shell {
      position: relative;
      width: min(1120px, calc(100vw - 32px));
      min-height: 100vh;
      margin: 0 auto;
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(340px, 430px);
      gap: 56px;
      align-items: center;
      padding: 48px 0;
    }
    .brand-stage {
      display: grid;
      gap: 24px;
      align-content: center;
      min-width: 0;
    }
    .matos-brand-mark {
      width: 76px;
      height: 76px;
      display: grid;
      place-items: center;
      border-radius: 18px;
      background: linear-gradient(135deg, #123b8c, #0b63a8 55%, #0891b2);
      box-shadow: 0 10px 30px rgba(11, 99, 168, 0.22);
      animation: matosGlow 6s ease-in-out infinite;
    }
    .matos-brand-mark svg { display: block; width: 52px; height: 52px; }
    @keyframes matosGlow {
      0%, 100% { box-shadow: 0 10px 30px rgba(11, 99, 168, 0.18); }
      50% { box-shadow: 0 14px 44px rgba(8, 145, 178, 0.3); }
    }
    .eyebrow {
      color: var(--accent);
      font-size: 12.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: .08em;
    }
    h1, h2, p { margin: 0; }
    h1 {
      max-width: 720px;
      font-family: var(--serif);
      font-size: 54px;
      line-height: 1.05;
      font-weight: 600;
      color: var(--text-strong);
      letter-spacing: 0;
    }
    .brand-copy {
      max-width: 560px;
      color: var(--muted);
      font-size: 16.5px;
      line-height: 1.7;
    }
    .brand-rhythm {
      display: flex;
      align-items: center;
      gap: 10px;
      width: min(320px, 100%);
    }
    .brand-rhythm span {
      display: block;
      height: 4px;
      border-radius: 8px;
      background: linear-gradient(90deg, rgba(201, 100, 66, 0.65), rgba(8, 145, 178, 0.25));
    }
    .brand-rhythm span:nth-child(1) { width: 38%; }
    .brand-rhythm span:nth-child(2) { width: 21%; }
    .brand-rhythm span:nth-child(3) { width: 12%; }
    .brand-rhythm span:nth-child(4) { width: 6%; }
    @media (prefers-reduced-motion: reduce) {
      .matos-brand-mark { animation: none; }
    }
    .auth-panel {
      position: relative;
      overflow: hidden;
      border: 1px solid var(--line);
      border-radius: 14px;
      background: var(--panel);
      box-shadow: 0 6px 24px rgba(28, 27, 26, 0.07), 0 2px 6px rgba(28, 27, 26, 0.04);
    }
    .auth-panel::before {
      content: "";
      position: absolute;
      inset: 0 0 auto;
      height: 3px;
      background: linear-gradient(90deg, var(--accent), #0891b2, transparent);
    }
    .auth-panel-inner {
      display: grid;
      gap: 20px;
      padding: 30px;
    }
    .auth-panel h2 {
      font-family: var(--serif);
      font-size: 24px;
      line-height: 1.2;
      font-weight: 600;
      color: var(--text-strong);
      letter-spacing: 0;
    }
    .auth-form {
      display: grid;
      gap: 14px;
    }
    label {
      display: grid;
      gap: 7px;
      color: var(--muted);
      font-size: 13px;
      font-weight: 600;
    }
    input, button {
      width: 100%;
      min-height: 44px;
      font: inherit;
      border-radius: 9px;
    }
    input {
      border: 1px solid var(--line-strong);
      background: #ffffff;
      color: var(--text);
      padding: 11px 12px;
      outline: none;
      font-size: 16px;
    }
    input::placeholder { color: #b3b0a8; }
    input:focus {
      border-color: var(--accent);
      box-shadow: 0 0 0 3px rgba(201, 100, 66, 0.16);
    }
    button {
      border: 0;
      margin-top: 4px;
      padding: 0 16px;
      background: var(--accent);
      color: #ffffff;
      font-weight: 650;
      cursor: pointer;
      transition: background-color 120ms ease-out;
    }
    button:hover { background: var(--accent-strong); }
    a {
      color: var(--accent-strong);
      text-decoration: none;
      font-weight: 600;
    }
    a:hover { text-decoration: underline; }
    .auth-footnote {
      color: var(--muted);
      font-size: 14px;
      line-height: 1.55;
    }
    .auth-progress {
      display: none;
      gap: 10px;
      color: var(--muted);
      font-size: 13px;
      line-height: 1.5;
    }
    .auth-progress[data-active="true"] {
      display: grid;
    }
    .auth-progress-track {
      position: relative;
      overflow: hidden;
      height: 6px;
      border: 1px solid var(--line);
      border-radius: 999px;
      background: var(--panel-strong);
    }
    .auth-progress-track::before {
      content: "";
      position: absolute;
      inset: 0 auto 0 0;
      width: 38%;
      border-radius: inherit;
      background: linear-gradient(90deg, var(--accent), #0891b2);
      animation: matosAuthProgress 1.1s ease-in-out infinite;
    }
    @keyframes matosAuthProgress {
      0% { transform: translateX(-60%); }
      55% { transform: translateX(115%); }
      100% { transform: translateX(230%); }
    }
    @media (max-width: 820px) {
      .matos-auth-shell {
        min-height: auto;
        grid-template-columns: 1fr;
        gap: 30px;
        padding: 28px 0;
      }
      h1 { font-size: 38px; }
      .matos-brand-mark { width: 62px; height: 62px; border-radius: 15px; }
      .matos-brand-mark svg { width: 42px; height: 42px; }
      .auth-panel-inner { padding: 22px 18px; }
    }
    @media (prefers-reduced-motion: reduce) {
      .auth-progress-track::before { animation: none; width: 78%; }
    }
  </style>
</head>
<body>
  <main class="matos-auth-shell">
    <section class="brand-stage" aria-label="${MATOS_PRODUCT_NAME}">
      <div class="matos-brand-mark">${MATOS_LATTICE_SVG}</div>
      <div class="eyebrow">${input.eyebrow}</div>
      <h1>${input.heading}</h1>
      <p class="brand-copy">${input.subheading}</p>
      <div class="brand-rhythm" aria-hidden="true">
        <span></span>
        <span></span>
        <span></span>
        <span></span>
      </div>
    </section>
    <section class="auth-panel" aria-label="${input.panelTitle}">
      <div class="auth-panel-inner">
        <h2>${input.panelTitle}</h2>
        ${input.panelBody}
        <div class="auth-progress" data-matos-submit-progress role="status" aria-live="polite">
          <div class="auth-progress-track" aria-hidden="true"></div>
          <div>Opening ${MATOS_PRODUCT_NAME}. External tunnel loading can take a moment.</div>
        </div>
      </div>
    </section>
  </main>
  <script>
    (() => {
      const progress = document.querySelector('[data-matos-submit-progress]')
      for (const form of document.querySelectorAll('form.auth-form')) {
        form.addEventListener('submit', () => {
          progress?.setAttribute('data-active', 'true')
          const button = form.querySelector('button[type="submit"]')
          if (button) {
            button.textContent = 'Opening...'
            button.setAttribute('aria-busy', 'true')
          }
        })
      }
    })()
  </script>
</body>
</html>`
}
