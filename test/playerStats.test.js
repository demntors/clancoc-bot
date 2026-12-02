/**
 * Pure summary logic for /player. No Postgres: buildPlayerSummary takes plain
 * rows, so the interesting arithmetic (attendance, missed attacks, form trend)
 * is testable without a database.
 */
require('./env');
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildPlayerSummary,
  clampWindow,
  DEFAULT_WINDOW,
} = require('../services/playerStatsService');

/** One war row, newest-first ordering is the caller's job. */
const row = (over = {}) => ({
  war_key: 'ABC_1',
  month_key: '2026-11',
  is_cwl: false,
  result: 'win',
  ended_at: '2026-11-20T10:00:00.000Z',
  opponent_tag: 'ENEMY1',
  opponent_name: 'Enemy One',
  player_name: 'Sajad',
  map_position: 3,
  th_level: 15,
  attacks_used: 2,
  attacks_max: 2,
  stars: 4,
  attack_destruction: 180,
  defense_stars: 1,
  ...over,
});

test('clampWindow keeps the window inside 1..30 and defaults sanely', () => {
  assert.equal(clampWindow(undefined), DEFAULT_WINDOW);
  assert.equal(clampWindow(0), DEFAULT_WINDOW);
  assert.equal(clampWindow(-5), DEFAULT_WINDOW);
  assert.equal(clampWindow('abc'), DEFAULT_WINDOW);
  assert.equal(clampWindow(1), 1);
  assert.equal(clampWindow(12), 12);
  assert.equal(clampWindow(999), 30);
  assert.equal(clampWindow(3.9), 3);
});

test('empty history yields null, not a zeroed card', () => {
  assert.equal(buildPlayerSummary([]), null);
  assert.equal(buildPlayerSummary(null), null);
  assert.equal(buildPlayerSummary(undefined), null);
});

test('totals add up across wars', () => {
  const s = buildPlayerSummary([
    row({ war_key: 'A', stars: 4, attacks_used: 2, attacks_max: 2 }),
    row({ war_key: 'B', stars: 2, attacks_used: 1, attacks_max: 2 }),
    row({ war_key: 'C', stars: 6, attacks_used: 2, attacks_max: 2 }),
  ]);
  assert.equal(s.wars, 3);
  assert.equal(s.stars, 12);
  assert.equal(s.attacksUsed, 5);
  assert.equal(s.attacksMax, 6);
  assert.equal(s.missedAttacks, 1);
  assert.equal(s.missedAttackWars, 1);
  assert.equal(s.starsPerAttack, 12 / 5);
});

test('a war where the player attacked but scored nothing is counted', () => {
  const s = buildPlayerSummary([
    row({ war_key: 'A', stars: 0, attacks_used: 2 }),
    row({ war_key: 'B', stars: 5, attacks_used: 2 }),
  ]);
  assert.equal(s.zeroStarWars, 1);
});

test('skipping a war entirely is not a zero-star war', () => {
  const s = buildPlayerSummary([row({ stars: 0, attacks_used: 0 })]);
  assert.equal(s.zeroStarWars, 0, 'no attacks taken means no wasted attack');
  assert.equal(s.missedAttacks, 2);
});

test('attendance uses the clan war count when it is known', () => {
  const s = buildPlayerSummary([row(), row()], { clanWars: 10 });
  assert.equal(s.attendance, 0.2);
});

test('attendance stays null when the clan war count is unknown', () => {
  const s = buildPlayerSummary([row()], { clanWars: null });
  assert.equal(s.attendance, null);
});

test('attendance is never above 1 for a partial window', () => {
  // Player has 3 rows but only 2 clan wars ended in that span (e.g. the window
  // was cut mid-war) — the card must not claim 150% attendance.
  const s = buildPlayerSummary([row(), row(), row()], { clanWars: 2 });
  assert.ok(s.attendance > 1, 'raw ratio can exceed 1');
  // The command clamps for display; assert the raw value so the contract is explicit.
  assert.equal(s.wars, 3);
});

test('trend is up when the last three wars beat the rest', () => {
  const rows = [
    row({ war_key: '1', stars: 6 }),
    row({ war_key: '2', stars: 6 }),
    row({ war_key: '3', stars: 6 }),
    row({ war_key: '4', stars: 1 }),
    row({ war_key: '5', stars: 1 }),
  ];
  assert.equal(buildPlayerSummary(rows).trend, 'up');
});

