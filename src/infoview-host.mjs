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
  let remote;
  let finishing;
  let frameOwner = new AbortController();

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
    candidate.bridge.retire();
    changeRenderer();
    change('reattaching', false);
    finishing = (async () => {
      const close = alreadyClosed ? undefined : closeWindow(candidate);
      try {
        await host.replay(docked);
      } catch (error) {
        host.report(error);
      }
      await close;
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
      return mode === 'detaching' || mode === 'reattaching';
    },
    get visible() {
      return visible;
    },
    get detached() {
      return mode === 'detached';
    },
    get sink() {
      return mode === 'detached' ? remote.sink : docked;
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
      candidate.sink = createInfoviewSink(
        Object.fromEntries(
          rendererEvents.map((method) => [
            method,
            (...args) => {
              // Renderer delivery must not enter the Lean synchronization or stop deadline.
              void bridge.notify(method, ...args);
            },
          ]),
        ),
        subscriptions,
      );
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
        host.suspendDocked(docked);
        changeRenderer();
        await change('detached', false, () => host.replay(candidate.sink));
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
    call(method, args, timeout) {
      return remote?.bridge.call(method, args, AbortSignal.timeout(timeout));
    },
  };
}
