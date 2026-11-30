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
let dbReady = false;

process.on('unhandledRejection', (reason) => {
  console.error('[FATAL] unhandledRejection:', reason);
  try {
    tgLog.error('unhandledRejection', String(reason?.stack || reason), { module: 'Process' }).catch(() => {});
  } catch (_) {}
});

process.on('uncaughtException', (err) => {
  console.error('[FATAL] uncaughtException:', err);
  try {
    tgLog.error('uncaughtException', String(err?.stack || err), { module: 'Process' }).catch(() => {});
  } catch (_) {}
  setTimeout(() => process.exit(1), 1000);
});

// Full index restored in follow-up if this is incomplete — see index.boot.js pattern
require('./index.main.js');
