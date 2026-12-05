/**
 * /members — clan roster with tag, TH, trophies, league, link, war flag.
 *
 * Sources:
 * - Clan API memberList (name, tag, TH, trophies, leagueTier)
 * - user_accounts for Telegram link status (batch)
 * - Current regular war, else active CWL day, for "in war" tags
 *
 * Views:
 *   /members                    full roster, sorted by TH
 *   /members unlinked           only members with no linked account
 *   /members war                only the current war roster
 *   /members th16               only town hall 16
 *   /members sort:trophies      change the sort
 *   /members export             CSV file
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
const {
  parseArgs,
  normalizeMember,
  filterMembers,
  sortMembers,
  buildCsv,
} = require('../services/membersView');
const { shortenLeagueName } = require('../services/leagueRank');

/**
 * Our current war roster (regular preferred, else CWL), with the per-member
 * war stats that the API already gives us.
 *
 * @returns {Promise<{byTag: Map<string, object>, source: string|null, war: object|null}>}
 */
async function getWarRoster() {
  const byTag = new Map();
  let source = null;
  let warFound = null;

  const absorb = (war) => {
    for (const m of war?.clan?.members || []) {
      const tag = normalizeTag(m.tag);
      if (tag) byTag.set(tag, m);
    }
  };

  try {
    const regular = await resolveRegularWar();
    const war = regular?.war;
    if (war && war.state && war.state !== 'notInWar') {
      absorb(war);
      if (byTag.size) {
        source = 'regular';
        warFound = war;
      }
    }
  } catch (err) {
    console.warn('[/members] regular war lookup failed:', err.message);
  }

  if (!byTag.size) {
    try {
      const cwl = await findOurCwlWar();
      const war = cwl?.war;
      if (war && war.state && war.state !== 'notInWar') {
        absorb(war);
        if (byTag.size) {
          source = 'cwl';
          warFound = war;
        }
      }
    } catch (err) {
      console.warn('[/members] CWL war lookup failed:', err.message);
    }
  }

  return { byTag, source, war: warFound };
}

/** Telegram rejects rich messages above this many characters. */
const RICH_MESSAGE_LIMIT = 4096;

