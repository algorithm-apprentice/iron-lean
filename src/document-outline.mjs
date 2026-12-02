import {
  CancellationTokenSource,
  Range,
} from 'monaco-editor/editor/editor.api.js';
import { awaitWithCancellation } from './connection.mjs';

const unavailable =
  'Lean document symbols are unavailable. Try again after checking finishes.';

export function bindDocumentOutline(
  details,
  rows,
  crumbs,
  editor,
  capture,
  reveal,
  request,
  refreshSticky,
) {
  let outline;
  let path = [];

  function current(snapshot) {
    return outline === snapshot && snapshot.lease.current();
  }

  function select(snapshot, symbol) {
    const row = document.createElement('button');
    row.type = 'button';
    row.textContent = symbol.name;
    row.title = symbol.name;
    row.addEventListener('click', () => {
      if (current(snapshot)) reveal(symbol.selectionRange);
    });
    return row;
  }

  function renderTree(snapshot, symbols) {
    const list = document.createElement('ul');
    for (const symbol of symbols) {
      const item = document.createElement('li');
      item.append(select(snapshot, symbol));
      if (symbol.children.length)
        item.append(renderTree(snapshot, symbol.children));
      list.append(item);
    }
    return list;
  }

  function followCaret() {
    const snapshot = outline;
    if (!snapshot?.symbols || !current(snapshot)) return;
    const position = editor.getPosition();
    const next = [];
    let level = snapshot.symbols;
    while (level?.length) {
      const symbol = level.find((item) =>
        Range.containsPosition(item.range, position),
      );
      if (!symbol) break;
      next.push(symbol);
      level = symbol.children;
    }
    if (
      next.length === path.length &&
      next.every((item, index) => item === path[index])
    )
      return;
    path = next;
    crumbs.hidden = !path.length;
    crumbs.replaceChildren(...path.map((symbol) => select(snapshot, symbol)));
  }

  function clear() {
    outline?.cancel.dispose(true);
    outline = undefined;
    rows.replaceChildren();
    path = [];
    crumbs.hidden = true;
    crumbs.replaceChildren();
  }

  function retryCompleted(snapshot) {
    const { document, version } = snapshot.lease;
    if (
      !current(snapshot) ||
      !snapshot.failed ||
      snapshot.retried ||
      document.progressVersion !== version ||
      document.progress?.length !== 0
    )
      return false;
    snapshot.retried = true;
    requestOutline(snapshot);
    refreshSticky();
    return true;
  }

  function requestOutline(snapshot) {
    snapshot.failed = false;
    rows.textContent = 'Loading symbols…';
    snapshot.pending = request(snapshot.model, snapshot.cancel.token)
      .catch(() => undefined)
      .then((symbols) => {
        if (!current(snapshot)) return undefined;
        if (symbols === undefined) {
          snapshot.failed = true;
          if (retryCompleted(snapshot)) return snapshot.pending;
          rows.textContent = unavailable;
          return undefined;
        }
        snapshot.symbols = symbols;
        if (symbols.length) rows.replaceChildren(renderTree(snapshot, symbols));
        else rows.textContent = 'No document symbols.';
        followCaret();
        return symbols;
      });
  }

  function refresh() {
    const model = editor.getModel();
    const lease = capture(model);
    if (lease && outline && current(outline)) return;
    if (outline) clear();
    details.hidden = !lease;
    if (!lease) return;
    const snapshot = { model, lease, cancel: new CancellationTokenSource() };
    outline = snapshot;
    requestOutline(snapshot);
  }

  return {
    async load(model, signal) {
      refresh();
      const currentOutline = outline;
      if (currentOutline?.model !== model) throw new Error(unavailable);
      if (currentOutline.failed) requestOutline(currentOutline);
      const symbols = await awaitWithCancellation(
        currentOutline.pending,
        signal,
      );
      if (symbols === undefined) throw new Error(unavailable);
      return symbols;
    },
    complete(model) {
      if (outline?.model === model) retryCompleted(outline);
    },
    followCaret,
    refresh,
    invalidate(model) {
      if (outline?.model === model) clear();
    },
  };
}

export function* outlinePicks(symbols, query, ancestors = []) {
  for (const symbol of symbols) {
    const path = [...ancestors, symbol.name];
    const name = path.join(' › ');
    if (name.toLowerCase().includes(query))
      yield {
        label: symbol.name,
        detail: ancestors.join(' › '),
        range: symbol.selectionRange,
      };
    yield* outlinePicks(symbol.children, query, path);
  }
}
