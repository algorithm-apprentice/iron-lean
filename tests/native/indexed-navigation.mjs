import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clipboard } from './clipboard.mjs';

const baseSource = 'def navBase : Nat := 7\n';
const proofSource = `import NavRoot
def navCaller : String × Nat := ("😀", navRoot)
def shadow (navRoot : Nat) : Nat := navRoot
`;
const rootColumn = proofSource.split('\n')[1].indexOf('navRoot') + 1;

export async function createIndexedNavigationFixture(project, modules = false) {
  await mkdir(join(project, 'Sources'));
  await Promise.all([
    writeFile(
      join(project, 'Proof.lean'),
      modules ? '#check Nat\n' : proofSource,
    ),
    writeFile(
      join(project, 'Sources/NavBase.lean'),
      modules ? `module\npublic ${baseSource}` : baseSource,
    ),
    writeFile(
      join(project, 'Sources/NavRoot.lean'),
      modules
        ? 'module\npublic import NavBase\npublic def navRoot : Nat := navBase\n'
        : 'import NavBase\ndef navRoot : Nat := navBase\n',
    ),
    writeFile(
      join(project, 'lakefile.toml'),
      `name = "IronLeanNavigation"
defaultTargets = ["${modules ? 'NavRoot' : 'Proof'}"]
${modules ? '' : '\n[[lean_lib]]\nname = "Proof"\n'}
[[lean_lib]]
name = "NavRoot"
srcDir = "Sources"
roots = ["NavRoot", "NavBase"${modules ? ', "NavTop"' : ''}]
`,
    ),
  ]);
  if (modules)
    await writeFile(
      join(project, 'Sources/NavTop.lean'),
      `module\npublic ${proofSource}`,
    );
}

