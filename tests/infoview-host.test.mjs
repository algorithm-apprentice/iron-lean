import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import rpc from 'vscode-jsonrpc/lib/browser/main.js';
import { createInfoviewSubscriptions } from '../src/infoview-adapter.mjs';
import { createInfoviewBridge } from '../src/infoview-bridge.mjs';
import {
  captureCommentInsertion,
  createInfoviewHost,
  createInfoviewSink,
  idleInfoview,
  replayInfoview,
} from '../src/infoview-host.mjs';

const location = { uri: 'file:///Proof.lean', range: { start: { line: 2 } } };

test('replays a live renderer in order and initializes each sink only once', async () => {
  const calls = [];
  const api = Object.fromEntries(
    [
      'serverStopped',
      'serverRestarted',
      'changedInfoviewConfig',
      'gotServerNotification',
      'initialize',
      'changedCursorLocation',
    ].map((method) => [method, (...args) => calls.push([method, ...args])]),
  );
  const docked = createInfoviewSink(api, {});
  const detached = createInfoviewSink(api, {});
  const initialized = { capabilities: {} };
  const document = {
    uri: location.uri,
    version: 3,
    diagnostics: [],
    progress: [],
  };
  await replayInfoview(detached, {
    initialized,
    config: {},
    documents: [document],
    location,
  });
  assert.deepEqual(calls, [
    ['serverStopped', undefined],
    ['serverRestarted', initialized],
    ['changedInfoviewConfig', {}],
    [
      'gotServerNotification',
      'textDocument/publishDiagnostics',
      { uri: location.uri, version: 3, diagnostics: [] },
    ],
    [
      'gotServerNotification',
      '$/lean/fileProgress',
      { textDocument: { uri: location.uri, version: 3 }, processing: [] },
    ],
    ['initialize', location],
  ]);
  await docked.cursor(location);
  await detached.cursor(undefined);
  await detached.cursor(location);
  assert.deepEqual(calls.slice(-3), [
    ['initialize', location],
    ['changedCursorLocation', undefined],
    ['changedCursorLocation', location],
  ]);
});

test('detach waits for the current window and restores the live dock on every exit', async () => {
  const calls = [];
  const docked = createInfoviewSink({}, {});
  const host = createInfoviewHost(docked, {
    open: (epoch) => calls.push(['open', epoch]),
    close: (epoch) => calls.push(['close', epoch]),
    focus: (epoch) => calls.push(['focus', epoch]),
    send: () => {},
    replay: (sink) => calls.push(sink === docked ? 'dock' : 'remote'),
    suspendDocked: () => calls.push('suspend'),
    reset: () => calls.push('reset'),
    changed: () => {},
    report: (error) => assert.fail(String(error)),
  });
  assert.equal(host.mode, 'docked-visible');
  host.setVisible(false);
  assert.equal(host.mode, 'docked-hidden');
  const first = host.detach();
  assert.equal(host.mode, 'detaching');
  assert.equal(host.sink, docked);
  host.abortDetach();
  await first;
  assert.equal(host.mode, 'docked-hidden');
  assert.deepEqual(calls, [
    ['open', 1],
    ['close', 1],
  ]);

  const second = host.detach();
  host.receive(1, { kind: 'ready' });
  host.closed(1);
  assert.equal(host.mode, 'detaching');
  host.receive(2, { kind: 'ready' });
  await second;
  assert.equal(host.mode, 'detached');
  assert.notEqual(host.sink, docked);
  assert.deepEqual(calls.slice(-5), [
    ['open', 2],
    'suspend',
    'reset',
    'remote',
    ['focus', 2],
  ]);
  const attach = host.attach(true);
  assert.equal(host.mode, 'reattaching');
  assert.equal(host.sink, docked);
  await attach;
  assert.equal(host.mode, 'docked-visible');
  const third = host.detach();
  host.receive(3, { kind: 'ready' });
  await third;
  await host.closed(3);
  assert.equal(host.mode, 'docked-hidden');
  assert.equal(host.sink, docked);
  assert.deepEqual(calls.slice(-2), ['reset', 'dock']);
});

