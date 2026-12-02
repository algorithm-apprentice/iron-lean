const resultLimit = 500;
const scanByteLimit = 16 * 1024 * 1024;
const scanFileLimit = 2_000;
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function patterns(value) {
  return value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) =>
      part
        .split(/(\*\*\/|\*\*|\*|\?)/)
        .flatMap((piece) =>
          piece === '**/' || piece === '**' ? [piece] : [...piece],
        ),
    );
}

// Store the reachable path offsets for each token; a long failed glob cannot
// backtrack through combinations of matches in a path supplied by the project.
function matchesPath(tokens, path) {
  let reached = new Uint8Array(path.length + 1);
  let next = new Uint8Array(reached.length);
  reached[0] = 1;
  for (const token of tokens) {
    const star = token === '*' || token === '**';
    const directories = token === '**/';
    let earlier = reached[0];
    next[0] = star || directories ? earlier : 0;
    for (let i = 1; i <= path.length; i++) {
      const character = path[i - 1];
      if (directories) {
        next[i] = reached[i] || (earlier && character === '/');
        earlier ||= reached[i];
      } else if (star) {
        next[i] =
          reached[i] || (next[i - 1] && (token === '**' || character !== '/'));
      } else {
        next[i] =
          reached[i - 1] &&
          (token === character || (token === '?' && character !== '/'));
      }
    }
    [reached, next] = [next, reached];
  }
  return Boolean(reached[path.length]);
}

export function projectPathFilter(include, exclude) {
  const includes = patterns(include);
  const excludes = patterns(exclude);
  if (!includes.length && !excludes.length) return () => true;
  return (path) => {
    const characters = [...path];
    return (
      (!includes.length ||
        includes.some((glob) => matchesPath(glob, characters))) &&
      !excludes.some((glob) => matchesPath(glob, characters))
    );
  };
}

export function* findInText(text, query, matchCase, stripBOM = true) {
  if (!query) return;
  const pattern = new RegExp(escapeRegex(query), matchCase ? 'gu' : 'giu');
  const lines = (stripBOM ? text.replace(/^\ufeff/u, '') : text).split(
    /\r\n|\r|\n/,
  );
  for (const [line, contents] of lines.entries()) {
    for (const match of contents.matchAll(pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      const before = Math.max(0, start - 28);
      const after = Math.min(contents.length, start + 110);
      const excerpt = `${before ? '…' : ''}${contents.slice(before, after)}${after < contents.length ? '…' : ''}`;
      yield {
        range: {
          start: { line, character: start },
          end: { line, character: end },
        },
        excerpt,
      };
    }
  }
}

async function scan(view, options, current) {
  const rows = [];
  let unreadable = 0;
  let scanned = 0;
  let bytes = 0;
  const encode = new TextEncoder();
  const includes = projectPathFilter(options.include, options.exclude);
  const incomplete = () => ({ rows, unreadable, truncated: true });
  for (const path of view.paths) {
    if (!current()) return undefined;
    if (!includes(path)) continue;
    if (++scanned > scanFileLimit) return incomplete();
    let source;
    try {
      source = await view.read(path);
    } catch {
      unreadable++;
      continue;
    }
    if (!current()) return undefined;
    if (bytes + source.text.length > scanByteLimit) return incomplete();
    bytes += encode.encode(source.text).length;
    if (bytes > scanByteLimit) return incomplete();
    for (const hit of findInText(
      source.text,
      options.query,
      options.matchCase,
      !source.tab,
    )) {
      if (rows.length === resultLimit) return incomplete();
      rows.push({ ...hit, source });
    }
  }
  return { rows, unreadable, truncated: false };
}

export function bindProjectSearch(root, host) {
  const input = (id) => root.querySelector(`#${id}`);
  const query = input('project-search-query');
  const include = input('project-search-include');
  const exclude = input('project-search-exclude');
  const matchCase = input('project-search-case');
  const replacement = input('project-replacement');
  const apply = input('project-replace-button');
  const list = input('project-search-results');
  const message = input('project-search-status');
  let view;

  function clear() {
    clearTimeout(view?.job?.timer);
    view = undefined;
    list.replaceChildren();
    apply.disabled = true;
  }

  function render(job, report) {
    job.report = report;
    for (const hit of report.rows) {
      const { line, character } = hit.range.start;
      const item = document.createElement('li');
      const control = document.createElement('button');
      const address = document.createElement('span');
      control.type = 'button';
      control.className = 'navigation-location';
      address.textContent = `${hit.source.relative}:${line + 1}:${character + 1}`;
      control.append(address, document.createTextNode(` — ${hit.excerpt}`));
      control.addEventListener('click', () => {
        const selected = {};
        job.selected = selected;
        const current = () => job.current() && job.selected === selected;
        if (current()) host.open(hit, current);
      });
      item.append(control);
      list.append(item);
    }
    message.textContent = [
      report.rows.length
        ? `${report.rows.length} ${report.rows.length === 1 ? 'match' : 'matches'}`
        : 'No matches',
      report.truncated && 'Search limit reached; some matches may be omitted',
      report.unreadable > 0 &&
        `${report.unreadable} unreadable ${report.unreadable === 1 ? 'file' : 'files'}`,
    ]
      .filter(Boolean)
      .join(' · ');
    apply.disabled =
      !report.rows.length || report.truncated || report.unreadable > 0;
  }

  function schedule() {
    const owner = view;
    if (!owner) return;
    clearTimeout(owner.job?.timer);
    list.replaceChildren();
    apply.disabled = true;
    const job = {
      current: () => view === owner && owner.job === job && owner.current(),
    };
    owner.job = job;
    const options = {
      query: query.value,
      matchCase: matchCase.checked,
      include: include.value,
      exclude: exclude.value,
    };
    if (!options.query) {
      message.textContent = 'Enter text to search.';
      return;
    }
    message.textContent = 'Searching…';
    job.timer = setTimeout(async () => {
      try {
        const report = await scan(host.capture(owner), options, job.current);
        if (job.current() && report) render(job, report);
      } catch (error) {
        if (job.current()) message.textContent = String(error);
      }
    }, 140);
  }

  for (const control of [query, include, exclude, matchCase])
    control.addEventListener('input', schedule);
  input('close-project-search').addEventListener('click', () => host.hide());
  apply.addEventListener('click', async () => {
    const job = view?.job;
    if (!job?.current() || apply.disabled) return;
    apply.disabled = true;
    await host.replace(job.report.rows, replacement.value, job.current);
    if (job.current()) schedule();
  });

  return {
    clear,
    show(options) {
      clear();
      view = { ...options };
      schedule();
      query.focus();
      query.select();
    },
    retireStale() {
      if (view && !view.current()) host.hide();
    },
  };
}
