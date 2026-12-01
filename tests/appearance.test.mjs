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
  const root = { style: { setProperty: (key, value) => css.set(key, value) } };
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
  assert.equal(css.get('--canvas'), '#1F1F1F');
  assert.equal(
    palettes.get(editor.active).colors['editor.background'],
    css.get('--canvas'),
  );
  onChange({ matches: false });
  assert.equal(editor.active, 'iron-lean-light-modern');
  assert.equal(root.style.colorScheme, 'light');
  assert.equal(css.get('--canvas'), '#FFFFFF');
  assert.equal(
    palettes.get(editor.active).colors['editor.background'],
    css.get('--canvas'),
  );
});
