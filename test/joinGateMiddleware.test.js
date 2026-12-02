/**
 * The gate middleware itself: does it let the right updates through, and does
 * it ever lock out the owner or a user whose check failed?
 */
require('./env');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jgm-'));
process.env.DATA_DIR = TMP;

require('./fake-db');
const store = require('../services/joinGateStore');
const gate = require('../services/joinGateService');
const middleware = require('../middleware/joinGate');
const config = require('../config');

const OWNER = Number(config.ownerTelegramId);

const chat = (over = {}) => ({
  id: '-1001234567890',
  type: 'channel',
  title: 'Announcements',
  username: 'ann',
  inviteLink: null,
  ...over,
});

/** Minimal ctx with the fields the middleware touches. */
function makeCtx({ userId = 555, text = '/war', telegram, callbackData } = {}) {
  const calls = { reply: [], edit: [], answered: 0 };
  return {
    calls,
    from: { id: userId },
    message: { text },
    callbackQuery: callbackData
      ? { data: callbackData, message: { chat: { id: 1 }, message_id: 2 } }
      : undefined,
    telegram,
    t: (key, params) => `${key}|${params?.chats ?? ''}`,
    reply: async (msg, opts) => {
      calls.reply.push({ msg, opts });
    },
    editMessageText: async (msg, opts) => {
      calls.edit.push({ msg, opts });
    },
    answerCbQuery: async () => {
      calls.answered += 1;
    },
  };
}

test.beforeEach(async () => {
  gate.clearCache();
  store.clearMem();
  fs.rmSync(store.FILE_PATH, { force: true });
  await store.writeState({ enabled: false, chats: [] });
  store.clearMem();
});

/** Writes config the way the middleware will read it (memory + file). */
async function configure(state) {
  await store.writeState(state);
  store.clearMem();
}

test('with the gate off, everything passes', async () => {
  await configure({ enabled: false, chats: [chat()] });
  const ctx = makeCtx({ telegram: { callApi: async () => ({ status: 'left' }) } });
  let reached = false;
  await middleware(ctx, async () => {
    reached = true;
  });
  assert.equal(reached, true);
  assert.equal(ctx.calls.reply.length, 0);
});

test('with the gate on and a member, the update passes', async () => {
  await configure({ enabled: true, chats: [chat()] });
  const ctx = makeCtx({ telegram: { callApi: async () => ({ status: 'member' }) } });
  let reached = false;
  await middleware(ctx, async () => {
    reached = true;
  });
  assert.equal(reached, true);
});

test('a non-member is blocked and told which chats to join', async () => {
  await configure({ enabled: true, chats: [chat({ title: 'MyChannel' })] });
  const ctx = makeCtx({ telegram: { callApi: async () => ({ status: 'left' }) } });
  let reached = false;
  await middleware(ctx, async () => {
    reached = true;
  });
  assert.equal(reached, false, 'must not reach the command');
  assert.equal(ctx.calls.reply.length, 1);
  assert.ok(ctx.calls.reply[0].msg.includes('MyChannel'));
});

test('the owner is never blocked, even when not a member', async () => {
  await configure({ enabled: true, chats: [chat()] });
  const ctx = makeCtx({
    userId: OWNER,
    telegram: { callApi: async () => ({ status: 'left' }) },
  });
  let reached = false;
  await middleware(ctx, async () => {
    reached = true;
  });
  assert.equal(reached, true, 'the owner must be able to fix a bad config');
});

test('the owner can always reach /joingate', async () => {
  await configure({ enabled: true, chats: [chat()] });
  const ctx = makeCtx({
    userId: OWNER,
    text: '/joingate',
    telegram: { callApi: async () => ({ status: 'left' }) },
  });
  let reached = false;
  await middleware(ctx, async () => {
    reached = true;
  });
  assert.equal(reached, true);
});

test('the recheck button is not swallowed by the gate', async () => {
  await configure({ enabled: true, chats: [chat()] });
  const ctx = makeCtx({
    callbackData: 'jg:recheck',
    telegram: { callApi: async () => ({ status: 'left' }) },
  });
  let reached = false;
  await middleware(ctx, async () => {
    reached = true;
  });
  assert.equal(reached, true, 'otherwise the button would loop forever');
});

test('a callback from a non-member is blocked and the spinner is stopped', async () => {
  await configure({ enabled: true, chats: [chat()] });
  const ctx = makeCtx({
    callbackData: 'war:enemy',
    telegram: { callApi: async () => ({ status: 'left' }) },
  });
  let reached = false;
  await middleware(ctx, async () => {
    reached = true;
  });
  assert.equal(reached, false);
  assert.equal(ctx.calls.answered, 1, 'the button spinner must not hang');
});