test('a detached shell receives no proof state until its current renderer is ready', async () => {
  const docked = createInfoviewSink({}, {});
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const activations = [];
  const replays = [];
  const host = createInfoviewHost(docked, {
    open() {},
    close() {},
    focus() {},
    send() {},
    reset() {},
    suspendDocked() {},
    changed() {},
    activateRemote(_bridge, id) {
      activations.push(id);
      return id === 1 ? first.promise : second.promise;
    },
    replay(sink) {
      replays.push(sink);
    },
    report(error) {
      assert.fail(String(error));
    },
  });
  const opening = host.detach();
  host.receive(1, { kind: 'ready' });
  await setImmediate();
  assert.deepEqual(activations, [1]);
  assert.equal(host.pending, true);
  assert.deepEqual(replays, []);
  const replacement = host.refreshRemote();
  first.resolve();
  await opening;
  assert.deepEqual(replays, []);
  second.resolve();
  await replacement;
  assert.deepEqual(replays, [host.sink]);
  assert.equal(host.pending, false);
});

test('reattaching to a pending isolated dock never replays to the direct renderer', async () => {
  const docked = createInfoviewSink({}, {});
  const replays = [];
  const host = createInfoviewHost(docked, {
    open() {},
    close() {},
    focus() {},
    send() {},
    reset() {},
    suspendDocked() {},
    changed() {},
    dockedSink: (mode) => (mode === 'reattaching' ? idleInfoview : docked),
    replay(sink) {
      replays.push(sink);
    },
    report(error) {
      assert.fail(String(error));
    },
  });
  const opening = host.detach();
  host.receive(1, { kind: 'ready' });
  await opening;
  const reattaching = host.attach(true);
  assert.equal(host.sink, idleInfoview);
  await reattaching;
  assert.equal(replays.length, 1);
  assert.notEqual(replays[0], docked);
});

test('bridge orders sends, forwards cancellation, and preserves Lean errors', async () => {
  const delivered = [];
  const hold = Promise.withResolvers();
  let signal;
  const renderer = createInfoviewBridge(async (packet) => {
    if (packet.method === 'first') await hold.promise;
    delivered.push(packet.method ?? packet.kind);
    host.receive(packet);
  });
  const host = createInfoviewBridge((packet) => renderer.receive(packet), {
    first() {},
    second() {},
    held(_args, abortSignal) {
      signal = abortSignal;
      return new Promise((resolve) =>
        signal.addEventListener('abort', resolve, { once: true }),
      );
    },
    fail([code]) {
      throw new rpc.ResponseError(code, 'Retired proof', { detail: true });
    },
  });
  const first = renderer.notify('first');
  const second = renderer.notify('second');
  assert.deepEqual(delivered, []);
  hold.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(delivered, ['first', 'second']);

  for (const code of [-32801, -32900, -32600]) {
    await assert.rejects(
      renderer.call('fail', [code]),
      (error) =>
        error instanceof rpc.ResponseError &&
        error.code === code &&
        error.data.detail,
    );
  }
  await assert.rejects(
    renderer.call('insertText', ['unrequested']),
    /Unsupported/,
  );
  const cancellation = new AbortController();
  const pending = renderer.call('held', [], cancellation.signal);
  await renderer.notify('second');
  cancellation.abort(Error('Moved'));
  await assert.rejects(pending, /Moved/);
  await renderer.notify('second');
  assert.equal(signal.aborted, true);

  const retired = renderer.call('held', []);
  await renderer.notify('second');
  host.retire();
  assert.equal(signal.aborted, true);
  renderer.retire();
  await assert.rejects(retired, /closed/i);
});

test('a late detached-to-workbench acknowledgment leaves the renderer receiving updates', async ({
  mock,
}) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const sent = Promise.withResolvers();
  const acknowledged = Promise.withResolvers();
  let visible;
  const renderer = createInfoviewBridge(
    (packet) => {
      sent.resolve(packet);
      return acknowledged.promise;
    },
    {
      presentation([show]) {
        visible = show;
      },
    },
  );
  const pending = renderer.call('createRpcSession').catch((error) => error);
  const { id } = await sent.promise;
  mock.timers.tick(2_001);
  await setImmediate();

  renderer.receive({ kind: 'call', method: 'presentation', args: [true] });
  renderer.receive({ kind: 'result', id, value: 'session' });
  acknowledged.resolve();
  assert.equal(visible, true);
  assert.equal(await pending, 'session');
});

