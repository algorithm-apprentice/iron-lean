import assert from 'node:assert/strict';
import test from 'node:test';
import {
  completionList,
  definitionTargets,
  hoverContents,
  leanContentChanges,
} from '../src/editor-protocol.mjs';

const coordinate = (character) => ({ line: 2, character });
const range = (start, end) => ({
  start: coordinate(start),
  end: coordinate(end),
});
const monacoRange = (start, end) => ({
  startLineNumber: 3,
  startColumn: start + 1,
  endLineNumber: 3,
  endColumn: end + 1,
});

test('preserves Monaco’s edit order and sends exact UTF-16 ranges and replacement text', () => {
  const event = {
    eol: '\r\n',
    changes: [
      { range: monacoRange(8, 10), text: '∀' },
      { range: monacoRange(2, 2), text: '-- 😀\r\n  ' },
    ],
  };
  assert.deepEqual(leanContentChanges(2, 'whole model', event, '\r\n'), [
    { range: range(8, 10), text: '∀' },
    { range: range(2, 2), text: '-- 😀\r\n  ' },
  ]);
});

test('sends full content when the event cannot safely remap pins', () => {
  const event = {
    eol: '\n',
    changes: [{ range: monacoRange(2, 2), text: 'x' }],
  };
  const full = [{ text: 'whole model' }];
  for (const change of [
    undefined,
    { ...event, isFlush: true },
    { ...event, isEolChange: true },
    { ...event, eol: '\r\n' },
    { ...event, changes: [{ range: monacoRange(2, 2), text: '\n😀' }] },
  ]) {
    assert.deepEqual(leanContentChanges(2, 'whole model', change, '\n'), full);
  }
  assert.deepEqual(leanContentChanges(1, 'whole model', event, '\n'), full);
});

test('preserves Lean dotted completion replacement and incomplete lists', () => {
  const result = completionList(
    {
      isIncomplete: true,
      items: [
        {
          label: 'pp.universes',
          kind: 10,
          insertTextFormat: 2,
          textEdit: {
            insert: range(11, 14),
            replace: range(11, 16),
            newText: 'universes',
          },
          command: { command: 'ignored' },
        },
      ],
    },
    monacoRange(14, 14),
    { Property: 9, Text: 17 },
    4,
  );
  assert.equal(result.incomplete, true);
  assert.deepEqual(result.suggestions[0], {
    label: 'pp.universes',
    kind: 9,
    insertText: 'universes',
    range: { insert: monacoRange(11, 14), replace: monacoRange(11, 16) },
    insertTextRules: 4,
  });
});

test('normalizes definition links and locations while rejecting remote sources', () => {
  const uri = 'file:///project/Unicode%20File.lean';
  const targets = definitionTargets([
    { uri: 'file:///project/Guide.md', range: range(1, 3) },
    {
      targetUri: uri,
      targetRange: range(1, 25),
      targetSelectionRange: range(5, 9),
    },
    { uri, range: range(20, 25) },
    { uri: 'file://example.org/Other.lean', range: range(1, 3) },
  ]);
  assert.deepEqual(targets, [
    { uri, range: monacoRange(1, 25), selectionRange: monacoRange(5, 9) },
    { uri, range: monacoRange(20, 25), selectionRange: monacoRange(20, 25) },
  ]);
});

test('escapes plaintext hover and disables command links and HTML', () => {
  assert.deepEqual(
    hoverContents({ kind: 'plaintext', value: '[Lean](command:run)' }),
    [
      {
        value: '\\[Lean\\]\\(command:run\\)',
        isTrusted: false,
        supportHtml: false,
      },
    ],
  );
});
