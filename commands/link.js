const { Markup } = require('telegraf');
const config = require('../config');
const {
  linkAccount,
  upsertTelegramUser,
} = require('../services/linkService');
const { getPlayer, verifyPlayerWithToken } = require('../api/clash');
const {
  formatTag,
  normalizeTag,
  isValidTag,
  escapeHtml,
} = require('../utils/helpers');
const {
  setPending,
  getPending,
  clearPending,
} = require('../services/linkPending');

const HTML = { parse_mode: 'HTML', disable_web_page_preview: true };

function playerSummaryHtml(player, lang, t) {
  const tag = formatTag(player.tag);
  const name = escapeHtml(player.name || '—');
  const th = player.townHallLevel ?? player.townhallLevel ?? '—';
  const trophies = player.trophies ?? '—';
  const level = player.expLevel ?? '—';
  const clanName = player.clan?.name
    ? escapeHtml(player.clan.name)
    : t('link.no_clan', { lng: lang });
  const role = player.role ? escapeHtml(String(player.role)) : '—';

  return (
    `<b>${t('link.confirm_title', { lng: lang })}</b>\n\n` +
    `🏷 <code>${tag}</code>\n` +
    `👤 ${name}\n` +
    `🏠 TH ${th} · ⭐ XP ${level}\n` +
    `🏆 ${trophies}\n` +
    `🏰 ${clanName}` +
    (player.role ? ` (${role})` : '') +
    `\n\n${t('link.confirm_ask', { lng: lang })}`
  );
}

function cancelKeyboard(telegramId, label) {
  return Markup.inlineKeyboard([
    [Markup.button.callback(label || '❌', `link:cancel:${telegramId}`)],
  ]);
}

function confirmKeyboard(telegramId, tag, confirmLabel, cancelLabel) {
  const clean = normalizeTag(tag);
  return Markup.inlineKeyboard([
    [
      Markup.button.callback(confirmLabel || '✅', `link:confirm:${telegramId}:${clean}`),
      Markup.button.callback(cancelLabel || '❌', `link:cancel:${telegramId}`),
    ],
  ]);
}

async function linkCommand(ctx) {
  const from = ctx.from;
  await upsertTelegramUser(from);

  const args = (ctx.message.text || '').split(/\s+/).slice(1);
  const isOwner =
    from?.id != null && Number(from.id) === Number(config.ownerTelegramId);

  let targetTelegramId = from.id;
  let tagArg = null;
  let ownerDirectLink = false;

  if (args.length === 1) {
    tagArg = args[0];
  } else if (args.length >= 2) {
    if (!isOwner) {
      return ctx.reply(ctx.t('link.owner_only_others'), HTML);
    }
    const possibleId = Number(args[0]);
    if (Number.isNaN(possibleId) || possibleId <= 0) {
      return ctx.reply(ctx.t('link.invalid_telegram_id'), HTML);
    }
    targetTelegramId = possibleId;
    tagArg = args[1];
    // Owner form always skips token, even when target is the owner themself
    ownerDirectLink = true;
  } else {
    return ctx.reply(ctx.t('link.usage'), HTML);
  }

  const clean = normalizeTag(tagArg);
  if (!isValidTag(clean)) {
    return ctx.reply(ctx.t('link_errors.invalid_tag'), HTML);
  }

  // Owner: /link TELEGRAM_ID #TAG → link without ownership proof
  if (ownerDirectLink) {
    try {
      const result = await linkAccount(targetTelegramId, clean, true);
      const tag = formatTag(result.tag);
      const name = result.name ? ` (${escapeHtml(result.name)})` : '';
      if (result.alreadyLinked) {
        return ctx.reply(ctx.t('link.already', { tag, name }), HTML);
      }
      if (Number(targetTelegramId) === Number(from.id)) {
        return ctx.reply(ctx.t('link.success_self', { tag, name }), HTML);
      }
      return ctx.reply(
        ctx.t('link.success_other', { tag, name, userId: targetTelegramId }),
        HTML
      );
    } catch (err) {
      if (err.code && typeof err.code === 'string' && err.code.includes('.')) {
        return ctx.reply(ctx.t(err.code), HTML);
      }
      return ctx.reply(ctx.t('common.error', { message: err.message }), HTML);
    }
  }

  // Self-link (/link #TAG): require API token verification
  try {
    await getPlayer(clean);
  } catch (err) {
    if (err.isNotFound) {
      return ctx.reply(ctx.t('link_errors.not_found'), HTML);
    }
    return ctx.reply(ctx.t('common.error', { message: err.message }), HTML);
  }

  // Token must be entered in private chat only (#14)
  if (ctx.chat?.type && ctx.chat.type !== 'private') {
    return ctx.reply(ctx.t('link.dm_required'), HTML);
  }

  setPending(from.id, {
    step: 'await_token',
    tag: clean,
    targetTelegramId: from.id,
  });

  const tag = formatTag(clean);
  return ctx.reply(ctx.t('link.ask_token', { tag }), {
    ...HTML,
    ...cancelKeyboard(from.id, ctx.t('link.btn_cancel')),
  });
}

