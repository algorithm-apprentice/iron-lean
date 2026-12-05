import assert from 'node:assert/strict';
import test from 'node:test';
import {
  widgetEditablePath,
  widgetEditTargets,
  widgetInsertEdit,
} from '../src/widget-edits.mjs';

const uri = 'file:///Project/Proof.lean';
const position = { line: 0, character: 2 };

test('widget proposals are bounded and target only ordinary Lean sources', () => {
  assert.equal(widgetEditablePath('Theorems/Fóo.lean'), true);
  for (const path of [
    'Lakefile.lean',
    'nested/lakefile.lean',
    'lean-toolchain',
    '.lake/deps/X.lean',
    '../X.lean',
    'README.md',
  ]) {
    assert.equal(widgetEditablePath(path), false, path);
  }
  const edit = { range: { start: position, end: position }, newText: 'x' };
  assert.deepEqual(widgetEditTargets({ changes: { [uri]: [edit] } }), [
    { uri, edits: [edit] },
  ]);
  assert.throws(
    () => widgetEditTargets({ changes: { 'file://host/X.lean': [edit] } }),
    /project file/,
  );
  assert.throws(
    () => widgetEditTargets({ changes: { [uri]: Array(257).fill(edit) } }),
    /256/,
  );
  assert.throws(
    () =>
      widgetEditTargets({
        changes: { [uri]: [{ ...edit, newText: 'é'.repeat(262145) }] },
      }),
    /size limit/,
  );
  assert.throws(
    () => widgetEditTargets({ documentChanges: [{ kind: 'create', uri }] }),
    /resource operation/,
  );
});

test('insert above keeps the target indentation and line ending', () => {
  const tab = {
    uri,
    relative: 'Proof.lean',
    wireVersion: 4,
    model: {
      getLineCount: () => 1,
      getLineContent: () => '  𐐷x',
      getEOL: () => '\r\n',
    },
  };
  const { textDocument, edits } = widgetInsertEdit(
    tab,
    'one\ntwo',
    'above',
    position,
  ).documentChanges[0];
  assert.deepEqual(textDocument, { uri, version: 4 });
  assert.deepEqual(edits, [
    {
      range: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 0 },
      },
      newText: '  one\r\n  two\r\n',
    },
  ]);
  assert.throws(
    () => widgetInsertEdit(tab, 'text', 'here', { line: 0, character: 3 }),
    /position/,
  );
  assert.throws(
    () =>
      widgetInsertEdit({ ...tab, readOnly: true }, 'text', 'here', position),
    /editable/,
  );
});
