/**
 * /help must not drift away from the bot.
 *
 * Two kinds of drift matter:
 *   1. a topic with no text, which renders the raw key to the user
 *   2. a registered command that help never mentions, which is how the old
 *      one-block help went stale in the first place
 */
require('./env');

const test = require('node:test');
const assert = require('node:assert');

const {
  TOPICS,
  TOPIC_IDS,
  resolveTopic,
  topicVisible,
  buildHelpKeyboard,
  topicsFor,
} = require('../services/helpTopics');
const { t } = require('../utils/i18n');
const helpCommand = require('../commands/help');
const { helpAction } = helpCommand;

const LANGS = ['fa', 'en'];

test('every topic has text in both languages', () => {
  for (const lang of LANGS) {
    for (const topic of TOPICS) {
      const body = t(`help.body_${topic.id}`, { lng: lang });
      assert.notEqual(body, `help.body_${topic.id}`, `missing ${lang} body ${topic.id}`);
      assert.ok(body.length > 80, `${lang}/${topic.id} looks too thin to be useful`);
      // Every body must name at least one real command.
      assert.match(body, /\/[a-z]+/, `${lang}/${topic.id} documents no command`);
    }
  }
});

test('every topic has a button label in both languages', () => {
  for (const lang of LANGS) {
    for (const topic of TOPICS) {
      const label = t(topic.key, { lng: lang });
      assert.notEqual(label, topic.key, `missing ${lang} label for ${topic.id}`);
    }
  }
});

test('the index and back label exist in both languages', () => {
  for (const lang of LANGS) {
    for (const key of ['help.home', 'help.home_owner', 'help.back']) {
      assert.notEqual(t(key, { lng: lang }), key, `missing ${lang} ${key}`);
    }
  }
});

test('no topic renders a broken placeholder', () => {
  for (const lang of LANGS) {
    for (const topic of TOPICS) {
      const body = t(`help.body_${topic.id}`, { lng: lang });
      assert.ok(!body.includes('{{'), `${lang}/${topic.id} has an unfilled placeholder`);
    }
  }
});

test('every command registered on the bot is reachable from help', () => {
  // Read the registrations straight out of the bot wiring so this test fails
  // when someone adds a command and forgets the help text.
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'bot', 'index.js'),
    'utf8'
  );
  const commands = new Set();
  for (const m of src.matchAll(/bot\.command\(\s*'([a-z]+)'/g)) {
    commands.add(m[1]);
  }
  assert.ok(commands.size > 10, 'expected to find the bot command list');

  const corpus = LANGS.map((lang) =>
    [t('help.home', { lng: lang }), t('help.home_owner', { lng: lang })]
      .concat(TOPICS.map((topic) => t(`help.body_${topic.id}`, { lng: lang })))
      .join('\n')
  ).join('\n');

  // Commands deliberately left out of the member-facing index: the owner area
  // covers them and the index would otherwise be noise.
  const intentionallyHidden = new Set(['start', 'help', 'panel', 'settings']);

  const missing = [...commands].filter(
    (name) => !intentionallyHidden.has(name) && !corpus.includes(`/${name}`)
  );
  assert.deepEqual(missing, [], `commands never mentioned in help: ${missing.join(', ')}`);
});

test('every string the help bodies quote is a real command', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'bot', 'index.js'),
    'utf8'
  );
  const registered = new Set();
  for (const m of src.matchAll(/bot\.command\(\s*'([a-z]+)'/g)) {
    registered.add(m[1]);
  }
  registered.add('help');

  for (const lang of LANGS) {
    for (const topic of TOPICS) {
      const body = t(`help.body_${topic.id}`, { lng: lang });
      for (const m of body.matchAll(/<code>\/([a-z]+)/g)) {
        assert.ok(
          registered.has(m[1]),
          `${lang}/${topic.id} documents /${m[1]}, which is not a registered command`
        );
      }
    }
  }
});

test('/help with no argument returns the index and a keyboard', async () => {
  let sent = null;
  const ctx = {
    from: { id: 1 },
    lang: 'fa',
    message: { text: '/help' },
    reply: async (text, extra) => {
      sent = { text, extra };
    },
  };
  await helpCommand(ctx);
  assert.ok(sent.text.startsWith('📖'));
  // A non-owner gets every topic except the owner-only one.
  const buttons = sent.extra.reply_markup.inline_keyboard.flat();
  assert.equal(buttons.length, topicsFor(false).length);
});