test('an API failure lets the user through (fail open)', async () => {
  await configure({ enabled: true, chats: [chat()] });
  const ctx = makeCtx({
    telegram: {
      callApi: async () => {
        const e = new Error('Internal Server Error');
        e.description = 'Internal Server Error';
        throw e;
      },
    },
  });
  let reached = false;
  await middleware(ctx, async () => {
    reached = true;
  });
  assert.equal(reached, true);
});

test('an update without a user is passed through', async () => {
  await configure({ enabled: true, chats: [chat()] });
  const ctx = makeCtx({ telegram: { callApi: async () => ({ status: 'left' }) } });
  ctx.from = undefined;
  let reached = false;
  await middleware(ctx, async () => {
    reached = true;
  });
  assert.equal(reached, true);
});

test('a blocked user pressing "I joined" is NOT told "owner only"', async () => {
  // Regression: the recheck handler used to sit behind the owner guard, so
  // every normal member who tapped the button got "owner only".
  await configure({ enabled: true, chats: [chat()] });
  let memberNow = false;
  const ctx = makeCtx({
    callbackData: 'jg:recheck',
    telegram: {
      callApi: async () => ({ status: memberNow ? 'member' : 'left' }),
    },
  });
  // The gate lets jg:recheck through to the handler.
  let reached = false;
  await middleware(ctx, async () => {
    reached = true;
  });
  assert.equal(reached, true);
});

test('the recheck handler itself is not owner-gated', async () => {
  await configure({ enabled: true, chats: [chat()] });
  const joingate = require('../commands/joingate');
  const ctx = makeCtx({
    userId: 999,
    callbackData: 'jg:recheck',
    telegram: { callApi: async () => ({ status: 'member' }) },
  });
  ctx.editMessageText = async (msg, opts) => {
    ctx.calls.edit.push({ msg, opts });
  };
  await joingate.joingateAction(ctx);
  const said = ctx.calls.edit.map((e) => e.msg).join(' | ');
  assert.ok(!said.includes('joingate.owner_only'), 'must not be owner-only');
  assert.ok(said.includes('joingate.recheck_done'), said);
});

/**
 * The reported bug: the owner's "check my membership" button worked once, then
 * the second tap threw
 *
 *   400: Bad Request: message is not modified: specified new message content
 *   and reply markup are exactly the same as a current content and reply
 *   markup of the message
 *
 * Telegram raises that whenever the panel text and keyboard are unchanged —
 * which is exactly what happens when you tap the same button twice without
 * changing anything. It is not a failure, and it must not escape to the global
 * error handler (which logs a red error and replies "something went wrong").
 */
test('tapping "check membership" twice does not throw or duplicate the panel', async () => {
  await configure({ enabled: true, chats: [chat({ title: 'MyChannel' })] });
  const joingate = require('../commands/joingate');

  const ctx = makeCtx({
    userId: OWNER,
    callbackData: 'jg:check',
    telegram: { callApi: async () => ({ status: 'member' }) },
  });
  // First tap: Telegram edits the message normally.
  ctx.editMessageText = async (msg, opts) => {
    ctx.calls.edit.push({ msg, opts });
  };

  await joingate.joingateAction(ctx);
  assert.equal(ctx.calls.edit.length, 1, 'first tap edits the panel');

  // Second tap: identical text and keyboard, so Telegram refuses the edit the
  // way telegraf surfaces it — a thrown error with a description.
  ctx.editMessageText = async () => {
    const err = new Error(
      '400: Bad Request: message is not modified: specified new message content and reply markup are exactly the same as a current content and reply markup of the message'
    );
    err.description = err.message;
    throw err;
  };

  // Must not throw.
  await joingate.joingateAction(ctx);

  // Must not spam a duplicate panel either — the screen already says it.
  assert.equal(ctx.calls.reply.length, 0, 'no duplicate panel on a no-op edit');
});

test('a genuine edit failure still falls back to a reply', async () => {
  await configure({ enabled: true, chats: [chat()] });
  const joingate = require('../commands/joingate');
  const ctx = makeCtx({
    userId: OWNER,
    callbackData: 'jg:check',
    telegram: { callApi: async () => ({ status: 'member' }) },
  });
  ctx.editMessageText = async () => {
    const err = new Error('400: Bad Request: message to edit not found');
    err.description = err.message;
    throw err;
  };

  await joingate.joingateAction(ctx);
  assert.equal(ctx.calls.reply.length, 1, 'the user must still see the result');
});

test('cleanup', () => {
  fs.rmSync(TMP, { recursive: true, force: true });
});
