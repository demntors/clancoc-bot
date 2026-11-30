require('./env');
const test = require('node:test');
const assert = require('node:assert/strict');

const { getCache, setCache, clearCache } = require('../utils/ttlCache');

test('setCache then getCache returns the stored value', () => {
  clearCache();
  setCache('k1', { a: 1 }, 60_000);
  assert.deepEqual(getCache('k1'), { a: 1 });
});

test('getCache returns null for a missing key', () => {
  clearCache();
  assert.equal(getCache('nope'), null);
});

test('getCache returns null once the TTL elapsed', async () => {
  clearCache();
  setCache('short', 'v', 10);
  assert.equal(getCache('short'), 'v');
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(getCache('short'), null);
});

test('an expired entry is evicted, not just hidden', async () => {
  clearCache();
  setCache('gone', 1, 5);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(getCache('gone'), null);
  // Second read must also be null (proves the key is gone, not re-evaluated).
  assert.equal(getCache('gone'), null);
});

test('setCache overwrites an existing key', () => {
  clearCache();
  setCache('k', 'first', 60_000);
  setCache('k', 'second', 60_000);
  assert.equal(getCache('k'), 'second');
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