/** Handle plain text when user is in await_token step (token paste). */
async function linkTokenMessage(ctx, next) {
  const from = ctx.from;
  if (!from?.id || !ctx.message?.text) return next();

  // Ignore commands
  if (ctx.message.text.startsWith('/')) return next();

  const pending = getPending(from.id);
  if (!pending || pending.step !== 'await_token') return next();

  // Never treat group text as a credential (#14)
  if (ctx.chat?.type && ctx.chat.type !== 'private') {
    return next();
  }

  const token = String(ctx.message.text).trim();
  // In-game CoC API tokens are short (~8 chars), one-time use
  if (token.length < 4 || token.length > 64 || /\s/.test(token)) {
    return ctx.reply(ctx.t('link.token_invalid'), {
      ...HTML,
      ...cancelKeyboard(from.id, ctx.t('link.btn_cancel')),
    });
  }

  // Best-effort: delete the message containing the token
  try {
    await ctx.deleteMessage();
  } catch (_) {}

  try {
    const player = await verifyPlayerWithToken(pending.tag, token);
    setPending(from.id, {
      step: 'await_confirm',
      tag: pending.tag,
      targetTelegramId: pending.targetTelegramId,
      playerName: player.name || null,
    });

    const html = playerSummaryHtml(player, ctx.lang || 'fa', ctx.t.bind(ctx));
    return ctx.reply(html, {
      ...HTML,
      ...confirmKeyboard(
        from.id,
        pending.tag,
        ctx.t('link.btn_confirm'),
        ctx.t('link.btn_cancel')
      ),
    });
  } catch (err) {
    if (err.isAuthError) {
      return ctx.reply(ctx.t('link.token_mismatch'), {
        ...HTML,
        ...cancelKeyboard(from.id, ctx.t('link.btn_cancel')),
      });
    }
    if (err.isNotFound) {
      clearPending(from.id);
      return ctx.reply(ctx.t('link_errors.not_found'), HTML);
    }
    return ctx.reply(ctx.t('common.error', { message: err.message }), {
      ...HTML,
      ...cancelKeyboard(from.id, ctx.t('link.btn_cancel')),
    });
  }
}

async function linkConfirmAction(ctx) {
  const from = ctx.from;
  const parts = (ctx.callbackQuery?.data || '').split(':');
  // link:confirm:{telegramId}:{tag}
  const targetId = Number(parts[2]);
  const tag = normalizeTag(parts[3]);

  if (!from || Number(from.id) !== targetId) {
    await ctx.answerCbQuery(ctx.t('link.not_yours'));
    return;
  }

  const pending = getPending(from.id);
  if (!pending || pending.step !== 'await_confirm' || pending.tag !== tag) {
    await ctx.answerCbQuery(ctx.t('link.session_expired'));
    try {
      await ctx.editMessageText(ctx.t('link.session_expired'), HTML);
    } catch (_) {}
    return;
  }

  try {
    const result = await linkAccount(pending.targetTelegramId, tag, true);
    clearPending(from.id);
    const displayTag = formatTag(result.tag);
    const name = result.name ? ` (${escapeHtml(result.name)})` : '';
    const text = result.alreadyLinked
      ? ctx.t('link.already', { tag: displayTag, name })
      : ctx.t('link.success_self', { tag: displayTag, name });
    await ctx.answerCbQuery();
    try {
      await ctx.editMessageText(text, HTML);
    } catch (_) {
      await ctx.reply(text, HTML);
    }
  } catch (err) {
    clearPending(from.id);
    await ctx.answerCbQuery();
    const msg =
      err.code && typeof err.code === 'string' && err.code.includes('.')
        ? ctx.t(err.code)
        : ctx.t('common.error', { message: err.message });
    try {
      await ctx.editMessageText(msg, HTML);
    } catch (_) {
      await ctx.reply(msg, HTML);
    }
  }
}

async function linkCancelAction(ctx) {
  const from = ctx.from;
  const parts = (ctx.callbackQuery?.data || '').split(':');
  const targetId = Number(parts[2]);

  if (!from || Number(from.id) !== targetId) {
    await ctx.answerCbQuery(ctx.t('link.not_yours'));
    return;
  }

  clearPending(from.id);
  await ctx.answerCbQuery();
  try {
    await ctx.editMessageText(ctx.t('link.cancelled'), HTML);
  } catch (_) {
    await ctx.reply(ctx.t('link.cancelled'), HTML);
  }
}

module.exports = linkCommand;
module.exports.linkTokenMessage = linkTokenMessage;
module.exports.linkConfirmAction = linkConfirmAction;
module.exports.linkCancelAction = linkCancelAction;
