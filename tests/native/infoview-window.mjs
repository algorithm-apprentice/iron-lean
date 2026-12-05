import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { clipboard } from './clipboard.mjs';

export async function verifyDetachedInfoview({
  js,
  start,
  dispatch,
  menu,
  eventually,
  wd,
  source,
  pointerAt,
  capture,
  leanProcesses,
  waitForLeanExit,
  waitForAppExit,
  clickFile,
  appPid,
}) {
  const switchTo = (handle) => wd('/window', { handle });
  const handles = () => wd('/window/handles');
  const nativeChecks = () => js('return window.ironLeanTest.menuChecked();');
  const session = () => js('return window.ironLeanTest.serverSession();');
  const mode = () => js('return window.ironLeanTest.infoviewPresentation();');
  const remoteText = () =>
    js('return document.querySelector("#infoview").textContent;');
  const hasGoals = (value) =>
    /hp\s*:\s*P/.test(value) && /⊢\s*P\s*∧\s*Q/.test(value);
  const focusMain = () =>
    js('return window.__TAURI_INTERNALS__.invoke("focus_main_window");');
  const text = () => js('return window.ironLeanTest.text();');
  const position = (line, column) =>
    js(
      'window.ironLeanTest.position(arguments[0], arguments[1]);',
      line,
      column,
    );
  const operationError = () =>
    js('return document.querySelector("#operation-error").textContent;');
  const locateCode = (open) =>
    js(
      `const section = [...document.querySelectorAll('#infoview summary')].find(node => node.textContent.includes(arguments[0]));
    return section ? section.closest('details').open : null;`,
      open,
    );
  const pin = () =>
    js(`return [...document.querySelectorAll('#infoview summary')]
    .find(node => node.textContent.includes('(pinned)'))?.textContent ?? '';`);
  async function detach() {
    await switchTo('main');
    await eventually(
      'Detach InfoView is available',
      menu,
      (items) => items['view-detach-infoview'],
    );
    await dispatch('view-detach-infoview');
    await eventually(
      'The InfoView detaches into a second window',
      async () => ({
        mode: await mode(),
        handles: await handles(),
        error: await operationError(),
      }),
      (value) =>
        value.mode === 'detached' && value.handles.includes('infoview'),
    );
  }
  async function docked(show) {
    await switchTo('main');
    await eventually(
      'The detached window is destroyed and menu checks follow the dock',
      async () => ({
        mode: await mode(),
        handles: await handles(),
        checked: await nativeChecks(),
      }),
      ({ mode, handles, checked }) =>
        mode === (show ? 'docked-visible' : 'docked-hidden') &&
        handles.length === 1 &&
        checked['view-lean-infoview'] === show &&
        !checked['view-detach-infoview'],
    );
  }
  const contextMenuItem = (entry) =>
    `#infoview-context-menu [data-entry="${entry}"]`;
  async function contextMenuAt(selector, entry) {
    await js(
      `const term = document.querySelector(arguments[0]);
      const rect = term.getBoundingClientRect();
      term.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, composed: true,
        button: 2, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2}));`,
      selector,
    );
    await eventually(
      `Detached context menu offers ${entry}`,
      () =>
        js(
          'return Boolean(document.querySelector(arguments[0]));',
          contextMenuItem(entry),
        ),
      Boolean,
    );
  }
  async function settings(patch) {
    await dispatch('app-settings');
    await eventually(
      'The main window shows Settings in front of InfoView',
      () =>
        js(
          'return document.querySelector("#unicode-settings").open && document.hasFocus();',
        ),
      Boolean,
    );
    await js(patch);
    await js(
      'document.querySelector("#unicode-settings button[value=apply]").click();',
    );
    await eventually(
      'Settings finishes saving',
      menu,
      (items) => items['app-settings'],
    );
  }

  const proof = `abbrev MyAlias := Nat\ndef helperVal : MyAlias := 1\n${source.trimEnd()}\n\nexample (a : MyAlias) : a = helperVal → a = helperVal := by\n  intro h\n  exact h\n\nexample : Nat := by\n  exact 0\n\n#check Nat\n`;
  const goalLine = 4;
  const lines = proof.split('\n');
  const aliasLine = lines.indexOf('  intro h') + 1;
  const natLine = lines.indexOf('  exact 0') + 1;
  const messageLine = lines.indexOf('#check Nat') + 1;
  await js(
    'window.ironLeanTest.replace(arguments[0]); void window.ironLeanTest.resize(840, 600);',
    proof,
  );
  await position(goalLine, 14);
  await start();
  await eventually('Live goals before detach', remoteText, hasGoals);
  const initialSession = await session();
  const editorWidth = () =>
    js(
      'return document.querySelector("#editor").getBoundingClientRect().width;',
    );
  const dockedWidth = await editorWidth();
  await dispatch('lean-toggle-pin');
  await eventually('The original docked view has a pin', pin, Boolean);
  await detach();
  await eventually(
    'Both View checks reflect the detached window',
    nativeChecks,
    (checks) => checks['view-lean-infoview'] && checks['view-detach-infoview'],
  );
  assert.ok((await editorWidth()) > dockedWidth);
  assert.equal(await session(), initialSession);
  assert.equal(
    await js(
      'return document.querySelectorAll("#infoview [data-is-goal]").length;',
    ),
    0,
  );
  await switchTo('infoview');
  await eventually(
    'Live Lean goals replay into the detached InfoView',
    remoteText,
    hasGoals,
  );
  assert.equal(
    await pin(),
    '',
    'The docked pin does not leak into the new renderer',
  );

  await verifyWindowIsolation(js, eventually);
  await js(`window.open(new URL('/index.html', location.href).href, '_blank');
    location.reload();`);
  await switchTo('main');
  await position(messageLine, 1);
  await switchTo('infoview');
  await eventually(
    'Reload cannot replace the renderer or prevent diagnostics from updating',
    remoteText,
    (value) => value.includes('Nat : Type'),
  );
  await js(`location.assign(new URL('/index.html', location.href).href);`);
  await switchTo('main');
  await position(goalLine, 14);
  await switchTo('infoview');
  await eventually(
    'Workbench navigation cannot replace the detached renderer',
    remoteText,
    hasGoals,
  );
  assert.deepEqual((await handles()).sort(), ['infoview', 'main']);
  await switchTo('main');
  await settings(`document.querySelector('#infoview-font-size').value = '16';`);
  await dispatch('lean-toggle-all-messages');
  await switchTo('infoview');
  await eventually(
    'All Messages in the detached view includes the validated diagnostic',
    remoteText,
    (value) => value.includes('Nat : Type'),
  );
  await eventually(
    'Typography is updated in the detached proof',
    () =>
      js(
        'return getComputedStyle(document.querySelector(".font-code")).fontSize;',
      ),
    (size) => size === '16px',
  );
  for (const [dark, name] of [
    [false, 'light'],
    [true, 'dark'],
  ]) {
    await switchTo('main');
    await js('void window.ironLeanTest.appearance(arguments[0]);', dark);
    await eventually(
      'The main window reflects the OS theme',
      () => js('return document.documentElement.style.colorScheme;'),
      (scheme) => scheme === name,
    );
    await js('window.ironLeanTest.renderEditor();');
    await capture(`detached-infoview-workbench-${name}`);
    await switchTo('infoview');
    await eventually(
      'The detached window uses the same Modern appearance',
      () =>
        js(
          'return document.documentElement.classList.contains(arguments[0]);',
          `vscode-${name}`,
        ),
      Boolean,
    );
    await capture(`detached-infoview-proof-${name}`);
  }

  await js(
    'document.querySelector("#infoview .codicon-settings-gear").click();',
  );
  await eventually(
    'The detached tactic-state gear opens',
    () => js('return Boolean(document.querySelector(".saveConfigButton"));'),
    Boolean,
  );
  await js(`Array.from(document.querySelectorAll('.tooltip-menu-text'))
    .find(node => node.textContent === 'Hide goal names').closest('a').click();`);
  await pointerAt('.saveConfigButton', true);
  await switchTo('main');
  await eventually(
    'Saving detached tactic-state defaults updates the shared preferences',
    () => js('return window.ironLeanTest.infoviewConfig().showGoalNames;'),
    (value) => value === false,
  );
  await eventually(
    'Current detached goals allow Copy Contents to Comment',
    menu,
    (items) => items['lean-copy-proof-comment'],
  );
  await dispatch('lean-copy-proof-comment');
  await eventually(
    'The detached renderer copies goals to one comment above the source line',
    text,
    (value) =>
      /\n {2}\/-\n {2}[\s\S]*⊢ P ∧ Q[\s\S]*-\/\n {2}intro hp hq/.test(value),
  );
  await js('void window.ironLeanTest.editorAction("undo");');
  await eventually(
    'One undo removes the detached proof comment',
    text,
    (value) => value === proof,
  );
  await position(goalLine, 14);
  await eventually(
    'Toggle Pin is enabled',
    menu,
    (items) => items['lean-toggle-pin'],
  );
  await dispatch('lean-toggle-pin');
  await switchTo('infoview');
  await eventually('The detached view pins the current proof', pin, (value) =>
    value.includes(`:${goalLine}:`),
  );

  await switchTo('main');
  // Keep the cursor out of the pin's edit range. The pin must move with the ranged edit.
  await position(natLine, 3);
  await js(
    'window.ironLeanTest.replaceFirst("abbrev MyAlias", arguments[0], true);',
    '\n\nabbrev MyAlias',
  );
  await switchTo('infoview');
  await eventually(
    'A detached pin moves with an incremental edit',
    pin,
    (value) => value.includes(`:${goalLine + 2}:`),
  );
  await switchTo('main');
  await position(natLine + 2, 3);
  await switchTo('infoview');
  const currentGoal = () =>
    js(
      `return [...document.querySelectorAll('#infoview [data-is-goal]')].at(-1)?.textContent ?? '';`,
    );
  await eventually(
    'The detached view follows the source cursor to the Nat goal',
    currentGoal,
    (value) => value.includes('Nat'),
  );
  await switchTo('main');
  const cursorBeforeEdit = await js('return window.ironLeanTest.cursor();');
  await js(
    `window.ironLeanTest.replaceFirst('example : Nat', 'example : Int', true);`,
  );
  await switchTo('infoview');
  await eventually(
    'A same-caret edit updates the live detached goal',
    currentGoal,
    (value) => value.includes('Int'),
  );
  await switchTo('main');
  assert.deepEqual(
    await js('return window.ironLeanTest.cursor();'),
    cursorBeforeEdit,
  );

  await position(aliasLine + 2, 10);
  await switchTo('infoview');
  const termSelector = '#infoview [data-is-goal] [data-has-tooltip-on-hover]';
  await eventually(
    'Interactive helperVal appears in the detached current proof',
    () =>
      js(
        'return [...document.querySelectorAll(arguments[0])].map(term => term.textContent.trim());',
        termSelector,
      ),
    (terms) => terms.includes('helperVal'),
  );
  await js(
    `const term = [...document.querySelectorAll(arguments[0])].find(node => node.textContent.trim() === 'helperVal');
    term.scrollIntoView({block: 'center'}); term.click();`,
    termSelector,
  );
  await eventually(
    'The detached tooltip shows the interactive alias',
    () =>
      js(`const term = [...document.querySelectorAll('.tooltip .tooltip-code-content [data-has-tooltip-on-hover]')]
      .find(node => node.textContent.trim() === 'MyAlias');
      if (!term) return false; term.id = 'alias-term'; return true;`),
    Boolean,
  );
  await contextMenuAt('#alias-term', 'goToDefinition');
  await capture('detached-infoview-tooltip-menu');
  await pointerAt(contextMenuItem('goToDefinition'), true);
  await switchTo('main');
  await eventually(
    'Go to Definition from the detached tooltip activates the source editor',
    () =>
      js(
        'return document.hasFocus() && window.ironLeanTest.cursor().lineNumber;',
      ),
    (line) => line === 3,
  );

  await position(goalLine + 2, 14);
  if (process.env.IRON_LEAN_TEST_CLIPBOARD === '1')
    await dispatch('lean-show-goal');
  await switchTo('infoview');
  await eventually('The detached tactic state returns', remoteText, hasGoals);
  if (process.env.IRON_LEAN_TEST_CLIPBOARD === '1') {
    await checkNativeCopy({
      js,
      eventually,
      contextMenuAt,
      contextMenuItem,
      appPid,
    });
  }
  await js(
    `window.ironLeanInfoviewTest.clipboardWrite = () => Promise.reject(new Error('Detached clipboard test refused'));`,
  );
  await contextMenuAt('#infoview [data-is-goal]', 'copyState');
  await js(
    'document.querySelector(arguments[0]).click();',
    contextMenuItem('copyState'),
  );
  await switchTo('main');
  await eventually(
    'Detached clipboard rejection is announced in the main window',
    operationError,
    (value) => value.includes('Detached clipboard test refused'),
  );
  await js('document.querySelector("#dismiss-operation-error").click();');

  await focusMain();
  await switchTo('infoview');
  const expectedType = await eventually(
    'The detached proof shows Expected type',
    () => locateCode('Expected type'),
    (open) => open !== null,
  );
  await switchTo('main');
  await dispatch('lean-toggle-expected-type');
  await switchTo('infoview');
  await eventually(
    'Toggle Expected Type reaches the detached InfoView',
    () => locateCode('Expected type'),
    (open) => open === !expectedType,
  );
  await switchTo('main');
  await dispatch('lean-toggle-live-updates');
  await switchTo('infoview');
  await eventually(
    'Toggle Live Updates pauses the detached cursor view',
    remoteText,
    (value) => value.includes('(paused)'),
  );
  await switchTo('main');
  assert.equal(await js('return document.hasFocus();'), true);
  await dispatch('lean-toggle-live-updates');
  await switchTo('infoview');
  await eventually(
    'Unpause reaches the detached renderer',
    remoteText,
    (value) => !value.includes('(paused)'),
  );
  await switchTo('main');

  const opens = await js('return window.ironLeanTest.didOpenModes.length;');
  await switchTo('infoview');
  await js('document.querySelector(".restart-file-button").click();');
  await switchTo('main');
  await eventually(
    'Detached Restart File reopens the current worker',
    () => js('return window.ironLeanTest.didOpenModes.length;'),
    (count) => count === opens + 1,
  );
  await switchTo('infoview');
  await eventually(
    'Interactive goals reconnect after detached Restart File',
    remoteText,
    hasGoals,
  );

  await switchTo('main');
  await position(messageLine + 2, 1);
  await js(
    `window.ironLeanTest.replaceFirst('#check Nat', '#check Int', true);`,
  );
  await switchTo('infoview');
  await eventually(
    'The detached view replaces the local diagnostic after edit',
    remoteText,
    (value) => value.includes('Int : Type') && !value.includes('Nat : Type'),
  );
  await switchTo('main');
  await dispatch('view-detach-infoview');
  await docked(true);
  await eventually(
    'Reattachment replays the edited diagnostic',
    remoteText,
    (value) => value.includes('Int : Type') && !value.includes('Nat : Type'),
  );
  assert.equal(await pin(), '');
  await position(goalLine + 2, 14);
  await eventually(
    'Live goals replay into the docked InfoView',
    remoteText,
    hasGoals,
  );
  assert.equal(await session(), initialSession);

  // Hold a docked paint independently of Lean, then report a completed check after the handoff.
  await js(`const test = window.ironLeanTest;
    test.ignoreLiveProgress = true;
    test.infoviewEditFrames = surface => new Promise(resolve => {
      surface?.addEventListener('abort', () => { test.dockFrameCancelled = true; }, {once: true});
      test.releaseDockFrames = resolve;
    });
    test.replaceFirst('#check Int', '#check Int -- held docked frames', true);
    test.frameDocument = {uri: test.tab().uri, version: test.proofProgress().wire};
    test.deliverProgress({textDocument: test.frameDocument, processing: [{kind: 1,
      range: {start: {line: 0, character: 0}, end: {line: 7, character: 0}}}]});`);
  await detach();
  assert.equal(
    await js('return window.ironLeanTest.dockFrameCancelled ?? false;'),
    true,
    'Handoff cancels the dock-owned frame wait before it can paint',
  );
  await js(`const test = window.ironLeanTest;
    test.deliverProgress({textDocument: test.frameDocument, processing: []});`);
  await switchTo('infoview');
  await eventually(
    'The new renderer receives completion while the old frame is still held',
    remoteText,
    hasGoals,
  );
  await switchTo('main');
  await js(`const test = window.ironLeanTest;
    test.infoviewEditFrames = undefined; test.releaseDockFrames(); test.ignoreLiveProgress = false;`);
  await dispatch('view-lean-infoview');
  await docked(false);
  assert.equal(await js('return document.hasFocus();'), true);
  await js('window.ironLeanTest.dropInfoviewReady = true;');
  await dispatch('view-detach-infoview');
  await eventually(
    'A held handshake disables both duplicate presentation commands',
    menu,
    (items) => !items['view-detach-infoview'] && !items['view-lean-infoview'],
  );
  await eventually(
    'A timed-out detach reports an operation error',
    operationError,
    (value) => /timed out/i.test(value),
  );
  await docked(false);
  await js('window.ironLeanTest.dropInfoviewReady = false;');
  await detach();
  await js(`const test = window.ironLeanTest;
    test.beforeDetachedSend = () => new Promise(resolve => {
      test.beforeDetachedSend = undefined;
      test.releaseDetachedSend = resolve;
    });`);
  await dispatch('lean-toggle-all-messages');
  await eventually(
    'A send from the workbench to the detached view is held',
    () => js('return Boolean(window.ironLeanTest.releaseDetachedSend);'),
    Boolean,
  );
  await docked(false);
  assert.equal(
    await session(),
    initialSession,
    'A stalled send leaves the Lean session intact',
  );
  await detach();
  await js('window.ironLeanTest.releaseDetachedSend();');
  await switchTo('infoview');
  await eventually(
    'A late send cannot disrupt goals in the next detached window',
    remoteText,
    hasGoals,
  );
  await switchTo('main');
  await js(`window.ironLeanTest.beforeDocumentSync = () => new Promise(resolve => {
    window.ironLeanTest.releaseDetachedEdit = resolve;
  }); window.ironLeanTest.replaceFirst('#check Int', '#check Nat', true);`);
  await eventually(
    'The document write is held across native InfoView close',
    () => js('return Boolean(window.ironLeanTest.releaseDetachedEdit);'),
    Boolean,
  );
  await switchTo('infoview');
  await wd('/window', undefined, 'DELETE');
  await docked(false);
  await js(
    `window.ironLeanTest.beforeDocumentSync = undefined; window.ironLeanTest.releaseDetachedEdit();`,
  );
  assert.equal(await session(), initialSession);
  await eventually(
    'Lean stays synchronized after closing the detached window',
    menu,
    (items) => items['lean-show-goal'],
  );
  await dispatch('lean-show-goal');
  await docked(true);
  await eventually(
    'Show Goal restores the live dock after native close',
    remoteText,
    hasGoals,
  );

  await detach();
  await eventually(
    'The detached window has native keyboard focus',
    async () => {
      await switchTo('infoview');
      return js('return document.hasFocus();');
    },
    Boolean,
  );
  await switchTo('main');
  await dispatch('file-close-window');
  await docked(false);
  assert.equal(await session(), initialSession);

  await detach();
  await settings(`document.querySelector('#server-args').value = '-q';`);
  await switchTo('infoview');
  await eventually(
    'Restart notice appears in the detached window',
    () => js('return document.querySelector("#lean-context").textContent;'),
    (value) => value.includes('Lean server preferences changed'),
  );
  await capture('detached-infoview-restart-notice');
  await js('document.querySelector("#retry-lean").click();');
  await switchTo('main');
  await eventually(
    'The detached recovery button restarts Lean',
    session,
    (next) => next && next !== initialSession,
  );
  await switchTo('infoview');
  await eventually(
    'The same detached window renders after Lean restarts',
    remoteText,
    hasGoals,
  );

  await switchTo('main');
  assert.equal(await clickFile('Sources é/Scratch.lean'), true);
  await eventually(
    'The background source opens',
    () => js('return window.ironLeanTest.tab()?.relative;'),
    (relative) => relative?.endsWith('/Scratch.lean'),
  );
  assert.equal(await clickFile('Proof.lean'), true);
  await eventually(
    'The proof is active again',
    () => js('return window.ironLeanTest.tab()?.relative;'),
    (relative) => relative === 'Proof.lean',
  );
  await dispatch('lean-toggle-live-updates');
  await switchTo('infoview');
  await eventually(
    'The detached proof is paused before closing its tab',
    remoteText,
    (value) => value.includes('(paused)'),
  );
  await switchTo('main');
  await focusMain();
  await dispatch('file-close-editor');
  await eventually(
    'Closing the edited proof asks before discarding',
    () => js('return document.querySelector("#unsaved").open;'),
    Boolean,
  );
  await js('document.querySelector("#unsaved button[value=discard]").click();');
  await switchTo('infoview');
  await eventually(
    'Closing the active file retires the detached paused proof',
    remoteText,
    (value) =>
      value.includes('Scratch.lean') &&
      !value.includes('(paused)') &&
      !value.includes('Proof.lean'),
  );
  await switchTo('main');
  await dispatch('file-close-editor');
  await eventually(
    'The main workbench has no editor tab',
    menu,
    (items) => !items['file-close-editor'],
  );
  await switchTo('infoview');
  await eventually(
    'A detached InfoView without an active source shows its empty state',
    () =>
      js(`const empty = document.querySelector('#infoview-window-empty');
      return !empty.hidden && empty.textContent;`),
    (value) => value === 'No active Lean file.',
  );
  await capture('detached-infoview-empty');
  await js(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', metaKey: true }));`,
  );
  await docked(false);

  assert.equal(await clickFile('Proof.lean'), true);
  await eventually(
    'The original proof reopens for the guarded shutdown',
    text,
    (value) => value === source,
  );
  await js(
    'window.ironLeanTest.replace(arguments[0]);',
    `${source}\n-- An unsaved detached proof\n`,
  );
  await position(2, 14);
  await detach();

  await switchTo('main');
  const { pids } = leanProcesses();
  const unsaved = () =>
    js(
      'return document.querySelector("#unsaved").open && document.hasFocus();',
    );
  await dispatch('quit-iron-lean');
  await eventually(
    'Quit raises the main unsaved-changes dialog',
    unsaved,
    Boolean,
  );
  await js('document.querySelector("#unsaved button[value=cancel]").click();');
  await eventually(
    'Cancel releases the modal without closing either window',
    menu,
    (items) => items['quit-iron-lean'],
  );
  assert.deepEqual((await handles()).sort(), ['infoview', 'main']);
  await switchTo('infoview');
  await eventually(
    'The detached view remains live after canceling Quit',
    remoteText,
    hasGoals,
  );
  await switchTo('main');
  await dispatch('quit-iron-lean');
  await eventually('The guarded quit can be retried', unsaved, Boolean);
  await js('document.querySelector("#unsaved button[value=discard]").click();');
  await waitForLeanExit(pids);
  await waitForAppExit();
  console.log(
    'Native detached InfoView presentation, proof workflows, isolation and teardown passed.',
  );
}

