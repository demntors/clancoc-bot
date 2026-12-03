/**
 * Force-join gate: store normalisation, membership status mapping, and the
 * fail-open rules. The membership check itself is exercised with a fake
 * telegram client so no network is involved.
 */
require('./env');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Point the store at a scratch dir before it is required.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jg-'));
process.env.DATA_DIR = TMP;

// The store now writes through to Postgres. Stub the db module before it is
// required so these tests stay offline; the file cache is still exercised.
require('./fake-db');
const store = require('../services/joinGateStore');
const gate = require('../services/joinGateService');

const chat = (over = {}) => ({
  id: '-1001234567890',
  type: 'channel',
  title: 'Announcements',
  username: 'myannouncements',
  inviteLink: null,
  ...over,
});

test('store normalises a chat id to a string and rejects junk', () => {
  assert.equal(store.normalizeChatId(-1001234567890), '-1001234567890');
  assert.equal(store.normalizeChatId(' -100123 '), '-100123');
  assert.equal(store.normalizeChatId('@channel'), null);
  assert.equal(store.normalizeChatId('abc'), null);
  assert.equal(store.normalizeChatId(null), null);
});

test('store maps telegram chat types to group/channel only', () => {
  assert.equal(store.normalizeChat(chat({ type: 'channel' })).type, 'channel');
  assert.equal(store.normalizeChat(chat({ type: 'group' })).type, 'group');
  assert.equal(store.normalizeChat(chat({ type: 'supergroup' })).type, 'group');
  assert.equal(store.normalizeChat(chat({ type: 'private' })), null);
});

test('store drops an invite link that is not a t.me url', () => {
  assert.equal(
    store.normalizeChat(chat({ inviteLink: 'javascript:alert(1)' })).inviteLink,
    null
  );
  assert.equal(
    store.normalizeChat(chat({ inviteLink: 'https://t.me/+abc' })).inviteLink,
    'https://t.me/+abc'
  );
});

test('writing the same chat twice keeps one entry', async () => {
  const s = await store.writeState({
    enabled: true,
    chats: [chat(), chat({ title: 'Renamed' })],
    updatedBy: 1,
  });
  assert.equal(s.chats.length, 1);
  assert.equal(s.chats[0].title, 'Renamed', 'last write wins');
});

test('a missing state file reads as disabled with no chats', () => {
  fs.rmSync(store.FILE_PATH, { force: true });
  store.clearMem();
  const s = store.readState();
  assert.equal(s.enabled, false);
  assert.deepEqual(s.chats, []);
});

test('a corrupt state file degrades to disabled instead of throwing', () => {
  fs.writeFileSync(store.FILE_PATH, '{not json', 'utf8');
  store.clearMem();
  const s = store.readState();
  assert.equal(s.enabled, false);
  assert.deepEqual(s.chats, []);
});

test('the gate is inert when enabled but nothing is configured', async () => {
  await store.writeState({ enabled: true, chats: [] });
  store.clearMem();
  assert.equal(gate.isEnabled(), false, 'enabled with no chats must not block');
  await store.writeState({ enabled: false, chats: [chat()] });
  store.clearMem();
  assert.equal(gate.isEnabled(), false, 'chats with the gate off must not block');
  await store.writeState({ enabled: true, chats: [chat()] });
  store.clearMem();
  assert.equal(gate.isEnabled(), true);
});

test('membership statuses map the way Telegram documents them', () => {
  assert.equal(gate.statusIsMember('creator'), true);
  assert.equal(gate.statusIsMember('administrator'), true);
  assert.equal(gate.statusIsMember('member'), true);
  assert.equal(gate.statusIsMember('restricted', true), true);
  assert.equal(gate.statusIsMember('restricted', false), false);
  assert.equal(gate.statusIsMember('left'), false);
  assert.equal(gate.statusIsMember('kicked'), false);
  assert.equal(gate.statusIsMember(undefined), false);
});

test('a member passes every configured chat', async () => {
  gate.clearCache();
  const tg = { callApi: async () => ({ status: 'member' }) };
  const res = await gate.checkMembership(tg, 42, [chat(), chat({ id: '-1002' })]);
  assert.equal(res.ok, true);
  assert.equal(res.failed.length, 0);
});

