const config = require('../config');
const { Markup } = require('telegraf');

function resolveWebAppUrl() {
  const raw = config.webappUrl || process.env.WEBAPP_URL || '';
  const url = String(raw).trim();
  if (!url) return null;
  if (!/^https:\/\//i.test(url)) return null;
  return url.replace(/\/$/, '');
}

function tr(ctx, key, fallback) {
  try {
    const v = ctx.t(key);
    if (!v || v === key || String(v).endsWith(key)) return fallback;
    return v;
  } catch {
    return fallback;
  }
}

async function appCommand(ctx) {
  const url = resolveWebAppUrl();

  if (!url) {
    return ctx.reply(
      tr(
        ctx,
        'app.not_configured',
        '⚠️ پنل هنوز آماده نیست. کمی بعد دوباره امتحان کنید.'
      ),
      { parse_mode: 'HTML' }
    );
  }

  const openUrl = url.endsWith('/miniapp') ? url : `${url}/miniapp`;
  const isPrivate = ctx.chat?.type === 'private';
  const openBtn = tr(ctx, 'app.open_btn', 'باز کردن پنل');
  const prompt = tr(ctx, 'app.prompt', '📱 پنل کلن');

  if (isPrivate) {
    return ctx.reply(prompt, {
      parse_mode: 'HTML',
      ...Markup.inlineKeyboard([[Markup.button.webApp(openBtn, openUrl)]]),
    });
  }

  const username = ctx.botInfo?.username;
  if (!username) {
    return ctx.reply(
      tr(ctx, 'app.group_need_private', '📱 برای باز کردن پنل، در چت ربات /app بزنید.'),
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
