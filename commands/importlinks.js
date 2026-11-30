const { Pool } = require('pg');
const config = require('../config');
const { query } = require('../database');
const { escapeHtml } = require('../utils/helpers');

function isOwner(userId) {
  return userId != null && Number(userId) === Number(config.ownerTelegramId);
}

function confirmKeyboard(userId) {
  return {
    inline_keyboard: [
      [
        {
          text: '✅ شروع ایمپورت',
          callback_data: `importlinks:confirm:${userId}`,
          style: 'success',
        },
        {
          text: '❌ لغو',
          callback_data: `importlinks:cancel:${userId}`,
        },
      ],
    ],
  };
}

/**
 * One-shot merge of account links from OLD_DATABASE_URL → current DATABASE_URL.
 * Safe: ON CONFLICT DO NOTHING (never overwrites existing rows).
 */
async function runImport() {
  const oldUrl = process.env.OLD_DATABASE_URL
    ? String(process.env.OLD_DATABASE_URL).trim()
    : '';
  if (!oldUrl) {
    throw new Error('OLD_DATABASE_URL در env تنظیم نشده');
  }
  if (oldUrl === config.databaseUrl) {
    throw new Error('OLD_DATABASE_URL با DATABASE_URL فعلی یکی است');
  }

  const oldPool = new Pool({
    connectionString: oldUrl,
    ssl: { rejectUnauthorized: false },
    max: 2,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 20000,
    keepAlive: true,
  });

  try {
    await oldPool.query('SELECT 1');

    const users = await oldPool.query(
      `SELECT telegram_id, username, first_name, last_name, updated_at
       FROM telegram_users`
    );
    const accounts = await oldPool.query(
      `SELECT tag, name, updated_at FROM clash_accounts`
    );
    const links = await oldPool.query(
      `SELECT telegram_id, clash_tag, linked_at FROM user_accounts`
    );

    let usersIns = 0;
    let accountsIns = 0;
    let linksIns = 0;

    for (const r of users.rows) {
      const res = await query(
        `INSERT INTO telegram_users
           (telegram_id, username, first_name, last_name, updated_at)
         VALUES ($1, $2, $3, $4, COALESCE($5, NOW()))
         ON CONFLICT (telegram_id) DO NOTHING`,
        [
          r.telegram_id,
          r.username,
          r.first_name,
          r.last_name,
          r.updated_at,
        ]
      );
      usersIns += res.rowCount || 0;
    }

    for (const r of accounts.rows) {
      if (!r.tag) continue;
      const res = await query(
        `INSERT INTO clash_accounts (tag, name, updated_at)
         VALUES ($1, $2, COALESCE($3, NOW()))
         ON CONFLICT (tag) DO NOTHING`,
        [r.tag, r.name, r.updated_at]
      );
      accountsIns += res.rowCount || 0;
    }

    for (const r of links.rows) {
      if (!r.telegram_id || !r.clash_tag) continue;
      const res = await query(
        `INSERT INTO user_accounts (telegram_id, clash_tag, linked_at)
         VALUES ($1, $2, COALESCE($3, NOW()))
         ON CONFLICT (telegram_id, clash_tag) DO NOTHING`,
        [r.telegram_id, r.clash_tag, r.linked_at]
      );
      linksIns += res.rowCount || 0;
    }

    return {
      source: {
        users: users.rows.length,
        accounts: accounts.rows.length,
        links: links.rows.length,
      },
      inserted: {
        users: usersIns,
        accounts: accountsIns,
        links: linksIns,
      },
    };
  } finally {
    try {
      await oldPool.end();
    } catch (_) {}
  }
}

