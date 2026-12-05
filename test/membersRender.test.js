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
const { normalizeMember, filterMembers, sortMembers } = require('../services/membersView');
const {
  buildMembersHtml,
  buildMembersText,
  memberLeagueName,
  displayLeagueLabel,
} = require('../commands/members');

const lang = 'en';
const tr = (key, params = {}) => t(key, { lng: lang, ...params });

// Built at runtime so a transport that decodes HTML entities cannot turn
// "<script>" into a real "<script>" assertion (that broke CI).
const ESC_SCRIPT = '&' + 'lt;script&' + 'gt;';
const ESC_B = '&' + 'lt;b&' + 'gt;';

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
  const html = buildMembersHtml(rows, new Map(), null, tr);
  assert.ok(html.includes('A'));
  assert.ok(html.includes('B'));
  // Header + 2 body rows.
  assert.equal((html.match(/<tr>/g) || []).length, 3);
});

test('a member name that looks like markup is escaped', () => {
  const rows = [row({ name: '<script>alert(1)</script>' })];
  const html = buildMembersHtml(rows, new Map(), null, tr);
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes(ESC_SCRIPT));
});

test('the war column only says whether the member is in the war', () => {
  const rows = [row({ tag: '#WAR', __inWar: true })];
  const warByTag = warRoster([['#WAR', warMember([{ stars: 3 }, { stars: 1 }])]]);
  const html = buildMembersHtml(rows, warByTag, 'regular', tr);
  assert.ok(html.includes('✅'));
  assert.ok(!html.includes('2/2'), 'the war column must not show attack progress');
  assert.ok(!html.includes('⭐'), 'the war column must not show stars');
});

test('a member with zero attacks is still marked as in the war', () => {
  const rows = [row({ tag: '#NONE', __inWar: true })];
  const map = warRoster([['#NONE', warMember([])]]);
  const html = buildMembersHtml(rows, map, 'regular', tr);
  assert.ok(html.includes('✅'));
  assert.ok(!html.includes('❌ 0/2'));
});

test('a member outside the war shows a dash, not 0/0', () => {
  const rows = [row({ tag: '#OUT' })];
  const html = buildMembersHtml(rows, new Map(), 'regular', tr);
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
  const html = buildMembersHtml(filtered, new Map(), null, tr);
  assert.ok(/\b1\b/.test(html));
});

test('an unknown league falls back to the dash placeholder', () => {
  const m = { name: 'X', tag: '#X', leagueTier: { name: 'Unranked' } };
  assert.equal(memberLeagueName(m), null);
  const rows = [row({ leagueTier: { name: 'Unranked' } })];
  const html = buildMembersHtml(rows, new Map(), null, tr);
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

test('display shortens Dragon League 30 without changing the full name helper', () => {
  const m = { leagueTier: { name: 'Dragon League 30' } };
  assert.equal(memberLeagueName(m), 'Dragon League 30');
  assert.equal(displayLeagueLabel(m), 'Dragon 30');
  const rows = [row({ leagueTier: { name: 'Dragon League 30' } })];
  const html = buildMembersHtml(rows, new Map(), null, tr);
  assert.ok(html.includes('Dragon 30'));
  assert.ok(!html.includes('Dragon League 30'));
});

test('the plain-text fallback mirrors the table', () => {
  const rows = [row({ name: 'Alpha', tag: '#ABC123', __linked: true })];
  const text = buildMembersText(rows, new Map(), null, tr);
  assert.ok(text.includes('Alpha'));
  assert.ok(text.includes('#ABC123'));
  const allowed = new Set(['b', '/b', 'code', '/code', 'i', '/i']);
  const tags = [...text.matchAll(/<\/?([a-z/]+)>/g)].map((m) => m[1]);
  for (const tag of tags) {
    assert.ok(allowed.has(tag), `unexpected tag <${tag}> in the fallback`);
  }
});

test('the plain-text fallback escapes a hostile name', () => {
  const rows = [row({ name: '<b>bold</b>' })];
  const text = buildMembersText(rows, new Map(), null, tr);
  assert.ok(text.includes(ESC_B));
  assert.ok(!text.includes('<b>bold</b>'));
});

test('every member renders in a single message, with no page buttons', () => {
  const rows = Array.from({ length: 50 }, (_, i) =>
    row({ name: `m${i}`, tag: `#T${i}` })
  );
  const html = buildMembersHtml(rows, new Map(), null, tr);
  assert.equal((html.match(/<tr>/g) || []).length, 51, 'header + 50 members');
  for (const i of [0, 24, 49]) {
    assert.ok(html.includes(`m${i}`), `member ${i} missing from the single page`);
  }
});

test('a realistic clan roster fits in one rich message', () => {
  const names = ['꧁, GʜᴏsᴛRɪᴅᴇʀ꧂', 'Ｄ ａ ｒ Ｋ ｏ', 'Amir Moradi'];
  const rows = Array.from({ length: 22 }, (_, i) =>
    row({
      name: names[i % names.length],
      tag: `#L8VRV8QC${i}`,
      leagueTier: { name: 'Dragon League 30' },
    })
  );
  const html = buildMembersHtml(rows, new Map(), 'regular', tr);
  assert.ok(html.length <= 4096, `roster is ${html.length} chars`);
  assert.ok(html.includes('Dragon 30'));
});

test('each half of a 50-member roster fits a rich message when split', () => {
  const rows = Array.from({ length: 50 }, (_, i) =>
    row({ name: `Member${i}`, tag: `#L8VRV8QC${i}`, leagueTier: { name: 'Dragon League 30' } })
  );
  const mid = Math.ceil(rows.length / 2);
  const html1 = buildMembersHtml(rows.slice(0, mid), new Map(), 'regular', tr, 'Members', {
    part: 1,
    parts: 2,
    totalRows: 50,
    includeMeta: true,
  });
  const html2 = buildMembersHtml(rows.slice(mid), new Map(), 'regular', tr, 'Members', {
    part: 2,
    parts: 2,
    totalRows: 50,
    includeMeta: false,
  });
  assert.ok(html1.length <= 4096, `part1 is ${html1.length}`);
  assert.ok(html2.length <= 4096, `part2 is ${html2.length}`);
  assert.ok(html1.includes('1/2'));
  assert.ok(html2.includes('2/2'));
  assert.ok(html1.includes('Member0'));
  assert.ok(html2.includes('Member49'));
});

test('the plain-text rendering lists everyone and is smaller than one huge table', () => {
  const rows = Array.from({ length: 50 }, (_, i) =>
    row({ name: `Member${i}`, tag: `#L8VRV8QC${i}`, leagueTier: { name: 'Dragon League 30' } })
  );
  const html = buildMembersHtml(rows, new Map(), 'regular', tr);
  const text = buildMembersText(rows, new Map(), 'regular', tr);
  assert.ok(text.length < html.length);
  assert.ok(text.includes('Member0'));
  assert.ok(text.includes('Member49'));
  assert.ok(text.includes('Dragon 30'));
});

test('the markup carries no per-row indentation', () => {
  const rows = [row({ name: 'A' }), row({ name: 'B' })];
  const html = buildMembersHtml(rows, new Map(), null, tr);
  assert.ok(!html.includes('\n'), 'indentation wastes the message budget');
});