export async function verifyModuleNavigation({
  js,
  start,
  dispatch,
  menu,
  eventually,
  clickFile,
}) {
  const rows = () =>
    js(
      `return Array.from(document.querySelectorAll('#navigation-rows .navigation-location'), row => row.textContent);`,
    );
  await start();
  await eventually(
    'The advertised module hierarchy enables both directions and Copy Module Name',
    menu,
    (items) =>
      items['go-module-imports'] &&
      items['go-importing-modules'] &&
      items['go-copy-module-name'],
  );
  assert.equal(await clickFile('Sources/NavRoot.lean'), true);
  await eventually(
    'The middle module is synchronized',
    () =>
      js(`return window.ironLeanTest.tab()?.relative === 'Sources/NavRoot.lean' &&
    window.ironLeanTest.readyForLanguage();`),
    Boolean,
  );
  await dispatch('go-module-imports');
  await eventually(
    'Module prepare finds the real name in a Lake source directory',
    rows,
    (items) => items[0] === 'NavRoot — Sources/NavRoot.lean:1:1',
  );
  await js(
    'document.querySelector("#navigation-rows button[aria-expanded]").click();',
  );
  await eventually(
    'Imports include the public qualifier and base module',
    rows,
    (items) =>
      items.some(
        (text) =>
          text.includes('public') && text.includes('Sources/NavBase.lean'),
      ),
  );
  await dispatch('go-importing-modules');
  await eventually(
    'The reverse hierarchy starts in Imported By',
    () =>
      js(
        'return document.querySelector("#navigation-directions [aria-pressed=true]")?.textContent;',
      ),
    (label) => label === 'Imported By',
  );
  const expand = () =>
    js(
      'document.querySelector("#navigation-rows button[aria-expanded]").click();',
    );
  const refresh = () =>
    js('document.querySelector("#refresh-navigation").click();');
  await js(`const test = window.ironLeanTest;
    test.indexedRequest = async (method, _params, _signal, send) => {
      const reply = await send();
      if (method !== '$/lean/moduleHierarchy/importedBy') return reply;
      return new Promise(resolve => { test.releaseModuleBranch = () => resolve(reply); });
    };`);
  await expand();
  await eventually(
    'A reverse branch is held',
    () => js('return !!window.ironLeanTest.releaseModuleBranch;'),
    Boolean,
  );
  await refresh();
  await eventually(
    'Refresh rebuilds only the root in the active direction',
    () =>
      js(`return document.querySelector('#navigation-directions [aria-pressed=true]')?.textContent === 'Imported By' &&
      document.querySelector('#navigation-rows button[aria-expanded=false]') !== null;`),
    Boolean,
  );
  await js(
    'window.ironLeanTest.indexedRequest = undefined; window.ironLeanTest.releaseModuleBranch();',
  );
  assert.equal((await rows()).length, 1);
  await expand();
  await eventually('Lean names a real importing module', rows, (list) =>
    list.some((text) => text.includes('Sources/NavTop.lean:1:1')),
  );
  await js(`Array.from(document.querySelectorAll('#navigation-rows .navigation-location'))
    .find(button => button.textContent.includes('NavTop')).click();`);
  await eventually(
    'A module opens at its first position',
    () =>
      js(
        `return { file: window.ironLeanTest.tab()?.relative, ...window.ironLeanTest.cursor() };`,
      ),
    ({ file, lineNumber, column }) =>
      file === 'Sources/NavTop.lean' && lineNumber === 1 && column === 1,
  );

  const snapshot = clipboard('snapshot');
  const before = clipboard('read');
  let written;
  try {
    await clickFile('Sources/NavRoot.lean');
    await eventually(
      'The middle module is the copy origin',
      () => js('return window.ironLeanTest.tab()?.relative;'),
      (file) => file === 'Sources/NavRoot.lean',
    );
    const showImports = async () => {
      await dispatch('go-module-imports');
      await eventually('The module root is visible', rows, (list) =>
        list[0]?.startsWith('NavRoot —'),
      );
    };
    await showImports();
    await js(`const test = window.ironLeanTest;
      test.indexedRequest = async (method, _params, _signal, send) => {
        const reply = await send();
        if (method !== '$/lean/prepareModuleHierarchy') return reply;
        return new Promise(resolve => { test.releaseRefreshedRoot = () => resolve(reply); });
      };`);
    await refresh();
    await eventually(
      'The refreshed root is held',
      () => js('return !!window.ironLeanTest.releaseRefreshedRoot;'),
      Boolean,
    );
    await js(`document.querySelector('#close-navigation').click();
      window.ironLeanTest.indexedRequest = undefined; window.ironLeanTest.releaseRefreshedRoot();`);
    assert.deepEqual(await rows(), []);
    await js(`const test = window.ironLeanTest;
      test.indexedRequest = async (method, _params, _signal, send) => {
        const reply = await send();
        if (method !== '$/lean/prepareModuleHierarchy') return reply;
        return new Promise(resolve => { test.releaseModuleCopy = () => resolve(reply); });
      };`);
    await dispatch('go-copy-module-name');
    await eventually(
      'Copy awaits the real module name',
      () => js('return !!window.ironLeanTest.releaseModuleCopy;'),
      Boolean,
    );
    assert.deepEqual(clipboard('read'), before);
    await js(
      'window.ironLeanTest.indexedRequest = undefined; window.ironLeanTest.releaseModuleCopy();',
    );
    written = await eventually(
      'Native Copy Module Name writes the exact name',
      () => clipboard('read'),
      (value) =>
        value.changeCount > before.changeCount && value.text === 'NavRoot',
    );
    await js(`const test = window.ironLeanTest;
      test.indexedRequest = async (method, _params, _signal, send) => {
        const reply = await send();
        if (method !== '$/lean/prepareModuleHierarchy') return reply;
        return new Promise(resolve => { test.releaseStaleCopy = () => resolve(reply); });
      };
      test.staleCopy = test.dispatchCommand('go-copy-module-name');`);
    await eventually(
      'Copy preparation is held before changing tabs',
      () => js('return !!window.ironLeanTest.releaseStaleCopy;'),
      Boolean,
    );
    await clickFile('Proof.lean');
    await eventually(
      'An outside-source-directory Lean file is selected',
      () => js('return window.ironLeanTest.tab()?.relative;'),
      (file) => file === 'Proof.lean',
    );
    await js(
      'window.ironLeanTest.releaseStaleCopy(); window.ironLeanTest.indexedRequest = undefined; return window.ironLeanTest.staleCopy;',
    );
    assert.deepEqual(clipboard('read'), written);
    await dispatch('go-copy-module-name');
    await eventually(
      'Synthetic external names are unavailable',
      () =>
        js('return document.querySelector("#operation-error").textContent;'),
      (text) => text.includes('No Lean module name is available'),
    );
    assert.deepEqual(clipboard('read'), written);
    await js(`document.querySelector('#dismiss-operation-error').click();
      window.ironLeanTest.indexedRequest = (method, params, _signal, send) => method === '$/lean/prepareModuleHierarchy'
        ? { name: 'Bad..Name', uri: params.textDocument.uri } : send();`);
    await dispatch('go-copy-module-name');
    await eventually(
      'Malformed module names are refused with the exact source URI',
      () =>
        js('return document.querySelector("#operation-error").textContent;'),
      (text) => text.includes('No Lean module name is available'),
    );
    assert.deepEqual(clipboard('read'), written);
    const unicode = 'Énergie.α₂';
    const latin1 = Buffer.from(unicode, 'utf8').toString('latin1');
    const previous = written;
    await js(
      `window.ironLeanTest.indexedRequest = (method, params, _signal, send) => method === '$/lean/prepareModuleHierarchy'
      ? { name: arguments[0], uri: params.textDocument.uri } : send();`,
      unicode,
    );
    await dispatch('go-copy-module-name');
    written = await eventually(
      'The locale-conflict fixture receives a clipboard write',
      () => clipboard('read'),
      (value) =>
        value.changeCount > previous.changeCount &&
        [unicode, latin1].includes(value.text),
    );
    assert.equal(
      written.text,
      unicode,
      'The pasteboard receives every Unicode character intact',
    );
  } finally {
    if (written) clipboard('restore', { snapshot, lastWrite: written });
  }
  console.log(
    'Both module directions, refresh ownership, and native Copy Module Name passed.',
  );
}