async function checkNativeCopy({
  js,
  eventually,
  contextMenuAt,
  contextMenuItem,
  appPid,
}) {
  await eventually(
    'The detached clipboard gesture targets the active window',
    () => js('return document.hasFocus();'),
    Boolean,
  );
  const snapshot = clipboard('snapshot');
  let lastWrite;
  let before;
  await js(`window.ironLeanInfoviewTest.clipboardWrite = async text => {
    await navigator.clipboard.writeText(text);
    window.ironLeanInfoviewTest.lastClipboardWrite = text;
  };`);
  try {
    for (const [entry, pattern] of [
      ['copy', /1 goal/],
      ['copyState', /⊢ P ∧ Q/],
    ]) {
      await js(`const selection = window.getSelection();
        selection.removeAllRanges();
        const goal = [...document.querySelectorAll('#infoview .goal-goals')].at(-1);
        goal.id = 'clipboard-goal';
        goal.scrollIntoView({block: 'center'});
        selection.selectAllChildren(goal);`);
      await contextMenuAt('#clipboard-goal', entry);
      await js(
        'document.querySelector(arguments[0]).focus();',
        contextMenuItem(entry),
      );
      before = clipboard('read').changeCount;
      execFileSync('/usr/bin/swift', [
        fileURLToPath(new URL('./ime.swift', import.meta.url)),
        String(appPid),
        '--enter',
      ]);
      await eventually(
        `Detached ${entry} writes through a physical Return gesture`,
        async () => {
          const current = clipboard('read');
          const written = await js(
            'return window.ironLeanInfoviewTest.lastClipboardWrite;',
          );
          if (current.changeCount !== before && current.text === written) {
            lastWrite = current;
            return pattern.test(written);
          }
          return false;
        },
        Boolean,
      );
    }
  } finally {
    if (lastWrite) clipboard('restore', { snapshot, lastWrite });
  }
  console.log(
    'Physical Return copied detached text and tactic state through the macOS clipboard.',
  );
}

