import rpc from 'vscode-jsonrpc/lib/browser/main.js';

const { ErrorCodes, ResponseError } = rpc;
const CONTENT_MODIFIED = -32801;
const RPC_NEEDS_RECONNECT = -32900;
const goalMethods = new Set([
  'Lean.Widget.getInteractiveGoals',
  'Lean.Widget.getInteractiveTermGoal',
]);
const rpcMethods = new Set([
  ...goalMethods,
  'Lean.Widget.getWidgets',
  'Lean.Widget.getInteractiveDiagnostics',
  'Lean.Widget.getGoToLocation',
  'Lean.Widget.highlightMatches',
  'Lean.Widget.InteractiveDiagnostics.infoToInteractive',
  'Lean.Widget.InteractiveDiagnostics.msgToInteractive',
  'Lean.Widget.lazyTraceChildrenToInteractive',
]);

function subscriptions() {
  const counts = new Map();
  return {
    has: (method) => counts.has(method),
    subscribe: async (method) =>
      counts.set(method, (counts.get(method) ?? 0) + 1),
    unsubscribe: async (method) => {
      const count = counts.get(method) ?? 0;
      if (count <= 1) counts.delete(method);
      else counts.set(method, count - 1);
    },
  };
}

export function createInfoviewSubscriptions() {
  return { server: subscriptions(), client: subscriptions() };
}

export async function clearPanelDocument(panel, uri, version, processing = []) {
  await Promise.all([
    panel.gotServerNotification('textDocument/publishDiagnostics', {
      uri,
      version,
      diagnostics: [],
    }),
    panel.gotServerNotification('$/lean/fileProgress', {
      textDocument: { uri, version },
      processing,
    }),
  ]);
}

export async function resetPanelDocument(panel, uri, version) {
  // The upstream view keeps diagnostics and progress across document close.
  await Promise.all([
    clearPanelDocument(panel, uri, version),
    panel.sentClientNotification('textDocument/didClose', {
      textDocument: { uri },
    }),
  ]);
}

