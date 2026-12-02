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

test.beforeEach(() => {
  gate.clearCache();
  fs.rmSync(store.FILE_PATH, { force: true });
});

test('with the gate off, everything passes', async () => {
  store.writeState({ enabled: false, chats: [chat()] });
  const ctx = makeCtx({ telegram: { callApi: async () => ({ status: 'left' }) } });
  let reached = false;
  await middleware(ctx, async () => {
    reached = true;
  });
  assert.equal(reached, true);
  assert.equal(ctx.calls.reply.length, 0);
});

test('with the gate on and a member, the update passes', async () => {
  store.writeState({ enabled: true, chats: [chat()] });
  const ctx = makeCtx({ telegram: { callApi: async () => ({ status: 'member' }) } });
  let reached = false;
  await middleware(ctx, async () => {
    reached = true;
  });
  assert.equal(reached, true);
});

test('a non-member is blocked and told which chats to join', async () => {
  store.writeState({ enabled: true, chats: [chat({ title: 'MyChannel' })] });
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
  store.writeState({ enabled: true, chats: [chat()] });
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
  store.writeState({ enabled: true, chats: [chat()] });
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
  store.writeState({ enabled: true, chats: [chat()] });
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
  store.writeState({ enabled: true, chats: [chat()] });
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
  store.writeState({ enabled: true, chats: [chat()] });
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
  store.writeState({ enabled: true, chats: [chat()] });
  const ctx = makeCtx({ telegram: { callApi: async () => ({ status: 'left' }) } });
  ctx.from = undefined;
  let reached = false;
  await middleware(ctx, async () => {
    reached = true;
  });
  assert.equal(reached, true);
});

test('cleanup', () => {
  fs.rmSync(TMP, { recursive: true, force: true });
});
