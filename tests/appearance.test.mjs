import assert from 'node:assert/strict';
import test from 'node:test';
import { bindAppearance } from '../src/appearance.mjs';

test('switches editor and workbench between the two Modern palettes', () => {
  const palettes = new Map();
  const editor = {
    defineTheme(id, theme) {
      palettes.set(id, theme);
    },
    setTheme(id) {
      this.active = id;
    },
  };
  const css = new Map();
  const classes = new Set();
  const root = {
    style: { setProperty: (key, value) => css.set(key, value) },
    classList: {
      toggle(name, enabled) {
        if (enabled) classes.add(name);
        else classes.delete(name);
      },
    },
  };
  let onChange;
  const media = {
    matches: true,
    addEventListener: (_, listener) => {
      onChange = listener;
    },
  };
  bindAppearance(editor, root, media);
  assert.deepEqual(
    [...palettes.keys()],
    ['iron-lean-dark-modern', 'iron-lean-light-modern'],
  );
  assert.equal(editor.active, 'iron-lean-dark-modern');
  assert.equal(root.style.colorScheme, 'dark');
  assert.equal(classes.has('vscode-dark'), true);
  assert.equal(classes.has('vscode-light'), false);
  assert.equal(css.get('--canvas'), '#1F1F1F');
  assert.equal(css.get('--accentHover'), '#026EC1');
  assert.equal(css.get('--proofCase'), '#A1DF90');
  assert.equal(css.get('--findMatch'), '#613214');
  assert.equal(css.get('--proofSelection'), '#1E4D7A');
  assert.equal(css.get('--placeholder'), '#9D9D9D');
  assert.equal(css.get('--shadow'), 'rgba(0, 0, 0, 0.36)');
  assert.equal(
    palettes.get(editor.active).colors['editor.background'],
    css.get('--canvas'),
  );
  onChange({ matches: false });
  assert.equal(editor.active, 'iron-lean-light-modern');
  assert.equal(root.style.colorScheme, 'light');
  assert.equal(classes.has('vscode-dark'), false);
  assert.equal(classes.has('vscode-light'), true);
  assert.equal(css.get('--canvas'), '#FFFFFF');
  assert.equal(css.get('--accentHover'), '#004E9A');
  assert.equal(css.get('--proofCase'), '#1F7A1F');
  assert.equal(css.get('--findMatch'), '#F6D88E');
  assert.equal(css.get('--proofSelection'), '#C9E2FA');
  assert.equal(css.get('--placeholder'), '#6E7681');
  assert.equal(css.get('--shadow'), 'rgba(0, 0, 0, 0.16)');
  assert.equal(
    palettes.get(editor.active).colors['editor.background'],
    css.get('--canvas'),
  );
});
