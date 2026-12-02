const rowLimit = 500;
const branchDepth = 8;

export function bindNavigationResults(root, host) {
  const heading = root.querySelector('h2');
  const directions = root.querySelector('#navigation-directions');
  const refresh = root.querySelector('#refresh-navigation');
  const message = root.querySelector('#navigation-message');
  const limit = root.querySelector('#navigation-limit');
  const rows = root.querySelector('#navigation-rows');
  let pane;

  function showMessage(text) {
    message.textContent = text;
    message.hidden = !text;
  }

  function clear() {
    pane?.cancel.abort();
    pane = undefined;
    directions.replaceChildren();
    rows.replaceChildren();
    rows.removeAttribute('data-truncated');
    limit.hidden = true;
    showMessage('');
  }

  function updateLimitNotice() {
    limit.hidden =
      !rows.hasAttribute('data-truncated') &&
      !rows.querySelector('[data-truncated]');
  }

  function current(job) {
    return pane === job && job.lease.current();
  }

  root
    .querySelector('#close-navigation')
    .addEventListener('click', () => host.hide());
  refresh.addEventListener('click', () => {
    if (pane && current(pane))
      pane.refresh?.(pane.direction?.key ?? pane.initialDirection);
  });

  async function open(job, target, rowCurrent) {
    if (!rowCurrent()) return;
    const opening = {};
    job.opening = opening;
    const ownsOpen = () => rowCurrent() && job.opening === opening;
    if (!(await host.open(job.lease, target, ownsOpen)) && ownsOpen()) {
      showMessage('Could not open this source location.');
    }
  }

  function button(text, run) {
    const control = document.createElement('button');
    control.type = 'button';
    control.textContent = text;
    control.addEventListener('click', run);
    return control;
  }

  function appendRows(job, list, items, branch, depth, budget) {
    for (const { target, label, item, sites } of items) {
      if (budget.used >= rowLimit) {
        list.setAttribute('data-truncated', '');
        break;
      }
      budget.used++;
      const row = document.createElement('li');
      const controls = document.createElement('div');
      controls.className = 'navigation-row';
      const path = job.labelPath(target.path);
      const { startLineNumber, startColumn } = target.range;
      const address = `${path}:${startLineNumber}:${startColumn}`;
      const select = button(
        label ? `${label} — ${address}` : address,
        () => void open(job, target, branch.current),
      );
      select.className = 'navigation-location';
      row.append(controls);
      list.append(row);
      if (item && job.expand && depth < branchDepth) {
        controls.append(expander(job, row, item, label, branch, depth));
      }
      controls.append(select);
      if (sites) {
        const related = document.createElement('ul');
        row.append(related);
        appendRows(job, related, sites(), branch, depth, budget);
      }
    }
  }

  function expander(job, row, item, label, parent, depth) {
    let expansion;
    const control = button('+', () => void toggle());
    function updateControl(expanded) {
      control.textContent = expanded ? '−' : '+';
      control.setAttribute(
        'aria-label',
        `${expanded ? 'Collapse' : 'Expand'} ${label}`,
      );
      control.setAttribute('aria-expanded', String(expanded));
    }
    updateControl(false);

    async function toggle() {
      if (!parent.current()) return;
      if (expansion) {
        expansion.cancel.abort();
        expansion.content.remove();
        expansion = undefined;
        updateLimitNotice();
        updateControl(false);
        return;
      }
      const cancel = new AbortController();
      const content = document.createElement('ul');
      const status = document.createElement('li');
      status.textContent = 'Loading…';
      status.setAttribute('role', 'status');
      content.append(status);
      row.append(content);
      const branch = {
        cancel,
        content,
        current: () => parent.current() && expansion === branch,
        signal: AbortSignal.any([parent.signal, cancel.signal]),
      };
      expansion = branch;
      updateControl(true);
      try {
        const reply = await job.expand(
          item,
          job.direction.key,
          AbortSignal.any([branch.signal, AbortSignal.timeout(10_000)]),
        );
        if (!branch.current()) return;
        status.remove();
        const budget = {
          used: rows.querySelectorAll('.navigation-location').length,
        };
        appendRows(job, content, reply, branch, depth + 1, budget);
        updateLimitNotice();
        if (!content.childElementCount) {
          status.textContent =
            budget.used >= rowLimit
              ? 'Result limit reached.'
              : (job.leaf ?? 'No further calls.');
          content.append(status);
        }
      } catch (error) {
        if (branch.current())
          status.textContent = `Could not load this branch: ${error.message}`;
      }
    }
    return control;
  }

  function renderRoots(job, key) {
    job.direction?.cancel.abort();
    const cancel = new AbortController();
    const direction = {
      key,
      cancel,
      current: () => current(job) && job.direction === direction,
      signal: AbortSignal.any([job.cancel.signal, cancel.signal]),
    };
    job.direction = direction;
    rows.replaceChildren();
    rows.removeAttribute('data-truncated');
    for (const control of directions.querySelectorAll('button'))
      control.setAttribute('aria-pressed', String(control.value === key));
    appendRows(job, rows, job.roots, direction, 0, { used: 0 });
    updateLimitNotice();
    showMessage(rows.childElementCount ? '' : job.empty);
  }

  return {
    clear,
    retireStale() {
      if (pane && !current(pane)) host.hide();
    },
    async start(options) {
      clear();
      const job = { ...options, cancel: new AbortController() };
      pane = job;
      heading.textContent = job.title;
      directions.hidden = true;
      refresh.hidden = !job.refresh;
      showMessage('Loading…');
      host.show();
      heading.focus();
      try {
        const signal = AbortSignal.any([
          job.cancel.signal,
          AbortSignal.timeout(12_000),
        ]);
        job.roots = await job.load(signal);
        if (!current(job)) return;
        for (const [key, label] of job.directions ?? []) {
          const control = button(label, () => {
            if (current(job) && job.direction.key !== key)
              renderRoots(job, key);
          });
          control.value = key;
          directions.append(control);
        }
        directions.hidden = !directions.childElementCount;
        renderRoots(job, job.initialDirection ?? job.directions?.[0][0]);
      } catch (error) {
        if (current(job))
          showMessage(
            `Could not load ${job.title.toLowerCase()}: ${error.message}`,
          );
      }
    },
  };
}
