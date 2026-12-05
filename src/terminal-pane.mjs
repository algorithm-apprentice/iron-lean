const DARK_PALETTE = {
  background: '#1f1f1f',
  foreground: '#cccccc',
  cursor: '#cccccc',
  cursorAccent: '#1f1f1f',
  selectionBackground: '#264f78',
  black: '#000000',
  red: '#cd3131',
  green: '#0dbc79',
  yellow: '#e5e510',
  blue: '#2472c8',
  magenta: '#bc3fbc',
  cyan: '#11a8cd',
  white: '#e5e5e5',
  brightBlack: '#666666',
  brightRed: '#f14c4c',
  brightGreen: '#23d18b',
  brightYellow: '#f5f543',
  brightBlue: '#3b8eea',
  brightMagenta: '#d670d6',
  brightCyan: '#29b8db',
  brightWhite: '#ffffff',
};

const LIGHT_PALETTE = {
  background: '#ffffff',
  foreground: '#3b3b3b',
  cursor: '#3b3b3b',
  cursorAccent: '#ffffff',
  selectionBackground: '#add6ff',
  black: '#000000',
  red: '#cd3131',
  green: '#008000',
  yellow: '#946800',
  blue: '#0451a5',
  magenta: '#bc05bc',
  cyan: '#0598bc',
  white: '#555555',
  brightBlack: '#666666',
  brightRed: '#cd3131',
  brightGreen: '#14ce14',
  brightYellow: '#b5ba00',
  brightBlue: '#0451a5',
  brightMagenta: '#bc05bc',
  brightCyan: '#0598bc',
  brightWhite: '#767676',
};

const MAX_INPUT_QUEUE_BYTES = 32 * 1024;
const INPUT_CHUNK_UNITS = 2048;

export function terminalTheme(dark) {
  return dark ? { ...DARK_PALETTE } : { ...LIGHT_PALETTE };
}

export function clampTerminalSize(size) {
  if (
    !size ||
    !Number.isFinite(size.cols) ||
    !Number.isFinite(size.rows) ||
    size.cols < 2 ||
    size.rows < 2
  )
    return undefined;
  return {
    cols: Math.min(500, Math.floor(size.cols)),
    rows: Math.min(300, Math.floor(size.rows)),
  };
}

export function splitTerminalInputChunks(data) {
  const chunks = [];
  for (let start = 0; start < data.length; ) {
    let end = Math.min(start + INPUT_CHUNK_UNITS, data.length);
    if (
      end < data.length &&
      data.charCodeAt(end - 1) >= 0xd800 &&
      data.charCodeAt(end - 1) <= 0xdbff
    ) {
      end--;
    }
    chunks.push(data.slice(start, end));
    start = end;
  }
  return chunks;
}

export class TerminalPane {
  #session;
  #encoder = new TextEncoder();
  #dark = true;
  #holdAck = false;
  #heldAcks = [];

  constructor({
    pane,
    mount,
    status,
    dark,
    host,
    report,
    onReveal,
    onHide,
    onStateChange,
  }) {
    this.pane = pane;
    this.mount = mount;
    this.status = status;
    this.#dark = dark;
    this.host = host;
    this.report = report;
    this.onReveal = onReveal;
    this.onHide = onHide;
    this.onStateChange = onStateChange;
  }

  get active() {
    return this.#session?.active === true;
  }

  get unconfirmed() {
    return this.#session?.unconfirmed === true;
  }

  get retiring() {
    return this.#session?.retiring === true;
  }

