export function canInsertProofComment(grammar, prefix) {
  if (!grammar || /["«]|'(?:\r\n|\r|\n)$/u.test(prefix)) return false;
  let depth = 0;
  let stack = null;
  for (const line of prefix.split(/\r\n|\r|\n/)) {
    for (let index = 0; index + 1 < line.length; index++) {
      const pair = line.slice(index, index + 2);
      if (pair === '--' && depth === 0) break;
      if (pair === '/-') {
        depth++;
        index++;
      } else if (pair === '-/') {
        if (depth === 0) return false;
        depth--;
        index++;
      }
    }
    const result = grammar.tokenizeLine(line, stack, 20);
    if (result.stoppedEarly) return false;
    stack = result.ruleStack;
  }
  return depth === 0 && stack.depth === 1;
}

export function proofCommentInsertion(payload, indentation, eol) {
  const text = payload.replace(/\r\n|\r/g, '\n');
  if (!text.startsWith('/-\n') || !text.endsWith('\n-/')) return undefined;
  const body = text.slice(3, -3);
  const lines = /\/-|-\//.test(body)
    ? body.split('\n').map((line) => `-- ${line}`)
    : text.split('\n');
  return `${lines.map((line) => `${indentation}${line}`).join(eol)}${eol}`;
}
