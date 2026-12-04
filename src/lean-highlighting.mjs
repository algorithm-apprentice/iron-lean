import lean4 from '@shikijs/langs/lean4';
import markdown from '@shikijs/langs/markdown';
import toml from '@shikijs/langs/toml';
import { shikiToMonaco } from '@shikijs/monaco';
import darkPlus from '@shikijs/themes/dark-plus';
import lightPlus from '@shikijs/themes/light-plus';
import { createHighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import {
  applyEditorAppearance,
  modernEditorThemes,
  modernThemeId,
} from './appearance.mjs';
import { semanticThemeRules } from './semantic-highlighting.mjs';

// Adapted from the pinned vscode-lean4 syntaxes/codeblock.json (Apache-2.0).
const leanFence = {
  begin: '(^|\\G)(\\s*)(([`~])\\4{2,})\\s*(?i:(lean4?))(\\s+[^`~]*)?$',
  beginCaptures: {
    3: { name: 'punctuation.definition.markdown' },
    5: { name: 'fenced_code.block.language.markdown' },
    6: { name: 'fenced_code.block.language.attributes.markdown' },
  },
  end: '(^|\\G)(\\2|\\s{0,3})(\\3\\4*)\\s*$',
  endCaptures: { 3: { name: 'punctuation.definition.markdown' } },
  name: 'markup.fenced_code.block.markdown',
  patterns: [
    {
      begin: '(^|\\G)(\\s*)(.*)',
      while: '(^|\\G)(?!\\s*([`~]{3,})\\s*$)',
      contentName: 'meta.embedded.block.lean4',
      patterns: [{ include: 'source.lean4' }],
    },
  ],
};

const [markdownGrammar] = markdown;
const markdownWithLean = {
  ...markdownGrammar,
  aliases: [...markdownGrammar.aliases, 'lean4markdown'],
  repository: {
    ...markdownGrammar.repository,
    fenced_code_block_lean: leanFence,
    fenced_code_block: {
      ...markdownGrammar.repository.fenced_code_block,
      patterns: [
        { include: '#fenced_code_block_lean' },
        ...markdownGrammar.repository.fenced_code_block.patterns,
      ],
    },
  },
};

// Match only within one line and never consume a Lean comment delimiter.
// Nested Lean comments are still handled by the bundled Lean grammar.
const docMarkup = [
  {
    name: 'markup.heading.markdown',
    match: '^[ \\t]*#{1,6}[ \\t]+(?:(?!/-|-/)[^\\r\\n])*',
  },
  {
    name: 'markup.bold.markdown',
    match: String.raw`(?<!\*)\*\*(?![\s*])(?:(?!/-|-/)[^*\r\n])+(?<!\s)\*\*(?!\*)`,
  },
  {
    name: 'markup.italic.markdown.lean-doc',
    match: String.raw`(?<!\*)\*(?![\s*])(?:(?!/-|-/)[^*\r\n])+(?<!\s)\*(?!\*)`,
  },
  {
    name: 'markup.inline.raw.markdown',
    match: '(?<!`)`(?!`)(?:(?!/-|-/)[^`\\r\\n])+`(?!`)',
  },
];

const [leanGrammar] = lean4;
const leanWithDocMarkup = {
  ...leanGrammar,
  repository: {
    ...leanGrammar.repository,
    ...Object.fromEntries(
      ['docComment', 'modDocComment'].map((name) => [
        name,
        {
          ...leanGrammar.repository[name],
          patterns: [{ include: '#blockComment' }, ...docMarkup],
        },
      ]),
    ),
  },
};

export function createLeanHighlighter() {
  const surfaces = modernEditorThemes();
  const themes = Object.entries({ dark: darkPlus, light: lightPlus }).map(
    ([mode, theme]) => {
      const { tokenColors, settings, ...syntax } = theme;
      const syntaxRules = tokenColors ?? settings ?? [];
      const commentColor = syntaxRules.find(({ scope }) =>
        [scope].flat().includes('comment'),
      )?.settings.foreground;
      return {
        ...syntax,
        name: modernThemeId(mode),
        colors: { ...syntax.colors, ...surfaces[mode].colors },
        tokenColors: [
          ...syntaxRules,
          // Shiki's Monaco adapter needs an explicit color/style pair to
          // preserve an italic token that inherits its comment foreground.
          {
            scope: 'markup.italic.markdown.lean-doc',
            settings: { foreground: commentColor, fontStyle: 'italic' },
          },
          ...semanticThemeRules(theme),
        ],
      };
    },
  );
  return createHighlighterCore({
    themes,
    langs: [leanWithDocMarkup, markdownWithLean, toml],
    engine: createJavaScriptRegexEngine(),
  });
}

export async function installLeanHighlighting(
  monaco,
  media,
  report,
  create = createLeanHighlighter,
  onReady,
) {
  try {
    const highlighter = await create();
    shikiToMonaco(highlighter, monaco);
    // The adapter selects its first loaded theme; the OS appearance owns the choice.
    applyEditorAppearance(monaco.editor, media.matches);
    onReady?.(highlighter.getLanguage('lean4'));
    return true;
  } catch (error) {
    report(
      `Lean syntax highlighting is unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
}
