import assert from 'node:assert/strict';
import test from 'node:test';
import {
  documentHighlights,
  foldingRanges,
  hintRefresh,
  inlayHints,
  signatureContext,
  signatureHelp,
} from '../src/editor-annotations.mjs';

const point = (character) => ({ line: 0, character });
const span = (start, end) => ({ start: point(start), end: point(end) });
const model = { getLineCount: () => 1, getLineContent: () => '😀 a' };

test('adapts Lean label-only signatures and serializes retrigger context', () => {
  const result = signatureHelp({
    signatures: [{ label: '(right : Nat) → Nat' }],
  });
  assert.deepEqual(result.value, {
    activeSignature: 0,
    activeParameter: 0,
    signatures: [{ label: '(right : Nat) → Nat', parameters: [] }],
  });
  assert.equal(typeof result.dispose, 'function');
  assert.deepEqual(
    signatureContext({
      triggerKind: 2,
      triggerCharacter: ' ',
      isRetrigger: true,
      activeSignatureHelp: result.value,
    }).activeSignatureHelp,
    result.value,
  );
});

test('rejects split parameter labels and preserves valid active parameter overrides', () => {
  const result = signatureHelp({
    activeParameter: 1,
    signatures: [
      {
        label: '😀 (a) (b)',
        activeParameter: 0,
        parameters: [{ label: [4, 5] }, { label: 'b' }],
      },
    ],
  });
  assert.equal(result.value.signatures[0].activeParameter, 0);
  assert.equal(result.value.activeParameter, 1);
  assert.equal(
    signatureHelp({
      signatures: [{ label: '😀 a', parameters: [{ label: [1, 2] }] }],
    }),
    undefined,
  );
});

test('maps occurrence kinds and only renders valid, non-interactive hint parts', () => {
  assert.deepEqual(
    documentHighlights(
      [1, 2, 3].map((kind) => ({ kind, range: span(3, 4) })),
      model,
    ).map(({ kind }) => kind),
    [0, 1, 2],
  );
  assert.deepEqual(documentHighlights([{ range: span(1, 2) }], model), []);
  const result = inlayHints(
    [
      { position: point(1), label: 'split' },
      {
        position: point(3),
        label: [
          {
            value: 'a:',
            command: { command: 'ignore' },
            location: { uri: 'file:///ignore' },
          },
        ],
        kind: 2,
        paddingRight: true,
        textEdits: [{}],
      },
    ],
    model,
  );
  assert.deepEqual(
    result.hints.map(({ label, kind, position, textEdits }) => ({
      label,
      kind,
      position,
      textEdits,
    })),
    [
      {
        label: [{ label: 'a:', tooltip: undefined }],
        kind: 2,
        position: { lineNumber: 1, column: 4 },
        textEdits: undefined,
      },
    ],
  );
});

test('coalesces a refresh while the provider listener is absent in every batch', async () => {
  const refresh = hintRefresh();
  let count = 0;
  const subscribe = () =>
    refresh.event(() => {
      count++;
    });
  refresh.request();
  let listener = subscribe();
  await Promise.resolve();
  assert.equal(count, 1);
  listener.dispose();
  refresh.request();
  refresh.request();
  listener = subscribe();
  await Promise.resolve();
  assert.equal(count, 2);
  refresh.request();
  assert.equal(count, 3);
  listener.dispose();
});

test('preserves ordinary and proof spans while distinguishing an empty answer from a fallback', () => {
  const kinds = { imports: { value: 'imports' }, region: { value: 'region' } };
  assert.deepEqual(
    foldingRanges(
      [
        { startLine: 0, endLine: 1, kind: 'imports' },
        { startLine: 3, endLine: 5, kind: 'proof' },
        { startLine: 2, endLine: 2, kind: 'region' },
        { startLine: -1, endLine: 2, kind: 'region' },
      ],
      6,
      kinds,
    ),
    [
      { start: 1, end: 2, kind: kinds.imports },
      { start: 4, end: 6, kind: kinds.region },
    ],
  );
  assert.deepEqual(foldingRanges([], 6, kinds), []);
  assert.equal(foldingRanges(null, 6, kinds), undefined);
  assert.equal(
    foldingRanges([{ startLine: 0, endLine: 6 }], 6, kinds),
    undefined,
  );
  assert.deepEqual(
    foldingRanges(
      [
        { startLine: 0, endLine: 1, kind: 'imports' },
        { startLine: 2, endLine: 3, kind: { toString: null, valueOf: null } },
      ],
      6,
      kinds,
    ),
    [
      { start: 1, end: 2, kind: kinds.imports },
      { start: 3, end: 4, kind: undefined },
    ],
  );
});
