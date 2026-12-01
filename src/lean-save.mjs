export function leanSavePlan(source) {
  const original = source.split(/\r\n|\r|\n/);
  const trimmed = original.map((line) => {
    let end = line.length;
    while (line[end - 1] === ' ' || line[end - 1] === '\t') end--;
    return line.slice(0, end);
  });
  const last = trimmed.findLastIndex((line) => line.length > 0);
  const lines = [...trimmed.slice(0, last + 1), ''];
  const edits = [];
  for (let index = 0; index < last; index++) {
    if (trimmed[index] !== original[index]) {
      edits.push({
        range: {
          startLineNumber: index + 1,
          startColumn: trimmed[index].length + 1,
          endLineNumber: index + 1,
          endColumn: original[index].length + 1,
        },
        text: '',
      });
    }
  }
  const hasFinalNewline =
    last === original.length - 2 &&
    original.at(-1) === '' &&
    original[last] === trimmed[last];
  if (!hasFinalNewline && source.length > 0) {
    edits.push({
      range: {
        startLineNumber: Math.max(1, last + 1),
        startColumn: last < 0 ? 1 : trimmed[last].length + 1,
        endLineNumber: original.length,
        endColumn: original.at(-1).length + 1,
      },
      text: last < 0 ? '' : '\n',
    });
  }
  return {
    text: lines.join('\n'),
    edits,
    mapPosition(position) {
      const lineNumber = Math.min(position.lineNumber, lines.length);
      return {
        lineNumber,
        column: Math.min(position.column, lines[lineNumber - 1].length + 1),
      };
    },
  };
}
