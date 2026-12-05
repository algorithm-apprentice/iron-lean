import rpc from 'vscode-jsonrpc/lib/browser/main.js';

const { ErrorCodes, ResponseError } = rpc;
const CONTENT_MODIFIED = -32801;
const RPC_NEEDS_RECONNECT = -32900;
const widgetSource = 'Lean.Widget.getWidgetSource';
const rpcName = /^[A-Za-z_][A-Za-z0-9_']*(?:\.[A-Za-z_][A-Za-z0-9_']*)*$/;
const encoder = new TextEncoder();
const maxWidgetHash = '18446744073709551615';
const MAX_WIDGET_REQUEST_BYTES = 2 * 1024 * 1024;
const MAX_WIDGET_SESSIONS = 128;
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

function boundedJson(value, limit, message) {
  let json;
  try {
    json = JSON.stringify(value);
  } catch {
    throw new ResponseError(
      ErrorCodes.InvalidParams,
      'InfoView data must be JSON serializable.',
    );
  }
  if (json === undefined || encoder.encode(json).length > limit)
    throw new ResponseError(ErrorCodes.InvalidParams, message);
  return json;
}

export function createEditorApi(context, host, { widgetsCurrent } = {}) {
  const { server, client } = createInfoviewSubscriptions();
  const sessions = new Map();
  const state = new Map([
    ['infoview', new Map()],
    ['workspace', new Map()],
  ]);
  let generation = 0;
  let nextSession = 0;

  function stateEntries(container, key) {
    const entries = state.get(container);
    if (
      !entries ||
      typeof key !== 'string' ||
      (widgetsCurrent &&
        (!widgetsCurrent() || key.length === 0 || key.length > 256))
    )
      throw new Error('Invalid InfoView state entry.');
    return entries;
  }

  function closeSession(id) {
    clearInterval(sessions.get(id)?.timer);
    sessions.delete(id);
  }

  function currentSession(id, uri) {
    const session = sessions.get(id);
    return session &&
      session.uri === uri &&
      (!widgetsCurrent || widgetsCurrent()) &&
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
    clearState() {
      for (const entries of state.values()) entries.clear();
    },
    api: {
      saveConfig: async (config) => host.saveConfig(config),
      async sendClientRequest(uri, method, params, options) {
        const rpcCall = method === '$/lean/rpc/call';
        const inner = params?.method;
        const source = rpcCall && inner === widgetSource;
        if (source && !widgetsCurrent) {
          throw new ResponseError(
            ErrorCodes.InvalidRequest,
            'Project widget JavaScript is disabled. See Lean Settings → InfoView.',
          );
        }
        if (
          rpcCall
            ? !rpcMethods.has(inner) &&
              !(
                widgetsCurrent &&
                typeof inner === 'string' &&
                inner.length <= 256 &&
                rpcName.test(inner)
              )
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
          (widgetsCurrent && !widgetsCurrent()) ||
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
        if (widgetsCurrent) {
          boundedJson(
            params,
            MAX_WIDGET_REQUEST_BYTES,
            'InfoView request exceeds the size limit.',
          );
        }
        if (source) {
          const { hash, pos } = params.params ?? {};
          if (
            typeof hash !== 'string' ||
            !/^(?:0|[1-9][0-9]{0,19})$/.test(hash) ||
            (hash.length === 20 && hash > maxWidgetHash) ||
            !pos ||
            (pos.uri !== undefined && pos.uri !== uri) ||
            !host.isValidPosition(uri, pos)
          ) {
            throw new ResponseError(
              ErrorCodes.InvalidParams,
              'Invalid widget source request.',
            );
          }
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
        const signal = widgetsCurrent
          ? AbortSignal.any(
              [options?.abortSignal, AbortSignal.timeout(30_000)].filter(
                Boolean,
              ),
            )
          : options?.abortSignal;
        let result;
        try {
          result = await host.request(
            method,
            session ? { ...params, sessionId: session.serverId } : params,
            signal,
          );
        } catch (error) {
          if (widgetsCurrent && error instanceof ResponseError)
            throw new ResponseError(error.code, error.message.slice(0, 4_000));
          throw error;
        }
        if (
          (widgetsCurrent && !widgetsCurrent()) ||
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
        if (source) {
          const text = result?.sourcetext;
          if (
            typeof text !== 'string' ||
            encoder.encode(text).length > 4 * 1024 * 1024
          )
            throw new Error(
              'Widget source is invalid or exceeds the size limit.',
            );
          return { sourcetext: text };
        }
        if (widgetsCurrent && result !== undefined)
          boundedJson(
            result,
            8 * 1024 * 1024,
            'InfoView reply exceeds the size limit.',
          );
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
        if (session) {
          if (widgetsCurrent)
            boundedJson(
              params,
              MAX_WIDGET_REQUEST_BYTES,
              'InfoView request exceeds the size limit.',
            );
          await host.notify(method, { ...params, sessionId: session.serverId });
        }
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
        if (
          (widgetsCurrent && !widgetsCurrent()) ||
          !worker ||
          !host.isSynchronized(uri)
        )
          throw new Error('The document is no longer active.');
        if (widgetsCurrent && sessions.size >= MAX_WIDGET_SESSIONS)
          throw new Error('Too many InfoView RPC sessions.');
        const atStart = generation;
        const document = host.documentForUri?.(uri);
        const version = document?.wireVersion;
        const { sessionId: serverId } = await host.request(
          '$/lean/rpc/connect',
          { uri },
          widgetsCurrent
            ? AbortSignal.any(
                [signal, AbortSignal.timeout(30_000)].filter(Boolean),
              )
            : signal,
        );
        if (
          (widgetsCurrent && !widgetsCurrent()) ||
          generation !== atStart ||
          host.workerForUri(uri) !== worker ||
          !host.isSynchronized(uri) ||
          (host.documentForUri &&
            (host.documentForUri(uri) !== document ||
              document?.wireVersion !== version))
        )
          throw new Error('The Lean document or server is no longer active.');
        if (widgetsCurrent && sessions.size >= MAX_WIDGET_SESSIONS)
          throw new Error('Too many InfoView RPC sessions.');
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
        const stored = stateEntries(container, key).get(key);
        return widgetsCurrent && stored !== undefined
          ? { value: JSON.parse(stored) }
          : stored;
      },
      async savePersistentState(container, key, value) {
        const entries = stateEntries(container, key);
        if (!widgetsCurrent) return void entries.set(key, { value });
        if (!entries.has(key) && entries.size >= 128)
          throw new Error('InfoView state has too many entries.');
        entries.set(
          key,
          boundedJson(
            value,
            64 * 1024,
            'InfoView state exceeds the size limit.',
          ),
        );
      },
      async deletePersistentState(container, key) {
        stateEntries(container, key).delete(key);
      },
    },
  };
}
