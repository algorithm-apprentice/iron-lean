const MAX_PENDING_REQUESTS = 512;
const MAX_COMPACT_CHARS = 240;
const MAX_VERBOSE_CHARS = 4_000;

function defaultTimestamp() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

function recordPending(map, id, method) {
  if (map.has(id)) map.delete(id);
  else if (map.size >= MAX_PENDING_REQUESTS) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
  map.set(id, method);
}

function truncate(text, limit) {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit - 1)}…`;
}

function formatPayload(message, level) {
  let payload;
  if (Object.hasOwn(message, 'params')) payload = message.params;
  else if (Object.hasOwn(message, 'error')) payload = message.error;
  else if (Object.hasOwn(message, 'result')) payload = message.result;
  else return '';
  let serialized;
  try {
    serialized =
      level === 'verbose'
        ? JSON.stringify(payload, null, 2)
        : JSON.stringify(payload);
  } catch {
    serialized = String(payload);
  }
  if (serialized === undefined) return '';
  return level === 'verbose'
    ? `\n${truncate(serialized, MAX_VERBOSE_CHARS)}`
    : ` ${truncate(serialized, MAX_COMPACT_CHARS)}`;
}

function extractMethods(message) {
  if (typeof message?.method !== 'string') return [];
  const methods = [message.method];
  if (
    message.method === '$/lean/rpc/call' &&
    typeof message.params?.method === 'string'
  ) {
    methods.push(message.params.method);
  }
  return methods;
}

function isMethodAllowed(methods, filter) {
  if (!filter?.enabled) return true;
  const allowed =
    Array.isArray(filter.allowedMethods) && filter.allowedMethods.length > 0
      ? filter.allowedMethods
      : null;
  const disallowed =
    Array.isArray(filter.disallowedMethods) &&
    filter.disallowedMethods.length > 0
      ? filter.disallowedMethods
      : null;
  if (allowed) {
    if (!methods.length || methods.some((m) => !allowed.includes(m)))
      return false;
  }
  if (disallowed && methods.some((m) => disallowed.includes(m))) return false;
  return true;
}

export function createLspTracer(timestamp = defaultTimestamp) {
  const outgoingRequests = new Map();
  const incomingRequests = new Map();

  return {
    format(direction, message, level, filter) {
      if (!message || typeof message !== 'object') return null;
      const hasId = message.id !== undefined && message.id !== null;
      const isRequest = hasId && typeof message.method === 'string';
      const isNotification = !hasId && typeof message.method === 'string';
      const isResponse = hasId && typeof message.method !== 'string';

      // Track request IDs even when tracing is 'off' or mid-flight so responses can resolve methods cleanly.
      let methods = isRequest || isNotification ? extractMethods(message) : [];
      if (isRequest) {
        recordPending(
          direction === 'send' ? outgoingRequests : incomingRequests,
          message.id,
          methods,
        );
      } else if (isResponse) {
        const lookup =
          direction === 'receive' ? outgoingRequests : incomingRequests;
        if (lookup.has(message.id)) {
          methods = lookup.get(message.id);
          lookup.delete(message.id);
        }
      }

      if (!level || level === 'off') return null;
      if (!isMethodAllowed(methods, filter)) return null;

      const method = methods[0];
      const verb = direction === 'send' ? 'Sending' : 'Received';
      let header;
      if (isRequest) {
        header = `${verb} request '${method}' - (${message.id})`;
      } else if (isNotification) {
        header = `${verb} notification '${method}'`;
      } else if (isResponse) {
        const kind = Object.hasOwn(message, 'error')
          ? 'error response'
          : 'response';
        header = method
          ? `${verb} ${kind} '${method}' - (${message.id})`
          : `${verb} ${kind} - (${message.id})`;
      } else {
        return null;
      }

      const prefix = `[Trace - ${timestamp()}] ${header}`;
      if (level === 'messages') return prefix;
      return `${prefix}${formatPayload(message, level)}`;
    },
  };
}
