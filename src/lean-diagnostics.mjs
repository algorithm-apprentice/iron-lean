import { editorRangeInModel } from './editor-protocol.mjs';

export function leanDiagnostics(items, model, levels) {
  const forward = [];
  const markers = [];
  const proofs = new Map();
  const severity = [levels.Error, levels.Warning, levels.Info, levels.Hint];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item.message !== 'string') continue;
    const range = editorRangeInModel(item.range, model);
    if (!range) continue;
    const { fullRange, ...diagnostic } = item;
    if (editorRangeInModel(fullRange, model)) diagnostic.fullRange = fullRange;
    forward.push(diagnostic);
    if (!item.isSilent) {
      markers.push({
        ...range,
        message: item.message,
        severity: severity[(item.severity ?? 1) - 1] ?? levels.Error,
      });
    }
    const tags = Array.isArray(item.leanTags) ? item.leanTags : [];
    if (tags.includes(1)) proofs.set(range.startLineNumber, 'unsolved');
    else if (tags.includes(2) && !proofs.has(range.startLineNumber))
      proofs.set(range.startLineNumber, 'accomplished');
  }
  return {
    forward,
    markers,
    proofs: [...proofs].map(([line, kind]) => ({ line, kind })),
  };
}

export function leanProgress(items, model) {
  return (Array.isArray(items) ? items : []).filter(
    (item) =>
      item &&
      (item.kind === undefined || item.kind === 1 || item.kind === 2) &&
      editorRangeInModel(item.range, model),
  );
}

export function diagnosticGutter(markers, levels) {
  const icons = new Map();
  for (const { startLineNumber, severity } of markers) {
    if (severity === levels.Error) icons.set(startLineNumber, 'error');
    else if (severity === levels.Warning && !icons.has(startLineNumber))
      icons.set(startLineNumber, 'warning');
  }
  return icons;
}

export function proofGlyphs(proofs, progress, diagnostics = []) {
  const states = new Map();
  for (const { range, kind } of progress) {
    const last = range.end.line + (range.end.character === 0 ? 0 : 1);
    for (let line = range.start.line + 1; line <= last; line++) {
      if (kind === 2) states.set(line, 'fatal');
      else if (!states.has(line)) states.set(line, 'checking');
    }
  }
  for (const [line, kind] of diagnostics) {
    if (states.get(line) !== 'fatal') states.set(line, kind);
  }
  return [
    ...proofs.map(({ line, kind }) => ({ line, lane: 'proof', kind })),
    ...[...states].map(([line, kind]) => ({ line, lane: 'progress', kind })),
  ];
}
