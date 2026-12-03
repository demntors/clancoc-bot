const http = require('http');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const { createBot } = require('./bot');
const { migrate } = require('./database/migrate');
const { startWarMonitor, stopWarMonitor } = require('./services/warMonitor');
const {
  startCapitalMonitor,
  stopCapitalMonitor,
} = require('./services/capitalMonitor');
const { pool } = require('./database');
const { tgLog } = require('./utils/telegramLogger');
const { getMonitorStats } = require('./services/monitorStats');
const { initI18n } = require('./utils/i18n');
const maintenance = require('./services/maintenanceService');
const { validateInitData } = require('./utils/telegramWebApp');
const {
  buildDashboard,
  toggleGroupNotify,
} = require('./services/miniappService');
const { escapeHtml } = require('./utils/helpers');

const bootAt = Date.now();
let botReady = false;
/** @type {import('telegraf').Telegraf | null} */
let botInstance = null;
/** true when DB is reachable after boot attempts */
let dbReady = false;

// Keep the process observable; do not die on a single rejected promise (#5).
process.on('unhandledRejection', (reason) => {
  console.error('[FATAL] unhandledRejection:', reason);
  try {
    tgLog
      .error('unhandledRejection', String(reason?.stack || reason), {
        module: 'Process',
      })
      .catch(() => {});
  } catch (_) {}
});

// Exit on hard crashes so the host can restart cleanly (#5).
process.on('uncaughtException', (err) => {
  console.error('[FATAL] uncaughtException:', err);
  try {
    tgLog
      .error('uncaughtException', String(err?.stack || err), {
        module: 'Process',
      })
      .catch(() => {});
  } catch (_) {}
  setTimeout(() => process.exit(1), 1000);
});

const MINIAPP_DIR = path.join(__dirname, 'public', 'miniapp');
const MINIAPP_INDEX = path.join(MINIAPP_DIR, 'index.html');

const MINIAPP_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function formatUptime(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (d > 0) return `${d}د ${h}س ${m}د`;
  if (h > 0) return `${h}س ${m}د ${r}ث`;
  if (m > 0) return `${m}د ${r}ث`;
  return `${r}ث`;
}

function pill(ok, yesLabel, noLabel) {
  const cls = ok ? 'ok' : 'bad';
  const label = ok ? yesLabel : noLabel;
  return `<span class="pill ${cls}">${escapeHtml(label)}</span>`;
}

