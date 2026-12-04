import assert from 'node:assert/strict';
import {
  mkdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const child = 'Group/Child Project';
const childFile = 'Sources/ChildOnly.lean';
const lateFile = 'Late/Late.lean';
const missing = 'leanprover/lean4:v4.35.0';
const installed = 'leanprover/lean4:v4.36.0';

export async function createNestedProjectFixture(project) {
  const root = join(project, child);
  await Promise.all(
    ['Sources', 'Late'].map((directory) =>
      mkdir(join(root, directory), { recursive: true }),
    ),
  );
  const source = await readFile(join(project, 'Proof.lean'), 'utf8');
  await Promise.all([
    writeFile(join(root, 'lakefile.toml'), 'name = "ChildProject"\n'),
    writeFile(join(root, 'lean-toolchain'), `${missing}\n`),
    writeFile(join(root, childFile), source),
    writeFile(join(root, lateFile), 'example : True := trivial\n'),
    writeFile(join(root, 'Other.lean'), 'def other := 1\n'),
  ]);
}

export async function verifyNestedProjects({
  js,
  start,
  dispatch,
  menu,
  eventually,
  project,
  elanHome,
  source,
  clickFile,
  state,
  hasGoals,
}) {
  const click = (selector) =>
    js('document.querySelector(arguments[0]).click();', selector);
  const dialogOpen = (id) =>
    js('return document.getElementById(arguments[0]).open;', id);
  const currentId = () => js('return window.ironLeanTest.projectId();');
  const session = () => js('return window.ironLeanTest.serverSession();');
  const text = () => js('return window.ironLeanTest.text();');
  const status = async () => (await state()).status;
  const error = () =>
    js(`return document.querySelector('#operation-error').textContent;`);
  const waitMenu = (id) =>
    eventually(`Enables ${id}`, menu, (items) => items[id]);
  const ready = () =>
    eventually(
      'The selected source is synchronized',
      () =>
        js(
          'return window.ironLeanTest.readyForLanguage() && window.ironLeanTest.leanAvailable();',
        ),
      Boolean,
    );
  const open = async (relative) => {
    assert.equal(await clickFile(relative), true);
    await eventually(
      `Selects ${relative}`,
      () => js('return window.ironLeanTest.tab()?.relative;'),
      (result) => result === relative,
    );
  };
  const invoke = (command, payload) =>
    js(
      `return window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1])
    .then(() => null, String);`,
      command,
      payload,
    );
  const root = await realpath(join(project, child));
  const pin = join(root, 'lean-toolchain');
  const childUri = pathToFileURL(join(root, childFile)).href;
  const lateUri = pathToFileURL(join(root, lateFile)).href;
  const otherUri = pathToFileURL(join(root, 'Other.lean')).href;
  const childButton = '#files button[data-nested-project]';
  const openChild = () => click(childButton);

  assert.deepEqual(
    await js(
      'return Array.from(document.querySelectorAll("#files [data-nested-project]"), node => node.dataset.nestedProject);',
    ),
    [child],
  );
  assert.equal(await clickFile(`${child}/${childFile}`), false);
  const outer = await currentId();
  assert.match(
    await invoke('read_workspace_file', {
      id: outer,
      relative: `${child}/${childFile}`,
    }),
    /boundary|nested|not admitted/i,
  );
  await dispatch('go-file');
  await eventually(
    'The outer file picker opens',
    () => dialogOpen('workbench-picker'),
    Boolean,
  );
  await js(`const input = document.querySelector('#workbench-picker input');
    input.value = 'ChildOnly'; input.dispatchEvent(new Event('input'));`);
  await eventually(
    'Quick Open cannot find child sources in the outer project',
    () =>
      js(
        'return document.querySelector("#workbench-picker [role=status]").textContent;',
      ),
    (value) => /No matching project files/.test(value),
  );
  await click('#workbench-picker button[value=cancel]');
  await js('window.ironLeanTest.position(2, 14);');
  await start();
  await eventually('The outer project checks its own proof', state, hasGoals);
  const outerSession = await session();
  assert.match(
    await invoke('send_lean', {
      session: outerSession,
      message: {
        jsonrpc: '2.0',
        method: 'textDocument/didOpen',
        params: {
          textDocument: {
            uri: childUri,
            languageId: 'lean4',
            version: 1,
            text: source,
          },
        },
      },
    }),
    /boundary|nested|not admitted/i,
  );

  const draft = `${source}\n-- Retained outer draft\n`;
  await js(
    'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(2, 14);',
    draft,
  );
  await openChild();
  await eventually(
    'Switching checks unsaved text',
    () => dialogOpen('unsaved'),
    Boolean,
  );
  await click('#unsaved button[value=cancel]');
  await waitMenu('lean-restart');
  assert.equal(await currentId(), outer);
  assert.equal(await text(), draft);
  assert.equal(await session(), outerSession);

  await openChild();
  await eventually(
    'A pending candidate waits for the discard choice',
    () => dialogOpen('unsaved'),
    Boolean,
  );
  await rm(pin);
  await click('#unsaved button[value=discard]');
  await eventually(
    'A vanished child pin stops the swap before shutdown',
    error,
    (value) => /lean-toolchain|configuration/i.test(value),
  );
  await waitMenu('lean-restart');
  assert.equal(await currentId(), outer);
  assert.equal(await session(), outerSession);
  assert.equal(await text(), draft);
  await writeFile(pin, `${missing}\n`);
  await openChild();
  await eventually(
    'The restored child can be selected',
    () => dialogOpen('unsaved'),
    Boolean,
  );
  await click('#unsaved button[value=discard]');
  await eventually(
    'The child becomes the active workspace',
    currentId,
    (value) => value !== outer,
  );
  assert.equal(await session(), null);
  assert.equal(await readFile(join(project, 'Proof.lean'), 'utf8'), source);
  await open(childFile);
  await eventually(
    'The child requires its own trust',
    () => dialogOpen('trust-dialog'),
    Boolean,
  );
  assert.match(
    await js(
      'return document.querySelector("#trust-project-path").textContent;',
    ),
    /Child Project$/,
  );

  const hold = join(elanHome, 'hold-preflight');
  await writeFile(hold, '');
  try {
    await start();
    await eventually(
      'Elan preflight is held in the child root',
      () => readFile(join(elanHome, 'preflight-started'), 'utf8'),
      (path) => path === root,
    );
    await rm(pin);
    await rm(hold);
    await eventually(
      'The preflight cannot use the parent declaration',
      status,
      (value) =>
        /lean-toolchain|toolchain declaration/i.test(value) &&
        !value.includes('Checking'),
    );
    await waitMenu('lean-start');
    assert.equal(await session(), null);
  } finally {
    await rm(hold, { force: true });
    await writeFile(pin, `${missing}\n`);
  }
  await start();
  await eventually(
    'The child offers only its own missing toolchain',
    status,
    (value) => value.includes(`Toolchain required: ${missing}`),
  );
  await waitMenu('project-select-toolchain');
  await dispatch('project-select-toolchain');
  await eventually(
    'The installed pin is available for the child',
    () =>
      js(`return document.querySelector('#workbench-picker').open &&
    document.querySelector('#workbench-picker-results').selectedOptions[0]?.textContent;`),
    (value) => value?.startsWith?.(installed),
  );
  await click('#workbench-picker button[value=select]');
  await eventually(
    'The guarded write updates only the child pin',
    () => readFile(pin, 'utf8'),
    (value) => value === `${installed}\n`,
  );
  assert.equal(
    await readFile(join(project, 'lean-toolchain'), 'utf8'),
    `${installed}\n`,
  );
  await assert.rejects(readFile(join(elanHome, 'install-started')), {
    code: 'ENOENT',
  });
  const outsideConfig = join(project, 'OutsideLakeConfig.lean');
  const linkedConfig = join(root, 'lakefile.lean');
  const preflightStarted = join(elanHome, 'preflight-started');
  await writeFile(
    outsideConfig,
    'import Lake\nopen Lake DSL\npackage ChildProject\n',
  );
  await rm(preflightStarted);
  await writeFile(hold, '');
  try {
    await start();
    await eventually(
      'Elan is checking the installed pin',
      () => readFile(preflightStarted, 'utf8'),
      (path) => path === root,
    );
    await symlink(outsideConfig, linkedConfig);
    await rm(hold);
    await eventually(
      'A preferred linked Lakefile blocks launch after preflight',
      status,
      (value) => /lakefile\.lean/i.test(value),
    );
    await waitMenu('lean-start');
    assert.equal(await session(), null);
  } finally {
    await rm(hold, { force: true });
    await rm(linkedConfig, { force: true });
  }
  await js(
    'window.ironLeanTest.documentTraffic = []; window.ironLeanTest.position(2, 14);',
  );
  await start();
  await eventually('The child checks its own proof', state, hasGoals);
  const opened = await js(
    `return window.ironLeanTest.documentTraffic.filter(message => message.method === 'textDocument/didOpen').map(message => message.uri);`,
  );
  assert.deepEqual(opened, [childUri]);

  await js(
    `const [child, other] = arguments;
    window.ironLeanTest.codeActionReply = () => [{ title: 'Review scoped edit', kind: 'quickfix', edit: { changes:
      Object.fromEntries([child, other].map(uri => [uri, [{ range: { start: {line: 0, character: 0}, end: {line: 0, character: 0} }, newText: '-- previewed\\n' }]])) } }];`,
    childUri,
    otherUri,
  );
  await open('Other.lean');
  await ready();
  await eventually(
    'The mixed edit starts from a fully checked source',
    () => js('return window.ironLeanTest.proofProgress();'),
    ({ wire, last }) =>
      last?.textDocument?.uri === otherUri &&
      last.textDocument.version === wire &&
      last.processing?.length === 0,
  );
  await js(
    'window.ironLeanTest.position(1, 1); return window.ironLeanTest.editorAction("editor.action.quickFix");',
  );
  await eventually(
    'Monaco offers the mixed edit',
    () =>
      js(`const item = [...document.querySelectorAll('.action-widget .monaco-list-row.action')].find(row => row.textContent.includes('Review scoped edit'));
    item?.click(); return Boolean(item);`),
    Boolean,
  );
  await eventually(
    'A mixed edit waits for review',
    () => dialogOpen('workspace-edit-preview'),
    Boolean,
  );
  const childBoundary = join(root, 'Sources/lean-toolchain');
  await writeFile(childBoundary, `${missing}\n`);
  await click('#workspace-edit-preview button[value=apply]');
  await eventually(
    'A newly foreign edit target prevents all changes',
    error,
    (value) => /boundary|nested/i.test(value),
  );
  assert.equal(await text(), 'def other := 1\n');
  await click(`#tabs button[aria-label=${JSON.stringify(childFile)}]`);
  assert.equal(await text(), source);
  await js('window.ironLeanTest.replace(arguments[0]);', draft);
  await eventually(
    'A direct change cannot sync into the former owner',
    status,
    (value) => /boundary|nested/i.test(value),
  );
  assert.equal(await text(), draft);
  await rm(childBoundary);
  await start();
  await ready();

  await js(
    `const [uri] = arguments;
    const test = window.ironLeanTest;
    test.sendLeanMessage = (message, send) => {
      if (message.params?.textDocument?.uri !== uri) return send();
      if (message.method === 'textDocument/didOpen') return new Promise((resolve, reject) => {
        test.attemptScopedOpen = () => send().then(resolve, error => {
          test.scopedOpenError = String(error);
          test.acknowledgeScopedOpen = () => reject(error);
        });
      });
      if (message.method === 'textDocument/didChange') return send().catch(error => {
        test.scopedChangeError = String(error); throw error;
      });
      return send();
    };`,
    lateUri,
  );
  await open(lateFile);
  await eventually(
    'The native open is held before the queue dispatches it',
    () => js('return !!window.ironLeanTest.attemptScopedOpen;'),
    Boolean,
  );
  const lateDraft = '-- Queued proof draft\nexample : True := trivial\n';
  await js('window.ironLeanTest.replace(arguments[0]);', lateDraft);
  const lateBoundary = join(root, 'Late/lakefile.toml');
  await writeFile(lateBoundary, 'name = "Late"\n');
  await js('return window.ironLeanTest.attemptScopedOpen();');
  assert.match(
    await js('return window.ironLeanTest.scopedOpenError;'),
    /boundary|nested/i,
  );
  await rm(lateBoundary);
  await js('window.ironLeanTest.acknowledgeScopedOpen();');
  await eventually(
    'A queued change cannot follow a refused open',
    () => js('return window.ironLeanTest.scopedChangeError;'),
    (value) => /not open|has not opened/i.test(value),
  );
  assert.equal(await text(), lateDraft);
  console.log(
    'Nested Lean roots keep their own project, trust, and document synchronization.',
  );
}
