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

  return ctx.reply(t('app.prompt'), {
    parse_mode: 'HTML',
    ...Markup.inlineKeyboard([
      [Markup.button.webApp(t('app.open_btn'), openUrl)],
    ]),
  });
}

module.exports = appCommand;
