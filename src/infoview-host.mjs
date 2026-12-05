import {
  createInfoviewSubscriptions,
  resetPanelDocument,
} from './infoview-adapter.mjs';
import { createInfoviewBridge } from './infoview-bridge.mjs';

const rendererEvents = [
  'initialize',
  'changedCursorLocation',
  'serverStopped',
  'serverRestarted',
  'changedInfoviewConfig',
  'gotServerNotification',
  'sentClientNotification',
  'requestedAction',
];

export const infoviewServerNotifications = [
  'textDocument/publishDiagnostics',
  '$/lean/fileProgress',
];
export const infoviewClientNotifications = [
  'textDocument/didChange',
  'textDocument/didClose',
];

export const idleInfoview = bridgedInfoviewSink(
  { notify() {} },
  createInfoviewSubscriptions(),
);

export function bridgedInfoviewSink(bridge, subscriptions) {
  return createInfoviewSink(
    Object.fromEntries(
      rendererEvents.map((method) => [
        method,
        (...args) => {
          void bridge.notify(method, ...args);
        },
      ]),
    ),
    subscriptions,
  );
}

export function createInfoviewSink(api, { server, client }) {
  let initialized = false;
  return {
    api,
    server,
    client,
    get initialized() {
      return initialized;
    },
    cursor(location) {
      if (!initialized && location) {
        initialized = true;
        return api.initialize(location);
      }
      return api.changedCursorLocation(location);
    },
  };
}

export function replayInfoview(
  sink,
  { initialized, stopped, config, documents, location },
) {
  const { api } = sink;
  const replay = [api.serverStopped(initialized ? undefined : stopped)];
  if (initialized) replay.push(api.serverRestarted(initialized));
  replay.push(api.changedInfoviewConfig(config));
  for (const { uri, version, diagnostics, progress } of documents) {
    replay.push(
      api.gotServerNotification('textDocument/publishDiagnostics', {
        uri,
        version,
        diagnostics,
      }),
      api.gotServerNotification('$/lean/fileProgress', {
        textDocument: { uri, version },
        processing: progress,
      }),
    );
  }
  replay.push(sink.cursor(location));
  return Promise.all(replay);
}

export function suspendInfoview(sink, documents) {
  const { api } = sink;
  void api.serverStopped({ message: 'InfoView is detached', reason: '' });
  void sink.cursor(undefined);
  for (const { uri, version } of documents)
    void resetPanelDocument(api, uri, version);
}

export function afterInfoviewFrames(signal) {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(finish);
    });
    function finish() {
      cancelAnimationFrame(frame);
      signal.removeEventListener('abort', finish);
      resolve();
    }
    signal.addEventListener('abort', finish, { once: true });
  });
}

export function captureCommentInsertion() {
  let reservation;
  return {
    get capturing() {
      return reservation !== undefined;
    },
    async dispatch(action) {
      const pending = {};
      reservation = pending;
      let dispatched;
      try {
        dispatched = action();
      } finally {
        reservation = undefined;
      }
      await dispatched;
      return pending.repeated ? undefined : pending.insertion;
    },
    async insertText(text, kind, position) {
      if (!reservation) return;
      if (reservation.insertion) reservation.repeated = true;
      else reservation.insertion = { text, kind, position };
    },
  };
}

