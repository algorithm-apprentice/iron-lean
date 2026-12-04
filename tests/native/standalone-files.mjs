import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createNestedProjectFixture } from './nested-projects.mjs';

const installed = 'leanprover/lean4:v4.36.0';
const missing = 'leanprover/lean4:v4.35.0';
const command = 'file-open-lean-file';
const child = 'Group/Child Project';
const childFile = 'Sources/ChildOnly.lean';

export async function createStandaloneFixture(project, sandbox) {
  await createNestedProjectFixture(project);
  await writeFile(join(project, child, 'lean-toolchain'), `${installed}\n`);
  const source = await readFile(join(project, 'Proof.lean'), 'utf8');
  const outside = join(sandbox, 'Standalone Files');
  const dependency = join(outside, '.lake/packages/Dep');
  const scoped = join(outside, 'Pinned/Part');
  await Promise.all(
    [dependency, scoped].map((path) => mkdir(path, { recursive: true })),
  );
  await Promise.all([
    writeFile(join(outside, 'Plain.lean'), source),
    writeFile(join(outside, 'Sibling.lean'), 'def sibling := 2\n'),
    writeFile(join(dependency, 'Dep.lean'), 'def dependency := 1\n'),
    writeFile(join(outside, 'Pinned/lean-toolchain'), `${missing}\n`),
    writeFile(join(scoped, 'NeedPin.lean'), source),
  ]);
  await symlink(join(outside, 'Plain.lean'), join(outside, 'Linked.lean'));
  const trap = join(sandbox, 'lake-test-trap');
  await writeFile(
    trap,
    `#!/bin/sh
case "$PWD" in
  *'Standalone Files'*) printf '%s' "$*" > "$IRON_LEAN_LAKE_TRAP_LOG" ;;
esac
exec "$IRON_LEAN_STANDALONE_TEST_SYSROOT/bin/lake" "$@"
`,
    { mode: 0o700 },
  );
  return trap;
}

