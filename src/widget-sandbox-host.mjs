import { createInfoviewBridge } from './infoview-bridge.mjs';
import {
  bridgedInfoviewSink,
  infoviewServerNotifications,
} from './infoview-host.mjs';

let nextEpoch = 0;

const sandboxEditorRequests = [
  'sendClientRequest',
  'sendClientNotification',
  'createRpcSession',
  'closeRpcSession',
  'readPersistentState',
  'savePersistentState',
  'deletePersistentState',
  'saveConfig',
  'showDocument',
  'restartFile',
  'copyToClipboard',
  'insertText',
  'applyEdit',
  'requestClose',
  'reportError',
];

export function openWidgetSandbox(container, handler, onFailure) {
  const epoch = ++nextEpoch;
  const frame = document.createElement('iframe');
  frame.id = 'infoview-sandbox';
  frame.title = 'Lean InfoView (isolated ProofWidgets)';
  frame.sandbox.add('allow-scripts');
  frame.referrerPolicy = 'no-referrer';
  frame.hidden = true;

  const ready = Promise.withResolvers();
  let state = 'booting';
  let port;
  let bridge;
  let sink;
  const timeout = setTimeout(
    () => fail(new Error('ProofWidgets did not start.')),
    5_000,
  );

  function close(reason = new Error('The isolated InfoView has closed.')) {
    if (state === 'closed') return;
    state = 'closed';
    clearTimeout(timeout);
    window.removeEventListener('message', connect);
    bridge?.retire();
    port?.close();
    frame.remove();
    ready.reject(reason);
  }

  function fail(error) {
    if (state === 'closed') return;
    const active = state === 'ready';
    close(error);
    if (active) onFailure(error);
  }

  function connect(event) {
    if (
      state !== 'booting' ||
      event.source !== frame.contentWindow ||
      event.origin !== 'null' ||
      event.data?.kind !== 'iron-lean-widget-boot' ||
      event.data.epoch !== epoch ||
      frame.contentDocument !== null
    )
      return;
    state = 'connecting';
    window.removeEventListener('message', connect);
    const channel = new MessageChannel();
    port = channel.port1;
    bridge = createInfoviewBridge(
      (packet) => port.postMessage(packet),
      Object.fromEntries(
        sandboxEditorRequests.map((method) => [
          method,
          (args, signal) => {
            if (state !== 'ready')
              throw new Error('The isolated InfoView is not ready.');
            return handler(method, args, signal);
          },
        ]),
      ),
      { onFailure: fail, requireCallId: true },
    );
    port.onmessageerror = () =>
      fail(new Error('The isolated InfoView sent an invalid message.'));
    port.onmessage = ({ data }) => {
      if (state === 'connecting' && data?.kind === 'ready') {
        clearTimeout(timeout);
        state = 'ready';
        sink = bridgedInfoviewSink(bridge, {
          server: {
            has: (method) => infoviewServerNotifications.includes(method),
          },
          client: {
            has: (method) =>
              ['textDocument/didChange', 'textDocument/didClose'].includes(
                method,
              ),
          },
        });
        ready.resolve(sink);
      } else if (state === 'ready') bridge.receive(data);
    };
    try {
      frame.contentWindow.postMessage(
        { kind: 'iron-lean-widget-connect', epoch },
        '*',
        [channel.port2],
      );
    } catch (error) {
      channel.port2.close();
      fail(error);
    }
  }

  window.addEventListener('message', connect);
  frame.src = `iron-lean-widget://localhost/infoview.html?epoch=${epoch}`;
  container.append(frame);
  return {
    frame,
    ready: ready.promise,
    get sink() {
      return state === 'ready' ? sink : undefined;
    },
    close,
    notify: (...args) => bridge?.notify(...args),
    call(method, args, signal) {
      if (state !== 'ready')
        throw new Error('The isolated InfoView is not ready.');
      return bridge.call(method, args, signal);
    },
  };
}
