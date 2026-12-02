/**
 * Rendering for /player. The command module pulls in config, the Clash client
 * and the database, so the two pure formatters are exercised through a small
 * i18n stub that mimics ctx.t(key, params).
 */
require('./env');
const test = require('node:test');
const assert = require('node:assert/strict');

const { t } = require('../utils/i18n');
const { buildPlayerSummary } = require('../services/playerStatsService');
const {
  buildPlayerHtml,
  buildPlayerText,
} = require('../commands/player');

const lang = 'en';
const tr = (key, params = {}) => t(key, { lng: lang, ...params });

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

const summaryOf = (rows, opts = {}) => buildPlayerSummary(rows, opts);

test('the card escapes a player name that looks like markup', () => {
  const s = summaryOf([
    row({ player_name: '<script>alert(1)</script>' }),
  ]);
  const html = buildPlayerHtml(s, '#ABC123', null, tr);
  assert.ok(!html.includes('<script>'), 'raw script tag must not survive');
  assert.ok(html.includes('&lt;script&gt;'));
});

test('the card escapes a crafted opponent name in the best-war line', () => {
  const s = summaryOf([
    row({ stars: 6, opponent_name: '<img src=x onerror=alert(1)>' }),
  ]);
  const html = buildPlayerHtml(s, '#ABC123', null, tr);
  assert.ok(!html.includes('<img'), 'raw img tag must not survive');
  assert.ok(html.includes('&lt;img'));
});

test('the card never renders NaN when fields are missing', () => {
  const s = summaryOf([
    row({ stars: null, attacks_used: null, attack_destruction: null, defense_stars: null }),
  ]);
  const html = buildPlayerHtml(s, '#ABC123', null, tr);
  assert.ok(!html.includes('NaN'), 'NaN in output means an unguarded division');
  assert.ok(!html.includes('undefined'));
});

test('attendance is clamped to 100% in the rendered card', () => {
  const s = summaryOf([row(), row(), row()], { clanWars: 2 });
  s.attendance = s.wars / s.clanWars;
  const html = buildPlayerHtml(s, '#ABC123', null, tr);
  assert.ok(!html.includes('150%'), 'must not show more than 100%');
  assert.ok(html.includes('100%'));
});

test('live profile values win over stored ones when present', () => {
  const s = summaryOf([row({ th_level: 14 })]);
  const html = buildPlayerHtml(s, '#ABC123', { townHallLevel: 16 }, tr);
  assert.ok(html.includes('TH 16'), 'live TH should be shown');
  assert.ok(!html.includes('TH 14'));
});

test('a card with no issues omits the warnings section', () => {
  const s = summaryOf([row(), row()]);
  const html = buildPlayerHtml(s, '#ABC123', null, tr);
  assert.ok(!html.includes(tr('player.title_issues')));
});

test('missed attacks surface in the warnings section', () => {
  const s = summaryOf([row({ attacks_used: 1, attacks_max: 2 })]);
  const html = buildPlayerHtml(s, '#ABC123', null, tr);
  assert.ok(html.includes(tr('player.title_issues')));
  assert.ok(html.includes(tr('player.warn_missed', { count: 1, wars: 1 })));
});

test('the plain-text fallback stays valid HTML and keeps the tag', () => {
  const s = summaryOf([row()]);
  const text = buildPlayerText(s, '#ABC123', null, tr);
  assert.ok(text.includes('<code>#ABC123</code>'));
  assert.ok(!text.includes('<h2>'), 'fallback uses Telegram HTML, not rich HTML');
});

test('a trend verdict is withheld when there are too few wars', () => {
  const s = summaryOf([row({ stars: 6 }), row({ stars: 6 }), row({ stars: 5 }), row({ stars: 5 })]);
  const html = buildPlayerHtml(s, '#ABC123', null, tr);
  assert.ok(html.includes(tr('player.trend_unknown')), 'should say not enough data');
  assert.ok(!html.includes(tr('player.trend_down')), 'must not claim a decline');
  assert.ok(!html.includes(tr('player.trend_up')), 'must not claim an improvement');
});

test('the recent average is still shown when the trend is unknown', () => {
  const s = summaryOf([row({ stars: 6 }), row({ stars: 6 }), row({ stars: 5 }), row({ stars: 5 })]);
  const html = buildPlayerHtml(s, '#ABC123', null, tr);
  assert.ok(html.includes('5.67'), 'the 3-war average is still useful on its own');
});

test('every /player locale key exists in both languages', () => {
  const keys = [
    'usage', 'no_data', 'fetch_error', 'title_record', 'title_issues',
    'title_form', 'wars_played', 'attacks', 'stars_total', 'stars_per_attack',
    'avg_destruction', 'defense', 'th', 'level', 'trend_up', 'trend_down',
    'trend_flat', 'trend_unknown', 'recent_avg', 'best_war', 'warn_missed', 'warn_zero',
    'footnote',
  ];
  for (const lng of ['fa', 'en']) {
    for (const k of keys) {
      const v = t(`player.${k}`, { lng });
      assert.ok(
        v && v !== `player.${k}`,
        `missing locale key player.${k} for ${lng}`
      );
    }
    assert.notEqual(t('rate.player', { lng }), 'rate.player', `rate.player ${lng}`);
    assert.notEqual(t('loading.player', { lng }), 'loading.player', `loading.player ${lng}`);
  }
});
