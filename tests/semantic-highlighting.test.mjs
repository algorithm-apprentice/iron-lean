import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decodeLeanSemanticTokens,
  SemanticProgress,
  semanticLegend,
  semanticProgressReady,
} from '../src/semantic-highlighting.mjs';

const legend = {
  tokenTypes: ['markupText', 'variable', 'keyword'],
  tokenModifiers: [],
};
const lines = ['😀 x : Nat', 'by exact x'];
const model = {
  getLineCount: () => lines.length,
  getLineContent: (line) => lines[line - 1],
};

test('preserves UTF-16 offsets when dropping an unstyled span', () => {
  const data = decodeLeanSemanticTokens(
    [0, 0, 2, 0, 0, 0, 3, 1, 1, 0, 1, 0, 2, 2, 0],
    legend,
    model,
  );
  const names = semanticLegend.tokenTypes;
  assert.deepEqual(
    [...data],
    [
      0,
      3,
      1,
      names.indexOf('iron-lean-sem-variable'),
      0,
      1,
      0,
      2,
      names.indexOf('iron-lean-sem-keyword'),
      0,
    ],
  );
});

test('rejects surrogate splits, overlapping spans and invalid legends', () => {
  assert.equal(
    decodeLeanSemanticTokens([0, 1, 1, 1, 0], legend, model),
    undefined,
  );
  assert.equal(
    decodeLeanSemanticTokens([0, 3, 2, 1, 0, 0, 1, 1, 1, 0], legend, model),
    undefined,
  );
  assert.equal(
    decodeLeanSemanticTokens([0, 3, 1, 30, 0], legend, model),
    undefined,
  );
});

test('rejects a modifier bit outside the server legend', () => {
  assert.equal(
    decodeLeanSemanticTokens(
      [0, 3, 1, 1, 1024],
      {
        ...legend,
        tokenModifiers: Array.from(
          { length: 10 },
          (_, index) => `modifier${index}`,
        ),
      },
      model,
    ),
    undefined,
  );
});

test('completion received before didChange acknowledgement becomes ready on synchronization', () => {
  const document = { progressVersion: 2, progress: [] };
  assert.equal(semanticProgressReady(document, 1), false);
  assert.equal(semanticProgressReady(document, 2), true);
  assert.equal(semanticProgressReady({ progress: [] }, 2), false);
});

test('completed progress invalidates an in-flight initial request exactly once per version', () => {
  const document = {};
  const progress = new SemanticProgress();
  const initial = progress.capture(document);
  assert.equal(initial(), true);
  assert.equal(progress.complete(document, 1), true);
  assert.equal(initial(), false);
  const refreshed = progress.capture(document);
  assert.equal(progress.complete(document, 1), false);
  assert.equal(refreshed(), true);
  assert.equal(progress.complete(document, 2), true);
  assert.equal(refreshed(), false);
});
