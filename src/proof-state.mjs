export function toLspPosition({ lineNumber, column }) {
  return { line: lineNumber - 1, character: column - 1 };
}

export class ProofContext {
  #session = 0;
  #selection;

  restart() {
    this.#selection = undefined;
    return ++this.#session;
  }

  clear() {
    this.#selection = undefined;
  }

  select(uri, version, position) {
    const previous = this.#selection;
    if (
      previous?.uri === uri &&
      previous.version === version &&
      previous.position.line === position.line &&
      previous.position.character === position.character
    ) {
      return previous;
    }
    this.#selection = { session: this.#session, uri, version, position };
    return this.#selection;
  }

  current() {
    return this.#selection;
  }

  isCurrent(selection) {
    return selection !== undefined && selection === this.#selection;
  }

  acceptsDocument(session, uri, version) {
    const selection = this.#selection;
    return (
      selection?.session === session &&
      selection.uri === uri &&
      (version === undefined || version === selection.version)
    );
  }
}

function compare(first, second) {
  return first.line - second.line || first.character - second.character;
}

export function proofProgress(cursor, progress, goals) {
  const active = progress.filter(
    ({ range }) =>
      compare(cursor, range.start) >= 0 && compare(cursor, range.end) < 0,
  );
  if (active.some(({ kind }) => kind === 2)) return 'failed';
  if (active.some(({ kind }) => kind === undefined || kind === 1))
    return 'processing';
  if (goals === undefined) return 'waiting';
  return goals.length ? 'goals' : 'no-goals';
}
