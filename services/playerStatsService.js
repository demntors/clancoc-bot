/**
 * Per-player war history for /player.
 *
 * Everything here reads data the bot already stores (war_player_stats +
 * recorded_wars) — no new API surface, no schema change. The pure summary
 * function is exported separately so it can be unit-tested without Postgres.
 */
const { query } = require('../database');
const { normalizeTag } = require('../utils/helpers');

const DEFAULT_WINDOW = 12;

/** How many of the player's wars to consider. Bounded to keep the card short. */
function clampWindow(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return DEFAULT_WINDOW;
  return Math.min(Math.max(Math.trunc(v), 1), 30);
}

/**
 * Player rows, newest war first. `ended_at` can be null for a war that was
 * recorded from saved state before its end time was known, so NULLS LAST.
 */
async function fetchPlayerHistory(tag, windowSize = DEFAULT_WINDOW) {
  const clean = normalizeTag(tag);
  if (!clean) return [];
  const res = await query(
    `SELECT rw.war_key,
            rw.month_key,
            rw.is_cwl,
            rw.result,
            rw.ended_at,
            rw.opponent_tag,
            rw.opponent_name,
            wps.player_name,
            wps.map_position,
            wps.th_level,
            wps.attacks_used,
            wps.attacks_max,
            wps.stars,
            wps.attack_destruction,
            wps.defense_stars
       FROM war_player_stats wps
       JOIN recorded_wars rw ON rw.war_key = wps.war_key
      WHERE wps.player_tag = $1
      ORDER BY rw.ended_at DESC NULLS LAST, rw.recorded_at DESC
      LIMIT $2`,
    [clean, clampWindow(windowSize)]
  );
  return res.rows;
}

/**
 * How many clan wars happened in the same span as the player's rows. Used for
 * attendance: "10 of 14 wars" says more than "10 wars".
 */
async function countClanWarsSince(oldestEndedAt) {
  if (!oldestEndedAt) return null;
  const res = await query(
    `SELECT COUNT(*)::int AS n FROM recorded_wars WHERE ended_at >= $1`,
    [oldestEndedAt]
  );
  return res.rows[0]?.n ?? null;
}

function modeOf(values) {
  const counts = new Map();
  for (const v of values) {
    if (v == null) continue;
    counts.set(v, (counts.get(v) || 0) + 1);
  }
  let best = null;
  let bestCount = 0;
  for (const [v, c] of counts) {
    if (c > bestCount) {
      best = v;
      bestCount = c;
    }
  }
  return best;
}

/**
 * Turn raw rows into the numbers the card shows. Pure: no I/O.
 *
 * @param {Array} rows  newest-first rows from fetchPlayerHistory
 * @param {{clanWars?: number|null}} opts
 * @returns {object|null} null when the player has no recorded wars
 */
function buildPlayerSummary(rows, { clanWars = null } = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return null;

  const wars = rows.length;
  let attacksUsed = 0;
  let attacksMax = 0;
  let stars = 0;
  let destruction = 0;
  let defenseStars = 0;
  let zeroStarWars = 0;
  let missedAttackWars = 0;
  let cwlWars = 0;

  const thLevels = [];
  const names = [];

  for (const r of rows) {
    const used = Number(r.attacks_used) || 0;
    const max = Number(r.attacks_max) || 0;
    const s = Number(r.stars) || 0;
    attacksUsed += used;
    attacksMax += max;
    stars += s;
    destruction += Number(r.attack_destruction) || 0;
    defenseStars += Number(r.defense_stars) || 0;
    if (used > 0 && s === 0) zeroStarWars += 1;
    if (used < max) missedAttackWars += 1;
    if (r.is_cwl) cwlWars += 1;
    if (r.th_level != null) thLevels.push(Number(r.th_level));
    if (r.player_name) names.push(r.player_name);
  }

  const missedAttacks = Math.max(0, attacksMax - attacksUsed);
  const starsPerAttack = attacksUsed > 0 ? stars / attacksUsed : 0;
  const defensePerWar = defenseStars / wars;
  const destructionPerAttack =
    attacksUsed > 0 ? destruction / attacksUsed : 0;

  // Form: most recent 3 wars vs the rest. Newest-first input, so slice(0,3).
  const recent = rows.slice(0, 3);
  const older = rows.slice(3);
  const avgStars = (list) =>
    list.length
      ? list.reduce((a, r) => a + (Number(r.stars) || 0), 0) / list.length
      : null;
  // Both groups need at least two wars: comparing the last three against a
  // single war makes one outlier look like a baseline. A player with 4 wars
  // used to get a trend verdict from a "previous" group of exactly 1 war,
  // which flagged consistent 6-star players as declining.
  const MIN_GROUP = 2;
  const recentAvg = recent.length >= MIN_GROUP ? avgStars(recent) : null;
  const olderAvg = older.length >= MIN_GROUP ? avgStars(older) : null;

  let trend = 'unknown';
  if (recentAvg != null && olderAvg != null) {
    trend = 'flat';
    if (recentAvg > olderAvg + 0.5) trend = 'up';
    else if (recentAvg < olderAvg - 0.5) trend = 'down';
  }

  const bestWar = rows.reduce(
    (best, r) =>
      (Number(r.stars) || 0) > (Number(best?.stars) || 0) ? r : best,
    null
  );

  return {
    name: modeOf(names),
    wars,
    clanWars,
    attendance: clanWars ? wars / clanWars : null,
    cwlWars,
    attacksUsed,
    attacksMax,
    missedAttacks,
    missedAttackWars,
    zeroStarWars,
    stars,
    starsPerAttack,
    destructionPerAttack,
    defenseStars,
    defensePerWar,
    thLevel: modeOf(thLevels),
    thMin: thLevels.length ? Math.min(...thLevels) : null,
    thMax: thLevels.length ? Math.max(...thLevels) : null,
    recentAvg,
    olderAvg,
    trend,
    bestWarStars: bestWar ? Number(bestWar.stars) || 0 : 0,
    bestWarOpponent: bestWar
      ? bestWar.opponent_name || bestWar.opponent_tag || null
      : null,
    rows,
  };
}

module.exports = {
  DEFAULT_WINDOW,
  clampWindow,
  fetchPlayerHistory,
  countClanWarsSince,
  buildPlayerSummary,
};
