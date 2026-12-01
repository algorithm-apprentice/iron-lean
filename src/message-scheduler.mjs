export function messageScheduler(channel = new MessageChannel()) {
  const pending = new Map();
  let sequence = 0;
  channel.port1.onmessage = ({ data: id }) => {
    const callback = pending.get(id);
    pending.delete(id);
    callback?.();
  };
  return (callback, ...args) => {
    const id = ++sequence;
    pending.set(id, () => callback(...args));
    channel.port2.postMessage(id);
    return {
      dispose() {
        pending.delete(id);
      },
    };
  };
}
