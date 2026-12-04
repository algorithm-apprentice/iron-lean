import { editorRangeFits } from './editor-protocol.mjs';

function markerKey(marker) {
  return JSON.stringify([
    marker.owner,
    marker.startLineNumber,
    marker.startColumn,
    marker.endLineNumber,
    marker.endColumn,
    marker.severity,
    marker.message,
  ]);
}

export function bindProblemsPanel(
  monaco,
  documents,
  rows,
  empty,
  control,
  reveal,
) {
  const levels = monaco.MarkerSeverity;
  const labels = new Map([
    [levels.Error, 'Error'],
    [levels.Warning, 'Warning'],
    [levels.Info, 'Information'],
  ]);
  let deferredFocus = false;
  const currentMarker = (tab, marker) =>
    marker.owner !== 'lakefile' ||
    (tab.lakefileValidatedVersion === tab.wireVersion &&
      editorRangeFits(marker, tab.model));

  function focusFirst() {
    const target = rows.querySelector('button') ?? control;
    deferredFocus = target.disabled;
    if (!deferredFocus) target.focus();
  }

  function restoreFocus() {
    if (!deferredFocus || control.disabled) return;
    deferredFocus = false;
    if (
      document.activeElement === document.body &&
      control.getAttribute('aria-expanded') === 'true'
    ) {
      focusFirst();
    }
  }

  function render() {
    const focused = rows.contains(document.activeElement)
      ? document.activeElement.dataset.marker
      : undefined;
    const items = [];
    for (const tab of documents.all()) {
      if (tab.readOnly || !tab.model || tab.model.isDisposed()) continue;
      const version = tab.wireVersion;
      const resource = tab.model.uri;
      const markers = ['lean', 'lakefile'].flatMap((owner) =>
        monaco.editor.getModelMarkers({ owner, resource }),
      );
      for (const marker of markers) {
        const label = labels.get(marker.severity);
        if (!label || !currentMarker(tab, marker)) continue;
        const key = markerKey(marker);
        const entry = document.createElement('li');
        const row = document.createElement('button');
        row.className = 'problem-row';
        row.dataset.marker = JSON.stringify([tab.uri, key]);
        const location = document.createElement('span');
        location.className = 'problem-location';
        location.textContent = `${label} · ${tab.relative}:${marker.startLineNumber}:${marker.startColumn}`;
        const message = document.createElement('span');
        message.className = 'problem-message';
        message.textContent = marker.message;
        row.append(location, message);
        row.addEventListener('click', () => {
          if (
            documents.match(tab.uri, version) === tab &&
            !tab.model.isDisposed() &&
            currentMarker(tab, marker) &&
            monaco.editor
              .getModelMarkers({ owner: marker.owner, resource })
              .some((item) => markerKey(item) === key)
          ) {
            reveal(tab, marker);
          }
        });
        entry.append(row);
        items.push(entry);
      }
    }
    rows.replaceChildren(...items);
    empty.hidden = items.length > 0;
    if (focused !== undefined) {
      const replacement = [...rows.querySelectorAll('button')].find(
        (row) => row.dataset.marker === focused,
      );
      if (replacement) replacement.focus({ preventScroll: true });
      else focusFirst();
    }
  }

  monaco.editor.onDidChangeMarkers(render);
  return { focusFirst, restoreFocus, render };
}