export function createEditorApi(context, host) {
  const { server, client } = createInfoviewSubscriptions();
  const sessions = new Map();
  const state = new Map();
  let generation = 0;
  let nextSession = 0;

  function closeSession(id) {
    clearInterval(sessions.get(id)?.timer);
    sessions.delete(id);
  }

  function currentSession(id, uri) {
    const session = sessions.get(id);
    return session &&
      session.uri === uri &&
      host.workerForUri(uri) === session.worker
      ? session
      : undefined;
  }

  const readOnly = async () => {
    throw new Error('InfoView is read-only.');
  };

  return {
    server,
    client,
    reset() {
      generation++;
      for (const id of sessions.keys()) closeSession(id);
    },
    retireDocument(uri) {
      for (const [id, session] of sessions) {
        if (session.uri === uri) closeSession(id);
      }
    },
    api: {
      saveConfig: async (config) => host.saveConfig(config),
      async sendClientRequest(uri, method, params, options) {
        const rpcCall = method === '$/lean/rpc/call';
        if (rpcCall && params?.method === 'Lean.Widget.getWidgetSource') {
          throw new ResponseError(
            ErrorCodes.InvalidRequest,
            'Project widget JavaScript is disabled.',
          );
        }
        if (
          rpcCall
            ? !rpcMethods.has(params?.method)
            : !['$/lean/plainGoal', '$/lean/plainTermGoal'].includes(method)
        ) {
          throw new ResponseError(
            ErrorCodes.MethodNotFound,
            'Unsupported InfoView request.',
          );
        }
        const selection = context.current();
        const worker = host.workerForUri(uri);
        if (
          params?.textDocument?.uri !== uri ||
          !worker ||
          !host.isSynchronized(uri)
        )
          throw new ResponseError(
            CONTENT_MODIFIED,
            'The document is no longer active.',
          );
        if (!host.isValidPosition(uri, params.position)) {
          throw new ResponseError(
            ErrorCodes.InvalidParams,
            'Invalid InfoView position.',
          );
        }
        const atCaret =
          selection?.uri === uri &&
          params.position.line === selection.position.line &&
          params.position.character === selection.position.character;
        if (!rpcCall && !atCaret) {
          throw new ResponseError(
            CONTENT_MODIFIED,
            'The requested proof position is no longer active.',
          );
        }
        const session = rpcCall
          ? currentSession(params.sessionId, uri)
          : undefined;
        if (rpcCall && !session) {
          throw new ResponseError(
            RPC_NEEDS_RECONNECT,
            'The InfoView RPC session is no longer active.',
          );
        }
        const document = host.documentForUri?.(uri);
        const version = document?.wireVersion;
        const origin = generation;
        const result = await host.request(
          method,
          session ? { ...params, sessionId: session.serverId } : params,
          options?.abortSignal,
        );
        if (
          generation !== origin ||
          host.workerForUri(uri) !== worker ||
          !host.isSynchronized(uri) ||
          (session && currentSession(params.sessionId, uri) !== session) ||
          (host.documentForUri &&
            (host.documentForUri(uri) !== document ||
              document?.wireVersion !== version)) ||
          ((!rpcCall || params.method === 'Lean.Widget.getGoToLocation') &&
            !context.isCurrent(selection))
        ) {
          throw new ResponseError(
            CONTENT_MODIFIED,
            'The proof position changed.',
          );
        }
        if (
          atCaret &&
          context.isCurrent(selection) &&
          params.method === 'Lean.Widget.getInteractiveGoals'
        ) {
          host.receivedGoals?.(selection, result?.goals ?? []);
        }
        return result;
      },
      sendClientNotification: async (uri, method, params) => {
        if (method !== '$/lean/rpc/release')
          throw new Error('Unsupported InfoView notification.');
        const session =
          params?.uri === uri && currentSession(params.sessionId, uri);
        if (session)
          await host.notify(method, { ...params, sessionId: session.serverId });
      },
      subscribeServerNotifications: server.subscribe,
      unsubscribeServerNotifications: server.unsubscribe,
      subscribeClientNotifications: client.subscribe,
      unsubscribeClientNotifications: client.unsubscribe,
      copyToClipboard: (text) => host.copy(text),
      async insertText(text, kind, position) {
        if (
          kind !== 'above' ||
          position !== undefined ||
          !host.insertProofComment
        )
          return readOnly();
        return host.insertProofComment(text);
      },
      applyEdit: readOnly,
      showDocument: async ({ uri, selection }, current) =>
        host.reveal(uri, selection, current),
      restartFile: async (uri) => host.restartFile(uri),
      async createRpcSession(uri, signal) {
        const worker = host.workerForUri(uri);
        if (!worker || !host.isSynchronized(uri))
          throw new Error('The document is no longer active.');
        const atStart = generation;
        const document = host.documentForUri?.(uri);
        const version = document?.wireVersion;
        const { sessionId: serverId } = await host.request(
          '$/lean/rpc/connect',
          { uri },
          signal,
        );
        if (
          generation !== atStart ||
          host.workerForUri(uri) !== worker ||
          !host.isSynchronized(uri) ||
          (host.documentForUri &&
            (host.documentForUri(uri) !== document ||
              document?.wireVersion !== version))
        )
          throw new Error('The Lean document or server is no longer active.');
        // Renderer handles remain unique even when a replacement worker reuses an ID.
        const id = String(++nextSession);
        const timer = setInterval(() => {
          if (!currentSession(id, uri)) return closeSession(id);
          host
            .notify('$/lean/rpc/keepAlive', { uri, sessionId: serverId })
            .catch(() => closeSession(id));
        }, 10_000);
        sessions.set(id, { uri, worker, serverId, timer });
        return id;
      },
      closeRpcSession: async (id) => closeSession(id),
      async readPersistentState(container, key) {
        return state.get(`${container}:${key}`);
      },
      async savePersistentState(container, key, value) {
        state.set(`${container}:${key}`, { value });
      },
      async deletePersistentState(container, key) {
        state.delete(`${container}:${key}`);
      },
    },
  };
}
