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

const bootAt = Date.now();
let botReady = false;
/** true when DB is reachable after boot attempts */
let dbReady = false;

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

      // Static assets: /miniapp/app.css, /miniapp/app.js, ...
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

      if (method === 'GET' && (url === '/' || url === '/health')) {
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

  server.listen(port, '0.0.0.0', () => {
    console.log(`[OK] Health server listening on port ${port}`);
    console.log('[OK] Mini App: /miniapp  API: /api/miniapp/dashboard');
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
  tgLog.setBot(bot);
  maintenance.setBot(bot);

  bot
    .launch(() => {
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
