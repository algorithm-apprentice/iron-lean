import assert from 'node:assert/strict';

export const symbolSource = `import NavRoot
namespace Outer
namespace Inner
def localSymbol : Nat := navRoot
end Inner
end Outer
`;

export async function verifySymbolNavigation({
  js,
  start,
  dispatch,
  menu,
  eventually,
}) {
  await start();
  await eventually(
    'The two symbol commands are enabled',
    menu,
    (items) => items['go-document-symbol'] && items['go-workspace-symbol'],
  );
  await eventually(
    'The outline contains the actual nested symbols',
    () =>
      js(
        'return document.querySelector("#outline-symbols")?.textContent ?? "";',
      ),
    (text) => /Outer.*Inner.*localSymbol/.test(text),
  );
  await js('window.ironLeanTest.position(4, 19);');
  await eventually(
    'Breadcrumbs follow the declaration and its namespaces',
    () =>
      js(
        'return Array.from(document.querySelectorAll("#breadcrumbs button"), node => node.textContent);',
      ),
    (names) => names.join('/') === 'Outer/Inner/localSymbol',
  );
  await js('document.querySelector("#breadcrumbs button:last-child").click();');
  assert.deepEqual(await js('return window.ironLeanTest.selection();'), {
    anchor: 5,
    active: 16,
  });
  await dispatch('go-document-symbol');
  const options = () =>
    js(
      'return Array.from(document.querySelectorAll("#workbench-picker-results option"), option => option.textContent);',
    );
  await eventually('In-file picker shares the same outline', options, (rows) =>
    rows.includes('localSymbol — Outer › Inner'),
  );
  await js('document.querySelector("#workbench-picker").close();');
  await eventually(
    'The picker releases its modal lease',
    menu,
    (items) => items['go-document-symbol'],
  );
  await js(`const test = window.ironLeanTest;
    test.useFoldingGutterOnly();
    test.symbolAttempts = 0;
    test.indexedRequest = async (method, _params, _signal, send) => {
      const reply = await send();
      if (method !== 'textDocument/documentSymbol') return reply;
      if (++test.symbolAttempts === 1) throw new DOMException('Fixture symbol timeout', 'TimeoutError');
      reply[0].name = 'AfterTimeout';
      return reply;
    };
    test.replace(test.text() + '\\n-- Keep this version while checking');`);
  const symbolAttempts = () => js('return window.ironLeanTest.symbolAttempts;');
  await eventually(
    'The first document-symbol attempt times out',
    symbolAttempts,
    (count) => count >= 1,
  );
  const version = await js('return window.ironLeanTest.proofProgress().wire;');
  await eventually(
    'A transient timeout retries without a model change',
    () => js('return document.querySelector("#outline-symbols").textContent;'),
    (text) => text.includes('AfterTimeout'),
  );
  assert.equal(await symbolAttempts(), 2);
  assert.equal(
    await js('return window.ironLeanTest.proofProgress().wire;'),
    version,
  );
  await js(`const test = window.ironLeanTest;
    test.symbolAttempts = 0;
    test.indexedRequest = async (method, _params, _signal, send) => {
      const reply = await send();
      if (method !== 'textDocument/documentSymbol') return reply;
      test.symbolAttempts++;
      return [];
    };
    test.replace(test.text() + '\\n-- An actual empty reply');`);
  await eventually(
    'An explicit empty outline is not treated as an error',
    () => js('return document.querySelector("#outline-symbols").textContent;'),
    (text) => text === 'No document symbols.',
  );
  assert.equal(await symbolAttempts(), 1);
  await js(
    'window.ironLeanTest.indexedRequest = undefined; window.ironLeanTest.replace(arguments[0]);',
    symbolSource,
  );
  await eventually(
    'The original outline is restored',
    () => js('return document.querySelector("#outline-symbols").textContent;'),
    (text) => text.includes('localSymbol'),
  );
  await js(`const test = window.ironLeanTest;
    test.indexedRequest = async (method, _params, _signal, send) => {
      const reply = await send();
      if (method === 'textDocument/documentSymbol' && Array.isArray(reply) && reply[0]) reply[0].name = 'Restarted';
      return reply;
    };`);
  await dispatch('lean-restart-file');
  await eventually(
    'The same-model worker restart invalidates the outline cache',
    () => js('return document.querySelector("#outline-symbols").textContent;'),
    (text) => text.includes('Restarted'),
  );
  await eventually(
    'The restarted model enables the picker',
    menu,
    (items) => items['go-document-symbol'],
  );
  await dispatch('go-document-symbol');
  await eventually(
    'The in-file picker reads the refreshed outline',
    options,
    (rows) => rows.some((row) => row.includes('Restarted')),
  );
  await js('document.querySelector("#workbench-picker").close();');
  await eventually(
    'The file may be closed',
    menu,
    (items) => items['file-close-editor'],
  );
  await dispatch('file-close-editor');
  await eventually(
    'Workspace symbols are available without an open editor',
    menu,
    (items) => items['go-workspace-symbol'] && !items['file-close-editor'],
  );

  await js(`const test = window.ironLeanTest;
    test.workspaceQueries = [];
    test.indexedRequest = async (method, params, _signal, send) => {
      if (method === 'workspace/symbol') test.workspaceQueries.push({ params });
      const reply = await send();
      if (method === '$/lean/waitForILeans' && !params.uri) {
        return new Promise(resolve => { test.releaseStartupIndex = () => resolve(reply); });
      }
      return reply;
    };`);
  await dispatch('go-workspace-symbol');
  await eventually(
    'The workspace symbol picker opens',
    () => js('return document.querySelector("#workbench-picker")?.open;'),
    Boolean,
  );
  await js(`const query = document.querySelector('#workbench-picker input');
    query.value = 'navBase'; query.dispatchEvent(new Event('input'));`);
  await eventually(
    'The zero-document startup index barrier is in flight',
    () => js('return !!window.ironLeanTest.releaseStartupIndex;'),
    Boolean,
  );
  assert.deepEqual(
    await js('return window.ironLeanTest.workspaceQueries;'),
    [],
  );
  await js('window.ironLeanTest.releaseStartupIndex();');
  await eventually(
    'The indexed source shows up in the picker',
    () =>
      js(`return {
      text: document.querySelector('#workbench-picker-results')?.textContent ?? '',
      status: document.querySelector('#workbench-picker [role=status]').textContent,
      wire: window.ironLeanTest.workspaceQueries,
    };`),
    ({ text }) => text.includes('navBase') && text.includes('NavBase.lean'),
  );
  await js(`window.ironLeanTest.beforeDefinitionOpen = () => new Promise(resolve => { window.ironLeanTest.releaseSymbol = resolve; });
    document.querySelector('#workbench-picker button[value=select]').click();`);
  await eventually(
    'The closed workspace symbol read is held',
    () => js('return !!window.ironLeanTest.releaseSymbol;'),
    Boolean,
  );
  await js(`document.querySelector('#workbench-picker').close();
    window.ironLeanTest.beforeDefinitionOpen = undefined; window.ironLeanTest.releaseSymbol();`);
  assert.equal(
    await js('return document.querySelectorAll("#tabs button").length;'),
    0,
  );
  await eventually(
    'Cancel releases the workspace picker',
    menu,
    (items) => items['go-workspace-symbol'],
  );
  await js('window.ironLeanTest.indexedRequest = undefined;');
  await dispatch('go-workspace-symbol');
  await eventually(
    'A new picker opens',
    () => js('return document.querySelector("#workbench-picker").open;'),
    Boolean,
  );
  await js(`const input = document.querySelector('#workbench-picker input');
    input.value = 'navBase'; input.dispatchEvent(new Event('input'));`);
  await eventually(
    'The live query again locates the closed file',
    options,
    (rows) => rows[0]?.includes('navBase'),
  );
  await js(
    'document.querySelector("#workbench-picker button[value=select]").click();',
  );
  await eventually(
    'The chosen symbol opens the guarded source tab',
    () => js('return window.ironLeanTest.tab()?.relative;'),
    (file) => file === 'Sources/NavBase.lean',
  );
  await eventually(
    'The admitted symbol has synchronized',
    menu,
    (items) => items['go-document-symbol'],
  );
  const uri = await js('return window.ironLeanTest.tab().uri;');
  const root = uri.replace(/NavBase\.lean$/, 'NavRoot.lean');
  const proof = uri.replace(/Sources\/NavBase\.lean$/, 'Proof.lean');
  const result = (name, uri) => ({
    name,
    location: {
      uri,
      range: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 0 },
      },
    },
  });
  const setQuery = (text) =>
    js(
      `const input = document.querySelector('#workbench-picker input');
    input.value = arguments[0]; input.dispatchEvent(new Event('input'));`,
      text,
    );
  const openWorkspace = async () => {
    await eventually(
      'Workspace search becomes available',
      menu,
      (items) => items['go-workspace-symbol'],
    );
    await dispatch('go-workspace-symbol');
    await eventually(
      'A workspace query can be entered',
      () => js('return document.querySelector("#workbench-picker").open;'),
      Boolean,
    );
  };
  await js(`const test = window.ironLeanTest;
    test.heldQueries = [];
    test.indexedRequest = (method, params, _signal, send) => method === 'workspace/symbol'
      ? new Promise(resolve => test.heldQueries.push({ query: params.query, resolve })) : send();`);
  const held = (count) =>
    eventually(
      `Holds ${count} workspace queries`,
      () =>
        js('return window.ironLeanTest.heldQueries.map(({ query }) => query);'),
      (queries) => queries.length === count,
    );
  const settle = (index, reply) =>
    js(
      'window.ironLeanTest.heldQueries[arguments[0]].resolve(arguments[1]);',
      index,
      reply,
    );
  await openWorkspace();
  await setQuery('A');
  await held(1);
  await setQuery('B');
  await held(2);
  await setQuery('A');
  assert.deepEqual(await held(3), ['A', 'B', 'A']);
  await settle(0, [result('Retired A', proof)]);
  await settle(1, [result('Retired B', proof)]);
  assert.deepEqual(await options(), []);
  const current = [result('Root', root), result('Proof', proof)];
  await settle(2, current);
  await eventually(
    'The latest A owns both rows',
    options,
    (rows) => rows.length === 2 && rows[0].startsWith('Root'),
  );

  await js(`const test = window.ironLeanTest;
    test.symbolReads = [];
    test.beforeDefinitionOpen = () => new Promise(resolve => test.symbolReads.push(resolve));`);
  const heldReads = (count) =>
    eventually(
      `Holds ${count} workspace selections`,
      () => js('return window.ironLeanTest.symbolReads.length;'),
      (length) => length === count,
    );
  const clickResult = (index) =>
    js(
      `const select = document.querySelector('#workbench-picker-results');
    select.selectedIndex = arguments[0]; select.dispatchEvent(new Event('change'));
    document.querySelector('#workbench-picker button[value=select]').click();`,
      index,
    );
  await clickResult(0);
  await heldReads(1);
  await setQuery('');
  await js('window.ironLeanTest.symbolReads[0]();');
  assert.deepEqual(await options(), []);
  await setQuery('A');
  await held(4);
  await settle(3, current);
  await eventually(
    'A fresh query restores both choices',
    options,
    (rows) => rows.length === 2,
  );
  await clickResult(0);
  await heldReads(2);
  await clickResult(1);
  await heldReads(3);
  await js('window.ironLeanTest.symbolReads[1]();');
  assert.equal(
    await js('return document.querySelectorAll("#tabs button").length;'),
    2,
  );
  await js(
    'window.ironLeanTest.beforeDefinitionOpen = undefined; window.ironLeanTest.symbolReads[2]();',
  );
  await eventually(
    'Only the latest row can admit its file',
    () => js('return window.ironLeanTest.tab()?.relative;'),
    (file) => file === 'Proof.lean',
  );
  assert.equal(
    await js('return document.querySelectorAll("#tabs button").length;'),
    4,
  );
  await openWorkspace();
  await setQuery('A');
  await held(5);
  await js(
    'window.ironLeanTest.replaceOpenFile("Sources/NavBase.lean", "def navBase : Nat := 8\\n");',
  );
  await settle(4, [result('Stale workspace index', root)]);
  assert.deepEqual(await options(), []);
  console.log(
    'Live document and workspace symbols, restart refresh, and guarded picker navigation passed.',
  );
}
