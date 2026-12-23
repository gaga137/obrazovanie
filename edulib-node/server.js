const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;
const MATERIALS_FILE = path.join(__dirname, 'materials.json');
const DATA_DIR = path.join(__dirname, '.data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const LEADS_FILE = path.join(DATA_DIR, 'registrations.csv');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

app.disable('x-powered-by');

try {
  const compression = require('compression');
  app.use(compression());
} catch (e) {}

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});

app.use(express.json({ limit: '10kb' }));

app.use(express.static(__dirname, {
  index: 'index.html',
  maxAge: '1h',
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('index.html') || filePath.endsWith('materials.json')) {
      res.setHeader('Cache-Control', 'no-cache');
    }
  }
}));

let materialsCache = { mtimeMs: 0, data: [] };
function loadMaterials() {
  try {
    const stat = fs.statSync(MATERIALS_FILE);
    if (stat.mtimeMs !== materialsCache.mtimeMs) {
      materialsCache = {
        mtimeMs: stat.mtimeMs,
        data: JSON.parse(fs.readFileSync(MATERIALS_FILE, 'utf8'))
      };
    }
    return materialsCache.data;
  } catch (e) { return materialsCache.data || []; }
}

function loadUsers() {
  try { return JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')); } catch (e) { return []; }
}
function saveUsers(users) {
  fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2), 'utf8');
}
function hashPassword(pass) {
  return crypto.createHash('sha256').update(String(pass)).digest('hex');
}
function saveRegistrationCsv(user) {
  const isNew = !fs.existsSync(LEADS_FILE);
  const esc = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const line = [user.createdAt, user.name, user.email, user.token].map(esc).join(',') + '\n';
  if (isNew) fs.writeFileSync(LEADS_FILE, 'Дата,Имя,E-mail,Токен\n', 'utf8');
  fs.appendFileSync(LEADS_FILE, line, 'utf8');
}
function getUserByToken(token) {
  if (!token) return null;
  return loadUsers().find(u => u.token === String(token)) || null;
}

const rateMap = new Map();
function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  const rec = rateMap.get(key) || { count: 0, until: now + windowMs };
  if (now > rec.until) { rec.count = 0; rec.until = now + windowMs; }
  rec.count++;
  rateMap.set(key, rec);
  return rec.count <= limit;
}

