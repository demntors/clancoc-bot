/**
 * Member picker for /player.
 *
 * `/player` with no argument shows a button per clan member instead of asking
 * the user to type a tag. Telegram caps callback_data at 64 bytes, so the tag
 * travels without the leading '#' (tags are <= 15 chars — no risk of overflow).
 *
 * The clan roster is cached briefly: a picker can be tapped repeatedly and the
 * Clash API rate limit is per-IP, so re-fetching on every tap is wasteful.
 */
const config = require('../config');
const { getClan } = require('../api/clash');
const { getCache, setCache } = require('../utils/ttlCache');
const { escapeHtml, stripEmojis, normalizeTag, formatTag } = require('../utils/helpers');
const { isRtl } = require('../utils/i18n');
const { withTelegramRetry } = require('../utils/telegramSafe');

const ROSTER_CACHE_KEY = 'player:roster';
const ROSTER_TTL_MS = 60 * 1000;

/** Telegram truncates button labels around 64 chars; keep names short. */
function buttonLabel(member, index) {
  const raw = stripEmojis(member.name || '') || formatTag(member.tag);
  const name = raw.length > 24 ? `${raw.slice(0, 23)}…` : raw;
  return `${index + 1}. ${name}`;
}

/** Two columns keeps a 50-member clan to 25 rows instead of 50. */
function buildKeyboard(members, lang) {
  const rows = [];
  for (let i = 0; i < members.length; i += 2) {
    const row = [];
    for (const m of members.slice(i, i + 2)) {
      const tag = normalizeTag(m.tag);
      if (!tag) continue;
      row.push({
        text: buttonLabel(m, i + row.length),
        callback_data: `pl:${tag}`,
      });
    }
    if (row.length) rows.push(row);
  }
  return { inline_keyboard: rows };
}

/**
 * Roster for the picker: clan API when available, otherwise whoever the bot
 * already has war records for. Never throws — an empty list is a valid state.
 */
async function loadRoster() {
  const cached = getCache(ROSTER_CACHE_KEY);
  if (cached) return cached;

  let members = [];
  try {
    const clan = await getClan(config.clanTag);
    members = Array.isArray(clan?.memberList) ? clan.memberList : [];
  } catch (err) {
    console.warn('[/player] roster fetch failed:', err.message);
  }

  if (members.length) {
    members = members
      .slice()
      .sort((a, b) => (b.trophies || 0) - (a.trophies || 0));
    setCache(ROSTER_CACHE_KEY, members, ROSTER_TTL_MS);
  }
  return members;
}

/** Roster fallback when the Clash API is unavailable: players we already know. */
async function loadRosterFromDb(limit = 40) {
  try {
    const { query } = require('../database');
    const res = await query(
      `SELECT player_tag AS tag, MAX(player_name) AS name
         FROM war_player_stats
        GROUP BY player_tag
        ORDER BY COUNT(*) DESC
        LIMIT $1`,
      [limit]
    );
    return res.rows.filter((r) => normalizeTag(r.tag));
  } catch (err) {
    console.warn('[/player] roster db fallback failed:', err.message);
    return [];
  }
}

function buildPickerHtml(members, t, lang) {
  const count = members.length;
  const lines = [];
  lines.push(`<h2>${t('player.picker_title')}</h2>`);
  lines.push(`<p>${t('player.picker_hint', { count })}</p>`);
  return lines.join('\n');
}

async function sendPicker(ctx, t, lang) {
  let members = await loadRoster();
  if (!members.length) {
    members = await loadRosterFromDb();
  }

  if (!members.length) {
    return ctx.reply(t('player.picker_empty'), {
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    });
  }

  const html = buildPickerHtml(members, t, lang);
  const keyboard = buildKeyboard(members, lang);

  try {
    return await withTelegramRetry(
      () =>
        ctx.telegram.callApi('sendRichMessage', {
          chat_id: ctx.chat.id,
          rich_message: { html, is_rtl: isRtl(lang) },
          reply_markup: keyboard,
        }),
      { maxRetries: config.telegramMaxRetries }
    );
  } catch (err) {
    console.warn('[/player] picker rich message failed:', err.message);
    return ctx.reply(
      `<b>${t('player.picker_title')}</b>\n${t('player.picker_hint', {
        count: members.length,
      })}`,
      {
        parse_mode: 'HTML',
        reply_markup: keyboard,
        disable_web_page_preview: true,
      }
    );
  }
}

module.exports = {
  ROSTER_CACHE_KEY,
  ROSTER_TTL_MS,
  buildKeyboard,
  buttonLabel,
  buildPickerHtml,
  loadRoster,
  loadRosterFromDb,
  sendPicker,
};