  hasSession() {
    return Boolean(this.#session);
  }

  trackedId() {
    const session = this.#session;
    if (
      !session ||
      session.id === undefined ||
      (!session.active && !session.unconfirmed && !session.retiring)
    )
      return null;
    return session.id;
  }

  setAppearance(dark) {
    this.#dark = Boolean(dark);
    const terminal = this.#session?.terminal;
    if (terminal) terminal.options.theme = terminalTheme(this.#dark);
  }

  reveal(focus = true) {
    this.onReveal();
    this.fit();
    if (focus && this.#session?.active && !this.pane.hidden) {
      this.#session.terminal?.focus();
    }
  }

  fit() {
    const session = this.#session;
    if (
      !session?.fitAddon ||
      this.pane.hidden ||
      this.mount.clientWidth <= 0 ||
      this.mount.clientHeight <= 0
    )
      return;
    session.fitAddon.fit();
    const clamped = clampTerminalSize({
      cols: session.terminal.cols,
      rows: session.terminal.rows,
    });
    if (
      clamped &&
      session.id !== undefined &&
      session.active &&
      !session.retiring
    ) {
      this.#sendResize(session, clamped);
    }
  }

  async start(projectId, envPathExtensions) {
    if (this.active || this.unconfirmed || this.retiring) {
      throw new Error('Close the active terminal before starting another.');
    }
    this.reset();
    const session = {
      projectId,
      active: true,
      closing: false,
      retiring: false,
      unconfirmed: false,
      discard: false,
      input: Promise.resolve(),
      pendingInput: 0,
      lastSentSize: undefined,
    };
    this.#session = session;
    this.status.textContent = 'Starting project shell…';
    this.onReveal();
    this.onStateChange();
    const current = () => this.#session === session;
    try {
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import('@xterm/xterm'),
        import('@xterm/addon-fit'),
      ]);
      if (!current()) return;
      const terminal = new Terminal({
        scrollback: 2000,
        cursorBlink: true,
        allowProposedApi: false,
        theme: terminalTheme(this.#dark),
        fontFamily: 'Menlo, Monaco, "Courier New", monospace',
        fontSize: 12,
        // Disable default OSC 8 link activation so shell output cannot open URLs.
        linkHandler: { activate() {} },
      });
      session.terminal = terminal;
      const fitAddon = new FitAddon();
      session.fitAddon = fitAddon;
      terminal.loadAddon(fitAddon);
      this.mount.replaceChildren();
      terminal.open(this.mount);
      if (this.mount.clientWidth > 0 && this.mount.clientHeight > 0) {
        fitAddon.fit();
      }
      session.observer = new ResizeObserver(() => {
        if (current()) this.fit();
      });
      session.observer.observe(this.mount);
      terminal.onData((data) => this.#sendInput(session, data));
      terminal.onResize((size) => {
        const clamped = clampTerminalSize(size);
        if (
          current() &&
          clamped &&
          session.id !== undefined &&
          session.active &&
          !session.retiring
        ) {
          this.#sendResize(session, clamped);
        }
      });

      const initialSize = clampTerminalSize({
        cols: terminal.cols,
        rows: terminal.rows,
      }) ?? { cols: 80, rows: 20 };

      const deliver = (event) => {
        if (!current()) return;
        session.id ??= event.id;
        if (event.id !== session.id) return;
        if (event.type === 'ready') {
          this.status.textContent = 'Project shell';
          const measured = clampTerminalSize({
            cols: terminal.cols,
            rows: terminal.rows,
          });
          if (measured) this.#sendResize(session, measured);
          if (!session.closing && !this.pane.hidden) terminal.focus();
          this.onStateChange();
        } else if (event.type === 'output') {
          const bytes = Uint8Array.from(event.bytes);
          terminal.write(bytes, () => {
            const ack = () => {
              if (current() && session.active) {
                void this.host
                  .ack(event.id, event.sequence)
                  .catch(() => undefined);
              }
            };
            if (import.meta.env?.VITE_IRON_LEAN_E2E === '1' && this.#holdAck) {
              this.#heldAcks.push({ ack, bytes: bytes.length });
            } else {
              ack();
            }
          });
        } else if (event.type === 'cleanup') {
          session.retiring = true;
          this.status.textContent = event.reason;
          this.onStateChange();
        } else if (event.type === 'closed') {
          session.active = false;
          session.closing = false;
          session.retiring = false;
          session.unconfirmed = false;
          this.status.textContent = event.reason;
          if (session.discard) this.reset();
          else this.onStateChange();
        }
      };

      session.lastSentSize = initialSize;
      session.admission = this.host.start(
        projectId,
        initialSize,
        envPathExtensions,
        deliver,
      );
      const id = await session.admission;
      if (!current()) return;
      session.id ??= id;
      this.onStateChange();
    } catch (error) {
      if (!current()) return;
      this.reset();
      throw error;
    }
  }

  async stop(discard = false) {
    const session = this.#session;
    if (!session) return;
    if (!session.active && !session.unconfirmed && !session.retiring) {
      if (discard) this.reset();
      return;
    }
    if (session.closing) return;
    session.closing = true;
    session.discard ||= discard;
    try {
      const id = session.id ?? (await session.admission);
      if (id !== undefined && this.#session === session) {
        await this.host.stop(id);
      }
      if (this.#session === session && session.discard) {
        this.reset();
      }
    } catch (error) {
      if (this.#session === session) {
        session.closing = false;
        session.unconfirmed = true;
        this.status.textContent =
          error instanceof Error ? error.message : String(error);
        this.onStateChange();
      }
      throw error;
    }
  }

  reset() {
    const previous = this.#session;
    this.#session = undefined;
    this.#heldAcks.length = 0;
    previous?.observer?.disconnect();
    previous?.terminal?.dispose();
    this.mount.replaceChildren();
    this.status.textContent = '';
    if (previous) this.onHide();
    this.onStateChange();
  }

  #sendResize(session, size) {
    const last = session.lastSentSize;
    if (last && last.cols === size.cols && last.rows === size.rows) return;
    session.lastSentSize = size;
    void this.host.resize(session.id, size).catch(() => undefined);
  }

  #sendInput(session, data) {
    if (!session.active || session.closing || session.retiring) return;
    const size = this.#encoder.encode(data).length;
    if (size + session.pendingInput > MAX_INPUT_QUEUE_BYTES) {
      this.report('The terminal input queue is full.');
      return;
    }
    session.pendingInput += size;
    session.input = session.input
      .then(async () => {
        const id = session.id ?? (await session.admission);
        if (id === undefined) return;
        for (const chunk of splitTerminalInputChunks(data)) {
          if (
            this.#session !== session ||
            !session.active ||
            session.closing ||
            session.retiring
          )
            return;
          await this.host.input(id, chunk);
        }
      })
      .catch((error) => {
        if (this.#session === session && session.active) this.report(error);
      })
      .finally(() => {
        session.pendingInput -= size;
      });
  }

  // Debug-only test hooks used by native acceptance suites.
  acceptanceInput(value) {
    this.#session?.terminal?.input(value, true);
  }

  acceptanceHoldAck(hold) {
    this.#holdAck = Boolean(hold);
    if (!this.#holdAck) {
      for (const { ack } of this.#heldAcks.splice(0)) ack();
    }
  }

  acceptanceSnapshot() {
    const session = this.#session;
    if (!session?.terminal) return null;
    const buffer = session.terminal.buffer.active;
    const lines = [];
    for (let i = 0; i < buffer.length; i++) {
      lines.push(buffer.getLine(i)?.translateToString(true) ?? '');
    }
    while (lines.length && lines.at(-1) === '') lines.pop();
    return {
      id: session.id,
      active: session.active,
      unconfirmed: session.unconfirmed,
      cols: session.terminal.cols,
      rows: session.terminal.rows,
      background: session.terminal.options.theme?.background ?? '',
      text: lines.join('\n'),
      heldBytes: this.#heldAcks.reduce((sum, item) => sum + item.bytes, 0),
    };
  }
}
