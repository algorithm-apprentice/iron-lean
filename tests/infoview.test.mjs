import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createEditorApi,
  resetPanelDocument,
} from '../src/infoview-adapter.mjs';
import { createLeanHighlighter } from '../src/lean-highlighting.mjs';
import {
  canInsertProofComment,
  proofCommentInsertion,
} from '../src/proof-comment.mjs';
import { ProofContext } from '../src/proof-state.mjs';

const uri = 'file:///project/Proof.lean';

test('proof comment formatting respects indentation, EOL, and delimiter-safe bodies', () => {
  assert.equal(
    proofCommentInsertion('/-\nh : True\n⊢ True\n-/', '  ', '\r\n'),
    '  /-\r\n  h : True\r\n  ⊢ True\r\n  -/\r\n',
  );
  assert.equal(
    proofCommentInsertion('/-\n«-/» : True\n⊢ True\n-/', '', '\n'),
    '-- «-/» : True\n-- ⊢ True\n',
  );
  assert.equal(proofCommentInsertion('arbitrary text', '', '\n'), undefined);
});

test('proof comment insertion declines pending or ambiguous Lean lexical scopes', async () => {
  const highlighter = await createLeanHighlighter();
  try {
    const grammar = highlighter.getLanguage('lean4');
    assert.equal(
      canInsertProofComment(
        grammar,
        '/-- docs /- nested -/ -/\nexample : True := by\n',
      ),
      true,
    );
    assert.equal(
      canInsertProofComment(
        grammar,
        '-- plain line comment\nexample : True := by\n',
      ),
      true,
    );
    for (const prefix of [
      'example : True := by\n  /- unclosed\n',
      '  let s := "closed"\n',
      '  let s := dbg_trace "{ "first\n',
      '  let s := s!"{let _x : {n : Nat // n > 0} := ⟨1, Nat.zero_lt_one⟩; "first\n',
      '  let s := Lean.Unhygienic.run `(command| attribute [simp/-\n',
      '  intro «-/»\n',
      "  let newline := '\n",
      '-- /- ambiguous to the grammar\nexample : True := by\n',
    ])
      assert.equal(canInsertProofComment(grammar, prefix), false);
    assert.equal(canInsertProofComment(undefined, ''), false);
  } finally {
    highlighter.dispose();
  }
});

test('a background goal uses its own worker and cannot publish as the cursor goal', async () => {
  const context = new ProofContext();
  const position = { line: 0, character: 0 };
  const other = 'file:///project/Other.lean';
  const workers = new Map([
    [uri, {}],
    [other, {}],
  ]);
  const pending = Promise.withResolvers();
  context.select(uri, 1, position);
  const { api, reset } = createEditorApi(context, {
    workerForUri: (target) => workers.get(target),
    isSynchronized: (target) => workers.has(target),
    isValidPosition: () => true,
    request: (method, params) => {
      if (method === '$/lean/rpc/connect') return { sessionId: 'server-id' };
      assert.equal(params.sessionId, 'server-id');
      return pending.promise;
    },
    receivedGoals: () =>
      assert.fail('A background goal must not publish as the cursor goal'),
  });
  try {
    const sessionId = await api.createRpcSession(other);
    const params = {
      sessionId,
      method: 'Lean.Widget.getInteractiveGoals',
      position,
    };
    await assert.rejects(
      api.sendClientRequest(uri, '$/lean/rpc/call', {
        ...params,
        textDocument: { uri },
      }),
      { code: -32900 },
    );
    const reply = api.sendClientRequest(other, '$/lean/rpc/call', {
      ...params,
      textDocument: { uri: other },
    });
    context.select(other, 2, position);
    pending.resolve({ goals: ['pinned goal'] });
    assert.deepEqual(await reply, { goals: ['pinned goal'] });
  } finally {
    reset();
  }
});

async function connectedEditor(context, host, options) {
  const worker = {};
  const editor = createEditorApi(
    context,
    {
      workerForUri: () => worker,
      isSynchronized: () => true,
      isValidPosition: () => true,
      ...host,
      request: (method, params) =>
        method === '$/lean/rpc/connect'
          ? { sessionId: 'server-id' }
          : host.request(method, params),
    },
    options,
  );
  const sessionId = await editor.api.createRpcSession(uri);
  return { ...editor, sessionId };
}

