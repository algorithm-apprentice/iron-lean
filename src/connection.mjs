import { Channel, invoke } from '@tauri-apps/api/core';
import rpc from 'vscode-jsonrpc/lib/browser/main.js';
import { createLspTracer } from './lsp-trace.mjs';
import { messageScheduler } from './message-scheduler.mjs';

const {
  AbstractMessageReader,
  AbstractMessageWriter,
  CancellationTokenSource,
  createMessageConnection,
  RAL,
} = rpc;

const browserRuntime = RAL();
// WebKit can throttle zero-delay timers between queued protocol messages.
// Keep deadlines and intervals on the browser runtime's original timers.
RAL.install({
  ...browserRuntime,
  timer: { ...browserRuntime.timer, setImmediate: messageScheduler() },
});

// Reuse the same decoded-message bridge as Iron Go; vscode-jsonrpc owns the protocol.
class IpcReader extends AbstractMessageReader {
  listen(callback) {
    this.callback = callback;
    return {
      dispose: () => {
        this.callback = undefined;
      },
    };
  }

  receive(message) {
    this.callback?.(message);
  }
}

class IpcWriter extends AbstractMessageWriter {
  #previous = Promise.resolve();

  constructor(session, reader, trace) {
    super();
    this.session = session;
    this.trace = trace;
    if (import.meta.env.VITE_IRON_LEAN_E2E === '1') this.testReader = reader;
  }

  write(message) {
    if (
      import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
      message.method === '$/ironLeanTest/queueBurst'
    ) {
      for (let index = 0; index < message.params.count; index++) {
        this.testReader.receive({
          jsonrpc: '2.0',
          method: '$/ironLeanTest/sequence',
          params: { index },
        });
      }
      this.testReader.receive({
        jsonrpc: '2.0',
        id: message.id,
        result: { ok: true },
      });
      return Promise.resolve();
    }
    if (this.trace?.isActive()) {
      const line = this.trace.format('send', message);
      if (line) this.trace.write(line);
    }
    if (
      import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
      message.method === 'textDocument/foldingRange' &&
      window.ironLeanTest.foldingWire
    ) {
      window.ironLeanTest.foldingWire.push({
        time: performance.now(),
        sent: message,
      });
    }
    if (
      import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
      message.method === 'initialize' &&
      window.ironLeanTest.stallInitialize
    ) {
      return Promise.resolve();
    }
    if (
      import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
      message.method === 'shutdown' &&
      window.ironLeanTest.stallShutdown
    ) {
      return Promise.resolve();
    }
    if (
      import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
      message.method === 'textDocument/definition'
    ) {
      window.ironLeanTest.definitionPosition = message.params.position;
    }
    const send = () => invoke('send_lean', { session: this.session, message });
    const sent = this.#previous.then(() =>
      import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
      window.ironLeanTest.sendLeanMessage
        ? window.ironLeanTest.sendLeanMessage(message, send)
        : send(),
    );
    this.#previous = sent.catch((error) =>
      this.fireError(error, message, undefined),
    );
    return sent;
  }

  end() {
    /* The host owns the child process. */
  }
}

export function leanConnection(session, onStatus, traceOptions) {
  const reader = new IpcReader();
  const tracer = traceOptions ? createLspTracer() : undefined;
  const trace = traceOptions
    ? {
        isActive: traceOptions.isActive,
        write: traceOptions.write,
        format: (direction, message) =>
          tracer.format(
            direction,
            message,
            traceOptions.level(),
            traceOptions.filter?.(),
          ),
      }
    : undefined;
  const connection = createMessageConnection(
    reader,
    new IpcWriter(session, reader, trace),
  );
  const events = new Channel((event) => {
    if (event.kind === 'message') {
      if (trace?.isActive()) {
        const line = trace.format('receive', event.message);
        if (line) trace.write(line);
      }
      if (
        import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
        event.message.id !== undefined &&
        window.ironLeanTest.foldingWire?.some(
          ({ sent }) => sent?.id === event.message.id,
        )
      ) {
        window.ironLeanTest.foldingWire.push({
          time: performance.now(),
          received: event.message,
        });
      }
      reader.receive(event.message);
    } else onStatus(event);
  });
  if (import.meta.env.VITE_IRON_LEAN_E2E === '1' && trace) {
    window.ironLeanTest.probeLastConnectionTrace = () => {
      if (!trace.isActive()) return false;
      const line = trace.format('receive', {
        jsonrpc: '2.0',
        method: '$/lean/retiredTraceProbe',
        params: {},
      });
      if (line) trace.write(line);
      return Boolean(line);
    };
  }
  return { connection, events };
}

export async function request(connection, method, params, signal) {
  if (!signal) return connection.sendRequest(method, params);
  signal.throwIfAborted();
  const cancellation = new CancellationTokenSource();
  const { promise: aborted, reject } = Promise.withResolvers();
  const cancel = () => {
    cancellation.cancel();
    reject(signal.reason);
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    return await Promise.race([
      connection.sendRequest(method, params, cancellation.token),
      aborted,
    ]);
  } finally {
    signal.removeEventListener('abort', cancel);
    cancellation.dispose();
  }
}

export async function awaitWithCancellation(pending, signal) {
  signal.throwIfAborted();
  const { promise: aborted, reject } = Promise.withResolvers();
  const cancel = () => reject(signal.reason);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    return await Promise.race([pending, aborted]);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