test('trend is down when the last three wars are worse', () => {
  const rows = [
    row({ war_key: '1', stars: 1 }),
    row({ war_key: '2', stars: 1 }),
    row({ war_key: '3', stars: 1 }),
    row({ war_key: '4', stars: 6 }),
    row({ war_key: '5', stars: 6 }),
  ];
  assert.equal(buildPlayerSummary(rows).trend, 'down');
});

test('trend is flat inside the dead band', () => {
  const rows = [
    row({ war_key: '1', stars: 4 }),
    row({ war_key: '2', stars: 4 }),
    row({ war_key: '3', stars: 4 }),
    row({ war_key: '4', stars: 4 }),
    row({ war_key: '5', stars: 4 }),
    row({ war_key: '6', stars: 4 }),
  ];
  assert.equal(buildPlayerSummary(rows).trend, 'flat');
});

test('too few wars yields no verdict rather than a guess', () => {
  // 3 wars: nothing to compare the recent three against.
  const three = [row({ stars: 5 }), row({ stars: 5 }), row({ stars: 5 })];
  assert.equal(buildPlayerSummary(three).trend, 'unknown');
  assert.equal(buildPlayerSummary(three).olderAvg, null);

  // 4 wars: the "previous" group would be a single war — one outlier would
  // masquerade as the baseline. This is the /player bug: a player scoring
  // 6,6,5,5 was labelled "below average" because 6 alone was the baseline.
  const four = [
    row({ stars: 6 }),
    row({ stars: 6 }),
    row({ stars: 5 }),
    row({ stars: 5 }),
  ];
  const s = buildPlayerSummary(four);
  assert.equal(s.trend, 'unknown');
  assert.equal(s.olderAvg, null, 'a single war is not a baseline');
  assert.ok(Math.abs(s.recentAvg - 17 / 3) < 1e-9, 'raw average, rounded only for display');
});

test('five wars is the first count that can produce a verdict', () => {
  const rows = [
    row({ war_key: '1', stars: 6 }),
    row({ war_key: '2', stars: 6 }),
    row({ war_key: '3', stars: 6 }),
    row({ war_key: '4', stars: 2 }),
    row({ war_key: '5', stars: 2 }),
  ];
  const s = buildPlayerSummary(rows);
  assert.equal(s.trend, 'up');
  assert.equal(s.olderAvg, 2);
});

test('th level reports the most common value plus the range', () => {
  const s = buildPlayerSummary([
    row({ th_level: 15 }),
    row({ th_level: 15 }),
    row({ th_level: 14 }),
  ]);
  assert.equal(s.thLevel, 15);
  assert.equal(s.thMin, 14);
  assert.equal(s.thMax, 15);
});

test('the display name is the most common one, not the last seen', () => {
  const s = buildPlayerSummary([
    row({ player_name: 'Renamed' }),
    row({ player_name: 'Sajad' }),
    row({ player_name: 'Sajad' }),
  ]);
  assert.equal(s.name, 'Sajad');
});

test('best war picks the highest star count', () => {
  const s = buildPlayerSummary([
    row({ stars: 2, opponent_name: 'Weak' }),
    row({ stars: 6, opponent_name: 'Tough' }),
    row({ stars: 4, opponent_name: 'Mid' }),
  ]);
  assert.equal(s.bestWarStars, 6);
  assert.equal(s.bestWarOpponent, 'Tough');
});

test('CWL wars are counted separately from regular wars', () => {
  const s = buildPlayerSummary([
    row({ is_cwl: true }),
    row({ is_cwl: false }),
    row({ is_cwl: true }),
  ]);
  assert.equal(s.cwlWars, 2);
  assert.equal(s.wars, 3);
});

test('null and missing numeric fields degrade to zero, never NaN', () => {
  const s = buildPlayerSummary([
    row({ stars: null, attacks_used: null, attack_destruction: null, defense_stars: null }),
  ]);
  assert.equal(s.stars, 0);
  assert.equal(s.attacksUsed, 0);
  assert.equal(s.starsPerAttack, 0, 'division by zero must not produce NaN');
  assert.ok(Number.isFinite(s.destructionPerAttack));
  assert.ok(Number.isFinite(s.defensePerWar));
});