test('only a current isolated renderer can request source and custom Lean RPC', async (t) => {
  const context = new ProofContext();
  const position = { line: 0, character: 0 };
  const messagePosition = { uri, line: 8, character: 2 };
  const hold = Promise.withResolvers();
  let current = true;
  let forwarded = 0;
  let source = 'export default function Widget() {}';
  const host = {
    isValidPosition: (_, pos) => pos.line <= 8,
    request: (_, params) => {
      forwarded++;
      assert.equal(params.sessionId, 'server-id');
      if (params.method === 'Lean.Widget.getWidgetSource')
        return { sourcetext: source };
      return hold.promise;
    },
  };
  const isolated = await connectedEditor(context, host, {
    widgetsCurrent: () => current,
  });
  const direct = await connectedEditor(context, host);
  t.after(isolated.reset);
  t.after(direct.reset);
  const rpc = (editor, method, params, outer = '$/lean/rpc/call') =>
    editor.api.sendClientRequest(uri, outer, {
      textDocument: { uri },
      position,
      sessionId: editor.sessionId,
      method,
      params,
    });
  const getSource = 'Lean.Widget.getWidgetSource';
  const args = { hash: '18446744073709551615', pos: messagePosition };
  await assert.rejects(rpc(direct, getSource, args), { code: -32600 });
  await assert.rejects(rpc(direct, 'Test.echo', null), { code: -32601 });
  await assert.rejects(rpc(isolated, undefined, null), { code: -32601 });
  await assert.rejects(
    rpc(isolated, 'Test.echo', {}, 'workspace/executeCommand'),
    {
      code: -32601,
    },
  );
  await assert.rejects(
    rpc(isolated, getSource, { ...args, hash: '18446744073709551616' }),
    {
      code: -32602,
    },
  );
  await assert.rejects(
    rpc(isolated, getSource, {
      ...args,
      pos: { ...messagePosition, uri: 'file:///other.lean' },
    }),
    {
      code: -32602,
    },
  );
  await assert.rejects(rpc(isolated, 'Test.echo', 'é'.repeat(1 << 20)), {
    code: -32602,
  });
  await assert.rejects(rpc(isolated, 'Test.echo', { invalid: 1n }), {
    code: -32602,
  });
  assert.equal(forwarded, 0);
  assert.deepEqual(await rpc(isolated, getSource, args), {
    sourcetext: source,
  });
  source = 'é'.repeat((2 << 20) + 1);
  await assert.rejects(rpc(isolated, getSource, args), /size limit/i);
  const pending = rpc(isolated, 'Test.echo', null);
  current = false;
  hold.resolve({ value: 42 });
  await assert.rejects(pending, { code: -32801 });
});

test('isolated view state is bounded, copied, and cleared with its workspace', async () => {
  const { api, clearState } = createEditorApi(
    new ProofContext(),
    {},
    {
      widgetsCurrent: () => true,
    },
  );
  const value = { items: ['kept'] };
  await api.savePersistentState('workspace', 'a', value);
  value.items[0] = 'changed';
  const copy = await api.readPersistentState('workspace', 'a');
  assert.deepEqual(copy, { value: { items: ['kept'] } });
  copy.value.items.length = 0;
  assert.deepEqual(await api.readPersistentState('workspace', 'a'), {
    value: { items: ['kept'] },
  });
  for (let index = 1; index < 128; index++) {
    await api.savePersistentState('workspace', String(index), index);
  }
  await assert.rejects(
    api.savePersistentState('workspace', 'extra', 1),
    /too many/,
  );
  await api.savePersistentState('workspace', 'a', 'updated');
  await api.savePersistentState('infoview', 'a', 'other container');
  await assert.rejects(
    api.savePersistentState('infoview', 'big', 'é'.repeat(32_768)),
    /size limit/,
  );
  await assert.rejects(
    api.savePersistentState('infoview', 'undefined', undefined),
    /size limit/,
  );
  clearState();
  assert.equal(await api.readPersistentState('infoview', 'a'), undefined);
  assert.equal(await api.readPersistentState('workspace', 'a'), undefined);
});

