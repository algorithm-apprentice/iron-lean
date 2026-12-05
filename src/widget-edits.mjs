import { editorRangeInModel } from './editor-protocol.mjs';
import { workspaceEditTargets } from './workspace-edit.mjs';

const encoder = new TextEncoder();

export function widgetEditablePath(relative) {
  return (
    typeof relative === 'string' &&
    relative.endsWith('.lean') &&
    !/[\\\p{Cc}\p{Bidi_Control}]/u.test(relative) &&
    relative
      .split('/')
      .every(
        (part) =>
          part &&
          !part.startsWith('.') &&
          part.toLowerCase() !== 'lakefile.lean',
      )
  );
}

export function widgetEditTargets(edit) {
  const targets = workspaceEditTargets(edit);
  if (!targets.length || targets.length > 32)
    throw new Error('A widget proposal must target 1 to 32 files.');
  let count = 0;
  let bytes = 0;
  for (const { uri, edits } of targets) {
    if (!uri.startsWith('file:///') || uri.length > 4096)
      throw new Error('The widget proposal must target a project file.');
    count += edits.length;
    if (count > 256)
      throw new Error('A widget proposal may contain at most 256 edits.');
    for (const edit of edits) {
      if (typeof edit?.newText !== 'string')
        throw new Error('Invalid widget edit text.');
      bytes += encoder.encode(edit.newText).length;
      if (bytes > 512 * 1024)
        throw new Error('Widget edit text exceeds the size limit.');
    }
  }
  return targets;
}

export function widgetInsertEdit(tab, text, kind, position) {
  if (!tab || tab.readOnly || !widgetEditablePath(tab.relative))
    throw new Error('Widget insertion requires an open editable Lean source.');
  if (typeof text !== 'string' || encoder.encode(text).length > 256 * 1024)
    throw new Error(
      'Widget insertion text is invalid or exceeds the size limit.',
    );
  if (!['here', 'above'].includes(kind))
    throw new Error('Unsupported widget insertion kind.');
  const at = { start: position, end: position };
  if (!editorRangeInModel(at, tab.model))
    throw new Error('Invalid widget insertion position.');
  let range = at;
  let newText = text;
  if (kind === 'above') {
    const start = { line: position.line, character: 0 };
    range = { start, end: start };
    const indent = tab.model
      .getLineContent(position.line + 1)
      .match(/^[ \t]*/)[0];
    const eol = tab.model.getEOL();
    newText =
      text
        .split(/\r\n|\n|\r/)
        .map((line) => `${indent}${line}`)
        .join(eol) + eol;
  }
  return {
    documentChanges: [
      {
        textDocument: { uri: tab.uri, version: tab.wireVersion },
        edits: [{ range, newText }],
      },
    ],
  };
}
