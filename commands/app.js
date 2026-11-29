const config = require('../config');
const { Markup } = require('telegraf');

function resolveWebAppUrl() {
  const raw = config.webappUrl || process.env.WEBAPP_URL || '';
  const url = String(raw).trim();
  if (!url) return null;
  if (!/^https:\/\//i.test(url)) return null;
  return url.replace(/\/$/, '');
}

async function appCommand(ctx) {
  const t = ctx.t.bind(ctx);
  const url = resolveWebAppUrl();

  if (!url) {
    return ctx.reply(t('app.not_configured'), { parse_mode: 'HTML' });
  }

  const openUrl = url.endsWith('/miniapp') ? url : `${url}/miniapp`;
  const chatType = ctx.chat?.type;
  const isPrivate = chatType === 'private';

  // Inline web_app buttons are only allowed in private chats with the bot.
  // In groups Telegram returns BUTTON_TYPE_INVALID.
  if (isPrivate) {
    return ctx.reply(t('app.prompt'), {
      parse_mode: 'HTML',
      ...Markup.inlineKeyboard([
        [Markup.button.webApp(t('app.open_btn'), openUrl)],
      ]),
    });
  }

  const username = ctx.botInfo?.username;
  if (!username) {
    return ctx.reply(t('app.group_need_private'), { parse_mode: 'HTML' });
  }

  // Opens the bot Mini App (Menu Button / main Web App) inside Telegram
  const deepLink = `https://t.me/${username}?startapp`;

  return ctx.reply(t('app.prompt_group'), {
    parse_mode: 'HTML',
    ...Markup.inlineKeyboard([
      [Markup.button.url(t('app.open_btn'), deepLink)],
    ]),
  });
}

module.exports = appCommand;
