const resultLimit = 200;

export function bindWorkbenchPicker(dialog, decision) {
  const heading = dialog.querySelector('h2');
  const description = dialog.querySelector('#workbench-picker-description');
  const query = dialog.querySelector('input');
  const results = dialog.querySelector('select');
  const message = dialog.querySelector('[role=status]');
  const accept = dialog.querySelector('button[value=select]');
  let picker;

  function retireQuery(view) {
    view.query?.cancel.abort();
    clearTimeout(view.query?.timer);
    view.query = undefined;
  }

  function clearResults() {
    results.replaceChildren();
    accept.disabled = true;
  }

  function selected(state) {
    return state?.items[results.selectedIndex];
  }

  function updateSelection() {
    accept.disabled =
      !selected(picker?.query) || results.selectedOptions[0].disabled;
  }

  async function populate(view, state, value) {
    if (!state.current()) return;
    try {
      const picks = await view.lookup(
        value,
        state.cancel.signal,
        state.current,
      );
      if (!state.current()) return;
      for (const item of picks) {
        if (state.items.length === resultLimit) {
          message.textContent = 'Showing the first 200 results.';
          break;
        }
        state.items.push(item);
        const row = document.createElement('option');
        row.textContent = item.detail
          ? `${item.label} — ${item.detail}`
          : item.label;
        row.disabled = item.enabled === false;
        results.append(row);
      }
      if (!state.items.length) message.textContent = view.empty;
      else if (
        state.items.length < resultLimit ||
        message.textContent === 'Searching…'
      ) {
        message.textContent = `${state.items.length} ${state.items.length === 1 ? 'result' : 'results'}`;
      }
      results.selectedIndex = state.items.findIndex(
        (item) => item.enabled !== false,
      );
      updateSelection();
    } catch (error) {
      if (state.current()) message.textContent = String(error);
    }
  }

  function search(view) {
    retireQuery(view);
    clearResults();
    const value = query.value.trim();
    const state = {
      cancel: new AbortController(),
      items: [],
      current: () =>
        dialog.open &&
        picker === view &&
        view.query === state &&
        view.current(),
    };
    view.query = state;
    if (!value && view.prompt) {
      message.textContent = view.prompt;
      return;
    }
    message.textContent = 'Searching…';
    if (view.debounce)
      state.timer = setTimeout(
        () => void populate(view, state, value),
        view.debounce,
      );
    else void populate(view, state, value);
  }

  async function activate() {
    const view = picker;
    const state = view?.query;
    const item = selected(state);
    if (!item || item.enabled === false || !state.current()) return;
    const index = results.selectedIndex;
    const selection = {};
    state.selection = selection;
    const current = () =>
      state.current() &&
      state.selection === selection &&
      results.selectedIndex === index;
    const commit = () => dialog.close('selected');
    try {
      const accepted = await view.accept(item, current, commit);
      if (!accepted && current())
        message.textContent = 'Could not open this result.';
    } catch (error) {
      if (current()) message.textContent = String(error);
    }
  }

  query.addEventListener('input', () => {
    if (picker && dialog.open) search(picker);
  });
  for (const event of ['input', 'change'])
    results.addEventListener(event, () => {
      if (picker?.query) picker.query.selection = undefined;
      updateSelection();
    });
  results.addEventListener('dblclick', () => void activate());
  for (const control of [query, results])
    control.addEventListener('keydown', (event) => {
      if (event.isComposing || event.key !== 'Enter') return;
      event.preventDefault();
      void activate();
    });
  accept.addEventListener('click', () => void activate());

  return {
    retireStale() {
      if (dialog.open && !picker?.current()) dialog.close('cancel');
    },
    async open(options) {
      const view = { ...options };
      picker = view;
      query.value = '';
      query.placeholder = view.placeholder;
      heading.textContent = view.title;
      description.textContent = view.description ?? '';
      description.hidden = !view.description;
      if (view.description)
        dialog.setAttribute('aria-describedby', description.id);
      else dialog.removeAttribute('aria-describedby');
      accept.textContent = view.acceptLabel ?? 'Open';
      clearResults();
      try {
        return await decision(dialog, () => search(view), view.current);
      } finally {
        retireQuery(view);
        picker = undefined;
        clearResults();
      }
    },
  };
}
