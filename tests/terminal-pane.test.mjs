import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampTerminalSize,
  splitTerminalInputChunks,
  terminalTheme,
} from '../src/terminal-pane.mjs';

test('maps terminal palettes to Dark Modern and Light Modern without extra themes', () => {
  const dark = terminalTheme(true);
  const light = terminalTheme(false);
  assert.equal(dark.background, '#1f1f1f');
  assert.equal(dark.foreground, '#cccccc');
  assert.equal(light.background, '#ffffff');
  assert.equal(light.foreground, '#3b3b3b');
  assert.notEqual(dark.selectionBackground, light.selectionBackground);
});

test('clamps terminal dimensions and splits UTF-16 input chunks without splitting surrogate pairs', () => {
  assert.deepEqual(clampTerminalSize({ cols: 80, rows: 24 }), {
    cols: 80,
    rows: 24,
  });
  assert.deepEqual(clampTerminalSize({ cols: 999, rows: 999 }), {
    cols: 500,
    rows: 300,
  });
  assert.equal(clampTerminalSize({ cols: 1, rows: 24 }), undefined);
  assert.equal(clampTerminalSize({ cols: 80, rows: 0 }), undefined);

  // Place a supplementary code point (2 UTF-16 code units) directly across the 2048 boundary.
  const payload = `${'a'.repeat(2047)}🚀b`;
  const chunks = splitTerminalInputChunks(payload);
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].length, 2047);
  assert.equal(chunks[1], '🚀b');
  assert.equal(chunks.join(''), payload);
});