test('/help <command> jumps straight to the matching topic', async () => {
  let sent = null;
  const ctx = {
    from: { id: 1 },
    lang: 'fa',
    message: { text: '/help members' },
    reply: async (text, extra) => {
      sent = { text, extra };
    },
  };
  await helpCommand(ctx);
  assert.match(sent.text, /members/);
  // The deep-linked page must offer a way back.
  const buttons = sent.extra.reply_markup.inline_keyboard.flat();
  assert.equal(buttons[0].callback_data, 'help:home');
});

test('an unknown argument falls back to the index instead of an error', async () => {
  let sent = null;
  const ctx = {
    from: { id: 1 },
    lang: 'fa',
    message: { text: '/help nonsense' },
    reply: async (text, extra) => {
      sent = { text, extra };
    },
  };
  await helpCommand(ctx);
  assert.equal(
    sent.extra.reply_markup.inline_keyboard.flat().length,
    topicsFor(false).length
  );
});

test('aliases map to the topic that documents them', () => {
  assert.equal(resolveTopic('members'), 'clan');
  assert.equal(resolveTopic('cwl'), 'war');
  assert.equal(resolveTopic('raid'), 'capital');
  assert.equal(resolveTopic('joingate'), 'owner');
  assert.equal(resolveTopic('/members'), 'clan');
  assert.equal(resolveTopic('MEMBERS'), 'clan');
  assert.equal(resolveTopic(''), null);
  assert.equal(resolveTopic('nonsense'), null);
});

test('the owner topic is hidden from non-owners', () => {
  assert.equal(topicVisible('owner', false), false);
  assert.equal(topicVisible('owner', true), true);
  assert.equal(topicVisible('war', false), true);

  const userButtons = buildHelpKeyboard(false, 'fa').inline_keyboard.flat();
  const ownerButtons = buildHelpKeyboard(true, 'fa').inline_keyboard.flat();
  assert.equal(userButtons.length, TOPICS.length - 1);
  assert.equal(ownerButtons.length, TOPICS.length);
  assert.ok(!userButtons.some((b) => b.callback_data === 'help:owner'));
});

test('a non-owner tapping an owner callback gets the index, not the content', async () => {
  const owner = require('../config').ownerTelegramId;
  let edited = null;
  const ctx = {
    from: { id: Number(owner) + 1 },
    lang: 'fa',
    callbackQuery: { data: 'help:owner' },
    answerCbQuery: async () => {},
    editMessageText: async (text, extra) => {
      edited = { text, extra };
    },
  };
  await helpAction(ctx);
  assert.ok(!edited.text.includes('ابزارهای مالک'));
  assert.equal(
    edited.extra.reply_markup.inline_keyboard.flat().length,
    topicsFor(false).length
  );
});

test('tapping a topic button shows its body with a back button', async () => {
  let edited = null;
  const ctx = {
    from: { id: 1 },
    lang: 'en',
    callbackQuery: { data: 'help:accounts' },
    answerCbQuery: async () => {},
    editMessageText: async (text, extra) => {
      edited = { text, extra };
    },
  };
  await helpAction(ctx);
  assert.match(edited.text, /API Token/);
  assert.equal(
    edited.extra.reply_markup.inline_keyboard[0][0].callback_data,
    'help:home'
  );
});

test('tapping the same button twice does not throw on "not modified"', async () => {
  const ctx = {
    from: { id: 1 },
    lang: 'fa',
    callbackQuery: { data: 'help:war' },
    answerCbQuery: async () => {},
    editMessageText: async () => {
      throw new Error('400: Bad Request: message is not modified');
    },
  };
  await assert.doesNotReject(() => helpAction(ctx));
});

test('the back button returns to the index', async () => {
  let edited = null;
  const ctx = {
    from: { id: 1 },
    lang: 'fa',
    callbackQuery: { data: 'help:home' },
    answerCbQuery: async () => {},
    editMessageText: async (text, extra) => {
      edited = { text, extra };
    },
  };
  await helpAction(ctx);
  assert.ok(edited.text.startsWith('📖'));
  assert.equal(
    edited.extra.reply_markup.inline_keyboard.flat().length,
    topicsFor(false).length
  );
});

test('topic ids are unique and stable enough for callback data', () => {
  assert.equal(new Set(TOPIC_IDS).size, TOPIC_IDS.length);
  for (const id of TOPIC_IDS) {
    assert.match(id, /^[a-z]+$/);
    // Telegram caps callback_data at 64 bytes; `help:` plus the id must fit.
    assert.ok(`help:${id}`.length <= 64);
  }
});
