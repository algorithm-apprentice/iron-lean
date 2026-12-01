import assert from 'node:assert/strict';
import test from 'node:test';
import { messageScheduler } from '../src/message-scheduler.mjs';

test('dispatches in order on separate tasks and cancels only the disposed callback', async () => {
  const channel = new MessageChannel();
  const schedule = messageScheduler(channel);
  const seen = [];
  try {
    schedule((value) => {
      seen.push(value);
      queueMicrotask(() => seen.push('between tasks'));
    }, 'first');
    const cancelled = schedule(() => seen.push('cancelled'));
    cancelled.dispose();
    await new Promise((resolve) => {
      schedule(
        (first, second) => {
          seen.push(first, second);
          resolve();
        },
        'third',
        7,
      );
      assert.deepEqual(seen, []);
    });
    assert.deepEqual(seen, ['first', 'between tasks', 'third', 7]);
  } finally {
    channel.port1.close();
    channel.port2.close();
  }
});