function buildStatusPageHtml() {
  const mon = getMonitorStats();
  const maint = maintenance.getState();
  const uptimeSec = Math.floor((Date.now() - bootAt) / 1000);
  const online = Boolean(botReady);
  const maintOn = Boolean(maint.enabled);
  const clan = config.clanTag ? `#${config.clanTag}` : '—';
  const lastState = mon.lastState || '—';
  const lastOpponent = mon.lastOpponent || '—';
  const pollCount = mon.pollCount ?? 0;
  const errorCount = mon.errorCount ?? 0;
  const warLine = mon.isCwl
    ? `لیگ · روز ${mon.cwlDay || '?'}/${mon.cwlTotalDays || '?'}`
    : 'وار معمولی';
  const now = new Date().toLocaleString('fa-IR', {
    timeZone: 'Asia/Tehran',
    hour12: false,
  });

  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>ClanCoC Bot · Status</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #070b14;
      --card: #111827;
      --text: #f8fafc;
      --muted: #94a3b8;
      --line: rgba(148,163,184,.16);
      --ok: #22c55e;
      --bad: #f87171;
      --warn: #fbbf24;
      --accent: #3b82f6;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: system-ui, -apple-system, "Segoe UI", Tahoma, sans-serif;
      background:
        radial-gradient(1200px 600px at 10% -10%, rgba(59,130,246,.22), transparent 55%),
        radial-gradient(900px 500px at 100% 0%, rgba(34,197,94,.12), transparent 50%),
        var(--bg);
      color: var(--text);
      padding: 28px 16px 40px;
    }
    .wrap { max-width: 720px; margin: 0 auto; }
    .hero {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 16px;
      margin-bottom: 18px;
    }
    h1 {
      margin: 0 0 6px;
      font-size: 1.55rem;
      letter-spacing: -0.02em;
    }
    .sub { color: var(--muted); font-size: .95rem; }
    .status-dot {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 8px 12px;
      border-radius: 999px;
      background: rgba(255,255,255,.04);
      border: 1px solid var(--line);
      font-weight: 700;
      white-space: nowrap;
    }
    .status-dot i {
      width: 10px; height: 10px; border-radius: 50%;
      background: var(--bad);
      box-shadow: 0 0 0 4px rgba(248,113,113,.15);
    }
    .status-dot.online i {
      background: var(--ok);
      box-shadow: 0 0 0 4px rgba(34,197,94,.18);
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
    }
    @media (max-width: 560px) {
      .grid { grid-template-columns: 1fr; }
      .hero { flex-direction: column; }
    }
    .card {
      background: color-mix(in srgb, var(--card) 92%, black);
      border: 1px solid var(--line);
      border-radius: 18px;
      padding: 16px;
      backdrop-filter: blur(8px);
    }
    .card h2 {
      margin: 0 0 12px;
      font-size: .95rem;
      color: var(--muted);
      font-weight: 700;
    }
    .row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 0;
      border-bottom: 1px solid var(--line);
    }
    .row:last-child { border-bottom: 0; padding-bottom: 0; }
    .row:first-of-type { padding-top: 0; }
    .label { color: var(--muted); font-size: .92rem; }
    .value { font-weight: 700; text-align: left; direction: ltr; }
    .value.fa { direction: rtl; text-align: right; }
    .pill {
      display: inline-block;
      padding: 4px 10px;
      border-radius: 999px;
      font-size: .82rem;
      font-weight: 800;
    }
    .pill.ok { background: rgba(34,197,94,.16); color: #86efac; }
    .pill.bad { background: rgba(248,113,113,.16); color: #fca5a5; }
    .pill.warn { background: rgba(251,191,36,.16); color: #fde68a; }
    .links {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      margin-top: 14px;
    }
    a.btn {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      text-decoration: none;
      color: #fff;
      background: var(--accent);
      padding: 10px 14px;
      border-radius: 12px;
      font-weight: 700;
    }
    a.btn.ghost {
      background: transparent;
      border: 1px solid var(--line);
      color: var(--text);
    }
    footer {
      margin-top: 16px;
      color: var(--muted);
      font-size: .82rem;
      text-align: center;
    }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="hero">
      <div>
        <h1>ClanCoC Bot</h1>
        <div class="sub">مدیریت وار و لیگ کلن · ${escapeHtml(clan)}</div>
      </div>
      <div class="status-dot ${online ? 'online' : ''}">
        <i></i>
        ${online ? 'آنلاین' : 'آفلاین / در حال راه‌اندازی'}
      </div>
    </div>

    <div class="grid">
      <section class="card">
        <h2>وضعیت سرویس</h2>
        <div class="row">
          <span class="label">ربات تلگرام</span>
          ${pill(botReady, 'آماده', 'قطع')}
        </div>
        <div class="row">
          <span class="label">دیتابیس</span>
          ${pill(dbReady, 'متصل', 'قطع')}
        </div>
        <div class="row">
          <span class="label">تعمیرات</span>
          ${
            maintOn
              ? '<span class="pill warn">فعال</span>'
              : '<span class="pill ok">خاموش</span>'
          }
        </div>
        <div class="row">
          <span class="label">آپ‌تایم</span>
          <span class="value fa">${escapeHtml(formatUptime(uptimeSec))}</span>
        </div>
      </section>

      <section class="card">
        <h2>مانیتور وار</h2>
        <div class="row">
          <span class="label">نوع</span>
          <span class="value fa">${escapeHtml(warLine)}</span>
        </div>
        <div class="row">
          <span class="label">وضعیت</span>
          <span class="value">${escapeHtml(String(lastState))}</span>
        </div>
        <div class="row">
          <span class="label">حریف</span>
          <span class="value fa">${escapeHtml(String(lastOpponent))}</span>
        </div>
        <div class="row">
          <span class="label">پول / خطا</span>
          <span class="value">${pollCount} / ${errorCount}</span>
        </div>
      </section>
    </div>

    ${
      maintOn
        ? `<section class="card" style="margin-top:12px">
        <h2>حالت تعمیرات</h2>
        <div class="row"><span class="label">دلیل</span>
          <span class="value fa">${escapeHtml(maint.reason || '—')}</span></div>
        <div class="row"><span class="label">پایان</span>
          <span class="value">${escapeHtml(maint.endsAt || '—')}</span></div>
      </section>`
        : ''
    }

    <div class="links">
      <a class="btn" href="/miniapp">باز کردن مینی‌اپ</a>
      <a class="btn ghost" href="/health">JSON سلامت</a>
    </div>

    <footer>
      به‌روز‌رسانی: ${escapeHtml(now)} (تهران)
      · <a href="/health" style="color:inherit">/health</a>
    </footer>
  </div>
</body>
</html>`;
}

function sendMiniApp(res) {
  fs.readFile(MINIAPP_INDEX, (err, data) => {
    if (err) {
      res.writeHead(404, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end('miniapp not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy':
        "default-src 'self' https://telegram.org https://*.telegram.org; script-src 'self' https://telegram.org https://*.telegram.org; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' https:;",
    });
    res.end(data);
  });
}

/** Serve files under public/miniapp (css/js/assets). Path-traversal safe. */
function sendMiniAppAsset(res, requestPath) {
  const rel = String(requestPath || '').replace(/^\/+/, '');
  if (!rel || rel.includes('..') || path.isAbsolute(rel)) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('bad request');
    return;
  }
  const base = path.basename(rel);
  if (!/^[a-zA-Z0-9._-]+$/.test(base)) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('bad request');
    return;
  }
  const full = path.join(MINIAPP_DIR, base);
  if (!full.startsWith(MINIAPP_DIR + path.sep) && full !== MINIAPP_DIR) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('bad request');
    return;
  }
  const ext = path.extname(base).toLowerCase();
  const type = MINIAPP_MIME[ext] || 'application/octet-stream';
  fs.readFile(full, (err, data) => {
    if (err) {
      res.writeHead(404, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end('not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': type,
      'Cache-Control': 'no-store',
    });
    res.end(data);
  });
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('body_too_large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

function authFromRequest(req) {
  const initData =
    req.headers['x-telegram-init-data'] ||
    req.headers['x-telegram-initdata'] ||
    '';
  return validateInitData(String(initData));
}

/** Owner always; otherwise must be a member of TELEGRAM_GROUP_ID (#20). */
async function authorizeMiniAppUser(user) {
  if (!user?.id) return false;
  if (Number(user.id) === Number(config.ownerTelegramId)) return true;
  if (!config.telegramGroupId) return true;
  if (!botInstance) return false;
  try {
    const member = await botInstance.telegram.getChatMember(
      config.telegramGroupId,
      user.id
    );
    return ['creator', 'administrator', 'member', 'restricted'].includes(
      member.status
    );
  } catch (err) {
    console.warn('[MiniApp] membership check failed:', err.message);
    return false;
  }
}

async function checkDb() {
  const start = Date.now();
  try {
    await pool.query('SELECT 1');
    return { ok: true, latencyMs: Date.now() - start };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      error: String(err.message || err).slice(0, 200),
    };
  }
}

async function buildHealthPayload() {
  const mon = getMonitorStats();
  const db = await checkDb();
  const uptimeSec = Math.floor((Date.now() - bootAt) / 1000);
  const maint = maintenance.getState();
  const ok = botReady;

  return {
    ok,
    service: 'clancoc-bot',
    time: new Date().toISOString(),
    uptimeSec,
    botReady,
    dbReady,
    maintenance: {
      enabled: Boolean(maint.enabled),
      reason: maint.reason,
      endsAt: maint.endsAt,
    },
    database: db,
    monitor: {
      lastPollAt: mon.lastPollAt
        ? new Date(mon.lastPollAt).toISOString()
        : null,
      lastPollOk: mon.lastPollOk,
      lastPollError: mon.lastPollError,
      lastState: mon.lastState,
      lastOpponent: mon.lastOpponent,
      isCwl: mon.isCwl,
      cwlDay: mon.cwlDay,
      cwlTotalDays: mon.cwlTotalDays,
      nextPollMs: mon.nextPollMs,
      nextPollAt: mon.nextPollAt
        ? new Date(mon.nextPollAt).toISOString()
        : null,
      adaptiveReason: mon.adaptiveReason,
      pollCount: mon.pollCount,
      errorCount: mon.errorCount,
    },
    config: {
      clanTag: config.clanTag ? `#${config.clanTag}` : null,
      hasGroup: Boolean(config.telegramGroupId),
      hasLogChannel: Boolean(config.logTelegramId),
      pollIdleMs: config.warPollIdleMs,
      pollActiveMs: config.warPollActiveMs,
      pollNearMs: config.warPollNearMs,
    },
  };
}

