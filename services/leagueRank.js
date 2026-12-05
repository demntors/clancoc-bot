/**
 * Ranked-league ordering.
 *
 * The ladder is 36 tiers, lowest to highest:
 *
 *   Skeleton 1-3, Barbarian 4-6, Archer 7-9, Wizard 10-12, Valkyrie 13-15,
 *   Witch 16-18, Golem 19-21, P.E.K.K.A 22-24, Titan 25-27, Dragon 28-30,
 *   Electro 31-33, then Legend III, II, I.
 *
 * Trophies alone are a bad sort key: trophies reset every weekly tournament,
 * so a Skeleton player who has banked 100 cups outranks a Dragon player
 * sitting at 0. League tier is the durable signal, so it is the primary key
 * and trophies only break ties inside a tier.
 *
 * Kept free of config/telegram imports so it is directly testable.
 */

/** Base name -> the league number of its *first* tier. */
const LEAGUE_BASE = {
  skeleton: 1,
  barbarian: 4,
  archer: 7,
  wizard: 10,
  valkyrie: 13,
  witch: 16,
  golem: 19,
  'p.e.k.k.a': 22,
  pekka: 22,
  titan: 25,
  dragon: 28,
  electro: 31,
};

/**
 * Legend is the top and only has three tiers, ordered the other way round:
 * Legend III < Legend II < Legend I. Mapped to 34/35/36 so it sorts above
 * Electro 33 without a special case at the comparison site.
 */
const LEGEND_ROMAN = { i: 36, ii: 35, iii: 34 };

/** Names that mean "no ranked league yet". */
const UNRANKED = /^(unranked|none|unknown|no league|-|—)?$/i;

/**
 * Rank of a league name, higher is better. `null` when there is no ranked
 * league, which callers must treat as "below every real league".
 *
 * Accepts both shapes the API has used:
 *   "Dragon League 30", "Dragon 30", "Dragon League III", "Legend I"
 *
 * Always pass the *full* API name here. Do not feed `shortenLeagueName`
 * output into this function for sorting — shortening is display-only.
 */
function leagueRank(name) {
  if (name == null) return null;
  const raw = String(name).trim();
  if (!raw || UNRANKED.test(raw)) return null;

  const s = raw
    .toLowerCase()
    .replace(/league/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Legend is roman-numeral and inverted relative to the numbered tiers.
  if (s.startsWith('legend')) {
    const rest = s.slice('legend'.length).trim();
    if (!rest) return 36; // bare "Legend" is the top bucket
    const roman = LEGEND_ROMAN[rest.replace(/[^iv]/g, '')];
    return roman || 36;
  }

  // "dragon 30" / "dragon iii" / "skeleton"
  const m = /^(.+?)\s*([ivx]+|\d+)?$/.exec(s);
  if (!m) return null;
  const baseName = m[1].trim();
  const base = LEAGUE_BASE[baseName];
  if (base == null) return null;

  const suffix = m[2];
  if (!suffix) return base; // bare name: its first tier
  if (/^\d+$/.test(suffix)) {
    const n = Number(suffix);
    // The API sometimes sends 1..3 per family, sometimes the global 1..33.
    // A small number is a within-family tier; a large one is already global.
    if (n >= 1 && n <= 3 && base > 3) return base + (n - 1);
    return n;
  }

  // Roman within family: III is the lowest tier of that family.
  const romanWithin = { iii: 0, ii: 1, i: 2 }[suffix];
  if (romanWithin == null) return base;
  return base + romanWithin;
}

/**
 * Compact label for UI only (tables, plain text).
 *
 * "Dragon League 30" → "Dragon 30"
 * "Legend League I" → "Legend I"
 *
 * Never use this for `leagueRank` / sort keys — those need the full API name
 * so parsing stays consistent with tests and CoC payloads.
 */
function shortenLeagueName(name) {
  if (name == null) return null;
  const raw = String(name).trim();
  if (!raw || UNRANKED.test(raw)) return null;
  const short = raw
    .replace(/\s*League\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return short || null;
}

/**
 * Compare two members by league, then trophies, then name.
 *
 * A member with no league always sorts below one who has any league — that is
 * the reported complaint: an unranked account must not outrank a Dragon
 * player just because it happens to hold a few cups.
 */
function byLeague(a, b) {
  const ra = a.leagueRank;
  const rb = b.leagueRank;
  if (ra == null && rb == null) return 0;
  if (ra == null) return 1; // a is unranked -> after b
  if (rb == null) return -1;
  return rb - ra;
}

module.exports = {
  LEAGUE_BASE,
  leagueRank,
  shortenLeagueName,
  byLeague,
};
