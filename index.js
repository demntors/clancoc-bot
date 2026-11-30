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

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&')
    .replace(/</g, '<')
    .replace(/>/g, '>')
    .replace(/"/g, '"');
}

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
