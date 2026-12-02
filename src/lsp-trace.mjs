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

export function createLspTracer(timestamp = defaultTimestamp) {
  const outgoingRequests = new Map();
  const incomingRequests = new Map();

  return {
    format(direction, message, level) {
      if (!message || typeof message !== 'object') return null;
      const hasId = message.id !== undefined && message.id !== null;
      const isRequest = hasId && typeof message.method === 'string';
      const isNotification = !hasId && typeof message.method === 'string';
      const isResponse = hasId && typeof message.method !== 'string';

      // Track request IDs even when tracing is 'off' or mid-flight so responses can resolve methods cleanly.
      let method = isRequest || isNotification ? message.method : undefined;
      if (isRequest) {
        recordPending(
          direction === 'send' ? outgoingRequests : incomingRequests,
          message.id,
          message.method,
        );
      } else if (isResponse) {
        const lookup =
          direction === 'receive' ? outgoingRequests : incomingRequests;
        if (lookup.has(message.id)) {
          method = lookup.get(message.id);
          lookup.delete(message.id);
        }
      }

      if (!level || level === 'off') return null;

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