test('a replaced worker cannot inherit a renderer handle, release, or keepalive', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const context = new ProofContext();
  const position = { line: 0, character: 0 };
  context.select(uri, 1, position);
  let worker = {};
  const releases = [];
  const pending = Promise.withResolvers();
  const editor = await connectedEditor(context, {
    workerForUri: (target) => (target === uri ? worker : undefined),
    isValidPosition: (_, target) => target === position,
    request: () => pending.promise,
    notify: async (method, params) => releases.push([method, params]),
  });
  t.after(editor.reset);
  const { api, sessionId } = editor;
  const params = {
    textDocument: { uri },
    position,
    sessionId,
    method: 'Lean.Widget.getInteractiveGoals',
  };
  await assert.rejects(
    api.sendClientRequest(uri, '$/lean/rpc/call', {
      ...params,
      position: { line: 999, character: 0 },
    }),
    { code: -32602 },
  );
  const oldReply = api.sendClientRequest(uri, '$/lean/rpc/call', params);
  editor.retireDocument(uri);
  worker = {};
  const newId = await api.createRpcSession(uri);
  assert.notEqual(newId, sessionId);
  await api.closeRpcSession(sessionId);
  await api.sendClientNotification(uri, '$/lean/rpc/release', {
    uri,
    sessionId,
  });
  assert.deepEqual(releases, []);
  await api.sendClientNotification(uri, '$/lean/rpc/release', {
    uri,
    sessionId: newId,
  });
  assert.deepEqual(releases, [
    ['$/lean/rpc/release', { uri, sessionId: 'server-id' }],
  ]);
  pending.resolve({ goals: ['old goal'] });
  await assert.rejects(oldReply, { code: -32801 });
  releases.length = 0;
  t.mock.timers.tick(10_000);
  assert.deepEqual(releases, [
    ['$/lean/rpc/keepAlive', { uri, sessionId: 'server-id' }],
  ]);
  editor.reset();
  releases.length = 0;
  t.mock.timers.tick(10_000);
  assert.deepEqual(releases, []);
});

test('a late InfoView definition reply cannot navigate after switching tabs', async (t) => {
  const context = new ProofContext();
  const position = { line: 0, character: 0 };
  context.select(uri, 1, position);
  const pending = Promise.withResolvers();
  const { api, sessionId, reset } = await connectedEditor(context, {
    request: () => pending.promise,
  });
  t.after(reset);
  const definition = api.sendClientRequest(uri, '$/lean/rpc/call', {
    sessionId,
    method: 'Lean.Widget.getGoToLocation',
    textDocument: { uri },
    position,
  });
  context.select('file:///project/Other.lean', 2, position);
  pending.resolve([{ targetUri: uri }]);
  await assert.rejects(definition, { code: -32801 });
});

test('a late goal reply cannot publish after an edit at the same caret', async (t) => {
  const context = new ProofContext();
  const position = { line: 0, character: 0 };
  const document = { wireVersion: 1 };
  context.select(uri, document.wireVersion, position);
  const pending = Promise.withResolvers();
  const { api, sessionId, reset } = await connectedEditor(context, {
    documentForUri: () => document,
    request: () => pending.promise,
    receivedGoals: () => assert.fail('A retired goal must not publish'),
  });
  t.after(reset);
  const reply = api.sendClientRequest(uri, '$/lean/rpc/call', {
    sessionId,
    method: 'Lean.Widget.getInteractiveGoals',
    textDocument: { uri },
    position,
  });
  document.wireVersion++;
  context.select(uri, document.wireVersion, position);
  pending.resolve({ goals: [] });
  await assert.rejects(reply, { code: -32801 });
});

test('a late RPC connection cannot attach to a reopened file with the same URI', async () => {
  const context = new ProofContext();
  context.select(uri, 1, { line: 0, character: 0 });
  const pending = Promise.withResolvers();
  let document = {};
  const { api, reset } = createEditorApi(context, {
    workerForUri: () => document,
    isSynchronized: () => true,
    documentForUri: () => document,
    request: () => pending.promise,
  });
  const opened = api.createRpcSession(uri);
  document = {};
  context.select(uri, 2, { line: 0, character: 0 });
  pending.resolve({ sessionId: 'stale' });
  try {
    await assert.rejects(opened, /no longer active/);
  } finally {
    reset();
  }
});

test('a late Connect across run replacement cannot start keepalive', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const context = new ProofContext();
  const pending = Promise.withResolvers();
  const worker = {};
  const { api, reset } = createEditorApi(context, {
    workerForUri: () => worker,
    isSynchronized: () => true,
    request: () => pending.promise,
    notify: async () =>
      assert.fail('A retired Connect must not start keepalive'),
  });
  t.after(reset);
  const old = api.createRpcSession(uri);
  reset();
  pending.resolve({ sessionId: 'stale' });
  await assert.rejects(old, /no longer active/);
  t.mock.timers.tick(10_000);
});

