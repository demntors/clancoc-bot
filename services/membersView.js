/**
 * Pure view helpers for /members: argument parsing, filtering, sorting,
 * pagination and CSV export.
 *
 * Kept free of config/database/telegram imports so the whole thing can be
 * unit-tested directly. `commands/members.js` does the I/O and calls in here.
 */
const { normalizeTag } = require('../utils/helpers');
const { leagueRank, byLeague } = require('./leagueRank');

/** Rows shown per page. Telegram's rich text has a practical size limit. */
const PAGE_SIZE = 20;

/** Accepted sort modes, first one is the default. */
const SORTS = ['th', 'trophies', 'name'];

const FILTERS = ['all', 'unlinked', 'linked', 'war', 'nowar'];

/**
 * Parse `/members` arguments.
 *
 *   /members              -> everything, sorted by TH
 *   /members unlinked     -> only members with no linked Telegram account
 *   /members war          -> only members on the current war roster
 *   /members sort:trophies
 *   /members th16         -> only town hall 16
 *   /members export       -> CSV of the (filtered) roster
 *
 * Unknown tokens are reported back so the command can show usage instead of
 * silently ignoring a typo.
 */
function parseArgs(raw) {
  const text = String(raw || '').trim();
  const tokens = text ? text.split(/\s+/) : [];

  let filter = 'all';
  let th = null;
  let sort = 'th';
  let exportCsv = false;
  const unknown = [];

  for (const token of tokens) {
    const lower = token.toLowerCase();

    if (lower === 'export' || lower === 'csv') {
      exportCsv = true;
      continue;
    }

    if (lower.startsWith('sort:')) {
      const mode = lower.slice(5);
      if (SORTS.includes(mode)) sort = mode;
      else unknown.push(token);
      continue;
    }

    if (FILTERS.includes(lower)) {
      filter = lower;
      continue;
    }

    // "th17" / "TH 17" (the latter arrives as two tokens only if quoted, so
    // the joined form is what users actually type).
    const thMatch = /^th(\d{1,2})$/.exec(lower);
    if (thMatch) {
      const n = Number(thMatch[1]);
      if (n >= 1 && n <= 99) {
        th = n;
        filter = 'th';
      } else {
        unknown.push(token);
      }
      continue;
    }

    unknown.push(token);
  }

  return { filter, th, sort, exportCsv, unknown };
}

function memberTag(m) {
  return m && typeof m.tag === 'string' ? m.tag : null;
}

/**
 * League name from a clan-member payload.
 *
 * Current CoC API uses `leagueTier`; older payloads send `league`. Both are
 * objects with a `name`. Returns null when there is no ranked league —
 * "Unranked" counts as none.
 */
