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
  paginate,
  buildCsv,
  PAGE_SIZE,
} = require('../services/membersView');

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

/** War contribution as "2/2 ⭐4" or "—" when the member is not in the war. */
function warCell(row, warByTag, atkPer, t) {
  const wm = row.tag ? warByTag.get(row.tag) : null;
  if (!wm) return '—';
  const used = Array.isArray(wm.attacks) ? wm.attacks.length : 0;
  const stars = Array.isArray(wm.attacks)
    ? wm.attacks.reduce((s, a) => s + (a.stars || 0), 0)
    : 0;
  const mark = used >= atkPer ? '✅' : used > 0 ? '⚠️' : '❌';
  return `${mark} ${used}/${atkPer} ⭐${stars}`;
}

function displayName(row) {
  return escapeHtml(stripEmojis(row.name || row.tag || '—') || '—');
}

function displayLeague(row, t) {
  const league = memberLeagueName(row.raw);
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

function buildMembersHtml(rows, page, warByTag, atkPer, warSource, t, title) {
  const linkedCount = rows.filter((r) => r.linked).length;
  const inWarCount = rows.filter((r) => r.inWar).length;
  const heading = title || t('members.heading');

  const warNote =
    warSource === 'cwl'
      ? t('members.war_source_cwl')
      : warSource === 'regular'
        ? t('members.war_source_regular')
        : t('members.war_source_none');

  const table = page.items
    .map((row) => {
      const tagDisp = escapeHtml(formatTag(row.tag || ''));
      const cupsDisp = row.trophies != null ? String(row.trophies) : '—';
      const linked = row.linked ? t('members.yes') : t('members.no');
      const war = warCell(row, warByTag, atkPer, t);
      return `<tr>
        <td>${displayName(row)}</td>
        <td><code>${tagDisp}</code></td>
        <td>${escapeHtml(String(row.th || '—'))}</td>
        <td>${escapeHtml(cupsDisp)}</td>
        <td>${displayLeague(row, t)}</td>
        <td>${linked}</td>
        <td>${war}</td>
      </tr>`;
    })
    .join('');

  return `
    <h2>${heading}</h2>
    <p>${t('members.summary', {
      total: rows.length,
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
      ${table}
    </table>
  `.trim();
}

function buildMembersText(rows, page, warByTag, atkPer, warSource, t, title) {
  const lines = [];
  lines.push(`<b>${title || t('members.heading')}</b>`);
  lines.push(
    t('members.summary', {
      total: rows.length,
      linked: rows.filter((r) => r.linked).length,
      inWar: rows.filter((r) => r.inWar).length,
    })
  );
  lines.push('');
  for (const row of page.items) {
    const th = row.th || '—';
    const cups = row.trophies != null ? String(row.trophies) : '—';
    const league = memberLeagueName(row.raw) || t('members.league_unknown');
    const linked = row.linked ? '✅' : '❌';
    const war = warCell(row, warByTag, atkPer, t);
    lines.push(
      `${displayName(row)} <code>${escapeHtml(formatTag(row.tag || ''))}</code> TH${th} · ${cups} · ${escapeHtml(league)} ${linked} ${war}`
    );
  }
  return lines.join('\n');
}

/** Pagination row: ◀ 3/7 ▶ as callback buttons. */
function pageKeyboard(args, page) {
  const rows = [];
  const nav = [];
  const state = `${args.filter}:${args.sort}:${args.th || 0}`;
  if (page.hasPrev) {
    nav.push({ text: '◀', callback_data: `mem:${state}:${page.page - 1}` });
  }
  if (page.pages > 1) {
    nav.push({
      text: `${page.page}/${page.pages}`,
      callback_data: 'mem:noop',
    });
  }
  if (page.hasNext) {
    nav.push({ text: '▶', callback_data: `mem:${state}:${page.page + 1}` });
  }
  if (nav.length) rows.push(nav);
  return rows.length ? { inline_keyboard: rows } : undefined;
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

    // The link lookup is the only DB call here. If it fails, say so instead of
    // rendering a page where every member looks unlinked — that is a silent
    // lie and it is indistinguishable from "nobody has linked yet".
    let linksMap = new Map();
    let linksFailed = false;
    try {
      linksMap = await getLinksForTags(tags);
    } catch (err) {
      linksFailed = true;
      console.warn('[/members] links lookup failed:', err.message);
    }

    const { byTag: warByTag, source: warSource, war } = await getWarRoster();
    const atkPer =
      war?.attacksPerMember || (war?.isCwl ? 1 : 2) || 2;

    const rows = members.map((m) => {
      const row = normalizeMember(m);
      row.linked = isLinked(row.tag, linksMap);
      row.inWar = Boolean(row.tag && warByTag.has(row.tag));
      return row;
    });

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

    const page = paginate(filtered, 1, PAGE_SIZE);
    const heading = titleFor(args, t);

    await deleteLoading(ctx, loadingMsg);
    loadingMsg = null;

    const note =
      linksFailed ? `\n\n${t('members.links_unavailable')}` : '';

    try {
      return await withTelegramRetry(
        () =>
          ctx.telegram.callApi('sendRichMessage', {
            chat_id: ctx.chat.id,
            rich_message: {
              html: `${buildMembersHtml(filtered, page, warByTag, atkPer, warSource, t, heading)}${note}`,
              is_rtl: isRtl(lang),
            },
            reply_markup: pageKeyboard(args, page),
          }),
        { maxRetries: config.telegramMaxRetries }
      );
    } catch (richErr) {
      console.warn('[/members] rich message failed, fallback:', richErr.message);
      // The fallback must keep the page buttons, otherwise a roster that only
      // rendered through the plain-text path silently loses pagination.
      return ctx.reply(
        `${buildMembersText(filtered, page, warByTag, atkPer, warSource, t, heading)}${note}`,
        {
          parse_mode: 'HTML',
          disable_web_page_preview: true,
          reply_markup: pageKeyboard(args, page),
        }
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

/**
 * Pagination buttons. The callback carries the whole view state so a tap does
 * not depend on anything held in memory that a restart would lose.
 */
module.exports.membersPageAction = async function membersPageAction(ctx) {
  const t = ctx.t.bind(ctx);
  try {
    await ctx.answerCbQuery();
  } catch (_) {}

  const data = ctx.callbackQuery?.data || '';
  if (data === 'mem:noop') return;

  const [, filter, sort, thRaw, pageRaw] = data.split(':');
  const args = {
    filter: filter || 'all',
    sort: sort || 'th',
    th: Number(thRaw) || null,
    exportCsv: false,
    unknown: [],
  };
  const pageNo = Number(pageRaw) || 1;

  const msg = ctx.callbackQuery?.message;
  if (!msg) return;

  try {
    const clan = await getClan();
    const members = Array.isArray(clan.memberList)
      ? clan.memberList.slice()
      : Array.isArray(clan.members)
        ? clan.members.slice()
        : [];
    const tags = members.map((m) => normalizeTag(m.tag)).filter(Boolean);

    let linksMap = new Map();
    try {
      linksMap = await getLinksForTags(tags);
    } catch (err) {
      console.warn('[/members] page links lookup failed:', err.message);
    }

    const { byTag: warByTag, source: warSource, war } = await getWarRoster();
    const atkPer = war?.attacksPerMember || (war?.isCwl ? 1 : 2) || 2;

    const rows = members.map((m) => {
      const row = normalizeMember(m);
      row.linked = isLinked(row.tag, linksMap);
      row.inWar = Boolean(row.tag && warByTag.has(row.tag));
      return row;
    });

    const filtered = sortMembers(filterMembers(rows, args), args.sort);
    const page = paginate(filtered, pageNo, PAGE_SIZE);

    const pageTitle = titleFor(args, t);
    const body = buildMembersText(filtered, page, warByTag, atkPer, warSource, t, pageTitle);
    const view = {
      inline_keyboard: pageKeyboard(args, page)?.inline_keyboard || [],
    };

    try {
      if (view.inline_keyboard.length) view.inline_keyboard.push([{ text: t('members.btn_home'), callback_data: 'mem:all:th:0:1' }]);
      await withTelegramRetry(
        () =>
          ctx.telegram.callApi('editMessageText', {
            chat_id: msg.chat.id,
            message_id: msg.message_id,
            text: body,
            parse_mode: 'HTML',
            disable_web_page_preview: true,
            reply_markup: view.inline_keyboard.length ? view : undefined,
          }),
        { maxRetries: config.telegramMaxRetries }
      );
    } catch (err) {
      const desc = String(err?.description || err?.message || '');
      if (!/message is not modified/i.test(desc)) {
        console.warn('[/members] page edit failed:', desc.slice(0, 120));
      }
    }
  } catch (err) {
    console.warn('[/members] page action failed:', err.message);
  }
};

module.exports.buildMembersHtml = buildMembersHtml;
module.exports.buildMembersText = buildMembersText;
module.exports.getWarRoster = getWarRoster;
module.exports.getWarMemberTags = getWarRoster;
module.exports.memberLeagueName = memberLeagueName;
module.exports.memberTrophies = memberTrophies;
module.exports.memberTownHall = memberTownHall;
module.exports.pageKeyboard = pageKeyboard;
