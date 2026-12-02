import { Range } from 'monaco-editor/editor/editor.api.js';
import {
  editorRange,
  editorRangeInModel,
  localLeanPath,
} from './editor-protocol.mjs';

export function documentSymbols(reply, model) {
  let remaining = 1000;
  function parse(items, parent, depth) {
    const symbols = [];
    if (!Array.isArray(items) || depth > 16) return symbols;
    for (const item of items) {
      if (!remaining) break;
      if (
        typeof item?.name !== 'string' ||
        !item.name.trim() ||
        !Number.isInteger(item.kind) ||
        item.kind < 1 ||
        item.kind > 26
      )
        continue;
      const range = editorRangeInModel(item.range, model);
      const selectionRange = editorRangeInModel(item.selectionRange, model);
      if (
        !range ||
        !selectionRange ||
        !Range.containsRange(range, selectionRange) ||
        (parent && !Range.containsRange(parent, range))
      )
        continue;
      remaining--;
      symbols.push({
        name: item.name,
        detail: typeof item.detail === 'string' ? item.detail : '',
        kind: item.kind - 1,
        range,
        selectionRange,
        children: parse(item.children, range, depth + 1),
      });
    }
    return symbols;
  }
  return parse(reply, undefined, 0);
}

export function* workspaceSymbols(reply, labelPath) {
  if (!Array.isArray(reply)) return;
  for (const item of reply) {
    if (typeof item?.name !== 'string' || !item.name.trim()) continue;
    const { uri, range: selection } = item.location ?? {};
    const path = localLeanPath(uri);
    const range = editorRange(selection);
    if (path && range)
      yield {
        label: item.name,
        detail: `${labelPath(path)}:${range.startLineNumber}`,
        uri,
        range,
      };
  }
}
