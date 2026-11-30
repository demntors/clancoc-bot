require('./env');
const test = require('node:test');
const assert = require('node:assert/strict');

const { singleflight } = require('../utils/singleflight');

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

test('concurrent calls with the same key share one execution', async () => {
  let runs = 0;
  const fn = async () => {
    runs += 1;
    await tick(20);
    return 'result';
  };

  const [a, b, c] = await Promise.all([
    singleflight('same', fn),
    singleflight('same', fn),
    singleflight('same', fn),
  ]);

  assert.equal(runs, 1, 'fn must run exactly once');
  assert.equal(a, 'result');
  assert.equal(b, 'result');
  assert.equal(c, 'result');
});

test('different keys do not share an execution', async () => {
  let runs = 0;
  const fn = async () => {
    runs += 1;
    await tick(10);
    return runs;
  };

  await Promise.all([singleflight('a', fn), singleflight('b', fn)]);
  assert.equal(runs, 2);
});

test('after a call settles, the key can be used again', async () => {
  let runs = 0;
  const fn = async () => {
    runs += 1;
    return runs;
  };

  assert.equal(await singleflight('seq', fn), 1);
  assert.equal(await singleflight('seq', fn), 2);
});

test('a rejected call propagates the error to every waiter', async () => {
  const boom = new Error('boom');
  const fn = async () => {
    await tick(10);
    throw boom;
  };

  const results = await Promise.allSettled([
    singleflight('err', fn),
    singleflight('err', fn),
  ]);

  assert.equal(results[0].status, 'rejected');
  assert.equal(results[1].status, 'rejected');
  assert.equal(results[0].reason, boom);
  assert.equal(results[1].reason, boom);
});

test('the key is released even when the call throws (finally path)', async () => {
  // If the inflight entry leaked, the second call would resolve to the stale
  // rejected promise instead of running again.
  const fail = async () => {
    throw new Error('first');
  };
  await assert.rejects(() => singleflight('leak', fail), /first/);

  const ok = async () => 'recovered';
  assert.equal(await singleflight('leak', ok), 'recovered');
});

test('a synchronously-throwing fn does not wedge the key', async () => {
  // fn that throws before its first await still returns a promise from the
  // async wrapper, so the wrapper must reject rather than throw synchronously.
  const syncThrow = () => {
    throw new Error('sync');
  };
  await assert.rejects(() => singleflight('sync', syncThrow), /sync/);
  assert.equal(await singleflight('sync', async () => 'fine'), 'fine');
});