async function verifyWindowIsolation(js, eventually) {
  const errors = await js(`const { invoke, call } = window.ironLeanInfoviewTest;
    return Promise.all([
      invoke('load_preferences'),
      invoke('read_workspace_file', {id: 1, relative: 'Proof.lean'}),
      invoke('test_file_menu', {action: 'lean-stop'}),
      invoke('start_lean', {id: 1, session: 100, options: {serverArgs: [], envPathExtensions: []}, events: '__CHANNEL__:0'}),
      invoke('list_published_toolchains'),
      invoke('download_lean_project', {job: 1, request: {url: 'https://github.com/leanprover-community/mathlib4', name: 'mathlib4'}, previous: 1, events: '__CHANNEL__:0'}),
      invoke('cancel_download_project', {job: 1}),
      invoke('preflight_lake_project', {id: 1, envPathExtensions: []}),
      invoke('run_lake_job', {id: 1, job: 1, operation: {kind: 'build'}, envPathExtensions: [], events: '__CHANNEL__:0'}),
      invoke('cancel_lake_job', {job: 1}),
      invoke('read_lake_manifest', {id: 1}),
      invoke('inspect_dependency_toolchain', {id: 1, package: 'mathlib'}),
      invoke('grant_workspace_trust', {id: 1}),
      invoke('begin_workspace_cutover', {id: 2, previous: 1, expectedTerminal: null}),
      invoke('begin_close_cutover', {previous: 1, expectedTerminal: null}),
      invoke('release_workspace_cutover', {lease: 1}),
      invoke('finalize_workbench_close', {lease: 1}),
      invoke('start_terminal', {id: 1, size: {cols: 80, rows: 20}, envPathExtensions: [], events: '__CHANNEL__:0'}),
      invoke('terminal_input', {terminal: 1, text: 'hi'}),
      invoke('terminal_ack', {terminal: 1, sequence: 1}),
      invoke('terminal_resize', {terminal: 1, size: {cols: 80, rows: 20}}),
      invoke('stop_terminal', {terminal: 1}),
      invoke('collect_setup_information', {id: null, envPathExtensions: []}),
      invoke('export_setup_information', {id: null, envPathExtensions: []}),
      invoke('open_help_url', {resource: 'learn'}),
      invoke('inspect_elan_toolchains', {includeUsage: false, envPathExtensions: []}),
      invoke('set_default_toolchain', {job: 1, target: {kind: 'exact', version: 'v4.36.0'}, allowInstall: false, envPathExtensions: [], events: '__CHANNEL__:0'}),
      invoke('update_release_channel', {job: 1, channel: 'stable', envPathExtensions: [], events: '__CHANNEL__:0'}),
      invoke('uninstall_toolchains', {job: 1, toolchains: ['leanprover/lean4:v4.36.0'], envPathExtensions: [], events: '__CHANNEL__:0'}),
      invoke('cancel_elan_job', {job: 1}),
      invoke('install_apple_clt', {job: 1}),
      invoke('install_elan', {job: 1, envPathExtensions: [], events: '__CHANNEL__:0'}),
      invoke('update_elan', {job: 1, envPathExtensions: [], events: '__CHANNEL__:0'}),
      invoke('uninstall_elan', {job: 1, expectedElanHome: '/tmp/nope', envPathExtensions: [], events: '__CHANNEL__:0'}),
      invoke('search_loogle', {job: 1, query: 'Nat.add_comm'}),
      invoke('cancel_loogle_search', {job: 1}),
      invoke('open_loogle_doc', {module: 'Init.Data.Nat.Basic', name: 'Nat.add_comm'}),
      invoke('copy_infoview_text', {text: 'not authorized'}),
      invoke('plugin:event|emit', {event: 'file-command', payload: 'lean-stop'}),
      invoke('plugin:event|emit_to', {target: {kind: 'Window', label: 'main'}, event: 'file-command', payload: 'lean-stop'}),
      invoke('plugin:event|unlisten', {event: 'unused-detached-test-event', eventId: 4294967295}),
      call('insertText', ['unrequested', 'above']),
    ].map(request => request.then(() => null, error => String(error))));`);
  assert.equal(errors.length, 42);
  for (const error of errors.slice(0, 38))
    assert.match(error, /only available in the main window/);
  for (const error of errors.slice(38, 41)) assert.match(error, /not allowed/);
  assert.match(errors[41], /Unsupported InfoView action/);
  await js(`window.blockedScripts = [];
    document.addEventListener('securitypolicyviolation', event => {
      if (event.violatedDirective.startsWith('script-src')) window.blockedScripts.push(event.blockedURI);
    });
    const source = 'window.unexpectedScript = true;';
    for (const url of [null, URL.createObjectURL(new Blob([source], {type:'text/javascript'})),
      'data:text/javascript,' + encodeURIComponent(source), 'https://iron-lean-csp.invalid/probe.js']) {
      const script = document.createElement('script');
      if (url) script.src = url;
      else script.textContent = source;
      document.head.append(script);
    }`);
  await eventually(
    'The detached WebView blocks inline, blob, data, and remote scripts',
    () => js('return window.blockedScripts;'),
    (blocked) =>
      ['inline', 'blob', 'data', 'https://iron-lean-csp.invalid'].every(
        (name) => blocked.some((url) => url.startsWith(name)),
      ),
  );
  assert.equal(await js('return window.unexpectedScript ?? null;'), null);
}
