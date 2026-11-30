require('./env');
const test = require('node:test');
const assert = require('node:assert/strict');

const { normalizeTag, isValidTag, formatTag, escapeHtml, tgUserLink } = require('../utils/helpers');

test('normalizeTag strips # and the O/0 lookalike', () => {
  assert.equal(normalizeTag('#2PP0JGV8Q'), '2PP0JGV8Q');
  // Clash tags never contain the letter O; users type it, the API does not.
  assert.equal(normalizeTag('2PPOJGV8Q'), '2PP0JGV8Q');
  assert.equal(normalizeTag('2pp0jgv8q'), '2PP0JGV8Q');
});

test('normalizeTag returns null for empty-ish input', () => {
  assert.equal(normalizeTag(null), null);
  assert.equal(normalizeTag(undefined), null);
  assert.equal(normalizeTag(''), null);
});

test('isValidTag accepts real tags and rejects junk', () => {
  assert.ok(isValidTag('#2PP0JGV8Q'));
  assert.ok(isValidTag('2PP0JGV8Q'));
  // Too short: the alphabet check alone is not enough.
  assert.ok(!isValidTag('#2P'));
  // Contains a letter outside the Clash alphabet (B is not used).
  assert.ok(!isValidTag('#2PPB'));
  assert.ok(!isValidTag(''));
  assert.ok(!isValidTag(null));
  // Too long (>15).
  assert.ok(!isValidTag('2PP0JGV8Q2PP0JGV8Q'));
});

test('formatTag round-trips through normalizeTag', () => {
  assert.equal(formatTag('2pp0jgv8q'), '#2PP0JGV8Q');
  assert.equal(formatTag(null), '');
});

test('escapeHtml neutralises every HTML metacharacter', () => {
  // Regression guard: a previous build shipped an escapeHtml whose replacements
  // mapped each character to itself, making it a no-op (stored XSS on /).
  const out = escapeHtml('<script>alert("x")</script> & co');
  assert.ok(!out.includes('<'), `still contains "<": ${out}`);
  assert.ok(!out.includes('>'), `still contains ">": ${out}`);
  assert.ok(!out.includes('"'), `still contains '"': ${out}`);
  assert.equal(
    out,
    '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; co'
  );
});

test('escapeHtml handles null and undefined without throwing', () => {
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');
});

test('escapeHtml is idempotent enough to not double-encode &amp;', () => {
  // Documented behaviour: & is encoded, so escaping twice is NOT idempotent.
  // This test pins the current contract rather than asserting a wish.
  assert.equal(escapeHtml('&amp;'), '&amp;amp;');
});

test('tgUserLink escapes the display name but not the numeric id', () => {
  const link = tgUserLink(42, '<b>evil</b>');
  assert.equal(link, '<a href="tg://user?id=42">&lt;b&gt;evil&lt;/b&gt;</a>');
});

test('tgUserLink falls back to "User" when the name is empty', () => {
  assert.match(tgUserLink(7, ''), />User<\/a>$/);
});
