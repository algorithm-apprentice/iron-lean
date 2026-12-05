import assert from 'node:assert/strict';
import test from 'node:test';
import { createLspTracer } from '../src/lsp-trace.mjs';

test('formats messages, compact, and verbose traces, respects id 0 and separate client/server namespaces', () => {
  const tracer = createLspTracer(() => '12:34:56');

  assert.equal(
    tracer.format(
      'send',
      { jsonrpc: '2.0', id: 0, method: 'initialize', params: {} },
      'off',
    ),
    null,
  );

  // Client request id 0 and server request id 0 must not collide.
  assert.equal(
    tracer.format(
      'send',
      {
        jsonrpc: '2.0',
        id: 0,
        method: 'initialize',
        params: { rootUri: 'file:///a' },
      },
      'messages',
    ),
    "[Trace - 12:34:56] Sending request 'initialize' - (0)",
  );
  assert.equal(
    tracer.format(
      'receive',
      {
        jsonrpc: '2.0',
        id: 0,
        method: 'workspace/inlayHint/refresh',
        params: null,
      },
      'messages',
    ),
    "[Trace - 12:34:56] Received request 'workspace/inlayHint/refresh' - (0)",
  );
  assert.equal(
    tracer.format('send', { jsonrpc: '2.0', id: 0, result: null }, 'messages'),
    "[Trace - 12:34:56] Sending response 'workspace/inlayHint/refresh' - (0)",
  );
  assert.equal(
    tracer.format(
      'receive',
      { jsonrpc: '2.0', id: 0, result: { capabilities: {} } },
      'messages',
    ),
    "[Trace - 12:34:56] Received response 'initialize' - (0)",
  );

  // Error responses format distinctly; unknown mid-flight IDs omit method name cleanly.
  assert.equal(
    tracer.format(
      'receive',
      {
        jsonrpc: '2.0',
        id: 99,
        error: { code: -32601, message: 'Method not found' },
      },
      'messages',
    ),
    '[Trace - 12:34:56] Received error response - (99)',
  );
  assert.equal(
    tracer.format(
      'send',
      { jsonrpc: '2.0', method: 'textDocument/didOpen', params: { text: 'x' } },
      'messages',
    ),
    "[Trace - 12:34:56] Sending notification 'textDocument/didOpen'",
  );
  assert.equal(
    tracer.format(
      'receive',
      {
        jsonrpc: '2.0',
        method: '$/lean/fileProgress',
        params: { processing: [] },
      },
      'messages',
    ),
    "[Trace - 12:34:56] Received notification '$/lean/fileProgress'",
  );
});

test('truncates compact and verbose payloads and evicts pending request IDs FIFO at 512 entries', () => {
  const tracer = createLspTracer(() => '01:02:03');
  const huge = 'a'.repeat(5_000);

  const compact = tracer.format(
    'send',
    {
      jsonrpc: '2.0',
      method: 'textDocument/didChange',
      params: { text: huge },
    },
    'compact',
  );
  assert.match(
    compact,
    /^\[Trace - 01:02:03\] Sending notification 'textDocument\/didChange' /,
  );
  const compactPayload = compact.slice(
    "[Trace - 01:02:03] Sending notification 'textDocument/didChange' ".length,
  );
  assert.ok(compactPayload.length <= 240);
  assert.equal(compactPayload.includes('\n'), false);

  const verbose = tracer.format(
    'receive',
    { jsonrpc: '2.0', id: 7, result: { text: huge } },
    'verbose',
  );
  assert.match(verbose, /^\[Trace - 01:02:03\] Received response - \(7\)\n/);
  const verboseBody = verbose.slice(verbose.indexOf('\n') + 1);
  assert.ok(verboseBody.length <= 4_000);
  assert.match(verboseBody, /…$/);

  // FIFO cap at 512 entries: entry 1 evicted when 513th entry is recorded; entry 2 and 513 retained.
  for (let id = 1; id <= 513; id++) {
    tracer.format(
      'send',
      { jsonrpc: '2.0', id, method: `m/${id}` },
      'messages',
    );
  }
  assert.equal(
    tracer.format(
      'receive',
      { jsonrpc: '2.0', id: 1, result: null },
      'messages',
    ),
    '[Trace - 01:02:03] Received response - (1)',
  );
  assert.equal(
    tracer.format(
      'receive',
      { jsonrpc: '2.0', id: 2, result: null },
      'messages',
    ),
    "[Trace - 01:02:03] Received response 'm/2' - (2)",
  );
  assert.equal(
    tracer.format(
      'receive',
      { jsonrpc: '2.0', id: 513, result: null },
      'messages',
    ),
    "[Trace - 01:02:03] Received response 'm/513' - (513)",
  );
});

