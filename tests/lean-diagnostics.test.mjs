import assert from 'node:assert/strict';
import test from 'node:test';
import {
  diagnosticGutter,
  leanDiagnostics,
  leanProgress,
  proofGlyphs,
} from '../src/lean-diagnostics.mjs';

const lines = ['😀 x', 'example : True := by', '  trivial'];
const model = {
  getLineCount: () => lines.length,
  getLineContent: (line) => lines[line - 1],
};
const levels = { Error: 8, Warning: 4, Info: 2, Hint: 1 };
const position = (line, character) => ({ line, character });
const range = (line, start, end) => ({
  start: position(line, start),
  end: position(line, end),
});

test('diagnostic start icons share the progress lane with explicit precedence', () => {
  const markers = [
    { startLineNumber: 1, endLineNumber: 4, severity: levels.Warning },
    { startLineNumber: 2, severity: levels.Error },
    { startLineNumber: 2, severity: levels.Warning },
    { startLineNumber: 3, severity: levels.Warning },
    { startLineNumber: 5, severity: levels.Info },
  ];
  const proof = [{ line: 2, kind: 'unsolved' }];
  const progress = [0, 1, 2, 3].map((line) => ({
    range: range(line, 0, 1),
    kind: line === 0 ? 2 : 1,
  }));
  assert.deepEqual(
    proofGlyphs(proof, progress, diagnosticGutter(markers, levels)),
    [
      { line: 2, lane: 'proof', kind: 'unsolved' },
      { line: 1, lane: 'progress', kind: 'fatal' },
      { line: 2, lane: 'progress', kind: 'error' },
      { line: 3, lane: 'progress', kind: 'warning' },
      { line: 4, lane: 'progress', kind: 'checking' },
    ],
  );
  assert.equal(
    proofGlyphs(proof, progress).find(
      ({ line, lane }) => line === 2 && lane === 'progress',
    ).kind,
    'checking',
  );
});

test('filters invalid and UTF-16 splitting ranges and keeps silent diagnostics for InfoView only', () => {
  const result = leanDiagnostics(
    [
      { range: range(0, 3, 4), message: 'A visible warning', severity: 2 },
      { range: range(1, 0, 7), message: 'Done', isSilent: true, leanTags: [2] },
      { range: range(0, 1, 3), message: 'Starts inside a surrogate' },
      { range: range(1, 9, 8), message: 'Reversed' },
      { range: range(5, 0, 1), message: 'Outside the model' },
    ],
    model,
    levels,
  );
  assert.deepEqual(
    result.forward.map(({ message }) => message),
    ['A visible warning', 'Done'],
  );
  assert.deepEqual(
    result.markers.map(({ startColumn, endColumn, severity }) => [
      startColumn,
      endColumn,
      severity,
    ]),
    [[4, 5, 4]],
  );
  assert.deepEqual(result.proofs, [{ line: 2, kind: 'accomplished' }]);
});

test('a same-version replacement contains only current proof tags and favors unsolved goals on one line', () => {
  const marker = { range: range(1, 0, 7), message: 'tagged' };
  const initial = leanDiagnostics(
    [
      { ...marker, leanTags: [2] },
      { ...marker, leanTags: [1] },
    ],
    model,
    levels,
  );
  assert.deepEqual(initial.proofs, [{ line: 2, kind: 'unsolved' }]);
  const replacement = leanDiagnostics(
    [{ ...marker, message: 'Goals accomplished!', isSilent: true }],
    model,
    levels,
  );
  assert.deepEqual(replacement.proofs, []);
  assert.deepEqual(replacement.markers, []);
});

test('fatal progress wins in its lane without hiding proof state and empty progress removes its glyphs', () => {
  const processing = leanProgress(
    [
      { range: { start: position(0, 0), end: position(2, 0) } },
      { range: range(1, 1, 5), kind: 2 },
      { range: range(0, 1, 2), kind: 2 },
    ],
    model,
  );
  const proofs = [{ line: 2, kind: 'unsolved' }];
  assert.deepEqual(proofGlyphs(proofs, processing), [
    { line: 2, lane: 'proof', kind: 'unsolved' },
    { line: 1, lane: 'progress', kind: 'checking' },
    { line: 2, lane: 'progress', kind: 'fatal' },
  ]);
  assert.deepEqual(proofGlyphs(proofs, []), [
    { line: 2, lane: 'proof', kind: 'unsolved' },
  ]);
});
