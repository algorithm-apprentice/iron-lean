import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ProofContext,
  proofProgress,
  toLspPosition,
} from '../src/proof-state.mjs';

const firstFile = 'file:///project/Proof.lean';
const secondFile = 'file:///project/Other.lean';

test('sends the exact UTF-16 position after a non-BMP character', () => {
  const source = '#check ("😀", Nat.succ)';
  const cursor = { lineNumber: 1, column: 19 };
  assert.equal(source[cursor.column - 1], 's');
  assert.deepEqual(toLspPosition(cursor), { line: 0, character: 18 });
});

test('rejects late replies after moves, edits, file switches, and restarts', () => {
  const state = new ProofContext();
  state.restart();
  const first = state.select(firstFile, 1, { line: 0, character: 0 });
  assert.equal(state.select(firstFile, 1, { line: 0, character: 0 }), first);
  const moved = state.select(firstFile, 1, { line: 0, character: 1 });
  assert.equal(state.isCurrent(first), false);
  assert.equal(state.isCurrent(moved), true);

  const edited = state.select(firstFile, 2, { line: 0, character: 1 });
  assert.equal(state.isCurrent(moved), false);
  assert.equal(state.acceptsDocument(edited.session, firstFile, 1), false);
  assert.equal(state.acceptsDocument(edited.session, firstFile, 2), true);

  const switched = state.select(secondFile, 1, { line: 0, character: 0 });
  assert.equal(state.isCurrent(edited), false);
  assert.equal(state.acceptsDocument(switched.session, firstFile, 2), false);
  state.restart();
  state.select(secondFile, 1, { line: 0, character: 0 });
  assert.equal(state.isCurrent(switched), false);
  assert.equal(state.acceptsDocument(switched.session, secondFile, 1), false);
});

test('distinguishes processing, fatal failure, and a completed position without goals', () => {
  const cursor = { line: 2, character: 3 };
  const range = {
    start: { line: 2, character: 0 },
    end: { line: 3, character: 0 },
  };
  assert.equal(proofProgress(cursor, [{ range, kind: 1 }], []), 'processing');
  assert.equal(proofProgress(cursor, [{ range }], []), 'processing');
  assert.equal(proofProgress(cursor, [{ range, kind: 2 }], []), 'failed');
  assert.equal(proofProgress(cursor, [], undefined), 'waiting');
  assert.equal(proofProgress(cursor, [], []), 'no-goals');
  assert.equal(proofProgress(cursor, [], ['⊢ True']), 'goals');
});
