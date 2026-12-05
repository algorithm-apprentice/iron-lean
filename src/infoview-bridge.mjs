import rpc from 'vscode-jsonrpc/lib/browser/main.js';

const MAX_PENDING_CALLS = 256;
const closed = () => new Error('The detached InfoView has closed.');

function encodeError(error) {
  if (Number.isInteger(error?.code) && typeof error.message === 'string') {
    return {
      rpcError: true,
      code: error.code,
      message: error.message,
      data: error.data,
    };
  }
  return { rpcError: false, message: error?.message ?? String(error) };
}

function decodeError(error) {
  return error.rpcError
    ? new rpc.ResponseError(error.code, error.message, error.data)
    : new Error(error.message);
}

// Serialize delivery, not execution: an editor action can itself publish to the view.
export function createInfoviewBridge(
  send,
  handlers = {},
  { onFailure = () => {}, sendTimeout, requireCallId = false } = {},
) {
  let queue = Promise.resolve();
  let releaseDelivery;
  let retired = false;
  let nextId = 0;
  const pending = new Map();
  const running = new Map();

  function retire() {
    if (retired) return;
    retired = true;
    releaseDelivery?.();
    for (const request of pending.values()) request.reject(closed());
    pending.clear();
    for (const controller of running.values()) controller.abort(closed());
    running.clear();
  }

  function deliver(packet) {
    queue = queue.then(async () => {
      if (retired) return;
      const delivery = Promise.withResolvers();
      releaseDelivery = delivery.resolve;
      const timer =
        sendTimeout === undefined
          ? undefined
          : setTimeout(() => {
              delivery.reject(
                new Error('The InfoView message delivery timed out.'),
              );
            }, sendTimeout);
      try {
        await Promise.race([send(packet), delivery.promise]);
      } catch (error) {
        if (retired) return;
        retire();
        onFailure(error);
      } finally {
        clearTimeout(timer);
        releaseDelivery = undefined;
      }
    });
    return queue;
  }

  async function handle({ id, method, args }) {
    if (
      id !== undefined &&
      (!Number.isSafeInteger(id) || id < 1 || running.has(id))
    )
      return;
    const controller = new AbortController();
    try {
      if (
        !Array.isArray(args) ||
        typeof method !== 'string' ||
        !Object.hasOwn(handlers, method)
      ) {
        throw new rpc.ResponseError(
          rpc.ErrorCodes.MethodNotFound,
          'Unsupported InfoView action.',
        );
      }
      if (id !== undefined) {
        if (running.size >= MAX_PENDING_CALLS)
          throw new Error('Too many InfoView requests.');
        running.set(id, controller);
      }
      const value = await handlers[method](args, controller.signal);
      if (id !== undefined && !controller.signal.aborted) {
        void deliver({ kind: 'result', id, value });
      }
    } catch (error) {
      if (id !== undefined && !controller.signal.aborted) {
        void deliver({ kind: 'result', id, error: encodeError(error) });
      }
    } finally {
      running.delete(id);
    }
  }

  return {
    retire,
    notify: (method, ...args) => deliver({ kind: 'call', method, args }),
    async call(method, args = [], signal) {
      signal?.throwIfAborted();
      if (retired) throw closed();
      if (pending.size >= MAX_PENDING_CALLS)
        throw new Error('Too many InfoView requests.');
      const id = ++nextId;
      const request = Promise.withResolvers();
      pending.set(id, request);
      const cancel = () => {
        if (pending.delete(id)) {
          request.reject(signal.reason);
          void deliver({ kind: 'cancel', id });
        }
      };
      signal?.addEventListener('abort', cancel, { once: true });
      void deliver({ kind: 'call', id, method, args });
      try {
        return await request.promise;
      } finally {
        signal?.removeEventListener('abort', cancel);
      }
    },
    receive(packet) {
      if (retired || !packet) return;
      if (packet.kind === 'call') {
        if (!requireCallId || packet.id !== undefined) void handle(packet);
      } else if (packet.kind === 'cancel') running.get(packet.id)?.abort();
      else if (packet.kind === 'result') {
        const request = pending.get(packet.id);
        if (!request) return;
        pending.delete(packet.id);
        if (packet.error) request.reject(decodeError(packet.error));
        else request.resolve(packet.value);
      }
    },
  };
}
