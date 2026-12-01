import {
  editorRangeInModel,
  hoverContents,
  splitsSurrogate,
} from './editor-protocol.mjs';

const validIndex = (index, length) =>
  Number.isInteger(index) && index >= 0 && index < length;

function parameterLabel(label, signature) {
  if (typeof label === 'string') return label.length > 0;
  if (!Array.isArray(label) || label.length !== 2) return false;
  const [start, end] = label;
  return (
    validIndex(start, signature.length) &&
    Number.isInteger(end) &&
    end > start &&
    end <= signature.length &&
    !splitsSurrogate(signature, start) &&
    !splitsSurrogate(signature, end)
  );
}

function documentation(value) {
  return value == null ? {} : { documentation: hoverContents(value)[0] };
}

export function signatureHelp(reply) {
  if (!Array.isArray(reply?.signatures) || !reply.signatures.length)
    return undefined;
  const signatures = [];
  for (const signature of reply.signatures) {
    if (typeof signature?.label !== 'string') return undefined;
    const parameters = signature.parameters ?? [];
    if (
      !Array.isArray(parameters) ||
      parameters.some(
        (parameter) => !parameterLabel(parameter?.label, signature.label),
      )
    )
      return undefined;
    signatures.push({
      label: signature.label,
      parameters: parameters.map(({ label, documentation: docs }) => ({
        label,
        ...documentation(docs),
      })),
      ...documentation(signature.documentation),
      ...(signature.activeParameter === undefined
        ? {}
        : {
            activeParameter: validIndex(
              signature.activeParameter,
              parameters.length,
            )
              ? signature.activeParameter
              : 0,
          }),
    });
  }
  const activeSignature = validIndex(reply.activeSignature, signatures.length)
    ? reply.activeSignature
    : 0;
  const activeParameter = validIndex(
    reply.activeParameter,
    signatures[activeSignature].parameters.length,
  )
    ? reply.activeParameter
    : 0;
  return {
    value: { signatures, activeSignature, activeParameter },
    dispose() {},
  };
}

export function signatureContext({
  triggerKind,
  triggerCharacter,
  isRetrigger,
  activeSignatureHelp,
}) {
  const prior = activeSignatureHelp;
  return {
    triggerKind,
    triggerCharacter,
    isRetrigger,
    activeSignatureHelp: prior && {
      activeSignature: prior.activeSignature,
      activeParameter: prior.activeParameter,
      signatures: prior.signatures.map(
        ({ label, parameters, activeParameter }) => ({
          label,
          parameters: parameters.map(({ label: parameter }) => ({
            label: parameter,
          })),
          ...(activeParameter === undefined ? {} : { activeParameter }),
        }),
      ),
    },
  };
}

export function documentHighlights(reply, model) {
  if (!Array.isArray(reply)) return [];
  return reply.flatMap((item) => {
    const range = editorRangeInModel(item?.range, model);
    const kind = item?.kind === 2 ? 1 : item?.kind === 3 ? 2 : 0;
    return range ? [{ range, kind }] : [];
  });
}

export function foldingRanges(reply, lineCount, kinds) {
  if (!Array.isArray(reply)) return undefined;
  if (reply.length === 0) return [];
  const ranges = reply.flatMap((item) => {
    if (
      !validIndex(item?.startLine, lineCount) ||
      !validIndex(item?.endLine, lineCount) ||
      item.endLine <= item.startLine
    )
      return [];
    const kind =
      item.kind === 'proof'
        ? kinds.region
        : typeof item.kind === 'string' && Object.hasOwn(kinds, item.kind)
          ? kinds[item.kind]
          : undefined;
    return [{ start: item.startLine + 1, end: item.endLine + 1, kind }];
  });
  return ranges.length ? ranges : undefined;
}

export function inlayHints(reply, model) {
  const hints = [];
  for (const item of Array.isArray(reply) ? reply : []) {
    const position = editorRangeInModel(
      { start: item?.position, end: item?.position },
      model,
    );
    if (!position) continue;
    const parts = item.label;
    const label = Array.isArray(parts)
      ? parts.flatMap((part) =>
          typeof part?.value === 'string' && part.value
            ? [{ label: part.value, tooltip: hoverContents(part.tooltip)[0] }]
            : [],
        )
      : parts;
    if ((!Array.isArray(label) && typeof label !== 'string') || !label.length)
      continue;
    hints.push({
      label,
      position: {
        lineNumber: position.startLineNumber,
        column: position.startColumn,
      },
      kind: [1, 2].includes(item.kind) ? item.kind : undefined,
      paddingLeft: item.paddingLeft === true,
      paddingRight: item.paddingRight === true,
      tooltip: hoverContents(item.tooltip)[0],
    });
  }
  return { hints, dispose() {} };
}

export function hintRefresh() {
  let pending = false;
  const listeners = new Set();
  function deliver() {
    if (!pending || listeners.size === 0) return;
    pending = false;
    for (const listener of listeners) listener();
  }
  return {
    request() {
      pending = true;
      deliver();
    },
    event(listener) {
      listeners.add(listener);
      if (pending) queueMicrotask(deliver);
      return {
        dispose: () => {
          listeners.delete(listener);
        },
      };
    },
  };
}
