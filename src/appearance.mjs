// Workbench colors follow VS Code's Dark Modern and Light Modern palettes.
const palettes = {
  dark: {
    canvas: '#1F1F1F',
    text: '#CCCCCC',
    chrome: '#181818',
    border: '#2B2B2B',
    widget: '#202020',
    input: '#313131',
    inputBorder: '#3C3C3C',
    accent: '#0078D4',
    accentHover: '#026EC1',
    hover: '#2B2B2B',
    selection: '#264F78',
    line: '#6E7681',
    placeholder: '#9D9D9D',
    activeLine: '#CCCCCC',
    error: '#F85149',
    warning: '#CCA700',
    link: '#4DAAFC',
    proofCase: '#A1DF90',
    findMatch: '#613214',
    proofSelection: '#1E4D7A',
    shadow: 'rgba(0, 0, 0, 0.36)',
    code: '#2B2B2B',
  },
  light: {
    canvas: '#FFFFFF',
    text: '#3B3B3B',
    chrome: '#F8F8F8',
    border: '#E5E5E5',
    widget: '#F8F8F8',
    input: '#FFFFFF',
    inputBorder: '#CECECE',
    accent: '#005FB8',
    accentHover: '#004E9A',
    hover: '#F2F2F2',
    selection: '#ADD6FF',
    line: '#6E7681',
    placeholder: '#6E7681',
    activeLine: '#171184',
    error: '#C72E0F',
    warning: '#895503',
    link: '#005FB8',
    proofCase: '#1F7A1F',
    findMatch: '#F6D88E',
    proofSelection: '#C9E2FA',
    shadow: 'rgba(0, 0, 0, 0.16)',
    code: '#F8F8F8',
  },
};

export const modernThemeId = (mode) => `iron-lean-${mode}-modern`;

export function modernEditorThemes() {
  return Object.fromEntries(
    Object.entries(palettes).map(([mode, colors]) => [
      mode,
      {
        base: mode === 'dark' ? 'vs-dark' : 'vs',
        inherit: true,
        rules: [],
        colors: {
          'editor.background': colors.canvas,
          'editor.foreground': colors.text,
          'editorGutter.background': colors.canvas,
          'editorLineNumber.foreground': colors.line,
          'editorLineNumber.activeForeground': colors.activeLine,
          'editorInlayHint.foreground': colors.text,
          'editorInlayHint.parameterForeground': colors.text,
          'editorInlayHint.typeForeground': colors.text,
          'editor.selectionBackground': colors.selection,
          'editorWidget.background': colors.widget,
          'editorHoverWidget.background': colors.widget,
          'editorWidget.border': colors.border,
          'editorSuggestWidget.background': colors.widget,
          focusBorder: colors.accent,
          'editorError.foreground': colors.error,
          'editorWarning.foreground': colors.warning,
        },
      },
    ]),
  );
}

export function applyEditorAppearance(editor, dark) {
  editor.setTheme(modernThemeId(dark ? 'dark' : 'light'));
}

export function applyRootAppearance(root, dark) {
  const mode = dark ? 'dark' : 'light';
  root.style.colorScheme = mode;
  root.classList.toggle('vscode-dark', dark);
  root.classList.toggle('vscode-light', !dark);
  for (const [role, color] of Object.entries(palettes[mode])) {
    root.style.setProperty(`--${role}`, color);
  }
}

export function applyInfoviewTypography(root, typography) {
  const { fontFamily, fontSize, lineHeight, isDefault } = typography;
  root.style.setProperty(
    '--infoview-font-family',
    isDefault.fontFamily ? '' : fontFamily,
  );
  root.style.setProperty(
    '--infoview-font-size',
    isDefault.fontSize ? '' : fontSize,
  );
  root.style.setProperty(
    '--infoview-line-height',
    isDefault.lineHeight ? '' : lineHeight,
  );
}

export function bindAppearance(editor, root, media) {
  for (const [mode, theme] of Object.entries(modernEditorThemes())) {
    editor.defineTheme(modernThemeId(mode), theme);
  }
  const update = ({ matches }) => {
    applyRootAppearance(root, matches);
    applyEditorAppearance(editor, matches);
  };
  update(media);
  media.addEventListener('change', update);
}
