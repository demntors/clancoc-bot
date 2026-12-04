/**
 * Registry for the /help topics.
 *
 * Kept here rather than inside the command so the keyboard, the
 * `/help <topic>` parser and the callback handler all read one list. Adding a
 * topic is one entry plus two locale strings; the help test fails if a topic is
 * missing text or a registered bot command never appears in help.
 */

const { t } = require('../utils/i18n');

/**
 * `id` doubles as the locale key suffix (`help.body.<id>`) and the callback
 * payload (`help:<id>`), so it must stay in sync with the action regex.
 */
const TOPICS = [
  { id: 'war', emoji: '⚔️', key: 'help.topic_war' },
  { id: 'clan', emoji: '🏰', key: 'help.topic_clan' },
  { id: 'capital', emoji: '🏛', key: 'help.topic_capital' },
  { id: 'accounts', emoji: '🔗', key: 'help.topic_accounts' },
  { id: 'report', emoji: '📊', key: 'help.topic_report' },
  { id: 'settings', emoji: '⚙️', key: 'help.topic_settings' },
  { id: 'owner', emoji: '🔧', key: 'help.topic_owner', ownerOnly: true },
];

const TOPIC_IDS = TOPICS.map((topic) => topic.id);

/**
 * Command names that map onto a topic, so `/help members` works instead of
 * only the topic id. Keeps the "just tell me about this command" path natural.
 */
const ALIASES = {
  cwl: 'war',
  members: 'clan',
  player: 'clan',
  raid: 'capital',
  link: 'accounts',
  unlink: 'accounts',
  unlinkall: 'accounts',
  myaccounts: 'accounts',
  setting: 'settings',
  settings: 'settings',
  app: 'settings',
  panel: 'settings',
  status: 'owner',
  maintenance: 'owner',
  joingate: 'owner',
  testnotify: 'owner',
  testlog: 'owner',
  testw: 'owner',
};

function isOwnerTopic(topic) {
  return Boolean(topic && topic.ownerOnly);
}

function topicsFor(isOwner) {
  return TOPICS.filter((topic) => !isOwnerTopic(topic) || isOwner);
}

function isTopicId(id) {
  return TOPIC_IDS.includes(id);
}

function topicById(id) {
  return TOPICS.find((topic) => topic.id === id) || null;
}

/** Owner-only topics must not be reachable by a stale button for a non-owner. */
function topicVisible(id, isOwner) {
  const topic = topicById(id);
  if (!topic) return false;
  return !isOwnerTopic(topic) || Boolean(isOwner);
}

/**
 * Resolve a `/help` argument to a topic id.
 *
 * Returns null when there is no argument or the argument is unknown, which is
 * the caller's signal to show the main menu: a typo should still land the user
 * somewhere useful rather than on an error.
 */
function resolveTopic(raw) {
  const s = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^\/+/, '');
  if (!s) return null;
  if (isTopicId(s)) return s;
  if (Object.prototype.hasOwnProperty.call(ALIASES, s)) return ALIASES[s];
  return null;
}

function buildHelpKeyboard(isOwner, lang) {
  const list = topicsFor(isOwner);
  const rows = [];
  for (let i = 0; i < list.length; i += 2) {
    rows.push(
      list.slice(i, i + 2).map((topic) => ({
        text: `${topic.emoji} ${t(topic.key, { lng: lang })}`,
        callback_data: `help:${topic.id}`,
      }))
    );
  }
  return rows.length ? { inline_keyboard: rows } : undefined;
}

function backKeyboard(lang) {
  return {
    inline_keyboard: [
      [{ text: t('help.back', { lng: lang }), callback_data: 'help:home' }],
    ],
  };
}

module.exports = {
  TOPICS,
  TOPIC_IDS,
  ALIASES,
  topicsFor,
  isTopicId,
  topicById,
  topicVisible,
  resolveTopic,
  buildHelpKeyboard,
  backKeyboard,
};
