const modifiers = ['Ctrl', 'Alt', 'Shift', 'Cmd'];
const aliases = {
  control: 'Ctrl',
  option: 'Alt',
  command: 'Cmd',
  meta: 'Cmd',
  ctrl: 'Ctrl',
  alt: 'Alt',
  shift: 'Shift',
  cmd: 'Cmd',
};
const punctuation = {
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
};
const named = [
  'Space',
  'Tab',
  'Escape',
  'Backspace',
  'Delete',
  'Enter',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
];
const reserved = [
  'Tab',
  'Shift+Tab',
  'Escape',
  'F2',
  'Alt+Cmd+\\',
  'Cmd+A',
  'Cmd+C',
  'Cmd+X',
  'Cmd+V',
  'Cmd+Z',
  'Shift+Cmd+Z',
  'Cmd+Y',
  'Cmd+M',
  'Alt+Cmd+M',
  'Cmd+H',
  'Alt+Cmd+H',
  'Cmd+`',
  'Shift+Cmd+`',
  'Ctrl+Cmd+F',
  'Cmd+Space',
  'Ctrl+Space',
];

function normalizedKey(value) {
  if (typeof value !== 'string') return undefined;
  if (/^(?:[a-z0-9]|f(?:[1-9]|1\d|20))$/i.test(value))
    return value.toUpperCase();
  if (Object.values(punctuation).includes(value)) return value;
  return named.find((key) => key.toLowerCase() === value.toLowerCase());
}

const modifierKeys = new Set([
  'Alt',
  'AltGraph',
  'Control',
  'Meta',
  'Shift',
  'Fn',
]);

function editingText(event) {
  return (
    event.isComposing ||
    event.keyCode === 229 ||
    ['Dead', 'Process', 'Unidentified'].includes(event.key)
  );
}

function normalizeStroke(input) {
  if (typeof input !== 'string' || input.length > 50) return undefined;
  const parts = input.trim().split('+');
  const key = normalizedKey(parts.pop());
  const flags = new Set(parts.map((part) => aliases[part.toLowerCase()]));
  if (!key || flags.has(undefined) || flags.size !== parts.length)
    return undefined;
  return [...modifiers.filter((flag) => flags.has(flag)), key].join('+');
}

export function shortcutStroke(event) {
  if (editingText(event)) return undefined;
  const commandModifiers = event.ctrlKey || event.metaKey || event.altKey;
  const physical =
    commandModifiers && /^(?:Key|Digit)([A-Z0-9])$/.exec(event.code)?.[1];
  const punctuationKey =
    (commandModifiers || event.shiftKey) &&
    Object.hasOwn(punctuation, event.code) &&
    punctuation[event.code];
  const key =
    physical ||
    punctuationKey ||
    normalizedKey(event.key === ' ' ? 'Space' : event.key);
  if (!key) return undefined;
  const flags = [event.ctrlKey, event.altKey, event.shiftKey, event.metaKey];
  return [...modifiers.filter((_, index) => flags[index]), key].join('+');
}

export function validateShortcuts(value, commands) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length > 64
  )
    throw new Error(
      'Keyboard shortcuts must be a table of workbench commands.',
    );
  const protectedKeys = new Set(reserved);
  for (const { shortcut } of Object.values(commands ?? {})) {
    if (shortcut) protectedKeys.add(normalizeStroke(shortcut));
  }
  const singles = new Set();
  const prefixes = new Set();
  const sequences = new Set();
  const accepted = [];
  for (const [command, strokes] of Object.entries(value)) {
    if (
      !/^[a-z0-9-]{1,64}$/.test(command) ||
      (commands && !Object.hasOwn(commands, command))
    )
      throw new Error(`Unknown workbench command: ${command}.`);
    if (!Array.isArray(strokes) || ![1, 2].includes(strokes.length))
      throw new Error(
        'Record one stroke for a shortcut or two strokes for a chord.',
      );
    const keys = strokes.map(normalizeStroke);
    if (keys.some((key) => !key)) throw new Error('Record a supported key.');
    if (keys.some((key) => protectedKeys.has(key)))
      throw new Error('This key is reserved by a default shortcut.');
    const [first] = keys;
    if (
      !first
        .split('+')
        .slice(0, -1)
        .some((flag) => flag === 'Cmd' || flag === 'Ctrl' || flag === 'Alt') &&
      !/^(?:Shift\+)?F\d+$/.test(first)
    )
      throw new Error(
        'Begin with Command, Control, Option, or a function key.',
      );
    const signature = keys.join(' ');
    if (sequences.has(signature))
      throw new Error('That shortcut is already assigned.');
    if (keys.length === 1 ? prefixes.has(first) : singles.has(first))
      throw new Error('A shortcut cannot also be a chord prefix.');
    (keys.length === 1 ? singles : prefixes).add(first);
    sequences.add(signature);
    accepted.push([command, keys]);
  }
  return Object.fromEntries(accepted);
}

