/**
 * Injects a fake `database` module into the require cache so services that
 * import the pg pool can be loaded without a real Postgres connection.
 *
 * Usage:
 *   const db = require('./fake-db');
 *   db.setRows([{ settings_json: {...} }]);
 *   const svc = require('../services/settingsService');
 */
const path = require('path');

const dbPath = require.resolve('../database');

const state = { rows: [], error: null, calls: [] };

const fake = {
  pool: { query: async () => ({ rows: [], rowCount: 0 }) },
  query: async (text, params) => {
    state.calls.push({ text, params });
    if (state.error) throw state.error;
    return { rows: state.rows, rowCount: state.rows.length };
  },
  getClient: async () => ({
    query: async () => ({ rows: [], rowCount: 0 }),
    release: () => {},
  }),
  getQueryCount: () => 0,
  resetQueryCount: () => 0,
  isRetryableDbError: () => false,
};

require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: fake,
  children: [],
  paths: [],
};

module.exports = {
  setRows(rows) {
    state.rows = rows || [];
  },
  failWith(err) {
    state.error = err;
  },
  reset() {
    state.rows = [];
    state.error = null;
    state.calls = [];
  },
  calls() {
    return state.calls;
  },
};
