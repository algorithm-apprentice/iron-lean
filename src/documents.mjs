export class Documents {
  #open = new Map();
  #version = 0;

  open(source, display = source.text) {
    const existing = this.#open.get(source.uri);
    if (existing) return existing;
    const document = {
      ...source,
      text: display,
      savedText: source.text,
      savedDisplay: display,
      wireVersion: ++this.#version,
    };
    this.#open.set(document.uri, document);
    return document;
  }

  all() {
    return [...this.#open.values()];
  }

  get(uri) {
    return this.#open.get(uri);
  }

  edit(document, text) {
    document.text = text;
    this.advanceVersion(document);
    document.lastEditAt = performance.now();
  }

  advanceVersion(document) {
    document.wireVersion = ++this.#version;
  }

  close(document) {
    if (this.get(document.uri) === document) this.#open.delete(document.uri);
  }

  match(uri, version) {
    const document = this.get(uri);
    return document?.wireVersion === version ? document : undefined;
  }

  dirty(document) {
    return document.text !== document.savedDisplay;
  }

  canSave(document) {
    return this.dirty(document) || Boolean(document.saving);
  }

  save(
    document,
    write,
    { format = (text) => text, display = (text) => text, apply } = {},
  ) {
    const original = document.text;
    const version = document.wireVersion;
    const commit = async () => {
      if (this.get(document.uri) !== document)
        throw new Error('The document has closed.');
      if (original === document.savedDisplay) return;
      const text = format(original);
      const nextDisplay = display(text, original);
      const { relative, revision } = document;
      document.revision = await write({ relative, revision, text });
      document.savedText = text;
      document.savedDisplay = nextDisplay;
      if (
        nextDisplay !== original &&
        this.match(document.uri, version) === document
      )
        return apply?.(text);
    };
    const job = document.saving
      ? document.saving.then(commit, commit)
      : commit();
    document.saving = job;
    const done = () => {
      if (document.saving === job) document.saving = undefined;
    };
    void job.then(done, done);
    return job;
  }
}
