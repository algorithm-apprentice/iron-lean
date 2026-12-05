import { renderInfoview } from '@leanprover/infoview';
import { flushSync } from 'react-dom';
import rpc from 'vscode-jsonrpc/lib/browser/main.js';
import { applyInfoviewTypography, applyRootAppearance } from './appearance.mjs';
import { createInfoviewBridge } from './infoview-bridge.mjs';
import { bindInfoviewContextMenu } from './infoview-context-menu.mjs';
import {
  afterInfoviewFrames,
  captureCommentInsertion,
  infoviewServerNotifications,
} from './infoview-host.mjs';

function receivePort() {
  const epoch = Number(new URL(location.href).searchParams.get('epoch'));
  return new Promise((resolve) => {
    function connect(event) {
      const [port] = event.ports;
      if (
        event.source !== window.parent ||
        event.data?.kind !== 'iron-lean-widget-connect' ||
        event.data.epoch !== epoch ||
        event.ports.length !== 1 ||
        !(port instanceof MessagePort)
      )
        return;
      window.removeEventListener('message', connect);
      resolve(port);
    }
    window.addEventListener('message', connect);
    window.parent.postMessage({ kind: 'iron-lean-widget-boot', epoch }, '*');
  });
}

function mount(port) {
  const root = document.documentElement;
  const container = document.getElementById('infoview');
  const comment = captureCommentInsertion();
  const initialNotifications = new Set(infoviewServerNotifications);
  let presentation = {};
  let infoview;
  let menu;

  const bridge = createInfoviewBridge((packet) => port.postMessage(packet), {
    initialize: ([location]) => infoview.initialize(location),
    changedCursorLocation: ([location]) =>
      infoview.changedCursorLocation(location),
    serverStopped: ([reason]) =>
      flushSync(() => infoview.serverStopped(reason)),
    serverRestarted: ([result]) =>
      flushSync(() => infoview.serverRestarted(result)),
    changedInfoviewConfig: ([config]) => infoview.changedInfoviewConfig(config),
    gotServerNotification: (args) => infoview.gotServerNotification(...args),
    sentClientNotification: (args) => infoview.sentClientNotification(...args),
    requestedAction: ([action]) => infoview.requestedAction(action),
    copyToComment: () =>
      comment.dispatch(() =>
        infoview.requestedAction({ kind: 'copyToComment' }),
      ),
    editFrames: (_args, signal) =>
      document.hidden ? undefined : afterInfoviewFrames(signal),
    presentation([next]) {
      if (next.revision !== presentation.revision || !next.interactive)
        menu.dismiss();
      if (next.dark !== presentation.dark) applyRootAppearance(root, next.dark);
      if (next.typography) applyInfoviewTypography(root, next.typography);
      document.body.inert = next.blocked;
      presentation = next;
    },
    ...(import.meta.env.VITE_IRON_LEAN_E2E === '1'
      ? {
          testScript: ([source, args]) => new Function(source)(...args),
        }
      : {}),
  });
  port.onmessage = ({ data }) => bridge.receive(data);
  const report = (error) => {
    void bridge
      .call('reportError', [String(error?.message ?? error).slice(0, 4_000)])
      .catch(() => {});
  };
  const action = (method, ...args) => {
    const result = bridge.call(method, [presentation.revision, ...args]);
    void result.catch(report);
    return result;
  };
  const channelMethods = [
    'sendClientNotification',
    'createRpcSession',
    'closeRpcSession',
    'readPersistentState',
    'savePersistentState',
    'deletePersistentState',
  ];
  const editorApi = {
    ...Object.fromEntries(
      channelMethods.map((method) => [
        method,
        (...args) => bridge.call(method, args),
      ]),
    ),
    async sendClientRequest(uri, method, params, options) {
      const revision = presentation.revision;
      const result = await bridge.call(
        'sendClientRequest',
        [uri, method, params],
        options?.abortSignal,
      );
      if (
        params?.method === 'Lean.Widget.getGoToLocation' &&
        revision !== presentation.revision
      )
        throw new rpc.ResponseError(-32801, 'The proof position changed.');
      return result;
    },
    async subscribeServerNotifications(method) {
      if (
        initialNotifications.delete(method) &&
        initialNotifications.size === 0
      )
        port.postMessage({ kind: 'ready' });
    },
    unsubscribeServerNotifications: async () => {},
    subscribeClientNotifications: async () => {},
    unsubscribeClientNotifications: async () => {},
    saveConfig: (...args) => action('saveConfig', ...args),
    showDocument: (...args) => action('showDocument', ...args),
    restartFile: (...args) => action('restartFile', ...args),
    copyToClipboard: (...args) => action('copyToClipboard', ...args),
    applyEdit: (...args) => action('applyEdit', ...args),
    insertText: (...args) =>
      comment.capturing
        ? comment.insertText(...args)
        : action('insertText', ...args),
  };
  applyRootAppearance(root, matchMedia('(prefers-color-scheme: dark)').matches);
  flushSync(() => {
    infoview = renderInfoview(editorApi, container);
  });
  menu = bindInfoviewContextMenu(
    document.getElementById('infoview-context-menu'),
    {
      container,
      captureLease() {
        const { revision, interactive } = presentation;
        if (interactive)
          return {
            current: () =>
              presentation.interactive && presentation.revision === revision,
          };
      },
      dispatch: (request) => infoview.clickedContextMenu(request),
      copy: editorApi.copyToClipboard,
      reportError: report,
      focusFallback: () => container.focus(),
    },
  );
  window.addEventListener('keydown', (event) => {
    if (
      presentation.detached &&
      event.isTrusted &&
      event.metaKey &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      event.key === 'w'
    ) {
      event.preventDefault();
      void action('requestClose').catch(() => {});
    }
  });
}

// Even if opened at top level, the packaged document never acquires a port.
if (
  window.parent !== window &&
  window.origin === 'null' &&
  !window.__TAURI_INTERNALS__ &&
  !window.ipc
)
  void receivePort().then(mount);
