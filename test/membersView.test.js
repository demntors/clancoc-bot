/**
 * /members view logic: argument parsing, filtering, sorting, pagination and
 * CSV output. All pure — no config, database or Telegram involved, so this
 * runs without the env bootstrap.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  parseArgs,
  normalizeMember,
  filterMembers,
  sortMembers,
  paginate,
  buildCsv,
  csvField,
  PAGE_SIZE,
} = require('../services/membersView');

const member = (over = {}) => ({
  name: 'Alpha',
  tag: '#ABC123',
  townHallLevel: 15,
  trophies: 5000,
  leagueTier: { name: 'Legend I' },
  ...over,
});

const rowsOf = (list) => list.map(normalizeMember);

test('no arguments means everything, sorted by town hall', () => {
  const args = parseArgs('');
  assert.equal(args.filter, 'all');
  assert.equal(args.sort, 'th');
  assert.deepEqual(args.unknown, []);
});

test('filters are recognised', () => {
  for (const f of ['unlinked', 'linked', 'war', 'nowar']) {
    assert.equal(parseArgs(f).filter, f, f);
  }
});

test('town hall shorthand th17 filters and keeps the number', () => {
  const args = parseArgs('th17');
  assert.equal(args.filter, 'th');
  assert.equal(args.th, 17);
});

test('th0 and th999 are rejected rather than silently matching nothing', () => {
  assert.deepEqual(parseArgs('th0').unknown, ['th0']);
  assert.deepEqual(parseArgs('th999').unknown, ['th999']);
});

test('sort: accepts only known modes', () => {
  assert.equal(parseArgs('sort:trophies').sort, 'trophies');
  assert.equal(parseArgs('sort:name').sort, 'name');
  assert.deepEqual(parseArgs('sort:junk').unknown, ['sort:junk']);
});

test('export is a flag, not a filter, and combines with others', () => {
  const args = parseArgs('unlinked export');
  assert.equal(args.exportCsv, true);
  assert.equal(args.filter, 'unlinked');
});

test('an unknown token is reported, not swallowed', () => {
  const args = parseArgs('nonsense');
  assert.deepEqual(args.unknown, ['nonsense']);
});

test('normalizeMember copes with a missing or junk tag', () => {
  const a = normalizeMember({ name: 'X' });
  assert.equal(a.tag, null);
  assert.equal(a.trophies, null);
  const b = normalizeMember({ name: 'X', tag: ' #abc123 ' });
  assert.equal(b.tag, 'ABC123', 'tags are trimmed, upper-cased and de-hashed');
});

/**
 * Regression: the row tag must be in the same form as the lookup keys.
 *
 * `getLinksForTags` keys its Map with `normalizeTag(tag)` (no `#`) and so does
 * the war roster. When normalizeMember kept the raw `#TAG`, every lookup
 * missed and the whole clan rendered as unlinked and not in war — a silent
 * lie, because it looks exactly like "nobody has linked yet".
 */
test('a row tag matches the key form used by the link and war lookups', () => {
  const { normalizeTag } = require('../utils/helpers');
  const apiTag = '#2PP0JGV8Q';
  const row = normalizeMember({ name: 'Naruto', tag: apiTag });

  const linksMap = new Map([[normalizeTag(apiTag), [{ telegram_id: 1 }]]]);
  const warByTag = new Map([[normalizeTag(apiTag), { attacks: [] }]]);

  assert.equal(row.tag, normalizeTag(apiTag));
  assert.ok(linksMap.has(row.tag), 'row.tag must hit the linksMap');
  assert.ok(warByTag.has(row.tag), 'row.tag must hit the war roster map');
});

test('an O in an API tag still resolves against a 0 in the stored tag', () => {
  // CoC tags never contain the letter O; players type it by mistake and the
  // stored tag is the corrected form. normalizeTag folds O into 0.
  const row = normalizeMember({ name: 'X', tag: '#2PP0JGV8O' });
  const { normalizeTag } = require('../utils/helpers');
  assert.equal(row.tag, normalizeTag('#2PP0JGV80'));
});

test('normalizeMember never produces NaN for town hall or trophies', () => {
  const m = normalizeMember({ name: 'X', townHallLevel: 'oops', trophies: '' });
  assert.equal(m.th, 0);
  assert.equal(m.trophies, null);
});

test('filtering by link status uses the resolved flag', () => {
  const rows = rowsOf([
    { name: 'A', tag: '#A' },
    { name: 'B', tag: '#B' },
  ]);
  rows[0].linked = true;
  rows[1].linked = false;
  assert.equal(filterMembers(rows, { filter: 'linked' }).length, 1);
  assert.equal(filterMembers(rows, { filter: 'unlinked' })[0].name, 'B');
});

