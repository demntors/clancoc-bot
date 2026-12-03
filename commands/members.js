/**
 * /members — clan roster with tag, TH, trophies, league, link, war flag.
 *
 * Sources:
 * - Clan API memberList (name, tag, TH, trophies, leagueTier)
 * - user_accounts for Telegram link status (batch)
 * - Current regular war, else active CWL day, for "in war" tags
 */
const config = require('../config');
const { getClan } = require('../api/clash');
const { getLinksForTags } = require('../services/linkService');
const { findOurCwlWar } = require('../services/cwlService');
const { resolveRegularWar } = require('./war');
const {
  escapeHtml,
  formatTag,
  stripEmojis,
  normalizeTag,
} = require('../utils/helpers');
const { checkCommandLimit } = require('../utils/commandRateLimit');
const { withTelegramRetry } = require('../utils/telegramSafe');
const { isRtl } = require('../utils/i18n');
const { clashUserMessage } = require('../utils/apiErrors');
const {
  sendLoading,
  deleteLoading,
  replaceLoadingText,
} = require('../utils/loading');

/** Tags currently on our war roster (regular preferred, else CWL). */
async function getWarMemberTags() {
  const tags = new Set();
  let source = null;

  try {
    const regular = await resolveRegularWar();
    const war = regular?.war;
    if (war && war.state && war.state !== 'notInWar') {
      for (const m of war.clan?.members || []) {
        const tag = normalizeTag(m.tag);
        if (tag) tags.add(tag);
      }
      if (tags.size) source = 'regular';
    }
  } catch (err) {
    console.warn('[/members] regular war lookup failed:', err.message);
  }

  if (!tags.size) {
    try {
      const cwl = await findOurCwlWar();
      const war = cwl?.war;
      if (war && war.state && war.state !== 'notInWar') {
        for (const m of war.clan?.members || []) {
          const tag = normalizeTag(m.tag);
          if (tag) tags.add(tag);
        }
        if (tags.size) source = 'cwl';
      }
    } catch (err) {
      console.warn('[/members] CWL war lookup failed:', err.message);
    }
  }

  return { tags, source };
}

/**
 * Ladder league name from clan member payload.
 * Current CoC API uses `leagueTier`; older payloads may still send `league`.
 * "Unranked" is treated as empty → UI shows —.
 */
function memberLeagueName(m) {
  const tier =
    m?.leagueTier && typeof m.leagueTier === 'object'
      ? m.leagueTier
      : m?.league && typeof m.league === 'object'
        ? m.league
        : null;
  if (!tier) return null;
  const name = tier.name;
  if (!name || !String(name).trim()) return null;
  const trimmed = String(name).trim();
  if (/^unranked$/i.test(trimmed)) return null;
  return trimmed;
}

