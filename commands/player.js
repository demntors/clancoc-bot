/**
 * /player #TAG — per-player war card built from the bot's own recorded wars.
 *
 * Reads only war_player_stats + recorded_wars (no Clash API call for the
 * history), so it costs nothing and works even while the Clash API is down.
 * The optional live lookup fills in trophies/role when the API is available;
 * a failure there is ignored so the card still renders.
 */
const config = require('../config');
const { getPlayer } = require('../api/clash');
const { escapeHtml, formatTag, stripEmojis, isValidTag } = require('../utils/helpers');
const { checkCommandLimit } = require('../utils/commandRateLimit');
const { withTelegramRetry } = require('../utils/telegramSafe');
const { isRtl } = require('../utils/i18n');
const { clashUserMessage } = require('../utils/apiErrors');
const {
  sendLoading,
  deleteLoading,
  replaceLoadingText,
} = require('../utils/loading');
const {
  fetchPlayerHistory,
  countClanWarsSince,
  buildPlayerSummary,
  DEFAULT_WINDOW,
} = require('../services/playerStatsService');
const {
  sendPicker,
  buildKeyboard,
  loadRoster,
  loadRosterFromDb,
  buildPickerHtml,
} = require('../services/playerPicker');

function pct(value) {
  if (value == null || !Number.isFinite(value)) return '—';
  // The window can be cut mid-war, so the raw ratio may exceed 1; a card that
  // says "13/12 wars (108%)" looks broken even though the data is fine.
  return `${Math.round(Math.min(value, 1) * 100)}%`;
}

function num(value, digits = 2) {
  if (value == null || !Number.isFinite(value)) return '—';
  return Number(value).toFixed(digits);
}

function trendArrow(trend, t) {
  if (trend === 'up') return `📈 ${t('player.trend_up')}`;
  if (trend === 'down') return `📉 ${t('player.trend_down')}`;
  // 'unknown' means too few wars on one side of the split to compare fairly —
  // saying "steady" there would be a claim the data does not support.
  if (trend === 'unknown') return `❔ ${t('player.trend_unknown')}`;
  return `➖ ${t('player.trend_flat')}`;
}

function row(label, value) {
  return `<tr><td>${label}</td><td>${value}</td></tr>`;
}

/** The card body. Exported so the text fallback reuses the same numbers. */
function buildPlayerHtml(summary, tag, live, t) {
  const name = stripEmojis(summary.name || live?.name || tag) || tag;
  const lines = [];

  lines.push(`<h2>👤 ${escapeHtml(name)}</h2>`);
  lines.push(`<p><code>${escapeHtml(formatTag(tag))}</code></p>`);

  const liveBits = [];
  if (live?.townHallLevel) {
    liveBits.push(`${t('player.th')} ${live.townHallLevel}`);
  } else if (summary.thLevel) {
    liveBits.push(`${t('player.th')} ${summary.thLevel}`);
  }
  if (live?.expLevel) liveBits.push(`${t('player.level')} ${live.expLevel}`);
  if (live?.role) liveBits.push(escapeHtml(live.role));
  if (live?.trophies != null) {
    liveBits.push(`🏆 ${live.trophies}`);
  }
  if (liveBits.length) {
    lines.push(`<p>${liveBits.join(' · ')}</p>`);
  }

  lines.push(`<h3>${t('player.title_record')}</h3>`);
  const attendance =
    summary.clanWars != null
      ? `${summary.wars}/${summary.clanWars} (${pct(summary.attendance)})`
      : String(summary.wars);
  lines.push(
    `<table bordered striped compact>` +
      row(t('player.wars_played'), escapeHtml(attendance)) +
      row(
        t('player.attacks'),
        escapeHtml(`${summary.attacksUsed}/${summary.attacksMax}`)
      ) +
      row(t('player.stars_total'), escapeHtml(String(summary.stars))) +
      row(t('player.stars_per_attack'), escapeHtml(num(summary.starsPerAttack))) +
      row(
        t('player.avg_destruction'),
        escapeHtml(
          summary.destructionPerAttack
            ? `${num(summary.destructionPerAttack, 1)}%`
            : '—'
        )
      ) +
      row(t('player.defense'), escapeHtml(num(summary.defensePerWar))) +
      `</table>`
  );

  const warnings = [];
  if (summary.missedAttacks > 0) {
    warnings.push(
      t('player.warn_missed', {
        count: summary.missedAttacks,
        wars: summary.missedAttackWars,
      })
    );
  }
  if (summary.zeroStarWars > 0) {
    warnings.push(t('player.warn_zero', { count: summary.zeroStarWars }));
  }
  if (warnings.length) {
    lines.push(`<h3>${t('player.title_issues')}</h3>`);
    lines.push(`<p>${warnings.map(escapeHtml).join('<br/>')}</p>`);
  }

  lines.push(`<h3>${t('player.title_form')}</h3>`);
  lines.push(
    `<p>${trendArrow(summary.trend, t)}` +
      (summary.recentAvg != null
        ? ` — ${t('player.recent_avg', { stars: num(summary.recentAvg) })}`
        : '') +
      `</p>`
  );
  if (summary.bestWarStars > 0) {
    lines.push(
      `<p>${t('player.best_war', {
        stars: summary.bestWarStars,
        opponent: escapeHtml(summary.bestWarOpponent || '—'),
      })}</p>`
    );
  }

  lines.push(
    `<p><i>${t('player.footnote', { wars: summary.wars })}</i></p>`
  );

  return lines.join('\n');
}

