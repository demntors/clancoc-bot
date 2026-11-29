const config = require('../config');
const { Markup } = require('telegraf');

function resolveWebAppUrl() {
  const raw = config.webappUrl || process.env.WEBAPP_URL || '';
  const url = String(raw).trim();
  if (!url) return null;
  if (!/^https:\/\//i.test(url)) return null;
  return url.replace(/\/$/, '');
}

function isEn(ctx) {
  try {
    return ctx.lang === 'en' || ctx.chatLang === 'en';
  } catch {
    return false;
  }
}

async function appCommand(ctx) {
  const en = isEn(ctx);
  const url = resolveWebAppUrl();

  if (!url) {
    return ctx.reply(
      en ? '⚠️ Panel is not ready yet.' : '⚠️ پنل هنوز آماده نیست.',
      { parse_mode: 'HTML' }
    );
  }

  const openUrl = url.endsWith('/miniapp') ? url : `${url}/miniapp`;
  const isPrivate = ctx.chat?.type === 'private';
  const openBtn = en ? 'Open panel' : 'باز کردن پنل';
  const prompt = en ? '📱 Clan panel' : '📱 پنل کلن';

  if (isPrivate) {
    return ctx.reply(prompt, {
      parse_mode: 'HTML',
      ...Markup.inlineKeyboard([[Markup.button.webApp(openBtn, openUrl)]]),
    });
  }

  const username = ctx.botInfo?.username;
  if (!username) {
    return ctx.reply(
      en
        ? '📱 Open a private chat with the bot and send /app.'
        : '📱 در چت ربات /app بزنید.',
      { parse_mode: 'HTML' }
    );
  }

  const deepLink = `https://t.me/${username}?startapp`;

  return ctx.reply(prompt, {
    parse_mode: 'HTML',
    ...Markup.inlineKeyboard([[Markup.button.url(openBtn, deepLink)]]),
  });
}

module.exports = appCommand;
