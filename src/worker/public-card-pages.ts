import { publicCardUrl, sanitizeEventTag, type PublicCard } from '../shared/public-cards'
import { renderCardQrSvg } from '../shared/qr'

export function renderPublicCardHtml(
  card: PublicCard,
  options: { origin: string; src: string; turnstileSiteKey: string },
): string {
  const displayName = card.displayName || card.slug
  const firstName = displayName.trim().split(/\s+/)[0] || displayName
  const initials = displayName
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join('') || 'CC'
  const canonicalUrl = publicCardUrl(options.origin, card.slug)
  const vcfPath = `/${encodeURIComponent(card.slug)}/contact.vcf`
  const qrPath = `/${encodeURIComponent(card.slug)}/qr${options.src ? `?src=${encodeURIComponent(options.src)}` : ''}`
  const connectPath = `/api/public/cards/${encodeURIComponent(card.slug)}/connect`
  const description = card.tagline || `Connect with ${displayName} on CardCap.`
  const phoneDigits = card.publicPhone.replace(/[^\d+]/g, '')

  const linkItems = card.links
    .map((link) => {
      let host = ''
      try {
        host = new URL(link.url).hostname.replace(/^www\./, '')
      } catch {
        // Ignore invalid URL host extraction
      }
      return `<a class="link-btn" href="${esc(link.url)}" target="_blank" rel="noopener noreferrer">
        <span class="link-copy">
          <strong>${esc(link.label)}</strong>
          ${host ? `<small>${esc(host)}</small>` : ''}
        </span>
        <span class="link-arrow" aria-hidden="true">↗</span>
      </a>`
    })
    .join('\n')

  const quickChips = [
    card.publicEmail
      ? `<a class="chip" href="mailto:${esc(card.publicEmail)}"><span>Email</span><small>${esc(card.publicEmail)}</small></a>`
      : '',
    card.publicPhone && phoneDigits
      ? `<a class="chip" href="tel:${esc(phoneDigits)}"><span>Call</span><small>${esc(card.publicPhone)}</small></a>`
      : '',
  ]
    .filter(Boolean)
    .join('\n')

  const configJson = safeScriptJson({
    connectPath,
    turnstileSiteKey: options.turnstileSiteKey,
    displayName,
    firstName,
    vcfPath,
    src: options.src,
  })

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#0d1012">
  <title>${esc(displayName)} · CardCap</title>
  <meta name="description" content="${esc(description)}">
  <link rel="canonical" href="${esc(canonicalUrl)}">
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="preload" href="/fonts/atkinson-next-latin.woff2" as="font" type="font/woff2" crossorigin>
  <meta property="og:type" content="profile">
  <meta property="og:title" content="${esc(displayName)}">
  <meta property="og:description" content="${esc(description)}">
  <meta property="og:url" content="${esc(canonicalUrl)}">
  <meta name="twitter:card" content="summary">
  <meta name="twitter:title" content="${esc(displayName)}">
  <meta name="twitter:description" content="${esc(description)}">
  <style>
    @font-face {
      font-family: 'Atkinson Hyperlegible Next';
      src: url('/fonts/atkinson-next-latin.woff2') format('woff2');
      font-weight: 400 800;
      font-display: swap;
    }
    :root {
      color-scheme: dark;
      --bg: #0d1012;
      --surface: #15191d;
      --surface-2: #1c2127;
      --border: #272d34;
      --border-strong: #39424c;
      --ink: #f1f3f5;
      --text: #cfd4da;
      --muted: #8f98a2;
      --accent: #4cc3bc;
      --accent-hover: #6ad3cd;
      --on-accent: #0b1112;
      --copper: #c98663;
      --rose: #e0668c;
      --rose-bg: #2a1820;
      --ok-bg: #122826;
      --font: 'Atkinson Hyperlegible Next', system-ui, -apple-system, sans-serif;
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: var(--bg); color: var(--text); font-family: var(--font); -webkit-font-smoothing: antialiased; }
    body {
      min-height: 100svh;
      display: flex;
      justify-content: center;
      padding: 20px 16px 40px;
      background-image: radial-gradient(circle at 50% -10%, rgba(76, 195, 188, 0.14), transparent 52%);
    }
    .shell { width: 100%; max-width: 440px; display: grid; gap: 16px; align-content: start; }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 16px;
      overflow: hidden;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.35);
    }
    .brand-stripe {
      height: 4px;
      background: linear-gradient(90deg, var(--accent) 0%, var(--accent) 62%, var(--copper) 62%, var(--copper) 100%);
    }
    .hero { padding: 24px 22px 22px; display: grid; gap: 14px; }
    .hero-top { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    .avatar {
      width: 56px; height: 56px; border-radius: 14px;
      background: linear-gradient(135deg, #1b2f30, #161b20);
      border: 1px solid rgba(76, 195, 188, 0.35);
      color: var(--accent);
      display: grid; place-items: center;
      font-weight: 700; font-size: 20px; letter-spacing: 0.02em;
      flex: none;
    }
    .qr-pill {
      display: inline-flex; align-items: center; gap: 7px;
      min-height: 38px; padding: 0 13px; border-radius: 999px;
      background: var(--surface-2); border: 1px solid var(--border);
      color: var(--text); text-decoration: none; font-size: 13px; font-weight: 600;
      transition: border-color 140ms ease, color 140ms ease;
    }
    .qr-pill:hover { border-color: var(--accent); color: var(--ink); }
    h1 { margin: 0; font-size: 28px; line-height: 1.15; letter-spacing: -0.02em; color: var(--ink); }
    .tagline { margin: 0; font-size: 15px; line-height: 1.5; color: var(--text); }
    .location {
      display: inline-flex; align-items: center; gap: 6px;
      color: var(--muted); font-size: 13px;
    }
    .cta-row { display: grid; gap: 10px; padding-top: 4px; }
    .btn-primary {
      display: inline-flex; align-items: center; justify-content: center; gap: 9px;
      width: 100%; min-height: 50px; padding: 0 18px;
      border: 0; border-radius: 12px;
      background: var(--accent); color: var(--on-accent);
      font: 700 16px/1 var(--font); text-decoration: none; cursor: pointer;
      transition: background-color 140ms ease, transform 120ms ease;
    }
    .btn-primary:hover { background: var(--accent-hover); }
    .btn-primary:active { transform: translateY(1px); }
    .btn-primary:disabled { opacity: 0.6; cursor: not-allowed; }
    .chips { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 8px; }
    .chip {
      display: grid; gap: 2px; padding: 10px 12px; border-radius: 10px;
      background: var(--surface-2); border: 1px solid var(--border);
      color: var(--ink); text-decoration: none;
      transition: border-color 140ms ease;
    }
    .chip:hover { border-color: var(--border-strong); }
    .chip span { font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--accent); font-weight: 600; }
    .chip small { font-size: 13px; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .links { padding: 0 22px 22px; display: grid; gap: 9px; }
    .link-btn {
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      min-height: 52px; padding: 11px 14px; border-radius: 12px;
      background: var(--surface-2); border: 1px solid var(--border);
      color: var(--ink); text-decoration: none;
      transition: border-color 140ms ease, background-color 140ms ease;
    }
    .link-btn:hover { border-color: var(--accent); background: #20272e; }
    .link-copy { display: grid; gap: 2px; min-width: 0; }
    .link-copy strong { font-size: 15px; font-weight: 600; color: var(--ink); }
    .link-copy small { font-size: 12px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .link-arrow { color: var(--accent); font-size: 18px; flex: none; }
    .swap { padding: 22px; display: grid; gap: 16px; }
    .swap-head { display: grid; gap: 4px; }
    .swap-head h2 { margin: 0; font-size: 19px; color: var(--ink); letter-spacing: -0.01em; }
    .swap-head p { margin: 0; font-size: 13px; color: var(--muted); line-height: 1.45; }
    .src-badge {
      justify-self: start; display: inline-flex; align-items: center; gap: 6px;
      padding: 3px 10px; border-radius: 999px;
      background: var(--ok-bg); border: 1px solid rgba(76, 195, 188, 0.25);
      color: var(--accent); font-size: 12px; font-weight: 500;
    }
    form { display: grid; gap: 12px; }
    .row-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    @media (max-width: 400px) { .row-2 { grid-template-columns: 1fr; } }
    label { display: grid; gap: 5px; font-size: 12px; font-weight: 600; color: var(--muted); }
    input, textarea {
      width: 100%; min-width: 0; min-height: 44px; padding: 10px 12px;
      border-radius: 10px; border: 1px solid var(--border-strong);
      background: #0f1316; color: var(--ink);
      font: 400 15px/1.4 var(--font);
    }
    textarea { min-height: 76px; resize: vertical; }
    input::placeholder, textarea::placeholder { color: #67707a; }
    input:focus, textarea:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px rgba(76, 195, 188, 0.18); }
    .hp { position: absolute; left: -9999px; width: 1px; height: 1px; overflow: hidden; opacity: 0; pointer-events: none; }
    .turnstile-wrap { min-height: 65px; }
    .msg { padding: 11px 13px; border-radius: 10px; font-size: 14px; line-height: 1.45; }
    .msg.error { background: var(--rose-bg); border: 1px solid rgba(224, 102, 140, 0.4); color: #f6c7d6; }
    .msg.ok {
      background: var(--ok-bg); border: 1px solid rgba(76, 195, 188, 0.35); color: var(--ink);
      display: grid; gap: 10px; padding: 16px;
    }
    .msg.ok strong { font-size: 17px; color: var(--accent); }
    .msg.ok p { margin: 0; font-size: 14px; color: var(--text); }
    .btn-ghost {
      display: inline-flex; align-items: center; justify-content: center; gap: 8px;
      min-height: 42px; padding: 0 14px; border-radius: 10px;
      border: 1px solid var(--border-strong); background: var(--surface-2);
      color: var(--ink); font: 600 14px/1 var(--font); text-decoration: none; cursor: pointer;
    }
    .btn-ghost:hover { border-color: var(--accent); }
    .foot { text-align: center; font-size: 12px; color: var(--muted); padding: 4px 0; }
    .foot a { color: var(--muted); text-decoration: none; }
    .foot a:hover { color: var(--accent); }
  </style>
</head>
<body>
  <main class="shell">
    <section class="card" aria-label="Digital business card">
      <div class="brand-stripe" aria-hidden="true"></div>
      <div class="hero">
        <div class="hero-top">
          <div class="avatar" aria-hidden="true">${esc(initials)}</div>
          <a class="qr-pill" href="${esc(qrPath)}" aria-label="Show full-screen QR code">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/>
              <rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM20 14h1v3h-1zM14 20h7"/>
            </svg>
            QR Code
          </a>
        </div>
        <div>
          <h1>${esc(displayName)}</h1>
          ${card.tagline ? `<p class="tagline" style="margin-top:6px">${esc(card.tagline)}</p>` : ''}
        </div>
        ${
          card.location
            ? `<div class="location">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                  <path d="M12 21s7-5.7 7-11a7 7 0 1 0-14 0c0 5.3 7 11 7 11z"/><circle cx="12" cy="10" r="2.5"/>
                </svg>
                <span>${esc(card.location)}</span>
              </div>`
            : ''
        }
        <div class="cta-row">
          <a class="btn-primary" href="${esc(vcfPath)}">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true">
              <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/>
              <path d="M19 8v6M16 11h6"/>
            </svg>
            Save Contact
          </a>
          ${quickChips ? `<div class="chips">${quickChips}</div>` : ''}
        </div>
      </div>
      ${linkItems ? `<nav class="links" aria-label="Links">${linkItems}</nav>` : ''}
    </section>

    <section class="card swap" aria-labelledby="swap-heading">
      <div class="swap-head">
        <h2 id="swap-heading">Swap Info</h2>
        <p>Share your details back — sent straight to ${esc(firstName)}&rsquo;s contacts.</p>
        ${options.src ? `<span class="src-badge">Event tag: ${esc(options.src)}</span>` : ''}
      </div>

      <div id="swap-container">
        <form id="swap-form" novalidate>
          <label>
            Name *
            <input name="name" type="text" required autocomplete="name" maxlength="120" placeholder="Your name">
          </label>
          <div class="row-2">
            <label>
              Email
              <input name="email" type="email" autocomplete="email" maxlength="254" placeholder="you@company.com">
            </label>
            <label>
              Phone
              <input name="phone" type="tel" autocomplete="tel" maxlength="40" placeholder="(480) 555-0199">
            </label>
          </div>
          <label>
            Company
            <input name="company" type="text" autocomplete="organization" maxlength="120" placeholder="Optional">
          </label>
          <label>
            Note
            <textarea name="note" maxlength="2000" placeholder="Where we met or what to follow up on (optional)"></textarea>
          </label>
          <input type="hidden" name="src" value="${esc(options.src)}">
          <div class="hp" aria-hidden="true">
            <label>Website <input type="text" name="website_url" tabindex="-1" autocomplete="off"></label>
          </div>
          ${options.turnstileSiteKey ? '<div id="turnstile-slot" class="turnstile-wrap"></div>' : ''}
          <div id="swap-error" class="msg error" role="alert" hidden></div>
          <button id="swap-submit" class="btn-primary" type="submit">Send My Info</button>
        </form>
      </div>
    </section>

    <footer class="foot">
      <a href="/">Powered by CardCap</a>
    </footer>
  </main>

  <script>
    (function () {
      var cfg = ${configJson};
      var form = document.getElementById('swap-form');
      var container = document.getElementById('swap-container');
      var errorBox = document.getElementById('swap-error');
      var submitBtn = document.getElementById('swap-submit');
      var turnstileToken = '';
      var widgetId = null;

      function showError(msg) {
        errorBox.textContent = msg;
        errorBox.hidden = !msg;
      }

      if (cfg.turnstileSiteKey) {
        var slot = document.getElementById('turnstile-slot');
        var renderWidget = function () {
          if (slot && window.turnstile && widgetId === null) {
            widgetId = window.turnstile.render(slot, {
              sitekey: cfg.turnstileSiteKey,
              theme: 'dark',
              callback: function (token) { turnstileToken = token; },
              'expired-callback': function () { turnstileToken = ''; }
            });
          }
        };
        var s = document.createElement('script');
        s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        s.async = true;
        s.onload = renderWidget;
        document.head.appendChild(s);
      }

      form.addEventListener('submit', function (event) {
        event.preventDefault();
        showError('');
        var fd = new FormData(form);
        var name = String(fd.get('name') || '').trim();
        var email = String(fd.get('email') || '').trim();
        var phone = String(fd.get('phone') || '').trim();
        var company = String(fd.get('company') || '').trim();
        var note = String(fd.get('note') || '').trim();
        var src = String(fd.get('src') || '').trim();
        var websiteUrl = String(fd.get('website_url') || '').trim();

        if (!name) {
          showError('Please enter your name.');
          return;
        }
        if (!email && !phone) {
          showError('Please enter an email address or phone number.');
          return;
        }
        if (cfg.turnstileSiteKey && !turnstileToken) {
          showError('Please complete the verification check.');
          return;
        }

        submitBtn.disabled = true;
        submitBtn.textContent = 'Sending...';

        fetch(cfg.connectPath, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'accept': 'application/json' },
          body: JSON.stringify({
            name: name,
            email: email,
            phone: phone,
            company: company,
            note: note,
            src: src,
            website_url: websiteUrl,
            turnstileToken: turnstileToken
          })
        })
          .then(function (res) {
            return res.json().catch(function () { return {}; }).then(function (data) {
              return { ok: res.ok, data: data };
            });
          })
          .then(function (result) {
            if (!result.ok) {
              throw new Error(result.data.error || 'Could not send your info. Please try again.');
            }
            var done = document.createElement('div');
            done.className = 'msg ok';
            done.setAttribute('role', 'status');
            var h = document.createElement('strong');
            h.textContent = 'Info shared!';
            var p = document.createElement('p');
            p.textContent = cfg.displayName + ' now has your details in CardCap.';
            var link = document.createElement('a');
            link.className = 'btn-ghost';
            link.href = cfg.vcfPath;
            link.textContent = 'Save ' + cfg.firstName + '\\u2019s Contact';
            done.appendChild(h);
            done.appendChild(p);
            done.appendChild(link);
            container.innerHTML = '';
            container.appendChild(done);
          })
          .catch(function (err) {
            showError(err && err.message ? err.message : 'Something went wrong. Please try again.');
            if (window.turnstile && widgetId !== null) {
              window.turnstile.reset(widgetId);
              turnstileToken = '';
            }
            submitBtn.disabled = false;
            submitBtn.textContent = 'Send My Info';
          });
      });
    })();
  </script>
</body>
</html>`
}

export function renderPublicQrHtml(card: PublicCard, options: { origin: string; src: string }): string {
  const displayName = card.displayName || card.slug
  const cleanSrc = sanitizeEventTag(options.src)
  const targetUrl = publicCardUrl(options.origin, card.slug, cleanSrc)
  const svg = renderCardQrSvg(targetUrl, { border: 3, pixelSize: 12 })
  const svgPath = `/${encodeURIComponent(card.slug)}/qr.svg`
  const cardPath = `/${encodeURIComponent(card.slug)}${cleanSrc ? `?src=${encodeURIComponent(cleanSrc)}` : ''}`

  const configJson = safeScriptJson({
    origin: options.origin.replace(/\/+$/, ''),
    slug: card.slug,
    displayName,
    tagline: card.tagline,
    svgPath,
    initialSrc: cleanSrc,
  })

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#0b0e10">
  <title>${esc(displayName)} QR Code · CardCap</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="preload" href="/fonts/atkinson-next-latin.woff2" as="font" type="font/woff2" crossorigin>
  <style>
    @font-face {
      font-family: 'Atkinson Hyperlegible Next';
      src: url('/fonts/atkinson-next-latin.woff2') format('woff2');
      font-weight: 400 800;
      font-display: swap;
    }
    :root {
      color-scheme: dark;
      --bg: #0b0e10;
      --surface: #15191d;
      --border: #272d34;
      --ink: #f1f3f5;
      --muted: #939ca6;
      --accent: #4cc3bc;
      --on-accent: #0b1112;
      --font: 'Atkinson Hyperlegible Next', system-ui, -apple-system, sans-serif;
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: var(--bg); color: var(--ink); font-family: var(--font); -webkit-font-smoothing: antialiased; }
    body {
      min-height: 100svh;
      display: grid;
      place-items: center;
      padding: 20px 16px 32px;
    }
    .wrap { width: 100%; max-width: 420px; display: grid; gap: 18px; justify-items: center; text-align: center; }
    .head { display: grid; gap: 4px; }
    h1 { margin: 0; font-size: 26px; letter-spacing: -0.02em; }
    .tagline { margin: 0; color: var(--muted); font-size: 14px; }
    .qr-frame {
      width: min(100%, 340px);
      background: #ffffff;
      padding: 18px;
      border-radius: 20px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5);
    }
    .qr-frame svg { display: block; width: 100%; height: auto; }
    .url-pill {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 13px; color: var(--accent);
      background: var(--surface); border: 1px solid var(--border);
      padding: 8px 14px; border-radius: 999px;
      max-width: 100%; overflow-wrap: anywhere;
    }
    .panel {
      width: 100%; background: var(--surface); border: 1px solid var(--border);
      border-radius: 14px; padding: 16px; display: grid; gap: 12px; text-align: left;
    }
    label { display: grid; gap: 6px; font-size: 12px; font-weight: 600; color: var(--muted); }
    input {
      width: 100%; min-height: 44px; padding: 8px 12px;
      border-radius: 10px; border: 1px solid #39424c;
      background: #0f1316; color: var(--ink); font: 400 15px/1.4 var(--font);
    }
    input:focus { outline: none; border-color: var(--accent); }
    .actions { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; width: 100%; }
    .btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 8px;
      min-height: 46px; padding: 0 14px; border-radius: 10px;
      border: 1px solid #39424c; background: var(--surface); color: var(--ink);
      font: 600 14px/1 var(--font); text-decoration: none; cursor: pointer;
    }
    .btn.primary { background: var(--accent); border-color: var(--accent); color: var(--on-accent); font-weight: 700; }
    .btn:hover { filter: brightness(1.06); }
    .back-link { color: var(--muted); font-size: 14px; text-decoration: none; }
    .back-link:hover { color: var(--accent); }
  </style>
</head>
<body>
  <main class="wrap">
    <header class="head">
      <h1>${esc(displayName)}</h1>
      ${card.tagline ? `<p class="tagline">${esc(card.tagline)}</p>` : ''}
    </header>

    <div id="qr-box" class="qr-frame" role="img" aria-label="QR code for ${esc(targetUrl)}">${svg}</div>
    <div id="qr-url" class="url-pill">${esc(targetUrl.replace(/^https?:\/\//, ''))}</div>

    <div class="panel">
      <label>
        Event / source tag (optional)
        <input id="src-input" type="text" value="${esc(cleanSrc)}" maxlength="40" placeholder="e.g. workuity, phoenix-ai, slide-deck" autocomplete="off">
      </label>
      <div class="actions">
        <button id="download-png" class="btn primary" type="button">Download PNG</button>
        <a id="download-svg" class="btn" href="${esc(svgPath)}${cleanSrc ? `?src=${encodeURIComponent(cleanSrc)}` : ''}" download="${esc(card.slug)}${cleanSrc ? `-${esc(cleanSrc)}` : ''}-qr.svg">Download SVG</a>
      </div>
    </div>

    <a id="view-card" class="back-link" href="${esc(cardPath)}">← Open Digital Card</a>
  </main>

  <script>
    (function () {
      var cfg = ${configJson};
      var input = document.getElementById('src-input');
      var qrBox = document.getElementById('qr-box');
      var qrUrlEl = document.getElementById('qr-url');
      var svgLink = document.getElementById('download-svg');
      var pngBtn = document.getElementById('download-png');
      var cardLink = document.getElementById('view-card');
      var currentSrc = cfg.initialSrc || '';
      var timer = null;

      function cleanTag(raw) {
        return String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
      }

      function fullUrl(src) {
        var base = cfg.origin + '/' + encodeURIComponent(cfg.slug);
        return src ? base + '?src=' + encodeURIComponent(src) : base;
      }

      function refreshQr(src) {
        currentSrc = src;
        var target = fullUrl(src);
        var query = src ? '?src=' + encodeURIComponent(src) : '';
        qrUrlEl.textContent = target.replace(/^https?:\\/\\//, '');
        svgLink.href = cfg.svgPath + query;
        svgLink.download = cfg.slug + (src ? '-' + src : '') + '-qr.svg';
        cardLink.href = '/' + encodeURIComponent(cfg.slug) + query;
        history.replaceState(null, '', '/' + encodeURIComponent(cfg.slug) + '/qr' + query);
        fetch(cfg.svgPath + query)
          .then(function (res) { return res.ok ? res.text() : null; })
          .then(function (svgText) {
            if (svgText) {
              qrBox.innerHTML = svgText;
              qrBox.setAttribute('aria-label', 'QR code for ' + target);
            }
          })
          .catch(function () {});
      }

      input.addEventListener('input', function () {
        var next = cleanTag(input.value);
        clearTimeout(timer);
        timer = setTimeout(function () { refreshQr(next); }, 180);
      });

      pngBtn.addEventListener('click', function () {
        var svgEl = qrBox.querySelector('svg');
        if (!svgEl) return;
        var svgText = new XMLSerializer().serializeToString(svgEl);
        var blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
        var blobUrl = URL.createObjectURL(blob);
        var img = new Image();
        img.onload = function () {
          var width = 1200;
          var height = 1480;
          var canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          var ctx = canvas.getContext('2d');
          ctx.fillStyle = '#0d1012';
          ctx.fillRect(0, 0, width, height);

          ctx.fillStyle = '#4cc3bc';
          ctx.fillRect(0, 0, width * 0.62, 12);
          ctx.fillStyle = '#c98663';
          ctx.fillRect(width * 0.62, 0, width * 0.38, 12);

          ctx.fillStyle = '#f1f3f5';
          ctx.font = '700 54px system-ui, -apple-system, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(cfg.displayName, width / 2, 130);

          if (cfg.tagline) {
            ctx.fillStyle = '#939ca6';
            ctx.font = '400 28px system-ui, -apple-system, sans-serif';
            ctx.fillText(cfg.tagline.slice(0, 56), width / 2, 182);
          }

          var cardSize = 900;
          var cardX = (width - cardSize) / 2;
          var cardY = 250;
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.roundRect(cardX, cardY, cardSize, cardSize, 36);
          ctx.fill();

          var pad = 44;
          ctx.drawImage(img, cardX + pad, cardY + pad, cardSize - pad * 2, cardSize - pad * 2);

          var displayUrl = fullUrl(currentSrc).replace(/^https?:\\/\\//, '');
          ctx.fillStyle = '#4cc3bc';
          ctx.font = '600 34px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.fillText(displayUrl, width / 2, 1255);

          ctx.fillStyle = '#8f98a2';
          ctx.font = '500 26px system-ui, -apple-system, sans-serif';
          ctx.fillText('Scan to save contact & swap info', width / 2, 1320);

          URL.revokeObjectURL(blobUrl);
          var link = document.createElement('a');
          link.download = cfg.slug + (currentSrc ? '-' + currentSrc : '') + '-qr.png';
          link.href = canvas.toDataURL('image/png');
          link.click();
        };
        img.src = blobUrl;
      });
    })();
  </script>
</body>
</html>`
}

export function renderCardNotFoundHtml(origin: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#0d1012">
  <title>Card not found · CardCap</title>
  <style>
    :root { color-scheme: dark; }
    body {
      margin: 0; min-height: 100svh; display: grid; place-items: center; padding: 24px;
      background: #0d1012; color: #cfd4da; font-family: system-ui, -apple-system, sans-serif;
    }
    main {
      max-width: 380px; text-align: center; padding: 28px; border-radius: 16px;
      background: #15191d; border: 1px solid #272d34; display: grid; gap: 12px;
    }
    h1 { margin: 0; font-size: 24px; color: #f1f3f5; }
    p { margin: 0; font-size: 15px; color: #939ca6; line-height: 1.5; }
    a {
      justify-self: center; margin-top: 8px; padding: 11px 18px; border-radius: 10px;
      background: #4cc3bc; color: #0b1112; font-weight: 700; text-decoration: none; font-size: 14px;
    }
  </style>
</head>
<body>
  <main>
    <h1>Card not found</h1>
    <p>This digital business card doesn&rsquo;t exist or isn&rsquo;t currently active.</p>
    <a href="${esc(origin)}/">Open CardCap</a>
  </main>
</body>
</html>`
}

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => {
    const map: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }
    return map[ch] || ch
  })
}

function safeScriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
}
