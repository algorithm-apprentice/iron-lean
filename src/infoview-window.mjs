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
  infoviewServerNotifications,
} from './infoview-host.mjs';
import { focusLeanContext, renderLeanContextCard } from './lean-context.mjs';
import { openWidgetSandbox } from './widget-sandbox-host.mjs';

const root = document.documentElement;
const pane = document.getElementById('lean-context');
const container = document.getElementById('infoview');
const empty = document.getElementById('infoview-window-empty');
const appWindow = getCurrentWindow();
const epoch = Number(new URL(location.href).searchParams.get('epoch'));

let presentation = {};
let infoview;
let contextMenu;
let sandbox;
let activation = 0;
let initialized = false;
let directActive = false;
const comment = captureCommentInsertion();

applyRootAppearance(root, matchMedia('(prefers-color-scheme: dark)').matches);

function updatePresentation(next) {
  const previous = presentation;
  presentation = next;
  if (previous.revision !== next.revision || !next.interactive)
    contextMenu?.dismiss();
  if (previous.dark !== next.dark) applyRootAppearance(root, next.dark);
  if (JSON.stringify(previous.typography) !== JSON.stringify(next.typography)) {
    applyInfoviewTypography(root, next.typography);
  }
  container.hidden = !next.showProof || !directActive;
  if (sandbox) {
    sandbox.frame.hidden = !next.showProof || !sandbox.sink;
    if (sandbox.sink) void sandbox.notify('presentation', next);
  }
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

function render(method, args) {
  const [location] = args;
  if (sandbox?.sink) {
    return method === 'initialize'
      ? sandbox.sink.cursor(location)
      : sandbox.sink.api[method](...args);
  }
  if (!directActive) return;
  if (method === 'initialize') {
    if (initialized) return infoview.changedCursorLocation(location);
    initialized = true;
  }
  if (
    method === 'serverStopped' ||
    method === 'serverRestarted' ||
    (method === 'sentClientNotification' &&
      location === 'textDocument/didClose')
  )
    return flushSync(() => infoview[method](...args));
  return infoview[method](...args);
}

const send = (packet) => invoke('infoview_bridge_message', { epoch, packet });
const bridge = createInfoviewBridge(send, {
  ...Object.fromEntries(
    [
      'initialize',
      'changedCursorLocation',
      'serverStopped',
      'serverRestarted',
      'changedInfoviewConfig',
      'gotServerNotification',
      'sentClientNotification',
      'requestedAction',
    ].map((method) => [method, (args) => render(method, args)]),
  ),
  activate,
  copyToComment: (_args, signal) =>
    sandbox?.sink
      ? sandbox.call('copyToComment', [], signal)
      : directActive
        ? comment.dispatch(() =>
            infoview.requestedAction({ kind: 'copyToComment' }),
          )
        : undefined,
  presentation: ([next]) => updatePresentation(next),
  focusSetup: () => {
    if (!pane.hidden && !presentation.blocked) focusLeanContext(pane);
  },
  editFrames: (_args, signal) =>
    sandbox
      ? sandbox.sink &&
        !sandbox.frame.hidden &&
        sandbox.call('editFrames', [], signal)
      : directActive && afterInfoviewFrames(signal),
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
const initialNotifications = new Set(infoviewServerNotifications);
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
    initialNotifications.delete(method);
    if (initialNotifications.size === 0) ready.resolve();
  },
  unsubscribeServerNotifications: async () => {},
  subscribeClientNotifications: async () => {},
  unsubscribeClientNotifications: async () => {},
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

async function activate([id, widgets], signal) {
  if (id <= activation)
    throw new Error('The InfoView activation has been retired.');
  activation = id;
  sandbox?.close();
  sandbox = undefined;
  if (directActive) {
    directActive = false;
    contextMenu.dismiss();
    flushSync(() =>
      infoview.serverStopped({
        message: 'InfoView is changing renderers',
        reason: '',
      }),
    );
    void infoview.changedCursorLocation(undefined);
  }
  updatePresentation(presentation);
  if (widgets) {
    const candidate = openWidgetSandbox(
      pane,
      (method, args, cancellation) =>
        bridge.call('widgetAction', [id, method, args], cancellation),
      (error) => void userAction('widgetFailed', id, error.message),
    );
    sandbox = candidate;
    const cancel = () => candidate.close();
    signal.addEventListener('abort', cancel, { once: true });
    try {
      await candidate.ready;
      signal.throwIfAborted();
      if (sandbox !== candidate)
        throw new Error('The InfoView activation has been retired.');
      updatePresentation(presentation);
      return true;
    } catch (error) {
      if (sandbox !== candidate) throw error;
      sandbox = undefined;
      signal.throwIfAborted();
      void reportError(error);
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }
  if (!infoview) {
    flushSync(() => {
      infoview = renderInfoview(editorApi, container);
    });
    contextMenu = bindInfoviewContextMenu(
      document.getElementById('infoview-context-menu'),
      {
        container,
        captureLease() {
          const revision = presentation.revision;
          if (!directActive || !presentation.interactive) return undefined;
          return {
            current: () =>
              directActive &&
              presentation.interactive &&
              presentation.revision === revision,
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
  }
  await ready.promise;
  signal.throwIfAborted();
  if (id !== activation)
    throw new Error('The InfoView activation has been retired.');
  directActive = true;
  updatePresentation(presentation);
  return false;
}

await appWindow.listen('infoview-to-detached', ({ payload }) => {
  if (payload.epoch === epoch) bridge.receive(payload.packet);
});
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
  window.ironLeanInfoviewTest = {
    invoke,
    call: bridge.call,
    widgetScript: (source, ...args) =>
      sandbox?.sink &&
      sandbox.call('testScript', [source, args], AbortSignal.timeout(2_000)),
  };
}
await send({ kind: 'ready' });