test('filtering by war uses the resolved flag', () => {
  const rows = rowsOf([{ name: 'A', tag: '#A' }, { name: 'B', tag: '#B' }]);
  rows[1].inWar = true;
  assert.equal(filterMembers(rows, { filter: 'war' })[0].name, 'B');
  assert.equal(filterMembers(rows, { filter: 'nowar' })[0].name, 'A');
});

test('filtering by town hall matches exactly', () => {
  const rows = rowsOf([
    { name: 'A', tag: '#A', townHallLevel: 15 },
    { name: 'B', tag: '#B', townHallLevel: 16 },
  ]);
  const got = filterMembers(rows, { filter: 'th', th: 16 });
  assert.equal(got.length, 1);
  assert.equal(got[0].name, 'B');
});

test('sorting keeps the highest town hall first, then trophies', () => {
  const rows = rowsOf([
    { name: 'Low', tag: '#1', townHallLevel: 12, trophies: 9000 },
    { name: 'HighLow', tag: '#2', townHallLevel: 16, trophies: 3000 },
    { name: 'HighHigh', tag: '#3', townHallLevel: 16, trophies: 6000 },
  ]);
  const names = sortMembers(rows, 'th').map((r) => r.name);
  assert.deepEqual(names, ['HighHigh', 'HighLow', 'Low']);
});

test('sorting by trophies puts a null-trophy member last', () => {
  const rows = rowsOf([
    { name: 'None', tag: '#1', trophies: null },
    { name: 'Some', tag: '#2', trophies: 100 },
  ]);
  assert.deepEqual(
    sortMembers(rows, 'trophies').map((r) => r.name),
    ['Some', 'None']
  );
});

test('sorting does not mutate the input array', () => {
  const rows = rowsOf([{ name: 'A', tag: '#A' }, { name: 'B', tag: '#B' }]);
  const before = rows.map((r) => r.name);
  sortMembers(rows, 'name');
  assert.deepEqual(rows.map((r) => r.name), before);
});

test('pagination splits evenly and reports the range', () => {
  const rows = Array.from({ length: 45 }, (_, i) => ({ name: `m${i}` }));
  const p1 = paginate(rows, 1, PAGE_SIZE);
  assert.equal(p1.items.length, PAGE_SIZE);
  assert.equal(p1.pages, 3);
  assert.equal(p1.from, 1);
  assert.equal(p1.to, PAGE_SIZE);
  assert.equal(p1.hasPrev, false);
  assert.equal(p1.hasNext, true);

  const p3 = paginate(rows, 3, PAGE_SIZE);
  assert.equal(p3.items.length, 5);
  assert.equal(p3.hasNext, false);
  assert.equal(p3.to, 45);
});

test('an out-of-range page clamps instead of returning nothing', () => {
  // A stale button from a message sent before the roster shrank.
  const rows = Array.from({ length: 5 }, (_, i) => ({ name: `m${i}` }));
  const p = paginate(rows, 99, 20);
  assert.equal(p.page, 1);
  assert.equal(p.items.length, 5);
});

test('an empty list still reports one page', () => {
  const p = paginate([], 1, 20);
  assert.equal(p.pages, 1);
  assert.equal(p.total, 0);
  assert.equal(p.from, 0);
  assert.equal(p.to, 0);
});

test('csvField quotes only when needed', () => {
  assert.equal(csvField('plain'), 'plain');
  assert.equal(csvField('has,comma'), '"has,comma"');
  assert.equal(csvField('has"quote'), '"has""quote"');
  assert.equal(csvField('line\nbreak'), '"line\nbreak"');
  assert.equal(csvField(null), '');
});

test('the CSV starts with a UTF-8 BOM so Excel shows Persian names', () => {
  const csv = buildCsv(rowsOf([member({ name: 'سجاد' })]));
  assert.equal(csv.charCodeAt(0), 0xfeff);
});

test('the CSV has a header and one line per member', () => {
  const csv = buildCsv(rowsOf([member(), member({ name: 'Beta', tag: '#B' })]));
  const lines = csv.replace(/^\ufeff/, '').trimEnd().split('\r\n');
  assert.equal(lines.length, 3);
  assert.ok(lines[0].startsWith('name,tag'));
});

test('a name with a comma does not break the column count', () => {
  const csv = buildCsv(
    rowsOf([member({ name: 'Doe, John' })]),
    { leagueOf: () => 'Legend I' }
  );
  const line = csv.replace(/^\ufeff/, '').split('\r\n')[1];
  // Count commas that are not inside a quoted field.
  let fields = 1;
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ',' && !inQuotes) fields += 1;
  }
  assert.equal(fields, 7, line);
});