export async function verifyStandaloneFiles({
  js,
  dispatch,
  menu,
  eventually,
  project,
  elanHome,
  source,
  state,
  hasGoals,
  start,
  sysroot,
  appPid,
  processes,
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
  const open = (path) =>
    js('void window.ironLeanTest.openLeanFile(arguments[0]);', path);
  const selected = (relative) =>
    eventually(
      `The editor opens ${relative}`,
      () => js('return window.ironLeanTest.tab()?.relative;'),
      (value) => value === relative,
    );
  const owned = (path) =>
    eventually(
      'The expected workspace is active',
      () => js('return document.querySelector("#project").title;'),
      (value) => value === path,
    );
  const guard = (name, args) =>
    js(
      `return window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1]).then(() => null, String);`,
      name,
      args,
    );

  assert.equal(
    (await menu())[command],
    true,
    'File menu exposes the standalone entry point',
  );
  await dispatch('view-command-palette');
  await eventually(
    'The palette is open',
    () => dialogOpen('workbench-picker'),
    Boolean,
  );
  await js(`const query = document.querySelector('#workbench-picker input');
    query.value = 'Open Lean File'; query.dispatchEvent(new Event('input'));`);
  await eventually(
    'The palette lists the native file command',
    () =>
      js(
        'return document.querySelector("#workbench-picker-results").textContent;',
      ),
    (value) => value.includes('Open Lean File…'),
  );
  await js('document.querySelector("#workbench-picker").close();');
  await waitMenu(command);
  const childRoot = await realpath(join(project, child));
  await open(join(childRoot, childFile));
  await selected(childFile);
  await owned(childRoot);
  await eventually(
    'The selected source requires the child project trust',
    () => dialogOpen('trust-dialog'),
    Boolean,
  );
  await js('window.ironLeanTest.position(2, 14);');
  await start();
  await eventually(
    'Opening a file in a child checks with its Lake project',
    state,
    hasGoals,
  );
  const childId = await currentId();
  const firstChildSession = await session();
  const otherFile = join(childRoot, 'Other.lean');
  await js(
    `const test = window.ironLeanTest;
    test.sendLeanMessage = (message, send) => {
      if (message.method !== 'textDocument/didOpen' || message.params.textDocument.uri !== arguments[0]) return send();
      return new Promise((resolve, reject) => {
        test.releaseOtherOpen = () => send().then(resolve, reject);
      });
    };`,
    pathToFileURL(otherFile).href,
  );
  await open(otherFile);
  await selected('Other.lean');
  await eventually(
    'The new tab is visible with its write still held',
    () => js('return Boolean(window.ironLeanTest.releaseOtherOpen);'),
    Boolean,
  );
  assert.equal(await currentId(), childId);
  assert.equal(await session(), firstChildSession);
  const savedWhileOpening =
    'def other := 1\n-- Save while didOpen is pending\n';
  await js('window.ironLeanTest.replace(arguments[0]);', savedWhileOpening);
  await waitMenu('file-save');
  assert.equal((await menu())['file-close-window'], true);
  await dispatch('file-save');
  await eventually(
    'Save does not wait for Lean to read the new tab',
    () => readFile(otherFile, 'utf8'),
    (value) => value === savedWhileOpening,
  );
  await waitMenu('lean-stop');
  await dispatch('lean-stop');
  await eventually(
    'Stop Lean finishes before the held open is released',
    status,
    (value) => value === 'Lean stopped.',
  );
  await waitMenu('lean-start');
  assert.equal(await session(), null);
  await js(`const test = window.ironLeanTest;
    delete test.sendLeanMessage;
    return test.releaseOtherOpen().then(() => new Promise(resolve => setTimeout(resolve, 0)));`);
  assert.equal(await status(), 'Lean stopped.');
  assert.equal(await error(), '');
  assert.equal(await session(), null);
  assert.equal(await text(), savedWhileOpening);

  await start();
  await waitMenu('lean-restart');
  const childSession = await session();
  assert.equal(await currentId(), childId);
  assert.notEqual(childSession, firstChildSession);

  const outside = await realpath(join(dirname(project), 'Standalone Files'));
  const plain = join(outside, 'Plain.lean');
  const original = join(outside, 'Original.lean');
  const oldDraft = 'def other := 1\n-- Keep the existing Lake draft\n';
  await js('window.ironLeanTest.replace(arguments[0]);', oldDraft);
  await open(plain);
  await eventually(
    'Opening a different file protects the previous draft',
    () => dialogOpen('unsaved'),
    Boolean,
  );
  await rename(plain, original);
  await writeFile(plain, `${source}\n-- Replaced during confirmation\n`);
  await click('#unsaved button[value=discard]');
  await eventually(
    'An externally replaced leaf cancels the switch',
    error,
    (value) => /admitted|replaced|selected file/i.test(value),
  );
  await waitMenu('lean-restart');
  assert.equal(await currentId(), childId);
  assert.equal(await session(), childSession);
  assert.equal(await text(), oldDraft);
  await rm(plain);
  await rename(original, plain);
  await click('#dismiss-operation-error');

  if (process.argv.includes('--standalone-picker-ax')) {
    const picker = (...args) =>
      execFileSync(
        '/usr/bin/swift',
        [
          fileURLToPath(new URL('./picker.swift', import.meta.url)),
          '--lean-file-picker',
          String(appPid),
          ...args,
        ],
        {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'inherit'],
          timeout: 30_000,
        },
      ).trim();
    assert.equal(picker(), 'cancelled');
    await waitMenu(command);
    assert.equal(await currentId(), childId);
    const linked = picker(join(outside, 'Linked.lean'));
    assert.ok(['confirmed', 'link disabled'].includes(linked));
    await waitMenu(command);
    assert.equal(await currentId(), childId);
    if (linked === 'confirmed') {
      await eventually(
        'The host refuses the linked leaf returned by the native panel',
        error,
        (value) => /symbolic links|selected Lean file/i.test(value),
      );
    }
    console.log(
      linked === 'confirmed'
        ? 'The native sheet returned the linked row and the host refused it.'
        : 'The native sheet disabled opening the linked row.',
    );
    assert.equal(picker(plain), 'confirmed');
  } else {
    await open(join(outside, 'Linked.lean'));
    await eventually('A linked selected leaf is refused', error, (value) =>
      /symbolic|linked|file/i.test(value),
    );
    await waitMenu(command);
    assert.equal(await currentId(), childId);
    await open(plain);
  }
  await eventually(
    'The standalone switch still waits for the draft decision',
    () => dialogOpen('unsaved'),
    Boolean,
  );
  await click('#unsaved button[value=discard]');
  await selected('Plain.lean');
  await owned(plain);
  if (process.argv.includes('--standalone-picker-ax')) {
    console.log(
      'The native Open Lean File sheet supports cancellation, linked-leaf refusal, and ordinary selection.',
    );
  }
  await eventually(
    'Trust identifies the selected file',
    () => dialogOpen('trust-dialog'),
    Boolean,
  );
  assert.equal(
    await js(
      'return document.querySelector("#trust-project-path").textContent;',
    ),
    plain,
  );
  await click('#defer-trust');
  await waitMenu('lean-start');
  assert.equal(await session(), null);
  const leanChildren = () =>
    processes().filter(
      ({ parent, command }) =>
        parent === appPid && /lake serve|lean --server/.test(command),
    );
  assert.deepEqual(
    leanChildren(),
    [],
    'Deferring trust leaves no Lean process',
  );
  const standalone = await currentId();
  const fileControls = await menu();
  assert.equal(fileControls['project-select-toolchain'], false);
  assert.equal(fileControls['edit-find-files'], false);
  for (const lakeCmd of [
    'project-build',
    'project-clean',
    'project-update-dependency',
    'project-fetch-cache',
    'project-fetch-file-cache',
    'project-fetch-all-open-file-caches',
    'project-fetch-open-file-caches',
  ]) {
    assert.equal(fileControls[lakeCmd], false);
  }
  assert.equal(
    await js(
      'return document.querySelector("#explorer-actions-button").disabled;',
    ),
    true,
  );
  assert.deepEqual(
    await js(
      'return [...document.querySelectorAll("#files [data-file]")].map(node => node.dataset.file);',
    ),
    ['Plain.lean'],
  );
  assert.match(
    await guard('read_workspace_file', {
      id: standalone,
      relative: 'Sibling.lean',
    }),
    /not admitted/i,
  );
  assert.match(
    await guard('change_workspace_file', {
      id: standalone,
      reservedPaths: [],
      change: { kind: 'createFile', path: 'Unwanted.lean' },
    }),
    /project/i,
  );

  const edited = `${source}\n-- Edited and saved before trust\n`;
  await js('window.ironLeanTest.replace(arguments[0]);', edited);
  await waitMenu('file-save');
  await dispatch('file-save');
  await eventually(
    'Standalone sources can save without launching Lean',
    () => readFile(plain, 'utf8'),
    (value) => value.includes('saved before trust'),
  );
  assert.equal(await session(), null);
  const previousOutput = (await state()).output;
  await js(`window.ironLeanTest.position(2, 14);
    window.ironLeanTest.documentNotification = (method, params) => {
      if (method === 'textDocument/didOpen') window.ironLeanTest.standaloneBuildField = Object.hasOwn(params, 'dependencyBuildMode');
    };`);
  await start();
  await eventually(
    'The pinned Elan default checks the standalone proof',
    state,
    hasGoals,
  );
  const output = (await state()).output.slice(previousOutput.length);
  assert.match(output, /bin\/lean --server/);
  assert.doesNotMatch(output, /lake serve/);
  assert.deepEqual(
    leanChildren().map(
      ({ command }) => command.match(/(?:lake serve|lean --server)/)?.[0],
    ),
    ['lean --server'],
  );
  assert.equal(
    await js('return window.ironLeanTest.standaloneBuildField;'),
    false,
  );
  const running = await session();
  const sibling = pathToFileURL(join(outside, 'Sibling.lean')).href;
  assert.match(
    await guard('send_lean', {
      session: running,
      message: {
        method: 'textDocument/didOpen',
        params: {
          textDocument: {
            uri: sibling,
            version: 1,
            languageId: 'lean4',
            text: 'def unowned := 1',
          },
        },
      },
    }),
    /not admitted/i,
  );
  const dependency = pathToFileURL(
    join(outside, '.lake/packages/Dep/Dep.lean'),
  ).href;
  assert.match(
    await guard('read_definition_file', {
      id: standalone,
      session: running,
      uri: dependency,
    }),
    /outside|not admitted/i,
  );
  const toolchain = pathToFileURL(
    join(await realpath(sysroot), 'src/lean/Init/Data/Nat/Basic.lean'),
  ).href;
  assert.equal(
    await js(
      `return window.__TAURI_INTERNALS__.invoke('read_definition_file', arguments[0])
    .then(target => target.readOnly);`,
      { id: standalone, session: running, uri: toolchain },
    ),
    true,
  );
  const prefix = 'import Init.Data.N';
  await js(
    'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(1, arguments[1]);',
    `${prefix}\n`,
    prefix.length + 1,
  );
  await eventually(
    'The standalone file edit reaches Lean',
    () => js('return window.ironLeanTest.readyForLanguage();'),
    Boolean,
  );
  await js(
    'void window.ironLeanTest.editorAction("editor.action.triggerSuggest");',
  );
  await eventually(
    'Import completion falls back to the toolchain source paths',
    () =>
      js(
        `return document.querySelector('.suggest-widget.visible')?.textContent ?? '';`,
      ),
    (value) => /Nat/.test(value),
  );
  await assert.rejects(
    readFile(join(dirname(project), 'lake-trap-invocation')),
    { code: 'ENOENT' },
  );

  const standaloneDraft = `${edited}-- Preserve the draft during restart\n`;
  await js(
    `window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(2, 14);`,
    standaloneDraft,
  );
  await start();
  await eventually(
    'Restart Lean checks the same unsaved standalone document',
    async () => ({ session: await session(), state: await state() }),
    (value) => value.session !== running && hasGoals(value.state),
  );
  assert.equal(await text(), standaloneDraft);
  assert.equal(await readFile(plain, 'utf8'), edited);

  const scoped = join(outside, 'Pinned/Part/NeedPin.lean');
  await js(`window.ironLeanTest.beforeStopLean = () => new Promise(resolve => {
    window.ironLeanTest.releaseCandidateStop = resolve;
  });`);
  await open(scoped);
  await eventually(
    'Replacing a standalone file also protects dirty text',
    () => dialogOpen('unsaved'),
    Boolean,
  );
  await click('#unsaved button[value=discard]');
  await eventually(
    'The switch is past the pre-stop candidate check',
    () => js('return Boolean(window.ironLeanTest.releaseCandidateStop);'),
    Boolean,
  );
  const nearer = join(dirname(scoped), 'lean-toolchain');
  await writeFile(nearer, `${installed}\n`);
  await js(
    `delete window.ironLeanTest.beforeStopLean; window.ironLeanTest.releaseCandidateStop();`,
  );
  await eventually(
    'A late boundary change is refused at commit',
    error,
    (value) => /boundary changed/i.test(value),
  );
  await waitMenu(command);
  assert.equal(await currentId(), standalone);
  assert.equal(await session(), null);
  assert.equal(await text(), standaloneDraft);
  await rm(nearer);
  await click('#dismiss-operation-error');

  await open(scoped);
  await eventually(
    'Replacing a standalone file also protects dirty text',
    () => dialogOpen('unsaved'),
    Boolean,
  );
  await click('#unsaved button[value=discard]');
  await selected('NeedPin.lean');
  await eventually(
    'The enclosing pin still requires separate file trust',
    () => dialogOpen('trust-dialog'),
    Boolean,
  );
  await start();
  await eventually(
    'Standalone preflight reports the exact enclosing pin',
    status,
    (value) => value.includes(`Toolchain required: ${missing}`),
  );
  await click('#install');
  await eventually(
    'Installation permission identifies the missing standalone pin',
    () => dialogOpen('install-consent'),
    Boolean,
  );
  const hold = join(elanHome, 'hold-preflight');
  const capture = join(elanHome, 'capture-preflight-result');
  await Promise.all([writeFile(hold, ''), writeFile(capture, '')]);
  try {
    await click('#install-consent button[value=install]');
    await eventually(
      'Approved install is held before rechecking the context',
      () => readFile(join(elanHome, 'preflight-started'), 'utf8'),
      (value) => value === dirname(scoped),
    );
    await writeFile(nearer, `${installed}\n`);
    await rm(hold);
    await eventually(
      'No install can proceed after the enclosing ownership changes',
      error,
      (value) => /boundary changed/i.test(value),
    );
    await waitMenu(command);
  } finally {
    await rm(hold, { force: true });
    await rm(nearer, { force: true });
    await rm(capture, { force: true });
  }
  await assert.rejects(readFile(join(elanHome, 'install-started')), {
    code: 'ENOENT',
  });
  assert.equal(await session(), null);
  const enclosingPin = join(outside, 'Pinned/lean-toolchain');
  await writeFile(enclosingPin, `${installed}\n`);
  await js('window.ironLeanTest.position(2, 14);');
  await start();
  await eventually('Restart uses the installed enclosing pin', state, hasGoals);
  const scopedSession = await session();
  await writeFile(enclosingPin, `${missing}\n`);
  await eventually(
    'A changed enclosing pin shows the standalone restart notice',
    () => js('return document.querySelector("#configuration").textContent;'),
    (value) => value.includes('Lean toolchain changed (lean-toolchain)'),
  );
  assert.equal(await session(), scopedSession);
  console.log(
    'Standalone Lean files reuse the correct owner, require trust, and run without evaluating Lake configuration.',
  );
}
