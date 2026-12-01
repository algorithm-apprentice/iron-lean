import assert from 'node:assert/strict';
import test from 'node:test';
import {
  closedEditSource,
  currentDocumentEdits,
  diagnosticsInRange,
  normalizeTextEdits,
} from '../src/workspace-edit.mjs';

const uri = 'file:///Project/Proof.lean';
const version = 18;
const lines = ['😀 name', ''];
const model = {
  getLineCount: () => lines.length,
  getLineContent: (line) => lines[line - 1],
  getEOL: () => '\n',
  getValueInRange: ({ startLineNumber, startColumn, endColumn }) =>
    lines[startLineNumber - 1].slice(startColumn - 1, endColumn - 1),
};
const range = (start, end) => ({
  start: { line: 0, character: start },
  end: { line: 0, character: end },
});
const edit = (start, end, newText) => ({ range: range(start, end), newText });
const versioned = (edits, target = uri, revision = version) => ({
  documentChanges: [
    { textDocument: { uri: target, version: revision }, edits },
  ],
});
const translate = (reply) => currentDocumentEdits(reply, uri, version, model);

test('preserves UTF-16 columns and ordered insertions before a replacement', () => {
  const expected = [
    {
      range: {
        startLineNumber: 1,
        startColumn: 4,
        endLineNumber: 1,
        endColumn: 8,
      },
      text: 'first second value',
    },
  ];
  const edits = [
    edit(3, 3, 'first '),
    edit(3, 3, 'second '),
    edit(3, 7, 'value'),
  ];
  assert.deepEqual(translate(versioned(edits)), expected);
  assert.deepEqual(translate({ changes: { [uri]: edits } }), expected);
});

test('rejects stale versions, mixed or foreign targets, and resource or annotation operations', () => {
  const edits = [edit(3, 7, 'value')];
  assert.throws(() => translate(versioned(edits, uri, version - 1)), /version/);
  assert.throws(
    () => translate(versioned(edits, 'file:///Project/Other.lean')),
    /current file/,
  );
  assert.throws(
    () => translate({ changes: { [uri]: edits }, ...versioned(edits) }),
    /form/,
  );
  assert.throws(
    () => translate({ changes: { [uri]: edits, 'file:///Other.lean': edits } }),
    /current file/,
  );
  assert.throws(
    () => translate({ documentChanges: [{ kind: 'delete', uri }] }),
    /operation/,
  );
  assert.throws(
    () => translate(versioned([{ ...edits[0], annotationId: 'approved' }])),
    /annotation/,
  );
});

test('rejects malformed or overlapping edits without returning a partial edit', () => {
  for (const invalid of [
    edit(1, 2, 'split'),
    edit(7, 8, 'out of bounds'),
    edit(5, 3, 'reversed'),
  ]) {
    assert.throws(
      () => translate(versioned([edit(3, 4, 'x'), invalid])),
      /range/,
    );
  }
  assert.throws(
    () => translate(versioned([edit(3, 5, 'x'), edit(4, 6, 'overlap')])),
    /overlap/,
  );
  assert.throws(
    () => translate(versioned([edit(3, 5, 'x'), edit(3, 3, 'late insertion')])),
    /overlap/,
  );
});

test('uses intersecting non-silent diagnostics with protocol fields intact', () => {
  const diagnostic = {
    range: range(3, 7),
    severity: 3,
    message: 'A hint',
    data: { id: 2 },
  };
  const silent = { ...diagnostic, isSilent: true };
  const outside = { range: range(0, 2), message: 'Elsewhere' };
  assert.deepEqual(
    diagnosticsInRange([diagnostic, silent, outside], range(4, 4)),
    [diagnostic],
  );
});

test('omits empty and unchanged edits rather than registering undo for them', () => {
  assert.deepEqual(
    normalizeTextEdits([edit(3, 3, ''), edit(3, 7, 'name')], model),
    [],
  );
  assert.throws(
    () => translate(versioned([edit(3, 7, 'name')])),
    /any text changes/,
  );
  assert.deepEqual(
    normalizeTextEdits([edit(3, 4, 'na'), edit(4, 5, '')], model),
    [],
  );
});

test('a closed preview preserves CRLF and rejects text Monaco would normalize', () => {
  for (const text of ['\ufeffabc', 'a\r\nb\n', 'a\rb']) {
    assert.throws(
      () => closedEditSource(text, 'Proof.lean'),
      /BOM or nonuniform/,
    );
  }
  const source = closedEditSource('a\r\nb\r\n', 'Proof.lean');
  const whole = {
    start: { line: 0, character: 0 },
    end: { line: 2, character: 0 },
  };
  assert.deepEqual(
    normalizeTextEdits([{ range: whole, newText: 'a\nb\n' }], source),
    [],
  );
});
