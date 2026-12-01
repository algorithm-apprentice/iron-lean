import assert from 'node:assert/strict';
import test from 'node:test';
import unicode from '@leanprover/unicode-input';
import {
  filterSymbols,
  symbolEntries,
  symbolHover,
} from '../src/unicode-symbols.mjs';

const provider = new unicode.AbbreviationProvider({
  abbreviationCharacter: ';',
  eagerReplacementEnabled: true,
  customTranslations: {
    zigzag: '🟢',
    zig: '🟢',
    zip: '🟡',
    pairedTest: 'xy$CURSORz',
    plainTest: 'xyz',
    '[literal]': '🟣',
    '\\demo': '◈',
  },
});

test('ranks shortest aliases first, finds symbols by text, and keeps distinct cursor offsets', () => {
  const entries = symbolEntries(provider);
  assert.equal(filterSymbols(entries, ';zig', ';')[0].text, '🟢');
  assert.equal(filterSymbols(entries, '🟡', ';')[0].text, '🟡');
  const identical = entries.filter(({ text }) => text === 'xyz');
  assert.equal(identical.length, 2);
  assert.deepEqual(identical.map((entry) => entry.caret).sort(), [2, 3]);
});

test('reports literal aliases at the UTF-16 position of a multi-unit symbol', () => {
  const hover = symbolHover(provider, 'x🟣', 1);
  assert.equal(hover.length, 2);
  assert.equal(hover.text.includes(';[literal]'), true);
});

test('preserves a literal leader lookup and a custom alias beginning with the leader', () => {
  const defaultTable = new unicode.AbbreviationProvider({
    abbreviationCharacter: '\\',
    eagerReplacementEnabled: true,
    customTranslations: { '\\demo': '◈' },
  });
  const entries = symbolEntries(defaultTable);
  const literal = filterSymbols(entries, '\\', '\\');
  assert.ok(literal.length < entries.length);
  assert.ok(literal.some(({ text }) => text === '\\'));
  assert.equal(filterSymbols(entries, '\\demo', '\\')[0].text, '◈');
});
