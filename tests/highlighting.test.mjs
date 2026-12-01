import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createLeanHighlighter,
  installLeanHighlighting,
} from '../src/lean-highlighting.mjs';

const source =
  '/- outer\n/- inner -/ still outer\n-/\ntheorem demo : True := by\n  trivial\ndef n := 42\n#eval "hello"';

test('uses the VS Code foregrounds for the upstream Lean grammar in both Modern themes', async () => {
  const highlighter = await createLeanHighlighter();
  try {
    for (const [mode, expected] of [
      ['dark', ['#569CD6', '#DCDCAA', '#6A9955', '#B5CEA8', '#CE9178']],
      ['light', ['#0000FF', '#795E26', '#008000', '#098658', '#A31515']],
    ]) {
      const { tokens } = highlighter.codeToTokens(source, {
        lang: 'lean4',
        theme: `iron-lean-${mode}-modern`,
      });
      const actual = ['theorem', 'demo', 'still outer', '42', '"hello"'].map(
        (fragment) =>
          tokens
            .flat()
            .find(({ content }) => content.includes(fragment))
            ?.color.toUpperCase(),
      );
      assert.deepEqual(actual, expected);
    }
  } finally {
    highlighter.dispose();
  }
});

test('reports highlighting initialization failure without rejecting editor startup', async () => {
  const reported = [];
  const enabled = await installLeanHighlighting(
    {},
    { matches: false },
    (line) => reported.push(line),
    async () => {
      throw new Error('injected initialization failure');
    },
  );
  assert.equal(enabled, false);
  assert.match(
    reported.join('\n'),
    /syntax highlighting.*injected initialization failure/i,
  );
});

test('highlights Lean fences in both standalone Markdown languages', async () => {
  const highlighter = await createLeanHighlighter();
  const text =
    '# Title\n```lean\ntheorem first : True := by\n  trivial\n```\n~~~LEAN4\ndef second := 42\n~~~\n```js\ntheorem untouched\n```';
  try {
    for (const lang of ['markdown', 'lean4markdown']) {
      for (const [mode, heading, keyword, foreground] of [
        ['dark', '#569CD6', '#569CD6', '#CCCCCC'],
        ['light', '#800000', '#0000FF', '#3B3B3B'],
      ]) {
        const { tokens } = highlighter.codeToTokens(text, {
          lang,
          theme: `iron-lean-${mode}-modern`,
        });
        assert.equal(tokens[0][0].color.toUpperCase(), heading);
        assert.equal(tokens[2][0].color.toUpperCase(), keyword);
        assert.equal(tokens[6][0].color.toUpperCase(), keyword);
        assert.equal(tokens[9][0].color.toUpperCase(), foreground);
      }
    }
  } finally {
    highlighter.dispose();
  }
});

test('a longer same-character fence closes Lean before the next heading', async () => {
  const highlighter = await createLeanHighlighter();
  try {
    for (const delimiter of ['`', '~']) {
      const { tokens } = highlighter.codeToTokens(
        [
          `${delimiter.repeat(3)}lean`,
          'def sample := 1',
          delimiter.repeat(4),
          '# Back to Markdown',
          '```js',
          'theorem notLean',
          '```',
        ].join('\n'),
        { lang: 'lean4markdown', theme: 'iron-lean-light-modern' },
      );
      assert.equal(tokens[1][0].color.toUpperCase(), '#0000FF');
      assert.equal(tokens[3][0].color.toUpperCase(), '#800000');
      assert.equal(tokens[5][0].color.toUpperCase(), '#3B3B3B');
    }
  } finally {
    highlighter.dispose();
  }
});

test('Lean doc comments color bounded markup in both themes without consuming Lean delimiters', async () => {
  const highlighter = await createLeanHighlighter();
  const text = [
    '/-!',
    '# Docs',
    '**strong** and *slanted* and `inline`',
    '> -/',
    'def first := 1',
    '/--',
    '```lean',
    'unfinished',
    '-/',
    'def second := 2',
    '/-- **before /- nested -/ after** and **still docs** -/',
    'def third := 3',
    '-- # Plain comment',
    '/- **still plain** /- nested -/ plain -/',
  ].join('\n');
  try {
    for (const [mode, heading, keyword, comment, code] of [
      ['dark', '#569CD6', '#569CD6', '#6A9955', '#CE9178'],
      ['light', '#800000', '#0000FF', '#008000', '#800000'],
    ]) {
      const { tokens } = highlighter.codeToTokens(text, {
        lang: 'lean4',
        theme: `iron-lean-${mode}-modern`,
      });
      assert.equal(tokens[1][0].color.toUpperCase(), heading);
      assert.equal(
        tokens[2].find(({ content }) => content === '**strong**').fontStyle,
        2,
      );
      assert.equal(
        tokens[2].find(({ content }) => content === '*slanted*').fontStyle,
        1,
      );
      assert.equal(
        tokens[2]
          .find(({ content }) => content === '`inline`')
          .color.toUpperCase(),
        code,
      );
      for (const line of [4, 9, 11])
        assert.equal(tokens[line][0].color.toUpperCase(), keyword);
      assert.equal(
        tokens[10].find(({ content }) => content === '**still docs**')
          .fontStyle,
        2,
      );
      assert.ok(
        tokens[12].every(
          ({ color, fontStyle }) =>
            color.toUpperCase() !== heading && fontStyle === 0,
        ),
      );
      assert.ok(
        tokens[13].every(({ color }) => color.toUpperCase() === comment),
      );
    }
  } finally {
    highlighter.dispose();
  }
});