function leagueNameOf(m) {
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

function toggle(fn) {
  return (a, b) => {
    const left = fn(a);
    const right = fn(b);
    return left < right ? -1 : left > right ? 1 : 0;
  };
}

function byTh(a, b) {
  const left = a.th;
  const right = b.th;
  return left < right ? -1 : left > right ? 1 : 0;
}

function byTrophies(a, b) {
  const left = a.trophies == null ? -1 : a.trophies;
  const right = b.trophies == null ? -1 : b.trophies;
  return left < right ? -1 : left > right ? 1 : 0;
}

function byName(a, b) {
  const left = String(a.name || '').toLowerCase();
  const right = String(b.name || '').toLowerCase();
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Sort orders.
 *
 * `trophies` is really "best player first": league tier outranks trophies,
 * because trophies reset every weekly tournament and a low-league account can
 * hold more cups than a Dragon-tier one. An account with no ranked league
 * sorts below every ranked account.
 */
const COMPARATORS = {
  // Highest town hall first, then best league, then trophies.
  th: (a, b) => byTh(b, a) || byLeague(a, b) || byTrophies(b, a) || byName(a, b),
  trophies: (a, b) => byLeague(a, b) || byTrophies(b, a) || byTh(b, a) || byName(a, b),
  name: byName,
};

/**
 * Normalise an API member into the shape the view uses. `linked` and `inWar`
 * are resolved by the caller because they need the DB and the war state.
 *
 * `tag` is stored normalised (no `#`, uppercased) because that is the form the
 * DB column and the war roster both use as a key. Keeping the raw `#TAG` here
 * would silently miss every lookup and render the whole clan as unlinked.
 */
function normalizeMember(m) {
  const tag = memberTag(m);
  return {
    tag: tag ? normalizeTag(tag) : null,
    name: m && m.name ? String(m.name) : '',
    th:
      m && (typeof m.townHallLevel === 'number' || typeof m.townhallLevel === 'number')
        ? m.townHallLevel ?? m.townhallLevel
        : Number(m?.townHallLevel ?? m?.townhallLevel) || 0,
    trophies:
      m && m.trophies != null && m.trophies !== '' && Number.isFinite(Number(m.trophies))
        ? Number(m.trophies)
        : null,
    league: m || null,
    // Rank of the ranked league, or null when the account has none. Used as
    // the primary sort key: trophies reset weekly, league tier does not.
    leagueRank: leagueRank(leagueNameOf(m)),
    linked: Boolean(m && m.__linked),
    inWar: Boolean(m && m.__inWar),
    raw: m,
  };
}

/**
 * @param {Array} rows normalised members (see normalizeMember)
 * @param {{filter: string, th: number|null}} opts
 */
function filterMembers(rows, opts = {}) {
  const filter = opts.filter || 'all';
  switch (filter) {
    case 'unlinked':
      return rows.filter((r) => !r.linked);
    case 'linked':
      return rows.filter((r) => r.linked);
    case 'war':
      return rows.filter((r) => r.inWar);
    case 'nowar':
      return rows.filter((r) => !r.inWar);
    case 'th': {
      const th = Number(opts.th);
      return rows.filter((r) => r.th === th);
    }
    default:
      return rows;
  }
}

function sortMembers(rows, sort = 'th') {
  const cmp = COMPARATORS[sort] || COMPARATORS.th;
  return rows.slice().sort(cmp);
}

/**
 * Page slice. Page is 1-indexed and clamped, so a stale button from an older
 * message (when the roster has since shrunk) still lands on the last page
 * instead of returning nothing.
 */
function paginate(rows, page = 1, perPage = PAGE_SIZE) {
  const size = Math.max(1, Number(perPage) || PAGE_SIZE);
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const raw = Number(page);
  const current = Math.min(Math.max(Number.isFinite(raw) ? Math.trunc(raw) : 1, 1), pages);
  const start = (current - 1) * size;
  return {
    items: rows.slice(start, start + size),
    page: current,
    pages,
    total,
    hasPrev: current > 1,
    hasNext: current < pages,
    from: total === 0 ? 0 : start + 1,
    to: Math.min(start + size, total),
  };
}

/** Quote a CSV field: only when it contains a delimiter, quote or newline. */
function csvField(value) {
  const s = value == null ? '' : String(value);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/**
 * CSV export. A leading UTF-8 BOM is included so Excel opens Persian names in
 * the right encoding instead of mojibake — the single most common complaint
 * about these exports.
 */
function buildCsv(rows, opts = {}) {
  const header = opts.header || [
    'name',
    'tag',
    'townHall',
    'trophies',
    'league',
    'linked',
    'inWar',
  ];
  const lines = [header.join(',')];
  for (const r of rows) {
    lines.push(
      [
        csvField(r.name),
        csvField(r.tag),
        csvField(r.th || ''),
        csvField(r.trophies == null ? '' : r.trophies),
        csvField(opts.leagueOf ? opts.leagueOf(r) : ''),
        csvField(r.linked ? 'yes' : 'no'),
        csvField(r.inWar ? 'yes' : 'no'),
      ].join(',')
    );
  }
  return `\ufeff${lines.join('\r\n')}\r\n`;
}

module.exports = {
  PAGE_SIZE,
  SORTS,
  FILTERS,
  parseArgs,
  normalizeMember,
  filterMembers,
  sortMembers,
  paginate,
  buildCsv,
  csvField,
  COMPARATORS,
};