function startHealthServer(port) {
  const server = http.createServer(async (req, res) => {
    try {
      const rawUrl = req.url || '/';
      const url = rawUrl.split('?')[0];
      const method = req.method || 'GET';

      const json = (code, body) => {
        res.writeHead(code, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify(body));
      };

      if (
        method === 'GET' &&
        (url === '/miniapp' ||
          url === '/miniapp/' ||
          url === '/miniapp/index.html')
      ) {
        return sendMiniApp(res);
      }

      if (method === 'GET' && url.startsWith('/miniapp/')) {
        const asset = url.slice('/miniapp/'.length);
        if (asset && asset !== 'index.html') {
          return sendMiniAppAsset(res, asset);
        }
      }

      if (method === 'GET' && url === '/api/miniapp/dashboard') {
        const auth = authFromRequest(req);
        if (!auth.ok) {
          return json(401, { ok: false, error: auth.error || 'unauthorized' });
        }
        if (!(await authorizeMiniAppUser(auth.user))) {
          return json(403, { ok: false, error: 'forbidden' });
        }
        try {
          const data = await buildDashboard({ lang: null });
          const isOwner =
            auth.user?.id != null &&
            Number(auth.user.id) === Number(config.ownerTelegramId);
          return json(200, {
            ok: true,
            lang: data.lang || 'fa',
            isOwner,
            user: auth.user
              ? {
                  id: auth.user.id,
                  first_name: auth.user.first_name,
                  username: auth.user.username,
                }
              : null,
            data,
          });
        } catch (err) {
          console.error('[MiniApp] dashboard:', err.message);
          return json(500, { ok: false, error: 'dashboard_failed' });
        }
      }

      if (method === 'POST' && url === '/api/miniapp/notify/toggle') {
        const auth = authFromRequest(req);
        if (!auth.ok) {
          return json(401, { ok: false, error: auth.error || 'unauthorized' });
        }
        if (!(await authorizeMiniAppUser(auth.user))) {
          return json(403, { ok: false, error: 'forbidden' });
        }
        try {
          const raw = await readBody(req);
          const body = raw ? JSON.parse(raw) : {};
          const scope = String(body.scope || '');
          const key = String(body.key || '');
          const notify = await toggleGroupNotify(scope, key, auth.user?.id);
          return json(200, { ok: true, notify });
        } catch (err) {
          const code = err.code || err.message;
          if (code === 'owner_only') {
            return json(403, { ok: false, error: 'owner_only' });
          }
          if (code === 'group_not_configured') {
            return json(400, { ok: false, error: 'group_not_configured' });
          }
          if (err.message === 'body_too_large') {
            return json(413, { ok: false, error: 'body_too_large' });
          }
          console.error('[MiniApp] notify toggle:', err.message);
          return json(400, { ok: false, error: err.message || 'toggle_failed' });
        }
      }

      if (method === 'GET' && url === '/') {
        const html = buildStatusPageHtml();
        res.writeHead(botReady ? 200 : 503, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }

      if (method === 'GET' && url === '/health') {
        const ok = botReady;
        return json(ok ? 200 : 503, {
          ok,
          service: 'clancoc-bot',
          time: new Date().toISOString(),
          maintenance: maintenance.isEnabled(),
          dbReady,
        });
      }

      if (method === 'GET' && url === '/health/detail') {
        const token = config.healthToken;
        if (!token) {
          return json(404, { ok: false, error: 'not_found' });
        }
        let provided = req.headers['x-health-token'] || '';
        if (!provided && rawUrl.includes('?')) {
          try {
            const q = new URL(rawUrl, 'http://localhost').searchParams;
            provided = q.get('token') || '';
          } catch (_) {}
        }
        if (!provided || provided !== token) {
          return json(401, { ok: false, error: 'unauthorized' });
        }
        const body = await buildHealthPayload();
        return json(body.ok ? 200 : 503, body);
      }

      return json(404, { ok: false, error: 'not_found' });
    } catch (err) {
      res.writeHead(500, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify({ ok: false, error: 'internal_error' }));
    }
  });

  server.on('error', (err) => {
    console.error(`[FAIL] Health server error on port ${port}:`, err.message);
    if (err.code === 'EADDRINUSE' || err.code === 'EACCES') {
      try {
        tgLog
          .error(
            'Health server unavailable',
            `${err.code}: ${err.message}`,
            { module: 'Health' }
          )
          .catch(() => {});
      } catch (_) {}
      return;
    }
    process.exit(1);
  });

  server.listen(port, '0.0.0.0', () => {
    console.log(`[OK] Health server listening on port ${port}`);
    console.log('[OK] Status page: /   Mini App: /miniapp   Health JSON: /health');
  });

  return server;
}

async function main() {
  console.log('========================================');
  console.log('  ClanCoC Bot - Clash of Clans War Manager');
  console.log('========================================');
  console.log(`[INFO] LOG_TELEGRAM_ID=${config.logTelegramId || '(not set)'}`);
  console.log(`[INFO] TELEGRAM_GROUP_ID=${config.telegramGroupId || '(not set)'}`);

  try {
    await initI18n();
    console.log('[OK] i18n ready (fa, en)');
  } catch (err) {
    console.error('[FAIL] i18n init:', err.message);
    process.exit(1);
  }

  const maintState = maintenance.initFromDisk();
  if (maintState.enabled) {
    console.log('[INFO] Maintenance mode is ON (from disk)');
    if (maintState.reason) console.log(`[INFO] Reason: ${maintState.reason}`);
    if (maintState.endsAt) console.log(`[INFO] Ends at: ${maintState.endsAt}`);
  }

  try {
    await migrate();
    await pool.query('SELECT 1');
    dbReady = true;
    console.log('[OK] Database connected');

    // Load the force-join config from the DB into the in-process cache. The
    // gate is checked on every update and reads memory, so this must happen
    // before the bot starts polling.
    try {
      await require('./services/joinGateService').prime();
    } catch (gateErr) {
      console.warn('[WARN] join gate prime failed:', gateErr.message);
    }
  } catch (err) {
    dbReady = false;
    console.error('[WARN] Database unavailable — starting in degraded mode');
    console.error('[WARN]', err.message);

    if (!maintenance.isEnabled()) {
      try {
        await maintenance.enable({
          reason:
            'دیتابیس در دسترس نیست (سهمیه/قطع اتصال). ربات در حالت محدود اجرا می‌شود.',
          endsAt: null,
          updatedBy: config.ownerTelegramId,
        });
        console.log('[INFO] Maintenance mode auto-enabled due to DB failure');
      } catch (e) {
        console.warn('[WARN] Could not auto-enable maintenance:', e.message);
      }
    }
  }

  const port = process.env.PORT || process.env.SERVER_PORT || 3000;
  const server = startHealthServer(port);

  const bot = createBot();
  botInstance = bot;
  tgLog.setBot(bot);
  maintenance.setBot(bot);

  bot
    .launch({
      // `chat_member` is NOT delivered by default. Without it here, a user
      // leaving a required chat produces no update at all and the gate keeps
      // serving the stale cached "member" answer.
      allowedUpdates: [
        'message',
        'edited_message',
        'callback_query',
        'inline_query',
        'chat_member',
        'my_chat_member',
      ],
    }, () => {
      botReady = true;
      console.log('[OK] Telegram bot started (launch callback)');
    })
    .catch((err) => {
      console.error('[FAIL] Bot launch failed:', err.message);
      process.exit(1);
    });

  console.log('[OK] Bot launch initiated');
  try {
    await tgLog.info(
      'Bot launch initiated',
      {
        clan: config.clanTag,
        group: config.telegramGroupId,
        pollIdleMs: config.warPollIdleMs,
        pollActiveMs: config.warPollActiveMs,
        pollNearMs: config.warPollNearMs,
        maintenance: maintenance.isEnabled(),
        dbReady,
      },
      { module: 'Boot' }
    );
  } catch (e) {
    console.warn('[WARN] Boot log skipped:', e.message);
  }
  console.log(`[INFO] Owner ID: ${config.ownerTelegramId}`);
  console.log(`[INFO] Clan Tag: #${config.clanTag}`);
  console.log(`[INFO] Group ID: ${config.telegramGroupId || 'not set'}`);
  console.log(`[INFO] Log channel: ${config.logTelegramId || 'not set'}`);
  console.log(`[INFO] API Base: ${config.clashApiBaseUrl}`);
  console.log(`[INFO] DB ready: ${dbReady}`);
  console.log(
    `[INFO] Adaptive poll idle=${config.warPollIdleMs} active=${config.warPollActiveMs} near=${config.warPollNearMs}`
  );

  setTimeout(async () => {
    try {
      const ok = await tgLog.sendStartupBanner();
      if (!ok) {
        console.warn('[WARN] Startup log was not delivered');
      }
    } catch (e) {
      console.error('[WARN] Startup log error:', e.message);
    }
  }, 3000);

  setTimeout(() => {
    try {
      if (maintenance.isEnabled() || !dbReady) {
        stopWarMonitor();
        stopCapitalMonitor();
        console.log(
          `[INFO] Monitors NOT started (maintenance=${maintenance.isEnabled()} dbReady=${dbReady})`
        );
      } else {
        startWarMonitor(bot);
        startCapitalMonitor(bot);
        console.log('[OK] War + Capital monitors started');
      }
    } catch (e) {
      console.error('[FAIL] Monitor start:', e.message);
    }
  }, 4000);

  const stop = async (signal) => {
    console.log(`\nReceived ${signal}, shutting down...`);
    try {
      stopWarMonitor();
      stopCapitalMonitor();
    } catch (_) {}
    try {
      await tgLog.warn(`Shutting down (${signal})`, null, { module: 'Boot' });
    } catch (_) {}
    try {
      bot.stop(signal);
    } catch (_) {}
    server.close();
    try {
      await pool.end();
    } catch (_) {}
    process.exit(0);
  };

  process.once('SIGINT', () => stop('SIGINT'));
  process.once('SIGTERM', () => stop('SIGTERM'));
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
