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
  assert.ok(html.includes('&lt;script&gt;'));
});

test('the war column only says whether the member is in the war', () => {
  const rows = [row({ tag: '#WAR', __inWar: true })];
  const warByTag = warRoster([['#WAR', warMember([{ stars: 3 }, { stars: 1 }])]]);
    const html = buildMembersHtml(rows, warByTag, 'regular', tr);
  assert.ok(html.includes('✅'));
  // Attack progress belongs on /war, not on a roster column.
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
  // 1 member, 0 linked, 0 in war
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

test('the plain-text fallback mirrors the table', () => {
  const rows = [row({ name: 'Alpha', tag: '#ABC123', __linked: true })];
    const text = buildMembersText(rows, new Map(), null, tr);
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
    const text = buildMembersText(rows, new Map(), null, tr);
  assert.ok(text.includes('&lt;b&gt;'));
  // The name's own tag must not survive as markup; only our wrapper tags may.
  assert.ok(!text.includes('<b>bold</b>'));
});

test('every member renders in a single message, with no page buttons', () => {
  // Pagination was removed: a clan roster is 50 people at most and fits.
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
  // 22 members with long, wide-character names and a league on each.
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
});

test('the plain-text rendering is the fallback for an oversized roster', () => {
  // A full 50 with a league on every row does not fit a rich message. The
  // command falls back to text for this case, so the text form must be
  // substantially smaller — otherwise the fallback would fail too.
  const rows = Array.from({ length: 50 }, (_, i) =>
    row({ name: `Member${i}`, tag: `#L8VRV8QC${i}`, leagueTier: { name: 'Dragon League 30' } })
  );
  const html = buildMembersHtml(rows, new Map(), 'regular', tr);
  const text = buildMembersText(rows, new Map(), 'regular', tr);
  assert.ok(html.length > 4096, 'expected the table to overflow at 50 rows');
  assert.ok(text.length < html.length * 0.6, 'text fallback must be much smaller');
  // And the fallback still lists everybody.
  assert.ok(text.includes('Member0'));
  assert.ok(text.includes('Member49'));
});

test('the markup carries no per-row indentation', () => {
  const rows = [row({ name: 'A' }), row({ name: 'B' })];
  const html = buildMembersHtml(rows, new Map(), null, tr);
  assert.ok(!html.includes('\n'), 'indentation wastes the message budget');
});
