import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

export async function startMockLoogleServer() {
  const receivedQueries = [];
  const pendingStalls = [];
  const server = createServer((req, res) => {
    const parsed = new URL(req.url, 'http://127.0.0.1');
    const q = parsed.searchParams.get('q') ?? '';
    receivedQueries.push(q);
    if (q === 'stall') {
      pendingStalls.push(res);
      return;
    }
    if (q === 'typo_query') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          error: "unknown identifier 'typo_query'\ncheck spelling",
          heartbeats: 0,
          suggestions: ['List.head?'],
        }),
      );
      return;
    }
    if (q === 'List.head?' || q === 'exact') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          count: 1,
          header: `Found 1 declaration for ${q}.\n`,
          heartbeats: 1,
          hits: [
            {
              name: 'List.head?',
              module: 'Init.Data.List.Basic',
              type: ' {α : Type u} : List α → Option α',
              doc: 'Returns the first element of a list, if any.',
            },
          ],
        }),
      );
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        count: 1,
        header: `Found 1 declaration for ${q}.\n`,
        heartbeats: 2,
        hits: [
          {
            name: 'Nat.add_comm',
            module: 'Init.Data.Nat.Basic',
            type: ' (n m : ℕ) : n + m = m + n',
            doc: null,
          },
        ],
      }),
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/json`,
    receivedQueries,
    close: async () => {
      for (const r of pendingStalls) r.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

export async function verifyLooglePreProject({
  js,
  menu,
  dispatch,
  eventually,
  mockServer,
  urlLogPath,
}) {
  // 1. Menu & Command Palette expose lean-loogle-search pre-project.
  await eventually(
    'lean-loogle-search is enabled pre-project',
    menu,
    (items) => items['lean-loogle-search'] === true,
  );
  await dispatch('view-command-palette');
  await eventually(
    'Command Palette includes Search with Loogle',
    () =>
      js(
        `return document.querySelector('#workbench-picker').open &&
          [...document.querySelectorAll('#workbench-picker-results option')].some(o => o.textContent.includes('Search with Loogle'));`,
      ),
    Boolean,
  );
  await js('document.querySelector("#workbench-picker").close("cancel");');
  await eventually(
    'Command Palette closes',
    () => js('return !document.querySelector("#workbench-picker").open;'),
    Boolean,
  );

  // 2. Open #loogle-dialog at compact 840x600 Dark & Light Modern; verify Unicode input & 0 auto requests!
  await js('return window.ironLeanTest.resize(840, 600);');
  await dispatch('lean-loogle-search');
  await eventually(
    'Loogle dialog opens within 840x600',
    () =>
      js(
        `const dlg = document.querySelector('#loogle-dialog');
         const r = dlg.getBoundingClientRect();
         return dlg.open && r.width <= 840 && r.height <= 600;`,
      ),
    Boolean,
  );
  assert.equal(
    mockServer.receivedQueries.length,
    0,
    'Opening Loogle must never send automatic remote requests',
  );

  // Unicode abbreviation input: \forall + Space -> '∀ ', then \N + Tab -> 'ℕ'!
  await js(`
    const input = document.querySelector('#loogle-query');
    input.value = '\\\\forall';
    input.setSelectionRange(7, 7);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    input.value = input.value + '\\\\N';
    const len = input.value.length;
    input.setSelectionRange(len, len);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
  `);
  assert.equal(
    await js('return document.querySelector("#loogle-query").value;'),
    '∀ ℕ',
  );

  // Submit typo_query -> multiline error + clickable suggestion -> click suggestion -> renders List.head?!
  await js(`
    const input = document.querySelector('#loogle-query');
    input.value = 'typo_query';
    document.querySelector('#loogle-search-button').click();
  `);
  await eventually(
    'Multiline error and clickable suggestion render',
    () =>
      js(
        `return document.querySelector('#loogle-error').textContent.includes('check spelling') &&
          [...document.querySelectorAll('#loogle-suggestions button')].some(b => b.textContent === 'List.head?');`,
      ),
    Boolean,
  );
  await js(
    `[...document.querySelectorAll('#loogle-suggestions button')].find(b => b.textContent === 'List.head?').click();`,
  );
  await eventually(
    'Clicking suggestion searches List.head? and displays hit with Insert Name disabled pre-project',
    () =>
      js(
        `const hit = document.querySelector('.loogle-hit');
         if (!hit) return false;
         const insertBtn = [...hit.querySelectorAll('button')].find(b => b.textContent === 'Insert Name');
         return hit.textContent.includes('List.head?') && insertBtn?.disabled === true;`,
      ),
    Boolean,
  );

  // Verify Dark & Light Modern compact fit with results + history visible.
  for (const dark of [true, false]) {
    await js('return window.ironLeanTest.appearance(arguments[0]);', dark);
    await eventually(
      `Loogle results fit 840x600 in ${dark ? 'Dark' : 'Light'} Modern`,
      () =>
        js(
          `const r = document.querySelector('#loogle-dialog').getBoundingClientRect();
           return r.width <= 840 && r.height <= 600;`,
        ),
      Boolean,
    );
  }
  await js('return window.ironLeanTest.appearance(true);');

  // Copy Name & Docs (real `?` declaration -> `%3F`)!
  await js(`
    window.ironLeanTest.copiedLoogle = '';
    window.ironLeanTest.clipboardWrite = (t) => { window.ironLeanTest.copiedLoogle = t; return Promise.resolve(); };
    [...document.querySelectorAll('.loogle-hit button')].find(b => b.textContent === 'Copy Name').click();
  `);
  await eventually(
    'Copy Name copies declaration name to clipboard',
    () => js('return window.ironLeanTest.copiedLoogle;'),
    (val) => val === 'List.head?',
  );
  await js(
    `[...document.querySelectorAll('.loogle-hit button')].find(b => b.textContent === 'Docs').click();`,
  );
  await eventually(
    'Docs opens verified Mathlib4 HTTPS URL with percent-encoded fragment',
    async () => (await readFile(urlLogPath, 'utf8').catch(() => '')).trim(),
    (content) =>
      content.includes(
        'https://leanprover-community.github.io/mathlib4_docs/Init/Data/List/Basic.html#List.head%3F',
      ),
  );

  // Live Cancel Search on stalled request + immediate follow-up search without Busy!
  await js(`
    document.querySelector('#loogle-query').value = 'stall';
    document.querySelector('#loogle-search-button').click();
  `);
  await eventually(
    'Cancel Search button appears while request is stalled',
    () => js('return !document.querySelector("#loogle-cancel-button").hidden;'),
    Boolean,
  );
  await js('document.querySelector("#loogle-cancel-button").click();');
  await eventually(
    'Cancel restores Search button immediately',
    () =>
      js(
        'return document.querySelector("#loogle-cancel-button").hidden && document.querySelector("#loogle-status").textContent.includes("cancelled");',
      ),
    Boolean,
  );
  // Immediately click a Recent Search chip (`List.head?`) to verify zero Busy race!
  await js(
    `[...document.querySelectorAll('#loogle-history button')].find(b => b.textContent === 'List.head?').click();`,
  );
  await eventually(
    'Immediate follow-up search after cancel succeeds without Busy',
    () =>
      js(
        `return document.querySelector('#loogle-error').hidden &&
          Boolean(document.querySelector('.loogle-hit')) &&
          document.querySelector('.loogle-hit').textContent.includes('List.head?');`,
      ),
    Boolean,
  );

  // Also verify closing dialog during a stalled search cancels cleanly and does not leave "Searching Loogle…" on reopen!
  await js(`
    document.querySelector('#loogle-query').value = 'stall';
    document.querySelector('#loogle-search-button').click();
  `);
  await eventually(
    'Stalled search starts before close',
    () => js('return !document.querySelector("#loogle-cancel-button").hidden;'),
    Boolean,
  );
  await js('document.querySelector("#loogle-dialog").close("cancel");');
  await eventually(
    'Loogle dialog closes during stall',
    () => js('return !document.querySelector("#loogle-dialog").open;'),
    Boolean,
  );
  await dispatch('lean-loogle-search');
  await eventually(
    'Reopening after cancel-on-close is idle and does not show Searching Loogle',
    () =>
      js(
        `return document.querySelector('#loogle-dialog').open &&
          document.querySelector('#loogle-cancel-button').hidden &&
          !document.querySelector('#loogle-status').textContent.includes('Searching Loogle');`,
      ),
    Boolean,
  );
  await js('document.querySelector("#loogle-close").click();');
  await eventually(
    'Loogle dialog closes',
    () => js('return !document.querySelector("#loogle-dialog").open;'),
    Boolean,
  );
  await js('return window.ironLeanTest.resize(1100, 760);');
}

export async function verifyLoogleProject({
  js,
  dispatch,
  eventually,
  clickFile,
  mockServer,
}) {
  // 1. On lakefile.toml (non-Lean editable file), Insert Name stays disabled.
  assert.equal(await clickFile('lakefile.toml'), true);
  await dispatch('lean-loogle-search');
  await eventually(
    'Loogle dialog opens on lakefile.toml with Insert Name disabled',
    () =>
      js(
        `const dlg = document.querySelector('#loogle-dialog');
         const insertBtn = [...dlg.querySelectorAll('.loogle-hit button')].find(b => b.textContent === 'Insert Name');
         return dlg.open && insertBtn?.disabled === true;`,
      ),
    Boolean,
  );
  await js('document.querySelector("#loogle-close").click();');
  await eventually(
    'Loogle dialog closes',
    () => js('return !document.querySelector("#loogle-dialog").open;'),
    Boolean,
  );

  // 2. On Proof.lean: select text -> prefill WITHOUT auto-submit -> Search -> Insert Name replaces selection as 1 undo!
  assert.equal(await clickFile('Proof.lean'), true);
  const originalText = await js('return window.ironLeanTest.text();');
  // Select first 5 columns on line 1 (`theor` or `examp`) or let's select exact `exact` on line 2!
  const beforeCount = mockServer.receivedQueries.length;
  await js(`
    window.ironLeanTest.selectColumns(1, 1 + 'example'.length);
  `);
  await dispatch('lean-loogle-search');
  await eventually(
    'Loogle dialog prefills editor selection, clears stale results, and does not auto-submit',
    () =>
      js(
        `return document.querySelector('#loogle-dialog').open &&
          document.querySelector('#loogle-query').value === 'example' &&
          document.querySelectorAll('.loogle-hit').length === 0;`,
      ),
    Boolean,
  );
  assert.equal(
    mockServer.receivedQueries.length,
    beforeCount,
    'Prefilled selection must NOT auto-submit before user clicks Search',
  );

  await js('document.querySelector("#loogle-search-button").click();');
  await eventually(
    'Search returns Nat.add_comm with Insert Name enabled',
    () =>
      js(
        `const hit = document.querySelector('.loogle-hit');
         if (!hit) return false;
         const btn = [...hit.querySelectorAll('button')].find(b => b.textContent === 'Insert Name');
         return hit.textContent.includes('Nat.add_comm') && btn && !btn.disabled;`,
      ),
    Boolean,
  );
  await js(
    `[...document.querySelectorAll('.loogle-hit button')].find(b => b.textContent === 'Insert Name').click();`,
  );
  await eventually(
    'Insert Name closes dialog and replaces selection in Proof.lean',
    () =>
      js(
        `return !document.querySelector('#loogle-dialog').open &&
          window.ironLeanTest.text().includes('Nat.add_comm');`,
      ),
    Boolean,
  );
  // Single undo restores the exact original Proof.lean text!
  await js(`window.ironLeanTest.editorAction('undo');`);
  await eventually(
    'Single undo restores original Proof.lean text',
    () => js('return window.ironLeanTest.text();'),
    (text) => text === originalText,
  );
}
