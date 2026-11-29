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
        '⚠️ آدرس مینی‌اپ تنظیم نشده.\nمتغیر WEBAPP_URL را روی آدرس HTTPS بگذارید.'
      ),
      { parse_mode: 'HTML' }
    );
  }

  const openUrl = url.endsWith('/miniapp') ? url : `${url}/miniapp`;
  const isPrivate = ctx.chat?.type === 'private';
  const openBtn = tr(ctx, 'app.open_btn', 'باز کردن پنل');

  // Inline web_app buttons only work in private chats.
  if (isPrivate) {
    return ctx.reply(
      tr(
        ctx,
        'app.prompt',
        '📱 پنل کلن (مینی‌اپ)\nاز دکمه زیر وضعیت وار، رید و تنظیم اعلان‌ها را باز کنید.'
      ),
      {
        parse_mode: 'HTML',
        ...Markup.inlineKeyboard([[Markup.button.webApp(openBtn, openUrl)]]),
      }
    );
  }

  const username = ctx.botInfo?.username;
  if (!username) {
    return ctx.reply(
      tr(
        ctx,
        'app.group_need_private',
        '📱 برای باز کردن پنل، در چت خصوصی ربات /app بزنید یا از دکمه منوی ربات استفاده کنید.'
      ),
      { parse_mode: 'HTML' }
    );
  }

  // Deep link opens the bot Mini App inside Telegram (not a browser page)
  const deepLink = `https://t.me/${username}?startapp`;

  return ctx.reply(
    tr(
      ctx,
      'app.prompt_group',
      '📱 پنل کلن (مینی‌اپ)\nدر گروه دکمهٔ مستقیم WebApp مجاز نیست؛ با دکمه زیر داخل تلگرام باز می‌شود.'
    ),
    {
      parse_mode: 'HTML',
      ...Markup.inlineKeyboard([[Markup.button.url(openBtn, deepLink)]]),
    }
  );
}

module.exports = appCommand;
