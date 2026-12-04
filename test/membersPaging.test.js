/**
 * Regression guard for the pagination path.
 *
 * The roster is sent as a rich message (HTML table). Editing it with plain
 * `editMessageText` replaces the table with a wall of text and the table never
 * comes back — tapping "back" then shows the mangled version too, because the
 * original message is gone. The edit must go through `editRichMessage`.
 *
 * The command's data sources are stubbed before it is required, so nothing
 * here touches the network or the database.
 */
require('./env');
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const CLAN = {
  memberList: Array.from({ length: 45 }, (_, i) => ({
    name: `Member${i}`,
    tag: `#TAG${i}`,
    townHallLevel: 15,
    trophies: 1000 + i,
    leagueTier: { name: 'Dragon 28' },
  })),
};

// Stub every outbound dependency of commands/members before requiring it.
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === '../api/clash') {
    return { getClan: async () => CLAN, getCurrentWar: async () => ({}) };
  }
  if (request === '../services/linkService') {
    return { getLinksForTags: async () => new Map() };
  }
  if (request === '../services/cwlService') {
    return { findOurCwlWar: async () => null };
  }
  if (request === '../commands/war') {
    return { resolveRegularWar: async () => null };
  }
  return originalLoad(request, parent, isMain);
};

const members = require('../commands/members');
const { membersPageAction } = members;
const { t } = require('../utils/i18n');

Module._load = originalLoad;

function makeCtx(data) {
  const calls = [];
  return {
    calls,
    lang: 'fa',
    callbackQuery: {
      data,
      message: { chat: { id: -1001234 }, message_id: 55 },
    },
    from: { id: 1316483843 },
    t: (key, params = {}) => t(key, { lng: 'fa', ...params }),
    answerCbQuery: async () => {},
    reply: async (text, extra) => {
      calls.push({ api: 'sendMessage', text, extra });
    },
    telegram: {
      callApi: async (api, payload) => {
        calls.push({ api, payload });
        return { message_id: 55 };
      },
      deleteMessage: async () => {
        calls.push({ api: 'deleteMessage' });
      },
    },
  };
}

test('paging edits the rich message, never replaces it with plain text', async () => {
  const ctx = makeCtx('mem:all:th:0:2');
  await membersPageAction(ctx);

  const apis = ctx.calls.map((c) => c.api);
  assert.ok(apis.includes('editRichMessage'), `expected editRichMessage, got ${apis}`);
  assert.ok(
    !apis.includes('editMessageText'),
    'editMessageText destroys the rich table'
  );
  assert.ok(!apis.includes('deleteMessage'), 'no delete on the happy path');
});

test('the edited page still carries the table markup and the buttons', async () => {
  const ctx = makeCtx('mem:all:th:0:2');
  await membersPageAction(ctx);

  const edit = ctx.calls.find((c) => c.api === 'editRichMessage');
  assert.ok(edit, 'no rich edit was made');
  assert.match(edit.payload.rich_message.html, /<table/);
  assert.equal(edit.payload.rich_message.is_rtl, true);
  assert.ok(edit.payload.reply_markup, 'buttons were dropped');
  const flat = edit.payload.reply_markup.inline_keyboard.flat();
  assert.ok(flat.some((b) => b.text === '🏠 همه اعضا'), 'home button missing');
});

test('page 2 shows different members than page 1', async () => {
  const ctx = makeCtx('mem:all:th:0:2');
  await membersPageAction(ctx);
  const html = ctx.calls.find((c) => c.api === 'editRichMessage').payload
    .rich_message.html;
  // 45 members, 20 per page: page 2 starts at index 20.
  assert.ok(html.includes('Member20'), 'page 2 must start at member 20');
  assert.ok(!html.includes('Member0<'), 'page 1 members must not be on page 2');
});

test('the noop button does nothing at all', async () => {
  const ctx = makeCtx('mem:noop');
  await membersPageAction(ctx);
  assert.deepEqual(ctx.calls, []);
});

test('a "not modified" reply is swallowed, not retried as plain text', async () => {
  const ctx = makeCtx('mem:all:th:0:2');
  ctx.telegram.callApi = async (api) => {
    if (api === 'editRichMessage') {
      throw new Error('400: Bad Request: message is not modified');
    }
    return {};
  };
  await membersPageAction(ctx);
  assert.deepEqual(ctx.calls, []);
});