function buildPlayerText(summary, tag, live, t) {
  const name = stripEmojis(summary.name || live?.name || tag) || tag;
  const out = [];
  out.push(`👤 <b>${escapeHtml(name)}</b> <code>${escapeHtml(formatTag(tag))}</code>`);
  out.push('');
  const attendance =
    summary.clanWars != null
      ? `${summary.wars}/${summary.clanWars} (${pct(summary.attendance)})`
      : String(summary.wars);
  out.push(`${t('player.wars_played')}: <b>${escapeHtml(attendance)}</b>`);
  out.push(
    `${t('player.attacks')}: <b>${summary.attacksUsed}/${summary.attacksMax}</b>`
  );
  out.push(`${t('player.stars_total')}: <b>${summary.stars}</b> ⭐`);
  out.push(
    `${t('player.stars_per_attack')}: <b>${num(summary.starsPerAttack)}</b>`
  );
  out.push(`${t('player.defense')}: <b>${num(summary.defensePerWar)}</b>`);
  out.push('');
  out.push(trendArrow(summary.trend, t));
  if (summary.missedAttacks > 0) {
    out.push(
      `⚠️ ${t('player.warn_missed', {
        count: summary.missedAttacks,
        wars: summary.missedAttackWars,
      })}`
    );
  }
  return out.join('\n');
}

/** Shared card renderer for both the command and the picker buttons. */
async function renderCard(ctx, tag, t) {
  const rows = await fetchPlayerHistory(tag, DEFAULT_WINDOW);
  const summary = buildPlayerSummary(rows, {});
  if (!summary) return null;

  let live = null;
  try {
    live = await getPlayer(tag);
  } catch (err) {
    console.warn('[/player] live lookup failed:', err.message);
  }

  const oldest = rows[rows.length - 1]?.ended_at || null;
  try {
    summary.clanWars = await countClanWarsSince(oldest);
  } catch (err) {
    console.warn('[/player] clan war count failed:', err.message);
  }
  summary.attendance = summary.clanWars
    ? summary.wars / summary.clanWars
    : null;

  return {
    summary,
    live,
    html: buildPlayerHtml(summary, tag, live, t),
    text: buildPlayerText(summary, tag, live, t),
  };
}

/**
 * Button handler for the picker: `pl:<TAG>`.
 * Edits the picker message in place so the chat does not fill with cards.
 */
async function playerPickAction(ctx) {
  const lang = ctx.lang || 'fa';
  const t = ctx.t.bind(ctx);
  try {
    await ctx.answerCbQuery();

    const data = ctx.callbackQuery?.data || '';
    const tag = formatTag(data.slice(3));
    if (!isValidTag(tag)) {
      return ctx.reply(t('player.usage'), { parse_mode: 'HTML' });
    }

    const card = await renderCard(ctx, tag, t);
    if (!card) {
      return ctx.reply(t('player.no_data', { tag: escapeHtml(tag) }), {
        parse_mode: 'HTML',
      });
    }

    const msg = ctx.callbackQuery?.message;
    const keyboard = {
      inline_keyboard: [
        [{ text: t('player.btn_back'), callback_data: 'pl:back' }],
      ],
    };

    if (msg) {
      try {
        await withTelegramRetry(
          () =>
            ctx.telegram.callApi('editRichMessage', {
              chat_id: msg.chat.id,
              message_id: msg.message_id,
              rich_message: { html: card.html, is_rtl: isRtl(lang) },
              reply_markup: keyboard,
            }),
          { maxRetries: config.telegramMaxRetries }
        );
        return;
      } catch (err) {
        console.warn('[/player] editRichMessage failed:', err.message);
        try {
          await ctx.telegram.deleteMessage(msg.chat.id, msg.message_id);
        } catch (_) {}
      }
    }

    try {
      return await withTelegramRetry(
        () =>
          ctx.telegram.callApi('sendRichMessage', {
            chat_id: ctx.chat.id,
            rich_message: { html: card.html, is_rtl: isRtl(lang) },
            reply_markup: keyboard,
          }),
        { maxRetries: config.telegramMaxRetries }
      );
    } catch (richErr) {
      return ctx.reply(card.text, {
        parse_mode: 'HTML',
        reply_markup: keyboard,
        disable_web_page_preview: true,
      });
    }
  } catch (err) {
    console.error('[/player:pick]', err.message);
    return ctx.reply(clashUserMessage(err, t, 'player.fetch_error'), {
      parse_mode: 'HTML',
    });
  }
}