function memberTrophies(m) {
  if (m == null) return null;
  if (typeof m.trophies === 'number') return m.trophies;
  if (m.trophies != null && m.trophies !== '') {
    const n = Number(m.trophies);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function memberTownHall(m) {
  if (m == null) return 0;
  const th = m.townHallLevel ?? m.townhallLevel;
  if (typeof th === 'number') return th;
  if (th != null && th !== '') {
    const n = Number(th);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function isLinked(tag, linksMap) {
  return Boolean(tag && linksMap.has(tag) && (linksMap.get(tag) || []).length > 0);
}

function buildMembersHtml(members, linksMap, warTags, warSource, t) {
  const linkedCount = members.filter((m) =>
    isLinked(normalizeTag(m.tag), linksMap)
  ).length;
  const inWarCount = members.filter((m) => {
    const tag = normalizeTag(m.tag);
    return tag && warTags.has(tag);
  }).length;

  const warNote =
    warSource === 'cwl'
      ? t('members.war_source_cwl')
      : warSource === 'regular'
        ? t('members.war_source_regular')
        : t('members.war_source_none');

  const rows = members
    .map((m) => {
      const tag = normalizeTag(m.tag);
      const name = escapeHtml(stripEmojis(m.name || tag || '—') || '—');
      const tagDisp = escapeHtml(formatTag(tag || m.tag || ''));
      const th = m.townHallLevel ?? m.townhallLevel ?? '—';
      const cups = memberTrophies(m);
      const cupsDisp = cups != null ? String(cups) : '—';
      const league = memberLeagueName(m);
      const leagueDisp = league
        ? escapeHtml(league)
        : escapeHtml(t('members.league_unknown'));
      const linked = isLinked(tag, linksMap)
        ? t('members.yes')
        : t('members.no');
      const inWar =
        tag && warTags.has(tag) ? t('members.yes') : t('members.no');
      return `<tr>
        <td>${name}</td>
        <td><code>${tagDisp}</code></td>
        <td>${escapeHtml(String(th))}</td>
        <td>${escapeHtml(cupsDisp)}</td>
        <td>${leagueDisp}</td>
        <td>${linked}</td>
        <td>${inWar}</td>
      </tr>`;
    })
    .join('');

  return `
    <h2>${t('members.title')}</h2>
    <p>${t('members.summary', {
      total: members.length,
      linked: linkedCount,
      inWar: inWarCount,
    })}</p>
    <p><i>${warNote}</i></p>
    <table bordered striped compact>
      <tr>
        <th>${t('members.col_name')}</th>
        <th>${t('members.col_tag')}</th>
        <th>${t('members.col_th')}</th>
        <th>${t('members.col_trophies')}</th>
        <th>${t('members.col_league')}</th>
        <th>${t('members.col_linked')}</th>
        <th>${t('members.col_in_war')}</th>
      </tr>
      ${rows}
    </table>
  `.trim();
}

function buildMembersText(members, linksMap, warTags, warSource, t) {
  const lines = [];
  lines.push(`<b>${t('members.title')}</b>`);
  lines.push(
    t('members.summary', {
      total: members.length,
      linked: members.filter((m) => isLinked(normalizeTag(m.tag), linksMap))
        .length,
      inWar: members.filter((m) => {
        const tag = normalizeTag(m.tag);
        return tag && warTags.has(tag);
      }).length,
    })
  );
  lines.push('');
  for (const m of members) {
    const tag = normalizeTag(m.tag);
    const name = escapeHtml(stripEmojis(m.name || tag || '—') || '—');
    const th = m.townHallLevel ?? m.townhallLevel ?? '—';
    const cups = memberTrophies(m);
    const cupsDisp = cups != null ? String(cups) : '—';
    const league = memberLeagueName(m);
    const leagueDisp = league || t('members.league_unknown');
    const linked = isLinked(tag, linksMap) ? '✅' : '❌';
    const inWar = tag && warTags.has(tag) ? '⚔️' : '—';
    lines.push(
      `${name} <code>${escapeHtml(formatTag(tag || ''))}</code> TH${th} · ${cupsDisp} · ${escapeHtml(leagueDisp)} ${linked} ${inWar}`
    );
  }
  return lines.join('\n');
}

module.exports = async function membersCommand(ctx) {
  let loadingMsg = null;
  const lang = ctx.lang || 'fa';
  const t = ctx.t.bind(ctx);

  try {
    const userId = ctx.from?.id;
    const isOwner =
      userId != null && Number(userId) === Number(config.ownerTelegramId);
    const limit = checkCommandLimit(userId, 'members', {
      limit: config.clanCmdLimit,
      windowMs: config.clanCmdWindowMs,
      isOwner,
    });
    if (!limit.allowed) {
      return ctx.reply(t('rate.members', { sec: limit.retryAfterSec }), {
        parse_mode: 'HTML',
      });
    }

    loadingMsg = await sendLoading(ctx, t('loading.members'));

    const clan = await getClan();
    const members = Array.isArray(clan.memberList)
      ? clan.memberList.slice()
      : Array.isArray(clan.members)
        ? clan.members.slice()
        : [];

    if (!members.length) {
      await deleteLoading(ctx, loadingMsg);
      loadingMsg = null;
      return ctx.reply(t('members.empty'), { parse_mode: 'HTML' });
    }

    // Highest town hall first; same TH ordered by trophies desc
    members.sort((a, b) => {
      const thDiff = memberTownHall(b) - memberTownHall(a);
      if (thDiff !== 0) return thDiff;
      return (memberTrophies(b) || 0) - (memberTrophies(a) || 0);
    });

    const tags = members.map((m) => normalizeTag(m.tag)).filter(Boolean);
    let linksMap = new Map();
    try {
      linksMap = await getLinksForTags(tags);
    } catch (err) {
      console.warn('[/members] links lookup failed:', err.message);
    }

    const { tags: warTags, source: warSource } = await getWarMemberTags();

    const html = buildMembersHtml(members, linksMap, warTags, warSource, t);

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
      console.warn('[/members] rich message failed, fallback:', richErr.message);
      return ctx.reply(
        buildMembersText(members, linksMap, warTags, warSource, t),
        { parse_mode: 'HTML', disable_web_page_preview: true }
      );
    }
  } catch (err) {
    console.error('[/members]', err.message);
    return replaceLoadingText(
      ctx,
      loadingMsg,
      clashUserMessage(err, t, 'members.fetch_error')
    );
  }
};

module.exports.buildMembersHtml = buildMembersHtml;
module.exports.getWarMemberTags = getWarMemberTags;
module.exports.memberLeagueName = memberLeagueName;
module.exports.memberTrophies = memberTrophies;
module.exports.memberTownHall = memberTownHall;
