import assert from 'node:assert/strict';
import test from 'node:test';
import { bindLeanUnicodeInput } from '../src/lean-unicode-input.mjs';
import { defaultUnicodePreferences } from '../src/unicode-preferences.mjs';

function fixture() {
  const contents = [],
    selection = [],
    begin = [],
    end = [];
  const position = (offset) => ({ lineNumber: 1, column: offset + 1 });
  const selectionAt = (anchor, active) => ({
    startLineNumber: 1,
    startColumn: Math.min(anchor, active) + 1,
    endLineNumber: 1,
    endColumn: Math.max(anchor, active) + 1,
    selectionStartLineNumber: 1,
    selectionStartColumn: anchor + 1,
    positionLineNumber: 1,
    positionColumn: active + 1,
  });
  let version = 1;
  let cursor = 0;
  let anchor = 0;
  let atomicCaret = false;
  const model = {
    text: '',
    getVersionId: () => version,
    getPositionAt: position,
    getOffsetAt: ({ column }) => column - 1,
    getLanguageId: () => 'lean4',
    getEOL: () => '\n',
  };
  const editor = {
    model,
    getModel: () => editor.model,
    getSelections: () => [selectionAt(anchor, cursor)],
    setSelections: ([next]) => {
      cursor = next.positionColumn - 1;
      anchor = next.selectionStartColumn - 1;
    },
    pushUndoStop() {},
    executeEdits(_, edits, selections) {
      for (const { range, text } of edits) {
        const offset = range.startColumn - 1,
          length = range.endColumn - range.startColumn;
        model.text =
          model.text.slice(0, offset) +
          text +
          model.text.slice(offset + length);
        cursor += text.length - length;
        version++;
        for (const listen of contents) {
          listen({
            changes: [{ rangeOffset: offset, rangeLength: length, text }],
          });
        }
      }
      if (typeof selections === 'function') {
        atomicCaret = true;
        editor.setSelections(selections([]));
      }
      return true;
    },
    onDidChangeModelContent: (listen) => contents.push(listen),
    onDidChangeCursorSelection: (listen) => selection.push(listen),
    onDidCompositionStart: (listen) => begin.push(listen),
    onDidCompositionEnd: (listen) => end.push(listen),
  };
  const bridge = bindLeanUnicodeInput(
    editor,
    () => {},
    () => {},
    false,
  );
  bridge.attach(model);
  return {
    model,
    editor,
    bridge,
    cursor: () => cursor,
    atomicCaret: () => atomicCaret,
    move(offset) {
      cursor = offset;
      anchor = offset;
      for (const listen of selection) listen();
    },
    select(from, to) {
      anchor = from;
      cursor = to;
      for (const listen of selection) listen();
    },
    async type(text) {
      for (const character of text) {
        const offset = cursor;
        model.text =
          model.text.slice(0, offset) + character + model.text.slice(offset);
        cursor += character.length;
        anchor = cursor;
        version++;
        for (const listen of contents) {
          listen({
            changes: [{ rangeOffset: offset, rangeLength: 0, text: character }],
          });
        }
        for (const listen of selection) listen();
        await bridge.settled();
      }
    },
    composition(active) {
      for (const listen of active ? begin : end) listen();
    },
  };
}

test('completes actual Lean abbreviations on the delimiter and on request', async () => {
  const { model, bridge, type } = fixture();
  await type('\\forall ');
  assert.equal(model.text, '∀ ');
  await type('\\alpha');
  assert.equal(bridge.canConvert(), true);
  await bridge.convert();
  assert.equal(model.text, '∀ α');
});

test('does not replace text across IME composition or a retired model activation', async () => {
  const { model, bridge, type, composition } = fixture();
  await type('\\al');
  composition(true);
  await type('pha ');
  composition(false);
  assert.equal(model.text, '\\alpha ');
  await type('\\forall');
  const pending = bridge.convert();
  bridge.detach();
  bridge.attach(model);
  await pending;
  assert.equal(model.text, '\\alpha \\forall');
  assert.equal(bridge.canConvert(), false);
});

test('paired text and the interior caret are one Monaco edit', async () => {
  const { model, bridge, type, cursor, atomicCaret } = fixture();
  await type('\\<>');
  await bridge.convert();
  assert.equal(model.text, '⟨⟩');
  assert.equal(cursor(), 1);
  assert.equal(atomicCaret(), true);
});

test('a same-version caret move invalidates a planned conversion', async () => {
  const { model, bridge, type, move } = fixture();
  await type('\\<>');
  const planned = bridge.convert();
  await Promise.resolve();
  move(0);
  await planned;
  assert.equal(model.text, '\\<>');
});

test('caret-leave conversion preserves a reversed selection after the abbreviation', async () => {
  const { model, editor, bridge, type, select } = fixture();
  model.text = ' xyz';
  await type('\\alp');
  select(8, 5);
  await bridge.settled();
  assert.equal(model.text, 'α xyz');
  const [selection] = editor.getSelections();
  assert.equal(selection.selectionStartColumn, 6);
  assert.equal(selection.positionColumn, 3);
});

test('live preferences replace the provider cache and gate exact language IDs', async () => {
  const { model, editor, bridge, type } = fixture();
  const options = {
    ...defaultUnicodePreferences(),
    eagerReplacementEnabled: false,
  };
  for (const [customTranslations, expected] of [
    [{ alpha: '⊙' }, '⊙'],
    [{ alpha: '⊕' }, '⊙⊕'],
    [{}, '⊙⊕α'],
  ]) {
    bridge.setPreferences({ ...options, customTranslations });
    await type('\\alpha');
    await bridge.convert();
    assert.equal(model.text, expected);
  }
  await type('\\alp');
  const pending = bridge.convert();
  await Promise.resolve();
  const caret = editor.getSelections();
  bridge.setPreferences({ ...options, languages: ['lean', 'markdown'] });
  await pending;
  assert.equal(model.text, '⊙⊕α\\alp');
  assert.equal(bridge.canConvert(), false);
  assert.deepEqual(editor.getSelections(), caret);
});
