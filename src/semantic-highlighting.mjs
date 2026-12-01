const scopes = {
  keyword: 'keyword',
  variable: 'variable',
  function: 'entity.name.function',
  type: 'entity.name.type',
  namespace: 'entity.name.namespace',
  string: 'string',
  number: 'constant.numeric',
  comment: 'comment',
};
const roles = Object.keys(scopes);

const leanRoles = new Map(
  Object.entries({
    keyword: 'keyword',
    variable: 'variable',
    parameter: 'variable',
    property: 'variable',
    function: 'function',
    method: 'function',
    type: 'type',
    class: 'type',
    enum: 'type',
    interface: 'type',
    struct: 'type',
    typeParameter: 'type',
    namespace: 'namespace',
    string: 'string',
    number: 'number',
    comment: 'comment',
  }),
);

export const semanticLegend = {
  tokenTypes: roles.map((name) => `iron-lean-sem-${name}`),
  tokenModifiers: [],
};

export const leanSemanticCapabilities = {
  requests: { full: true },
  tokenTypes: [...leanRoles.keys()],
  tokenModifiers: [],
  formats: ['relative'],
  overlappingTokenSupport: false,
  multilineTokenSupport: false,
};

export function semanticThemeRules(syntaxTheme) {
  const colors = new Map();
  for (const { scope, settings } of syntaxTheme.tokenColors ??
    syntaxTheme.settings ??
    []) {
    if (!settings?.foreground) continue;
    for (const name of [scope].flat()) colors.set(name, settings.foreground);
  }
  return roles.flatMap((role, index) => {
    const foreground = colors.get(scopes[role]);
    return foreground
      ? [{ scope: semanticLegend.tokenTypes[index], settings: { foreground } }]
      : [];
  });
}

export function fullSemanticLegend(provider) {
  const legend = provider?.legend;
  if (
    !provider?.full ||
    !Array.isArray(legend?.tokenTypes) ||
    !legend.tokenTypes.length ||
    legend.tokenTypes.length > 256 ||
    !Array.isArray(legend.tokenModifiers) ||
    legend.tokenModifiers.length > 32 ||
    ![...legend.tokenTypes, ...legend.tokenModifiers].every(
      (value) => typeof value === 'string',
    )
  )
    return undefined;
  return legend;
}

export function decodeLeanSemanticTokens(data, legend, model) {
  if (!Array.isArray(data) || data.length > 500_000 || data.length % 5 !== 0)
    return undefined;
  const projected = legend.tokenTypes.map((name) =>
    roles.indexOf(leanRoles.get(name)),
  );
  const result = [];
  let line = 0,
    column = 0,
    end = 0,
    emittedLine = 0,
    emittedColumn = 0;
  let text;
  for (let index = 0; index < data.length; index += 5) {
    const deltaLine = data[index],
      deltaColumn = data[index + 1],
      length = data[index + 2],
      type = data[index + 3],
      modifiers = data[index + 4];
    if (
      ![deltaLine, deltaColumn, length, type, modifiers].every(
        (value) => Number.isInteger(value) && value >= 0 && value <= 0xffffffff,
      ) ||
      length === 0 ||
      type >= projected.length ||
      modifiers >= 2 ** legend.tokenModifiers.length
    )
      return undefined;
    line += deltaLine;
    column = deltaLine === 0 ? column + deltaColumn : deltaColumn;
    if (line >= model.getLineCount() || (deltaLine === 0 && column < end))
      return undefined;
    if (index === 0 || deltaLine !== 0) text = model.getLineContent(line + 1);
    end = column + length;
    if (
      end > text.length ||
      splitsSurrogate(text, column) ||
      splitsSurrogate(text, end)
    )
      return undefined;
    if (projected[type] === -1) continue;
    result.push(
      line - emittedLine,
      line === emittedLine ? column - emittedColumn : column,
      length,
      projected[type],
      0,
    );
    emittedLine = line;
    emittedColumn = column;
  }
  return Uint32Array.from(result);
}

export function semanticProgressReady(document, synchronizedVersion) {
  return (
    synchronizedVersion !== undefined &&
    document.progressVersion === synchronizedVersion &&
    document.progress?.length === 0
  );
}

export class SemanticProgress {
  #completed = new WeakMap();

  capture(document) {
    const version = this.#completed.get(document);
    return () => this.#completed.get(document) === version;
  }

  complete(document, version) {
    if (this.#completed.get(document) === version) return false;
    this.#completed.set(document, version);
    return true;
  }
}

import { splitsSurrogate } from './editor-protocol.mjs';
