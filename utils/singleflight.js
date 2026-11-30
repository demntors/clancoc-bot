/**
 * درخواست‌های هم‌زمان با کلید یکسان را به یک Promise مشترک تبدیل می‌کند.
 *
 * The in-flight entry is registered *before* fn() runs. Registering it after
 * (the previous shape) broke whenever fn() threw synchronously: the `finally`
 * deleted a key that had not been set yet, then the already-rejected promise
 * was stored and never removed — wedging that cache key for the process
 * lifetime, so every later call for the same key replayed the old error.
 */
const inflight = new Map();

function singleflight(key, fn) {
  const existing = inflight.get(key);
  if (existing) return existing;

  // Promise.resolve().then() defers fn() by one microtask, so the entry is
  // always in the map before any cleanup can run, and a sync throw becomes a
  // rejection instead of escaping the call.
  const promise = Promise.resolve()
    .then(() => fn())
    .finally(() => {
      inflight.delete(key);
    });

  inflight.set(key, promise);
  return promise;
}

module.exports = { singleflight };