export async function verifyIndexedNavigation({
  js,
  start,
  dispatch,
  menu,
  eventually,
  clickFile,
  capture,
  appPid,
  switchWindow,
}) {
  const rows = () =>
    js(`return Array.from(document.querySelectorAll('#navigation-results .navigation-location'))
    .map(row => row.textContent);`);
  const caret = () =>
    js(
      `return {file: window.ironLeanTest.tab()?.relative, ...window.ironLeanTest.cursor()};`,
    );
  const visible = () =>
    js('return !document.querySelector("#navigation-results").hidden;');
  const press = async (selector, text, attribute) =>
    assert.equal(
      await js(
        `const button = Array.from(document.querySelectorAll(arguments[0]))
    .find(node => (arguments[2] ? node.getAttribute(arguments[2]) : node.textContent).includes(arguments[1]));
    button?.focus(); button?.click(); return Boolean(button);`,
        selector,
        text,
        attribute,
      ),
      true,
      text,
    );
  const row = (text) => press('#navigation-rows .navigation-location', text);
  const expand = (label) =>
    press('#navigation-rows button[aria-expanded]', label, 'aria-label');
  const direction = (label) => press('#navigation-directions button', label);
  const open = async (file) => {
    assert.equal(await clickFile(file), true);
    await eventually(
      `Opens ${file}`,
      caret,
      (position) => position.file === file,
    );
  };
  const origin = async () => {
    await open('Proof.lean');
    await js('window.ironLeanTest.position(2, arguments[0]);', rootColumn + 1);
  };
  const closed = () =>
    js(
      'return !document.querySelector(\'#tabs button[aria-label="Close Sources/NavRoot.lean"]\');',
    );
  const readFlag = (flag) =>
    js('return Boolean(window.ironLeanTest[arguments[0]]);', flag);
  const incoming = 'callHierarchy/incomingCalls';
  const outgoing = 'callHierarchy/outgoingCalls';
  const referencesMethod = 'textDocument/references';
  assert.equal((await menu())['go-references'], false);
  await start();
  await eventually(
    'Indexed navigation is available',
    menu,
    (items) => items['go-references'] && items['go-call-hierarchy'],
  );
  if (process.argv.includes('--indexed-navigation-focus')) {
    await origin();
    await eventually(
      'The origin can use Show Goal to restore detached focus',
      menu,
      (items) => items['lean-show-goal'],
    );
    await verifyDetachedNavigationFocus({
      js,
      dispatch,
      menu,
      eventually,
      appPid,
      switchWindow,
    });
  }
  await open('Sources/NavBase.lean');
  await origin();
  await js(
    `const test = window.ironLeanTest;
    test.indexTraffic = [];
    test.indexedRequest = async (method, params, _signal, send) => {
      if (method === 'textDocument/documentSymbol') return send();
      test.indexTraffic.push({ step: 'send', method, params });
      const reply = await send();
      test.indexTraffic.push({ step: 'reply', method, params, reply });
      return reply;
    };
    test.beforeDocumentSync = textDocument => {
      if (!textDocument.uri.endsWith('/NavBase.lean')) return;
      test.backgroundVersion = textDocument;
      return new Promise(resolve => { test.releaseWrite = resolve; });
    };
    test.replaceOpenFile('Sources/NavBase.lean', arguments[0]);`,
    `${baseSource}#check navBase\n`,
  );
  await eventually(
    'The dirty second buffer is awaiting write acknowledgment',
    () => readFlag('releaseWrite'),
    Boolean,
  );
  if (process.argv.includes('--indexed-navigation-ax')) {
    execFileSync('/usr/bin/swift', [
      fileURLToPath(new URL('./picker.swift', import.meta.url)),
      '--references-menu',
      String(appPid),
    ]);
  } else await dispatch('go-references');
  await eventually(
    'The results heading is focused while waiting for writes',
    () => js('return document.activeElement.id === "navigation-heading";'),
    Boolean,
  );
  const traffic = () => js('return window.ironLeanTest.indexTraffic;');
  assert.deepEqual(await traffic(), []);
  const version = await js(`window.ironLeanTest.beforeDocumentSync = undefined;
    window.ironLeanTest.releaseWrite(); return window.ironLeanTest.backgroundVersion;`);
  const references = await eventually(
    'Lean finds the imported declaration and its use',
    rows,
    (items) =>
      items.some((text) => text.includes('NavRoot.lean')) &&
      items.some((text) => text.includes(`Proof.lean:2:${rootColumn}`)),
  );
  assert.equal(references.length, 2);
  const log = await traffic();
  const request = log.findIndex(
    (entry) => entry.step === 'send' && entry.method === referencesMethod,
  );
  assert.ok(
    log
      .slice(0, request)
      .some(
        (entry) =>
          entry.step === 'reply' &&
          entry.method === '$/lean/waitForILeans' &&
          entry.params.uri === version.uri &&
          entry.params.version === version.version,
      ),
  );
  assert.deepEqual(log[request].params.position, {
    line: 1,
    character: rootColumn,
  });
  assert.equal(log[request].params.context.includeDeclaration, true);
  await row(`Proof.lean:2:${rootColumn}`);
  assert.deepEqual(await js('return window.ironLeanTest.selection();'), {
    anchor: rootColumn,
    active: rootColumn + 'navRoot'.length,
  });
  assert.equal(await visible(), false);

  await origin();
  await dispatch('go-call-hierarchy');
  await eventually('Lean prepares navRoot', rows, (list) =>
    list[0]?.startsWith('navRoot —'),
  );
  await expand('Expand navRoot');
  await eventually(
    'Incoming includes the caller and its use site',
    rows,
    (list) =>
      list.some((text) => text.startsWith('navCaller —')) &&
      list.includes(`Call site — Proof.lean:2:${rootColumn}`),
  );
  await direction('Outgoing');
  await expand('Expand navRoot');
  await eventually(
    'Outgoing lists the callee and the parent file as its call site',
    rows,
    (list) =>
      list.some((text) => text.startsWith('navBase —')) &&
      list.includes('Call site — Sources/NavRoot.lean:2:22'),
  );
  const wire = await traffic();
  const { reply } = wire.find(
    (event) =>
      event.step === 'reply' &&
      event.method === 'textDocument/prepareCallHierarchy',
  );
  for (const method of [incoming, outgoing]) {
    const sent = wire.find(
      (event) => event.step === 'send' && event.method === method,
    );
    assert.ok(sent.params.item.data);
    assert.deepEqual(sent.params.item, reply[0]);
  }

  await js(
    `const test = window.ironLeanTest;
    test.branchReplies = [];
    test.indexedRequest = async (method, _params, _signal, send) => {
      const reply = await send();
      if (method !== arguments[0]) return reply;
      return new Promise(resolve => test.branchReplies.push(stale => {
        if (stale) reply[0].from.name = 'stale caller';
        resolve(reply);
      }));
    };`,
    incoming,
  );
  await direction('Incoming');
  await expand('Expand navRoot');
  const held = (count) =>
    eventually(
      `Holds ${count} separate branch replies`,
      () => js('return window.ironLeanTest.branchReplies.length;'),
      (length) => length === count,
    );
  await held(1);
  await direction('Outgoing');
  await direction('Incoming');
  await expand('Expand navRoot');
  await held(2);
  await expand('Collapse navRoot');
  await expand('Expand navRoot');
  await held(3);
  await js(
    'window.ironLeanTest.branchReplies.forEach((settle, i) => settle(i < 2));',
  );
  await eventually(
    'Only the current branch can populate the tree',
    rows,
    (list) =>
      list.length === 3 && list.some((text) => text.includes('navCaller')),
  );
  assert.equal(
    (await rows()).some((text) => text.includes('stale caller')),
    false,
  );
  await row('Call site — Proof.lean');

  await origin();
  await dispatch('go-references');
  await eventually('References include the closed source', rows, (list) =>
    list.some((text) => text.includes('NavRoot.lean')),
  );
  await js(`const test = window.ironLeanTest;
    test.beforeDefinitionOpen = () => new Promise(resolve => { test.releaseRow = resolve; });
    test.beforeFileActivation = () => new Promise(resolve => { test.releaseFile = resolve; });`);
  await row('NavRoot.lean');
  await eventually(
    'The row has a held target read',
    () => readFlag('releaseRow'),
    Boolean,
  );
  assert.equal(await clickFile('Sources é/Scratch.lean'), true);
  await eventually(
    'The newer pending Explorer open retires the pane',
    async () => (await readFlag('releaseFile')) && !(await visible()),
    Boolean,
  );
  await js(
    'window.ironLeanTest.releaseRow(); window.ironLeanTest.beforeDefinitionOpen = undefined;',
  );
  assert.equal(await closed(), true);
  assert.equal((await caret()).file, 'Proof.lean');
  await js(
    'window.ironLeanTest.releaseFile(); window.ironLeanTest.beforeFileActivation = undefined;',
  );
  await eventually(
    'Explorer owns activation',
    caret,
    ({ file }) => file === 'Sources é/Scratch.lean',
  );

  await origin();
  const invalid =
    await js(`const uri = window.ironLeanTest.tab().uri.replace(/Proof.lean$/, 'Sources/NavRoot.lean');
    return [{ uri, range: { start: { line: 900, character: 0 }, end: { line: 900, character: 1 } } }];`);
  const inject = (reply) =>
    js(
      `window.ironLeanTest.indexedRequest = (method, _params, _signal, send) =>
    method === arguments[0] ? arguments[1] : send();`,
      referencesMethod,
      reply,
    );
  const message = () =>
    js('return document.querySelector("#navigation-message").textContent;');
  await inject(invalid);
  await dispatch('go-references');
  await eventually(
    'Opened results await target validation',
    rows,
    (list) => list.length === 1,
  );
  await row('NavRoot.lean');
  await eventually(
    'Invalid location is refused at admission',
    message,
    (text) => /could not open/i.test(text),
  );
  assert.ok(await closed());
  assert.deepEqual(await caret(), {
    file: 'Proof.lean',
    lineNumber: 2,
    column: rootColumn + 1,
  });
  await inject([]);
  await dispatch('go-references');
  await eventually(
    'A current empty result is explicit',
    message,
    (text) => text === 'No references found.',
  );
  await dispatch('view-problems');
  await eventually(
    'Problems replaces Navigation Results',
    () =>
      js(`return document.querySelector('#navigation-results').hidden &&
    !document.querySelector('#lean-problems').hidden;`),
    Boolean,
  );

  await js(
    `window.ironLeanTest.indexedRequest = (method, _params, _signal, send) => method === arguments[0]
    ? new Promise(resolve => { window.ironLeanTest.releaseReferences = resolve; }) : send();`,
    referencesMethod,
  );
  await dispatch('go-references');
  await eventually(
    'The initial reply is held',
    () => readFlag('releaseReferences'),
    Boolean,
  );
  await js(
    'window.ironLeanTest.replaceOpenFile("Sources/NavBase.lean", arguments[0]);',
    baseSource,
  );
  await eventually(
    'Editing an indexed buffer retires the pane',
    visible,
    (shown) => !shown,
  );
  await js(
    'window.ironLeanTest.releaseReferences(arguments[0]); window.ironLeanTest.indexedRequest = undefined;',
    invalid,
  );
  assert.deepEqual(await rows(), []);

  await js('return window.ironLeanTest.resize(840, 600);');
  for (const dark of [true, false]) {
    await js('return window.ironLeanTest.appearance(arguments[0]);', dark);
    await dispatch('go-references');
    await eventually(
      'The compact panel leaves space for the editor',
      () =>
        js(`return {
      panel: document.querySelector('#navigation-results').getBoundingClientRect().height,
      editor: document.querySelector('#editor').getBoundingClientRect().height,
      color: document.documentElement.style.colorScheme,
    };`),
      ({ panel, editor, color }) =>
        panel > 0 &&
        panel <= 150 &&
        editor > 240 &&
        color === (dark ? 'dark' : 'light'),
    );
    await eventually(
      'Compact references contain the caller',
      rows,
      (list) => list.length === 2,
    );
    await capture(dark ? 'references-dark' : 'references-light');
    await dispatch('view-lean-output');
    await eventually(
      'Lean Output replaces Navigation Results',
      () =>
        js(`return document.querySelector('#navigation-results').hidden &&
      !document.querySelector('#lean-output').hidden;`),
      Boolean,
    );
  }
  await origin();
  await js(`const test = window.ironLeanTest;
    test.beforeDocumentSync = () => new Promise(resolve => { test.releaseActiveWrite = resolve; });
    test.replace(test.text() + '\\n-- Edited at the same origin');`);
  await eventually(
    'The active document write is held',
    () => readFlag('releaseActiveWrite'),
    Boolean,
  );
  await eventually(
    'Indexed navigation is enabled even while the active write is in flight',
    menu,
    (items) =>
      items['go-references'] &&
      items['go-call-hierarchy'] &&
      !items['go-definition'],
  );
  await js(
    'window.ironLeanTest.beforeDocumentSync = undefined; window.ironLeanTest.releaseActiveWrite();',
  );
  await origin();

  await js(`const test = window.ironLeanTest;
    test.indexedRequest = (method, params, signal, send) => {
      if (method !== '$/lean/waitForILeans') return send();
      if (params.uri.endsWith('/NavBase.lean')) return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => { test.cancelledSibling = true; reject(signal.reason); }, { once: true });
      });
      return Promise.reject(Error('Fixture index failure'));
    };`);
  await dispatch('go-references');
  await eventually(
    'A failed wait cancels its sibling and leaves the error visible',
    async () => ({
      cancelled: await readFlag('cancelledSibling'),
      text: await message(),
    }),
    ({ cancelled, text }) =>
      cancelled && text.includes('Fixture index failure'),
  );
  await js(`window.ironLeanTest.indexedRequest = async (method, _params, _signal, send) => {
    const reply = await send();
    return method === 'callHierarchy/incomingCalls' ? Array.from({length: 500}, () => reply[0]) : reply;
  };`);
  await dispatch('go-call-hierarchy');
  await eventually('The bounded tree has a root', rows, (list) =>
    list[0]?.startsWith('navRoot —'),
  );
  await expand('Expand navRoot');
  const truncated = () =>
    js('return !document.querySelector("#navigation-limit").hidden;');
  await eventually(
    'The active branch reports omitted results',
    truncated,
    Boolean,
  );
  assert.equal((await rows()).length, 500);
  await expand('Collapse navRoot');
  assert.equal(await truncated(), false);

  await js(
    `window.ironLeanTest.beforeStopLean = () => new Promise(resolve => { window.ironLeanTest.releaseShutdown = resolve; });`,
  );
  await dispatch('lean-stop');
  await eventually(
    'Native shutdown is held after retiring Lean',
    () => readFlag('releaseShutdown'),
    Boolean,
  );
  assert.equal(await visible(), false);
  await js(
    'window.ironLeanTest.beforeStopLean = undefined; window.ironLeanTest.releaseShutdown();',
  );
  await eventually(
    'Stop disables indexed navigation',
    menu,
    (items) => !items['go-references'] && !items['go-call-hierarchy'],
  );
  await js(
    'window.ironLeanTest.omitCapabilities = ["referencesProvider", "callHierarchyProvider"];',
  );
  await start();
  await eventually(
    'Lean is ready without indexed navigation capabilities',
    menu,
    (items) =>
      items['go-definition'] &&
      !items['go-references'] &&
      !items['go-call-hierarchy'],
  );
  console.log(
    'Indexed references and call hierarchy, stale result ownership, and compact layout passed.',
  );
}