/**
 * Full ladder name from clan member payload (for rank / CSV source).
 * Current CoC API uses `leagueTier`; older payloads may still send `league`.
 * "Unranked" is treated as empty.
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

/** Display label only — never used as sort key. */
function displayLeagueLabel(m) {
  return shortenLeagueName(memberLeagueName(m));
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

/**
 * War column: whether the member is on the current war roster, nothing more.
 */
function warCell(row) {
  return row.inWar ? '✅' : '—';
}

function displayName(row) {
  return escapeHtml(stripEmojis(row.name || row.tag || '—') || '—');
}

function displayLeague(row, t) {
  const league = displayLeagueLabel(row.raw);
  return league ? escapeHtml(league) : escapeHtml(t('members.league_unknown'));
}

function titleFor(args, t) {
  if (args.filter === 'unlinked') return t('members.title_unlinked');
  if (args.filter === 'linked') return t('members.title_linked');
  if (args.filter === 'war') return t('members.title_war');
  if (args.filter === 'nowar') return t('members.title_nowar');
  if (args.filter === 'th') return t('members.title_th', { th: args.th });
  return t('members.title');
}

/**
 * @param {object} [opts]
 * @param {number} [opts.part] 1-based part index when splitting
 * @param {number} [opts.parts] total parts
 * @param {number} [opts.totalRows] full filtered count (summary)
 * @param {number} [opts.linkedCount] full linked count when splitting
 * @param {number} [opts.inWarCount] full in-war count when splitting
 * @param {boolean} [opts.includeMeta] summary + war note (false on continuation)
 */
function buildMembersHtml(rows, warByTag, warSource, t, title, opts = {}) {
  const totalRows = opts.totalRows != null ? opts.totalRows : rows.length;
  const linkedCount =
    opts.linkedCount != null
      ? opts.linkedCount
      : rows.filter((r) => r.linked).length;
  const inWarCount =
    opts.inWarCount != null
      ? opts.inWarCount
      : rows.filter((r) => r.inWar).length;
  const includeMeta = opts.includeMeta !== false;
  let heading = title || t('members.heading');
  if (opts.parts > 1 && opts.part) {
    heading = `${heading} (${opts.part}/${opts.parts})`;
  }

  const warNote =
    warSource === 'cwl'
      ? t('members.war_source_cwl')
      : warSource === 'regular'
        ? t('members.war_source_regular')
        : t('members.war_source_none');

  const table = rows
    .map((row) => {
      const tagDisp = escapeHtml(formatTag(row.tag || ''));
      const cupsDisp = row.trophies != null ? String(row.trophies) : '—';
      const linked = row.linked ? t('members.yes') : t('members.no');
      const war = warCell(row);
      return (
        `<tr><td>${displayName(row)}</td>` +
        `<td><code>${tagDisp}</code></td>` +
        `<td>${escapeHtml(String(row.th || '—'))}</td>` +
        `<td>${escapeHtml(cupsDisp)}</td>` +
        `<td>${displayLeague(row, t)}</td>` +
        `<td>${linked}</td>` +
        `<td>${war}</td></tr>`
      );
    })
    .join('');

  let html = `<h2>${heading}</h2>`;
  if (includeMeta) {
    html +=
      `<p>${t('members.summary', {
        total: totalRows,
        linked: linkedCount,
        inWar: inWarCount,
      })}</p>` +
      `<p><i>${warNote}</i></p>`;
  }
  html +=
    `<table bordered striped compact><tr>` +
    `<th>${t('members.col_name')}</th>` +
    `<th>${t('members.col_tag')}</th>` +
    `<th>${t('members.col_th')}</th>` +
    `<th>${t('members.col_trophies')}</th>` +
    `<th>${t('members.col_league')}</th>` +
    `<th>${t('members.col_linked')}</th>` +
    `<th>${t('members.col_in_war')}</th>` +
    `</tr>${table}</table>`;
  return html;
}

function buildMembersText(rows, warByTag, warSource, t, title, opts = {}) {
  const totalRows = opts.totalRows != null ? opts.totalRows : rows.length;
  const linkedCount =
    opts.linkedCount != null
      ? opts.linkedCount
      : rows.filter((r) => r.linked).length;
  const inWarCount =
    opts.inWarCount != null
      ? opts.inWarCount
      : rows.filter((r) => r.inWar).length;
  const includeMeta = opts.includeMeta !== false;
  let heading = title || t('members.heading');
  if (opts.parts > 1 && opts.part) {
    heading = `${heading} (${opts.part}/${opts.parts})`;
  }
  const lines = [];
  lines.push(`<b>${heading}</b>`);
  if (includeMeta) {
    lines.push(
      t('members.summary', {
        total: totalRows,
        linked: linkedCount,
        inWar: inWarCount,
      })
    );
    lines.push('');
  }
  for (const row of rows) {
    const th = row.th || '—';
    const cups = row.trophies != null ? String(row.trophies) : '—';
    const league = displayLeagueLabel(row.raw) || t('members.league_unknown');
    const linked = row.linked ? '✅' : '❌';
    const war = warCell(row);
    lines.push(
      `${displayName(row)} <code>${escapeHtml(formatTag(row.tag || ''))}</code> TH${th} · ${cups} · ${escapeHtml(league)} ${linked} ${war}`
    );
  }
  return lines.join('\n');
}

async function sendRich(ctx, html, lang) {
  return withTelegramRetry(
    () =>
      ctx.telegram.callApi('sendRichMessage', {
        chat_id: ctx.chat.id,
        rich_message: { html, is_rtl: isRtl(lang) },
      }),
    { maxRetries: config.telegramMaxRetries }
  );
}

/**
 * Prefer one rich message; if over the limit, two rich halves; else plain text.
 * Never drops members.
 */
async function sendRosterMessages(ctx, filtered, warByTag, warSource, t, heading, linksFailed, lang) {
  const note = linksFailed ? `<br/><i>${t('members.links_unavailable')}</i>` : '';
  const noteText = linksFailed ? `\n\n${t('members.links_unavailable')}` : '';

  const fullHtml = `${buildMembersHtml(filtered, warByTag, warSource, t, heading)}${note}`;

  if (fullHtml.length <= RICH_MESSAGE_LIMIT) {
    try {
      return await sendRich(ctx, fullHtml, lang);
    } catch (richErr) {
      console.warn('[/members] rich message failed, fallback:', richErr.message);
    }
    const plainText = `${buildMembersText(filtered, warByTag, warSource, t, heading)}${noteText}`;
    return ctx.reply(plainText, {
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    });
  }

  // Split into two messages so a full 50 still uses tables when possible.
  const mid = Math.ceil(filtered.length / 2);
  const part1 = filtered.slice(0, mid);
  const part2 = filtered.slice(mid);
  const optsBase = {
    parts: 2,
    totalRows: filtered.length,
    linkedCount: filtered.filter((r) => r.linked).length,
    inWarCount: filtered.filter((r) => r.inWar).length,
  };

  const html1 = `${buildMembersHtml(part1, warByTag, warSource, t, heading, {
    ...optsBase,
    part: 1,
    includeMeta: true,
  })}${note}`;
  const html2 = buildMembersHtml(part2, warByTag, warSource, t, heading, {
    ...optsBase,
    part: 2,
    includeMeta: false,
  });

  if (html1.length <= RICH_MESSAGE_LIMIT && html2.length <= RICH_MESSAGE_LIMIT) {
    console.warn(
      `[/members] roster is ${fullHtml.length} chars; sending as 2 rich messages (${part1.length}+${part2.length})`
    );
    try {
      await sendRich(ctx, html1, lang);
      return await sendRich(ctx, html2, lang);
    } catch (richErr) {
      console.warn('[/members] split rich failed, text fallback:', richErr.message);
    }
  }

  console.warn(
    `[/members] roster is ${fullHtml.length} chars; using plain-text rendering`
  );
  const plainText = `${buildMembersText(filtered, warByTag, warSource, t, heading)}${noteText}`;
  return ctx.reply(plainText, {
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  });
}

async function sendCsv(ctx, csv, t) {
  const buffer = Buffer.from(csv, 'utf8');
  return ctx.replyWithDocument(
    { source: buffer, filename: 'members.csv' },
    { caption: t('members.export_caption') }
  );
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

    const rawText = (ctx.message?.text || ctx.payload || '').replace(
      /^\/members(@\w+)?/i,
      ''
    );
    const args = parseArgs(rawText);
    if (args.unknown.length) {
      return ctx.reply(
        t('members.usage', { arg: escapeHtml(args.unknown[0]) }),
        { parse_mode: 'HTML' }
      );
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

    const tags = members.map((m) => normalizeTag(m.tag)).filter(Boolean);

    let linksMap = new Map();
    let linksFailed = false;
    try {
      linksMap = await getLinksForTags(tags);
    } catch (err) {
      linksFailed = true;
      console.warn('[/members] links lookup failed:', err.message);
    }

    const { byTag: warByTag, source: warSource } = await getWarRoster();

    const rows = members.map((m) => {
      const row = normalizeMember(m);
      row.linked = isLinked(row.tag, linksMap);
      row.inWar = Boolean(row.tag && warByTag.has(row.tag));
      return row;
    });

    // Sort uses row.leagueRank from full API league names (not shortened labels).
    const filtered = sortMembers(filterMembers(rows, args), args.sort);

    if (!filtered.length) {
      await deleteLoading(ctx, loadingMsg);
      loadingMsg = null;
      return ctx.reply(t('members.empty_filtered'), { parse_mode: 'HTML' });
    }

    if (args.exportCsv) {
      const csv = buildCsv(filtered, {
        leagueOf: (r) => memberLeagueName(r.raw) || '',
      });
      await deleteLoading(ctx, loadingMsg);
      loadingMsg = null;
      return sendCsv(ctx, csv, t);
    }

    const heading = titleFor(args, t);

    await deleteLoading(ctx, loadingMsg);
    loadingMsg = null;

    return sendRosterMessages(
      ctx,
      filtered,
      warByTag,
      warSource,
      t,
      heading,
      linksFailed,
      lang
    );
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
module.exports.buildMembersText = buildMembersText;
module.exports.getWarRoster = getWarRoster;
module.exports.getWarMemberTags = getWarRoster;
module.exports.memberLeagueName = memberLeagueName;
module.exports.displayLeagueLabel = displayLeagueLabel;
module.exports.memberTrophies = memberTrophies;
module.exports.memberTownHall = memberTownHall;
