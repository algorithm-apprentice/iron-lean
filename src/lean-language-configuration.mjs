import { defaultUnicodePreferences } from './unicode-preferences.mjs';

// Adapted from vscode-lean4's language-configuration.json and [lean4] defaults
// at 9ac77ca57bf7b7ee5907269142a5bef979aa15bf (Apache-2.0).
const unicodeBrackets = [
  ['⁅', '⁆'],
  ['⁽', '⁾'],
  ['₍', '₎'],
  ['〈', '〉'],
  ['⟮', '⟯'],
  ['⎴', '⎵'],
  ['⟅', '⟆'],
  ['⟦', '⟧'],
  ['⟨', '⟩'],
  ['⟪', '⟫'],
  ['⦃', '⦄'],
  ['《', '》'],
  ['‹', '›'],
  ['«', '»'],
  ['「', '」'],
  ['『', '』'],
  ['【', '】'],
  ['〔', '〕'],
  ['〖', '〗'],
  ['〚', '〛'],
  ['︵', '︶'],
  ['︷', '︸'],
  ['︹', '︺'],
  ['︻', '︼'],
  ['︽', '︾'],
  ['︿', '﹀'],
  ['﹁', '﹂'],
  ['﹃', '﹄'],
  ['﹙', '﹚'],
  ['﹛', '﹜'],
  ['﹝', '﹞'],
  ['（', '）'],
  ['［', '］'],
  ['｛', '｝'],
  ['｢', '｣'],
];
const asciiBrackets = [
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
];
const quotingBrackets = [
  ['`(', ')'],
  ['``(', ')'],
  ['#[', ']'],
  ['@[', ']'],
  ['%[', ']'],
];
const stringPairs = [
  ['"', '"'],
  ['s!"', '"'],
  ['f!"', '"'],
  ['m!"', '"'],
];
const brackets = [...asciiBrackets, ...quotingBrackets, ...unicodeBrackets];
// Let TextMate style string delimiters. Monaco treats shared quote closers as
// unexpected structural brackets, including the opening quote of a string.
const autoClosing = [...brackets, ...stringPairs, ['/-', '-/']];
const surrounding = [
  ...asciiBrackets,
  ...unicodeBrackets,
  ['"', '"'],
  ["'", "'"],
  ['`', '`'],
  ['*', '*'],
];
const wordPattern =
  /([^!`~@$%^&*()\-=+[{\]}⟨⟩⦃⦄⟦⟧⟮⟯‹›<>\\|;:",./\s][^`~@$%^&*()\-=+[{\]}⟨⟩⦃⦄⟦⟧⟮⟯‹›<>\\|;:",./\s]*)/;

export const leanModelDefaults = {
  tabSize: 2,
  indentSize: 2,
  insertSpaces: true,
};
export const leanEditorDefaults = {
  ...leanModelDefaults,
  detectIndentation: false,
  wordSeparators: '`~@$%^&*()-=+[{]}⟨⟩⦃⦄⟦⟧⟮⟯‹›\\|;:",.<>/',
  quickSuggestionsDelay: 200,
  unicodeHighlight: { ambiguousCharacters: false },
};

export function bindLeanLanguage(editor, languages) {
  let registration;
  let closerLeader = false;
  let tracking = false;
  let leanActive = true;
  function updatePairing() {
    const writingAbbreviation = leanActive && tracking;
    const pairing = writingAbbreviation ? 'never' : 'languageDefined';
    editor.updateOptions({
      autoClosingBrackets: pairing,
      autoClosingQuotes: pairing,
      autoClosingComments: pairing,
      autoClosingOvertype:
        writingAbbreviation || (leanActive && closerLeader) ? 'never' : 'auto',
      autoSurround: pairing,
    });
  }
  function setPreferences(value) {
    const leader =
      value.enabled && value.languages.includes('lean4')
        ? value.leader
        : undefined;
    const pairs = (entries) =>
      entries
        .filter(([open]) => !leader || !open.endsWith(leader))
        .map(([open, close]) => ({ open, close }));
    closerLeader =
      !!leader && autoClosing.some(([, close]) => close.includes(leader));
    const previous = registration;
    registration = languages.setLanguageConfiguration('lean4', {
      comments: { lineComment: '--', blockComment: ['/-', '-/'] },
      brackets: closerLeader
        ? brackets.filter(([, close]) => !close.endsWith(leader))
        : brackets,
      autoClosingPairs: pairs(autoClosing),
      surroundingPairs: pairs(surrounding),
      wordPattern,
      onEnterRules: [
        {
          beforeText: /^\s*(·|\.)\s.*$/,
          action: { indentAction: languages.IndentAction.Indent },
        },
      ],
    });
    previous?.dispose();
    updatePairing();
  }
  setPreferences(defaultUnicodePreferences());
  return {
    setPreferences,
    setActive(next) {
      if (leanActive === next) return;
      leanActive = next;
      updatePairing();
    },
    setTracking(next) {
      if (tracking === next) return;
      tracking = next;
      updatePairing();
    },
  };
}
