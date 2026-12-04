/**
 * /help — topic browser.
 *
 * The previous version printed every command in one wall of text, which meant
 * the actual behaviour (which filters /members takes, when a reminder fires,
 * what /link needs) was never documented. Now index → topic → back, with
 * `/help <command>` jumping straight to the right topic.
 *
 * Topics live in services/helpTopics.js so the parser, the keyboard and this
 * handler cannot drift apart.
 */
const config = require('../config');
const { t } = require('../utils/i18n');
const {
  resolveTopic,
  topicVisible,
  topicById,
  buildHelpKeyboard,
  backKeyboard,
} = require('../services/helpTopics');

const HTML = { parse_mode: 'HTML', disable_web_page_preview: true };

function isOwner(ctx) {
  const id = ctx.from?.id;
  return id != null && Number(id) === Number(config.ownerTelegramId);
}

function langOf(ctx) {
  return ctx.lang || 'fa';
}

/** The index: one line per area, so the menu itself explains what exists. */
function homeText(lang, owner) {
  return t(owner ? 'help.home_owner' : 'help.home', { lng: lang });
}

function bodyText(id, lang) {
  return t(`help.body_${id}`, { lng: lang });
}

async function helpCommand(ctx) {
  const lang = langOf(ctx);
  const owner = isOwner(ctx);

  const arg = (ctx.message?.text || '').split(/\s+/).slice(1)[0];
  const id = resolveTopic(arg);

  if (!id) {
    return ctx.reply(homeText(lang, owner), {
      ...HTML,
      reply_markup: buildHelpKeyboard(owner, lang),
    });
  }

  if (!topicVisible(id, owner)) {
    // Do not reveal that an owner topic exists: fall back to the index.
    return ctx.reply(homeText(lang, owner), {
      ...HTML,
      reply_markup: buildHelpKeyboard(owner, lang),
    });
  }

  return ctx.reply(bodyText(id, lang), {
    ...HTML,
    reply_markup: backKeyboard(lang),
  });
}

async function helpAction(ctx) {
  const lang = langOf(ctx);
  const owner = isOwner(ctx);
  const data = ctx.callbackQuery?.data || '';
  const id = data.slice('help:'.length);

  await ctx.answerCbQuery().catch(() => {});

  const edit = (text, markup) =>
    ctx
      .editMessageText(text, { ...HTML, reply_markup: markup })
      .catch(async (err) => {
        // A stale menu tapped twice: the content is already correct.
        if (/message is not modified/i.test(err.message || '')) return;
        throw err;
      });

  if (id === 'home') {
    return edit(homeText(lang, owner), buildHelpKeyboard(owner, lang));
  }

  if (!topicVisible(id, owner)) {
    return edit(homeText(lang, owner), buildHelpKeyboard(owner, lang));
  }

  const topic = topicById(id);
  return edit(bodyText(topic.id, lang), backKeyboard(lang));
}

module.exports = helpCommand;
module.exports.helpAction = helpAction;
