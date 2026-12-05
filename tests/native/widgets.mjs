import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { clipboard } from './clipboard.mjs';

export async function verifyWidgets({
  js,
  start,
  dispatch,
  eventually,
  project,
  source,
  capture,
  clickFile,
  startup,
  prefsFile,
  replacement,
  wd,
}) {
  const position =
    source.split('\n').findIndex((line) => line.includes('· exact?')) + 1;
  const moveToProof = () =>
    js('window.ironLeanTest.position(arguments[0], 5);', position);
  const widget = (script, ...args) =>
    js(
      `return (window.ironLeanInfoviewTest ?? window.ironLeanTest).widgetScript(...arguments);`,
      script,
      ...args,
    );
  const directText = () =>
    js('return document.querySelector("#infoview").textContent;');
  const result = () =>
    widget(
      'return document.querySelector(".widget-action-result")?.textContent;',
    );
  const click = (name) =>
    widget(
      `const button = [...document.querySelectorAll('[data-widget-action]')].find((item) => item.dataset.widgetAction === arguments[0]);
    if (!button) return false;
    button.click(); return true;`,
      name,
    );
  const text = () => js('return window.ironLeanTest.text();');
  const handles = () => wd('/window/handles');
  const switchTo = (handle) => wd('/window', { handle });
  const settings = async (enable) => {
    await dispatch('app-settings');
    await eventually(
      'Lean Settings opens',
      () => js('return document.querySelector("#unicode-settings").open;'),
      Boolean,
    );
    await js(
      `document.querySelector('#infoview-enable-widgets').checked = arguments[0];
      document.querySelector('#unicode-settings button[value="apply"]').click();`,
      enable,
    );
    await eventually(
      'Lean Settings applies the widget preference',
      () => js('return !document.querySelector("#unicode-settings").open;'),
      Boolean,
    );
  };
  const getWidget = () =>
    widget(
      'return document.querySelector(".widget-module-label")?.textContent;',
    );
  const ready = (name) =>
    eventually(
      name,
      async () => ({
        label: await getWidget(),
        shellError: await js(
          'return document.querySelector("#operation-error")?.textContent;',
        ),
        direct: (await directText()).slice(-400),
      }),
      ({ label }) => label === 'Imported widget helper',
    );
  const previewOpen = () =>
    js('return document.querySelector("#workspace-edit-preview").open;');
  const approveEdit = async (approve = true) => {
    await eventually(
      'A widget proposal opens the trusted edit review',
      previewOpen,
      Boolean,
    );
    assert.ok(
      await js('return !document.querySelector("#widget-edit-note").hidden;'),
    );
    await js(
      'document.querySelector("#workspace-edit-preview button[value=" + arguments[0] + "]").click();',
      approve ? 'apply' : 'cancel',
    );
    await eventually('The edit review closes', previewOpen, (open) => !open);
  };

  assert.equal(
    await js('return Boolean(document.querySelector("#infoview-sandbox"));'),
    false,
  );
  await moveToProof();
  if (startup) {
    const hidden = startup === '--widgets-start-hidden';
    assert.equal(
      await js('return document.querySelector("#proof-pane").hidden;'),
      hidden,
    );
    await start();
    if (hidden) {
      await eventually(
        'The enabled renderer boots without opening a hidden pane',
        () =>
          js(
            'return document.querySelector("#proof-pane").hidden && Boolean(document.querySelector("#infoview-sandbox"));',
          ),
        Boolean,
      );
      await eventually(
        'Show Goal is available',
        () => js('return window.ironLeanTest.menu();'),
        (menu) => menu['lean-show-goal'],
      );
      await dispatch('lean-show-goal');
    }
    await ready('A saved widget opt-in activates after granting trust');
    console.log(
      `Saved ProofWidgets opt-in passed with auto-open ${hidden ? 'off' : 'on'}.`,
    );
    return;
  }
  await start();
  await eventually(
    'Widgets default off and the direct renderer has live goals',
    directText,
    (value) =>
      /⊢\s*P/.test(value) &&
      value.includes('Project widget JavaScript is disabled'),
  );
  await settings(true);
  await ready('A real Lean 4.36 widget loads both modules by hash');
  assert.equal(
    JSON.parse(await readFile(prefsFile, 'utf8')).infoview.enableWidgets,
    true,
  );
  const isolated =
    await js(`const frame = document.querySelector('#infoview-sandbox');
    return [frame.getAttribute('sandbox'), frame.contentDocument === null, frame.hidden];`);
  assert.deepEqual(isolated, ['allow-scripts', true, false]);
  const restrictions = await widget(`return (async () => {
    const inaccessible = (read) => { try { read(); return false; } catch { return true; } };
    const refused = async (url) => { try { await fetch(url); return false; } catch { return true; } };
    const workerBlocked = await new Promise(resolve => {
      const url = URL.createObjectURL(new Blob(['postMessage(false);'], {type: 'text/javascript'}));
      const done = (value) => { URL.revokeObjectURL(url); resolve(value); };
      try {
        const worker = new Worker(url);
        worker.onerror = (error) => { error.preventDefault(); worker.terminate(); done(true); };
        worker.onmessage = () => { worker.terminate(); done(false); };
        setTimeout(() => { worker.terminate(); done(false); }, 1000);
      } catch { done(true); }
    });
    return [window.origin, typeof window.__TAURI_INTERNALS__, typeof window.ipc,
      inaccessible(() => window.parent.document), inaccessible(() => sessionStorage),
      await refused(location.href), await refused('ipc://localhost/'), workerBlocked];
  })();`);
  assert.deepEqual(restrictions, [
    'null',
    'undefined',
    'undefined',
    true,
    true,
    true,
    true,
    true,
  ]);
  assert.ok(await click('RPC'));
  await eventually(
    'The isolated widget receives the real custom Lean RPC reply',
    result,
    (value) => value === 'Lean answered 42',
  );

  await dispatch('view-lean-infoview');
  await eventually(
    'The sandbox can be hidden without being destroyed',
    () =>
      js(
        'return document.querySelector("#proof-pane").hidden && Boolean(document.querySelector("#infoview-sandbox"));',
      ),
    Boolean,
  );
  const updated = source.replace('P → Q → P ∧ Q', 'P → Q → True ∧ Q');
  await js('window.ironLeanTest.replace(arguments[0]);', updated);
  await moveToProof();
  await dispatch('view-lean-infoview');
  await eventually(
    'Showing the isolated view displays the current goal after a hidden edit',
    () => widget('return document.querySelector("#infoview").textContent;'),
    (value) => /⊢\s*True/.test(value),
  );
  await js('window.ironLeanTest.replace(arguments[0]);', source);
  await moveToProof();
  await ready('The restored proof has widgets after a hidden edit');

  await widget(
    `document.querySelector('.goal-hyp > span').dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));`,
  );
  const selection = () =>
    widget(
      'return document.querySelector(".widget-selection-count").textContent;',
    );
  await eventually(
    'Goal selection reaches the panel widget',
    selection,
    (value) => value === 'Selected: 1',
  );
  await widget(
    `document.querySelector('.goal-hyp > span').dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));`,
  );
  await eventually(
    'Unselecting a goal clears widget selection',
    selection,
    (value) => value === 'Selected: 0',
  );

  await js('return window.ironLeanTest.resize(840, 600);');
  for (const dark of [true, false]) {
    await js('return window.ironLeanTest.appearance(arguments[0]);', dark);
    await eventually(
      'The isolated view adopts the Modern appearance',
      () => widget('return document.documentElement.style.colorScheme;'),
      (value) => value === (dark ? 'dark' : 'light'),
    );
    await capture(dark ? 'widgets-dark' : 'widgets-light');
  }

  for (const [action, error] of [
    ['Lake file', /ordinary project Lean sources/],
    ['Outside', /outside the current project/],
    ['Old version', /read-only or has changed/],
    ['Unsupported request', /Unsupported InfoView request/],
  ]) {
    assert.ok(await click(action));
    await eventually(`${action} is refused`, result, (value) =>
      error.test(value),
    );
    assert.equal(await previewOpen(), false);
    assert.equal(await text(), source);
  }

  for (const [action, expected] of [
    ['Insert here', '-- widget here\n'],
    ['Insert above', '-- widget above\n'],
  ]) {
    assert.ok(await click(action));
    await approveEdit();
    await eventually(
      `${action} changes only the buffer`,
      text,
      (value) => value === expected + source,
    );
    assert.equal(await readFile(join(project, 'Proof.lean'), 'utf8'), source);
    await js('window.ironLeanTest.editorAction("undo");');
    await eventually(
      'One undo restores the original source',
      text,
      (value) => value === source,
    );
    await moveToProof();
    await ready('The widget reconnects after undo');
  }

  assert.ok(await click('Edit two'));
  await approveEdit(false);
  assert.equal(await text(), source);
  assert.ok(await click('Edit two'));
  await approveEdit();
  await eventually(
    'A widget edit opens and edits the reviewed closed file',
    () =>
      js(
        'return Boolean(document.querySelector(`#tabs button[aria-label="Other.lean"]`));',
      ),
    Boolean,
  );
  assert.equal(
    await readFile(join(project, 'Other.lean'), 'utf8'),
    'def widgetOther : Nat := 7\n',
  );
  await eventually(
    'The workbench is available after publishing the edited buffers',
    () => js('return window.ironLeanTest.menu();'),
    (items) => items['file-save'],
  );
  assert.equal(await clickFile('Other.lean'), true);
  await eventually('The second buffer has the reviewed text', text, (value) =>
    value.startsWith('-- widget other'),
  );
  await js('window.ironLeanTest.editorAction("undo");');
  await eventually(
    'Other.lean undo restores the original contents',
    text,
    (value) => value === 'def widgetOther : Nat := 7\n',
  );
  assert.equal(await clickFile('Proof.lean'), true);
  await eventually('The first buffer has the reviewed text', text, (value) =>
    value.startsWith('-- widget main'),
  );
  await js('window.ironLeanTest.editorAction("undo");');
  await eventually(
    'Proof.lean undo restores the original contents',
    text,
    (value) => value === source,
  );
  await moveToProof();
  await ready('The widget returns after switching tabs');

  await eventually(
    'Lean’s built-in exact? widget renders its suggestion',
    () =>
      widget(
        `return [...document.querySelectorAll('#infoview .link')].some((el) => el.textContent === '[apply]');`,
      ),
    Boolean,
  );
  assert.ok(
    await widget(
      `const link = [...document.querySelectorAll('#infoview .link')].find((el) => el.textContent === '[apply]'); link?.click(); return Boolean(link);`,
    ),
  );
  await approveEdit();
  await eventually(
    'The real Lean suggestion replaces the tactic',
    text,
    (value) => !value.includes('· exact?'),
  );
  await js('window.ironLeanTest.editorAction("undo");');
  await eventually('Undo restores exact?', text, (value) => value === source);
  await moveToProof();
  await ready('The widget reconnects after the real suggestion');

  const commentLine = source.split('\n').indexOf('  exact hp') + 1;
  await js('window.ironLeanTest.position(arguments[0], 3);', commentLine);
  await eventually(
    'The sandbox shows the earlier proof before the widget source strings',
    () => widget('return document.querySelector("#infoview").textContent;'),
    (value) =>
      value.includes(`Proof.lean:${commentLine}:`) && /⊢\s*P/.test(value),
  );
  await eventually(
    'The live sandbox goal enables Copy Contents to Comment',
    () => js('return window.ironLeanTest.menu();'),
    (menu) => menu['lean-copy-proof-comment'],
  );
  await dispatch('lean-copy-proof-comment');
  await eventually(
    'The host command inserts the exact current proof comment',
    text,
    (value) => value !== source && value.includes('⊢ P'),
  );
  await js('window.ironLeanTest.editorAction("undo");');
  await eventually(
    'Undo restores the proof after Copy Contents to Comment',
    text,
    (value) => value === source,
  );
  await moveToProof();
  await ready('The widget reconnects after the proof comment undo');

  const snapshot = clipboard('snapshot');
  let written;
  async function copyFrom(handle, approve = true) {
    await switchTo(handle);
    assert.ok(await click('Copy'));
    await switchTo('main');
    await eventually(
      'The workbench displays the clipboard proposal',
      () => js('return document.querySelector("#infoview-copy").open;'),
      Boolean,
    );
    const before = clipboard('read');
    await js('return window.__TAURI_INTERNALS__.invoke("focus_main_window");');
    await eventually(
      'The workbench can accept the clipboard confirmation',
      () => js('return document.hasFocus();'),
      Boolean,
    );
    await js(
      'document.querySelector("#infoview-copy button[value=" + arguments[0] + "]").click();',
      approve ? 'copy' : 'cancel',
    );
    if (approve) {
      written = await eventually(
        'The actual macOS pasteboard receives the confirmed copy',
        async () => {
          const current = clipboard('read');
          return {
            copied: current.text === 'ProofWidget clipboard ∀',
            changeCount: current.changeCount,
            error: await js(
              'return document.querySelector("#operation-error").textContent;',
            ),
          };
        },
        ({ copied, changeCount }) => copied && changeCount > before.changeCount,
      );
      written.text = 'ProofWidget clipboard ∀';
    } else assert.deepEqual(clipboard('read'), before);
  }
  try {
    await copyFrom('main', false);
    await copyFrom('main');
    await dispatch('view-detach-infoview');
    const detached = await eventually(
      'The detached shell opens',
      handles,
      (list) => list.includes('infoview'),
    );
    assert.ok(detached.includes('main'));
    await switchTo('infoview');
    await ready('The detached InfoView activates its own isolated renderer');
    await switchTo('main');
    await js(`const gate = Promise.withResolvers();
      window.ironLeanTest.beforeWidgetAction = (method) => {
        if (method === 'insertText') {
          window.ironLeanTest.releaseWidgetAction = gate.resolve;
          return gate.promise;
        }
      };`);
    await switchTo('infoview');
    assert.ok(await click('Insert here'));
    await switchTo('main');
    await eventually(
      'The original widget revision arrives from the detached shell',
      () => js('return Boolean(window.ironLeanTest.releaseWidgetAction);'),
      Boolean,
    );
    await js(
      `window.ironLeanTest.position(arguments[0], 3);
      window.ironLeanTest.releaseWidgetAction();
      delete window.ironLeanTest.beforeWidgetAction;`,
      position - 1,
    );
    await eventually(
      'The delayed detached request is rejected after cursor movement',
      () =>
        js('return document.querySelector("#operation-error").textContent;'),
      (error) => error.includes('no longer current'),
    );
    assert.equal(await text(), source);
    assert.equal(await previewOpen(), false);
    await moveToProof();
    await copyFrom('infoview');
    await settings(false);
    await switchTo('infoview');
    await eventually(
      'Disabling ProofWidgets restores live detached goals',
      directText,
      (value) =>
        /⊢\s*P/.test(value) &&
        value.includes('Project widget JavaScript is disabled'),
    );
    assert.equal(
      await js('return Boolean(document.querySelector("#infoview-sandbox"));'),
      false,
    );
    await switchTo('main');
    await settings(true);
    await switchTo('infoview');
    await ready('Re-enabling activates a new detached widget view');
    await switchTo('main');
    await dispatch('view-detach-infoview');
    await eventually(
      'Reattaching closes the detached shell',
      handles,
      (list) => !list.includes('infoview'),
    );
    await ready('The docked view receives a fresh widget activation');
    await settings(false);
    await eventually(
      'Disabling ProofWidgets restores live docked goals',
      directText,
      (value) => /⊢\s*P/.test(value),
    );
    await settings(true);
    await ready(
      'The workspace replacement starts with a live isolated renderer',
    );
    await js(
      `window.ironLeanTest.retiringWidget = document.querySelector('#infoview-sandbox');
      void window.ironLeanTest.openProject(arguments[0]);`,
      replacement,
    );
    await eventually(
      'Switching workspaces destroys the previous realm',
      () =>
        js(
          'return !window.ironLeanTest.retiringWidget.isConnected && document.querySelector("#status").textContent.includes("Project opened");',
        ),
      Boolean,
    );
    assert.equal(await clickFile('Proof.lean'), true);
    await eventually(
      'The replacement asks for its own trust',
      () => js('return document.querySelector("#trust-dialog").open;'),
      Boolean,
    );
    assert.equal(
      await js('return Boolean(document.querySelector("#infoview-sandbox"));'),
      false,
    );
    await moveToProof();
    await start();
    await ready('The replacement only mounts a new realm after trust');
  } finally {
    if (written) clipboard('restore', { snapshot, lastWrite: written });
  }
  console.log(
    'Lean 4.36 ProofWidgets, isolation, editor review, and native clipboard passed.',
  );
}
