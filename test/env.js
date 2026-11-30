/**
 * Loaded with `node --test --require ./test/env.js` (and imported first by
 * individual suites). config/index.js calls requireEnv() at module load and
 * throws when a value is missing, so every required key must exist before any
 * module under test is required.
 */
process.env.BOT_TOKEN = process.env.BOT_TOKEN || '123456789:TEST-TOKEN-not-real';
process.env.DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://user:pass@localhost:5432/testdb';
process.env.CLASH_API_TOKEN = process.env.CLASH_API_TOKEN || 'test-clash-token';
process.env.OWNER_TELEGRAM_ID = process.env.OWNER_TELEGRAM_ID || '1316483843';
process.env.CLAN_TAG = process.env.CLAN_TAG || '#2PP0JGV8Q';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';
process.env.LOG_TG_MIN_LEVEL = process.env.LOG_TG_MIN_LEVEL || 'error';
// Keep the logger quiet and offline: no Telegram channel during tests.
delete process.env.LOG_TELEGRAM_ID;
process.env.TELEGRAM_GROUP_ID = process.env.TELEGRAM_GROUP_ID || '';
