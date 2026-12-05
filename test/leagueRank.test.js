/**
 * League ordering.
 *
 * Trophies reset every weekly ranked tournament, so they are a poor primary
 * sort key: a Skeleton-tier account can hold more cups than a Dragon-tier one
 * that just reset. League tier is the durable rank, so it sorts first and
 * trophies only break ties inside a tier.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { leagueRank, shortenLeagueName } = require('../services/leagueRank');
const { normalizeMember, sortMembers } = require('../services/membersView');

const member = (name, league, trophies) => ({ name, tag: `#${name}`, townHallLevel: 15, trophies, leagueTier: league ? { name: league } : undefined });

const names = (rows) => rows.map((r) => r.name);

test('league names map onto the 36-tier ladder', () => {
  assert.equal(leagueRank('Skeleton 1'), 1);
  assert.equal(leagueRank('Skeleton League 1'), 1);
  assert.equal(leagueRank('Barbarian 4'), 4);
  assert.equal(leagueRank('Wizard 12'), 12);
  assert.equal(leagueRank('Golem 21'), 21);
  assert.equal(leagueRank('Titan 25'), 25);
  assert.equal(leagueRank('Dragon 28'), 28);
  assert.equal(leagueRank('Dragon 30'), 30);
  assert.equal(leagueRank('Electro 33'), 33);
});

test('Legend is the top three tiers and is ordered III < II < I', () => {
  assert.ok(leagueRank('Legend III') > leagueRank('Electro 33'));
  assert.ok(leagueRank('Legend II') > leagueRank('Legend III'));
  assert.ok(leagueRank('Legend I') > leagueRank('Legend II'));
});

test('P.E.K.K.A is accepted with or without the dots', () => {
  assert.equal(leagueRank('P.E.K.K.A 23'), 23);
  assert.equal(leagueRank('PEKKA 23'), 23);
});

test('no ranked league is null, not zero', () => {
  for (const v of ['Unranked', 'unranked', '', null, undefined, 'garbage']) {
    assert.equal(leagueRank(v), null, String(v));
  }
});

test('shortenLeagueName is display-only and strips the word League', () => {
  assert.equal(shortenLeagueName('Dragon League 30'), 'Dragon 30');
  assert.equal(shortenLeagueName('Legend League I'), 'Legend I');
  assert.equal(shortenLeagueName('Legend I'), 'Legend I');
  assert.equal(shortenLeagueName('Unranked'), null);
  // Full API name and shortened label must rank the same.
  assert.equal(leagueRank('Dragon League 30'), leagueRank(shortenLeagueName('Dragon League 30')));
});

test('a Dragon member outranks a Skeleton member despite fewer trophies', () => {
  // The exact complaint: Skeleton with 100 cups must not beat Dragon with 0.
  const rows = [
    normalizeMember(member('Skeleton', 'Skeleton 1', 100)),
    normalizeMember(member('Dragon', 'Dragon 30', 0)),
  ];
  assert.deepEqual(names(sortMembers(rows, 'trophies')), ['Dragon', 'Skeleton']);
});

test('sort:trophies still ranks full API league names (League word included)', () => {
  const rows = [
    normalizeMember(member('Skeleton', 'Skeleton League 1', 100)),
    normalizeMember(member('Dragon', 'Dragon League 30', 0)),
  ];
  assert.deepEqual(names(sortMembers(rows, 'trophies')), ['Dragon', 'Skeleton']);
  assert.equal(rows[1].leagueRank, 30);
});

test('inside one league, trophies decide', () => {
  const rows = [
    normalizeMember(member('Low', 'Dragon 28', 10)),
    normalizeMember(member('High', 'Dragon 28', 90)),
  ];
  assert.deepEqual(names(sortMembers(rows, 'trophies')), ['High', 'Low']);
});

test('a higher tier inside the same family wins over trophies', () => {
  const rows = [
    normalizeMember(member('DragonI', 'Dragon 30', 5)),
    normalizeMember(member('DragonIII', 'Dragon 28', 500)),
  ];
  assert.deepEqual(names(sortMembers(rows, 'trophies')), ['DragonI', 'DragonIII']);
});

test('an unranked member sorts below every ranked member', () => {
  const rows = [
    normalizeMember(member('NoLeague', null, 5000)),
    normalizeMember(member('Skeleton', 'Skeleton 1', 0)),
  ];
  assert.deepEqual(names(sortMembers(rows, 'trophies')), ['Skeleton', 'NoLeague']);
});

test('two unranked members fall back to trophies then name', () => {
  const rows = [
    normalizeMember(member('B', null, 100)),
    normalizeMember(member('A', null, 100)),
    normalizeMember(member('C', null, 300)),
  ];
  assert.deepEqual(names(sortMembers(rows, 'trophies')), ['C', 'A', 'B']);
});

test('sorting by town hall also prefers the better league within a TH', () => {
  const rows = [
    normalizeMember(member('Sk', 'Skeleton 1', 900)),
    normalizeMember(member('Dr', 'Dragon 30', 10)),
  ];
  assert.deepEqual(names(sortMembers(rows, 'th')), ['Dr', 'Sk']);
});

test('leagueRank is stored on the normalized row', () => {
  const row = normalizeMember(member('X', 'Titan 26', 100));
  assert.equal(row.leagueRank, 26);
});

test('the legacy `league` field is used when leagueTier is absent', () => {
  const row = normalizeMember({
    name: 'X',
    tag: '#X',
    league: { name: 'Electro 32' },
  });
  assert.equal(row.leagueRank, 32);
});
