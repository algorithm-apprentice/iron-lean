import assert from 'node:assert/strict';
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
