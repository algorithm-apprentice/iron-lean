import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const jumpSource = `structure NavType where
  sample : Nat
def navValue : NavType := ⟨7⟩
#check ("😀", navValue)
#check Nat.succ
`;

const originColumn = jumpSource.split('\n')[3].indexOf('navValue') + 2;
const declaration = 'textDocument/declaration';
const typeDefinition = 'textDocument/typeDefinition';
const definition = 'textDocument/definition';
const jumpCommands = [
  [
    declaration,
    'go-declaration',
    'editor.action.revealDeclaration',
    'Go to Declaration',
    3,
    5,
    13,
  ],
  [
    typeDefinition,
    'go-type-definition',
    'editor.action.goToTypeDefinition',
    'Go to Type Definition',
    1,
    11,
    18,
  ],
];

export async function verifySourceJumps({
  js,
  start,
  dispatch,
  menu,
  clickFile,
  eventually,
  appPid,
  wd,
}) {
  const place = (line, column) =>
    js(
      'window.ironLeanTest.position(arguments[0], arguments[1]);',
      line,
      column,
    );
  const location = () =>
    js(`return {
    ...window.ironLeanTest.tab(),
    ...window.ironLeanTest.cursor(),
    status: document.querySelector('#status').textContent,
    error: document.querySelector('#operation-error').textContent,
  };`);
  const at = (relative, line, column) => (position) =>
    position.relative === relative &&
    position.lineNumber === line &&
    position.column === column;
  const checkLocation = (label, relative, line, column) =>
    eventually(label, location, at(relative, line, column));
  const checkCommands = (label, expected) =>
    eventually(label, menu, (items) =>
      jumpCommands.every(([, id]) => items[id] === expected),
    );
  const open = async (relative) => {
    assert.equal(await clickFile(relative), true);
    await eventually(
      `Opens ${relative}`,
      location,
      (tab) => tab.relative === relative,
    );
  };
  const close = async (relative) => {
    await js(
      `const tab = [...document.querySelectorAll('#tabs button')]
      .find(button => button.getAttribute('aria-label') === 'Close ' + arguments[0]);
      tab.click();`,
      relative,
    );
    await eventually(
      `Closed ${relative}`,
      async () => ({
        visible: await tabExists(relative),
        available: (await menu())['file-open-project'],
      }),
      ({ visible, available }) => !visible && available,
    );
  };
  const ready = () =>
    eventually(
      'The origin is synchronized',
      () => js('return window.ironLeanTest.readyForLanguage();'),
      Boolean,
    );
  const origin = async () => {
    await open('Proof.lean');
    await place(4, originColumn);
    await ready();
  };
  const tabExists = (relative) =>
    js(
      `return Array.from(document.querySelectorAll('#tabs button'))
    .some(button => button.getAttribute('aria-label') === 'Close ' + arguments[0]);`,
      relative,
    );
  const stock = (id) =>
    js('return window.ironLeanTest.stockAction(arguments[0]);', id);
  const currentRequests = () => js('return window.ironLeanTest.jumpRequests;');
  const exactOrigin = async () =>
    assert.ok(at('Proof.lean', 4, originColumn)(await location()));
  const nativeKeyboard = process.argv.includes('--source-jumps-ax');

  await checkCommands('Both native jumps are disabled before startup', false);
  await start();
  await checkCommands('Lean enables both native jumps', true);
  await js(`window.ironLeanTest.jumpRequests = [];
    window.ironLeanTest.navigationRequest = (method, params, _signal, send) => {
      window.ironLeanTest.jumpRequests.push({ method, params });
      return send();
    };`);
  for (const [method, command, , title, line, anchor, active] of jumpCommands) {
    await place(4, originColumn);
    await dispatch(command);
    const request = await eventually(
      `${command} requests a Lean location`,
      () => js('return window.ironLeanTest.jumpRequests.at(-1);'),
      (request) => request?.method === method,
    );
    assert.deepEqual(request.params.position, {
      line: 3,
      character: originColumn - 1,
    });
    await checkLocation(
      `${command} opens Lean’s exact result`,
      'Proof.lean',
      line,
      active,
    );
    assert.deepEqual(await js('return window.ironLeanTest.selection();'), {
      anchor,
      active,
    });
    if (nativeKeyboard) {
      await place(4, originColumn);
      execFileSync('/usr/bin/swift', [
        fileURLToPath(new URL('./picker.swift', import.meta.url)),
        '--go-jump-menu',
        String(appPid),
        title,
      ]);
      await checkLocation(
        `${title} works from the actual Go menu`,
        'Proof.lean',
        line,
        active,
      );
    }
  }
  assert.equal(await js('return window.ironLeanTest.text();'), jumpSource);

  await place(5, 13);
  await stock(jumpCommands[0][2]);
  const dependency = await eventually(
    'The stock action opens real toolchain source',
    location,
    (tab) => tab.readOnly && tab.uri.endsWith('.lean'),
  );
  await checkCommands(
    'Both native jumps are disabled from toolchain source',
    false,
  );
  await close(dependency.relative);
  await open('Guide.md');
  await checkCommands('Both native jumps are disabled from Markdown', false);
  await origin();

  const proofUri = (await location()).uri;
  const targetUri = proofUri.replace(/Proof\.lean$/, 'JumpTarget.lean');
  const result = (uri, line, start = 0, end = start) => ({
    uri,
    range: { start: { line, character: start }, end: { line, character: end } },
  });
  const older = result(targetUri, 0);
  const newer = result(targetUri, 2, 4);
  const startStock = (slot, action) =>
    js(
      `const [slot, action] = arguments;
    window.ironLeanTest[slot] = window.ironLeanTest.stockAction(action);`,
      slot,
      action,
    );
  const waitStock = (slot) =>
    js('return window.ironLeanTest[arguments[0]];', slot);
  const countHeld = (count) =>
    eventually(
      `Holds ${count} requests`,
      () => js('return window.ironLeanTest.held.length;'),
      (length) => length === count,
    );
  const settle = (index, reply) =>
    js('window.ironLeanTest.held[arguments[0]](arguments[1]);', index, reply);
  const holdRequests = () =>
    js(`window.ironLeanTest.held = [];
    window.ironLeanTest.navigationRequest = () => new Promise(resolve => window.ironLeanTest.held.push(resolve));`);
  const declarationAction = jumpCommands[0][2];
  const typeAction = jumpCommands[1][2];

  await holdRequests();
  await startStock('oldJump', declarationAction);
  await countHeld(1);
  await startStock('newJump', typeAction);
  await countHeld(2);
  await settle(0, [older]);
  await waitStock('oldJump');
  await exactOrigin();
  assert.doesNotMatch(
    await js(
      'return document.querySelector(".monaco-editor-overlaymessage")?.textContent ?? "";',
    ),
    /No declaration found/,
  );
  assert.equal(await tabExists('JumpTarget.lean'), false);
  await settle(1, [result(proofUri, 0, 10)]);
  await waitStock('newJump');
  await checkLocation('Only the newer request navigates', 'Proof.lean', 1, 11);

  await origin();
  await holdRequests();
  await js(`window.ironLeanTest.focusMainWindow = () => new Promise(resolve => { window.ironLeanTest.releaseJumpFocus = resolve; });
    window.ironLeanTest.oldJump = window.ironLeanTest.dispatchCommand('go-declaration');`);
  await eventually(
    'The native jump waits for focus',
    () => js('return !!window.ironLeanTest.releaseJumpFocus;'),
    Boolean,
  );
  await startStock('newJump', typeAction);
  await countHeld(1);
  await js(
    'window.ironLeanTest.focusMainWindow = undefined; window.ironLeanTest.releaseJumpFocus();',
  );
  await waitStock('oldJump');
  assert.equal(await js('return window.ironLeanTest.held.length;'), 1);
  await settle(0, [result(proofUri, 2, 4)]);
  await waitStock('newJump');
  await checkLocation(
    'An older focus wait cannot dispatch after a newer action',
    'Proof.lean',
    3,
    5,
  );

  async function holdRead() {
    await origin();
    await js(
      `window.ironLeanTest.releaseJumpRead = undefined;
      window.ironLeanTest.beforeDefinitionOpen = () => new Promise(resolve => { window.ironLeanTest.releaseJumpRead = resolve; });
      window.ironLeanTest.navigationRequest = () => arguments[0];`,
      [older],
    );
    await startStock('oldJump', declarationAction);
    await eventually(
      'The closed-target read reaches guarded admission',
      () => js('return !!window.ironLeanTest.releaseJumpRead;'),
      Boolean,
    );
    await js('window.ironLeanTest.beforeDefinitionOpen = undefined;');
  }
  async function releaseRead() {
    await js('window.ironLeanTest.releaseJumpRead();');
    await waitStock('oldJump');
  }

  await holdRead();
  await js('window.ironLeanTest.navigationRequest = () => arguments[0];', [
    newer,
  ]);
  await stock(typeAction);
  await checkLocation(
    'The newer jump opens the same file at its own position',
    'JumpTarget.lean',
    3,
    5,
  );
  await releaseRead();
  assert.ok(at('JumpTarget.lean', 3, 5)(await location()));
  await close('JumpTarget.lean');

  await holdRead();
  await js(
    'window.ironLeanTest.beforeFileActivation = () => new Promise(resolve => { window.ironLeanTest.releaseExplorer = resolve; });',
  );
  assert.equal(await clickFile('Other.lean'), true);
  await eventually(
    'The newer Explorer intent is pending',
    () => js('return !!window.ironLeanTest.releaseExplorer;'),
    Boolean,
  );
  await releaseRead();
  await exactOrigin();
  assert.equal(await tabExists('JumpTarget.lean'), false);
  await js(
    'window.ironLeanTest.beforeFileActivation = undefined; window.ironLeanTest.releaseExplorer();',
  );
  await checkLocation('Explorer retains its activation', 'Other.lean', 1, 1);

  await holdRead();
  await dispatch('app-settings');
  await eventually(
    'Settings opens during the held jump',
    () => js('return document.querySelector("#unicode-settings").open;'),
    Boolean,
  );
  await js('document.querySelector("#unicode-settings").close();');
  await checkCommands('Canceling Settings restores the menu', true);
  await releaseRead();
  await exactOrigin();
  assert.equal(await tabExists('JumpTarget.lean'), false);

  async function inject(replies) {
    await js(
      `window.ironLeanTest.navigationRequest = method => {
      window.ironLeanTest.jumpRequests.push({ method });
      return arguments[0][method] ?? [];
    };`,
      replies,
    );
  }
  const f12 = async () => {
    assert.equal(
      await js('return window.ironLeanTest.hasSymbolCycle();'),
      false,
    );
    const before = (await currentRequests()).length;
    await wd('/actions', {
      actions: [
        {
          type: 'key',
          id: 'editor-keys',
          actions: [
            { type: 'keyDown', value: '\uE03C' },
            { type: 'keyUp', value: '\uE03C' },
          ],
        },
      ],
    });
    await eventually(
      'F12 still dispatches Definition',
      currentRequests,
      (requests) =>
        requests.length === before + 1 && requests.at(-1).method === definition,
    );
    await checkLocation(
      'Definition still opens a canonical source location',
      'Proof.lean',
      1,
      2,
    );
  };
  for (const [method, , action] of jumpCommands) {
    const alternate = result(proofUri, 1, 2);
    const canonical = { [definition]: [result(proofUri, 0, 1)] };
    await origin();
    await inject({
      ...canonical,
      [method]: [result(proofUri, 2, 4), alternate],
    });
    await stock(action);
    assert.ok(at('Proof.lean', 3, 5)(await location()));
    await f12();

    await origin();
    // Both endpoints must fit the actual source, including UTF-16 boundaries.
    await inject({
      ...canonical,
      [method]: [result(targetUri, 0, 3, 4), alternate],
    });
    await stock(action);
    await exactOrigin();
    assert.equal(await tabExists('JumpTarget.lean'), false);
    await f12();
  }

  await origin();
  await inject({ [definition]: [result(proofUri, 0, 1)] });
  assert.deepEqual(
    await js('return window.ironLeanTest.definitionResources();'),
    [proofUri],
  );

  await origin();
  await inject({
    [declaration]: [
      result(`${targetUri}?`, 0),
      result(`${targetUri}#`, 0),
      result(proofUri, 2, 4),
    ],
  });
  await stock(declarationAction);
  assert.ok(at('Proof.lean', 3, 5)(await location()));
  assert.equal(await tabExists('JumpTarget.lean'), false);

  await origin();
  await inject({
    [declaration]: [result(proofUri.replace(/Proof\.lean$/, 'Guide.md'), 0)],
  });
  await stock(declarationAction);
  await exactOrigin();

  await dispatch('lean-stop');
  await checkCommands('Stopping Lean disables both jumps', false);
  await js('window.ironLeanTest.omitCapabilities = ["declarationProvider"];');
  await start();
  await eventually(
    'Only the advertised type definition is enabled',
    menu,
    (items) => !items['go-declaration'] && items['go-type-definition'],
  );
  const requests = (await currentRequests()).length;
  await stock(declarationAction);
  assert.equal((await currentRequests()).length, requests);
  await exactOrigin();
  console.log(
    'Declaration and type-definition jumps, exact UTF-16 targets, and stale navigation passed.',
  );
}