test('filters top-level and $/lean/rpc/call inner methods matching Lean 4.36 LogConfig semantics', () => {
  const tracer = createLspTracer(() => '09:00:00');
  const filter = {
    enabled: true,
    allowedMethods: [
      'textDocument/hover',
      '$/lean/rpc/call',
      'Lean.Widget.getInteractiveGoals',
    ],
    disallowedMethods: ['Lean.Widget.highlightMatches'],
  };

  // Allowed top-level request + response pass through.
  assert.match(
    tracer.format(
      'send',
      { jsonrpc: '2.0', id: 10, method: 'textDocument/hover', params: {} },
      'messages',
      filter,
    ),
    /textDocument\/hover/,
  );
  assert.match(
    tracer.format(
      'receive',
      { jsonrpc: '2.0', id: 10, result: {} },
      'messages',
      filter,
    ),
    /textDocument\/hover/,
  );

  // Disallowed top-level notification is suppressed.
  assert.equal(
    tracer.format(
      'receive',
      { jsonrpc: '2.0', method: '$/lean/fileProgress', params: {} },
      'messages',
      filter,
    ),
    null,
  );

  // $/lean/rpc/call with allowed inner method passes both request and response.
  assert.match(
    tracer.format(
      'send',
      {
        jsonrpc: '2.0',
        id: 11,
        method: '$/lean/rpc/call',
        params: { method: 'Lean.Widget.getInteractiveGoals' },
      },
      'messages',
      filter,
    ),
    /\$\/lean\/rpc\/call/,
  );
  assert.match(
    tracer.format(
      'receive',
      { jsonrpc: '2.0', id: 11, result: { goals: [] } },
      'messages',
      filter,
    ),
    /\$\/lean\/rpc\/call/,
  );

  // $/lean/rpc/call with non-allowed inner method is suppressed on both request and response.
  assert.equal(
    tracer.format(
      'send',
      {
        jsonrpc: '2.0',
        id: 12,
        method: '$/lean/rpc/call',
        params: { method: 'Lean.Widget.highlightMatches' },
      },
      'messages',
      filter,
    ),
    null,
  );
  assert.equal(
    tracer.format(
      'receive',
      { jsonrpc: '2.0', id: 12, result: {} },
      'messages',
      filter,
    ),
    null,
  );

  // Unknown response ID is suppressed when allowedMethods is non-empty.
  assert.equal(
    tracer.format(
      'receive',
      { jsonrpc: '2.0', id: 999, result: {} },
      'messages',
      filter,
    ),
    null,
  );

  // Empty allowedMethods allows everything except disallowedMethods.
  const disallowOnly = {
    enabled: true,
    allowedMethods: [],
    disallowedMethods: ['Lean.Widget.highlightMatches'],
  };
  assert.match(
    tracer.format(
      'receive',
      { jsonrpc: '2.0', method: '$/lean/fileProgress', params: {} },
      'messages',
      disallowOnly,
    ),
    /fileProgress/,
  );
  assert.equal(
    tracer.format(
      'send',
      {
        jsonrpc: '2.0',
        id: 13,
        method: '$/lean/rpc/call',
        params: { method: 'Lean.Widget.highlightMatches' },
      },
      'messages',
      disallowOnly,
    ),
    null,
  );
});