async function verifyDetachedNavigationFocus({
  js,
  dispatch,
  menu,
  eventually,
  appPid,
  switchWindow,
}) {
  const detached = 'infoview';
  const main = 'main';
  const focus = () => js('return document.hasFocus();');

  await dispatch('view-detach-infoview');
  await eventually(
    'InfoView detaches',
    () => js('return window.ironLeanTest.infoviewPresentation();'),
    (presentation) => presentation === 'detached',
  );
  const keys = [
    [
      'Shift-F12',
      '--find-references',
      '#navigation-results',
      '#navigation-heading',
      'References',
    ],
    [
      'Shift-Command-P',
      '--command-palette',
      '#workbench-picker',
      '#workbench-picker input',
      'Command Palette',
    ],
  ];
  for (const [index, [label, key, surface, target, title]] of keys.entries()) {
    if (index > 0) await dispatch('lean-show-goal');
    await switchWindow(detached);
    await eventually(
      `Detached InfoView is the key window before ${label}`,
      focus,
      Boolean,
    );
    await switchWindow(main);
    assert.equal(await focus(), false);

    execFileSync(
      '/usr/bin/swift',
      [
        fileURLToPath(new URL('./ime.swift', import.meta.url)),
        String(appPid),
        key,
      ],
      { stdio: 'inherit' },
    );
    await eventually(
      `${label} focuses ${title} in the main window`,
      () =>
        js(
          `const [surfaceSelector, focusSelector] = arguments;
        const view = document.querySelector(surfaceSelector);
        return { visible: view instanceof HTMLDialogElement ? view.open : !view.hidden,
          title: view.querySelector('h2').textContent,
          focused: document.hasFocus(),
          target: document.activeElement.matches(focusSelector) };`,
          surface,
          target,
        ),
      (state) =>
        state.visible && state.title === title && state.focused && state.target,
    );
    await js(
      `const view = document.querySelector(arguments[0]);
      if (view instanceof HTMLDialogElement) view.close();
      else view.querySelector('#close-navigation').click();`,
      surface,
    );
  }
  await eventually(
    'The palette releases the workbench transition',
    menu,
    (items) => items['view-detach-infoview'],
  );
  await dispatch('view-detach-infoview');
  await eventually(
    'The workbench retains focus when InfoView docks again',
    () =>
      js(`return document.hasFocus() && Boolean(document.activeElement.closest('#editor')) &&
      window.ironLeanTest.infoviewPresentation().startsWith('docked-');`),
    Boolean,
  );
}
