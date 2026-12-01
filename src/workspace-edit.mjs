import { editorRangeInModel } from './editor-protocol.mjs';

function compare(first, second) {
  return first.line - second.line || first.character - second.character;
}

export function diagnosticsInRange(diagnostics, range) {
  return diagnostics.filter(
    (item) =>
      !item.isSilent &&
      compare(item.range.start, range.end) <= 0 &&
      compare(range.start, item.range.end) <= 0,
  );
}

export function workspaceEditTargets(reply) {
  if (
    !reply ||
    typeof reply !== 'object' ||
    reply.changeAnnotations !== undefined
  ) {
    throw new Error('Lean returned an unsupported edit or change annotation.');
  }
  if (reply.changes !== undefined && reply.documentChanges !== undefined) {
    throw new Error('Lean returned two forms of workspace edit.');
  }
  let targets;
  if (reply.documentChanges !== undefined) {
    if (
      !Array.isArray(reply.documentChanges) ||
      reply.documentChanges.some(
        (entry) => !entry?.textDocument || entry.kind !== undefined,
      )
    ) {
      throw new Error('Lean returned an unsupported resource operation.');
    }
    targets = reply.documentChanges.map(({ textDocument, edits }) => ({
      ...textDocument,
      edits,
    }));
  } else {
    if (
      !reply.changes ||
      typeof reply.changes !== 'object' ||
      Array.isArray(reply.changes)
    ) {
      throw new Error('Lean did not return any text changes.');
    }
    targets = Object.entries(reply.changes).map(([uri, edits]) => ({
      uri,
      edits,
    }));
  }
  const seen = new Set();
  for (const { uri, version, edits } of targets) {
    if (typeof uri !== 'string' || seen.has(uri))
      throw new Error('Lean returned missing or duplicate edit targets.');
    if (version != null && !Number.isSafeInteger(version))
      throw new Error('Lean returned an invalid document version.');
    if (!Array.isArray(edits))
      throw new Error('Lean returned invalid text edits.');
    seen.add(uri);
  }
  return targets;
}

export function currentDocumentEdits(reply, uri, version, model) {
  const targets = workspaceEditTargets(reply);
  const [target] = targets;
  if (targets.length !== 1 || target.uri !== uri)
    throw new Error('This Lean action must edit only the current file.');
  if (target.version != null && target.version !== version)
    throw new Error('The Lean action targets a stale document version.');
  const edits = normalizeTextEdits(target.edits, model);
  if (!edits.length) throw new Error('Lean did not return any text changes.');
  return edits;
}

export function normalizeTextEdits(edits, model) {
  const ordered = edits
    .map((edit) => {
      if (edit?.annotationId !== undefined)
        throw new Error('Lean returned an unsupported edit annotation.');
      if (
        typeof edit?.newText !== 'string' ||
        !editorRangeInModel(edit.range, model)
      ) {
        throw new Error('Lean returned an invalid edit range or replacement.');
      }
      return {
        start: edit.range.start,
        end: edit.range.end,
        text: edit.newText,
      };
    })
    .sort((first, second) => compare(first.start, second.start));

  const combined = [];
  for (const edit of ordered) {
    const previous = combined.at(-1);
    if (previous && compare(previous.end, edit.start) > 0) {
      throw new Error('Lean returned overlapping text edits.');
    }
    if (previous && compare(previous.start, edit.start) === 0) {
      previous.end = edit.end;
      previous.text += edit.text;
    } else combined.push(edit);
  }
  const eol = model.getEOL();
  const normalized = combined.flatMap(({ start, end, text }) => {
    const range = editorRangeInModel({ start, end }, model);
    const replacement = text.replace(/\r\n|\r|\n/g, eol);
    return replacement === model.getValueInRange(range)
      ? []
      : [{ range, text: replacement }];
  });
  if (normalized.length < 2) return normalized;

  // Individually effective edits can cancel one another across a target.
  const first = normalized[0].range;
  let line = first.startLineNumber;
  let column = first.startColumn;
  const result = [];
  for (const { range, text } of normalized) {
    result.push(
      model.getValueInRange({
        startLineNumber: line,
        startColumn: column,
        endLineNumber: range.startLineNumber,
        endColumn: range.startColumn,
      }),
      text,
    );
    line = range.endLineNumber;
    column = range.endColumn;
  }
  const original = model.getValueInRange({
    ...first,
    endLineNumber: line,
    endColumn: column,
  });
  return result.join('') === original ? [] : normalized;
}

export function closedEditSource(text, relative) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  if (
    text.startsWith('\ufeff') ||
    /\r(?!\n)/.test(text) ||
    (eol === '\r\n' && /(?<!\r)\n/.test(text))
  ) {
    throw new Error(
      `Open or normalize ${relative} before retrying this Lean action; the disk text uses a BOM or nonuniform line endings.`,
    );
  }
  const lines = text.split(eol);
  return {
    getEOL: () => eol,
    getLineCount: () => lines.length,
    getLineContent: (line) => lines[line - 1],
    getValueInRange({
      startLineNumber,
      startColumn,
      endLineNumber,
      endColumn,
    }) {
      const selectedLines = lines.slice(startLineNumber - 1, endLineNumber);
      selectedLines[selectedLines.length - 1] = selectedLines
        .at(-1)
        .slice(0, endColumn - 1);
      selectedLines[0] = selectedLines[0].slice(startColumn - 1);
      return selectedLines.join(eol);
    },
  };
}