test('a failed notification delivery retires only the detached sink and restores the hidden dock', async () => {
  const docked = createInfoviewSink({}, createInfoviewSubscriptions());
  const calls = [];
  const host = createInfoviewHost(docked, {
    open() {},
    close() {},
    focus() {},
    send(_epoch, packet) {
      if (packet.method === 'presentation')
        throw new Error('Window disappeared');
    },
    replay: (sink) => calls.push(sink),
    reset() {},
    suspendDocked() {},
    changed() {},
    report: (error) => assert.fail(String(error)),
    handlers: ({ client }) => ({
      subscribe: ([method]) => client.subscribe(method),
    }),
  });
  const opening = host.detach();
  host.receive(1, {
    kind: 'call',
    id: 1,
    method: 'subscribe',
    args: ['textDocument/didChange'],
  });
  host.receive(1, { kind: 'ready' });
  await opening;
  assert.equal(host.sink.client.has('textDocument/didChange'), true);
  assert.equal(docked.client.has('textDocument/didChange'), false);

  await host.notify('presentation', {});
  await host.attach(false);
  assert.equal(host.mode, 'docked-hidden');
  assert.equal(host.sink, docked);
  assert.equal(calls.length, 2);
  assert.equal(calls[1], docked);
});

test('a stalled send retires pending calls and cannot affect a replacement window', {
  timeout: 1_000,
}, async () => {
  const docked = createInfoviewSink({}, {});
  const held = Promise.withResolvers();
  const sends = [];
  const host = createInfoviewHost(docked, {
    open() {},
    close() {},
    focus() {},
    reset() {},
    suspendDocked() {},
    replay() {},
    changed() {},
    report: (error) => assert.fail(String(error)),
    sendTimeout: 20,
    async send(epoch, packet) {
      sends.push([epoch, packet.method]);
      if (epoch === 1) await held.promise;
    },
  });
  const first = host.detach();
  host.receive(1, { kind: 'ready' });
  await first;
  void host.notify('presentation');
  await assert.rejects(host.call('editFrames', [], 250), /closed/i);
  await host.attach(false);
  assert.equal(host.sink, docked);
  assert.equal(host.mode, 'docked-hidden');

  const replacement = host.detach();
  host.receive(2, { kind: 'ready' });
  await replacement;
  held.resolve();
  host.closed(1);
  await host.notify('presentation');
  assert.equal(host.mode, 'detached');
  assert.deepEqual(sends, [
    [1, 'presentation'],
    [2, 'presentation'],
  ]);
});

test('a failed subscription reply cancels opening without suspending the dock', async () => {
  const docked = createInfoviewSink({}, {});
  const closed = [];
  const errors = [];
  const host = createInfoviewHost(docked, {
    open() {},
    close: (epoch) => closed.push(epoch),
    send() {
      throw new Error('The WebView disappeared before ready.');
    },
    suspendDocked: () => assert.fail('The dock was suspended before ready'),
    changed() {},
    report: (error) => errors.push(error.message),
    handlers: () => ({ subscribe() {} }),
  });
  const opening = host.detach();
  host.receive(1, { kind: 'call', id: 1, method: 'subscribe', args: [] });
  await opening;
  assert.equal(host.mode, 'docked-visible');
  assert.equal(host.sink, docked);
  assert.deepEqual(closed, [1]);
  assert.deepEqual(errors, ['The WebView disappeared before ready.']);
});

test('copy-to-comment captures exactly one insertion during the dispatch', async () => {
  const capture = captureCommentInsertion();
  await capture.insertText('unsolicited', 'above');
  assert.deepEqual(
    await capture.dispatch(() => {
      void capture.insertText('goal', 'above');
      return Promise.resolve().then(() => capture.insertText('late', 'above'));
    }),
    { text: 'goal', kind: 'above', position: undefined },
  );
  assert.equal(
    await capture.dispatch(() => {
      void capture.insertText('first', 'above');
      void capture.insertText('second', 'above');
    }),
    undefined,
  );
});
