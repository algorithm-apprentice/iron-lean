import {
  filterSymbols,
  symbolEntries,
  symbolText,
} from './unicode-symbols.mjs';

export function bindUnicodeSymbolPicker(
  dialog,
  editor,
  { abbreviations, capture, copy, report, applyEdit },
) {
  const search = dialog.querySelector('input');
  const options = dialog.querySelector('select');
  const details = dialog.querySelector('#symbol-aliases');
  const primary = dialog.querySelector('button[value=primary]');
  const alternate = dialog.querySelector('button[value=alternate]');
  const error = dialog.querySelector('#symbol-error');
  let state;
  let busy = false;

  function showError(message = '') {
    error.textContent = message;
    error.hidden = !message;
  }

  function updateActions() {
    const entry = state?.results[options.selectedIndex];
    details.textContent = entry
      ? entry.aliases.map((alias) => state.leader + alias).join('  ')
      : 'No matching symbols';
    const insertAvailable = state?.target?.current() === true;
    primary.disabled =
      busy || !entry || (state?.mode === 'insert' && !insertAvailable);
    alternate.disabled =
      busy || !entry || (state?.mode !== 'insert' && !insertAvailable);
  }

  function render() {
    state.results = filterSymbols(state.entries, search.value, state.leader);
    const fragment = document.createDocumentFragment();
    for (const entry of state.results) {
      const option = document.createElement('option');
      option.textContent = `${entry.text}  ${entry.aliases.map((alias) => state.leader + alias).join(' ')}`;
      fragment.append(option);
    }
    options.replaceChildren(fragment);
    options.selectedIndex = state.results.length ? 0 : -1;
    showError();
    updateActions();
  }

  function insert(entry, target) {
    if (!target?.current())
      throw new Error(
        'The original editable document or selection is no longer active.',
      );
    const { model, selections } = target;
    const { text, caret } = symbolText(entry.raw, model.getEOL());
    const ranges = selections
      .map((range, index) => ({
        range,
        index,
        start: model.getOffsetAt({
          lineNumber: range.startLineNumber,
          column: range.startColumn,
        }),
        end: model.getOffsetAt({
          lineNumber: range.endLineNumber,
          column: range.endColumn,
        }),
      }))
      .sort((a, b) => a.start - b.start);
    const carets = Array(ranges.length);
    let delta = 0;
    for (const { index, start, end } of ranges) {
      carets[index] = start + delta + caret;
      delta += text.length - (end - start);
    }
    const applied = applyEdit(() => {
      editor.pushUndoStop();
      const applied = editor.executeEdits(
        'lean-symbol-picker',
        selections.map((range) => ({ range, text })),
        () =>
          carets.map((offset) => {
            const { lineNumber, column } = model.getPositionAt(offset);
            return {
              selectionStartLineNumber: lineNumber,
              selectionStartColumn: column,
              positionLineNumber: lineNumber,
              positionColumn: column,
              startLineNumber: lineNumber,
              startColumn: column,
              endLineNumber: lineNumber,
              endColumn: column,
            };
          }),
      );
      if (applied) editor.pushUndoStop();
      return applied;
    });
    if (!applied) throw new Error('The symbol could not be inserted.');
    report(`Inserted ${entry.text}`);
  }

  search.addEventListener('input', render);
  options.addEventListener('change', updateActions);
  search.addEventListener('keydown', (event) => {
    if (state?.mode === 'find' && event.key === 'Enter') {
      event.preventDefault();
      options.focus();
    }
  });
  options.addEventListener('keydown', (event) => {
    if (state?.mode === 'find' && event.key === 'Enter') {
      event.preventDefault();
      primary.focus();
    }
  });
  dialog.addEventListener('cancel', (event) => {
    if (busy) event.preventDefault();
  });
  dialog.querySelector('form').addEventListener('submit', async (event) => {
    const action = event.submitter?.value ?? 'primary';
    if (action === 'cancel' && !busy) return;
    event.preventDefault();
    const entry = state?.results[options.selectedIndex];
    if (!entry || busy || action === 'cancel') return;
    const wantsInsert =
      action === 'primary' ? state.mode === 'insert' : state.mode !== 'insert';
    busy = true;
    updateActions();
    try {
      if (wantsInsert) insert(entry, state.target);
      else {
        await copy(entry.text);
        report(`Copied ${entry.text}`);
      }
      dialog.close(wantsInsert ? 'inserted' : 'copied');
    } catch (failure) {
      showError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      busy = false;
      updateActions();
    }
  });

  return (mode, decide) => {
    const provider = abbreviations();
    state = {
      mode,
      target: capture(),
      leader: provider.config.abbreviationCharacter,
      entries: symbolEntries(provider),
      results: [],
    };
    dialog.querySelector('h2').textContent =
      `${mode === 'find' ? 'Find' : mode === 'insert' ? 'Insert' : 'Copy'} Unicode Symbol`;
    primary.textContent = mode === 'insert' ? 'Insert' : 'Copy';
    alternate.textContent = mode === 'insert' ? 'Copy' : 'Insert';
    search.value = '';
    render();
    return decide(dialog);
  };
}