test('a late RPC connection cannot attach to a new wire version of the same model', async () => {
  const context = new ProofContext();
  const position = { line: 0, character: 0 };
  context.select(uri, 1, position);
  const pending = Promise.withResolvers();
  const document = { wireVersion: 1 };
  const { api, reset } = createEditorApi(context, {
    workerForUri: () => document,
    isSynchronized: () => true,
    documentForUri: () => document,
    request: () => pending.promise,
  });
  const opened = api.createRpcSession(uri);
  document.wireVersion++;
  context.select(uri, 2, position);
  pending.resolve({ sessionId: 'stale' });
  try {
    await assert.rejects(opened, /no longer active/);
  } finally {
    reset();
  }
});

test('invalidates cached diagnostics, progress, and the RPC session for the same URI', async () => {
  const calls = [];
  const panel = {
    gotServerNotification: async (...args) => {
      calls.push(args);
    },
    sentClientNotification: async (...args) => {
      calls.push(args);
    },
  };
  await resetPanelDocument(panel, uri, 3);
  assert.deepEqual(calls, [
    ['textDocument/publishDiagnostics', { uri, version: 3, diagnostics: [] }],
    [
      '$/lean/fileProgress',
      { textDocument: { uri, version: 3 }, processing: [] },
    ],
    ['textDocument/didClose', { textDocument: { uri } }],
  ]);
});

test('rejects widget source and panel edits before forwarding to the host', async () => {
  const context = new ProofContext();
  context.select(uri, 1, { line: 0, character: 0 });
  const { api } = createEditorApi(context, {
    request: () => assert.fail('Widget source must not reach the server'),
  });
  await assert.rejects(
    api.sendClientRequest(uri, '$/lean/rpc/call', {
      method: 'Lean.Widget.getWidgetSource',
    }),
    /disabled/,
  );
  await assert.rejects(api.insertText('text'), /read-only/);
  await assert.rejects(
    api.applyEdit({ documentChanges: [{ kind: 'delete', uri }] }),
    /read-only/,
  );
  await assert.rejects(
    api.sendClientRequest(uri, '$/lean/rpc/call', {
      method: 'Project.unexpectedRpc',
      textDocument: { uri },
    }),
    /unsupported/i,
  );
  await assert.rejects(
    api.sendClientNotification(uri, 'workspace/didDeleteFiles', {}),
    /unsupported/i,
  );
});

test('allows the built-in goal and message RPC procedures', async (t) => {
  const context = new ProofContext();
  const position = { line: 0, character: 2 };
  context.select(uri, 1, position);
  const { api, sessionId, reset } = await connectedEditor(context, {
    request: async (_, params) => params.method,
  });
  t.after(reset);
  for (const method of [
    'Lean.Widget.getInteractiveGoals',
    'Lean.Widget.getInteractiveDiagnostics',
  ]) {
    assert.equal(
      await api.sendClientRequest(uri, '$/lean/rpc/call', {
        sessionId,
        method,
        position,
        textDocument: { uri },
      }),
      method,
    );
  }
});

test('does not publish a delayed goal as the cursor goal after the cursor moves', async (t) => {
  const context = new ProofContext();
  const position = { line: 0, character: 1 };
  context.select(uri, 1, position);
  const { promise, resolve } = Promise.withResolvers();
  const { api, sessionId, reset } = await connectedEditor(context, {
    request: () => promise,
    receivedGoals: () => assert.fail('The old caret must not receive the goal'),
  });
  t.after(reset);
  const pending = api.sendClientRequest(uri, '$/lean/rpc/call', {
    sessionId,
    method: 'Lean.Widget.getInteractiveGoals',
    textDocument: { uri },
    position,
  });
  context.select(uri, 1, { line: 0, character: 2 });
  resolve({ goals: ['old goal'] });
  assert.deepEqual(await pending, { goals: ['old goal'] });
});

test('rejects a goal query that is dispatched for a previous position', async () => {
  const context = new ProofContext();
  context.select(uri, 1, { line: 0, character: 2 });
  const { api } = createEditorApi(context, {
    workerForUri: () => ({}),
    isSynchronized: () => true,
    isValidPosition: () => true,
    request: () => assert.fail('The stale query must not reach the server'),
  });
  await assert.rejects(
    api.sendClientRequest(uri, '$/lean/plainGoal', {
      textDocument: { uri },
      position: { line: 0, character: 1 },
    }),
    { code: -32801 },
  );
});
