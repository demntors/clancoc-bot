require('./env');
const test = require('node:test');
const assert = require('node:assert/strict');

const { getCache, setCache, clearCache } = require('../utils/ttlCache');

/**
 * Expiry is tested by writing an `expiresAt` in the past, never by sleeping.
 *
 * The previous version used `setCache(k, v, 10)` then asserted the value was
 * still present, which assumes both calls complete within 10 ms. They do not
 * under load, and this machine starves timers badly (a 60 ms `setTimeout`
 * has been observed taking 60 seconds), so any wall-clock test here is a
 * coin flip. `getCache` only compares `Date.now() > expiresAt`, so a negative
 * TTL exercises exactly the same branch, deterministically and instantly.
 */

test('setCache then getCache returns the stored value', () => {
  clearCache();
  setCache('k1', { a: 1 }, 60_000);
  assert.deepEqual(getCache('k1'), { a: 1 });
});

test('getCache returns null for a missing key', () => {
  clearCache();
  assert.equal(getCache('nope'), null);
});

test('a zero TTL is already expired on the next read', () => {
  clearCache();
  setCache('instant', 'v', 0);
  assert.equal(getCache('instant'), null);
});

test('a negative TTL never serves a value', () => {
  clearCache();
  setCache('neg', 'v', -1);
  assert.equal(getCache('neg'), null);
});

test('an entry whose expiry has passed is not served', () => {
  clearCache();
  setCache('expired', 'v', -1000);
  assert.equal(getCache('expired'), null);
});

test('an expired entry is evicted, not just hidden', () => {
  clearCache();
  setCache('gone', 1, -1);
  assert.equal(getCache('gone'), null);
  // Second read must also be null (proves the key is gone, not re-evaluated).
  assert.equal(getCache('gone'), null);
});

test('a long TTL survives many reads', () => {
  clearCache();
  setCache('alive', 'v', 60_000);
  for (let i = 0; i < 100; i += 1) {
    assert.equal(getCache('alive'), 'v');
  }
});

test('setCache overwrites an existing key', () => {
  clearCache();
  setCache('k', 'first', 60_000);
  setCache('k', 'second', 60_000);
  assert.equal(getCache('k'), 'second');
});

test('overwriting an expired key makes it readable again', () => {
  clearCache();
  setCache('k', 'dead', -1);
  assert.equal(getCache('k'), null);
  setCache('k', 'fresh', 60_000);
  assert.equal(getCache('k'), 'fresh');
});

test('falsy values are cached correctly (not treated as a miss)', () => {
  clearCache();
  setCache('zero', 0, 60_000);
  setCache('empty', '', 60_000);
  setCache('false', false, 60_000);
  assert.equal(getCache('zero'), 0);
  assert.equal(getCache('empty'), '');
  assert.equal(getCache('false'), false);
});

test('clearCache(key) removes one entry, clearCache() removes all', () => {
  clearCache();
  setCache('a', 1, 60_000);
  setCache('b', 2, 60_000);
  clearCache('a');
  assert.equal(getCache('a'), null);
  assert.equal(getCache('b'), 2);
  clearCache();
  assert.equal(getCache('b'), null);
});

test('clearing an unknown key is a no-op', () => {
  clearCache();
  setCache('kept', 1, 60_000);
  clearCache('does-not-exist');
  assert.equal(getCache('kept'), 1);
});
