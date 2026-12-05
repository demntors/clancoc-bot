/**
 * /members rendering and the war column.
 *
 * The command module pulls in config and the Clash client, so only the pure
 * exported helpers are exercised. The i18n stub mimics ctx.t(key, params).
 */
require('./env');
const test = require('node:test');
const assert = require('node:assert/strict');

const { t } = require('../utils/i18n');
const { normalizeTag } = require('../utils/helpers');
const { normalizeMember, filterMembers, sortMembers, paginate } = require('../services/membersView');
const {
  buildMembersHtml,
  buildMembersText,
  memberLeagueName,
  pageKeyboard,
} = require('../commands/members');

const lang = 'en';
const tr = (key, params = {}) => t(key, { lng: lang, ...params });

const row = (over = {}) => {
  const r = normalizeMember({
    name: 'Alpha',
    tag: '#ABC123',
    townHallLevel: 15,
    trophies: 5000,
    leagueTier: { name: 'Legend I' },
    ...over,
  });
  r.linked = Boolean(over.__linked);
  r.inWar = Boolean(over.__inWar);
  return r;
};

const warMember = (attacks) => ({ attacks });

/**
 * Build a war roster keyed the way `getWarRoster` keys it: normalized tags
 * with no leading `#`. Using raw `#TAG` here would let a tag-normalization
 * regression pass, which is exactly the bug this suite is meant to catch.
 */
const warRoster = (entries) =>
  new Map(
    entries.map(([tag, wm]) => [normalizeTag(tag), wm])
  );

test('the table renders one row per member on the current page', () => {
  const rows = [row({ name: 'A', tag: '#A' }), row({ name: 'B', tag: '#B' })];
  const page = paginate(rows, 1, 20);
  const html = buildMembersHtml(rows, page, new Map(), null, tr);
  assert.ok(html.includes('A'));
  assert.ok(html.includes('B'));
  // Header + 2 body rows.
  assert.equal((html.match(/<tr>/g) || []).length, 3);
});

test('a member name that looks like markup is escaped', () => {
  const rows = [row({ name: '<script>alert(1)</script>' })];
  const page = paginate(rows, 1, 20);
  const html = buildMembersHtml(rows, page, new Map(), null, tr);
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
});

test('the war column only says whether the member is in the war', () => {
  const rows = [row({ tag: '#WAR', __inWar: true })];
  const warByTag = warRoster([['#WAR', warMember([{ stars: 3 }, { stars: 1 }])]]);
  const page = paginate(rows, 1, 20);
  const html = buildMembersHtml(rows, page, warByTag, 'regular', tr);
  assert.ok(html.includes('✅'));
  // Attack progress belongs on /war, not on a roster column.
  assert.ok(!html.includes('2/2'), 'the war column must not show attack progress');
  assert.ok(!html.includes('⭐'), 'the war column must not show stars');
});

test('a member with zero attacks is still marked as in the war', () => {
  const rows = [row({ tag: '#NONE', __inWar: true })];
  const map = warRoster([['#NONE', warMember([])]]);
  const html = buildMembersHtml(rows, paginate(rows, 1, 20), map, 'regular', tr);
  assert.ok(html.includes('✅'));
  assert.ok(!html.includes('❌ 0/2'));
});

test('a member outside the war shows a dash, not 0/0', () => {
  const rows = [row({ tag: '#OUT' })];
  const page = paginate(rows, 1, 20);
  const html = buildMembersHtml(rows, page, new Map(), 'regular', tr);
  assert.ok(html.includes('—'));
  assert.ok(!html.includes('0/0'));
});

test('the summary counts the filtered set, not the whole clan', () => {
  const rows = [
    row({ tag: '#A', __linked: true }),
    row({ tag: '#B', __linked: false }),
    row({ tag: '#C', __linked: true }),
  ];
  const filtered = filterMembers(sortMembers(rows, 'th'), { filter: 'unlinked' });
  const html = buildMembersHtml(filtered, paginate(filtered, 1, 20), new Map(), null, tr);
  // 1 member, 0 linked, 0 in war
  assert.ok(/\b1\b/.test(html));
});

test('an unknown league falls back to the dash placeholder', () => {
  const m = { name: 'X', tag: '#X', leagueTier: { name: 'Unranked' } };
  assert.equal(memberLeagueName(m), null);
  const rows = [row({ leagueTier: { name: 'Unranked' } })];
  const page = paginate(rows, 1, 20);
  const html = buildMembersHtml(rows, page, new Map(), null, tr);
  assert.ok(html.includes('—'));
});

test('leagueTier wins over the legacy league field', () => {
  assert.equal(
    memberLeagueName({
      leagueTier: { name: 'Titan I' },
      league: { name: 'Gold I' },
    }),
    'Titan I'
  );
});

test('the plain-text fallback mirrors the table', () => {
  const rows = [row({ name: 'Alpha', tag: '#ABC123', __linked: true })];
  const page = paginate(rows, 1, 20);
  const text = buildMembersText(rows, page, new Map(), null, tr);
  assert.ok(text.includes('Alpha'));
  assert.ok(text.includes('#ABC123'));
  // The fallback uses only the tags Telegram accepts in parse_mode=HTML.
  const allowed = new Set(['b', '/b', 'code', '/code', 'i', '/i']);
  const tags = [...text.matchAll(/<\/?([a-z/]+)>/g)].map((m) => m[1]);
  for (const tag of tags) {
    assert.ok(allowed.has(tag), `unexpected tag <${tag}> in the fallback`);
  }
});

test('the plain-text fallback escapes a hostile name', () => {
  const rows = [row({ name: '<b>bold</b>' })];
  const page = paginate(rows, 1, 20);
  const text = buildMembersText(rows, page, new Map(), null, tr);
  assert.ok(text.includes('&lt;b&gt;'));
  // The name's own tag must not survive as markup; only our wrapper tags may.
  assert.ok(!text.includes('<b>bold</b>'));
});

test('pagination buttons carry the full view state', () => {
  const rows = Array.from({ length: 45 }, (_, i) => row({ name: `m${i}`, tag: `#T${i}` }));
  const args = { filter: 'unlinked', sort: 'trophies', th: null };
  const page = paginate(rows, 1, 20);
  const kb = pageKeyboard(args, page);
  const buttons = kb.inline_keyboard[0];
  const next = buttons.find((b) => b.text === '▶');
  assert.ok(next, 'expected a next button');
  assert.equal(next.callback_data, 'mem:unlinked:trophies:0:2');
});

test('a town hall filter survives the round trip through a button', () => {
  const rows = Array.from({ length: 30 }, (_, i) => row({ name: `m${i}`, tag: `#T${i}` }));
  const args = { filter: 'th', sort: 'th', th: 16 };
  const page = paginate(rows, 1, 20);
  const next = pageKeyboard(args, page).inline_keyboard[0].find((b) => b.text === '▶');
  assert.equal(next.callback_data, 'mem:th:th:16:2');
});

test('a single page has no navigation row at all', () => {
  const rows = [row()];
  const page = paginate(rows, 1, 20);
  assert.equal(pageKeyboard({ filter: 'all', sort: 'th', th: null }, page), undefined);
});
