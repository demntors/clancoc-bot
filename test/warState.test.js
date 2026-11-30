/**
 * War-state pure functions. services/warState.js also talks to Postgres, so the
 * database module is stubbed before it is required.
 */
require('./env');
const fakeDb = require('./fake-db');
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  stateSlotId,
  buildWarKey,
  buildWarKeyFromSaved,
  membersFingerprint,
  shouldSaveWarState,
} = require('../services/warState');

test('stateSlotId keeps regular and CWL in separate rows', () => {
  assert.equal(stateSlotId(false), 1);
  assert.equal(stateSlotId(true), 2);
});

const war = (over = {}) => ({
  state: 'inWar',
  opponent: { tag: '#ABC123', name: 'Enemy' },
  preparationStartTime: '20261128T100000.000Z',
  startTime: '20261129T100000.000Z',
  endTime: '20261130T100000.000Z',
  teamSize: 15,
  clan: { stars: 10, destructionPercentage: 55.5, members: [] },
  ...over,
});

test('buildWarKey is opponent + preparation start', () => {
  const key = buildWarKey(war());
  assert.match(key, /^ABC123_\d+$/);
});

test('buildWarKey is stable for the same war and different for a rematch', () => {
  const a = buildWarKey(war());
  const b = buildWarKey(war());
  assert.equal(a, b, 'same input must produce the same key');

  // Same opponent, next war cycle -> different preparation start.
  const later = buildWarKey(
    war({ preparationStartTime: '20261205T100000.000Z' })
  );
  assert.notEqual(a, later);
});

test('buildWarKey ignores a missing opponent name but not the tag', () => {
  assert.equal(buildWarKey(war()), buildWarKey(war({ opponent: { tag: '#ABC123' } })));
  assert.notEqual(
    buildWarKey(war()),
    buildWarKey(war({ opponent: { tag: '#ZZZ999' } }))
  );
});

test('buildWarKey returns "notInWar" for an idle clan', () => {
  assert.equal(buildWarKey({ state: 'notInWar' }), 'notInWar');
  assert.equal(buildWarKey(null), 'notInWar');
});

test('buildWarKey tolerates a missing prep time (falls back to startTime)', () => {
  const key = buildWarKey(war({ preparationStartTime: undefined }));
  assert.match(key, /^ABC123_\d+$/);
});

test('buildWarKeyFromSaved matches buildWarKey for the same war', () => {
  const w = war();
  const fromWar = buildWarKey(w);
  const fromSaved = buildWarKeyFromSaved({
    opponent_tag: '#ABC123',
    preparation_start: w.preparationStartTime,
  });
  assert.equal(fromSaved, fromWar);
});

test('buildWarKeyFromSaved returns null without an opponent or a time', () => {
  assert.equal(buildWarKeyFromSaved(null), null);
  assert.equal(buildWarKeyFromSaved({}), null);
  assert.equal(buildWarKeyFromSaved({ opponent_tag: '#ABC123' }), null);
});

test('membersFingerprint is order-independent', () => {
  const m1 = [
    { tag: '#A1', attacks: [] },
    { tag: '#B2', attacks: [] },
  ];
  const m2 = [
    { tag: '#B2', attacks: [] },
    { tag: '#A1', attacks: [] },
  ];
  assert.equal(membersFingerprint(m1), membersFingerprint(m2));
});

test('membersFingerprint changes when a new attack lands', () => {
  const before = [{ tag: '#A1', attacks: [] }];
  const after = [
    {
      tag: '#A1',
      attacks: [{ stars: 3, destructionPercentage: 100, defenderTag: '#X9' }],
    },
  ];
  assert.notEqual(membersFingerprint(before), membersFingerprint(after));
});

test('membersFingerprint accepts a JSON string from the DB', () => {
  const obj = [{ tag: '#A1', attacks: [] }];
  assert.equal(membersFingerprint(JSON.stringify(obj)), membersFingerprint(obj));
});

test('membersFingerprint returns "" for empty or junk input', () => {
  assert.equal(membersFingerprint(null), '');
  assert.equal(membersFingerprint([]), '');
  assert.equal(membersFingerprint('not json'), '');
  assert.equal(membersFingerprint('{}'), '');
});

test('shouldSaveWarState forces a write when there is no previous row', () => {
  assert.equal(shouldSaveWarState(null, { state: 'inWar' }), true);
});

test('shouldSaveWarState skips a write when nothing changed', () => {
  const data = {
    state: 'inWar',
    isCwl: false,
    opponentTag: '#ABC123',
    teamSize: 15,
    ourStars: 10,
    theirStars: 8,
    ourDestruction: 55.5,
    theirDestruction: 40.1,
    membersJson: [{ tag: '#A1', attacks: [] }],
  };
  const last = {
    state: 'inWar',
    is_cwl: false,
    opponent_tag: '#ABC123',
    team_size: 15,
    our_stars: 10,
    their_stars: 8,
    our_destruction: 55.5,
    their_destruction: 40.1,
    members_json: [{ tag: '#A1', attacks: [] }],
  };
  assert.equal(shouldSaveWarState(last, data), false);
});

test('shouldSaveWarState writes when a single field changes', () => {
  const base = {
    state: 'inWar',
    is_cwl: false,
    opponentTag: '#ABC123',
    teamSize: 15,
    ourStars: 10,
    membersJson: [],
  };
  const last = {
    state: 'inWar',
    is_cwl: false,
    opponent_tag: '#ABC123',
    team_size: 15,
    our_stars: 10,
    members_json: [],
  };
  assert.equal(shouldSaveWarState(last, { ...base, ourStars: 11 }), true);
  assert.equal(shouldSaveWarState(last, { ...base, state: 'warEnded' }), true);
  assert.equal(shouldSaveWarState(last, { ...base, isCwl: true }), true);
  assert.equal(shouldSaveWarState(last, { ...base, teamSize: 30 }), true);
});