/** `pl:back` — rebuild the picker in the same message. */
async function playerBackAction(ctx) {
  const lang = ctx.lang || 'fa';
  const t = ctx.t.bind(ctx);
  try {
    await ctx.answerCbQuery();
    const msg = ctx.callbackQuery?.message;
    if (!msg) return sendPicker(ctx, t, lang);

    let members = await loadRoster();
    if (!members.length) members = await loadRosterFromDb();
    if (!members.length) {
      return ctx.reply(t('player.picker_empty'), { parse_mode: 'HTML' });
    }

    try {
      await withTelegramRetry(
        () =>
          ctx.telegram.callApi('editRichMessage', {
            chat_id: msg.chat.id,
            message_id: msg.message_id,
            rich_message: {
              html: buildPickerHtml(members, t, lang),
              is_rtl: isRtl(lang),
            },
            reply_markup: buildKeyboard(members, lang),
          }),
        { maxRetries: config.telegramMaxRetries }
      );
      return;
    } catch (err) {
      console.warn('[/player] picker edit failed:', err.message);
      return sendPicker(ctx, t, lang);
    }
  } catch (err) {
    console.error('[/player:back]', err.message);
    return ctx.reply(clashUserMessage(err, t, 'player.fetch_error'), {
      parse_mode: 'HTML',
    });
  }
}

module.exports = async function playerCommand(ctx) {
  let loadingMsg = null;
  const lang = ctx.lang || 'fa';
  const t = ctx.t.bind(ctx);

  try {
    const userId = ctx.from?.id;
    const isOwner =
      userId != null && Number(userId) === Number(config.ownerTelegramId);
    const limit = checkCommandLimit(userId, 'player', {
      limit: config.playerCmdLimit,
      windowMs: config.playerCmdWindowMs,
      isOwner,
    });
    if (!limit.allowed) {
      return ctx.reply(t('rate.player', { sec: limit.retryAfterSec }), {
        parse_mode: 'HTML',
      });
    }

    const raw = (ctx.message?.text || '').split(/\s+/).slice(1)[0];
    if (!raw) {
      // No argument: show a button per clan member instead of a usage error.
      return sendPicker(ctx, t, lang);
    }
    if (!isValidTag(raw)) {
      return ctx.reply(t('player.usage'), { parse_mode: 'HTML' });
    }
    const tag = formatTag(raw);

    loadingMsg = await sendLoading(ctx, t('loading.player'));

    const rows = await fetchPlayerHistory(tag, DEFAULT_WINDOW);
    const summary = buildPlayerSummary(rows, {});
    if (!summary) {
      await deleteLoading(ctx, loadingMsg);
      loadingMsg = null;
      return ctx.reply(t('player.no_data', { tag: escapeHtml(tag) }), {
        parse_mode: 'HTML',
      });
    }

    // Live profile is a nice-to-have: never fail the card over it.
    let live = null;
    try {
      live = await getPlayer(tag);
    } catch (err) {
      console.warn('[/player] live lookup failed:', err.message);
    }

    const oldest = rows[rows.length - 1]?.ended_at || null;
    try {
      summary.clanWars = await countClanWarsSince(oldest);
    } catch (err) {
      console.warn('[/player] clan war count failed:', err.message);
    }
    summary.attendance = summary.clanWars
      ? summary.wars / summary.clanWars
      : null;

    const html = buildPlayerHtml(summary, tag, live, t);

    await deleteLoading(ctx, loadingMsg);
    loadingMsg = null;

    try {
      return await withTelegramRetry(
        () =>
          ctx.telegram.callApi('sendRichMessage', {
            chat_id: ctx.chat.id,
            rich_message: { html, is_rtl: isRtl(lang) },
          }),
        { maxRetries: config.telegramMaxRetries }
      );
    } catch (richErr) {
      console.warn('[/player] rich message failed, fallback HTML:', richErr.message);
      return ctx.reply(buildPlayerText(summary, tag, live, t), {
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      });
    }
  } catch (err) {
    console.error('[/player]', err.message);
    return replaceLoadingText(
      ctx,
      loadingMsg,
      clashUserMessage(err, t, 'player.fetch_error')
    );
  }
};

module.exports.buildPlayerHtml = buildPlayerHtml;
module.exports.buildPlayerText = buildPlayerText;
module.exports.renderCard = renderCard;
module.exports.playerPickAction = playerPickAction;
module.exports.playerBackAction = playerBackAction;