module.exports = async function importLinksCommand(ctx) {
  const fromId = ctx.from?.id;
  if (!isOwner(fromId)) {
    return ctx.reply('⛔️ این دستور فقط برای مالک ربات است.');
  }

  const hasOld = Boolean(
    process.env.OLD_DATABASE_URL && String(process.env.OLD_DATABASE_URL).trim()
  );

  const lines = [
    '🔗 <b>ایمپورت لینک اکانت‌ها از دیتابیس قبلی</b>',
    '',
    'از <code>OLD_DATABASE_URL</code> می‌خواند و فقط این جداول را',
    'با <code>ON CONFLICT DO NOTHING</code> به دیتابیس فعلی اضافه می‌کند:',
    '• <code>telegram_users</code>',
    '• <code>clash_accounts</code>',
    '• <code>user_accounts</code>',
    '',
    hasOld
      ? '✅ <code>OLD_DATABASE_URL</code> تنظیم شده'
      : '❌ <code>OLD_DATABASE_URL</code> در env نیست — اول ست کن',
    '',
    'ردیف‌های موجود بازنویسی نمی‌شوند.',
  ];

  return ctx.reply(lines.join('\n'), {
    parse_mode: 'HTML',
    reply_markup: hasOld ? confirmKeyboard(fromId) : undefined,
  });
};

async function importLinksConfirmAction(ctx) {
  const data = ctx.callbackQuery?.data || '';
  const parts = data.split(':');
  const targetId = Number(parts[2]);
  const fromId = ctx.from?.id;

  if (!isOwner(fromId) || !targetId || Number(fromId) !== targetId) {
    return ctx.answerCbQuery('اجازه نداری.', { show_alert: true });
  }

  try {
    await ctx.answerCbQuery();
  } catch (_) {}

  try {
    await ctx.editMessageText('⏳ در حال اتصال به دیتابیس قبلی و ایمپورت...');
  } catch (_) {
    await ctx.reply('⏳ در حال اتصال به دیتابیس قبلی و ایمپورت...');
  }

  try {
    const result = await runImport();
    const { source, inserted } = result;
    const text = [
      '✅ <b>ایمپورت تمام شد</b>',
      '',
      '<b>منبع (قدیمی):</b>',
      `• کاربران: ${source.users}`,
      `• اکانت کلش: ${source.accounts}`,
      `• لینک‌ها: ${source.links}`,
      '',
      '<b>درج‌شده در دیتابیس فعلی:</b>',
      `• کاربران: ${inserted.users}`,
      `• اکانت کلش: ${inserted.accounts}`,
      `• لینک‌ها: ${inserted.links}`,
      '',
      'ردیف‌های تکراری نادیده گرفته شدند.',
      'بعد از اطمینان می‌توانی <code>OLD_DATABASE_URL</code> و این دستور را حذف کنی.',
    ].join('\n');

    try {
      await ctx.editMessageText(text, { parse_mode: 'HTML' });
    } catch (_) {
      await ctx.reply(text, { parse_mode: 'HTML' });
    }
  } catch (err) {
    const msg = escapeHtml(err.message || String(err));
    const text = `❌ ایمپورت ناموفق:\n<code>${msg}</code>`;
    try {
      await ctx.editMessageText(text, { parse_mode: 'HTML' });
    } catch (_) {
      await ctx.reply(text, { parse_mode: 'HTML' });
    }
  }
}

async function importLinksCancelAction(ctx) {
  const data = ctx.callbackQuery?.data || '';
  const parts = data.split(':');
  const targetId = Number(parts[2]);
  const fromId = ctx.from?.id;

  if (!isOwner(fromId) || !targetId || Number(fromId) !== targetId) {
    return ctx.answerCbQuery('اجازه نداری.', { show_alert: true });
  }

  try {
    await ctx.answerCbQuery();
  } catch (_) {}

  try {
    await ctx.editMessageText('لغو شد.');
  } catch (_) {
    await ctx.reply('لغو شد.');
  }
}

module.exports.importLinksConfirmAction = importLinksConfirmAction;
module.exports.importLinksCancelAction = importLinksCancelAction;
module.exports.runImport = runImport;