app.post('/api/register', (req, res) => {
  const ip = req.ip || 'unknown';
  if (!rateLimit('reg:' + ip, 10, 60_000)) {
    return res.status(429).json({ ok: false, error: 'Слишком много попыток. Попробуйте через минуту.' });
  }

  const { name, email, password } = req.body || {};
  const cleanName = String(name || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanPass = String(password || '');

  if (cleanName.length < 2) return res.status(400).json({ ok: false, error: 'Укажите имя (минимум 2 символа)' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) return res.status(400).json({ ok: false, error: 'Некорректный e-mail' });
  if (cleanPass.length < 4) return res.status(400).json({ ok: false, error: 'Пароль минимум 4 символа' });

  const users = loadUsers();
  if (users.some(u => u.email === cleanEmail)) {
    return res.status(409).json({ ok: false, error: 'Этот e-mail уже зарегистрирован. Войдите.' });
  }

  const token = crypto.randomBytes(24).toString('hex');
  const user = {
    name: cleanName,
    email: cleanEmail,
    passHash: hashPassword(cleanPass),
    token,
    createdAt: new Date().toISOString()
  };

  users.push(user);
  saveUsers(users);
  saveRegistrationCsv(user);

  res.json({ ok: true, token, user: { name: user.name, email: user.email } });
});

app.post('/api/login', (req, res) => {
  const ip = req.ip || 'unknown';
  if (!rateLimit('login:' + ip, 20, 60_000)) {
    return res.status(429).json({ ok: false, error: 'Слишком много попыток. Попробуйте через минуту.' });
  }

  const { email, password } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanPass = String(password || '');

  const users = loadUsers();
  const user = users.find(u => u.email === cleanEmail);

  if (!user || user.passHash !== hashPassword(cleanPass)) {
    return res.status(401).json({ ok: false, error: 'Неверный e-mail или пароль' });
  }

  user.token = crypto.randomBytes(24).toString('hex');
  saveUsers(users);

  res.json({ ok: true, token: user.token, user: { name: user.name, email: user.email } });
});

app.get('/api/me', (req, res) => {
  const user = getUserByToken(req.query.token);
  if (!user) return res.status(401).json({ ok: false });
  res.json({ ok: true, user: { name: user.name, email: user.email } });
});

function getSectionsForItem(item) {
  if (Array.isArray(item.sections) && item.sections.length) return item.sections;
  return [
    { title: '1. Теоретический обзор', text: 'Краткий обзор ключевых понятий и определений по теме.' },
    { title: '2. Практические рекомендации', text: 'Порядок изучения материала, примеры и типовые задания.' },
    { title: '3. Вопросы для самопроверки', text: 'Ответьте на вопросы после изучения конспекта, чтобы закрепить материал.' }
  ];
}

const THEME_INIT_SCRIPT = `
  <script>
    (function () {
      try {
        var t = localStorage.getItem('edulib_theme') || 'light';
        document.documentElement.dataset.theme = t;
      } catch (e) {
        document.documentElement.dataset.theme = 'light';
      }
    })();
  </script>
`;

const THEME_TOGGLE_BTN = `
  <button class="theme-toggle" type="button" onclick="toggleTheme()" aria-label="Сменить тему" aria-pressed="false">
    <svg class="sun-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="4"></circle>
      <line x1="12" y1="2" x2="12" y2="4"></line>
      <line x1="12" y1="20" x2="12" y2="22"></line>
      <line x1="4.93" y1="4.93" x2="6.34" y2="6.34"></line>
      <line x1="17.66" y1="17.66" x2="19.07" y2="19.07"></line>
      <line x1="2" y1="12" x2="4" y2="12"></line>
      <line x1="20" y1="12" x2="22" y2="12"></line>
      <line x1="4.93" y1="19.07" x2="6.34" y2="17.66"></line>
      <line x1="17.66" y1="6.34" x2="19.07" y2="4.93"></line>
    </svg>
    <svg class="moon-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>
    </svg>
  </button>
`;

const THEME_TOGGLE_FN = `
  function toggleTheme() {
    const cur = document.documentElement.dataset.theme || 'light';
    const next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('edulib_theme', next); } catch (e) {}
    var btns = document.querySelectorAll('.theme-toggle');
    btns.forEach(function (b) { b.setAttribute('aria-pressed', next === 'dark' ? 'true' : 'false'); });
  }
`;

const REDUCED_MOTION_CSS = `
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after {
      animation-duration: 0.001ms !important;
      animation-iteration-count: 1 !important;
      transition-duration: 0.001ms !important;
    }
    .reveal-block { opacity: 1 !important; transform: none !important; }
    .reading-progress { transition: none !important; }
  }
`;

const THEME_COMMON_CSS = `
  [data-theme="dark"] {
    --primary: #60a5fa;
    --text: #e2e8f0;
    --muted: #94a3b8;
    --border: rgba(100, 116, 139, 0.32);
  }
  .theme-toggle {
    width: 40px;
    height: 40px;
    border-radius: 12px;
    border: 1px solid var(--border);
    background: rgba(255, 255, 255, 0.6);
    color: #334155;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    margin-right: 10px;
    position: relative;
    transition: transform 0.28s cubic-bezier(0.34, 1.56, 0.64, 1), box-shadow 0.25s, color 0.25s, border-color 0.25s, background 0.3s;
    flex-shrink: 0;
  }
  .theme-toggle svg { position: absolute; transition: opacity 0.3s, transform 0.5s; }
  .theme-toggle .sun-icon { opacity: 1; transform: rotate(0) scale(1); }
  .theme-toggle .moon-icon { opacity: 0; transform: rotate(-90deg) scale(0.6); }
  [data-theme="dark"] .theme-toggle {
    background: rgba(30, 41, 59, 0.7);
    color: #cbd5e1;
  }
  [data-theme="dark"] .theme-toggle .sun-icon { opacity: 0; transform: rotate(90deg) scale(0.6); }
  [data-theme="dark"] .theme-toggle .moon-icon { opacity: 1; transform: rotate(0) scale(1); }
`;

function renderForbiddenPage() {
  return `
    <!DOCTYPE html>
    <html lang="ru">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
      <title>Доступ закрыт — EduLib</title>
      ${THEME_INIT_SCRIPT}
      <link href="https://fonts.googleapis.com/css2?family=Inter:wght@500;700;900&display=swap" rel="stylesheet">
      <style>
        * { box-sizing: border-box; margin: 0; padding: 0; font-family: 'Inter', sans-serif; }
        html { -webkit-text-size-adjust: 100%; }
        body {
          min-height: 100vh;
          display: flex;
          align-items: center;
          justify-content: center;
          background: linear-gradient(135deg, #eef4ff, #f5f3ff);
          color: #0f172a;
          padding: 20px;
          overflow: hidden;
          transition: background 0.4s ease, color 0.4s ease;
        }
        [data-theme="dark"] body { background: linear-gradient(135deg, #060a15, #1a0f2e); color: #e2e8f0; }
        .orb { position: fixed; border-radius: 50%; filter: blur(70px); opacity: 0.5; animation: float 10s ease-in-out infinite alternate; pointer-events: none; }
        .orb1 { width: 320px; height: 320px; background: #93c5fd; top: -80px; left: -80px; }
        .orb2 { width: 340px; height: 340px; background: #c4b5fd; bottom: -100px; right: -80px; animation-delay: -4s; }
        [data-theme="dark"] .orb1 { background: #1e3a8a; }
        [data-theme="dark"] .orb2 { background: #4c1d95; }
        @keyframes float { to { transform: translate(30px, -30px); } }
        .box {
          position: relative;
          background: rgba(255,255,255,0.85);
          backdrop-filter: blur(14px);
          border: 1px solid rgba(148,163,184,0.3);
          padding: clamp(28px, 5vw, 42px) clamp(22px, 4vw, 34px);
          border-radius: 24px;
          text-align: center;
          max-width: 440px;
          width: 100%;
          box-shadow: 0 24px 60px rgba(37,99,235,0.16);
          animation: pop 0.5s cubic-bezier(0.34, 1.56, 0.64, 1) both;
          transition: background 0.4s ease, border-color 0.4s ease, color 0.4s ease;
        }
        [data-theme="dark"] .box { background: rgba(30, 41, 59, 0.85); border-color: rgba(100, 116, 139, 0.35); color: #e2e8f0; box-shadow: 0 24px 60px rgba(0, 0, 0, 0.6); }
        @keyframes pop { from { opacity: 0; transform: scale(0.88) translateY(18px); } to { opacity: 1; transform: scale(1) translateY(0); } }
        .lock {
          width: 64px; height: 64px; margin: 0 auto 18px; border-radius: 18px;
          background: linear-gradient(135deg, #2563eb, #7c3aed);
          display: flex; align-items: center; justify-content: center;
          color: #fff; font-size: 28px; font-weight: 900;
          box-shadow: 0 12px 28px rgba(37,99,235,0.35);
          animation: pulse 2s infinite;
        }
        @keyframes pulse { 0%, 100% { transform: scale(1); } 50% { transform: scale(1.06); } }
        h1 { font-size: clamp(20px, 3vw + 10px, 24px); font-weight: 900; margin-bottom: 10px; }
        p { color: #64748b; font-size: 15px; margin-bottom: 24px; }
        [data-theme="dark"] p { color: #94a3b8; }
        a {
          display: inline-block;
          background: linear-gradient(135deg, #2563eb, #7c3aed);
          color: #fff; padding: 13px 24px; border-radius: 12px;
          text-decoration: none; font-weight: 700;
          transition: transform 0.2s, box-shadow 0.2s;
          box-shadow: 0 10px 24px rgba(37,99,235,0.3);
          min-height: 44px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
        }
        .theme-toggle { position: fixed; top: 20px; right: 20px; margin-right: 0 !important; }
        ${THEME_COMMON_CSS}
        ${REDUCED_MOTION_CSS}
        @media (max-width: 480px) {
          .theme-toggle { top: 14px; right: 14px; width: 36px; height: 36px; }
        }
      </style>
    </head>
    <body>
      <div class="orb orb1" aria-hidden="true"></div>
      <div class="orb orb2" aria-hidden="true"></div>
      ${THEME_TOGGLE_BTN.replace('class="theme-toggle"', 'class="theme-toggle" style="position:fixed;top:20px;right:20px;"')}
      <div class="box">
        <div class="lock" aria-hidden="true">403</div>
        <h1>Материалы доступны только после регистрации</h1>
        <p>Вернитесь на главную и создайте аккаунт, чтобы открыть этот материал.</p>
        <a href="/">На главную</a>
      </div>
      <script>
        ${THEME_TOGGLE_FN}
      </script>
    </body>
    </html>
  `;
}

/* ======= Страница материала ======= */
function renderMaterialPage(item, user, token) {
  const sections = getSectionsForItem(item);
  const readingTime = Math.max(2, Math.round((sections.reduce((acc, s) => acc + s.text.length, 0)) / 900));

  const tocHtml = sections.map((s, i) => `
    <a class="toc-link" href="#sec-${i}" data-index="${i}">${s.title}</a>
  `).join('');

  const blocksHtml = sections.map((s, i) => `
    <section class="block reveal-block" id="sec-${i}">
      <div class="block-number" aria-hidden="true">${String(i + 1).padStart(2, '0')}</div>
      <h2>${s.title}</h2>
      <p>${s.text}</p>
    </section>
  `).join('');

  return `
    <!DOCTYPE html>
    <html lang="ru">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
      <title>${item.title} — EduLib</title>
      ${THEME_INIT_SCRIPT}
      <link rel="preconnect" href="https://fonts.googleapis.com">
      <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
      <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;700;800;900&display=swap" rel="stylesheet">
      <style>
        :root {
          --primary: #2563eb;
          --violet: #7c3aed;
          --cyan: #06b6d4;
          --text: #0f172a;
          --muted: #64748b;
          --border: rgba(148,163,184,0.28);
          --card-bg: rgba(255,255,255,0.88);
          --toc-bg: rgba(255,255,255,0.78);
          --block-bg: rgba(241,245,255,0.82);
          --topbar-bg: rgba(255,255,255,0.78);
          --dock-bg: rgba(255,255,255,0.84);
        }
        [data-theme="dark"] {
          --primary: #60a5fa;
          --violet: #a78bfa;
          --cyan: #22d3ee;
          --text: #e2e8f0;
          --muted: #94a3b8;
          --border: rgba(100, 116, 139, 0.32);
          --card-bg: rgba(30, 41, 59, 0.72);
          --toc-bg: rgba(30, 41, 59, 0.7);
          --block-bg: rgba(15, 23, 42, 0.6);
          --topbar-bg: rgba(15, 23, 42, 0.75);
          --dock-bg: rgba(15, 23, 42, 0.85);
        }
        * { box-sizing: border-box; margin: 0; padding: 0; font-family: 'Inter', sans-serif; }
        html { scroll-behavior: smooth; -webkit-text-size-adjust: 100%; }
        :focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; border-radius: 6px; }
        body {
          background: linear-gradient(135deg, #f8fafc, #eef4ff 55%, #f5f3ff);
          color: var(--text);
          line-height: 1.75;
          min-height: 100vh;
          overflow-x: hidden;
          transition: background 0.4s ease, color 0.4s ease;
        }
        [data-theme="dark"] body { background: linear-gradient(135deg, #060a15, #0f172a 55%, #1a0f2e); }

        .reading-progress {
          position: fixed;
          top: 0; left: 0;
          height: 4px;
          width: 0%;
          background: linear-gradient(90deg, #2563eb, #7c3aed, #06b6d4);
          z-index: 1000;
          box-shadow: 0 0 14px rgba(37, 99, 235, 0.8);
          transform: translateZ(0);
        }
        .topbar {
          position: sticky;
          top: 0;
          background: var(--topbar-bg);
          backdrop-filter: blur(16px);
          border-bottom: 1px solid var(--border);
          z-index: 50;
          transition: background 0.4s ease, border-color 0.4s ease;
        }
        .topbar-inner {
          max-width: 1120px;
          margin: 0 auto;
          padding: 15px 20px;
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 12px;
        }
        .brand {
          font-weight: 900;
          font-size: 20px;
          text-decoration: none;
          background: linear-gradient(135deg, #2563eb, #7c3aed, #06b6d4);
          background-size: 200% 200%;
          -webkit-background-clip: text;
          background-clip: text;
          color: transparent;
          animation: grad 6s ease infinite;
          flex-shrink: 0;
        }
        @keyframes grad { 0%, 100% { background-position: 0% 50%; } 50% { background-position: 100% 50%; } }
        .topbar-right { display: flex; align-items: center; gap: 4px; min-width: 0; }
        .user {
          font-size: 13px;
          color: #475569;
          font-weight: 600;
          padding: 6px 12px;
          border-radius: 999px;
          background: rgba(37, 99, 235, 0.08);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          max-width: 240px;
        }
        [data-theme="dark"] .user { background: rgba(96, 165, 250, 0.15); color: #cbd5e1; }

        .toc-toggle {
          display: none;
          width: 40px;
          height: 40px;
          border-radius: 12px;
          border: 1px solid var(--border);
          background: rgba(255, 255, 255, 0.6);
          color: var(--text);
          cursor: pointer;
          align-items: center;
          justify-content: center;
          margin-right: 6px;
          flex-shrink: 0;
        }
        [data-theme="dark"] .toc-toggle { background: rgba(30, 41, 59, 0.7); }

        .layout {
          max-width: 1120px;
          margin: 0 auto;
          padding: 34px 20px calc(140px + env(safe-area-inset-bottom));
          display: grid;
          grid-template-columns: 240px 1fr;
          gap: 28px;
          align-items: start;
        }
        .toc {
          position: sticky;
          top: 92px;
          background: var(--toc-bg);
          backdrop-filter: blur(14px);
          border: 1px solid var(--border);
          border-radius: 18px;
          padding: 20px;
          box-shadow: 0 14px 34px rgba(37, 99, 235, 0.09);
          transition: background 0.4s ease, border-color 0.4s ease;
        }
        .toc-title {
          font-size: 12px;
          text-transform: uppercase;
          letter-spacing: 0.08em;
          color: var(--muted);
          font-weight: 800;
          margin-bottom: 12px;
        }
        .toc-link {
          display: block;
          text-decoration: none;
          color: #334155;
          font-size: 13.5px;
          font-weight: 600;
          padding: 9px 10px;
          border-radius: 10px;
          border-left: 2px solid transparent;
          transition: background 0.22s ease, color 0.22s ease, border-color 0.22s ease, transform 0.22s ease;
          margin-bottom: 2px;
        }
        [data-theme="dark"] .toc-link { color: #cbd5e1; }
        .toc-link:hover { background: rgba(37, 99, 235, 0.08); color: var(--primary); border-left-color: var(--primary); transform: translateX(3px); }
        .toc-link.active { background: rgba(37, 99, 235, 0.12); color: var(--primary); border-left-color: var(--primary); }
        [data-theme="dark"] .toc-link:hover,
        [data-theme="dark"] .toc-link.active { background: rgba(96, 165, 250, 0.12); }
        .toc-meta { margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--border); font-size: 12.5px; color: var(--muted); }

        .toc-backdrop {
          display: none;
          position: fixed;
          inset: 0;
          background: rgba(15, 23, 42, 0.45);
          z-index: 60;
        }
        .toc-backdrop.open { display: block; }

        .card {
          background: var(--card-bg);
          backdrop-filter: blur(14px);
          border: 1px solid var(--border);
          border-radius: 24px;
          padding: clamp(24px, 4vw, 42px);
          box-shadow: 0 22px 58px rgba(37, 99, 235, 0.13);
          animation: rise 0.65s cubic-bezier(0.22, 1, 0.36, 1) both;
          transition: background 0.4s ease, border-color 0.4s ease, box-shadow 0.4s ease;
        }
        [data-theme="dark"] .card { box-shadow: 0 22px 58px rgba(0, 0, 0, 0.5); }
        @keyframes rise { from { opacity: 0; transform: translateY(26px); } to { opacity: 1; transform: translateY(0); } }
        .badge {
          display: inline-block;
          background: linear-gradient(135deg, rgba(37,99,235,0.12), rgba(124,58,237,0.12));
          color: var(--primary);
          padding: 5px 14px;
          border-radius: 999px;
          font-size: 12px;
          font-weight: 800;
          margin-bottom: 14px;
        }
        h1 {
          font-size: clamp(22px, 3vw + 12px, 34px);
          font-weight: 900;
          letter-spacing: -0.9px;
          margin-bottom: 10px;
          line-height: 1.2;
        }
        .meta {
          color: var(--muted);
          font-size: 14px;
          margin-bottom: 24px;
          display: flex;
          gap: 16px;
          flex-wrap: wrap;
        }
        .lead {
          font-size: 16px;
          color: #334155;
          padding: 16px 18px;
          border-radius: 14px;
          background: rgba(37, 99, 235, 0.06);
          border: 1px solid rgba(37, 99, 235, 0.14);
          margin-bottom: 10px;
        }
        [data-theme="dark"] .lead { background: rgba(96, 165, 250, 0.08); border-color: rgba(96, 165, 250, 0.22); color: #cbd5e1; }

        .block {
          position: relative;
          margin-top: 24px;
          padding: 24px 24px 24px 28px;
          border-radius: 18px;
          background: var(--block-bg);
          border: 1px solid rgba(148,163,184,0.22);
          border-left: 4px solid #2563eb;
          transition: transform 0.25s ease, box-shadow 0.25s ease, border-color 0.25s, background 0.4s ease;
          scroll-margin-top: 92px;
        }
        [data-theme="dark"] .block { border-color: rgba(100, 116, 139, 0.28); border-left-color: var(--primary); }
        .block-number {
          position: absolute;
          top: 14px; right: 18px;
          font-size: 28px;
          font-weight: 900;
          color: rgba(37, 99, 235, 0.14);
          letter-spacing: -1px;
        }
        [data-theme="dark"] .block-number { color: rgba(96, 165, 250, 0.18); }
        .block h2 { font-size: 19px; font-weight: 800; margin-bottom: 8px; padding-right: 44px; }
        .block p { color: #334155; font-size: 15.5px; }
        [data-theme="dark"] .block p { color: #cbd5e1; }

        .reveal-block { opacity: 0; transform: translateY(22px); transition: opacity 0.55s ease, transform 0.55s cubic-bezier(0.22, 1, 0.36, 1); }
        .reveal-block.visible { opacity: 1; transform: translateY(0); }

        .action-dock {
          position: fixed;
          left: 50%;
          bottom: calc(22px + env(safe-area-inset-bottom));
          transform: translateX(-50%);
          background: var(--dock-bg);
          backdrop-filter: blur(18px);
          border: 1px solid var(--border);
          border-radius: 999px;
          padding: 8px;
          display: flex;
          gap: 8px;
          box-shadow: 0 18px 46px rgba(15, 23, 42, 0.16);
          z-index: 80;
          animation: dockIn 0.55s 0.3s cubic-bezier(0.34, 1.56, 0.64, 1) both;
          transition: background 0.4s ease, border-color 0.4s ease;
          max-width: calc(100% - 24px);
        }
        [data-theme="dark"] .action-dock { box-shadow: 0 18px 46px rgba(0, 0, 0, 0.55); }
        @keyframes dockIn {
          from { opacity: 0; transform: translate(-50%, 26px) scale(0.92); }
          to { opacity: 1; transform: translate(-50%, 0) scale(1); }
        }
        .dock-btn {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          padding: 11px 18px;
          border-radius: 999px;
          border: none;
          text-decoration: none;
          font-weight: 700;
          font-size: 14px;
          cursor: pointer;
          transition: transform 0.2s, box-shadow 0.2s, background 0.2s, color 0.2s;
          white-space: nowrap;
          min-height: 44px;
        }
        .dock-btn.primary {
          background: linear-gradient(135deg, #2563eb, #7c3aed);
          color: #fff;
          box-shadow: 0 10px 22px rgba(37, 99, 235, 0.3);
        }
        .dock-btn.ghost { background: transparent; color: #334155; }
        [data-theme="dark"] .dock-btn.ghost { color: #cbd5e1; }

        .toast {
          position: fixed;
          top: 86px;
          right: 26px;
          background: #0f172a;
          color: #fff;
          padding: 14px 20px;
          border-radius: 12px;
          font-size: 14px;
          font-weight: 600;
          box-shadow: 0 16px 40px rgba(15,23,42,0.25);
          opacity: 0;
          transform: translateY(-14px);
          pointer-events: none;
          transition: opacity 0.3s ease, transform 0.3s ease;
          z-index: 100;
          overflow: hidden;
        }
        [data-theme="dark"] .toast { background: #0b1220; border: 1px solid rgba(96, 165, 250, 0.22); }
        .toast.show { opacity: 1; transform: translateY(0); }
        .toast::after {
          content: '';
          position: absolute;
          left: 0; bottom: 0;
          height: 3px;
          width: 100%;
          background: linear-gradient(90deg, #2563eb, #7c3aed, #06b6d4);
          transform-origin: left;
          animation: toastBar 2.4s linear forwards;
        }
        @keyframes toastBar { from { transform: scaleX(1); } to { transform: scaleX(0); } }

        ${THEME_COMMON_CSS}
        ${REDUCED_MOTION_CSS}

        @media (hover: hover) and (pointer: fine) {
          .theme-toggle:hover { transform: translateY(-2px) rotate(12deg); border-color: var(--primary); color: var(--primary); }
          .block:hover { transform: translateY(-3px); box-shadow: 0 14px 32px rgba(37, 99, 235, 0.12); border-left-color: #7c3aed; }
          .toc-link:hover { transform: translateX(3px); }
          .dock-btn.primary:hover { transform: translateY(-2px); box-shadow: 0 14px 28px rgba(37, 99, 235, 0.4); }
          .dock-btn.ghost:hover { background: rgba(37, 99, 235, 0.09); color: #2563eb; }
          [data-theme="dark"] .dock-btn.ghost:hover { background: rgba(96, 165, 250, 0.14); color: var(--primary); }
        }

        @media (max-width: 900px) {
          .layout { grid-template-columns: 1fr; }
          .toc {
            display: none;
            position: fixed;
            top: 72px;
            left: 0;
            right: 0;
            bottom: 0;
            max-height: none;
            border-radius: 0;
            padding: 24px 22px;
            z-index: 70;
            overflow-y: auto;
            box-shadow: none;
          }
          .toc.open { display: block; animation: menuSlide 0.25s ease; }
          @keyframes menuSlide { from { opacity: 0; transform: translateY(-12px); } to { opacity: 1; transform: translateY(0); } }
          .toc-toggle { display: inline-flex; }
          .user { max-width: 140px; font-size: 12px; padding: 5px 10px; }
        }
        @media (max-width: 600px) {
          .layout { padding-left: 16px; padding-right: 16px; }
          .topbar-inner { padding: 12px 16px; }
          .action-dock { width: calc(100% - 24px); justify-content: center; }
          .dock-btn { padding: 10px 12px; font-size: 13px; gap: 6px; }
          .dock-btn svg { width: 15px; height: 15px; }
          .brand { font-size: 18px; }
        }
        @media print {
          .topbar, .action-dock, .toast, .reading-progress, .toc, .toc-toggle, .toc-backdrop { display: none !important; }
          .layout { display: block; padding: 0; }
          .card { box-shadow: none; border: none; padding: 0; background: #fff; color: #000; }
          .block { break-inside: avoid; background: #fff; }
        }
      </style>
    </head>
    <body>
      <div class="reading-progress" id="readingProgress" aria-hidden="true"></div>

      <div class="topbar">
        <div class="topbar-inner">
          <a class="brand" href="/">EduLib</a>
          <div class="topbar-right">
            <button class="toc-toggle" id="tocToggle" onclick="toggleToc()" aria-label="Содержание" aria-expanded="false">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <line x1="8" y1="6" x2="21" y2="6"></line>
                <line x1="8" y1="12" x2="21" y2="12"></line>
                <line x1="8" y1="18" x2="21" y2="18"></line>
                <line x1="3" y1="6" x2="3.01" y2="6"></line>
                <line x1="3" y1="12" x2="3.01" y2="12"></line>
                <line x1="3" y1="18" x2="3.01" y2="18"></line>
              </svg>
            </button>
            ${THEME_TOGGLE_BTN}
            <div class="user" title="${user.name} • ${user.email}">${user.name} • ${user.email}</div>
          </div>
        </div>
      </div>

      <div class="toc-backdrop" id="tocBackdrop" onclick="closeToc()"></div>

      <div class="layout">
        <aside class="toc" id="toc">
          <div class="toc-title">Содержание</div>
          ${tocHtml}
          <div class="toc-meta">
            Время чтения: ~${readingTime} мин<br>
            Разделов: ${sections.length}
          </div>
        </aside>

        <main class="card">
          <span class="badge">${item.category}</span>
          <h1>${item.title}</h1>
          <div class="meta">
            <span>Тип: ${item.type}</span>
            <span>Объём: ${item.pages}</span>
            <span>Время чтения: ~${readingTime} мин</span>
          </div>
          <p class="lead">Материал открыт в полном доступе для зарегистрированного пользователя.</p>
          ${blocksHtml}
        </main>
      </div>

      <div class="action-dock" role="toolbar" aria-label="Действия с материалом">
        <a class="dock-btn primary" href="/material/${encodeURIComponent(item.id)}/save?token=${encodeURIComponent(token)}" onclick="showToast('Файл документа сохраняется...')">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
            <polyline points="7 10 12 15 17 10"/>
            <line x1="12" y1="15" x2="12" y2="3"/>
          </svg>
          <span>Сохранить файл</span>
        </a>
        <button class="dock-btn ghost" onclick="window.print()">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="6 9 6 2 18 2 18 9"/>
            <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/>
            <rect x="6" y="14" width="12" height="8"/>
          </svg>
          <span>Распечатать</span>
        </button>
        <a class="dock-btn ghost" href="/">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <line x1="19" y1="12" x2="5" y2="12"/>
            <polyline points="12 19 5 12 12 5"/>
          </svg>
          <span>В каталог</span>
        </a>
      </div>

      <div class="toast" id="toast" role="status" aria-live="polite">Файл сохраняется</div>

      <script>
        ${THEME_TOGGLE_FN}

        document.querySelectorAll('.theme-toggle').forEach(function (b) {
          b.setAttribute('aria-pressed', document.documentElement.dataset.theme === 'dark' ? 'true' : 'false');
        });

        var toastTimer;
        function showToast(text) {
          var t = document.getElementById('toast');
          t.textContent = text || 'Файл сохраняется';
          t.classList.remove('show');
          void t.offsetWidth;
          t.classList.add('show');
          clearTimeout(toastTimer);
          toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2400);
        }

        var scrollScheduled = false;
        function onScroll() {
          if (scrollScheduled) return;
          scrollScheduled = true;
          requestAnimationFrame(function () {
            scrollScheduled = false;
            var h = document.documentElement;
            var ratio = h.scrollTop / (h.scrollHeight - h.clientHeight || 1);
            document.getElementById('readingProgress').style.width = Math.min(100, ratio * 100) + '%';
          });
        }
        window.addEventListener('scroll', onScroll, { passive: true });

        function toggleToc() {
          var toc = document.getElementById('toc');
          var backdrop = document.getElementById('tocBackdrop');
          var btn = document.getElementById('tocToggle');
          var open = !toc.classList.contains('open');
          toc.classList.toggle('open', open);
          backdrop.classList.toggle('open', open);
          btn.setAttribute('aria-expanded', open ? 'true' : 'false');
        }
        function closeToc() {
          document.getElementById('toc').classList.remove('open');
          document.getElementById('tocBackdrop').classList.remove('open');
          document.getElementById('tocToggle').setAttribute('aria-expanded', 'false');
        }

        var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        var blocks = document.querySelectorAll('.block');
        var tocLinks = document.querySelectorAll('.toc-link');

        if ('IntersectionObserver' in window && !reduceMotion) {
          var blockObserver = new IntersectionObserver(function (entries) {
            entries.forEach(function (entry) {
              if (entry.isIntersecting) {
                entry.target.classList.add('visible');
                blockObserver.unobserve(entry.target);
              }
            });
          }, { threshold: 0.12 });
          blocks.forEach(function (b) { blockObserver.observe(b); });

          var tocObserver = new IntersectionObserver(function (entries) {
            entries.forEach(function (entry) {
              if (entry.isIntersecting) {
                var id = entry.target.id.replace('sec-', '');
                tocLinks.forEach(function (link) {
                  link.classList.toggle('active', link.dataset.index === id);
                });
              }
            });
          }, { rootMargin: '-30% 0px -55% 0px' });
          blocks.forEach(function (s) { tocObserver.observe(s); });
        } else {
          blocks.forEach(function (b) { b.classList.add('visible'); });
        }

        // Esc закрывает TOC
        document.addEventListener('keydown', function (e) {
          if (e.key === 'Escape') closeToc();
        });
      </script>
    </body>
    </html>
  `;
}

function renderDocumentFile(item, user) {
  const sections = getSectionsForItem(item);
  const dateStr = new Date().toLocaleDateString('ru-RU');

  const sectionsHtml = sections.map(s => `
    <h2>${s.title}</h2>
    <p>${s.text}</p>
  `).join('');

  return `
    <html xmlns:o="urn:schemas-microsoft-com:office:office"
          xmlns:w="urn:schemas-microsoft-com:office:word"
          xmlns="http://www.w3.org/TR/REC-html40">
    <head>
      <meta charset="utf-8">
      <title>${item.title}</title>
      <!--[if gte mso 9]>
      <xml>
        <w:WordDocument>
          <w:View>Print</w:View>
          <w:Zoom>100</w:Zoom>
        </w:WordDocument>
      </xml>
      <![endif]-->
      <style>
        @page { size: A4; margin: 2cm; }
        body { font-family: 'Times New Roman', Times, serif; font-size: 12pt; line-height: 1.5; color: #000; }
        .doc-header { border-bottom: 2px solid #2563eb; padding-bottom: 10pt; margin-bottom: 18pt; }
        .brand { font-family: Arial, sans-serif; font-size: 11pt; font-weight: bold; color: #2563eb; }
        h1 { font-family: Arial, sans-serif; font-size: 18pt; margin: 10pt 0 6pt; }
        .meta { font-family: Arial, sans-serif; font-size: 10pt; color: #555; margin-bottom: 14pt; }
        h2 { font-family: Arial, sans-serif; font-size: 13pt; margin: 16pt 0 6pt; color: #1d4ed8; }
        p { margin: 0 0 10pt; text-align: justify; }
        .footer { margin-top: 24pt; padding-top: 8pt; border-top: 1px solid #ccc; font-family: Arial, sans-serif; font-size: 9pt; color: #666; }
      </style>
    </head>
    <body>
      <div class="doc-header">
        <div class="brand">EduLib — Библиотека учебных материалов</div>
      </div>
      <h1>${item.title}</h1>
      <div class="meta">
        Предмет: ${item.category} | Тип: ${item.type} | Объём: ${item.pages}
      </div>
      ${sectionsHtml}
      <div class="footer">
        Материал сохранён пользователем: ${user.name} (${user.email}) | Дата: ${dateStr}
      </div>
    </body>
    </html>
  `;
}

app.get('/material/:id', (req, res) => {
  const token = req.query.token || '';
  const user = getUserByToken(token);
  if (!user) return res.status(403).send(renderForbiddenPage());

  const materials = loadMaterials();
  const item = materials.find(m => String(m.id) === String(req.params.id));
  if (!item) return res.status(404).send('Материал не найден');

  res.send(renderMaterialPage(item, user, token));
});

app.get('/material/:id/save', (req, res) => {
  const token = req.query.token || '';
  const user = getUserByToken(token);
  if (!user) return res.status(403).send(renderForbiddenPage());

  const materials = loadMaterials();
  const item = materials.find(m => String(m.id) === String(req.params.id));
  if (!item) return res.status(404).send('Материал не найден');

  const doc = renderDocumentFile(item, user);
  const safeName = `EduLib_material_${item.id}.doc`;

  res.setHeader('Content-Type', 'application/msword; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.send(doc);
});

app.use((req, res) => {
  if (req.accepts('html')) {
    res.status(404).send('<h1 style="font-family:Inter,sans-serif;text-align:center;padding:80px 20px;">Страница не найдена</h1>');
  } else {
    res.status(404).json({ ok: false, error: 'Not found' });
  }
});

app.listen(PORT, () => {
  console.log(`EduLib server: http://localhost:${PORT}`);
});