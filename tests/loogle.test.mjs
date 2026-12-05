import assert from 'node:assert/strict';
import test from 'node:test';
import { AbbreviationProvider } from '@leanprover/unicode-input';
import {
  convertLoogleAbbreviation,
  extractLooglePrefill,
  previewLoogleAbbreviation,
  pushLoogleHistory,
} from '../src/loogle.mjs';

const provider = new AbbreviationProvider({
  abbreviationCharacter: '\\',
  customTranslations: { mycat: '𝒞' },
  eagerReplacementEnabled: true,
  languages: ['lean4'],
});

test('extractLooglePrefill strips control/BiDi, collapses whitespace, and respects 512-byte UTF-8 boundary without splitting surrogates', () => {
  assert.equal(extractLooglePrefill(''), '');
  assert.equal(extractLooglePrefill('   \n\t  '), '');
  assert.equal(
    extractLooglePrefill('  Nat.add_comm \n\t  +  \u202e\x07 1  '),
    'Nat.add_comm + 1',
  );

  // 200 four-byte emoji = 800 UTF-8 bytes -> must truncate cleanly to <= 512 bytes with no broken surrogate pair.
  const emojis = '😀'.repeat(200);
  const prefill = extractLooglePrefill(emojis);
  const byteLen = new TextEncoder().encode(prefill).length;
  assert.ok(byteLen <= 512 && byteLen >= 508, `got ${byteLen} bytes`);
  assert.equal(prefill, '😀'.repeat(128));
});

test('convertLoogleAbbreviation and previewLoogleAbbreviation handle standard, custom, and $CURSOR abbreviations', () => {
  // Standard abbreviation at end with Tab (appendSpace = false).
  assert.deepEqual(
    convertLoogleAbbreviation('Nat -> \\N', 9, '\\', provider, false),
    { nextValue: 'Nat -> ℕ', nextCaret: 8, matched: true },
  );

  // Standard abbreviation with Space (appendSpace = true) appends trailing space.
  assert.deepEqual(
    convertLoogleAbbreviation('\\forall', 7, '\\', provider, true),
    { nextValue: '∀ ', nextCaret: 2, matched: true },
  );

  // $CURSOR abbreviation places caret at interior cursor position without adding a space!
  const angle = convertLoogleAbbreviation('\\<>', 3, '\\', provider, false);
  assert.equal(angle.matched, true);
  assert.equal(angle.nextValue, '⟨⟩');
  assert.equal(angle.nextCaret, 1);

  const angleSpace = convertLoogleAbbreviation('\\<>', 3, '\\', provider, true);
  assert.equal(angleSpace.matched, true);
  assert.equal(angleSpace.nextValue, '⟨⟩');
  assert.equal(angleSpace.nextCaret, 1);

  // Caret in the middle of a query preserves suffix.
  assert.deepEqual(
    convertLoogleAbbreviation('\\to Nat', 3, '\\', provider, false),
    { nextValue: '→ Nat', nextCaret: 1, matched: true },
  );

  // Custom translation and custom leader.
  assert.deepEqual(
    convertLoogleAbbreviation('\\mycat', 6, '\\', provider, false),
    { nextValue: '𝒞', nextCaret: 2, matched: true },
  );
  const customLeader = new AbbreviationProvider({
    abbreviationCharacter: ';',
    customTranslations: {},
    eagerReplacementEnabled: true,
    languages: ['lean4'],
  });
  assert.deepEqual(
    convertLoogleAbbreviation(';N', 2, ';', customLeader, false),
    { nextValue: 'ℕ', nextCaret: 1, matched: true },
  );

  // Standard abbreviation containing the leader (`\\` -> `\`) matches cleanly.
  assert.deepEqual(
    convertLoogleAbbreviation('\\\\', 2, '\\', provider, false),
    { nextValue: '\\', nextCaret: 1, matched: true },
  );

  // Non-matching prefix returns matched: false.
  assert.equal(
    convertLoogleAbbreviation('\\notanabbrev', 12, '\\', provider, false)
      .matched,
    false,
  );

  // Preview strips $CURSOR and shows readable hint.
  assert.match(previewLoogleAbbreviation('\\forall', 7, '\\', provider), /∀/);
  assert.match(previewLoogleAbbreviation('\\<>', 3, '\\', provider), /⟨⟩/);
  assert.doesNotMatch(
    previewLoogleAbbreviation('\\<>', 3, '\\', provider),
    /\$CURSOR/,
  );
  assert.equal(previewLoogleAbbreviation('Nat', 3, '\\', provider), '');
});

test('pushLoogleHistory deduplicates, keeps MRU order, and caps at 20 entries', () => {
  let hist = [];
  for (let i = 1; i <= 25; i++) {
    hist = pushLoogleHistory(hist, `q${i}`);
  }
  assert.equal(hist.length, 20);
  assert.equal(hist[0], 'q25');
  assert.equal(hist[19], 'q6');

  // Re-submitting an existing entry moves it to front without growing beyond 20.
  hist = pushLoogleHistory(hist, 'q10');
  assert.equal(hist.length, 20);
  assert.equal(hist[0], 'q10');
  assert.equal(hist.filter((q) => q === 'q10').length, 1);
});
