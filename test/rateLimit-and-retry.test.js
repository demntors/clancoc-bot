require('./env');
const test = require('node:test');
const assert = require('node:assert/strict');

const { checkCommandLimit } = require('../utils/commandRateLimit');
const { getRetryAfterMs, isRetryableTelegramError, withTelegramRetry } = require('../utils/telegramSafe');

const OPTS = { limit: 3, windowMs: 60_000, isOwner: false };

test('the owner is exempt from command limits', () => {
  for (let i = 0; i < 100; i++) {
    const r = checkCommandLimit('owner-1', 'war', { ...OPTS, isOwner: true });
    assert.equal(r.allowed, true);
    assert.equal(r.retryAfterSec, 0);
  }
});

test('a user gets exactly `limit` calls inside the window', () => {
  const user = 'limit-user';
  const cmd = 'war';
  const first = checkCommandLimit(user, cmd, OPTS);
  assert.equal(first.allowed, true);
  assert.equal(first.remaining, 2);

  assert.equal(checkCommandLimit(user, cmd, OPTS).remaining, 1);
  assert.equal(checkCommandLimit(user, cmd, OPTS).remaining, 0);

  const blocked = checkCommandLimit(user, cmd, OPTS);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
  assert.ok(blocked.retryAfterSec > 0, 'must tell the user when to retry');
  assert.ok(blocked.retryAfterSec <= 60);
});

test('limits are per (command, user) pair, not global', () => {
  const user = 'multi-cmd';
  // Exhaust `war`.
  for (let i = 0; i < OPTS.limit; i++) checkCommandLimit(user, 'war', OPTS);
  assert.equal(checkCommandLimit(user, 'war', OPTS).allowed, false);

  // A different command from the same user still works.
  assert.equal(checkCommandLimit(user, 'clan', OPTS).allowed, true);
});

test('one user exhausting a command does not block another user', () => {
  const cmd = 'cwl';
  for (let i = 0; i < OPTS.limit; i++) checkCommandLimit('user-a', cmd, OPTS);
  assert.equal(checkCommandLimit('user-a', cmd, OPTS).allowed, false);
  assert.equal(checkCommandLimit('user-b', cmd, OPTS).allowed, true);
});

test('the window slides: calls older than windowMs stop counting', () => {
  const user = 'slide-user';
  const cmd = 'clan';
  const opts = { limit: 2, windowMs: 40, isOwner: false };
  // Drive a fake clock instead of sleeping. A real `setTimeout(60)` here has
  // been observed taking 36 s on a loaded host, which pushed the hits out of
  // the window and flipped `allowed` to true.
  const t0 = 1_000_000;

  assert.equal(checkCommandLimit(user, cmd, opts, t0).allowed, true);
  assert.equal(checkCommandLimit(user, cmd, opts, t0).allowed, true);
  assert.equal(checkCommandLimit(user, cmd, opts, t0).allowed, false);

  // Still inside the window at +39ms.
  assert.equal(checkCommandLimit(user, cmd, opts, t0 + 39).allowed, false);
  // Past it at +41ms.
  assert.equal(checkCommandLimit(user, cmd, opts, t0 + 41).allowed, true);
});

test('retryAfterSec shrinks as the oldest hit ages out', () => {
  const user = 'retry-user';
  const cmd = 'war';
  const opts = { limit: 1, windowMs: 200, isOwner: false };
  const t0 = 2_000_000;

  checkCommandLimit(user, cmd, opts, t0);
  const blocked = checkCommandLimit(user, cmd, opts, t0);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSec, 1); // 200ms remaining, rounded up

  const later = checkCommandLimit(user, cmd, opts, t0 + 120);
  assert.equal(later.allowed, false);
  assert.ok(
    later.retryAfterSec <= blocked.retryAfterSec,
    `retryAfter should not grow: ${later.retryAfterSec} > ${blocked.retryAfterSec}`
  );
});

test('isRetryableTelegramError only accepts transient failures', () => {
  assert.equal(isRetryableTelegramError({ response: { error_code: 429 } }), true);
  assert.equal(isRetryableTelegramError({ code: 503 }), true);
  assert.equal(isRetryableTelegramError({ message: 'socket hang up' }), true);
  assert.equal(isRetryableTelegramError({ message: 'ECONNRESET' }), true);

  // Permanent errors must not be retried.
  assert.equal(isRetryableTelegramError({ response: { error_code: 400 } }), false);
  assert.equal(isRetryableTelegramError({ response: { error_code: 403 } }), false);
  assert.equal(isRetryableTelegramError({ message: 'chat not found' }), false);
});

test('429 honours the API-provided retry_after instead of backoff', () => {
  const ms = getRetryAfterMs({ parameters: { retry_after: 7 } }, 1);
  assert.equal(ms, 7000);
});

test('backoff grows with the attempt and is capped at 15s', () => {
  assert.equal(getRetryAfterMs({}, 1), 1000);
  assert.equal(getRetryAfterMs({}, 2), 2000);
  assert.equal(getRetryAfterMs({}, 3), 4000);
  assert.equal(getRetryAfterMs({}, 10), 15000);
});

test('withTelegramRetry retries transient errors then succeeds', async () => {
  let calls = 0;
  const fn = async () => {
    calls += 1;
    if (calls < 3) {
      const e = new Error('flaky');
      e.code = 503;
      throw e;
    }
    return 'ok';
  };

  const out = await withTelegramRetry(fn, { maxRetries: 5 });
  assert.equal(out, 'ok');
  assert.equal(calls, 3);
});

test('withTelegramRetry does not retry permanent errors', async () => {
  let calls = 0;
  const fn = async () => {
    calls += 1;
    const e = new Error('bad request');
    e.response = { error_code: 400 };
    throw e;
  };

  await assert.rejects(() => withTelegramRetry(fn, { maxRetries: 5 }), /bad request/);
  assert.equal(calls, 1, 'a 400 must be attempted exactly once');
});

test('withTelegramRetry gives up after maxRetries', async () => {
  let calls = 0;
  const fn = async () => {
    calls += 1;
    const e = new Error('down');
    e.code = 503;
    throw e;
  };

  await assert.rejects(() => withTelegramRetry(fn, { maxRetries: 2 }), /down/);
  assert.equal(calls, 2);
});
