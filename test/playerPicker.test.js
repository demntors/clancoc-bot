/**
 * The /player member picker: keyboard layout, tag round-trip through
 * callback_data, and label truncation.
 */
require('./env');
const test = require('node:test');
const assert = require('node:assert/strict');

const { t } = require('../utils/i18n');
const {
  buildKeyboard,
  buttonLabel,
} = require('../services/playerPicker');

const member = (over = {}) => ({
  tag: '#ABC123',
  name: 'Sajad',
  trophies: 5000,
  ...over,
});

test('callback_data carries the tag without the hash', () => {
  const kb = buildKeyboard([member({ tag: '#2PP0JGV8Q' })]);
  assert.equal(kb.inline_keyboard[0][0].callback_data, 'pl:2PP0JGV8Q');
});

test('callback_data stays under the 64-byte Telegram limit', () => {
  // A 15-char tag is the longest Clash allows; the prefix is 3 bytes.
  const kb = buildKeyboard([member({ tag: '#0289PYLQGRJCUV' })]);
  for (const row of kb.inline_keyboard) {
    for (const btn of row) {
      assert.ok(
        Buffer.byteLength(btn.callback_data) <= 64,
        `callback_data too long: ${btn.callback_data}`
      );
    }
  }
});

test('members are laid out two per row', () => {
  const kb = buildKeyboard([
    member({ tag: '#A1', name: 'A' }),
    member({ tag: '#A2', name: 'B' }),
    member({ tag: '#A3', name: 'C' }),
  ]);
  assert.equal(kb.inline_keyboard.length, 2);
  assert.equal(kb.inline_keyboard[0].length, 2);
  assert.equal(kb.inline_keyboard[1].length, 1);
});

test('every member gets exactly one button', () => {
  const members = Array.from({ length: 30 }, (_, i) =>
    member({ tag: `#T${i}`, name: `P${i}` })
  );
  const kb = buildKeyboard(members);
  const buttons = kb.inline_keyboard.flat();
  assert.equal(buttons.length, 30);
  assert.equal(new Set(buttons.map((b) => b.callback_data)).size, 30);
});

test('a member without a usable tag is skipped, not rendered as a dead button', () => {
  const kb = buildKeyboard([
    member({ tag: '#P8Y2QR9', name: 'Good' }),
    { tag: null, name: 'Broken' },
  ]);
  const buttons = kb.inline_keyboard.flat();
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].callback_data, 'pl:P8Y2QR9');
});

test('a long name is truncated so the button label stays readable', () => {
  const long = 'A'.repeat(60);
  const label = buttonLabel({ name: long, tag: '#ABC' }, 0);
  assert.ok(label.length <= 30, `label too long: ${label.length}`);
  assert.ok(label.endsWith('…'));
});

test('the label is numbered from one', () => {
  assert.ok(buttonLabel({ name: 'Sajad', tag: '#ABC' }, 0).startsWith('1.'));
  assert.ok(buttonLabel({ name: 'Sajad', tag: '#ABC' }, 4).startsWith('5.'));
});

test('a member with no name falls back to the tag', () => {
  const label = buttonLabel({ name: '', tag: '#ABC123' }, 0);
  assert.ok(label.includes('#ABC123'));
});

test('picker locale keys exist in both languages', () => {
  for (const lng of ['fa', 'en']) {
    for (const k of ['picker_title', 'picker_hint', 'picker_empty', 'btn_back']) {
      const v = t(`player.${k}`, { lng });
      assert.ok(v && v !== `player.${k}`, `missing player.${k} for ${lng}`);
    }
    // Interpolation must actually happen.
    const hint = t('player.picker_hint', { lng, count: 7 });
    assert.ok(hint.includes('7'), `picker_hint did not interpolate for ${lng}`);
  }
});