export function createInfoviewHost(docked, host) {
  let mode = 'docked-visible';
  let visible = true;
  let epoch = 0;
  let nextActivation = 0;
  let remote;
  let finishing;
  let frameOwner = new AbortController();
  const dockedSink = () => host.dockedSink?.(mode) ?? docked;

  function changeRenderer() {
    frameOwner.abort();
    frameOwner = new AbortController();
    host.reset();
  }

  function change(next, dockedVisible, replay) {
    mode = next;
    visible = dockedVisible;
    const result = replay?.();
    host.changed();
    return result;
  }

  function showDocked(show) {
    change(show ? 'docked-visible' : 'docked-hidden', show);
  }

  async function closeWindow(candidate) {
    try {
      await host.close(candidate.epoch);
    } catch (error) {
      host.report(error);
    }
  }

  async function activateRemote(candidate) {
    if (!host.activateRemote) return host.replay(candidate.sink);
    candidate.activation?.abort();
    const activation = new AbortController();
    candidate.activation = activation;
    candidate.activating = true;
    candidate.sink = idleInfoview;
    host.changed();
    const signal = AbortSignal.any([
      activation.signal,
      AbortSignal.timeout(7_000),
    ]);
    try {
      await host.activateRemote(candidate.bridge, ++nextActivation, signal);
      if (remote !== candidate || candidate.activation !== activation) return;
      candidate.sink = bridgedInfoviewSink(candidate.bridge, {
        server: {
          has: (method) => infoviewServerNotifications.includes(method),
        },
        client: {
          has: (method) => infoviewClientNotifications.includes(method),
        },
      });
      candidate.activating = false;
      host.changed();
      await host.replay(candidate.sink);
    } catch (error) {
      if (remote !== candidate || candidate.activation !== activation) return;
      host.report(error);
      await attach(false);
    }
  }

  function cancelOpening(alreadyClosed = false) {
    if (mode !== 'detaching') return;
    const candidate = remote;
    remote = undefined;
    candidate.abort.abort();
    candidate.bridge.retire();
    if (!alreadyClosed) void closeWindow(candidate);
    showDocked(visible);
  }

  function attach(show, { alreadyClosed = false, focus = true } = {}) {
    if (mode === 'reattaching') return finishing;
    if (mode !== 'detached') return;
    const candidate = remote;
    remote = undefined;
    candidate.activation?.abort();
    candidate.bridge.retire();
    changeRenderer();
    change('reattaching', false);
    finishing = (async () => {
      const close = alreadyClosed ? undefined : closeWindow(candidate);
      await close;
      try {
        const sink = dockedSink();
        if (sink !== idleInfoview) await host.replay(sink);
      } catch (error) {
        host.report(error);
      }
      showDocked(show);
      if (focus) await host.focusDocked?.(show);
    })().catch(host.report);
    return finishing;
  }

  return {
    get mode() {
      return mode;
    },
    get pending() {
      return (
        mode === 'detaching' ||
        mode === 'reattaching' ||
        Boolean(remote?.activating)
      );
    },
    get visible() {
      return visible;
    },
    get detached() {
      return mode === 'detached';
    },
    get sink() {
      return mode === 'detached' ? remote.sink : dockedSink();
    },
    get frameSignal() {
      return frameOwner.signal;
    },
    setVisible(show) {
      if (mode === 'docked-visible' || mode === 'docked-hidden')
        showDocked(show);
    },
    abortDetach: () => cancelOpening(),
    attach,
    async detach() {
      if (mode !== 'docked-visible' && mode !== 'docked-hidden') return;
      const candidate = {
        epoch: ++epoch,
        ready: Promise.withResolvers(),
        abort: new AbortController(),
      };
      const isActive = () => remote === candidate && mode === 'detached';
      const subscriptions = createInfoviewSubscriptions();
      const bridge = createInfoviewBridge(
        (packet) => host.send(candidate.epoch, packet),
        host.handlers?.(subscriptions, isActive),
        {
          sendTimeout: host.sendTimeout ?? 2_000,
          onFailure(error) {
            if (remote !== candidate) return;
            if (mode === 'detaching') candidate.abort.abort(error);
            else if (isActive()) void attach(false);
          },
        },
      );
      candidate.bridge = bridge;
      // Renderer delivery must not enter the Lean synchronization or stop deadline.
      candidate.sink = bridgedInfoviewSink(bridge, subscriptions);
      remote = candidate;
      const priorVisibility = visible;
      change('detaching', visible);
      const deadline = AbortSignal.any([
        candidate.abort.signal,
        AbortSignal.timeout(host.openTimeout ?? 5_000),
      ]);
      const cancellation = Promise.withResolvers();
      const cancelled = () => cancellation.reject(deadline.reason);
      deadline.addEventListener('abort', cancelled, { once: true });
      try {
        await Promise.race([
          Promise.all([host.open(candidate.epoch), candidate.ready.promise]),
          cancellation.promise,
        ]);
        if (remote !== candidate) return;
        host.suspendDocked(dockedSink());
        changeRenderer();
        if (host.activateRemote) {
          mode = 'detached';
          visible = false;
          await activateRemote(candidate);
        } else {
          await change('detached', false, () => host.replay(candidate.sink));
        }
        if (isActive()) await host.focus(candidate.epoch);
      } catch (error) {
        if (remote !== candidate) return;
        if (mode === 'detaching') cancelOpening();
        else await attach(priorVisibility);
        host.report(error);
      } finally {
        deadline.removeEventListener('abort', cancelled);
      }
    },
    receive(fromEpoch, packet) {
      if (!remote || fromEpoch !== remote.epoch) return;
      if (packet?.kind === 'ready') remote.ready.resolve();
      else if (packet?.kind === 'call' && packet.id === undefined) return;
      else remote.bridge.receive(packet);
    },
    closed(closedEpoch) {
      if (!remote || closedEpoch !== remote.epoch) return;
      if (mode === 'detaching') cancelOpening(true);
      else return attach(false, { alreadyClosed: true });
    },
    // Capture the epoch before any asynchronous delivery.
    focus() {
      return host.focus(remote.epoch);
    },
    notify(method, ...args) {
      return remote?.bridge.notify(method, ...args);
    },
    refreshRemote() {
      if (mode !== 'detached') return;
      changeRenderer();
      return activateRemote(remote);
    },
    call(method, args, timeout) {
      return remote?.bridge.call(method, args, AbortSignal.timeout(timeout));
    },
  };
}
