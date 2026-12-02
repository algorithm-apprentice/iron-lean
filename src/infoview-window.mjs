import { renderInfoview } from '@leanprover/infoview';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { flushSync } from 'react-dom';
import rpc from 'vscode-jsonrpc/lib/browser/main.js';
import '../node_modules/@leanprover/infoview/dist/index.css';
import './style.css';
import { applyInfoviewTypography, applyRootAppearance } from './appearance.mjs';
import { createInfoviewBridge } from './infoview-bridge.mjs';
import { bindInfoviewContextMenu } from './infoview-context-menu.mjs';
import {
  afterInfoviewFrames,
  captureCommentInsertion,
} from './infoview-host.mjs';
import { focusLeanContext, renderLeanContextCard } from './lean-context.mjs';

const root = document.documentElement;
const pane = document.getElementById('lean-context');
const container = document.getElementById('infoview');
const empty = document.getElementById('infoview-window-empty');
const appWindow = getCurrentWindow();
const epoch = Number(new URL(location.href).searchParams.get('epoch'));

let presentation = {};
let infoview;
let contextMenu;
const comment = captureCommentInsertion();

applyRootAppearance(root, matchMedia('(prefers-color-scheme: dark)').matches);

function updatePresentation(next) {
  const previous = presentation;
  presentation = next;
  if (previous.revision !== next.revision || !next.interactive)
    contextMenu.dismiss();
  if (previous.dark !== next.dark) applyRootAppearance(root, next.dark);
  if (JSON.stringify(previous.typography) !== JSON.stringify(next.typography)) {
    applyInfoviewTypography(root, next.typography);
  }
  container.hidden = !next.showProof;
  document.body.inert = next.blocked;
  empty.hidden = next.showProof || Boolean(next.card);
  empty.textContent = next.empty;
  if (JSON.stringify(previous.card) !== JSON.stringify(next.card)) {
    renderLeanContextCard(pane, next.card, () => {
      void userAction(
        'leanContext',
        next.card.action.id,
        presentation.revision,
      );
    });
  }
}

const send = (packet) => invoke('infoview_bridge_message', { epoch, packet });
const bridge = createInfoviewBridge(send, {
  initialize: ([location]) => infoview.initialize(location),
  changedCursorLocation: ([location]) =>
    infoview.changedCursorLocation(location),
  serverStopped: ([reason]) => flushSync(() => infoview.serverStopped(reason)),
  serverRestarted: ([result]) =>
    flushSync(() => infoview.serverRestarted(result)),
  changedInfoviewConfig: ([config]) => infoview.changedInfoviewConfig(config),
  gotServerNotification: (args) => infoview.gotServerNotification(...args),
  sentClientNotification: ([method, params]) =>
    method === 'textDocument/didClose'
      ? flushSync(() => infoview.sentClientNotification(method, params))
      : infoview.sentClientNotification(method, params),
  requestedAction: ([action]) => infoview.requestedAction(action),
  copyToComment: () =>
    comment.dispatch(() => infoview.requestedAction({ kind: 'copyToComment' })),
  presentation: ([next]) => updatePresentation(next),
  focusSetup: () => {
    if (!pane.hidden && !presentation.blocked) focusLeanContext(pane);
  },
  editFrames: (_args, signal) => afterInfoviewFrames(signal),
});

async function reportError(error) {
  await bridge
    .call('reportError', [error?.message ?? String(error)])
    .catch(() => {});
}

async function userAction(method, ...args) {
  try {
    await bridge.call(method, args);
  } catch (error) {
    await reportError(error);
  }
}

function copy(text) {
  if (
    import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
    window.ironLeanInfoviewTest.clipboardWrite
  ) {
    return window.ironLeanInfoviewTest.clipboardWrite(text);
  }
  return navigator.clipboard.writeText(text);
}

const ready = Promise.withResolvers();
const initialNotifications = new Set([
  'textDocument/publishDiagnostics',
  '$/lean/fileProgress',
]);
const editorApi = {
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
    ) {
      throw new rpc.ResponseError(-32801, 'The proof position changed.');
    }
    return result;
  },
  sendClientNotification: (...args) =>
    userAction('sendClientNotification', ...args),
  async subscribeServerNotifications(method) {
    await bridge.call('subscribeServerNotifications', [method]);
    initialNotifications.delete(method);
    if (initialNotifications.size === 0) ready.resolve();
  },
  unsubscribeServerNotifications: (method) =>
    userAction('unsubscribeServerNotifications', method),
  subscribeClientNotifications: (method) =>
    bridge.call('subscribeClientNotifications', [method]),
  unsubscribeClientNotifications: (method) =>
    userAction('unsubscribeClientNotifications', method),
  createRpcSession: (uri) => bridge.call('createRpcSession', [uri]),
  closeRpcSession: (id) => userAction('closeRpcSession', id),
  showDocument: (document) =>
    userAction('showDocument', document, presentation.revision),
  restartFile: (uri) => userAction('restartFile', uri, presentation.revision),
  saveConfig: (config) =>
    userAction('saveConfig', config, presentation.revision),
  readPersistentState: (...args) => bridge.call('readPersistentState', args),
  savePersistentState: (...args) => bridge.call('savePersistentState', args),
  deletePersistentState: (...args) =>
    bridge.call('deletePersistentState', args),
  async copyToClipboard(text) {
    if (presentation.blocked) return;
    try {
      await copy(text);
    } catch (error) {
      await reportError(error);
    }
  },
  insertText: comment.insertText,
  async applyEdit() {
    throw new Error('InfoView is read-only.');
  },
};

await appWindow.listen('infoview-to-detached', ({ payload }) => {
  if (payload.epoch === epoch) bridge.receive(payload.packet);
});
flushSync(() => {
  infoview = renderInfoview(editorApi, container);
});
contextMenu = bindInfoviewContextMenu(
  document.getElementById('infoview-context-menu'),
  {
    container,
    captureLease() {
      const revision = presentation.revision;
      if (!presentation.interactive) return undefined;
      return {
        current: () =>
          presentation.interactive && presentation.revision === revision,
      };
    },
    copy,
    dispatch: (action) => infoview.clickedContextMenu(action),
    reportError: (error) => {
      void reportError(error);
    },
    focusFallback: () => container.focus(),
  },
);
window.addEventListener('keydown', (event) => {
  if (
    event.key === 'w' &&
    event.metaKey &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.shiftKey
  ) {
    event.preventDefault();
    void userAction('requestClose');
  }
});
if (import.meta.env.VITE_IRON_LEAN_E2E === '1') {
  window.ironLeanInfoviewTest = { invoke, call: bridge.call };
}
await ready.promise;
await send({ kind: 'ready' });
