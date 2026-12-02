import assert from 'node:assert/strict';
import test from 'node:test';
import {
  shortcutStroke,
  validateShortcuts,
} from '../src/keyboard-shortcuts.mjs';

const commands = {
  'go-file': { shortcut: 'Cmd+P' },
  'go-references': { shortcut: 'Shift+F12' },
  'go-type-definition': {},
};

test('records normalized custom shortcuts without replacing native defaults', () => {
  assert.deepEqual(
    validateShortcuts({ 'go-file': ['Cmd+Shift+K', 'g'] }, commands),
    {
      'go-file': ['Shift+Cmd+K', 'G'],
    },
  );
  assert.equal(
    shortcutStroke({
      code: 'Backslash',
      key: '«',
      altKey: true,
      metaKey: true,
    }),
    'Alt+Cmd+\\',
  );
});

test('rejects native bindings, Tab, and ambiguous chord prefixes', () => {
  for (const stroke of [
    'Cmd+P',
    'Tab',
    'Shift+Tab',
    'Shift+F12',
    'F2',
    'K',
    'Cmd+C',
  ]) {
    assert.throws(() =>
      validateShortcuts({ 'go-type-definition': [stroke] }, commands),
    );
  }
  assert.throws(
    () =>
      validateShortcuts(
        { 'go-type-definition': ['Cmd+K', 'I'], 'go-file': ['Cmd+K'] },
        commands,
      ),
    /prefix/i,
  );
  assert.throws(
    () =>
      validateShortcuts(
        { 'go-type-definition': ['Cmd+K', 'I'], 'go-file': ['Cmd+K', 'I'] },
        commands,
      ),
    /already/i,
  );
});

test('a dead key or IME processing key is indistinguishable from no shortcut', () => {
  for (const key of ['Dead', 'Process']) {
    assert.equal(
      shortcutStroke({ code: 'KeyE', key, altKey: true, isComposing: false }),
      undefined,
    );
  }
});
