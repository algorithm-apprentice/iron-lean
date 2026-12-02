const completionKinds = [
  'Text',
  'Method',
  'Function',
  'Constructor',
  'Field',
  'Variable',
  'Class',
  'Interface',
  'Module',
  'Property',
  'Unit',
  'Value',
  'Enum',
  'Keyword',
  'Snippet',
  'Color',
  'File',
  'Reference',
  'Folder',
  'EnumMember',
  'Constant',
  'Struct',
  'Event',
  'Operator',
  'TypeParameter',
];

export function splitsSurrogate(text, offset) {
  const before = text.charCodeAt(offset - 1);
  const after = text.charCodeAt(offset);
  return (
    before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
  );
}

export function editorRange(range) {
  const { start, end } = range ?? {};
  if (
    !start ||
    !end ||
    ![start.line, start.character, end.line, end.character].every(
      (part) => Number.isInteger(part) && part >= 0,
    )
  )
    return undefined;
  if (
    end.line < start.line ||
    (end.line === start.line && end.character < start.character)
  )
    return undefined;
  return {
    startLineNumber: start.line + 1,
    startColumn: start.character + 1,
    endLineNumber: end.line + 1,
    endColumn: end.character + 1,
  };
}

export function editorRangeInModel(range, model) {
  const editor = editorRange(range);
  return editor && editorRangeFits(editor, model) ? editor : undefined;
}

export function editorRangeFits(range, model) {
  if (range.endLineNumber > model.getLineCount()) return false;
  const first = model.getLineContent(range.startLineNumber);
  const last = model.getLineContent(range.endLineNumber);
  return (
    range.startColumn <= first.length + 1 &&
    range.endColumn <= last.length + 1 &&
    !splitsSurrogate(first, range.startColumn - 1) &&
    !splitsSurrogate(last, range.endColumn - 1)
  );
}

export function leanContentChanges(sync, text, event, previousEol) {
  if (
    sync !== 2 ||
    !event?.changes.length ||
    event.isFlush ||
    event.isEolChange ||
    event.eol !== previousEol ||
    // The pinned InfoView counts columns on the last inserted line by code point.
    event.changes.some(({ text }) =>
      /[\u{10000}-\u{10ffff}]/u.test(text.slice(text.lastIndexOf('\n') + 1)),
    )
  ) {
    return [{ text }];
  }
  return event.changes.map(({ range, text }) => ({
    range: {
      start: {
        line: range.startLineNumber - 1,
        character: range.startColumn - 1,
      },
      end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
    },
    text,
  }));
}

const escapePlain = (value) => value.replace(/[\\`*_{}[\]<>#+.!|()]/g, '\\$&');

export function hoverContents(contents) {
  const entries = Array.isArray(contents) ? contents : [contents];
  return entries.flatMap((entry) => {
    let value;
    if (typeof entry === 'string') value = entry;
    else if (typeof entry?.value !== 'string') return [];
    else if (typeof entry.language === 'string') {
      const language = entry.language.replace(/[^\w+-]/g, '');
      value = `\`\`\`${language}\n${entry.value.replaceAll('```', '` ` `')}\n\`\`\``;
    } else
      value =
        entry.kind === 'markdown' ? entry.value : escapePlain(entry.value);
    return [{ value, isTrusted: false, supportHtml: false }];
  });
}

export function completionList(response, fallback, kinds, snippetRule) {
  const items = Array.isArray(response) ? response : (response?.items ?? []);
  return {
    incomplete: !Array.isArray(response) && response?.isIncomplete === true,
    suggestions: items.flatMap((item) => {
      if (typeof item.label !== 'string') return [];
      const edit = item.textEdit;
      let range = fallback;
      if (edit?.insert && edit?.replace) {
        const insert = editorRange(edit.insert);
        const replace = editorRange(edit.replace);
        if (!insert || !replace) return [];
        range = { insert, replace };
      } else if (edit) {
        range = editorRange(edit.range);
        if (!range) return [];
      }
      const suggestion = {
        label: item.label,
        kind: kinds[completionKinds[(item.kind ?? 1) - 1]] ?? kinds.Text,
        insertText: edit?.newText ?? item.insertText ?? item.label,
        range,
      };
      if (item.insertTextFormat === 2) suggestion.insertTextRules = snippetRule;
      for (const key of ['detail', 'filterText', 'sortText']) {
        if (typeof item[key] === 'string') suggestion[key] = item[key];
      }
      if (item.documentation)
        suggestion.documentation = hoverContents(
          typeof item.documentation === 'string'
            ? { kind: 'plaintext', value: item.documentation }
            : item.documentation,
        )[0];
      if (item.additionalTextEdits) {
        suggestion.additionalTextEdits = item.additionalTextEdits.flatMap(
          (extra) => {
            const extraRange = editorRange(extra.range);
            return extraRange
              ? [{ range: extraRange, text: extra.newText }]
              : [];
          },
        );
      }
      return [suggestion];
    }),
  };
}

export function localLeanPath(uri) {
  if (typeof uri !== 'string' || /[?#]/.test(uri)) return undefined;
  try {
    const parsed = new URL(uri);
    const path = decodeURIComponent(parsed.pathname);
    if (
      parsed.protocol === 'file:' &&
      !parsed.hostname &&
      path.endsWith('.lean')
    )
      return path;
  } catch {
    return undefined;
  }
}

export function definitionTargets(response) {
  const items = Array.isArray(response) ? response : response ? [response] : [];
  return items.flatMap((item) => {
    const uri = item?.targetUri ?? item?.uri;
    if (!localLeanPath(uri)) return [];
    const range = editorRange(item.targetRange ?? item.range);
    const selectionRange = editorRange(item.targetSelectionRange ?? item.range);
    if (!range || !selectionRange) return [];
    const originSelectionRange = editorRange(item.originSelectionRange);
    return [
      {
        uri,
        range,
        selectionRange,
        ...(originSelectionRange && { originSelectionRange }),
      },
    ];
  });
}