test('a non-member is reported per chat, not as a blanket failure', async () => {
  gate.clearCache();
  // Telegraf's signature is callApi(method, params) — the params object is the
  // *second* argument. Destructuring the first gives you the method name.
  const tg = {
    callApi: async (method, params) =>
      params.chat_id === '-1002' ? { status: 'left' } : { status: 'member' },
  };
  const res = await gate.checkMembership(tg, 42, [chat(), chat({ id: '-1002' })]);
  assert.equal(res.ok, false);
  assert.equal(res.failed.length, 1);
  assert.equal(res.failed[0].id, '-1002');
});

test('USER_NOT_PARTICIPANT counts as "not a member"', async () => {
  gate.clearCache();
  const tg = {
    callApi: async () => {
      const e = new Error('Bad Request: USER_NOT_PARTICIPANT');
      e.description = 'Bad Request: USER_NOT_PARTICIPANT';
      throw e;
    },
  };
  const res = await gate.checkMembership(tg, 42, [chat()]);
  assert.equal(res.ok, false);
  assert.equal(res.failed.length, 1);
});

test('an API error fails OPEN — a broken check must not lock users out', async () => {
  gate.clearCache();
  const tg = {
    callApi: async () => {
      const e = new Error('Internal Server Error');
      e.description = 'Internal Server Error';
      throw e;
    },
  };
  const res = await gate.checkMembership(tg, 42, [chat()]);
  assert.equal(res.ok, true, 'infrastructure errors pass the user through');
  assert.equal(res.errors.length, 1, 'but they are reported to the caller');
});

test('a bot that is not in the chat fails open, not closed', async () => {
  gate.clearCache();
  const tg = {
    callApi: async () => {
      const e = new Error('Forbidden: bot is not a member of the channel chat');
      e.description = 'Forbidden: bot is not a member of the channel chat';
      throw e;
    },
  };
  const res = await gate.checkMembership(tg, 42, [chat()]);
  assert.equal(res.ok, true);
  assert.equal(res.errors.length, 1);
});

test('a positive answer is cached, so repeat updates do not hit the API', async () => {
  gate.clearCache();
  let calls = 0;
  const tg = {
    callApi: async () => {
      calls += 1;
      return { status: 'member' };
    },
  };
  await gate.checkMembership(tg, 7, [chat()]);
  await gate.checkMembership(tg, 7, [chat()]);
  await gate.checkMembership(tg, 7, [chat()]);
  assert.equal(calls, 1, 'should have been answered from cache');
});

test('the cache is per user, not global', async () => {
  gate.clearCache();
  let calls = 0;
  const tg = {
    callApi: async () => {
      calls += 1;
      return { status: 'member' };
    },
  };
  await gate.checkMembership(tg, 1, [chat()]);
  await gate.checkMembership(tg, 2, [chat()]);
  assert.equal(calls, 2, 'two different users must both be checked');
});

test('the negative cache expires much sooner than the positive one', () => {
  assert.ok(
    gate.NEGATIVE_TTL_MS < gate.CACHE_TTL_MS,
    'someone who just joined must not wait the full positive TTL'
  );
});

/**
 * The reported bug: join -> confirmed -> leave, and the bot still lets them in.
 *
 * A positive answer was cached for 5 minutes and nothing invalidated it, so a
 * user who left kept full access until the entry expired. Leaving produces no
 * update the bot sees, so the only fixes are a short TTL and reacting to
 * `chat_member`.
 */
test('a user who leaves is re-checked instead of served from cache', async () => {
  gate.clearCache();
  let member = true;
  let calls = 0;
  const tg = {
    callApi: async () => {
      calls += 1;
      return { status: member ? 'member' : 'left' };
    },
  };

  const joined = await gate.checkMembership(tg, 99, [chat()]);
  assert.equal(joined.ok, true);
  assert.equal(calls, 1);

  // Second message: answered from cache, still allowed.
  const again = await gate.checkMembership(tg, 99, [chat()]);
  assert.equal(again.ok, true);
  assert.equal(calls, 1, 'the positive answer is cached');

  // The user leaves. Telegram tells us via chat_member; the cache must drop.
  gate.handleChatMemberUpdate({
    chat: { id: Number(chat().id) },
    new_chat_member: { user: { id: 99 }, status: 'left' },
  });

  member = false;
  const afterLeave = await gate.checkMembership(tg, 99, [chat()]);
  assert.equal(afterLeave.ok, false, 'a user who left must be blocked');
  assert.equal(calls, 2, 'the leave forced a real API call');
});