export function bindShortcutMatcher(host) {
  let bindings = [];
  let pending;
  const consumed = new Set();
  function cancel() {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending = undefined;
    host.status('');
  }
  const consume = (event) => {
    consumed.add(event.code || event.key);
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  window.addEventListener(
    'keydown',
    (event) => {
      if (editingText(event)) {
        cancel();
        return;
      }
      if (event.repeat && consumed.has(event.code || event.key)) {
        consume(event);
        return;
      }
      if (!host.available()) {
        cancel();
        return;
      }
      if (pending && event.key === 'Escape') {
        cancel();
        consume(event);
        return;
      }
      const key = shortcutStroke(event);
      if (!key) {
        if (!modifierKeys.has(event.key)) cancel();
        return;
      }
      if (pending) {
        const match = pending.commands.find(
          ([id, [, second]]) => second === key && host.enabled(id),
        );
        cancel();
        if (!match) return;
        consume(event);
        if (!event.repeat) host.run(match[0]);
        return;
      }
      const matches = bindings.filter(
        ([id, [first]]) => first === key && host.enabled(id),
      );
      if (!matches.length) return;
      consume(event);
      if (event.repeat) return;
      const [id, keys] = matches[0];
      if (keys.length === 1) host.run(id);
      else {
        pending = {
          commands: matches,
          target: event.target,
          timer: setTimeout(cancel, 1000),
        };
        host.status(`Waiting for second key after ${key}`);
      }
    },
    { capture: true },
  );
  window.addEventListener(
    'keyup',
    (event) => consumed.delete(event.code || event.key),
    { capture: true },
  );
  window.addEventListener('blur', () => {
    consumed.clear();
    cancel();
  });
  document.addEventListener('compositionstart', cancel, { capture: true });
  document.addEventListener('focusin', (event) => {
    if (pending && event.target !== pending.target) cancel();
  });
  return {
    cancel,
    install(value) {
      cancel();
      bindings = Object.entries(value);
    },
  };
}

export function bindShortcutSettings(dialog, catalog, install) {
  const field = (name) => dialog.querySelector(`#${name}`);
  const toggle = field('show-shortcuts');
  const settings = field('shortcut-settings');
  const command = field('shortcut-command');
  const keys = field('shortcut-keys');
  const length = field('shortcut-length');
  const message = field('shortcut-message');
  let draft = {};
  let recording;

  function update() {
    field('shortcut-default').textContent =
      catalog()[command.value]?.shortcut ?? 'No default shortcut';
    keys.value = draft[command.value]?.join(' ') ?? '';
    field('clear-shortcut').disabled = !Object.hasOwn(draft, command.value);
  }

  function show(shown) {
    recording = undefined;
    toggle.setAttribute('aria-expanded', String(shown));
    toggle.textContent = shown ? 'Lean Settings' : 'Keyboard Shortcuts…';
    field('lean-settings-fields').hidden = shown;
    settings.hidden = !shown;
    message.textContent = '';
  }

  toggle.addEventListener('click', () => show(settings.hidden));
  command.addEventListener('change', () => {
    recording = undefined;
    update();
  });
  field('record-shortcut').addEventListener('click', () => {
    recording = [];
    keys.value = '';
    message.textContent = 'Press the key combination.';
    keys.focus();
  });
  keys.addEventListener('blur', () => {
    if (!recording) return;
    recording = undefined;
    update();
    message.textContent = 'Recording canceled.';
  });
  keys.addEventListener('keydown', (event) => {
    if (!recording) return;
    if (editingText(event)) {
      recording = undefined;
      update();
      message.textContent = 'Recording canceled during text input.';
      return;
    }
    if (event.key === 'Tab') return;
    event.preventDefault();
    if (event.key === 'Escape') {
      recording = undefined;
      message.textContent = 'Recording canceled.';
      update();
      return;
    }
    const stroke = shortcutStroke(event);
    if (!stroke || event.repeat) return;
    recording.push(stroke);
    keys.value = recording.join(' ');
    if (recording.length < Number(length.value)) {
      message.textContent = 'Press the second key.';
      return;
    }
    try {
      draft = validateShortcuts(
        { ...draft, [command.value]: recording },
        catalog(),
      );
      message.textContent = 'Shortcut recorded. Apply to save it.';
    } catch (error) {
      message.textContent = error.message;
    }
    recording = undefined;
    update();
  });
  field('clear-shortcut').addEventListener('click', () => {
    delete draft[command.value];
    update();
  });
  field('reset-shortcuts').addEventListener('click', () => {
    draft = {};
    update();
  });
  return {
    load(value) {
      install(validateShortcuts(value, catalog()));
    },
    read: () => validateShortcuts(draft, catalog()),
    open(value) {
      draft = { ...value };
      show(false);
      command.replaceChildren(
        ...Object.entries(catalog())
          .sort((a, b) => a[1].title.localeCompare(b[1].title))
          .map(([id, info]) => {
            const row = document.createElement('option');
            row.value = id;
            row.textContent = info.title;
            return row;
          }),
      );
      update();
    },
  };
}
