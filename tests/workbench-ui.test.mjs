import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');

test('places the status bar after the output panel without redundant file buttons', () => {
  assert.doesNotMatch(html, /<button[^>]+id="(?:open|save)"/);
  assert.match(
    html,
    /<div id="bottom-panel"[\s\S]*Lean output[\s\S]*<footer id="status-bar"[\s\S]*id="cursor-position"/,
  );
});

test('gives the unsaved-changes dialog an accessible name', () => {
  assert.match(
    html,
    /<dialog id="unsaved" aria-labelledby="unsaved-question">/,
  );
  assert.match(
    html,
    /<p id="unsaved-question">Save changes before continuing\?<\/p>/,
  );
});

test('keeps installation and recovery contextual instead of adding a permanent toolbar', () => {
  assert.doesNotMatch(html, /<header[\s\S]*?<\/header>/);
  assert.match(
    html,
    /<aside id="proof-pane"[\s\S]*id="lean-context"[\s\S]*id="infoview"/,
  );
  assert.match(html, /id="welcome-open"/);
});

test('gives workspace trust a separate modal and safe default focus', () => {
  assert.match(
    html,
    /<dialog id="trust-dialog" aria-labelledby="trust-question" aria-describedby="trust-explanation">/,
  );
  assert.match(
    html,
    /<button id="defer-trust" value="cancel" autofocus>Not Now<\/button>/,
  );
});

test('exposes labeled InfoView auto-open and typography controls in Lean Settings', () => {
  assert.match(
    html,
    /<label><input id="infoview-auto-open" type="checkbox"> Open InfoView automatically on launch<\/label>/,
  );
  assert.match(
    html,
    /<label>InfoView font family[\s\S]*?<select id="infoview-font-family">[\s\S]*?<option value="monospace">Monospace \(default\)<\/option>[\s\S]*?<option value="sans">Sans-serif<\/option>[\s\S]*?<option value="serif">Serif<\/option>/,
  );
  assert.match(
    html,
    /<label>InfoView font size \(px\) <input id="infoview-font-size" type="number" min="10" max="24" step="1" required><\/label>/,
  );
  assert.match(
    html,
    /<label>InfoView line spacing[\s\S]*?<select id="infoview-line-spacing">[\s\S]*?<option value="compact">Compact<\/option>[\s\S]*?<option value="default">Default<\/option>[\s\S]*?<option value="relaxed">Relaxed<\/option>/,
  );
});

test('offers opt-in widgets without opening the workbench script policy', async () => {
  assert.match(
    html,
    /<label><input id="infoview-enable-widgets" type="checkbox"> Enable ProofWidgets in an isolated view<\/label>/,
  );
  const { app } = JSON.parse(
    await readFile(
      new URL('../src-tauri/tauri.conf.json', import.meta.url),
      'utf8',
    ),
  );
  const directives = app.security.csp.split(';').map((part) => part.trim());
  assert.deepEqual(
    directives.filter((directive) => directive.startsWith('script-src')),
    ["script-src 'self'"],
  );
  assert.ok(directives.includes('frame-src iron-lean-widget://localhost'));
});

test('the widget import map is authorized by its exact CSP hash', async () => {
  const [document, protocol] = await Promise.all([
    readFile(new URL('../src/widget-sandbox.html', import.meta.url), 'utf8'),
    readFile(
      new URL('../src-tauri/src/widget_runtime.rs', import.meta.url),
      'utf8',
    ),
  ]);
  const [, imports] = document.match(
    /<script type="importmap">([\s\S]*?)<\/script>/,
  );
  const hash = createHash('sha256').update(imports).digest('base64');
  assert.ok(protocol.includes(`'sha256-${hash}'`));
});

test('exposes labeled Lean Server controls in Lean Settings', () => {
  assert.match(html, /<h3 id="server-settings-heading">Lean Server<\/h3>/);
  assert.match(
    html,
    /<label><input id="server-auto-build-deps" type="checkbox"> Automatically build dependencies on open<\/label>/,
  );
  assert.match(html, /<p id="server-auto-build-note" hidden><\/p>/);
  assert.match(
    html,
    /<label>Server trace[\s\S]*?<select id="server-trace">[\s\S]*?<option value="off">Off<\/option>[\s\S]*?<option value="messages">Messages<\/option>[\s\S]*?<option value="compact">Compact<\/option>[\s\S]*?<option value="verbose">Verbose<\/option>/,
  );
  assert.match(
    html,
    /<label>Extra server arguments \(one per line\) <textarea id="server-args" rows="3" spellcheck="false"[^>]*><\/textarea><\/label>/,
  );
  assert.match(
    html,
    /<label>Additional PATH directories \(one per line\) <textarea id="server-env-path" rows="3" spellcheck="false"[^>]*><\/textarea><\/label>/,
  );
});

test('exposes Setup & Diagnostics controls and #setup-help-dialog tabs', () => {
  assert.match(
    html,
    /<h3 id="diagnostics-settings-heading">Setup &amp; Diagnostics<\/h3>/,
  );
  assert.match(
    html,
    /<input id="diagnostics-always-ask-install" type="checkbox" checked disabled>/,
  );
  assert.match(
    html,
    /<dialog id="setup-help-dialog" aria-labelledby="setup-help-title">/,
  );
  for (const tab of ['guide', 'troubleshooting', 'info', 'resources']) {
    assert.match(html, new RegExp(`data-setup-tab="${tab}"`));
    assert.match(html, new RegExp(`id="setup-tab-${tab}"`));
  }
});

test('exposes compact #elan-uninstall-dialog with safe Cancel focus', () => {
  assert.match(
    html,
    /<dialog id="elan-uninstall-dialog" aria-labelledby="elan-uninstall-title">/,
  );
  assert.match(html, /id="elan-uninstall-list"/);
  assert.match(html, /id="elan-select-unused"/);
  assert.match(html, /id="elan-clear-selection"/);
  assert.match(html, /id="elan-uninstall-confirm"/);
  assert.match(html, /id="elan-uninstall-cancel"[^>]*autofocus/);
});

test('exposes Install Lean follow-up button in #setup-tab-guide', () => {
  assert.match(
    html,
    /<section id="setup-tab-guide"[\s\S]*?data-setup-action="setup-install-lean"/,
  );
});

test('exposes compact #loogle-dialog with explicit remote notice and controls', () => {
  assert.match(
    html,
    /<dialog id="loogle-dialog" aria-labelledby="loogle-title">/,
  );
  assert.match(html, /id="loogle-query"/);
  assert.match(html, /id="loogle-search-button"/);
  assert.match(html, /id="loogle-cancel-button"/);
  assert.match(html, /id="loogle-unicode-hint"/);
  assert.match(html, /id="loogle-history"/);
  assert.match(html, /id="loogle-suggestions"/);
  assert.match(html, /id="loogle-results"/);
  assert.match(html, /https:\/\/loogle\.lean-lang\.org/);
});
