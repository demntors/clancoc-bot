const crypto = require('crypto');
const config = require('../config');

/**
 * Validate Telegram Mini App initData (HMAC-SHA256).
 * @see https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 * @returns {{ ok: true, user: object|null, authDate: number, queryId: string|null } | { ok: false, error: string }}
 */
function validateInitData(initData, maxAgeSec = 86400) {
  if (!initData || typeof initData !== 'string') {
    return { ok: false, error: 'missing_init_data' };
  }

  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return { ok: false, error: 'missing_hash' };

  const entries = [];
  for (const [key, value] of params.entries()) {
    if (key === 'hash') continue;
    entries.push(`${key}=${value}`);
  }
  entries.sort();
  const dataCheckString = entries.join('\n');

  const secretKey = crypto
    .createHmac('sha256', 'WebAppData')
    .update(config.botToken)
    .digest();

  const calculated = crypto
    .createHmac('sha256', secretKey)
    .update(dataCheckString)
    .digest('hex');

  if (calculated !== hash) {
    return { ok: false, error: 'bad_hash' };
  }

  const authDate = Number(params.get('auth_date') || 0);
  if (!authDate || !Number.isFinite(authDate)) {
    return { ok: false, error: 'bad_auth_date' };
  }
  const age = Math.floor(Date.now() / 1000) - authDate;
  if (age > maxAgeSec || age < -60) {
    return { ok: false, error: 'expired' };
  }

  let user = null;
  const userRaw = params.get('user');
  if (userRaw) {
    try {
      user = JSON.parse(userRaw);
    } catch {
      user = null;
    }
  }

  return {
    ok: true,
    user,
    authDate,
    queryId: params.get('query_id') || null,
  };
}

module.exports = { validateInitData };