test('the positive cache is short enough that a missed update is bounded', () => {
  // Not the primary defence (chat_member is), but it caps the damage when the
  // bot is not an admin in the chat and never receives the leave update.
  assert.ok(
    gate.POSITIVE_TTL_MS <= 60 * 1000,
    `a positive answer must not live for minutes, got ${gate.POSITIVE_TTL_MS}ms`
  );
  assert.ok(gate.POSITIVE_TTL_MS < gate.CACHE_TTL_MS);
});

test('handleChatMemberUpdate ignores malformed updates', () => {
  assert.equal(gate.handleChatMemberUpdate(null), false);
  assert.equal(gate.handleChatMemberUpdate({}), false);
  assert.equal(gate.handleChatMemberUpdate({ chat: { id: 1 } }), false);
  assert.equal(
    gate.handleChatMemberUpdate({ new_chat_member: { user: { id: 5 } } }),
    false
  );
  assert.equal(
    gate.handleChatMemberUpdate({
      chat: { id: -100 },
      new_chat_member: { user: { id: 5 }, status: 'left' },
    }),
    true
  );
});

test('invalidateUser only drops that user, not everyone', async () => {
  gate.clearCache();
  let calls = 0;
  const tg = {
    callApi: async () => {
      calls += 1;
      return { status: 'member' };
    },
  };
  await gate.checkMembership(tg, 1, [chat()]);
  await gate.checkMembership(tg, 2, [chat()]);
  assert.equal(calls, 2);

  gate.invalidateUser(1);
  await gate.checkMembership(tg, 1, [chat()]); // re-checked
  await gate.checkMembership(tg, 2, [chat()]); // still cached
  assert.equal(calls, 3);
});

test('the gate keyboard links public chats and skips ones it cannot link', () => {
  const t = (k) => (k === 'joingate.btn_joined' ? 'I joined' : k);
  const kb = gate.buildGateKeyboard([
    chat({ id: '-1', title: 'Public', username: 'pub', inviteLink: null }),
    chat({ id: '-2', title: 'Private', username: null, inviteLink: 'https://t.me/+xyz' }),
    chat({ id: '-3', title: 'Unlinkable', username: null, inviteLink: null }),
  ], t);
  const urls = kb.inline_keyboard.flat().map((b) => b.url).filter(Boolean);
  assert.deepEqual(urls, ['https://t.me/pub', 'https://t.me/+xyz']);
  assert.ok(
    kb.inline_keyboard.flat().some((b) => b.callback_data === 'jg:recheck'),
    'there must be a way to re-check without leaving the chat'
  );
});

test('no linkable chats means no keyboard at all', () => {
  const kb = gate.buildGateKeyboard(
    [chat({ username: null, inviteLink: null })],
    (k) => k
  );
  assert.equal(kb, undefined);
});

test('the blocked message numbers each chat and names its kind', () => {
  const t = (key, params = {}) =>
    key === 'joingate.blocked'
      ? params.chats
      : key === 'joingate.kind_channel'
        ? 'Channel'
        : key === 'joingate.kind_group'
          ? 'Group'
          : key;

  const msg = gate.buildGateMessage(
    [
      chat({ id: '-1', title: 'Alpha', type: 'channel' }),
      chat({ id: '-2', title: 'Beta', type: 'group' }),
    ],
    t
  );
  assert.ok(msg.includes('1. Channel Alpha'));
  assert.ok(msg.includes('2. Group Beta'));
});

test('a public chat shows its @username so the user can find it', () => {
  const t = (key, params = {}) =>
    key === 'joingate.blocked' ? params.chats : key.split('.').pop();
  const msg = gate.buildGateMessage(
    [chat({ title: 'test', username: 'testchannel' })],
    t
  );
  assert.ok(msg.includes('@testchannel'), msg);
});

test('cleanup', () => {
  fs.rmSync(TMP, { recursive: true, force: true });
});
