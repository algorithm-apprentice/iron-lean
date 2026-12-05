import {
  defaultInfoviewConfig,
  InteractiveHypothesisBundle_nonAnonymousNames,
  renderInfoview,
  TaggedText_stripTags,
} from '@leanprover/infoview';
import { Channel, invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { createTextBuffer } from 'monaco-editor/editor/common/model/textModel.js';
import { FindController } from 'monaco-editor/editor/contrib/find/browser/findController.js';
import * as monaco from 'monaco-editor/editor/editor.api.js';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import { ICommandService } from 'monaco-editor/platform/commands/common/commands.js';
import { IContextKeyService } from 'monaco-editor/platform/contextkey/common/contextkey.js';
import { UndoRedoGroup } from 'monaco-editor/platform/undoRedo/common/undoRedo.js';
import { flushSync } from 'react-dom';
import '../node_modules/@leanprover/infoview/dist/index.css';
import '@xterm/xterm/css/xterm.css';
import './style.css';
import { applyInfoviewTypography, bindAppearance } from './appearance.mjs';
import {
  awaitWithCancellation,
  leanConnection,
  request,
} from './connection.mjs';
import { bindDocumentOutline, outlinePicks } from './document-outline.mjs';
import { Documents } from './documents.mjs';
import {
  composeConfigurationNotice,
  defaultDiagnosticsPreferences,
  defaultInfoviewHostPreferences,
  defaultProofPreferences,
  defaultServerPreferences,
  infoviewUpstreamConfig,
  resolveInfoviewTypography,
  supportsDependencyBuildMode,
} from './editor-preferences.mjs';
import {
  editorRange,
  editorRangeFits,
  editorRangeInModel,
  hoverContents,
  leanContentChanges,
} from './editor-protocol.mjs';
import {
  defaultToolchainPicks,
  MAX_UNINSTALL_SELECTION,
  releaseChannelPicks,
  shouldClearMissingToolchain,
  summarizeUninstallSelection,
} from './elan-manager.mjs';
import {
  comparisonDiffFactory,
  showFileComparison,
} from './file-comparison.mjs';
import {
  clearPanelDocument,
  createEditorApi,
  resetPanelDocument,
} from './infoview-adapter.mjs';
import { bindInfoviewContextMenu } from './infoview-context-menu.mjs';
import {
  afterInfoviewFrames,
  createInfoviewHost,
  createInfoviewSink,
  idleInfoview,
  replayInfoview,
  suspendInfoview,
} from './infoview-host.mjs';
import {
  bindShortcutMatcher,
  bindShortcutSettings,
} from './keyboard-shortcuts.mjs';
import {
  bindLanguageSupport,
  hasCodeActionProvider,
  leanCodeActionCapabilities,
  leanSignatureCapabilities,
} from './language-support.mjs';
import { focusLeanContext, renderLeanContextCard } from './lean-context.mjs';
import {
  diagnosticGutter,
  leanDiagnostics,
  leanProgress,
  proofGlyphs,
} from './lean-diagnostics.mjs';
import { installLeanHighlighting } from './lean-highlighting.mjs';
import { waitForLeanIndex } from './lean-index.mjs';
import {
  bindLeanLanguage,
  leanEditorDefaults,
  leanModelDefaults,
} from './lean-language-configuration.mjs';
import 'monaco-editor/editor/contrib/comment/browser/comment.js';
import { nextPendingSetup, openCacheFilePicks } from './lake-workflows.mjs';
import {
  completeLakefileToml,
  hoverLakefileToml,
  validateLakefileToml,
} from './lakefile-toml.mjs';
import {
  callHierarchy,
  hasModuleHierarchy,
  moduleHierarchy,
  prepareModule,
  referenceSearch,
} from './lean-navigation.mjs';
import { verifyClosedRename } from './lean-rename.mjs';
import { leanSavePlan } from './lean-save.mjs';
import { bindLeanSemanticProvider } from './lean-semantic-provider.mjs';
import { workspaceSymbols } from './lean-symbols.mjs';
import { bindLeanUnicodeInput } from './lean-unicode-input.mjs';
import {
  convertLoogleAbbreviation,
  extractLooglePrefill,
  MAX_LOOGLE_QUERY_BYTES,
  previewLoogleAbbreviation,
  pushLoogleHistory,
  utf8ByteLength,
} from './loogle.mjs';
import { bindNavigationResults } from './navigation-results.mjs';
import { bindProblemsPanel } from './problems-panel.mjs';
import {
  DOWNLOAD_PRESETS,
  suggestDownloadFolderName,
} from './project-download.mjs';
import { filePicks } from './project-paths.mjs';
import { bindProjectSearch } from './project-search.mjs';
import {
  canInsertProofComment,
  proofCommentInsertion,
} from './proof-comment.mjs';
import { ProofContext, proofProgress, toLspPosition } from './proof-state.mjs';
import { leanSemanticCapabilities } from './semantic-highlighting.mjs';
import {
  buildLspLogConfig,
  changedServerPreferenceLabels,
  HELP_RESOURCES,
  visibleSetupIssues,
} from './setup-diagnostics.mjs';
import {
  buildInstallCltConfirmCopy,
  buildInstallElanConfirmCopy,
  buildUninstallElanConfirmCopy,
  buildUpdateElanConfirmCopy,
  planInstallLeanStep,
} from './system-setup.mjs';
import { TerminalPane } from './terminal-pane.mjs';
import { defaultUnicodePreferences } from './unicode-preferences.mjs';
import { bindEditorSettings } from './unicode-settings.mjs';
import { bindUnicodeSymbolPicker } from './unicode-symbol-picker.mjs';
import { symbolHover } from './unicode-symbols.mjs';
import {
  widgetEditablePath,
  widgetEditTargets,
  widgetInsertEdit,
} from './widget-edits.mjs';
import { openWidgetSandbox } from './widget-sandbox-host.mjs';
import { bindWorkbenchPicker } from './workbench-picker.mjs';
import {
  closedEditSource,
  currentDocumentEdits,
  normalizeTextEdits,
  workspaceEditTargets,
} from './workspace-edit.mjs';
import {
  clearUndoHistory,
  editWorkspaceBuffers,
  hasEditHistory,
  recordGroupedEOLChange,
} from './workspace-edit-buffers.mjs';

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
monaco.languages.register({ id: 'lean4', extensions: ['.lean'] });
monaco.languages.register({ id: 'markdown', extensions: ['.md', '.markdown'] });
monaco.languages.register({
  id: 'lean4markdown',
  extensions: ['.lean4markdown'],
});
const lakefileToml = 'lakefile.toml';
monaco.languages.register({ id: 'toml', filenames: [lakefileToml] });
const tomlBrackets = [
  ['[', ']'],
  ['{', '}'],
];
const tomlPairs = tomlBrackets.map(([open, close]) => ({ open, close }));
const tomlQuotes = ['"', "'"].map((quote) => ({ open: quote, close: quote }));
monaco.languages.setLanguageConfiguration('toml', {
  comments: { lineComment: '#' },
  brackets: tomlBrackets,
  autoClosingPairs: [
    ...tomlPairs,
    ...tomlQuotes.map((pair) => ({ ...pair, notIn: ['string', 'comment'] })),
  ],
  surroundingPairs: [...tomlPairs, ...tomlQuotes],
});

const isLeanPath = (path) => path.endsWith('.lean');
const isLeanSource = (tab) => !!tab && isLeanPath(tab.relative);
const isEditableLeanSource = (tab) => isLeanSource(tab) && !tab.readOnly;
const isLakefile = (tab) => !tab?.readOnly && tab?.relative === lakefileToml;
const isProjectLakefile = (path) =>
  path === lakefileToml || path.toLowerCase() === 'lakefile.lean';
const sourceJumps = {
  'go-definition': ['definitionProvider', 'editor.action.revealDefinition'],
  'go-declaration': ['declarationProvider', 'editor.action.revealDeclaration'],
  'go-type-definition': [
    'typeDefinitionProvider',
    'editor.action.goToTypeDefinition',
  ],
};
const indexedNavigation = {
  'go-references': referenceSearch,
  'go-call-hierarchy': callHierarchy,
  'go-module-imports': { ...moduleHierarchy, initialDirection: 'imports' },
  'go-importing-modules': {
    ...moduleHierarchy,
    initialDirection: 'importedBy',
  },
};
const ordinaryEditorOptions = Object.fromEntries(
  ['wordSeparators', 'quickSuggestionsDelay', 'unicodeHighlight'].map((key) => [
    key,
    monaco.editor.EditorOptions[key].defaultValue,
  ]),
);

const element = (id) => document.getElementById(id);
const appearance = window.matchMedia('(prefers-color-scheme: dark)');
bindAppearance(monaco.editor, document.documentElement, appearance);
const editor = monaco.editor.create(
  element('editor'),
  {
    ...leanEditorDefaults,
    automaticLayout: true,
    minimap: { enabled: false },
    fontSize: 14,
    glyphMargin: true,
    model: null,
    fixedOverflowWidgets: true,
    wordBasedSuggestions: 'off',
    'semanticHighlighting.enabled': true,
    gotoLocation: { multipleDefinitions: 'goto' },
  },
  { diffProviderFactoryService: comparisonDiffFactory },
);
const leanLanguage = bindLeanLanguage(editor, monaco.languages);
let editorComposing = false;
editor.onDidCompositionStart(() => {
  editorComposing = true;
});
editor.onDidCompositionEnd(() => {
  editorComposing = false;
});
if (import.meta.env.VITE_IRON_LEAN_E2E === '1') {
  const compositionEvents = { started: 0, ended: 0 };
  editor.onDidCompositionStart(() => {
    compositionEvents.started++;
  });
  editor.onDidCompositionEnd(() => {
    compositionEvents.ended++;
  });
  window.ironLeanTest = {
    compositionEvents: () => compositionEvents,
    emitOutput: (line) => writeOutput(line),
    refreshSemantic: () => semantics.refresh(),
    refreshInlay: () => refreshInlayHints(),
    focusEditor: () => editor.focus(),
    editorAction: (id) => {
      editor.focus();
      const action = editor.getAction(id);
      if (action) return action.run();
      editor.trigger('keyboard', id);
    },
    editorCommand: (id) => editor.trigger('keyboard', id),
    stockAction: (id) => {
      editor.focus();
      return invokeEditorCommand(id);
    },
    hasSymbolCycle: () =>
      Boolean(
        editor.invokeWithinContext((accessor) =>
          accessor.get(IContextKeyService).getContextKeyValue('hasSymbols'),
        ),
      ),
    hasCodeActionProvider: () => hasCodeActionProvider(editor.getModel()),
    type: (text) => {
      editor.focus();
      editor.trigger('keyboard', 'type', { text });
    },
    menu: (action) => invoke('test_file_menu', { action }),
    menuChecked: () => invoke('test_file_menu', { checkedState: true }),
    fileMenu: async (action) => {
      const state = await invoke('test_file_menu', { action });
      return [state['file-open-project'], state['file-save']];
    },
    leanAvailable: () => !toolsBusy() && !transition,
    trustState: () => project?.trust,
    projectId: () => project?.id,
    resize: (width, height) => invoke('test_window_size', { width, height }),
    readyForLanguage: () => Boolean(captureEditor(model)),
    appearance: (dark) => invoke('test_window_appearance', { dark }),
    tab: () =>
      selected && {
        uri: selected.uri,
        relative: selected.relative,
        readOnly: selected.readOnly === true,
      },
    position: (lineNumber, column) =>
      editor.setPosition({ lineNumber, column }),
    selectColumns: (anchor, active) =>
      editor.setSelection(new monaco.Selection(1, anchor, 1, active)),
    setCarets: (positions) =>
      editor.setSelections(
        positions.map(
          ({ lineNumber, column }) =>
            new monaco.Selection(lineNumber, column, lineNumber, column),
        ),
      ),
    selection: () => {
      const selection = editor.getSelection();
      return {
        anchor: selection.selectionStartColumn,
        active: selection.positionColumn,
      };
    },
    replace: (text) => editor.getModel().setValue(text),
    replaceOpenFile: (relative, text) =>
      documents
        .all()
        .find((tab) => tab.relative === relative)
        ?.model.setValue(text),
    replaceFirst: (before, after, undoable = false) => {
      const offset = model.getValue().indexOf(before);
      const start = model.getPositionAt(offset);
      const end = model.getPositionAt(offset + before.length);
      const edits = [
        { range: monaco.Range.fromPositions(start, end), text: after },
      ];
      if (!undoable) return void model.applyEdits(edits);
      editor.pushUndoStop();
      editor.executeEdits('test.replaceFirst', edits, editor.getSelections());
      editor.pushUndoStop();
    },
    cursor: () => editor.getPosition(),
    comparison: () => {
      const diff = monaco.editor.getDiffEditors()[0];
      const pair = diff?.getModel();
      return {
        left: pair?.original.getValue(),
        right: pair?.modified.getValue(),
        changed: diff?.getLineChanges()?.length,
        editable: diff && !diff.getModifiedEditor().getRawOptions().readOnly,
        scratch: monaco.editor
          .getModels()
          .filter(({ uri }) => uri.scheme === 'iron-lean-compare').length,
      };
    },
    comparisonTomlServices: async () => {
      const scratch = monaco.editor
        .getModels()
        .find(
          (candidate) =>
            candidate.uri.scheme === 'iron-lean-compare' &&
            candidate.getLanguageId() === 'toml',
        );
      if (!scratch) return null;
      const position = new monaco.Position(4, 4);
      const [hovers, completion] = await Promise.all([
        invokeEditorCommand('_executeHoverProvider', scratch.uri, position),
        invokeEditorCommand(
          '_executeCompletionItemProvider',
          scratch.uri,
          position,
        ),
      ]);
      return {
        markers: monaco.editor.getModelMarkers({
          owner: 'lakefile',
          resource: scratch.uri,
        }).length,
        hovers: hovers.length,
        suggestions: completion.suggestions.length,
      };
    },
    leanEditorOptions: () => ({
      language: model.getLanguageId(),
      autoClosingOvertype: editor.getRawOptions().autoClosingOvertype,
      tabSize: model.getOptions().tabSize,
      insertSpaces: model.getOptions().insertSpaces,
      wordSeparators: editor.getRawOptions().wordSeparators,
      quickSuggestionsDelay: editor.getRawOptions().quickSuggestionsDelay,
      word: model.getWordAtPosition(editor.getPosition())?.word,
    }),
    text: () => editor.getValue(),
    stop: () => stop(),
    close: () => getCurrentWindow().close(),
    quit: () => invoke('request_quit'),
    definitionAtCursor: () =>
      request(
        active.connection,
        'textDocument/definition',
        {
          textDocument: { uri: selected.uri },
          position: toLspPosition(editor.getPosition()),
        },
        AbortSignal.timeout(5_000),
      ),
    definitionResources: async () => {
      const results = await invokeEditorCommand(
        '_executeDefinitionProvider',
        model.uri,
        editor.getPosition(),
      );
      return results.map(({ uri }) => uri.toString());
    },
    tryDefinition: (uri) => {
      const lease = captureEditor(model);
      return lease ? revealDefinition(lease, uri) : false;
    },
    serverSession: () => active?.session,
    infoviewConfig: () => infoviewConfig,
    infoviewConfigChanges: () => infoviewConfigChanges,
    infoviewPresentation: () => infoview.mode,
    widgetScript: (source, ...args) =>
      dockedWidget?.sandbox?.sink &&
      dockedWidget.sandbox.call(
        'testScript',
        [source, args],
        AbortSignal.timeout(2_000),
      ),
    serverPreferences: () => serverPreferences,
    didOpenModes: [],
    transitionEpoch: () => transitionEpoch,
    dispatchCommand: (id) => runAction(commands[id]?.run),
    restartPanelFile: (uri) => panel.api.restartFile(uri),
    connectPanel: (uri) => panel.api.createRpcSession(uri),
    probeProofComment: async (text, kind = 'above', position) => {
      try {
        await panel.api.insertText(text, kind, position);
        return true;
      } catch {
        return false;
      }
    },
    gutterGlyphs: () =>
      model.getAllDecorations().flatMap(({ range, options }) =>
        options.glyphMarginClassName
          ? [
              {
                line: range.startLineNumber,
                className: options.glyphMarginClassName,
              },
            ]
          : [],
      ),
    lastEditAt: () => selected?.lastEditAt,
    queueRpcBurst: (count, retire = false) => {
      const owner = active;
      const burst = { session: owner.session, sequence: [] };
      window.ironLeanTest.rpcBurst = burst;
      owner.testBurst = burst;
      void request(
        owner.connection,
        '$/ironLeanTest/queueBurst',
        { count },
        AbortSignal.timeout(2_000),
      ).then(
        (reply) => {
          burst.deliveredAtSettlement = burst.sequence.length;
          burst.ok = reply.ok;
        },
        (error) => {
          burst.error = String(error);
        },
      );
      if (retire) owner.connection.dispose();
    },
    renderEditor: () => {
      editor.layout();
      editor.render(true);
      return editor.getLayoutInfo();
    },
    scrollEditorTo: (line) => {
      editor.layout();
      editor.setScrollTop(editor.getTopForLineNumber(line));
      editor.render(true);
    },
    useFoldingGutterOnly: () =>
      editor.updateOptions({ stickyScroll: { enabled: false } }),
    accomplishedHover: () =>
      model
        .getAllDecorations()
        .find(({ options }) =>
          options.glyphMarginClassName?.includes('lean-glyph-accomplished'),
        )?.options.glyphMarginHoverMessage?.value,
    proofDecorations: () =>
      model
        .getAllDecorations()
        .flatMap(({ range, options }) => {
          const kind = options.glyphMarginClassName?.includes(
            'lean-glyph-unsolved',
          )
            ? 'goal'
            : options.className?.includes('squiggly-error')
              ? 'error'
              : undefined;
          return kind
            ? [
                {
                  kind,
                  startLine: range.startLineNumber,
                  startColumn: range.startColumn,
                  endLine: range.endLineNumber,
                  endColumn: range.endColumn,
                },
              ]
            : [];
        })
        .sort((a, b) => a.kind.localeCompare(b.kind)),
    foldingRegions: () => {
      const regions = editor.getContribution('editor.contrib.folding')
        ?.foldingModel?.regions;
      return Array.from({ length: regions?.length ?? 0 }, (_, index) => ({
        start: regions.getStartLineNumber(index),
        end: regions.getEndLineNumber(index),
        kind: regions.getType(index),
        collapsed: regions.isCollapsed(index),
      }));
    },
    captureInlayRefresh: () => {
      const owner = active;
      return () => receiveInlayRefresh(owner);
    },
    splitVisibleHintRanges: () => {
      const controller = editor.getContribution('editor.contrib.InlayHints');
      const previous = controller._getHintsRanges;
      controller._getHintsRanges = () =>
        [1, 2].map(
          (line) =>
            new monaco.Range(line, 1, line, model.getLineMaxColumn(line)),
        );
      return () => {
        controller._getHintsRanges = previous;
      };
    },
    proofProgress: () => ({
      wire: selected?.wireVersion,
      processing: selected?.progress,
      last: active?.lastProgress,
    }),
    deliverDiagnostics: (params) =>
      receiveNotification(active, 'textDocument/publishDiagnostics', params),
    captureDiagnostics: (params) => {
      const owner = active;
      return () =>
        receiveNotification(owner, 'textDocument/publishDiagnostics', params);
    },
    deliverProgress: (params) =>
      receiveNotification(active, '$/lean/fileProgress', params),
    handshakeCompleted: () => active?.handshakeCompleted === true,
    markers: () =>
      monaco.editor.getModelMarkers({ resource: model.uri, owner: 'lean' }),
    openProject: (path) => runAction(() => openProject(path)),
    openLeanFile: (path) => runAction(() => openLeanFile(path)),
    terminalSnapshot: () => terminal.acceptanceSnapshot(),
    terminalInput: (value) => terminal.acceptanceInput(value),
    holdTerminalAck: (hold) => terminal.acceptanceHoldAck(hold),
    pendingAcquireSetup: (value) => {
      if (value !== undefined && project) project.pendingAcquireSetup = value;
      return project?.pendingAcquireSetup ?? null;
    },
  };
}
const context = new ProofContext();
const documents = new Documents();
const glyphDecorations = editor.createDecorationsCollection();
const problems = bindProblemsPanel(
  monaco,
  documents,
  element('problem-rows'),
  element('problems-empty'),
  element('problems-button'),
  (tab, marker) => {
    if (transition) return;
    advanceFileActivation();
    selectTab(tab);
    editor.setSelection(marker);
    editor.revealRangeInCenter(marker);
    editor.focus();
  },
);
const terminal = new TerminalPane({
  pane: element('terminal-pane'),
  mount: element('terminal-view'),
  status: element('terminal-status'),
  dark: appearance.matches,
  host: {
    start(id, size, envPathExtensions, onEvent) {
      const events = new Channel();
      events.onmessage = onEvent;
      return invoke('start_terminal', { id, size, envPathExtensions, events });
    },
    input: (id, text) => invoke('terminal_input', { terminal: id, text }),
    ack: (id, sequence) => invoke('terminal_ack', { terminal: id, sequence }),
    resize: (id, size) => invoke('terminal_resize', { terminal: id, size }),
    stop: (id) => invoke('stop_terminal', { terminal: id }),
  },
  report: displayOperationError,
  onReveal() {
    setBottomView('terminal');
    updateControls();
  },
  onHide() {
    if (bottomView === 'terminal') {
      setBottomView(undefined);
      if (!transition && model) editor.focus();
    }
    updateControls();
  },
  onStateChange() {
    updateControls();
  },
});
let project,
  model,
  selected,
  active,
  missingToolchain,
  missingToolchainDeclared = null;
const setMissingToolchain = (name, declared = null) => {
  missingToolchain = name;
  missingToolchainDeclared = name ? (declared ?? null) : null;
};
let stopping;
let stopFailure;
let transition = false;
let transitionEpoch = 0;
let toolOwner;
let installing = false;
let leanContextKey;
let menuReady = false;
let bottomView;
let bottomIntent = 0;
let moduleCopy;
let comparePath;
let applyingWorkspaceEdit = false;
let fileActivation = 0;
let pendingFileRead;
let tabFocusSequence = 0;
const appWindow = getCurrentWindow();
let serverStoppedReason;
let infoviewRevision = 0;
let lastDetachedPresentation;
let fileMenuRevision = 0;
let fileMenuState;
let commandCatalog = {};
let customShortcuts = {};
const shortcutMatcher = bindShortcutMatcher({
  available: () => menuReady && !transition,
  enabled: (id) => commandEnabled(id),
  run: (id) => void dispatchWorkbenchCommand(id),
  status(text) {
    const pending = element('pending-shortcut');
    pending.textContent = text;
    pending.hidden = !text;
  },
});
const shortcutSettings = bindShortcutSettings(
  element('unicode-settings'),
  () => commandCatalog,
  (value) => {
    customShortcuts = value;
    shortcutMatcher.install(value);
  },
);
const workbenchPicker = bindWorkbenchPicker(
  element('workbench-picker'),
  dialogDecision,
);
const documentOutline = bindDocumentOutline(
  element('outline'),
  element('outline-symbols'),
  element('breadcrumbs'),
  editor,
  captureOutline,
  (range) => {
    if (!transition) selectOutlineRange(range);
  },
  (source, token) => loadDocumentSymbols(source, token),
  () => refreshStickyScroll(),
);
const navigationResults = bindNavigationResults(element('navigation-results'), {
  show() {
    setBottomView('navigation');
    updateControls();
  },
  hide: hideNavigationResults,
  open(lease, { uri, range }, current) {
    return revealDefinition({ ...lease, current }, uri, range, {
      exact: true,
      onActivate: () => hideNavigationResults(false),
    });
  },
});
const projectSearch = bindProjectSearch(element('project-search'), {
  hide: hideProjectSearch,
  capture: captureSearchFiles,
  open: (hit, current) => void runAction(() => openSearchHit(hit, current)),
  replace: (hits, replacement, current) =>
    runAction(() => replaceSearchHits(hits, replacement, current)),
});
const {
  setCapabilities: setLanguageCapabilities,
  loadDocumentSymbols,
  reserveNavigation,
  refreshStickyScroll,
  refreshInlayHints,
  resetFileAnnotations,
  foldingProgressCompleted,
} = bindLanguageSupport(editor, {
  capture: captureEditor,
  captureNavigation: captureNavigationOrigin,
  captureForPosition(source) {
    return withPendingWrite(captureEditor(source, false), selected);
  },
  captureForDocument(source) {
    const lease = captureSemanticDocument(source, false);
    return withPendingWrite(lease, lease?.document);
  },
  captureForEdit: captureEditOrigin,
  captureForRename: captureRenameOrigin,
  request(lease, method, params, signal) {
    if (
      import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
      method === 'textDocument/definition' &&
      window.ironLeanTest.definitionReply
    ) {
      return window.ironLeanTest.definitionReply;
    }
    if (
      import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
      /^textDocument\/(?:definition|declaration|typeDefinition)$/.test(
        method,
      ) &&
      window.ironLeanTest.navigationRequest
    ) {
      return window.ironLeanTest.navigationRequest(method, params, signal, () =>
        request(lease.run.connection, method, params, signal),
      );
    }
    if (
      import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
      (method === 'textDocument/signatureHelp' ||
        method === 'textDocument/inlayHint' ||
        method === 'textDocument/documentHighlight' ||
        method === 'textDocument/foldingRange') &&
      window.ironLeanTest.annotationRequest
    ) {
      return window.ironLeanTest.annotationRequest(method, params, signal, () =>
        request(lease.run.connection, method, params, signal),
      );
    }
    if (method === 'textDocument/documentSymbol')
      return requestIndexed(lease, method, params, signal);
    if (
      import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
      (method === '$/lean/waitForILeans' ||
        method === 'textDocument/prepareRename' ||
        method === 'textDocument/rename')
    ) {
      const send = () => request(lease.run.connection, method, params, signal);
      return window.ironLeanTest.renameRequest
        ? window.ironLeanTest.renameRequest(method, params, signal, send)
        : send();
    }
    if (
      import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
      (method === 'textDocument/codeAction' ||
        method === 'codeAction/resolve') &&
      window.ironLeanTest.codeActionReply
    ) {
      return window.ironLeanTest.codeActionReply(method, params);
    }
    return request(lease.run.connection, method, params, signal);
  },
  run: runAction,
  async applyEdit(lease, reply, rename) {
    if (!lease.current())
      throw new Error('The Lean action is no longer current.');
    const targets = workspaceEditTargets(reply);
    if (
      rename &&
      targets.some((target) =>
        target.edits.some((edit) => edit?.newText !== rename.name),
      )
    ) {
      throw new Error(
        'Lean returned a rename replacement that does not match the requested name.',
      );
    }
    if (targets.length !== 1 || targets[0].uri !== lease.uri) {
      return applyWorkspaceEdit(lease, targets, rename);
    }
    await verifyWorkspaceFiles(lease.id, [lease.uri]);
    if (!lease.current())
      throw new Error('The Lean action is no longer current.');
    const edits = currentDocumentEdits(reply, lease.uri, lease.version, model);
    const trimAutoWhitespace = model.getOptions().trimAutoWhitespace;
    unicodeInput.withoutTracking(() => {
      model.updateOptions({ trimAutoWhitespace: false });
      try {
        editor.pushUndoStop();
        if (!editor.executeEdits('lean.codeAction', edits)) {
          throw new Error('Monaco could not apply the Lean action.');
        }
        editor.pushUndoStop();
      } finally {
        model.updateOptions({ trimAutoWhitespace });
      }
    });
    return true;
  },
  reveal: revealDefinition,
  failed: (error) => setStatus(String(error)),
});
const semantics = bindLeanSemanticProvider({
  capture: captureSemanticDocument,
  async request(lease, signal) {
    const reply = await request(
      lease.run.connection,
      'textDocument/semanticTokens/full',
      { textDocument: { uri: lease.document.uri } },
      signal,
    );
    if (
      import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
      window.ironLeanTest.semanticReply
    )
      return window.ironLeanTest.semanticReply(reply);
    return reply;
  },
});

const setStatus = (value) => {
  element('status').textContent = value;
};
let hasOutput = false;
let diagnosticsPreferences = defaultDiagnosticsPreferences();
const writeOutput = (line) => {
  const output = element('output');
  output.textContent = `${output.textContent}${line}\n`.slice(-40_000);
  let controlsChanged = false;
  if (!hasOutput && output.textContent.length > 0) {
    hasOutput = true;
    controlsChanged = true;
  }
  if (
    diagnosticsPreferences.autofocusOutput &&
    bottomView === undefined &&
    !transition &&
    !editorComposing &&
    !document.querySelector('dialog[open]')
  ) {
    setBottomView('output');
    controlsChanged = true;
  }
  if (controlsChanged) updateControls();
};

const canConvertAbbreviation = editor.createContextKey(
  'leanAbbreviationActive',
  false,
);
const unicodeInput = bindLeanUnicodeInput(
  editor,
  (available, tracking) => {
    leanLanguage.setTracking(tracking);
    canConvertAbbreviation.set(available);
    updateControls();
  },
  writeOutput,
);
let unicodePreferences = defaultUnicodePreferences();
let proofPreferences = defaultProofPreferences();
let infoviewConfig = defaultInfoviewConfig;
let infoviewTypography = resolveInfoviewTypography();
let infoviewConfigChanges = 0;
let widgetsEnabled = false;
let serverPreferences = defaultServerPreferences();
let configurationNotice = null;
const editorSettings = bindEditorSettings(
  element('unicode-settings'),
  ({ unicode, proof }) => {
    unicodePreferences = unicode;
    unicodeInput.setPreferences(unicode);
    leanLanguage.setPreferences(unicode);
    proofPreferences = proof;
    document.documentElement.style.setProperty(
      '--lean-unsolved-light',
      proof.unsolvedLightColor ?? '',
    );
    document.documentElement.style.setProperty(
      '--lean-unsolved-dark',
      proof.unsolvedDarkColor ?? '',
    );
    updateProofGlyphs();
  },
  writeOutput,
  (overrides, { startup = false, reset = false } = {}) => {
    widgetsEnabled = overrides.enableWidgets === true;
    if (!widgetsEnabled) {
      widgetPanel.clearState();
      failedDetachedWidgetRun = undefined;
    }
    if (startup) {
      const autoOpen =
        overrides.autoOpen ?? defaultInfoviewHostPreferences().autoOpen;
      infoview.setVisible(autoOpen);
    }
    infoviewTypography = resolveInfoviewTypography(overrides);
    applyInfoviewTypography(document.documentElement, infoviewTypography);
    const nextUpstream = infoviewUpstreamConfig(
      overrides,
      defaultInfoviewConfig,
    );
    const upstreamChanged =
      JSON.stringify(nextUpstream) !== JSON.stringify(infoviewConfig);
    infoviewConfig = nextUpstream;
    if (startup || reset || upstreamChanged) {
      infoviewConfigChanges++;
      void infoview.sink.api.changedInfoviewConfig(infoviewConfig);
    }
    renderLeanContext();
  },
  (server) => {
    serverPreferences = server;
    refreshConfigurationNotice();
  },
  () => {
    if (
      active?.ready &&
      !active.broken &&
      supportsDependencyBuildMode(active.leanVersion) === false
    ) {
      return {
        dependencyBuildUnavailableReason: `Unavailable on Lean ${active.leanVersion} (requires Lean 4.2.0 or newer; older servers always build dependencies).`,
      };
    }
    return {};
  },
  shortcutSettings,
  (diagnostics) => {
    diagnosticsPreferences = diagnostics;
    refreshConfigurationNotice();
  },
);
const copyToClipboard = (text) => {
  if (
    import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
    window.ironLeanTest.clipboardWrite
  ) {
    return window.ironLeanTest.clipboardWrite(text);
  }
  return navigator.clipboard.writeText(text);
};
const symbolPicker = bindUnicodeSymbolPicker(element('symbol-picker'), editor, {
  abbreviations: unicodeInput.abbreviations,
  capture: captureSymbolTarget,
  copy: copyToClipboard,
  report: setStatus,
  applyEdit: unicodeInput.withoutTracking,
});

monaco.languages.registerHoverProvider('lean4', {
  provideHover(source, position) {
    const hover = symbolHover(
      unicodeInput.abbreviations(),
      source.getLineContent(position.lineNumber),
      position.column - 1,
    );
    return (
      hover && {
        range: new monaco.Range(
          position.lineNumber,
          position.column,
          position.lineNumber,
          position.column + hover.length,
        ),
        contents: hoverContents({ kind: 'plaintext', value: hover.text }),
      }
    );
  },
});
function isAdmittedLakefileModel(source) {
  return (
    project &&
    !project.standaloneFile &&
    !source.isDisposed() &&
    workspaceTab(lakefileToml)?.model === source
  );
}
monaco.languages.registerCompletionItemProvider('toml', {
  triggerCharacters: ['[', '.', '=', ' ', '"', "'"],
  provideCompletionItems(source, { lineNumber, column }) {
    if (!isAdmittedLakefileModel(source)) return;
    const kinds = monaco.languages.CompletionItemKind;
    const suggestions = completeLakefileToml(
      source.getValue(),
      lineNumber,
      column,
    ).map(({ kind, ...item }) => ({
      ...item,
      kind: { key: kinds.Property, value: kinds.Value, header: kinds.Struct }[
        kind
      ],
    }));
    return { suggestions };
  },
});
monaco.languages.registerHoverProvider('toml', {
  provideHover(source, { lineNumber, column }) {
    if (isAdmittedLakefileModel(source))
      return hoverLakefileToml(source.getValue(), lineNumber, column);
  },
});
editor.addCommand(
  monaco.KeyCode.Tab,
  () => {
    void unicodeInput.convert();
  },
  'editorTextFocus && leanAbbreviationActive && !suggestWidgetVisible && !inSnippetMode && !editorTabMovesFocus && !findInputFocussed && !replaceInputFocussed',
);

const highlightFailure =
  import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
  import.meta.env.VITE_IRON_LEAN_HIGHLIGHT_FAIL === '1';
let proofCommentGrammar;
void installLeanHighlighting(
  monaco,
  appearance,
  writeOutput,
  highlightFailure
    ? async () => {
        throw new Error('injected initialization failure');
      }
    : undefined,
  (grammar) => {
    proofCommentGrammar = grammar;
  },
);

function displayConfiguration(notice = null) {
  configurationNotice = notice;
  const banner = element('configuration');
  banner.textContent = notice?.banner ?? '';
  banner.hidden = !notice;
  renderLeanContext();
}

function refreshConfigurationNotice(run = active) {
  if (!run || active !== run || !run.ready || run.broken) {
    displayConfiguration(null);
    return;
  }
  displayConfiguration(
    composeConfigurationNotice({
      changedFiles: run.changedConfigFiles ?? [],
      configCheckError: run.configCheckError ?? '',
      changedServerPreferences: changedServerPreferenceLabels(
        run.launchPreferences,
        serverPreferences,
        diagnosticsPreferences.logging,
      ),
      defaultToolchainChanged: Boolean(run.defaultToolchainChanged),
      standalone: run.standalone,
    }),
  );
}

function updateNotificationScrollTarget() {
  const message = element('operation-error');
  if (message.scrollHeight > message.clientHeight) message.tabIndex = 0;
  else message.removeAttribute('tabindex');
}

function displayOperationError(error) {
  const notification = element('operation-notification');
  const message = element('operation-error');
  const text =
    error instanceof Error ? error.message || error.name : String(error);
  if (!notification.hidden && message.textContent === text) return;
  message.textContent = text;
  notification.hidden = false;
  message.scrollTop = 0;
  updateNotificationScrollTarget();
  element('operation-announcement').textContent = text;
}

function dismissOperationError() {
  const restoreFocus =
    document.activeElement === element('dismiss-operation-error');
  element('operation-notification').hidden = true;
  element('operation-error').textContent = '';
  element('operation-announcement').textContent = '';
  if (restoreFocus) {
    if (model) editor.focus();
    else element(project ? 'problems-button' : 'welcome-open').focus();
  }
}

function checkConfiguration(run, ready = false) {
  run.configChecks = (run.configChecks ?? Promise.resolve()).then(async () => {
    if (active !== run || run.broken) return;
    try {
      const changed = await invoke('inspect_configuration', {
        id: run.projectId,
        session: run.session,
        ready,
      });
      if (active === run && !run.broken) {
        run.changedConfigFiles = changed;
        run.configCheckError = '';
        refreshConfigurationNotice(run);
      }
    } catch (error) {
      if (active === run && !run.broken) {
        run.configCheckError = String(error);
        refreshConfigurationNotice(run);
      }
    }
  });
  return run.configChecks;
}

const panelHost = {
  documentForUri: (uri) => documents.get(uri),
  workerForUri(uri) {
    const tab = documents.get(uri);
    if (
      project?.trust === 'trusted' &&
      active?.projectId === project.id &&
      active.ready &&
      !active.broken &&
      isEditableLeanSource(tab)
    ) {
      return active.open.get(tab);
    }
  },
  isValidPosition: (uri, position) =>
    Boolean(
      editorRangeInModel(
        { start: position, end: position },
        documents.get(uri)?.model,
      ),
    ),
  isSynchronized: (uri) => synchronizedLeanDocument(active, documents.get(uri)),
  request(method, params, signal) {
    if (
      import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
      window.ironLeanTest.rejectInteractiveGoals &&
      method === '$/lean/rpc/call' &&
      params?.method === 'Lean.Widget.getInteractiveGoals'
    ) {
      return Promise.reject(new Error('Injected interactive goal failure'));
    }
    const sending = request(active.connection, method, params, signal);
    if (
      import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
      method === '$/lean/rpc/connect' &&
      window.ironLeanTest.rpcConnectReply
    ) {
      return sending.then(window.ironLeanTest.rpcConnectReply);
    }
    if (
      import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
      method === '$/lean/rpc/call' &&
      params?.method === 'Lean.Widget.highlightMatches' &&
      window.ironLeanTest.highlightMatchesReply
    ) {
      return sending.then(window.ironLeanTest.highlightMatchesReply);
    }
    return sending;
  },
  notify: (method, params) =>
    active.connection.sendNotification(method, params),
  async copy(text) {
    try {
      await copyToClipboard(text);
    } catch (error) {
      displayOperationError(error);
    }
  },
  insertProofComment: applyProofComment,
  async saveConfig(config) {
    try {
      await editorSettings.saveInfoview(config);
    } catch (error) {
      displayOperationError(error);
    }
  },
  async reveal(uri, range, current = () => true) {
    const lease = captureEditor(model);
    if (!lease) return;
    const revealed = await revealDefinition(
      {
        ...lease,
        current: () => current() && lease.current(),
      },
      uri,
      editorRange(range),
    );
    if (revealed && infoview.detached) await focusMainWindow();
  },
  restartFile: (uri) => runAction(() => restartLeanFile(uri)),
  receivedGoals(selection, goals) {
    if (selection === context.current() && active?.ready) {
      active.goals = goals;
      showProofStatus(active);
      updateControls();
    }
  },
};
const panel = createEditorApi(context, panelHost);
let dockedWidget;
let detachedWidget;
let detachedWidgetRun;
let failedDetachedWidgetRun;
const widgetPanel = createEditorApi(context, panelHost, {
  widgetsCurrent: () => Boolean(currentWidget()),
});

function resetInfoviewSessions() {
  panel.reset();
  widgetPanel.reset();
}

function eligibleWidgetRun() {
  if (
    widgetsEnabled &&
    project?.trust === 'trusted' &&
    active?.projectId === project.id &&
    active.ready &&
    !active.broken
  )
    return active;
}

function currentWidget() {
  const renderer = infoview.detached ? detachedWidget : dockedWidget;
  if (
    !infoview.pending &&
    renderer?.ready &&
    renderer.run === eligibleWidgetRun()
  )
    return renderer;
}
const dockedInfoview = createInfoviewSink(
  renderInfoview(panel.api, element('infoview')),
  panel,
);
const infoviewContextMenu = bindInfoviewContextMenu(
  element('infoview-context-menu'),
  {
    container: element('infoview'),
    captureLease() {
      const run = active;
      const tab = selected;
      const proofSelection = context.current();
      if (
        transition ||
        toolsBusy() ||
        element('proof-pane').hidden ||
        element('infoview').hidden ||
        project?.trust !== 'trusted' ||
        !run?.ready ||
        run.broken ||
        run.projectId !== project.id ||
        !isEditableLeanSource(tab) ||
        !proofSelection
      )
        return undefined;
      const version = tab.wireVersion;
      return {
        current: () =>
          !transition &&
          !toolsBusy() &&
          !element('proof-pane').hidden &&
          !element('infoview').hidden &&
          project?.trust === 'trusted' &&
          active === run &&
          run.ready &&
          !run.broken &&
          run.projectId === project.id &&
          selected === tab &&
          isEditableLeanSource(tab) &&
          tab.wireVersion === version &&
          context.isCurrent(proofSelection),
      };
    },
    copy: copyToClipboard,
    dispatch: (action) => dockedInfoview.api.clickedContextMenu(action),
    reportError: displayOperationError,
    focusFallback() {
      if (model) editor.focus();
      else element(project ? 'problems-button' : 'welcome-open').focus();
    },
  },
);

const infoview = createInfoviewHost(dockedInfoview, {
  dockedSink(mode) {
    if (mode === 'reattaching' && eligibleWidgetRun()) return idleInfoview;
    if (!dockedWidget?.sandbox) return dockedInfoview;
    return dockedWidget.sandbox.sink ?? idleInfoview;
  },
  open: (epoch) => invoke('open_infoview_window', { epoch }),
  close: (epoch) => invoke('close_infoview_window', { epoch }),
  async send(epoch, packet) {
    if (import.meta.env.VITE_IRON_LEAN_E2E === '1') {
      const held = window.ironLeanTest.beforeDetachedSend?.();
      if (held) await held;
    }
    return invoke('send_to_infoview_window', { epoch, packet });
  },
  focus: (epoch) => invoke('focus_infoview_window', { epoch }),
  async activateRemote(bridge, id, signal) {
    const run = eligibleWidgetRun();
    detachedWidgetRun = run;
    const renderer =
      run && run !== failedDetachedWidgetRun
        ? { id, run, ready: false }
        : undefined;
    detachedWidget = renderer;
    const isolated = await bridge.call(
      'activate',
      [id, Boolean(renderer)],
      signal,
    );
    if (renderer && detachedWidget === renderer)
      renderer.ready = isolated === true;
  },
  async focusDocked(show) {
    await focusMainWindow(true);
    if (!show && !transition) {
      if (model) editor.focus();
      else element(project ? 'problems-button' : 'welcome-open').focus();
    }
  },
  suspendDocked(sink) {
    infoviewContextMenu.dismiss();
    if (dockedWidget?.sandbox) dockedWidget.sandbox.close();
    else flushSync(() => suspendInfoview(sink, infoviewDocuments()));
    dockedWidget = undefined;
  },
  reset: resetInfoviewSessions,
  replay: replayCurrentInfoview,
  changed() {
    lastDetachedPresentation = undefined;
    setDockedPaneVisible(infoview.visible);
    updateControls();
  },
  handlers: detachedEditorHandlers,
  report: displayOperationError,
});

function reconcileWidgetRenderer() {
  const run = eligibleWidgetRun();
  if (infoview.detached) {
    if (!infoview.pending && run !== detachedWidgetRun)
      void infoview.refreshRemote();
    return;
  }
  if (infoview.pending || dockedWidget?.run === run) return;
  const previous = dockedWidget;
  previous?.sandbox?.close();
  dockedWidget = undefined;
  resetInfoviewSessions();
  if (!run) {
    if (previous?.sandbox) void replayCurrentInfoview(dockedInfoview);
    return;
  }
  if (!previous?.sandbox)
    flushSync(() => suspendInfoview(dockedInfoview, infoviewDocuments()));
  const renderer = { run, ready: false };
  const fallback = (error) => {
    if (dockedWidget !== renderer) return;
    renderer.ready = false;
    renderer.sandbox = undefined;
    resetInfoviewSessions();
    displayOperationError(error);
    renderLeanContext();
    void replayCurrentInfoview(dockedInfoview);
  };
  renderer.sandbox = openWidgetSandbox(
    element('proof-pane'),
    (method, args, signal) =>
      handleWidgetAction(renderer, method, args, signal),
    fallback,
  );
  dockedWidget = renderer;
  void renderer.sandbox.ready
    .then((sink) => {
      if (dockedWidget !== renderer) return;
      renderer.ready = true;
      renderLeanContext();
      return replayCurrentInfoview(sink);
    })
    .catch(fallback);
}

function infoviewDocuments() {
  return documents
    .all()
    .filter(isEditableLeanSource)
    .map((tab) => ({
      uri: tab.uri,
      version: tab.wireVersion,
      diagnostics: tab.diagnostics ?? [],
      progress: tab.progress ?? [],
    }));
}

function cursorLocation(selection) {
  return (
    selection && {
      uri: selection.uri,
      range: { start: selection.position, end: selection.position },
    }
  );
}

function replayCurrentInfoview(sink) {
  const initialized = active && !active.broken && active.initializeResult;
  const snapshot = {
    initialized,
    stopped: serverStoppedReason,
    config: infoviewConfig,
    documents: infoviewDocuments(),
    location:
      initialized && synchronizedLeanDocument(active, selected)
        ? cursorLocation(context.current())
        : undefined,
  };
  if (sink === dockedInfoview)
    return flushSync(() => replayInfoview(sink, snapshot));
  return replayInfoview(sink, snapshot);
}

function detachedEditorHandlers(_subscriptions, isActive) {
  const api = panel.api;
  const directActive = () =>
    isActive() && !infoview.pending && !currentWidget();
  const activeCall = (handler) => (args, signal) => {
    if (!directActive())
      throw new Error('The detached InfoView is no longer active.');
    return handler(args, signal);
  };
  const usable = (revision) =>
    isActive() && !transition && !toolsBusy() && revision === infoviewRevision;
  return {
    ...Object.fromEntries(
      Object.entries(infoviewRpcHandlers(api)).map(([method, handler]) => [
        method,
        activeCall(handler),
      ]),
    ),
    widgetAction: ([id, method, args], signal) => {
      if (!isActive() || detachedWidget?.id !== id)
        throw new Error('The isolated InfoView has closed.');
      return handleWidgetAction(detachedWidget, method, args, signal);
    },
    widgetFailed: ([id, message]) => {
      if (!isActive() || currentWidget()?.id !== id) return;
      detachedWidget.ready = false;
      failedDetachedWidgetRun = detachedWidget.run;
      displayOperationError(String(message).slice(0, 4_000));
      // Fall back once for this run, until re-enabled or the server changes.
      void infoview.refreshRemote();
    },
    showDocument: ([document, revision]) => {
      const current = () => directActive() && usable(revision);
      if (current() && typeof document?.uri === 'string') {
        return api.showDocument(document, current);
      }
    },
    restartFile: ([uri, revision]) => {
      if (directActive() && usable(revision)) return api.restartFile(uri);
    },
    saveConfig: ([config, revision]) => {
      if (directActive() && usable(revision)) return api.saveConfig(config);
    },
    leanContext: ([id, revision]) => {
      if (usable(revision)) return runAction(() => activateLeanContext(id));
    },
    requestClose: () => {
      if (isActive()) return infoview.attach(false);
    },
    reportError: ([message]) => {
      if (isActive() && typeof message === 'string')
        displayOperationError(message.slice(0, 4_000));
    },
  };
}

function infoviewRpcHandlers(api) {
  return {
    sendClientRequest: ([uri, method, params], abortSignal) =>
      api.sendClientRequest(uri, method, params, { abortSignal }),
    sendClientNotification: (args) => api.sendClientNotification(...args),
    createRpcSession: ([uri], signal) => api.createRpcSession(uri, signal),
    closeRpcSession: ([id]) => api.closeRpcSession(id),
    readPersistentState: (args) => api.readPersistentState(...args),
    savePersistentState: (args) => api.savePersistentState(...args),
    deletePersistentState: (args) => api.deletePersistentState(...args),
  };
}

const widgetApi = widgetPanel.api;
const widgetRpc = infoviewRpcHandlers(widgetApi);

async function handleWidgetAction(renderer, method, args, signal) {
  if (import.meta.env.VITE_IRON_LEAN_E2E === '1') {
    const held = window.ironLeanTest.beforeWidgetAction?.(method);
    if (held) await held;
  }
  const activeRenderer = () => currentWidget() === renderer && !signal.aborted;
  if (!renderer || !activeRenderer() || !Array.isArray(args))
    throw new Error('The isolated InfoView has closed.');
  if (Object.hasOwn(widgetRpc, method)) return widgetRpc[method](args, signal);
  if (method === 'reportError') {
    if (typeof args[0] === 'string')
      displayOperationError(args[0].slice(0, 4_000));
    return;
  }
  const [revision, first, second, third] = args;
  const usable = () =>
    activeRenderer() &&
    revision === infoviewRevision &&
    (infoview.visible || infoview.detached) &&
    showInfoviewProof() &&
    canUseInfoViewDisplay();
  if (!usable()) throw new Error('The widget action is no longer current.');
  switch (method) {
    case 'showDocument':
      if (typeof first?.uri !== 'string')
        throw new Error('Invalid document location.');
      return widgetApi.showDocument(first, usable);
    case 'restartFile':
      return widgetApi.restartFile(first);
    case 'saveConfig':
      return widgetApi.saveConfig(first);
    case 'requestClose':
      if (infoview.detached) void infoview.attach(false);
      return;
    case 'copyToClipboard':
      return confirmWidgetCopy(first, activeRenderer);
    case 'insertText': {
      const tab =
        third == null ? selected : documents.get(third?.textDocument?.uri);
      const position =
        third == null ? toLspPosition(editor.getPosition()) : third.position;
      return applyWidgetProposal(
        widgetInsertEdit(tab, first, second, position),
        activeRenderer,
      );
    }
    case 'applyEdit':
      return applyWidgetProposal(first, activeRenderer);
    default:
      throw new Error('Unsupported widget action.');
  }
}

function applyWidgetProposal(edit, current) {
  const source = captureEditOrigin(model);
  if (!source) throw new Error('There is no current editable Lean document.');
  const lease = {
    ...source,
    current: (owner) => current() && source.current(owner),
  };
  const targets = widgetEditTargets(edit);
  for (const { uri } of targets) {
    const relative = documents.get(uri)?.relative ?? closedEditPath(uri);
    if (!widgetEditablePath(relative))
      throw new Error('Widgets can only edit ordinary project Lean sources.');
  }
  return applyWorkspaceEdit(lease, targets, undefined, { widget: true });
}

function confirmWidgetCopy(text, current) {
  if (typeof text !== 'string' || utf8ByteLength(text) > 1024 * 1024)
    throw new Error(
      'Widget clipboard text is invalid or exceeds the size limit.',
    );
  const source = captureEditor(model);
  if (!source) throw new Error('There is no current Lean document.');
  return projectTransition(async (owner) => {
    const valid = () => current() && source.current(owner);
    const preview = element('infoview-copy-preview');
    const note = element('infoview-copy-note');
    preview.textContent = text.slice(0, 4096).toWellFormed();
    note.textContent =
      'Only the beginning is shown. Copy will copy the full text.';
    note.hidden = text.length <= 4096;
    try {
      const choice = await dialogDecision(
        element('infoview-copy'),
        undefined,
        valid,
        true,
      );
      if (choice !== 'copy' || !valid()) return false;
      await invoke('copy_infoview_text', { text });
      return true;
    } finally {
      preview.textContent = '';
    }
  });
}

function focusMainWindow(force = false) {
  if (
    import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
    window.ironLeanTest.focusMainWindow
  )
    return window.ironLeanTest.focusMainWindow();
  if (force || infoview.detached || infoview.pending)
    return invoke('focus_main_window');
}

function dismissInfoviewMenu() {
  infoviewContextMenu.dismiss();
  infoviewRevision++;
  syncDetachedPresentation();
}

let proofCommentRequest;

function formattedProofGoals(goals) {
  return goals
    .map(({ userName, hyps, type }) =>
      [
        ...(userName ? [`case ${userName}`] : []),
        ...hyps.map(
          (hyp) =>
            `${InteractiveHypothesisBundle_nonAnonymousNames(hyp).join(' ')} : ${TaggedText_stripTags(hyp.type)}${hyp.val ? ` := ${TaggedText_stripTags(hyp.val)}` : ''}`,
        ),
        `⊢ ${TaggedText_stripTags(type)}`,
      ].join('\n'),
    )
    .join('\n\n');
}

async function copyProofComment() {
  const lease = captureEditor(model);
  if (
    !lease ||
    !active.goals?.length ||
    proofCommentRequest ||
    infoview.pending
  )
    return;
  const sink = infoview.sink;
  if (import.meta.env.VITE_IRON_LEAN_E2E === '1')
    await window.ironLeanTest.beforeCopyProofComment?.();
  if (!lease.current() || !active.goals?.length || infoview.sink !== sink)
    return;
  const line = editor.getPosition().lineNumber;
  if (!proofCommentAllowed(line)) {
    throw new Error(
      'Cannot safely insert a proof comment at this line. Copy the proof text instead.',
    );
  }
  const payload = `/-\n${formattedProofGoals(active.goals)}\n-/`;
  if (infoview.detached || dockedWidget?.sandbox?.sink === sink) {
    let insert;
    try {
      insert = infoview.detached
        ? await infoview.call('copyToComment', [], 2_000)
        : await dockedWidget.sandbox.call(
            'copyToComment',
            [],
            AbortSignal.timeout(2_000),
          );
    } catch (error) {
      if (infoview.sink === sink && lease.current()) throw error;
      return;
    }
    if (
      infoview.sink === sink &&
      lease.current() &&
      isCurrentProofComment(payload) &&
      insert?.kind === 'above' &&
      insert.position === undefined &&
      insert.text === payload &&
      proofCommentAllowed(line)
    ) {
      insertProofComment(line, payload);
      if (infoview.detached) await focusMainWindow();
    }
    return;
  }
  proofCommentRequest = { lease, line, payload };
  try {
    if (
      import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
      window.ironLeanTest.proofCommentDispatch
    ) {
      return window.ironLeanTest.proofCommentDispatch();
    }
    return sink.api.requestedAction({ kind: 'copyToComment' });
  } finally {
    // The pinned InfoView calls insertText synchronously during event dispatch.
    proofCommentRequest = undefined;
  }
}

function proofCommentAllowed(line) {
  const prefix = model.getValueInRange(new monaco.Range(1, 1, line, 1));
  return canInsertProofComment(proofCommentGrammar, prefix);
}

function isCurrentProofComment(payload) {
  return (
    active?.goals?.length &&
    payload === `/-\n${formattedProofGoals(active.goals)}\n-/`
  );
}

function applyProofComment(payload) {
  const pending = proofCommentRequest;
  proofCommentRequest = undefined;
  if (!pending?.lease.current() || pending.payload !== payload) {
    throw new Error('There is no matching current proof-comment request.');
  }
  insertProofComment(pending.line, payload);
}

function insertProofComment(line, payload) {
  const indentation = model.getLineContent(line).match(/^[ \t]*/)[0];
  const text = proofCommentInsertion(payload, indentation, model.getEOL());
  const range = new monaco.Range(line, 1, line, 1);
  unicodeInput.withoutTracking(() => {
    editor.pushUndoStop();
    if (
      !editor.executeEdits('lean.proofComment', [
        { range, text, forceMoveMarkers: true },
      ])
    ) {
      throw new Error('The proof comment could not be inserted.');
    }
    editor.pushUndoStop();
  });
  editor.focus();
}

function captureEditor(source, requireSynchronization = true) {
  const { id } = project ?? {};
  const run = active;
  const tab = selected;
  const selection = context.current();
  if (
    !id ||
    !isEditableLeanSource(tab) ||
    tab.model !== source ||
    !run?.ready ||
    run.broken ||
    (requireSynchronization && !synchronizedLeanDocument(run, tab)) ||
    !selection
  )
    return undefined;
  return {
    id,
    run,
    uri: tab.uri,
    version: selection.version,
    diagnostics: tab.diagnostics ?? [],
    current: (owner) =>
      (!transition || owner === transition) &&
      project?.id === id &&
      active === run &&
      !run.broken &&
      selected === tab &&
      context.isCurrent(selection) &&
      tab.wireVersion === selection.version,
  };
}

function captureNavigationOrigin(
  source,
  requireSynchronization = true,
  owner = false,
) {
  const lease = captureEditor(source, requireSynchronization);
  if (!lease?.current(owner) || project.trust !== 'trusted') return undefined;
  const activation = fileActivation;
  const epoch = transitionEpoch;
  return {
    ...lease,
    current: () =>
      fileActivation === activation &&
      transitionEpoch === epoch &&
      lease.current(owner) &&
      (!requireSynchronization ||
        synchronizedLeanDocument(lease.run, selected)),
  };
}

function captureEditOrigin(source) {
  const lease = captureEditor(source);
  if (!lease?.current()) return undefined;
  const opened = new Map(
    documents
      .all()
      .filter(isEditableLeanSource)
      .map((tab) => [
        tab.uri,
        {
          tab,
          synchronized: lease.run.open.get(tab)?.version,
          version: tab.wireVersion,
        },
      ]),
  );
  return { ...lease, opened };
}

function withPendingWrite(lease, tab) {
  const opened = lease?.run.open.get(tab);
  if (!opened || !lease.current()) return undefined;
  return {
    ...lease,
    pending: opened.pending,
    synchronized: () => !opened.opening && opened.version === lease.version,
  };
}

function captureWorkspaceIndex(run) {
  const owner = project;
  const tabs = documents.all().filter(isEditableLeanSource);
  const indexDocuments = tabs.map((tab) => ({
    uri: tab.uri,
    tab,
    version: tab.wireVersion,
    pending: run.open.get(tab)?.pending,
  }));
  return {
    indexDocuments,
    current: () =>
      project === owner &&
      active === run &&
      !run.broken &&
      documents.all().filter(isEditableLeanSource).length === tabs.length &&
      indexDocuments.every(
        ({ uri, tab, version }) => documents.match(uri, version) === tab,
      ),
    synchronized: () =>
      indexDocuments.every(
        ({ tab, version }) => run.open.get(tab)?.version === version,
      ),
  };
}

function captureRenameOrigin(source) {
  const lease = captureEditor(source, false);
  if (!lease?.current()) return undefined;
  const index = captureWorkspaceIndex(lease.run);
  return {
    ...lease,
    ...index,
    current: (owner) => lease.current(owner) && index.current(),
    opened: new Map(
      index.indexDocuments.map(({ uri, tab, version }) => [
        uri,
        { tab, version, synchronized: version },
      ]),
    ),
  };
}

function captureSemanticDocument(source, requireSynchronization = true) {
  const run = active;
  const document = documents.all().find((tab) => tab.model === source);
  if (
    !run?.ready ||
    run.broken ||
    !isEditableLeanSource(document) ||
    (requireSynchronization && !synchronizedLeanDocument(run, document))
  )
    return undefined;
  const version = document.wireVersion;
  return {
    run,
    document,
    uri: document.uri,
    version,
    current: () =>
      active === run &&
      !run.broken &&
      documents.match(document.uri, version) === document,
  };
}

function captureOutline(source) {
  const lease = captureSemanticDocument(source);
  if (!lease?.run.capabilities?.documentSymbolProvider) return undefined;
  return { ...lease, current: () => source === model && lease.current() };
}

function selectOutlineRange(range) {
  advanceFileActivation();
  editor.setSelection(range);
  editor.revealRangeInCenter(range);
  editor.focus();
}

function captureSymbolTarget() {
  const tab = selected;
  if (!isEditableLeanSource(tab) || !model) return undefined;
  const source = model;
  const activation = tabFocusSequence;
  const version = source.getVersionId();
  const selections = editor.getSelections();
  if (!selections?.length) return undefined;
  const selectionKey = JSON.stringify(selections);
  return {
    model: source,
    selections,
    current: () =>
      selected === tab &&
      model === source &&
      tabFocusSequence === activation &&
      source.getVersionId() === version &&
      JSON.stringify(editor.getSelections()) === selectionKey,
  };
}

function openSymbolPicker(mode) {
  if (mode === 'insert' && !captureSymbolTarget()) return;
  return projectTransition(() => symbolPicker(mode, dialogDecision));
}

async function revealDefinition(lease, uri, range, { exact, onActivate } = {}) {
  if (!lease.current()) return false;
  let tab = documents.get(uri);
  if (tab && !isLeanSource(tab)) return false;
  try {
    let snapshot;
    if (!tab) {
      snapshot = await invoke('read_definition_file', {
        id: lease.id,
        session: lease.run.session,
        uri,
      });
      if (import.meta.env.VITE_IRON_LEAN_E2E === '1')
        await window.ironLeanTest.beforeDefinitionOpen?.();
      if (!lease.current()) return false;
      tab = documents.get(snapshot.uri);
    }
    if (!(tab ?? snapshot).readOnly) {
      await verifyWorkspaceFiles(lease.id, [(tab ?? snapshot).uri]);
      if (!lease.current() || (tab && documents.get(tab.uri) !== tab))
        return false;
    }
    if (exact) {
      // Use Monaco's own BOM and line-ending handling for an unopened file.
      const buffer = tab ? undefined : createTextBuffer(snapshot.text, 1);
      try {
        if (!editorRangeFits(range, tab?.model ?? buffer.textBuffer)) {
          setStatus('Lean returned an invalid source selection.');
          return false;
        }
      } finally {
        buffer?.disposable.dispose();
      }
    }
    tab ??= admitTab(snapshot);
    onActivate?.();
    const activation = advanceFileActivation();
    const alreadySynchronized = synchronizedLeanDocument(lease.run, tab);
    selectTab(tab);
    if (range) {
      editor.setSelection(range);
      editor.revealRangeInCenter(range);
    }
    editor.focus();
    await openLeanDocument(lease.run, tab);
    if (!alreadySynchronized && active === lease.run && selected === tab)
      sendCursor(true);
    return !exact || (activation === fileActivation && selected === tab);
  } catch (error) {
    if (lease.current()) setStatus(String(error));
    return false;
  }
}

function sendCursor(force = false) {
  if (applyingWorkspaceEdit) return;
  dismissInfoviewMenu();
  const caret = selected ? editor.getPosition() : undefined;
  const locationLabel = element('cursor-position');
  locationLabel.hidden = !caret;
  locationLabel.textContent = caret
    ? `Ln ${caret.lineNumber}, Col ${caret.column}`
    : '';
  if (!isEditableLeanSource(selected)) {
    context.clear();
    navigationResults.retireStale();
    void infoview.sink.cursor(undefined);
    if (isLakefile(selected)) setStatus('Editing Lakefile');
    else if (selected && !isLeanSource(selected)) setStatus('Editing Markdown');
    else if (selected?.readOnly) setStatus('Read-only Lean source');
    else if (active?.ready && !active.broken)
      setStatus('Lean is ready. Open a file to check it.');
    return;
  }
  const position = toLspPosition(caret);
  const previous = context.current();
  const current = context.select(selected.uri, selected.wireVersion, position);
  navigationResults.retireStale();
  documentOutline.followCaret();
  if (!force && previous === current) return;
  if (active?.ready) {
    const hadGoals = active.goals?.length;
    active.goals = undefined;
    if (hadGoals || previous?.version !== current.version) updateControls();
    showProofStatus(active);
    if (!synchronizedLeanDocument(active, selected)) return;
  }
  const sink = infoview.sink;
  const firstCursor = !sink.initialized;
  void sink.cursor(cursorLocation(current));
  if (firstCursor) void sink.api.changedInfoviewConfig(infoviewConfig);
}

function showProofStatus(run) {
  if (!run.ready || run.broken || !selected || !context.current()) return;
  const result = proofProgress(
    context.current().position,
    selected.progress ?? [],
    run.goals,
  );
  const labels = {
    waiting: 'Waiting for goal information',
    processing: 'Checking proof',
    failed: 'Lean could not check this position',
    'no-goals': 'No goals at the cursor',
    goals: 'Proof state available',
  };
  setStatus(`${labels[result]} · ${run.toolchain}`);
}

async function notify(run, method, params, { forwardToPanel = true } = {}) {
  if (import.meta.env.VITE_IRON_LEAN_E2E === '1' && params?.textDocument?.uri) {
    window.ironLeanTest.documentTraffic?.push({
      method,
      uri: params.textDocument.uri,
    });
    window.ironLeanTest.documentNotification?.(method, params);
  }
  await run.connection.sendNotification(method, params);
  const sink = infoview.sink;
  if (forwardToPanel && active === run && sink.client.has(method)) {
    await sink.api.sentClientNotification(method, params);
  }
}

function receiveNotification(run, method, params) {
  if (!run || active !== run || run.broken) return;
  let forward = params;
  if (method === 'textDocument/publishDiagnostics') {
    const document = documents.match(params.uri, params.version);
    if (!document || !run.open.has(document)) return;
    const snapshot = leanDiagnostics(
      params.diagnostics,
      document.model,
      monaco.MarkerSeverity,
    );
    monaco.editor.setModelMarkers(document.model, 'lean', snapshot.markers);
    document.diagnostics = snapshot.forward;
    document.proofDiagnostics = snapshot.proofs;
    if (document === selected) updateProofGlyphs();
    forward = { ...params, diagnostics: snapshot.forward };
  } else if (method === '$/lean/fileProgress') {
    const { uri, version } = params.textDocument;
    if (import.meta.env.VITE_IRON_LEAN_E2E === '1') run.lastProgress = params;
    const document = documents.match(uri, version);
    if (!document || !run.open.has(document)) return;
    document.progress = leanProgress(params.processing, document.model);
    document.progressVersion =
      Array.isArray(params.processing) &&
      document.progress.length === params.processing.length
        ? version
        : undefined;
    if (synchronizedLeanDocument(run, document))
      semantics.complete(document, version);
    if (
      document.progressVersion === version &&
      document.progress.length === 0
    ) {
      foldingProgressCompleted(document.model);
      documentOutline.complete(document.model);
    }
    if (document === selected) {
      showProofStatus(run);
      updateProofGlyphs();
    }
    if (run.open.get(document).panelEditVersion === version) return;
    forward = { ...params, processing: document.progress };
  }
  const sink = infoview.sink;
  if (sink.server.has(method))
    void sink.api.gotServerNotification(method, forward);
}

function receiveInlayRefresh(run) {
  if (run && active === run && run.ready && !run.broken) {
    refreshInlayHints();
    if (import.meta.env.VITE_IRON_LEAN_E2E === '1') {
      window.ironLeanTest.acceptedInlayRefreshes =
        (window.ironLeanTest.acceptedInlayRefreshes ?? 0) + 1;
    }
  }
  // Lean encodes a successful unit result as an empty JSON object.
  return {};
}

const glyphDescriptions = {
  checking: 'Lean is checking this line',
  fatal: 'Lean could not check this line',
  error: 'Lean reported an error on this line',
  warning: 'Lean reported a warning on this line',
  unsolved: 'Unsolved proof goals',
  accomplished: 'Proof goals accomplished',
};
const statusIcons = {
  checking: 'codicon-sync',
  fatal: 'codicon-error',
  error: 'codicon-error',
  warning: 'codicon-warning',
  unsolved: 'codicon-warning',
};
const accomplishedIcons = {
  'double-checkmark': 'codicon-check-all',
  'circled-checkmark': 'codicon-pass',
  octopus: 'lean-glyph-octopus',
  tada: 'lean-glyph-tada',
};

let proofGlyphTimer;
function updateProofGlyphs() {
  clearTimeout(proofGlyphTimer);
  const tab = selected;
  if (!isEditableLeanSource(tab)) {
    glyphDecorations.clear();
    return;
  }
  const run = active;
  const version = tab.wireVersion;
  const proof = tab.proofDiagnostics ?? [];
  const remaining =
    (tab.lastEditAt ?? -Infinity) +
    proofPreferences.editDelayMs -
    performance.now();
  if (run && !run.broken && proof.length && remaining > 0) {
    proofGlyphTimer = setTimeout(() => {
      if (active === run && selected === tab && tab.wireVersion === version)
        updateProofGlyphs();
    }, Math.ceil(remaining));
  }
  const diagnostics = proofPreferences.showDiagnosticGutter
    ? diagnosticGutter(
        monaco.editor.getModelMarkers({
          owner: 'lean',
          resource: tab.model.uri,
        }),
        monaco.MarkerSeverity,
      )
    : [];
  const glyphs = proofGlyphs(
    remaining > 0 ? [] : proof,
    tab.progress ?? [],
    diagnostics,
  );
  glyphDecorations.set(
    glyphs.flatMap(({ line, lane, kind }) => {
      if (kind === 'unsolved' && !proofPreferences.showUnsolved) return [];
      const icon =
        kind === 'accomplished'
          ? accomplishedIcons[proofPreferences.accomplished]
          : statusIcons[kind];
      if (!icon) return [];
      const description = glyphDescriptions[kind];
      return [
        {
          range: new monaco.Range(line, 1, line, 1),
          options: {
            description,
            glyphMarginClassName: `codicon ${icon} lean-glyph-${kind}`,
            glyphMargin: {
              position:
                lane === 'proof'
                  ? monaco.editor.GlyphMarginLane.Right
                  : monaco.editor.GlyphMarginLane.Left,
            },
            glyphMarginHoverMessage: { value: description },
          },
        },
      ];
    }),
  );
}

function fail(run, reason) {
  if (active !== run) return;
  dismissInfoviewMenu();
  run.broken = true;
  if (project?.id === run.projectId) project.leanFailure = reason;
  setLanguageCapabilities();
  semantics.configure();
  displayConfiguration(null);
  editorSettings.refreshServerStatus();
  void Promise.all(documents.all().map((document) => clearDocument(document)));
  setStatus(reason);
  void setInfoviewStopped({ message: 'Lean server unavailable', reason });
  updateControls();
}

function receiveStatus(run, event) {
  if (active !== run) return;
  if (event.kind === 'output') writeOutput(event.line);
  if (event.kind === 'workspaceFailure')
    fail(run, 'Lake could not load this workspace. See Lean output.');
  if (event.kind === 'configurationChanged' && run.configurationReady)
    void checkConfiguration(run);
  if (event.kind === 'closed') {
    if (!run.broken) fail(run, event.reason);
    run.connection.dispose();
    resetInfoviewSessions();
    void invoke('stop_lean', { session: run.session }).catch((error) =>
      writeOutput(String(error)),
    );
  }
}

function stop() {
  if (stopping) return stopping;
  if (stopFailure) return Promise.reject(stopFailure);
  const run = active;
  if (!run) return Promise.resolve();
  active = undefined;
  navigationResults.retireStale();
  workbenchPicker.retireStale();
  documentOutline.refresh();
  const pending = stopRun(run);
  stopping = pending;
  const clear = () => {
    if (stopping === pending) stopping = undefined;
  };
  void pending.then(clear, clear);
  return pending;
}

async function stopRun(run) {
  try {
    dismissInfoviewMenu();
    displayConfiguration(null);
    editorSettings.refreshServerStatus();
    setLanguageCapabilities();
    semantics.configure();
    resetInfoviewSessions();
    context.restart();
    await Promise.all(
      documents.all().map((document) => {
        // Monaco retains the last overlay while a semantic request is settling.
        if (isLeanSource(document))
          document.model.tokenization.setSemanticTokens(null, false);
        return clearDocument(document);
      }),
    );
    await infoview.sink.cursor(undefined);
    if (import.meta.env.VITE_IRON_LEAN_E2E === '1')
      await window.ironLeanTest.beforeStopDisplay?.();
    await setInfoviewStopped({
      message: 'Lean server stopped',
      reason: '',
    });
  } catch (error) {
    displayOperationError(error);
  }
  try {
    if (run.ready && !run.broken) {
      try {
        const deadline = AbortSignal.timeout(750);
        await request(run.connection, 'shutdown', null, deadline);
        deadline.throwIfAborted();
        const exit =
          import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
          window.ironLeanTest.stopExitWrite
            ? window.ironLeanTest.stopExitWrite()
            : run.connection.sendNotification('exit');
        await awaitWithCancellation(exit, deadline);
      } catch {
        /* The host will terminate the process group. */
      }
    }
    run.connection.dispose();
  } catch (error) {
    displayOperationError(error);
  }
  try {
    if (import.meta.env.VITE_IRON_LEAN_E2E === '1')
      await window.ironLeanTest.beforeStopLean?.();
    await invoke('stop_lean', { session: run.session });
  } catch (error) {
    writeOutput(String(error));
    stopFailure = new Error(
      'Lean could not be stopped. Restart Iron Lean before starting Lean again.',
    );
    setStatus(stopFailure.message);
    throw stopFailure;
  }
}

function setInfoviewStopped(reason) {
  serverStoppedReason = reason;
  return infoview.sink.api.serverStopped(reason);
}

function clearDocument(document, updatePanel = resetPanelDocument) {
  if (!isLeanSource(document)) return Promise.resolve();
  if (updatePanel === resetPanelDocument) {
    panel.retireDocument(document.uri);
    widgetPanel.retireDocument(document.uri);
  }
  document.progress = [];
  document.diagnostics = [];
  document.progressVersion = undefined;
  document.proofDiagnostics = [];
  monaco.editor.setModelMarkers(document.model, 'lean', []);
  if (document === selected) updateProofGlyphs();
  return updatePanel(infoview.sink.api, document.uri, document.wireVersion);
}

function button(text, label, action) {
  const control = document.createElement('button');
  control.textContent = text;
  control.setAttribute('aria-label', label);
  control.addEventListener('click', () => void runAction(action));
  return control;
}

function codicon(name, role = '') {
  const icon = document.createElement('span');
  icon.className = `codicon codicon-${name} ${role}`.trim();
  icon.setAttribute('aria-hidden', 'true');
  return icon;
}

function fileLabel(control, text) {
  const label = document.createElement('span');
  label.className = 'file-label';
  label.textContent = text;
  control.replaceChildren(codicon('file'), label);
}

function updateExplorerSelection() {
  for (const row of element('files').querySelectorAll('button[data-file]')) {
    if (row.dataset.file === selected?.relative && !selected.readOnly) {
      row.setAttribute('aria-current', 'true');
      for (
        let folder = row.parentElement.closest('details');
        folder;
        folder = folder.parentElement.closest('details')
      ) {
        folder.open = true;
      }
    } else row.removeAttribute('aria-current');
  }
}

function renderTree() {
  const root = element('files');
  const expanded = new Set(
    Array.from(
      root.querySelectorAll('details[open]'),
      (directory) => directory.dataset.folder,
    ),
  );
  root.replaceChildren();
  const directories = new Map([['', root]]);
  const parentOf = (path) =>
    directories.get(path.slice(0, Math.max(0, path.lastIndexOf('/'))));
  for (const path of project.folders) {
    const directory = document.createElement('details');
    const label = document.createElement('summary');
    const title = document.createElement('span');
    title.className = 'file-label';
    title.textContent = path.split('/').at(-1);
    label.title = path;
    label.dataset.folder = path;
    directory.dataset.folder = path;
    directory.open = expanded.has(path);
    label.append(
      codicon('chevron-right', 'tree-disclosure'),
      codicon('folder', 'tree-closed-folder'),
      codicon('folder-opened', 'tree-open-folder'),
      title,
    );
    directory.append(label);
    parentOf(path).append(directory);
    directories.set(path, directory);
  }
  for (const relative of project.files) {
    const name = relative.split('/').at(-1);
    const leaf = button(name, `Open ${relative}`, () => openFile(relative));
    leaf.dataset.file = relative;
    leaf.title = relative;
    fileLabel(leaf, name);
    parentOf(relative).append(leaf);
  }
  const outer = project;
  for (const relative of outer.nestedProjects) {
    const name = relative.split('/').at(-1);
    const leaf = button(
      `${name} · Project`,
      `Open nested project ${relative}`,
      () => {
        if (project === outer)
          return openProject(undefined, {
            kind: 'nested',
            id: outer.id,
            relative,
          });
      },
    );
    leaf.dataset.nestedProject = relative;
    leaf.title = relative;
    const label = document.createElement('span');
    label.className = 'file-label';
    label.textContent = `${name} · Project`;
    leaf.replaceChildren(codicon('folder'), label);
    parentOf(relative).append(leaf);
  }
  updateExplorerSelection();
}

function renderTabs() {
  element('tabs').replaceChildren(
    ...documents.all().map((tab) => {
      const item = document.createElement('span');
      const name = tab.relative.split('/').at(-1);
      const suffix = tab.readOnly
        ? ' · Read-only'
        : documents.dirty(tab)
          ? ' •'
          : '';
      const focus = button(
        `${name}${suffix}`,
        `${tab.relative}${tab.readOnly ? ', Read-only' : ''}`,
        () => {
          if (!transition) {
            advanceFileActivation();
            selectTab(tab);
            editor.focus();
          }
        },
      );
      focus.setAttribute('aria-current', String(tab === selected));
      focus.title = tab.recoveryPath ?? tab.relative;
      fileLabel(focus, `${name}${suffix}`);
      item.append(
        focus,
        button('×', `Close ${tab.relative}`, () => closeTab(tab)),
      );
      return item;
    }),
  );
  updateControls();
}

function selectTab(tab) {
  if (selected === tab) return;
  dismissInfoviewMenu();
  unicodeInput.detach();
  if (selected) selected.viewState = editor.saveViewState();
  selected = tab;
  if (tab) tab.lastFocused = ++tabFocusSequence;
  updateExplorerSelection();
  model = tab?.model;
  const lean = isLeanSource(tab);
  editor.updateOptions(lean ? leanEditorDefaults : ordinaryEditorOptions);
  leanLanguage.setActive(lean);
  // Monaco initializes Code Actions from the model change using the current editor options.
  editor.updateOptions({ readOnly: tab?.readOnly === true });
  editor.setModel(model ?? null);
  updateProofGlyphs();
  if (tab?.viewState) editor.restoreViewState(tab.viewState);
  unicodeInput.attach(isEditableLeanSource(tab) ? model : undefined);
  sendCursor(true);
  renderTabs();
  maybeOfferTrust();
}

function advanceFileActivation() {
  const activation = ++fileActivation;
  navigationResults.retireStale();
  return activation;
}

function workspaceTab(relative) {
  return documents
    .all()
    .find((tab) => !tab.readOnly && tab.relative === relative);
}

function verifyWorkspaceFiles(id, uris) {
  return invoke('verify_workspace_files', { id, uris });
}

async function openFile(relative, selection) {
  const owner = project;
  const listing = owner?.files;
  if (
    !listing?.includes(relative) ||
    !(selection ? selection.current() : !transition)
  )
    return false;
  const activation = advanceFileActivation();
  const current = () =>
    project === owner &&
    owner.files === listing &&
    (selection
      ? activation === fileActivation && selection.current()
      : !transition);
  const activate = (tab) => {
    selection?.onActivate?.();
    selectTab(tab);
    if (selection?.range) {
      editor.setSelection(selection.range);
      editor.revealRangeInCenter(selection.range);
    }
    editor.focus();
  };
  const existing = workspaceTab(relative);
  if (existing) {
    await verifyWorkspaceFiles(owner.id, [existing.uri]);
    if (
      !current() ||
      activation !== fileActivation ||
      documents.get(existing.uri) !== existing
    )
      return false;
    if (selection?.validate && !selection.validate(existing)) return false;
    activate(existing);
    return true;
  }
  pendingFileRead = activation;
  try {
    const snapshot =
      selection?.snapshot ??
      (await invoke('read_workspace_file', {
        id: owner.id,
        relative,
      }));
    if (import.meta.env.VITE_IRON_LEAN_E2E === '1') {
      await window.ironLeanTest.beforeFileActivation?.(relative);
    }
    if (!current() || snapshot.relative !== relative) return false;
    const live = documents.get(snapshot.uri);
    if (selection?.validate && !selection.validate(live, snapshot))
      return false;
    const tab = live ?? admitTab(snapshot);
    if (activation === fileActivation) {
      activate(tab);
    } else renderTabs();
    const run = active;
    if (run?.ready && !run.broken) {
      const opening = openLeanDocument(run, tab);
      if (selection?.snapshot) {
        // The native selection is complete once the tab is active. A slow
        // Lean write must not hold the workbench transition.
        const opened = run.open.get(tab);
        const currentOpen = () =>
          active === run &&
          documents.get(tab.uri) === tab &&
          run.open.get(tab) === opened;
        void opening
          .then(() => {
            if (currentOpen() && selected === tab) sendCursor(true);
          })
          .catch((error) => {
            if (currentOpen()) displayOperationError(error);
          });
        return true;
      }
      await opening;
    }
    if (selected === tab) sendCursor(true);
    return true;
  } finally {
    if (pendingFileRead === activation) pendingFileRead = undefined;
    if (project === owner) maybeOfferTrust();
  }
}

function createLeanModel(text, resource) {
  const source = monaco.editor.createModel(text, 'lean4', resource);
  source.updateOptions(leanModelDefaults);
  return source;
}

function languageForPath(relative) {
  if (relative === lakefileToml) return 'toml';
  if (isLeanPath(relative)) return 'lean4';
  return relative.endsWith('.lean4markdown') ? 'lean4markdown' : 'markdown';
}

function createSourceModel(text, resource, relative) {
  const language = languageForPath(relative);
  if (language === 'lean4') return createLeanModel(text, resource);
  const source = monaco.editor.createModel(text, language, resource);
  source.detectIndentation(true, 4);
  return source;
}

function admitTab(snapshot, stagedModel) {
  const existing = documents.get(snapshot.uri);
  if (existing) return existing;
  const resource = monaco.Uri.parse(snapshot.uri);
  const source =
    stagedModel ??
    createSourceModel(snapshot.text, resource, snapshot.relative);
  const display = stagedModel ? snapshot.text : source.getValue();
  const tab = documents.open(snapshot, display);
  tab.bom = !stagedModel && snapshot.text.startsWith('\ufeff') ? '\ufeff' : '';
  tab.model = source;
  if (stagedModel && source.getValue() !== tab.text) {
    documents.edit(tab, source.getValue());
  }
  tab.model.onDidChangeContent((event) => changeDocument(tab, event));
  if (isLakefile(tab)) {
    tab.model.onWillDispose(() => clearTimeout(tab.lakefileValidationTimer));
    validateLakefile(tab);
  }
  return tab;
}

function validateLakefile(tab) {
  clearTimeout(tab.lakefileValidationTimer);
  const markers = validateLakefileToml(tab.model.getValue()).map(
    ({ severity, ...marker }) => ({
      ...marker,
      source: 'Lakefile',
      severity:
        severity === 'error'
          ? monaco.MarkerSeverity.Error
          : monaco.MarkerSeverity.Warning,
    }),
  );
  tab.lakefileValidatedVersion = tab.wireVersion;
  monaco.editor.setModelMarkers(tab.model, 'lakefile', markers);
}

function scheduleLakefileValidation(tab) {
  clearTimeout(tab.lakefileValidationTimer);
  const owner = project;
  const source = tab.model;
  const version = source.getVersionId();
  tab.lakefileValidationTimer = setTimeout(() => {
    if (
      project === owner &&
      documents.get(tab.uri) === tab &&
      tab.model === source &&
      !source.isDisposed() &&
      source.getVersionId() === version
    )
      validateLakefile(tab);
  }, 150);
  problems.render();
}

function normalizeSavedTab(tab, plan) {
  const source = tab.model;
  const visible = selected === tab;
  const view = visible ? editor.saveViewState() : tab.viewState;
  const states = view?.cursorState ?? [];
  const moved = states.map((state) => ({
    ...state,
    selectionStart: plan.mapPosition(state.selectionStart),
    position: plan.mapPosition(state.position),
  }));
  const selections = (cursorStates) =>
    cursorStates.map(
      ({ selectionStart, position }) =>
        new monaco.Selection(
          selectionStart.lineNumber,
          selectionStart.column,
          position.lineNumber,
          position.column,
        ),
    );
  const target = selections(moved);
  const group = new UndoRedoGroup();
  const trimAutoWhitespace = source.getOptions().trimAutoWhitespace;
  const apply = () => {
    source.updateOptions({ trimAutoWhitespace: false });
    try {
      source.pushStackElement();
      if (plan.edits.length) {
        source.pushEditOperations(
          selections(states),
          plan.edits,
          () => target,
          group,
        );
        source.pushStackElement();
      }
      if (source.getEOL() !== '\n') {
        // Keep the text offsets and EOL change in separate entries so Monaco
        // replays offsets in their original EOL coordinate space on undo.
        recordGroupedEOLChange(
          source,
          monaco.editor.EndOfLineSequence.LF,
          target,
          group,
        );
      }
      if (visible && target.length) editor.setSelections(target);
      else if (view) {
        view.cursorState = moved;
        if (view.viewState?.firstPosition)
          view.viewState.firstPosition = plan.mapPosition(
            view.viewState.firstPosition,
          );
      }
    } finally {
      source.updateOptions({ trimAutoWhitespace });
    }
  };
  if (visible) unicodeInput.withoutTracking(apply);
  else apply();
  return tab.wireVersion;
}

async function saveTab(tab) {
  if (tab.readOnly || !documents.canSave(tab)) return;
  const id = project.id;
  const plan = isLeanSource(tab) ? leanSavePlan(tab.text) : undefined;
  const bom = !isLeanSource(tab) ? (tab.bom ?? '') : '';
  const formatting = plan
    ? {
        format: () => plan.text,
        display: () => plan.text,
        apply: () => normalizeSavedTab(tab, plan),
      }
    : bom
      ? {
          format: (text) => `${bom}${text}`,
          display: (_text, original) => original,
        }
      : undefined;
  try {
    const saving = documents.save(
      tab,
      async (snapshot) => {
        if (import.meta.env.VITE_IRON_LEAN_E2E === '1') {
          await window.ironLeanTest.beforeSave?.();
        }
        return invoke('save_workspace_file', { id, ...snapshot });
      },
      formatting,
    );
    updateControls();
    const result = await saving;
    if (
      isProjectLakefile(tab.relative) &&
      active &&
      !active.broken &&
      active.configurationReady &&
      active.projectId === id
    ) {
      void checkConfiguration(active);
    }
    return result;
  } catch (error) {
    throw new Error(`Could not save ${tab.relative}: ${error}`);
  } finally {
    renderTabs();
  }
}

async function dialogDecision(
  dialog,
  onShow,
  current = () => true,
  forceFocus = false,
) {
  const focusing = focusMainWindow(forceFocus);
  if (focusing) await focusing;
  if (!current()) return 'cancel';
  const previous = document.activeElement;
  return new Promise((resolve) => {
    dialog.returnValue = 'cancel';
    dialog.addEventListener(
      'close',
      () => {
        if (['cancel', 'copied', 'inserted'].includes(dialog.returnValue)) {
          if (
            previous instanceof HTMLElement &&
            previous !== document.body &&
            previous.isConnected &&
            !previous.matches(':disabled')
          ) {
            previous.focus();
          } else if (model) editor.focus();
        }
        resolve(dialog.returnValue);
      },
      { once: true },
    );
    dialog.showModal();
    onShow?.();
  });
}

function unsavedDecision() {
  return dialogDecision(element('unsaved'));
}

function closedEditPath(uri) {
  const url = new URL(uri);
  const root = new URL(project.rootUri).pathname.replace(/\/?$/, '/');
  if (
    url.protocol !== 'file:' ||
    url.host ||
    url.search ||
    url.hash ||
    !url.pathname.startsWith(root)
  ) {
    throw new Error(
      'The Lean action targets a file outside the current project.',
    );
  }
  const parts = url.pathname
    .slice(root.length)
    .split('/')
    .map(decodeURIComponent);
  if (
    parts.some(
      (part) => !part || part === '.' || part === '..' || /[/\\\0]/.test(part),
    )
  ) {
    throw new Error('Lean returned an invalid project file URI.');
  }
  return parts.join('/');
}

async function workspaceEditTarget(
  lease,
  { uri, version, edits },
  rename,
  widget,
) {
  const tab = documents.get(uri);
  const original = lease.opened.get(uri);
  if (tab) {
    const wire = tab.wireVersion;
    if (
      !isEditableLeanSource(tab) ||
      (widget && !widgetEditablePath(tab.relative)) ||
      lease.run.open.get(tab)?.version !== wire ||
      (version != null
        ? version !== wire
        : original?.tab !== tab ||
          original.version !== wire ||
          original.synchronized !== wire)
    ) {
      throw new Error(
        `The Lean edit target is read-only or has changed: ${tab.relative}.`,
      );
    }
    const modelVersion = tab.model.getVersionId();
    return {
      uri,
      tab,
      relative: tab.relative,
      source: tab.model,
      edits: normalizeTextEdits(edits, tab.model),
      current: () =>
        documents.match(uri, wire) === tab &&
        tab.model.getVersionId() === modelVersion &&
        lease.run.open.get(tab)?.version === wire,
    };
  }
  if (original || version != null)
    throw new Error(
      'A versioned or previously open Lean edit target has changed.',
    );
  const relative = closedEditPath(uri);
  if (!isLeanPath(relative))
    throw new Error('Lean actions can only edit Lean source files.');
  const read = () => invoke('read_workspace_file', { id: lease.id, relative });
  const snapshot = await read();
  if (
    snapshot.uri !== uri ||
    !isLeanPath(snapshot.relative) ||
    (widget && !widgetEditablePath(snapshot.relative))
  )
    throw new Error(`The Lean edit target is not canonical: ${relative}.`);
  const plan = planClosedWorkspaceEdit(snapshot, edits, read);
  if (rename) verifyClosedRename(plan.source, edits, rename.spelling, snapshot);
  return plan;
}

function planClosedWorkspaceEdit(
  snapshot,
  edits,
  read,
  operation = 'this Lean action',
) {
  const { uri, relative } = snapshot;
  const source = closedEditSource(snapshot.text, relative);
  const resource = monaco.Uri.parse(uri);
  const current = () => {
    if (hasEditHistory(resource))
      throw new Error(
        `Open ${relative} before retrying ${operation}; the file has retained undo history.`,
      );
    return !documents.get(uri) && !monaco.editor.getModel(resource);
  };
  const normalized = normalizeTextEdits(edits, source);
  if (normalized.length && !current())
    throw new Error(`The Lean edit target has changed: ${relative}.`);
  return {
    uri,
    relative,
    source,
    resource,
    snapshot,
    read,
    current,
    edits: normalized,
  };
}

function renderWorkspaceEditPreview(targets, replacement = false) {
  element('workspace-edit-heading').textContent = replacement
    ? 'Review Project Replacements'
    : 'Review Lean changes';
  element('workspace-edit-files').replaceChildren(
    ...targets.map((target) => {
      const section = document.createElement('section');
      const title = document.createElement('h3');
      title.textContent = replacement
        ? `${target.relative} (${target.edits.length})`
        : target.relative;
      section.append(title);
      if (target.snapshot) {
        const basis = document.createElement('p');
        basis.textContent = replacement
          ? 'Applying uses the captured disk snapshot.'
          : 'Lean did not supply a base version. Applying uses the disk snapshot shown here.';
        section.append(basis);
      }
      for (const { range, text } of target.edits) {
        const change = document.createElement('pre');
        change.textContent = `Line ${range.startLineNumber}, column ${range.startColumn}\nBefore: ${target.source.getValueInRange(range) || '(empty)'}\nAfter: ${text || '(empty)'}`;
        section.append(change);
      }
      return section;
    }),
  );
}

function updateWorkspaceEditOverflow() {
  if (!element('workspace-edit-preview').open) return;
  const files = element('workspace-edit-files');
  const hint = element('workspace-edit-scroll');
  hint.hidden = true;
  hint.hidden = files.scrollHeight <= files.clientHeight;
}

function commitWorkspaceEdit(run, targets, label) {
  const staged = [];
  unicodeInput.withoutTracking(() => {
    applyingWorkspaceEdit = true;
    try {
      const buffers = targets.map((target) => {
        if (target.tab) return { model: target.tab.model, edits: target.edits };
        if (import.meta.env.VITE_IRON_LEAN_E2E === '1')
          window.ironLeanTest.beforeWorkspaceModel?.(staged.length);
        const source = createSourceModel(
          target.snapshot.text,
          target.resource,
          target.relative,
        );
        staged.push({ target, source });
        if (source.getValue() !== target.snapshot.text) {
          throw new Error(
            `Monaco could not preserve the disk text of ${target.relative}.`,
          );
        }
        return { model: source, edits: target.edits };
      });
      editWorkspaceBuffers(
        buffers,
        editor,
        import.meta.env.VITE_IRON_LEAN_E2E === '1'
          ? window.ironLeanTest.beforeWorkspaceEdit
          : undefined,
        label,
      );
    } catch (error) {
      for (const { source } of staged) source.dispose();
      for (const { tab } of targets) {
        if (!tab) continue;
        if (isLakefile(tab)) {
          validateLakefile(tab);
          continue;
        }
        const opened = run?.open.get(tab);
        // Undo restores Monaco’s alternative version but advances its event version.
        if (
          opened?.alternativeVersion === tab.model.getAlternativeVersionId() &&
          opened.eol === tab.model.getEOL()
        ) {
          opened.modelVersion = tab.model.getVersionId();
        }
        const snapshot = leanDiagnostics(
          tab.diagnostics,
          tab.model,
          monaco.MarkerSeverity,
        );
        monaco.editor.setModelMarkers(tab.model, 'lean', snapshot.markers);
      }
      updateProofGlyphs();
      throw error;
    } finally {
      applyingWorkspaceEdit = false;
    }
  });

  for (const { tab } of targets) {
    if (tab) changeDocument(tab);
  }
  const opened = staged.map(({ target, source }) =>
    admitTab(target.snapshot, source),
  );
  renderTabs();
  if (run?.ready && !run.broken)
    return Promise.all(opened.map((tab) => openLeanDocument(run, tab)));
}

async function recheckWorkspaceEditDisk(targets) {
  await Promise.all(
    targets
      .filter((target) => target.read)
      .map(async (target) => {
        const expected = target.snapshot ?? target.baseline;
        const current = await target.read();
        if (
          current.uri !== target.uri ||
          current.revision !== expected.revision ||
          (expected.text !== undefined && current.text !== expected.text)
        ) {
          throw new Error(`The file changed on disk: ${target.relative}.`);
        }
      }),
  );
}

function applyWorkspaceEdit(lease, reply, rename, { widget = false } = {}) {
  if (!reply.length) throw new Error('Lean did not return any text changes.');
  return projectTransition(async (owner) => {
    const verify = (targets) => {
      if (
        !lease.current(owner) ||
        !targets.every((target) => target.current())
      ) {
        throw new Error(
          'The Lean workspace edit targets have changed. Request the action again.',
        );
      }
    };
    try {
      const prepared = await Promise.all(
        reply.map((target) =>
          workspaceEditTarget(lease, target, rename, widget),
        ),
      );
      const targets = prepared.filter(({ edits }) => edits.length > 0);
      if (!targets.length)
        throw new Error('Lean did not return any text changes.');
      verify(targets);
      if (widget || targets.length !== 1 || targets[0].uri !== lease.uri) {
        renderWorkspaceEditPreview(targets);
        element('widget-edit-note').hidden = !widget;
        const decision = await dialogDecision(
          element('workspace-edit-preview'),
          updateWorkspaceEditOverflow,
          () => lease.current(owner),
          widget,
        );
        if (decision !== 'apply') return;
      }
      await recheckWorkspaceEditDisk(targets);
      await verifyWorkspaceFiles(
        lease.id,
        targets.map(({ uri }) => uri),
      );
      verify(targets);
      await commitWorkspaceEdit(lease.run, targets);
      return true;
    } finally {
      element('workspace-edit-files').replaceChildren();
      element('widget-edit-note').hidden = true;
      if (model) editor.focus();
    }
  });
}

async function resolveUnsaved(tabs) {
  await Promise.allSettled(tabs.map((tab) => tab.saving));
  if (!tabs.some((tab) => documents.dirty(tab))) return true;
  const decision = await unsavedDecision();
  if (decision === 'discard') return true;
  if (decision !== 'save') return false;
  return saveAll(tabs);
}

async function saveAll(tabs = documents.all()) {
  const owner = project;
  const scope = transition;
  const epoch = transitionEpoch;
  const current = () =>
    owner === project && scope === transition && epoch === transitionEpoch;
  const versions = tabs.map((tab) => tab.wireVersion);
  const hasNewerEdits = () =>
    tabs.some((tab, index) => tab.wireVersion !== versions[index]);
  for (const [index, tab] of tabs.entries()) {
    if (!current()) return false;
    if (hasNewerEdits()) break;
    const normalizedVersion = await saveTab(tab);
    if (normalizedVersion !== undefined) versions[index] = normalizedVersion;
  }
  if (!current()) return false;
  if (hasNewerEdits() || tabs.some((tab) => documents.dirty(tab))) {
    setStatus('Newer edits remain unsaved.');
    return false;
  }
  return true;
}

async function projectTransition(operation) {
  if (transition) return;
  transition = Symbol('project transition');
  transitionEpoch++;
  shortcutMatcher.cancel();
  infoview.abortDetach();
  dismissInfoviewMenu();
  updateControls();
  try {
    return await operation(transition);
  } finally {
    transition = false;
    editor.updateOptions({ readOnly: selected?.readOnly === true });
    updateControls();
    problems.restoreFocus();
    maybeOfferTrust();
  }
}

async function openProject(path, selection) {
  if (installing) return;
  return projectTransition(async (owner) => {
    if (!path && selection?.kind !== 'nested') await focusMainWindow();
    const opening = await invoke('prepare_workspace', { path, selection });
    if (!opening) return;
    if (opening.kind === 'reuse') {
      if (project?.id === opening.id)
        await openPickedFile(opening.snapshot, owner);
      return;
    }
    if (!(await resolveUnsaved(documents.all()))) return;
    await replaceWorkspace(opening.project, owner);
  });
}

function openPickedFile(snapshot, owner) {
  return openFile(snapshot.relative, {
    snapshot,
    current: () => transition === owner,
  });
}

async function replaceWorkspace(candidate, owner) {
  if (terminal.active || terminal.unconfirmed || terminal.retiring) {
    const decision = await confirmLakeAction(
      'Close Project Terminal',
      'Close the active project terminal and switch projects?',
      'Close Terminal and Switch',
      'Cancel',
    );
    if (decision !== 'confirm') return false;
  }
  const previous = project?.id ?? null;
  const expectedTerminal = terminal.trackedId();
  const lease = await invoke('begin_workspace_cutover', {
    id: candidate.id,
    previous,
    expectedTerminal,
  });
  try {
    editor.updateOptions({ readOnly: true });
    if (expectedTerminal !== null) {
      await terminal.stop(true);
    }
    const hadLean = Boolean(active || stopping);
    await stop();
    if (hadLean) setStatus('Lean is not running.');
    if (import.meta.env.VITE_IRON_LEAN_E2E === '1') {
      await window.ironLeanTest.beforeWorkspaceCommit?.();
    }
    const snapshot = await invoke('commit_workspace', {
      id: candidate.id,
      previous,
      lease,
    });
    terminal.reset();
    selectTab(undefined);
    for (const tab of documents.all()) {
      documents.close(tab);
      tab.model.dispose();
    }
    monaco.editor.removeAllMarkers('lakefile');
    problems.render();
    project = candidate;
    widgetPanel.clearState();
    comparePath = undefined;
    if (bottomView === 'terminal') setBottomView(undefined);
    renderTabs();
    renderTree();
    const titlePath = project.standaloneFile ?? project.path;
    element('project').textContent = titlePath.split('/').at(-1);
    element('project').title = titlePath;
    element('welcome').hidden = true;
    setMissingToolchain(undefined);
    if (snapshot) {
      setStatus(
        project.standaloneFile ? 'Lean file opened.' : 'Project opened.',
      );
      await openPickedFile(snapshot, owner);
    } else setStatus('Project opened. Choose a file to begin.');
    return true;
  } catch (error) {
    await invoke('release_workspace_cutover', { lease }).catch(() => undefined);
    throw error;
  }
}

async function newProjectDetails(owner, envPathExtensions) {
  const dialog = element('new-lean-project');
  const name = element('new-project-name');
  const template = element('new-project-template');
  const version = element('new-project-version');
  const message = element('new-project-message');
  const create = dialog.querySelector('button[value=create]');
  name.value = '';
  template.value = 'lean';
  version.replaceChildren(new Option('Choose an installed version', ''));
  version.disabled = true;
  create.disabled = true;
  message.textContent = 'Reading installed Lean versions…';
  let versions;
  const refresh = () => {
    if (!versions) return;
    const previous = version.value;
    const choices = versions.filter(
      ({ mathlib }) => template.value === 'lean' || mathlib,
    );
    version.replaceChildren(
      new Option('Choose an installed version', ''),
      ...choices.map(({ version }) => new Option(version, version)),
    );
    if (choices.some(({ version }) => version === previous))
      version.value = previous;
    version.disabled = choices.length === 0;
    create.disabled = version.disabled;
    message.textContent = choices.length
      ? 'Creates a new folder and an initial Git commit.'
      : template.value === 'mathlib'
        ? 'Install a stable Lean release from 4.26 or later to create a Mathlib starter.'
        : 'Install a stable Lean release from 4.23 or later to create a Lean starter.';
  };
  const current = () => transition === owner && dialog.open;
  template.addEventListener('change', refresh);
  try {
    const decision = await dialogDecision(dialog, () => {
      void invoke('list_new_project_versions', { envPathExtensions })
        .then((listed) => {
          if (!current()) return;
          versions = listed;
          refresh();
        })
        .catch((error) => {
          if (current()) message.textContent = String(error);
        });
    });
    if (decision === 'create')
      return {
        name: name.value,
        template: template.value,
        version: version.value,
      };
  } finally {
    template.removeEventListener('change', refresh);
  }
}

function newLeanProject() {
  if (installing || toolsBusy()) return;
  return projectTransition(async (owner) => {
    const envPathExtensions = [...serverPreferences.envPathExtensions];
    const request = await newProjectDetails(owner, envPathExtensions);
    if (!request || !(await resolveUnsaved(documents.all()))) return;
    editor.updateOptions({ readOnly: true });
    const previousStatus = element('status').textContent;
    const creating = 'Creating Lean project…';
    setStatus(creating);
    try {
      const opening = await invoke('create_lean_project', {
        request,
        previous: project?.id,
        envPathExtensions,
        parent:
          import.meta.env.VITE_IRON_LEAN_E2E === '1'
            ? window.ironLeanTest.newProjectParent
            : undefined,
      });
      if (!opening) return;
      try {
        const switched = await replaceWorkspace(opening.project, owner);
        if (
          switched &&
          request.template === 'mathlib' &&
          project === opening.project
        ) {
          project.pendingAcquireSetup = 'created-mathlib';
        }
      } catch (error) {
        throw new Error(
          `Could not open the new project: ${error} Attempted workspace path (unverified): ${opening.project.path}`,
        );
      }
    } finally {
      if (element('status').textContent === creating) setStatus(previousStatus);
    }
  });
}

let downloadJobId = 0;

async function downloadProjectDetails() {
  const dialog = element('download-lean-project');
  const preset = element('download-project-preset');
  const url = element('download-project-url');
  const name = element('download-project-name');
  const message = element('download-project-message');
  const byId = new Map(DOWNLOAD_PRESETS.map((entry) => [entry.id, entry]));
  preset.value = 'custom';
  url.value = '';
  name.value = '';
  message.textContent =
    'Clones an HTTPS Git repository without running Lake or Lean until you trust it.';
  let manualName = false;
  const onPreset = () => {
    const selectedPreset = byId.get(preset.value);
    if (!selectedPreset) {
      message.textContent =
        'Clones an HTTPS Git repository without running Lake or Lean until you trust it.';
      return;
    }
    url.value = selectedPreset.url;
    name.value = selectedPreset.folder;
    manualName = false;
    message.textContent = selectedPreset.description;
  };
  const onUrl = () => {
    const match = DOWNLOAD_PRESETS.find(
      (entry) => entry.url === url.value.trim(),
    );
    preset.value = match ? match.id : 'custom';
    message.textContent = match
      ? match.description
      : 'Clones an HTTPS Git repository without running Lake or Lean until you trust it.';
    if (!manualName) {
      name.value = suggestDownloadFolderName(url.value);
    }
  };
  const onName = () => {
    manualName = true;
  };
  preset.addEventListener('change', onPreset);
  url.addEventListener('input', onUrl);
  name.addEventListener('input', onName);
  try {
    const decision = await dialogDecision(dialog);
    if (decision === 'download') {
      return { url: url.value, name: name.value };
    }
  } finally {
    preset.removeEventListener('change', onPreset);
    url.removeEventListener('input', onUrl);
    name.removeEventListener('input', onName);
  }
}

function downloadLeanProject() {
  if (installing || toolsBusy()) return;
  return projectTransition(async (owner) => {
    const request = await downloadProjectDetails();
    if (!request || !(await resolveUnsaved(documents.all()))) return;
    editor.updateOptions({ readOnly: true });
    const previousStatus = element('status').textContent;
    const downloading = 'Downloading Lean project…';
    setStatus(downloading);
    const job = ++downloadJobId;
    if (import.meta.env.VITE_IRON_LEAN_E2E === '1') {
      window.ironLeanTest.lastDownloadJob = job;
    }
    const progressDialog = element('download-progress');
    const progressTarget = element('download-progress-target');
    const progressStatus = element('download-progress-status');
    const cancelButton = element('cancel-download');
    let cancelling = false;
    let publishing = false;
    let settled = false;
    let lastOutputPhase = '';
    const requestCancel = () => {
      if (cancelling || publishing || settled) return;
      cancelling = true;
      cancelButton.disabled = true;
      progressStatus.textContent = 'Cancelling download…';
      void invoke('cancel_download_project', { job }).catch(() => {});
    };
    const onCancel = (event) => {
      event.preventDefault();
      event.stopPropagation();
      requestCancel();
    };
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      requestCancel();
    };
    progressDialog.addEventListener('cancel', onCancel);
    progressDialog.addEventListener('keydown', onKeyDown);
    cancelButton.addEventListener('click', requestCancel);
    const events = new Channel((event) => {
      if (settled) return;
      if (event.kind === 'started') {
        progressTarget.textContent = event.destination;
        progressStatus.textContent = 'Cloning repository…';
        cancelButton.disabled = false;
        if (!progressDialog.open) progressDialog.showModal();
        cancelButton.focus();
      } else if (event.kind === 'progress') {
        if (!cancelling && !publishing) {
          progressStatus.textContent = event.line;
        }
        const phase = event.line.split(':', 1)[0];
        if (phase !== lastOutputPhase) {
          lastOutputPhase = phase;
          writeOutput(`Download: ${event.line}`);
        }
      } else if (event.kind === 'publishing') {
        publishing = true;
        cancelButton.disabled = true;
        progressStatus.textContent = 'Opening downloaded project…';
      }
    });
    let outcome;
    try {
      outcome = await invoke('download_lean_project', {
        job,
        request,
        previous: project?.id,
        events,
        parent:
          import.meta.env.VITE_IRON_LEAN_E2E === '1'
            ? window.ironLeanTest.downloadProjectParent
            : undefined,
      });
    } finally {
      settled = true;
      progressDialog.removeEventListener('cancel', onCancel);
      progressDialog.removeEventListener('keydown', onKeyDown);
      cancelButton.removeEventListener('click', requestCancel);
      if (progressDialog.open) progressDialog.close();
      if (element('status').textContent === downloading)
        setStatus(previousStatus);
    }
    if (outcome?.kind !== 'ready') return;
    try {
      const switched = await replaceWorkspace(outcome.project, owner);
      if (switched && project === outcome.project) {
        project.pendingAcquireSetup = 'downloaded';
      }
    } catch (error) {
      throw new Error(
        `Could not open the downloaded project: ${error} Attempted workspace path (unverified): ${outcome.project.path}`,
      );
    }
  });
}

let lakeJobId = 0;

function confirmLakeAction(
  title,
  message,
  acceptLabel,
  cancelLabel = 'Cancel',
  secondaryLabel,
) {
  element('lake-confirm-title').textContent = title;
  element('lake-confirm-message').textContent = message;
  element('lake-confirm-accept').textContent = acceptLabel;
  const secondary = element('lake-confirm-secondary');
  if (secondaryLabel) {
    secondary.textContent = secondaryLabel;
    secondary.hidden = false;
  } else {
    secondary.textContent = '';
    secondary.hidden = true;
  }
  element('lake-confirm-cancel').textContent = cancelLabel;
  return dialogDecision(element('lake-confirm'));
}

async function pickOpenCacheFiles(tabs, activeTab) {
  const picks = openCacheFilePicks(tabs, activeTab);
  if (!picks.length) return [];
  const dialog = element('cache-files-picker');
  const list = element('cache-files-list');
  const fetchButton = element('cache-files-fetch');
  const boxes = picks.map((tab) => {
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = true;
    box.value = tab.uri;
    box.dataset.relative = tab.relative;
    label.append(box, document.createTextNode(tab.relative));
    return box;
  });
  const syncButton = () => {
    fetchButton.disabled = !boxes.some((box) => box.checked);
  };
  list.replaceChildren(...boxes.map((box) => box.parentElement));
  for (const box of boxes) box.addEventListener('change', syncButton);
  syncButton();
  try {
    const decision = await dialogDecision(dialog);
    if (decision !== 'fetch') return undefined;
    return boxes.filter((box) => box.checked).map((box) => box.value);
  } finally {
    for (const box of boxes) box.removeEventListener('change', syncButton);
    list.replaceChildren();
  }
}

async function withLakeProgressDialog(title, runner) {
  const dialog = element('lake-job-progress');
  const heading = element('lake-job-progress-title');
  const stepLabel = element('lake-job-progress-step');
  const statusLabel = element('lake-job-progress-status');
  const cancelButton = element('cancel-lake-job');
  heading.textContent = title;
  stepLabel.textContent = '';
  statusLabel.textContent = 'Preparing…';
  cancelButton.disabled = false;

  let cancelling = false;
  let activeJob;
  const requestCancel = () => {
    if (cancelling) return;
    cancelling = true;
    cancelButton.disabled = true;
    statusLabel.textContent = 'Cancelling…';
    if (activeJob !== undefined) {
      void invoke('cancel_lake_job', { job: activeJob }).catch(() => {});
    }
  };
  const onCancel = (event) => {
    event.preventDefault();
    event.stopPropagation();
    requestCancel();
  };
  const onKeyDown = (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    requestCancel();
  };
  dialog.addEventListener('cancel', onCancel);
  dialog.addEventListener('keydown', onKeyDown);
  cancelButton.addEventListener('click', requestCancel);
  if (!dialog.open) dialog.showModal();
  cancelButton.focus();

  const runStep = async (workspaceId, label, operation, envPathExtensions) => {
    if (cancelling) return { kind: 'cancelled' };
    const job = ++lakeJobId;
    activeJob = job;
    stepLabel.textContent = label;
    if (!cancelling) statusLabel.textContent = `${label}…`;
    let settled = false;
    const events = new Channel((event) => {
      if (settled) return;
      if (event.kind === 'progress') {
        if (!cancelling) statusLabel.textContent = event.line;
      } else if (event.kind === 'output') {
        writeOutput(event.line);
      }
    });
    try {
      const outcome = await invoke('run_lake_job', {
        id: workspaceId,
        job,
        operation,
        envPathExtensions,
        events,
      });
      return cancelling ? { kind: 'cancelled' } : outcome;
    } catch (error) {
      if (cancelling) return { kind: 'cancelled' };
      throw error;
    } finally {
      settled = true;
      if (activeJob === job) activeJob = undefined;
    }
  };

  try {
    return await runner({ runStep, isCancelled: () => cancelling });
  } finally {
    dialog.removeEventListener('cancel', onCancel);
    dialog.removeEventListener('keydown', onKeyDown);
    cancelButton.removeEventListener('click', requestCancel);
    if (dialog.open) dialog.close();
  }
}

function populateTrustDialog(owner, mode = 'lean') {
  const file = owner.standaloneFile;
  const path = file ?? owner.path;
  if (mode === 'terminal') {
    setStatus('Project trust required to open a terminal.');
    element('trust-question').textContent =
      'Trust the authors of this project?';
    element('trust-project-name').textContent = path.split('/').at(-1);
    element('trust-project-path').textContent = path;
    element('trust-explanation').textContent =
      'A project terminal runs an interactive local shell in this project folder with your user permissions. Trust this project to open a terminal, or continue editing and saving without running project code.';
    element('trust-project').textContent = 'Trust Project and Open Terminal';
    return;
  }
  setStatus(
    file
      ? 'File trust required to check proofs.'
      : 'Project trust required to check proofs.',
  );
  element('trust-question').textContent = file
    ? 'Trust this Lean file?'
    : 'Trust the authors of this project?';
  element('trust-project-name').textContent = path.split('/').at(-1);
  element('trust-project-path').textContent = path;
  element('trust-explanation').textContent = file
    ? 'Lean can execute code in this file. Trust the file to start Lean, or continue editing and saving without running Lean.'
    : 'Lake can run project and dependency code. Trust this project to start Lean, or continue editing and saving without running Lean.';
  element('trust-project').textContent = file
    ? 'Trust File and Start Lean'
    : 'Trust Project and Start Lean';
}

async function ensureWorkspaceTrust(
  owner,
  { mode = 'lean', inTransition = false } = {},
) {
  if (owner.trust === 'trusted') return true;
  const priorTrust = owner.trust;
  owner.trust = 'offered';
  populateTrustDialog(owner, mode);
  const decide = async () => {
    const decision = await dialogDecision(element('trust-dialog'));
    if (project !== owner) return false;
    if (decision !== 'trust') {
      owner.trust = priorTrust ?? 'deferred';
      setStatus('Lean is not running.');
      return false;
    }
    try {
      await invoke('grant_workspace_trust', { id: owner.id });
    } catch (error) {
      owner.trust = priorTrust ?? 'deferred';
      displayOperationError(error);
      return false;
    }
    if (project !== owner) return false;
    owner.trust = 'trusted';
    return true;
  };
  const granted = inTransition
    ? await decide()
    : await projectTransition(decide);
  if (!inTransition && project === owner && selected && !granted) {
    editor.focus();
  }
  return granted;
}

async function runPendingAcquireSetup(owner) {
  if (!owner || owner !== project || !owner.pendingAcquireSetup || stopFailure)
    return;
  const envPathExtensions = [...serverPreferences.envPathExtensions];
  let shouldStart = false;
  let deferredError;
  await projectTransition(async () => {
    if (project !== owner || owner.trust !== 'trusted') return;
    const preflight = await invoke('preflight_lake_project', {
      id: owner.id,
      envPathExtensions,
    }).catch((error) => {
      owner.leanFailure = String(error);
      setStatus(owner.leanFailure);
      deferredError = error;
      return undefined;
    });
    if (!preflight) return;
    if (preflight.kind === 'missing') {
      setMissingToolchain(preflight.name, preflight.declared);
      setStatus(
        `Toolchain required: ${preflight.name} (project declares ${preflight.declared})`,
      );
      return;
    }
    setMissingToolchain(undefined);
    owner.leanFailure = undefined;
    editor.updateOptions({ readOnly: true });
    const mode = owner.pendingAcquireSetup;
    try {
      const result = await withLakeProgressDialog(
        mode === 'created-mathlib'
          ? 'Setting Up Mathlib Project'
          : 'Setting Up Downloaded Project',
        async ({ runStep, isCancelled }) => {
          if (mode === 'created-mathlib') {
            const updated = await runStep(
              owner.id,
              'Updating Mathlib dependencies',
              { kind: 'updateAll' },
              envPathExtensions,
            );
            if (updated.kind === 'cancelled' || isCancelled())
              return 'cancelled';
            const probe = await runStep(
              owner.id,
              'Checking Mathlib cache availability',
              { kind: 'probeCache' },
              envPathExtensions,
            );
            if (probe.kind === 'cancelled' || isCancelled()) return 'cancelled';
            if (probe.kind !== 'cacheAvailable') {
              throw new Error(
                'Cannot fetch Mathlib build artifact cache: `lake exe cache` is not available.',
              );
            }
            const fetched = await runStep(
              owner.id,
              'Fetching Mathlib build cache',
              { kind: 'fetchProjectCache' },
              envPathExtensions,
            );
            if (fetched.kind === 'cancelled' || isCancelled())
              return 'cancelled';
            const built = await runStep(
              owner.id,
              'Building Mathlib project',
              { kind: 'build' },
              envPathExtensions,
            );
            if (built.kind === 'cancelled' || isCancelled()) return 'cancelled';
            return 'completed';
          }
          const resolved = await runStep(
            owner.id,
            'Resolving project dependencies',
            { kind: 'resolveDeps' },
            envPathExtensions,
          );
          if (resolved.kind === 'cancelled' || isCancelled())
            return 'cancelled';
          const probe = await runStep(
            owner.id,
            'Checking Mathlib cache availability',
            { kind: 'probeCache' },
            envPathExtensions,
          );
          if (probe.kind === 'cancelled' || isCancelled()) return 'cancelled';
          if (probe.kind === 'cacheAvailable') {
            const fetched = await runStep(
              owner.id,
              'Fetching Mathlib build cache',
              { kind: 'fetchProjectCache' },
              envPathExtensions,
            );
            if (fetched.kind === 'cancelled' || isCancelled())
              return 'cancelled';
          }
          return 'completed';
        },
      );
      if (result === 'completed') {
        owner.pendingAcquireSetup = nextPendingSetup(
          owner.pendingAcquireSetup,
          'post-trust-setup',
          'completed',
        );
        shouldStart = true;
      } else {
        setStatus('Project setup cancelled.');
      }
    } catch (error) {
      setStatus('Project setup failed.');
      deferredError = error;
    }
  });
  if (deferredError) displayOperationError(deferredError);
  if (
    shouldStart &&
    project === owner &&
    owner.trust === 'trusted' &&
    !stopFailure
  ) {
    return withTools(startLean);
  }
}

async function ensureLakeToolchain(
  workspace,
  envPathExtensions,
  { uris, pkg } = {},
) {
  let preflight;
  try {
    preflight = await invoke('preflight_lake_project', {
      id: workspace.id,
      uris,
      package: pkg,
      envPathExtensions,
    });
  } catch (error) {
    if (!active || active.broken) setStatus('Toolchain preflight failed.');
    return { ok: false, error };
  }

  if (preflight.kind === 'installed') {
    if (!active || active.broken) {
      setMissingToolchain(undefined);
      workspace.leanFailure = undefined;
    }
    return { ok: true };
  }

  if (!active || active.broken) {
    setMissingToolchain(preflight.name, preflight.declared);
    setStatus(
      `Toolchain required: ${preflight.name} (project declares ${preflight.declared})`,
    );
  }
  element('install-question').textContent =
    `Install ${preflight.name} with elan?`;
  const decision = await dialogDecision(element('install-consent'));
  if (decision !== 'install' || project !== workspace) {
    return { ok: false, declined: true };
  }
  const priorStatus = element('status').textContent;
  try {
    installing = true;
    updateControls();
    setStatus(`Installing ${preflight.name}…`);
    await invoke('install_toolchain', {
      id: workspace.id,
      expected: preflight.name,
      envPathExtensions,
    });
  } catch (error) {
    if (!active || active.broken) setStatus('Toolchain installation failed.');
    else setStatus(priorStatus);
    return { ok: false, error };
  } finally {
    installing = false;
    updateControls();
  }
  setMissingToolchain(undefined);
  try {
    const recheck = await invoke('preflight_lake_project', {
      id: workspace.id,
      uris,
      package: pkg,
      envPathExtensions,
    });
    if (recheck.kind !== 'installed') {
      if (!active || active.broken) {
        setMissingToolchain(recheck.name, recheck.declared);
        setStatus(
          `Toolchain required: ${recheck.name} (project declares ${recheck.declared})`,
        );
      } else {
        setStatus(priorStatus);
      }
      return {
        ok: false,
        error: new Error(
          `Toolchain required: ${recheck.name} (project declares ${recheck.declared})`,
        ),
      };
    }
    if (!active || active.broken) workspace.leanFailure = undefined;
    else setStatus(priorStatus);
    return { ok: true };
  } catch (error) {
    if (!active || active.broken) setStatus('Toolchain preflight failed.');
    else setStatus(priorStatus);
    return { ok: false, error };
  }
}

async function runUpdateDependency() {
  if (!hasLakeProject() || installing || toolsBusy() || stopFailure) return;
  const workspace = project;
  const envPathExtensions = [...serverPreferences.envPathExtensions];
  let restartAfter = false;
  let deferredError;

  await projectTransition(async (owner) => {
    if (project !== workspace) return;
    let manifest;
    try {
      manifest = await invoke('read_lake_manifest', { id: workspace.id });
    } catch (error) {
      deferredError = error;
      return;
    }
    const deps = manifest.directGitDependencies ?? [];
    if (!deps.length) {
      deferredError = new Error(
        'No direct Git dependencies found in lake-manifest.json.',
      );
      return;
    }

    let chosen;
    await workbenchPicker.open({
      title: 'Update Dependency',
      placeholder: 'Filter dependencies',
      empty: 'No matching direct Git dependencies.',
      acceptLabel: 'Select',
      current: () => transition === owner && project === workspace,
      lookup(query) {
        const needle = query.toLowerCase();
        return deps
          .filter(
            (dep) =>
              dep.name.toLowerCase().includes(needle) ||
              dep.url.toLowerCase().includes(needle),
          )
          .map((dep) => ({
            id: dep.name,
            label: dep.name,
            detail: `${dep.url} (${dep.inputRev})`,
            dep,
          }));
      },
      accept(item, current, commit) {
        if (!current()) return false;
        chosen = item.dep;
        commit();
        return true;
      },
    });
    if (!chosen || project !== workspace) return;

    const warning = await confirmLakeAction(
      'Update Dependency',
      `This will update ${chosen.name} to its latest compatible version. If the updated version is incompatible with other dependencies or your code, the project may stop building. Proceed?`,
      'Update',
      'Cancel',
    );
    if (warning !== 'confirm' || project !== workspace) return;

    if (
      !(await ensureWorkspaceTrust(workspace, {
        mode: 'lean',
        inTransition: true,
      }))
    )
      return;

    const ready = await ensureLakeToolchain(workspace, envPathExtensions, {
      pkg: chosen.name,
    });
    if (!ready.ok) {
      if (ready.error) deferredError = ready.error;
      return;
    }

    let beforePin;
    try {
      beforePin = await invoke('read_project_toolchain', { id: workspace.id });
    } catch (error) {
      if (!active || active.broken) setStatus('Dependency update failed.');
      deferredError = error;
      return;
    }

    const wasRunning = Boolean(active && !active.broken);
    let stoppedLean = false;
    let allowRestart = true;
    if (active || stopping) {
      await stop();
      stoppedLean = true;
    }
    editor.updateOptions({ readOnly: true });

    try {
      const updated = await withLakeProgressDialog(
        `Updating ${chosen.name}`,
        async ({ runStep, isCancelled }) => {
          const outcome = await runStep(
            workspace.id,
            `Updating ${chosen.name}`,
            { kind: 'updateDependency', package: chosen.name },
            envPathExtensions,
          );
          return outcome.kind === 'cancelled' || isCancelled()
            ? 'cancelled'
            : 'completed';
        },
      );
      if (updated !== 'completed') {
        if (!wasRunning) setStatus('Dependency update cancelled.');
        return;
      }

      let info;
      try {
        info = await invoke('inspect_dependency_toolchain', {
          id: workspace.id,
          package: chosen.name,
        });
      } catch (error) {
        allowRestart = false;
        setStatus('Dependency update failed.');
        deferredError = error;
        return;
      }

      let toolchainChanged =
        info.snapshot.text.trim() !== beforePin.text.trim();
      const verifyChangedToolchain = async () => {
        if (!toolchainChanged) return true;
        const postReady = await ensureLakeToolchain(
          workspace,
          envPathExtensions,
        );
        if (!postReady.ok) {
          allowRestart = false;
          if (postReady.error) deferredError = postReady.error;
          return false;
        }
        return true;
      };

      if (info.kind === 'removed') {
        writeOutput(`${chosen.name} was removed from lake-manifest.json.`);
        if (!(await verifyChangedToolchain())) return;
      } else if (info.kind === 'matches') {
        if (!(await verifyChangedToolchain())) return;
      } else if (info.kind === 'differs') {
        const choice = await confirmLakeAction(
          'Update Project Lean Version',
          `The project uses '${info.current}', but ${chosen.name} uses '${info.dependency}'. Update lean-toolchain to '${info.dependency}' before checking for a Mathlib cache?`,
          'Update Lean Version',
          'Cancel',
          'Keep Current Version',
        );
        if (choice === 'confirm') {
          try {
            await invoke('set_project_toolchain', {
              id: workspace.id,
              expected: info.snapshot,
              version: info.dependency,
            });
          } catch (error) {
            allowRestart = false;
            setStatus('Dependency update failed.');
            deferredError = error;
            return;
          }
          toolchainChanged = true;
          if (!(await verifyChangedToolchain())) return;
        } else if (choice === 'secondary') {
          if (!(await verifyChangedToolchain())) return;
        } else {
          if (!(await verifyChangedToolchain())) return;
          if (!wasRunning)
            setStatus('Dependency updated; cache fetch skipped.');
          return;
        }
      } else {
        const message =
          info.kind === 'unsupported'
            ? `${chosen.name} declares '${info.dependency}', which is not an exact official Lean release or dated nightly. Keep '${info.current}' and continue checking for a Mathlib cache?`
            : `Could not read the Lean version of ${chosen.name} (${info.reason}). Keep '${info.current}' and continue checking for a Mathlib cache?`;
        const choice = await confirmLakeAction(
          info.kind === 'unsupported'
            ? 'Unsupported Dependency Lean Version'
            : 'Dependency Lean Version Unavailable',
          message,
          'Continue',
          'Stop',
        );
        if (!(await verifyChangedToolchain())) return;
        if (choice !== 'confirm') {
          if (!wasRunning)
            setStatus('Dependency updated; cache fetch skipped.');
          return;
        }
      }

      const cached = await withLakeProgressDialog(
        'Fetching Mathlib Cache',
        async ({ runStep, isCancelled }) => {
          const probe = await runStep(
            workspace.id,
            'Checking Mathlib cache availability',
            { kind: 'probeCache' },
            envPathExtensions,
          );
          if (probe.kind === 'cancelled' || isCancelled()) return 'cancelled';
          if (probe.kind === 'cacheAvailable') {
            const fetched = await runStep(
              workspace.id,
              'Fetching Mathlib build cache',
              { kind: 'fetchProjectCache' },
              envPathExtensions,
            );
            if (fetched.kind === 'cancelled' || isCancelled())
              return 'cancelled';
          }
          return 'completed';
        },
      );
      if (cached === 'completed') {
        workspace.pendingAcquireSetup = nextPendingSetup(
          workspace.pendingAcquireSetup,
          'update-dependency',
          'completed',
        );
        setStatus('Dependency updated successfully.');
      } else {
        setStatus('Dependency update cancelled.');
      }
    } catch (error) {
      if (!wasRunning) setStatus('Dependency update failed.');
      deferredError = error;
    } finally {
      if (stoppedLean && wasRunning && allowRestart) restartAfter = true;
    }
  });

  if (deferredError) displayOperationError(deferredError);
  if (
    restartAfter &&
    project === workspace &&
    workspace.trust === 'trusted' &&
    !stopFailure
  ) {
    await withTools(startLean);
  }
}

async function runLakeWorkflow(kind) {
  if (!hasLakeProject() || installing || toolsBusy() || stopFailure) return;
  const workspace = project;
  const envPathExtensions = [...serverPreferences.envPathExtensions];
  let restartAfter = false;
  let deferredError;

  await projectTransition(async () => {
    if (project !== workspace) return;
    let targetUris;
    if (kind === 'clean') {
      const confirmed = await confirmLakeAction(
        'Clean Project',
        'Delete all build artifacts?',
        'Clean',
        'Cancel',
      );
      if (confirmed !== 'confirm') return;
    } else if (kind === 'fetch-current-file-cache') {
      if (!isEditableLeanSource(selected)) {
        deferredError = new Error(
          'Open an editable project Lean file before fetching its cache.',
        );
        return;
      }
      targetUris = [selected.uri];
    } else if (kind === 'fetch-all-open-file-caches') {
      targetUris = openCacheFilePicks(documents.all(), selected).map(
        (tab) => tab.uri,
      );
      if (!targetUris.length) {
        deferredError = new Error('No open Lean files in the current project.');
        return;
      }
    } else if (kind === 'fetch-open-file-caches') {
      targetUris = await pickOpenCacheFiles(documents.all(), selected);
      if (!targetUris?.length) return;
    }

    if (
      !(await ensureWorkspaceTrust(workspace, {
        mode: 'lean',
        inTransition: true,
      }))
    )
      return;

    const ready = await ensureLakeToolchain(workspace, envPathExtensions, {
      uris: targetUris,
    });
    if (!ready.ok) {
      if (ready.error) deferredError = ready.error;
      return;
    }

    const wasRunning = Boolean(active && !active.broken);
    let stoppedLean = false;
    if (active || stopping) {
      await stop();
      stoppedLean = true;
    }
    editor.updateOptions({ readOnly: true });

    const titles = {
      build: 'Building Lean Project',
      clean: 'Cleaning Lean Project',
      'fetch-project-cache': 'Fetching Mathlib Cache',
      'fetch-current-file-cache': 'Fetching Mathlib Cache for Current File',
      'fetch-all-open-file-caches': 'Fetching Mathlib Cache for All Open Files',
      'fetch-open-file-caches': 'Fetching Mathlib Cache for Open Files',
    };

    try {
      if (kind === 'build') {
        const result = await withLakeProgressDialog(
          titles[kind],
          async ({ runStep, isCancelled }) => {
            const createdMathlib =
              workspace.pendingAcquireSetup === 'created-mathlib';
            const prep = await runStep(
              workspace.id,
              createdMathlib
                ? 'Updating Mathlib dependencies'
                : 'Resolving project dependencies',
              { kind: createdMathlib ? 'updateAll' : 'resolveDeps' },
              envPathExtensions,
            );
            if (prep.kind === 'cancelled' || isCancelled()) return 'cancelled';
            const probe = await runStep(
              workspace.id,
              'Checking Mathlib cache availability',
              { kind: 'probeCache' },
              envPathExtensions,
            );
            if (probe.kind === 'cancelled' || isCancelled()) return 'cancelled';
            if (probe.kind === 'cacheAvailable') {
              const fetched = await runStep(
                workspace.id,
                'Fetching Mathlib build cache',
                { kind: 'fetchProjectCache' },
                envPathExtensions,
              );
              if (fetched.kind === 'cancelled' || isCancelled())
                return 'cancelled';
            } else if (createdMathlib) {
              throw new Error(
                'Cannot fetch Mathlib build artifact cache: `lake exe cache` is not available.',
              );
            }
            const built = await runStep(
              workspace.id,
              'Building Lean project',
              { kind: 'build' },
              envPathExtensions,
            );
            if (built.kind === 'cancelled' || isCancelled()) return 'cancelled';
            return 'completed';
          },
        );
        if (result === 'completed') {
          workspace.pendingAcquireSetup = nextPendingSetup(
            workspace.pendingAcquireSetup,
            'build',
            'completed',
          );
          setStatus('Project built successfully.');
        } else {
          setStatus('Build cancelled.');
        }
      } else if (kind === 'clean') {
        const cleaned = await withLakeProgressDialog(
          titles[kind],
          async ({ runStep, isCancelled }) => {
            const outcome = await runStep(
              workspace.id,
              'Cleaning build artifacts',
              { kind: 'clean' },
              envPathExtensions,
            );
            return outcome.kind === 'cancelled' || isCancelled()
              ? 'cancelled'
              : 'completed';
          },
        );
        if (cleaned !== 'completed') {
          setStatus('Clean cancelled.');
        } else {
          const rebuild = await confirmLakeAction(
            'Clean Project',
            'Project cleaned successfully. Fetch the Mathlib cache (if available) and rebuild?',
            'Fetch Cache & Rebuild',
            'Not Now',
          );
          if (rebuild === 'confirm') {
            const rebuilt = await withLakeProgressDialog(
              'Rebuilding Lean Project',
              async ({ runStep, isCancelled }) => {
                const probe = await runStep(
                  workspace.id,
                  'Checking Mathlib cache availability',
                  { kind: 'probeCache' },
                  envPathExtensions,
                );
                if (probe.kind === 'cancelled' || isCancelled())
                  return 'cancelled';
                if (probe.kind === 'cacheAvailable') {
                  const fetched = await runStep(
                    workspace.id,
                    'Fetching Mathlib build cache',
                    { kind: 'fetchProjectCache' },
                    envPathExtensions,
                  );
                  if (fetched.kind === 'cancelled' || isCancelled())
                    return 'cancelled';
                }
                const built = await runStep(
                  workspace.id,
                  'Building Lean project',
                  { kind: 'build' },
                  envPathExtensions,
                );
                return built.kind === 'cancelled' || isCancelled()
                  ? 'cancelled'
                  : 'completed';
              },
            );
            setStatus(
              rebuilt === 'completed'
                ? 'Project rebuilt successfully.'
                : 'Rebuild cancelled.',
            );
          } else {
            setStatus('Project cleaned successfully.');
          }
        }
      } else {
        const workflowName =
          kind === 'fetch-project-cache'
            ? 'fetch-project-cache'
            : 'fetch-file-caches';
        const result = await withLakeProgressDialog(
          titles[kind],
          async ({ runStep, isCancelled }) => {
            if (workspace.pendingAcquireSetup === 'created-mathlib') {
              const updated = await runStep(
                workspace.id,
                'Updating Mathlib dependencies',
                { kind: 'updateAll' },
                envPathExtensions,
              );
              if (updated.kind === 'cancelled' || isCancelled())
                return 'cancelled';
            } else if (workspace.pendingAcquireSetup === 'downloaded') {
              const resolved = await runStep(
                workspace.id,
                'Resolving project dependencies',
                { kind: 'resolveDeps' },
                envPathExtensions,
              );
              if (resolved.kind === 'cancelled' || isCancelled())
                return 'cancelled';
            }
            const probe = await runStep(
              workspace.id,
              'Checking Mathlib cache availability',
              { kind: 'probeCache' },
              envPathExtensions,
            );
            if (probe.kind === 'cancelled' || isCancelled()) return 'cancelled';
            if (probe.kind !== 'cacheAvailable') {
              throw new Error(
                'This command cannot be used in non-Mathlib projects.',
              );
            }
            const operation =
              kind === 'fetch-project-cache'
                ? { kind: 'fetchProjectCache' }
                : { kind: 'fetchFileCaches', uris: targetUris };
            const fetched = await runStep(
              workspace.id,
              'Fetching Mathlib build cache',
              operation,
              envPathExtensions,
            );
            return fetched.kind === 'cancelled' || isCancelled()
              ? 'cancelled'
              : 'completed';
          },
        );
        if (result === 'completed') {
          workspace.pendingAcquireSetup = nextPendingSetup(
            workspace.pendingAcquireSetup,
            workflowName,
            'completed',
          );
          setStatus('Mathlib build cache fetched successfully.');
        } else {
          setStatus('Cache fetch cancelled.');
        }
      }
    } catch (error) {
      if (!wasRunning) setStatus('Lake command failed.');
      deferredError = error;
    } finally {
      if (stoppedLean && wasRunning) restartAfter = true;
    }
  });

  if (deferredError) displayOperationError(deferredError);
  if (
    restartAfter &&
    project === workspace &&
    workspace.trust === 'trusted' &&
    !stopFailure
  ) {
    await withTools(startLean);
  }
}

function openLeanFile(path) {
  return openProject(path, { kind: 'leanFile' });
}

async function closeTab(tab) {
  return projectTransition(async () => {
    if (!(await resolveUnsaved([tab]))) return;
    return discardTab(tab);
  });
}

function closeLeanDocument(tab) {
  const run = active;
  if (run?.open.delete(tab))
    return notify(
      run,
      'textDocument/didClose',
      { textDocument: { uri: tab.uri } },
      { forwardToPanel: false },
    );
}

async function discardTab(tab) {
  editor.updateOptions({ readOnly: true });
  documents.close(tab);
  if (isLakefile(tab)) {
    clearTimeout(tab.lakefileValidationTimer);
    monaco.editor.setModelMarkers(tab.model, 'lakefile', []);
    problems.render();
  }
  // Let InfoView unmount the retired cursor before switching to the next tab.
  const reset =
    selected === tab ? flushSync(() => clearDocument(tab)) : clearDocument(tab);
  if (selected === tab) {
    const recent = documents
      .all()
      .reduce(
        (previous, candidate) =>
          (candidate.lastFocused ?? 0) >= (previous?.lastFocused ?? 0)
            ? candidate
            : previous,
        undefined,
      );
    selectTab(recent);
  }
  const close = closeLeanDocument(tab);
  try {
    await reset;
  } finally {
    tab.model.dispose();
    renderTabs();
  }
  await close;
}

function openQuickFile() {
  if (!project || transition) return;
  const workspace = project;
  const listing = workspace.files;
  return projectTransition((owner) =>
    workbenchPicker.open({
      title: 'Go to File',
      placeholder: 'Type a filename or path',
      empty: 'No matching project files.',
      current: () =>
        project === workspace &&
        workspace.files === listing &&
        transition === owner,
      lookup: (query) => filePicks(listing, query),
      accept: (item, current, onActivate) =>
        openFile(item.path, { current, onActivate }),
    }),
  );
}

const exactLeanVersion =
  /^(?:leanprover\/lean4:)?v4\.\d+\.\d+(?:-(?:rc|m)\d+)?$|^(?:leanprover\/lean4(?:-nightly)?:)?nightly-\d{4}-\d{2}-\d{2}(?:-rev\d+)?$/;
const releaseFamily = {
  stable: 'Stable release',
  prerelease: 'Prerelease',
  nightly: 'Nightly',
};

function projectToolchainPicks(installed, published, query) {
  const needle = query.toLowerCase();
  const pinnedTag =
    query.length <= 80 && exactLeanVersion.test(query)
      ? query.split(':').at(-1)
      : undefined;
  const choices = new Map(
    (installed ?? []).map((version) => [version, 'Installed']),
  );
  for (const { version, kind } of published) {
    const family = releaseFamily[kind];
    choices.set(
      version,
      choices.has(version) ? `Installed · ${family}` : family,
    );
  }
  const matches = [];
  for (const [version, detail] of choices) {
    const key = version.split(':')[1];
    if (
      pinnedTag
        ? key === pinnedTag
        : version.includes(needle) || detail.toLowerCase().includes(needle)
    ) {
      matches.push({ label: version, detail, version, key });
    }
  }
  if (pinnedTag && !matches.length) {
    matches.push({
      label: query,
      detail: 'Check availability when Lean starts',
      version: query,
      key: pinnedTag,
    });
  }
  return matches;
}

function selectProjectToolchain() {
  if (!hasLakeProject() || transition || toolsBusy()) return;
  const workspace = project;
  return projectTransition(async (owner) => {
    const current = () => project === workspace && transition === owner;
    const id = workspace.id;
    const expected = await invoke('read_project_toolchain', { id });
    if (!current()) return;
    const installed = invoke('list_project_toolchains', {
      envPathExtensions: [...serverPreferences.envPathExtensions],
    }).catch(() => undefined);
    let published = [];
    let choice;
    await workbenchPicker.open({
      title: 'Select Project Lean Version',
      description: `${workspace.path}\nCurrent lean-toolchain: ${expected.text.trim() || '(empty)'}`,
      placeholder: 'Filter versions or enter an exact tag',
      empty: 'No versions matched. Enter an exact tag such as v4.36.0.',
      acceptLabel: 'Set Version',
      current,
      additionalChoices: {
        label: 'Browse Published Releases',
        loading: 'Loading published Lean releases…',
        loaded: 'Published Lean releases loaded.',
        failed:
          'Could not load published Lean releases. Installed versions and exact pins are still available.',
        async load(current) {
          const pending =
            import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
            window.ironLeanTest.publishedReleaseRequest
              ? window.ironLeanTest.publishedReleaseRequest()
              : invoke('list_published_toolchains');
          const releases = await awaitWithCancellation(
            pending,
            AbortSignal.timeout(12_000),
          );
          if (current()) published = releases;
        },
      },
      async lookup(query) {
        const versions = await installed;
        if (!versions && !published.length && !query)
          throw new Error(
            'Could not list installed Lean versions. Enter an exact tag such as v4.36.0.',
          );
        return projectToolchainPicks(versions, published, query);
      },
      accept(item, current, commit) {
        if (!current()) return false;
        choice = item.version;
        commit();
        return true;
      },
    });
    if (!choice || !current()) return;
    if (import.meta.env.VITE_IRON_LEAN_E2E === '1') {
      await window.ironLeanTest.beforeProjectToolchainWrite?.();
    }
    if (!current()) return;
    const result = await invoke('set_project_toolchain', {
      id,
      expected,
      version: choice,
    });
    if (!current() || !result.changed) return;
    setMissingToolchain(undefined);
    if (active?.ready && !active.broken) {
      await checkConfiguration(active);
    } else {
      workspace.leanFailure = undefined;
      setStatus(stopFailure?.message ?? `Project declares ${result.name}.`);
    }
  });
}

const explorerTitles = {
  createFile: 'New File',
  createFolder: 'New Folder',
  move: 'Rename or Move',
  trash: 'Move to Trash',
};

async function explorerFileDecision(kind, source, folder) {
  const dialog = element('file-operation');
  const path = element('file-operation-path');
  element('file-operation-title').textContent = explorerTitles[kind];
  element('file-operation-source').textContent = source ?? '';
  element('file-operation-source').hidden = !source;
  element('file-operation-field').hidden = kind === 'trash';
  path.disabled = kind === 'trash';
  path.value = source ?? (folder ? `${folder}/` : '');
  dialog.querySelector('button[value=apply]').textContent =
    explorerTitles[kind];
  const onShow =
    kind === 'trash'
      ? undefined
      : () => {
          path.focus();
          path.setSelectionRange(path.value.length, path.value.length);
        };
  if ((await dialogDecision(dialog, onShow)) !== 'apply') return undefined;
  return kind === 'trash' ? source : path.value;
}

async function reviseExplorer(kind, source, folder, current) {
  const tab = source && workspaceTab(source);
  editor.updateOptions({ readOnly: true });
  if (tab && !(await resolveUnsaved([tab]))) return;
  if (!current()) return;
  const workspace = project;
  const version = tab?.wireVersion;
  const snapshot =
    source &&
    (await invoke('read_workspace_file', {
      id: workspace.id,
      relative: source,
    }));
  const path = await explorerFileDecision(kind, source, folder);
  if (!path || !current() || tab?.wireVersion !== version) return;
  const reservedPaths = documents
    .all()
    .filter((open) => !open.readOnly || open.recoveryPath)
    .map((open) => open.relative);
  const change =
    kind === 'move'
      ? { kind, source, destination: path, expected: snapshot.revision }
      : kind === 'trash'
        ? { kind, source, expected: snapshot.revision }
        : { kind, path };
  const { files, folders, outcome } = await invoke('change_workspace_file', {
    id: workspace.id,
    change,
    reservedPaths,
  });
  if (!current()) return;
  workspace.files = files;
  workspace.folders = folders;
  renderTree();
  if (outcome.kind === 'restored') {
    if (tab?.revision === snapshot.revision) tab.revision = outcome.revision;
    throw new Error(
      `Move to Trash failed and the original file was restored: ${outcome.error}`,
    );
  }
  if (comparePath === source) comparePath = undefined;
  if (outcome.kind === 'unverified') {
    if (tab) {
      tab.readOnly = true;
      tab.recoveryPath = outcome.path;
      if (selected === tab) {
        unicodeInput.detach();
        sendCursor(true);
      }
      await Promise.all([clearDocument(tab), closeLeanDocument(tab)]);
      renderTabs();
    }
    throw new Error(`${outcome.error} Verify the file at ${outcome.path}.`);
  }
  const reopen = selected === tab && tab && outcome.kind === 'moved';
  const caret = reopen ? editor.getPosition() : undefined;
  try {
    if (tab) await discardTab(tab);
  } finally {
    if (outcome.kind === 'moved' || outcome.kind === 'trashed')
      clearUndoHistory(monaco.Uri.parse(snapshot.uri));
  }
  if ((outcome.kind === 'created' && !outcome.directory) || reopen) {
    const range = caret && monaco.Range.fromPositions(caret);
    await openFile(outcome.path, { current, range });
  }
}

function explorerActions(target) {
  if (!hasLakeProject() || transition) return;
  const workspace = project;
  const source =
    target?.dataset.file ??
    (!target && !selected?.readOnly ? selected?.relative : undefined);
  const file = source && workspace.files.includes(source) ? source : undefined;
  const folder =
    target?.dataset.folder ??
    file?.slice(0, Math.max(0, file.lastIndexOf('/'))) ??
    '';
  return projectTransition(async (owner) => {
    const current = () => project === workspace && transition === owner;
    const actions = element('explorer-actions');
    element('explorer-actions-path').textContent =
      file ?? (folder || workspace.path.split('/').at(-1));
    for (const kind of ['move', 'trash', 'mark', 'compare']) {
      const control = actions.querySelector(`button[value=${kind}]`);
      const compare = kind === 'mark' || kind === 'compare';
      control.hidden =
        !file ||
        (!compare && isProjectLakefile(file)) ||
        (kind === 'compare' && (!comparePath || comparePath === file));
      control.disabled = control.hidden;
    }
    const action = await dialogDecision(actions, undefined, current);
    if (!current() || action === 'cancel') return;
    if (action === 'mark' && file) {
      comparePath = file;
      setStatus(`Selected ${file} for comparison`);
    } else if (action === 'compare' && file && comparePath) {
      const load = (relative) => {
        const tab = workspaceTab(relative);
        const text = tab?.model.getValue();
        return Promise.resolve(
          text === undefined
            ? invoke('read_workspace_file', { id: workspace.id, relative })
            : { relative, text },
        ).then((snapshot) => ({
          ...snapshot,
          language: languageForPath(relative),
        }));
      };
      await showFileComparison(
        element('file-comparison'),
        dialogDecision,
        () => Promise.all([load(comparePath), load(file)]),
        current,
      );
    } else if (Object.hasOwn(explorerTitles, action)) {
      const source = action === 'move' || action === 'trash' ? file : undefined;
      if (
        (action === 'move' || action === 'trash') &&
        (!source || isProjectLakefile(source))
      )
        return;
      await reviseExplorer(action, source, folder, current);
    }
  });
}

async function startLean() {
  const owner = project;
  if (owner?.trust !== 'trusted') return;
  owner.leanFailure = undefined;
  setMissingToolchain(undefined);
  await stop();
  if (owner !== project || transition) return;
  const run = {
    session: context.restart(),
    projectId: owner.id,
    standalone: Boolean(owner.standaloneFile),
    ready: false,
    broken: false,
    open: new Map(),
    changedConfigFiles: [],
    configCheckError: '',
    launchPreferences: {
      serverArgs: [...serverPreferences.serverArgs],
      envPathExtensions: [...serverPreferences.envPathExtensions],
      logging: {
        enabled: diagnosticsPreferences.logging.enabled,
        dir: diagnosticsPreferences.logging.dir,
        allowedMethods: [...diagnosticsPreferences.logging.allowedMethods],
        disallowedMethods: [
          ...diagnosticsPreferences.logging.disallowedMethods,
        ],
      },
    },
  };
  Object.assign(
    run,
    leanConnection(run.session, (event) => receiveStatus(run, event), {
      isActive: () => active === run && !run.broken,
      level: () => serverPreferences.traceServer,
      filter: () => diagnosticsPreferences.logging,
      write: writeOutput,
    }),
  );
  active = run;
  run.connection.onNotification((method, params) => {
    if (
      import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
      method === '$/ironLeanTest/sequence'
    ) {
      run.testBurst?.sequence.push(params.index);
      return;
    }
    if (
      import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
      method === '$/lean/fileProgress' &&
      window.ironLeanTest.ignoreLiveProgress
    )
      return;
    if (
      import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
      method === 'textDocument/publishDiagnostics' &&
      window.ironLeanTest.ignoreLiveDiagnostics
    )
      return;
    receiveNotification(run, method, params);
  });
  run.connection.onRequest('workspace/applyEdit', () => ({
    applied: false,
    failureReason: 'InfoView cannot apply workspace edits.',
  }));
  run.connection.onRequest('workspace/inlayHint/refresh', () =>
    receiveInlayRefresh(run),
  );
  run.connection.listen();
  setStatus('Checking the Lean toolchain…');
  try {
    const startOptions = {
      serverArgs: run.launchPreferences.serverArgs,
      envPathExtensions: run.launchPreferences.envPathExtensions,
      ...(run.launchPreferences.logging.enabled
        ? { logDir: run.launchPreferences.logging.dir }
        : {}),
    };
    const result = await invoke('start_lean', {
      id: owner.id,
      session: run.session,
      options: startOptions,
      events: run.events,
    });
    if (active !== run) return;
    const declaration = result.declared
      ? ` (${run.standalone ? 'lean-toolchain declares' : 'project declares'} ${result.declared})`
      : '';
    if (result.kind === 'missing') {
      await stop();
      if (project !== owner) return;
      setMissingToolchain(result.name, result.declared);
      setStatus(`Toolchain required: ${result.name}${declaration}`);
      return;
    }
    run.toolchain = result.name;
    run.declaredToolchain = result.declared;
    run.defaultToolchainChanged = false;
    run.leanVersion =
      import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
      window.ironLeanTest.leanVersion !== undefined
        ? window.ironLeanTest.leanVersion
        : result.version;
    if (
      !run.standalone &&
      supportsDependencyBuildMode(run.leanVersion) === false
    ) {
      writeOutput(
        `Lean ${run.leanVersion} is older than 4.2.0; automatically building dependencies is always enabled by the server regardless of the preference.`,
      );
    }
    if (!run.broken) setStatus(`Starting ${result.name}${declaration}…`);
    if (import.meta.env.VITE_IRON_LEAN_E2E === '1')
      await window.ironLeanTest.beforeInitialize?.();
    const resolvedLogCfg =
      import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
      window.ironLeanTest.overrideLogCfg !== undefined
        ? window.ironLeanTest.overrideLogCfg
        : buildLspLogConfig(run.launchPreferences.logging, result.logDir);
    const initializationOptions = {
      hasWidgets: true,
      ...(resolvedLogCfg !== undefined ? { logCfg: resolvedLogCfg } : {}),
    };
    const initialized = await request(
      run.connection,
      'initialize',
      {
        processId: null,
        rootUri: owner.rootUri,
        workspaceFolders: [
          { uri: owner.rootUri, name: owner.path.split('/').at(-1) },
        ],
        capabilities: {
          general: { positionEncodings: ['utf-16'] },
          workspace: { inlayHint: { refreshSupport: true } },
          lean: { rpcWireFormat: 'v1', silentDiagnosticSupport: true },
          textDocument: {
            completion: {
              completionItem: {
                insertReplaceSupport: true,
                snippetSupport: true,
              },
            },
            definition: { linkSupport: true },
            declaration: { linkSupport: true },
            typeDefinition: { linkSupport: true },
            documentSymbol: { hierarchicalDocumentSymbolSupport: true },
            foldingRange: { lineFoldingOnly: true },
            codeAction: leanCodeActionCapabilities,
            signatureHelp: leanSignatureCapabilities,
            semanticTokens: leanSemanticCapabilities,
          },
        },
        initializationOptions,
      },
      AbortSignal.timeout(
        import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
          window.ironLeanTest.stallInitialize
          ? 750
          : 20_000,
      ),
    );
    if (import.meta.env.VITE_IRON_LEAN_E2E === '1') {
      run.handshakeCompleted = true;
      for (const name of window.ironLeanTest.omitCapabilities ?? [])
        delete initialized.capabilities[name];
    }
    if (active !== run || run.broken) return;
    if (
      initialized.capabilities.positionEncoding &&
      initialized.capabilities.positionEncoding !== 'utf-16'
    ) {
      throw new Error('Iron Lean supports only UTF-16 LSP positions.');
    }
    const sync = initialized.capabilities.textDocumentSync;
    run.sync = typeof sync === 'number' ? sync : sync?.change;
    if (run.sync !== 1 && run.sync !== 2)
      throw new Error('Lean does not support document changes.');
    await run.connection.sendNotification('initialized', {});
    if (active !== run || run.broken) return;
    run.initializeResult = initialized;
    await Promise.all([
      setInfoviewStopped(undefined),
      infoview.sink.api.serverRestarted(initialized),
    ]);
    if (active !== run || run.broken) return;
    run.ready = true;
    run.capabilities = initialized.capabilities;
    editorSettings.refreshServerStatus();
    refreshConfigurationNotice(run);
    setLanguageCapabilities(initialized.capabilities);
    semantics.configure(initialized.capabilities.semanticTokensProvider);
    await Promise.all(documents.all().map((tab) => openLeanDocument(run, tab)));
    if (active !== run || run.broken) return;
    run.configurationReady = true;
    await checkConfiguration(run, true);
    if (active !== run || run.broken) return;
    sendCursor(true);
  } catch (error) {
    if (active !== run) return;
    const reason = run.broken ? element('status').textContent : String(error);
    await stop();
    if (owner !== project) return;
    owner.leanFailure = reason;
    setStatus(reason);
    await setInfoviewStopped({
      message: 'Lean server unavailable',
      reason,
    });
  }
}

function synchronizedLeanDocument(run, tab) {
  const opened = run?.open.get(tab);
  return (
    run?.ready &&
    !run.broken &&
    opened &&
    !opened.opening &&
    opened.version === tab.wireVersion
  );
}

async function openLeanDocument(run, tab, dependencyBuildMode) {
  if (
    !isEditableLeanSource(tab) ||
    active !== run ||
    run.broken ||
    run.open.has(tab) ||
    documents.get(tab.uri) !== tab
  )
    return;
  const opened = {
    version: tab.wireVersion,
    modelVersion: tab.model.getVersionId(),
    alternativeVersion: tab.model.getAlternativeVersionId(),
    eol: tab.model.getEOL(),
    opening: true,
  };
  run.open.set(tab, opened);
  const params = {
    textDocument: {
      uri: tab.uri,
      languageId: 'lean4',
      version: tab.wireVersion,
      text: tab.model.getValue(),
    },
  };
  if (!run.standalone) {
    params.dependencyBuildMode =
      serverPreferences.automaticallyBuildDependencies
        ? 'always'
        : (dependencyBuildMode ?? 'never');
  }
  if (import.meta.env.VITE_IRON_LEAN_E2E === '1') {
    window.ironLeanTest.didOpenModes.push({
      uri: tab.uri,
      dependencyBuildMode: params.dependencyBuildMode,
    });
  }
  opened.pending = notify(run, 'textDocument/didOpen', params).then(
    async () => {
      if (import.meta.env.VITE_IRON_LEAN_E2E === '1') {
        await window.ironLeanTest.beforeDocumentOpen?.(tab.uri);
      }
      if (active !== run || run.broken || run.open.get(tab) !== opened) return;
      opened.opening = false;
      if (synchronizedLeanDocument(run, tab))
        semantics.complete(tab, opened.version);
      updateControls();
      if (
        selected === tab &&
        (run.capabilities?.foldingRangeProvider ||
          run.capabilities?.documentSymbolProvider)
      )
        refreshStickyScroll();
    },
  );
  try {
    await opened.pending;
  } catch (error) {
    if (active === run && run.open.get(tab) === opened)
      fail(run, String(error));
    throw error;
  }
}

function infoviewEditFrames() {
  const surface = infoview.frameSignal;
  if (
    import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
    window.ironLeanTest.infoviewEditFrames
  ) {
    return awaitWithCancellation(
      window.ironLeanTest.infoviewEditFrames(surface),
      surface,
    ).catch(() => {});
  }
  if (infoview.detached)
    return infoview.call('editFrames', [], 2_000).catch(() => {});
  if (dockedWidget?.sandbox) {
    const sandbox = dockedWidget.sandbox;
    if (!infoview.visible || sandbox.frame.hidden || !sandbox.sink) return;
    return sandbox
      .call(
        'editFrames',
        [],
        AbortSignal.any([surface, AbortSignal.timeout(2_000)]),
      )
      .catch(() => {});
  }
  return afterInfoviewFrames(
    AbortSignal.any([surface, AbortSignal.timeout(2_000)]),
  );
}

editor.onDidChangeCursorPosition(() => sendCursor());
editor.onDidChangeCursorSelection(dismissInfoviewMenu);
function changeDocument(tab, event) {
  if (applyingWorkspaceEdit) return;
  dismissInfoviewMenu();
  documents.edit(tab, tab.model.getValue());
  if (isLakefile(tab)) scheduleLakefileValidation(tab);
  renderTabs();
  const run = active;
  const opened = run?.open.get(tab);
  if (run?.ready && !run.broken && opened) {
    const textDocument = {
      uri: tab.uri,
      version: tab.wireVersion,
    };
    const modelVersion = tab.model.getVersionId();
    const nextEdit =
      event?.versionId === modelVersion &&
      opened.modelVersion + 1 === modelVersion;
    const contentChanges = leanContentChanges(
      run.sync,
      tab.text,
      nextEdit ? event : undefined,
      opened.eol,
    );
    opened.modelVersion = modelVersion;
    opened.alternativeVersion = tab.model.getAlternativeVersionId();
    opened.eol = tab.model.getEOL();
    opened.panelEditVersion = textDocument.version;
    // The pinned renderer observes progress coverage, not version, at the caret.
    const reset = clearDocument(tab, (panel, uri, version) =>
      clearPanelDocument(panel, uri, version, [
        {
          kind: 1,
          range: {
            start: { line: 0, character: 0 },
            end: { line: tab.model.getLineCount(), character: 0 },
          },
        },
      ]),
    );
    const panelFrames = infoviewEditFrames();
    const updated = notify(run, 'textDocument/didChange', {
      textDocument,
      contentChanges,
    });
    opened.pending = Promise.all([reset, updated])
      .then(async () => {
        if (import.meta.env.VITE_IRON_LEAN_E2E === '1')
          await window.ironLeanTest.beforeDocumentSync?.(textDocument);
        if (
          active !== run ||
          run.open.get(tab) !== opened ||
          tab.wireVersion !== textDocument.version
        )
          return;
        opened.version = textDocument.version;
        if (synchronizedLeanDocument(run, tab))
          semantics.complete(tab, opened.version);
        if (selected === tab) sendCursor(true);
        updateControls();
      })
      .catch((error) => fail(run, String(error)));
    void Promise.all([opened.pending, panelFrames])
      .then(() => {
        if (
          active !== run ||
          run.broken ||
          run.open.get(tab) !== opened ||
          opened.panelEditVersion !== textDocument.version ||
          !synchronizedLeanDocument(run, tab)
        )
          return;
        opened.panelEditVersion = undefined;
        const sink = infoview.sink;
        if (sink.server.has('$/lean/fileProgress')) {
          return sink.api.gotServerNotification('$/lean/fileProgress', {
            textDocument,
            processing: tab.progress,
          });
        }
      })
      .catch(displayOperationError);
  }
  if (selected === tab) sendCursor();
}

async function toggleBottomPanel(view) {
  if (transition || (view === 'output' ? !project && !hasOutput : !project))
    return;
  const intent = ++bottomIntent;
  navigationResults.retireStale();
  const owner = project;
  const epoch = transitionEpoch;
  const focusing = focusMainWindow();
  if (focusing) await focusing;
  if (
    intent !== bottomIntent ||
    project !== owner ||
    epoch !== transitionEpoch ||
    transition
  )
    return;
  dismissInfoviewMenu();
  setBottomView(bottomView === view ? undefined : view);
  updateControls();
  if (bottomView === 'problems') problems.focusFirst();
  else if (bottomView === 'output') element('output-button').focus();
  else if (model) editor.focus();
}

async function showLeanOutput() {
  if (transition || (!project && !hasOutput)) return;
  const intent = ++bottomIntent;
  navigationResults.retireStale();
  const owner = project;
  const epoch = transitionEpoch;
  const focusing = focusMainWindow();
  if (focusing) await focusing;
  if (
    intent !== bottomIntent ||
    project !== owner ||
    epoch !== transitionEpoch ||
    transition ||
    (!project && !hasOutput)
  )
    return;
  dismissInfoviewMenu();
  setBottomView('output');
  updateControls();
  element('output-button').focus();
}

function setBottomView(view) {
  if (view !== 'navigation') navigationResults.clear();
  if (view !== 'search') projectSearch.clear();
  bottomView = view;
  element('navigation-results').hidden = view !== 'navigation';
  element('project-search').hidden = view !== 'search';
  for (const [panel, control, section] of [
    ['problems', 'problems-button', 'lean-problems'],
    ['output', 'output-button', 'lean-output'],
    ['terminal', 'terminal-button', 'terminal-pane'],
  ]) {
    element(section).hidden = bottomView !== panel;
    element(control).setAttribute(
      'aria-expanded',
      String(bottomView === panel),
    );
  }
}

async function openProjectTerminal() {
  const owner = project;
  if (!hasLakeProject() || installing || transition) return;
  const intent = ++bottomIntent;
  const epoch = transitionEpoch;
  const focusing = focusMainWindow();
  if (focusing) await focusing;
  if (
    intent !== bottomIntent ||
    epoch !== transitionEpoch ||
    project !== owner ||
    !hasLakeProject() ||
    installing ||
    transition
  )
    return;
  if (terminal.unconfirmed || terminal.retiring) {
    dismissInfoviewMenu();
    terminal.reveal(false);
    return;
  }
  if (terminal.active) {
    dismissInfoviewMenu();
    if (bottomView === 'terminal') {
      setBottomView(undefined);
      updateControls();
      if (model) editor.focus();
    } else {
      terminal.reveal(true);
    }
    return;
  }
  if (owner.trust !== 'trusted') {
    const granted = await ensureWorkspaceTrust(owner, { mode: 'terminal' });
    if (!granted || project !== owner) return;
  }
  dismissInfoviewMenu();
  await terminal.start(owner.id, [...serverPreferences.envPathExtensions]);
}

async function closeProjectTerminal() {
  if (!hasLakeProject() || transition || !terminal.hasSession()) return;
  if (!terminal.active && !terminal.unconfirmed && !terminal.retiring) {
    terminal.reset();
    if (model) editor.focus();
    return;
  }
  let closed = false;
  await projectTransition(async () => {
    const decision = await confirmLakeAction(
      'Close Project Terminal',
      'Close the active project terminal?',
      'Close Terminal',
      'Cancel',
    );
    if (decision !== 'confirm') return;
    await terminal.stop(true);
    closed = true;
  });
  if (closed && !transition && model) editor.focus();
}

function hideNavigationResults(restoreFocus = true) {
  if (bottomView !== 'navigation') return;
  const focused = element('navigation-results').contains(
    document.activeElement,
  );
  setBottomView(undefined);
  if (restoreFocus && focused && !transition && model) editor.focus();
}

function hideProjectSearch() {
  if (bottomView !== 'search') return;
  const focused = element('project-search').contains(document.activeElement);
  setBottomView(undefined);
  if (focused && !transition && model) editor.focus();
}

async function showProjectSearch() {
  const workspace = project;
  if (!hasLakeProject() || transition) return;
  const intent = ++bottomIntent;
  const paths = workspace.files;
  const epoch = transitionEpoch;
  const current = () =>
    project === workspace &&
    workspace.files === paths &&
    bottomIntent === intent;
  const focusing = focusMainWindow();
  if (focusing) await focusing;
  if (!current() || transition || epoch !== transitionEpoch) return;
  dismissInfoviewMenu();
  setBottomView('search');
  projectSearch.show({ paths, id: workspace.id, current });
  updateControls();
}

function captureSearchFiles({ paths, id }) {
  const open = new Map(
    documents
      .all()
      .filter((tab) => !tab.readOnly)
      .map((tab) => [
        tab.relative,
        {
          tab,
          relative: tab.relative,
          uri: tab.uri,
          text: tab.model.getValue(),
          wire: tab.wireVersion,
          version: tab.model.getVersionId(),
          revision: tab.revision,
        },
      ]),
  );
  return {
    paths,
    async read(relative) {
      const buffer = open.get(relative);
      if (buffer) {
        await verifyWorkspaceFiles(id, [buffer.uri]);
        return buffer;
      }
      const read = () => invoke('read_workspace_file', { id, relative });
      const snapshot = await read();
      if (snapshot.relative !== relative)
        throw new Error('The project path has changed.');
      return {
        relative,
        text: snapshot.text,
        uri: snapshot.uri,
        snapshot,
        read,
      };
    },
  };
}

function matchesSearchBuffer(source, live) {
  if (!live || live.readOnly || live.uri !== source.uri) return false;
  if (source.tab)
    return (
      live === source.tab &&
      live.wireVersion === source.wire &&
      live.model.getVersionId() === source.version &&
      live.revision === source.revision
    );
  return (
    !documents.dirty(live) &&
    live.revision === source.snapshot.revision &&
    live.savedText === source.text
  );
}

async function openSearchHit({ source, range }, current) {
  if (!current() || transition) return;
  const epoch = transitionEpoch;
  const opened = await openFile(source.relative, {
    current: () => current() && !transition && transitionEpoch === epoch,
    range: editorRange(range),
    validate(live, snapshot) {
      if (live)
        return (
          matchesSearchBuffer(source, live) &&
          Boolean(editorRangeInModel(range, live.model))
        );
      return (
        !source.tab &&
        snapshot?.uri === source.uri &&
        snapshot.revision === source.snapshot.revision &&
        snapshot.text === source.text
      );
    },
  });
  if (!opened && current() && epoch === transitionEpoch)
    throw new Error('This search match is stale. Search again to refresh it.');
}

function replaceSearchHits(hits, replacement, current) {
  if (!current() || !hits.length) return;
  const batches = new Map();
  for (const { source, range } of hits) {
    if (!batches.has(source)) batches.set(source, []);
    batches.get(source).push({ range, newText: replacement });
  }
  const id = project.id;
  return projectTransition(async (owner) => {
    await Promise.all(
      [...batches.keys()].map(
        (source) => workspaceTab(source.relative)?.saving,
      ),
    );
    if (!current()) return;
    const targets = [];
    const verify = () => {
      if (
        transition !== owner ||
        !current() ||
        !targets.every((target) => target.current())
      )
        throw new Error('The replacement targets have changed. Search again.');
    };
    for (const [source, edits] of batches) {
      const tab = workspaceTab(source.relative);
      if (tab && matchesSearchBuffer(source, tab)) {
        const version = tab.model.getVersionId();
        const { uri, relative, revision, model } = tab;
        targets.push({
          uri,
          relative,
          tab,
          source: model,
          baseline: { revision },
          read: () => invoke('read_workspace_file', { id, relative }),
          edits: normalizeTextEdits(edits, model),
          current: () =>
            workspaceTab(relative) === tab &&
            tab.model.getVersionId() === version &&
            tab.revision === revision,
        });
      } else if (!tab && !source.tab) {
        targets.push(
          planClosedWorkspaceEdit(
            source.snapshot,
            edits,
            source.read,
            'this replacement',
          ),
        );
      } else
        throw new Error(
          `The replacement target has changed: ${source.relative}.`,
        );
    }
    const changed = targets.filter((target) => target.edits.length);
    if (!changed.length) return;
    try {
      verify();
      renderWorkspaceEditPreview(changed, true);
      if (
        (await dialogDecision(
          element('workspace-edit-preview'),
          updateWorkspaceEditOverflow,
        )) !== 'apply'
      )
        return;
      await recheckWorkspaceEditDisk(changed);
      await verifyWorkspaceFiles(
        id,
        changed.map(({ uri }) => uri),
      );
      verify();
      await commitWorkspaceEdit(active, changed, 'Project replacement');
    } finally {
      element('workspace-edit-files').replaceChildren();
      if (model) editor.focus();
    }
  });
}

function requestIndexed(lease, method, params, signal) {
  signal.throwIfAborted();
  const send = () => request(lease.run.connection, method, params, signal);
  if (
    import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
    window.ironLeanTest.indexedRequest
  )
    return window.ironLeanTest.indexedRequest(method, params, signal, send);
  return send();
}

function openDocumentSymbols() {
  const source = model;
  const lease = captureEditor(source);
  if (!lease?.current() || !lease.run.capabilities?.documentSymbolProvider)
    return;
  return projectTransition((owner) =>
    workbenchPicker.open({
      title: 'Go to Symbol in File',
      placeholder: 'Filter document symbols',
      empty: 'No matching document symbols.',
      current: () => transition === owner && lease.current(owner),
      async lookup(query, signal) {
        const symbols = await documentOutline.load(source, signal);
        return outlinePicks(symbols, query.toLowerCase());
      },
      accept(item, current, commit) {
        if (!current()) return false;
        commit();
        selectOutlineRange(item.range);
        return true;
      },
    }),
  );
}

function canOpenWorkspaceSymbols(owner = false) {
  return (
    permitsWorkbench(owner) &&
    project?.trust === 'trusted' &&
    active?.ready &&
    !active.broken &&
    active.capabilities?.workspaceSymbolProvider
  );
}

function sourcePathLabel(path, root) {
  return path.startsWith(root)
    ? path.slice(root.length)
    : path.split('/').at(-1);
}

function openWorkspaceSymbols() {
  if (!canOpenWorkspaceSymbols()) return;
  const run = active;
  const { id, path } = project;
  const root = `${path}/`;
  const index = captureWorkspaceIndex(run);
  return projectTransition((owner) => {
    const lease = {
      ...index,
      id,
      run,
      current: () => transition === owner && index.current(),
    };
    return workbenchPicker.open({
      title: 'Go to Workspace Symbol',
      placeholder: 'Search Lean symbols',
      prompt: 'Enter a Lean symbol name.',
      empty: 'No matching workspace symbols.',
      debounce: 160,
      current: lease.current,
      async lookup(query, canceled, current) {
        const signal = AbortSignal.any([canceled, AbortSignal.timeout(12_000)]);
        await waitForLeanIndex(
          lease,
          requestIndexed,
          signal,
          'The Lean source changed.',
          true,
        );
        if (!current()) return [];
        const reply = await requestIndexed(
          lease,
          'workspace/symbol',
          { query },
          signal,
        );
        return workspaceSymbols(reply, (path) => sourcePathLabel(path, root));
      },
      accept(item, current, commit) {
        return revealDefinition({ ...lease, current }, item.uri, item.range, {
          exact: true,
          onActivate: commit,
        });
      },
    });
  });
}

function supportsNavigation(run, kind) {
  const capabilities = run.capabilities;
  return kind.supported
    ? kind.supported(capabilities)
    : Boolean(capabilities?.[kind.capability]);
}

async function startIndexedNavigation(kind, direction = kind.initialDirection) {
  const source = captureNavigationOrigin(model, false);
  if (!source || !supportsNavigation(source.run, kind)) return;
  const index = captureWorkspaceIndex(source.run);
  const intent = ++bottomIntent;
  navigationResults.retireStale();
  const root = `${project.path}/`;
  const params = {
    textDocument: { uri: source.uri },
    position: toLspPosition(editor.getPosition()),
  };
  const lease = {
    ...source,
    ...index,
    current: () =>
      intent === bottomIntent && source.current() && index.current(),
  };
  const focusing = focusMainWindow();
  if (focusing) await focusing;
  if (!lease.current()) return;
  dismissInfoviewMenu();
  const send = (method, params, signal) =>
    requestIndexed(lease, method, params, signal);
  return navigationResults.start({
    lease,
    title: kind.title,
    empty: kind.empty,
    leaf: kind.leaf,
    initialDirection: direction,
    refresh:
      kind.initialDirection &&
      ((currentDirection) =>
        void runAction(() => startIndexedNavigation(kind, currentDirection))),
    directions: kind.directions,
    labelPath: (path) => sourcePathLabel(path, root),
    async load(signal) {
      await waitForLeanIndex(
        lease,
        requestIndexed,
        signal,
        'The Lean source changed.',
      );
      if (!lease.current()) return [];
      return kind.load(send, params, signal);
    },
    expand: kind.expand?.bind(null, send),
  });
}

async function copyModuleName() {
  const source = captureNavigationOrigin(model, false);
  if (!source || !hasModuleHierarchy(source.run.capabilities)) return;
  const index = captureWorkspaceIndex(source.run);
  moduleCopy?.abort();
  const copy = new AbortController();
  moduleCopy = copy;
  const signal = AbortSignal.any([copy.signal, AbortSignal.timeout(12_000)]);
  const lease = {
    ...source,
    ...index,
    current: () => moduleCopy === copy && source.current() && index.current(),
  };
  try {
    await waitForLeanIndex(
      lease,
      requestIndexed,
      signal,
      'The Lean source changed.',
    );
    if (!lease.current()) return;
    const module = await prepareModule(
      (method, params, signal) => requestIndexed(lease, method, params, signal),
      lease.uri,
      signal,
    );
    if (!lease.current()) return;
    if (!module)
      throw new Error('No Lean module name is available for this file.');
    await invoke('copy_module_name', {
      id: lease.id,
      session: lease.run.session,
      name: module.item.name,
    });
    if (lease.current()) setStatus(`Copied module name ${module.item.name}`);
  } catch (error) {
    if (lease.current()) throw error;
  } finally {
    if (moduleCopy === copy) moduleCopy = undefined;
  }
}

function toggleLeanInfoView() {
  if (transition || infoview.pending) return;
  if (infoview.detached) return infoview.attach(false);
  infoview.setVisible(!infoview.visible);
}

function toggleDetachedInfoView() {
  if (transition || infoview.pending) return;
  if (infoview.detached) return infoview.attach(true);
  return infoview.detach();
}

function setDockedPaneVisible(visible) {
  const pane = element('proof-pane');
  if (pane.hidden === !visible) return;
  if (!visible) infoviewContextMenu.dismiss();
  const focused = pane.contains(document.activeElement);
  pane.hidden = !visible;
  if (pane.hidden && focused) {
    if (model) editor.focus();
    else element(project ? 'problems-button' : 'welcome-open').focus();
  }
}

function canUseInfoViewDisplay(kind, owner = false) {
  return (
    permitsWorkbench(owner) &&
    !infoview.pending &&
    !toolsBusy() &&
    project?.trust === 'trusted' &&
    active?.projectId === project.id &&
    isEditableLeanSource(selected) &&
    synchronizedLeanDocument(active, selected) &&
    (kind !== 'toggleExpectedType' ||
      infoviewConfig.expectedTypeVisibility !== 'Hidden')
  );
}

async function infoViewDisplay(kind) {
  if (!canUseInfoViewDisplay(kind)) return;
  dismissInfoviewMenu();
  const sink = infoview.sink;
  if (
    kind === 'showGoal' ||
    kind === 'toggleAllMessages' ||
    kind === 'togglePin'
  ) {
    if (infoview.detached) await infoview.focus();
    else infoview.setVisible(true);
  }
  if (
    kind !== 'showGoal' &&
    infoview.sink === sink &&
    canUseInfoViewDisplay(kind)
  ) {
    return sink.api.requestedAction({ kind });
  }
}

function updateControls() {
  navigationResults.retireStale();
  projectSearch.retireStale();
  workbenchPicker.retireStale();
  documentOutline.refresh();
  if (!menuReady) {
    element('welcome-open').disabled = true;
    return;
  }
  const checked = [];
  if (infoview.visible || infoview.detached) checked.push('view-lean-infoview');
  if (infoview.detached) checked.push('view-detach-infoview');
  if (bottomView === 'output') checked.push('view-lean-output');
  if (bottomView === 'problems') checked.push('view-problems');
  if (bottomView === 'terminal') checked.push('view-project-terminal');
  const context = commandContext();
  const enabled = Object.keys(commands).filter((id) =>
    commandEnabled(id, context),
  );
  const projection = JSON.stringify([enabled, checked]);
  if (projection !== fileMenuState) {
    fileMenuState = projection;
    void invoke('set_file_menu', {
      revision: ++fileMenuRevision,
      enabled,
      checked,
    }).catch(displayOperationError);
  }
  element('welcome-open').disabled = !enabled.includes('file-open-project');
  element('problems-button').disabled = !enabled.includes('view-problems');
  element('output-button').disabled = !enabled.includes('view-lean-output');
  const terminalButton = element('terminal-button');
  terminalButton.hidden = !hasLakeProject();
  terminalButton.disabled = !enabled.includes('view-project-terminal');
  element('terminal-close').disabled = !enabled.includes(
    'close-project-terminal',
  );
  element('explorer-actions-button').disabled =
    Boolean(transition) || !hasLakeProject();
  renderLeanContext();
}

async function runAction(handler) {
  try {
    return await handler();
  } catch (error) {
    displayOperationError(error);
  } finally {
    updateControls();
  }
}

function action(id, handler) {
  element(id).addEventListener('click', () => void runAction(handler));
}

function toolsBusy() {
  return Boolean(project && toolOwner === project);
}

async function withTools(operation, installs = false) {
  const owner = project;
  if (toolsBusy() || transition || !owner) return;
  toolOwner = owner;
  dismissInfoviewMenu();
  if (installs) installing = true;
  updateControls();
  try {
    await operation();
  } finally {
    if (toolOwner === owner) toolOwner = undefined;
    if (installs) installing = false;
    updateControls();
  }
}

function canRequestLean() {
  return (
    !stopFailure &&
    (project?.trust === 'trusted' || documents.all().some(isEditableLeanSource))
  );
}

function canStopLean(owner = false) {
  return (
    permitsWorkbench(owner) &&
    !toolsBusy() &&
    active?.ready &&
    !active.broken &&
    active.projectId === project?.id
  );
}

function stopLean() {
  if (!canStopLean()) return;
  const owner = project;
  return withTools(async () => {
    if (element('proof-pane').contains(document.activeElement)) editor.focus();
    setStatus('Stopping Lean…');
    await stop();
    if (project === owner) setStatus('Lean stopped.');
  });
}

function canShowSetupError(owner = false) {
  return Boolean(
    permitsWorkbench(owner) &&
      !infoview.pending &&
      !toolsBusy() &&
      !stopFailure &&
      project &&
      (missingToolchain || project.leanFailure),
  );
}

async function showSetupError() {
  if (!canShowSetupError()) return;
  dismissInfoviewMenu();
  if (infoview.detached) {
    const sink = infoview.sink;
    await infoview.focus();
    if (infoview.sink === sink && canShowSetupError())
      await infoview.notify('focusSetup');
  } else {
    infoview.setVisible(true);
    focusLeanContext(element('lean-context'));
  }
}

function canRestartLeanFile(uri, owner = false) {
  return (
    permitsWorkbench(owner) &&
    !toolsBusy() &&
    project?.trust === 'trusted' &&
    active?.projectId === project.id &&
    isEditableLeanSource(selected) &&
    selected.uri === uri &&
    synchronizedLeanDocument(active, selected) &&
    !documents.all().some((tab) => tab.saving)
  );
}

function restartLeanFile(uri) {
  if (!canRestartLeanFile(uri)) return;
  const run = active;
  const tab = selected;
  return projectTransition(async () => {
    if (element('proof-pane').contains(document.activeElement)) editor.focus();
    editor.updateOptions({ readOnly: true });
    const deadline = AbortSignal.timeout(2_000);
    run.open.delete(tab);
    context.clear();
    documents.advanceVersion(tab);
    documentOutline.invalidate(tab.model);
    tab.model.tokenization.setSemanticTokens(null, false);
    resetFileAnnotations();
    try {
      await awaitWithCancellation(clearDocument(tab), deadline);
      deadline.throwIfAborted();
      await awaitWithCancellation(
        notify(
          run,
          'textDocument/didClose',
          { textDocument: { uri } },
          { forwardToPanel: false },
        ),
        deadline,
      );
      if (import.meta.env.VITE_IRON_LEAN_E2E === '1') {
        await awaitWithCancellation(
          window.ironLeanTest.beforeRestartFileOpen?.(),
          deadline,
        );
      }
      deadline.throwIfAborted();
      if (active !== run || run.broken) return;
      await awaitWithCancellation(openLeanDocument(run, tab, 'once'), deadline);
      if (active !== run || run.broken) return;
      sendCursor(true);
      refreshInlayHints();
    } catch (error) {
      if (active === run && !run.broken)
        fail(run, `Could not restart ${tab.relative}: ${error}`);
    }
  });
}

function maybeOfferTrust() {
  if (
    transition ||
    !project ||
    project.trust !== undefined ||
    pendingFileRead === fileActivation
  )
    return;
  const firstEditable = documents.all().find(isEditableLeanSource);
  if (!firstEditable) return;
  if (!selected) selectTab(firstEditable);
  else void runAction(requestLean);
}

async function requestLean() {
  const owner = project;
  if (!owner || transition || toolsBusy() || !canRequestLean()) return;
  if (owner.trust !== 'trusted') {
    const granted = await ensureWorkspaceTrust(owner, { mode: 'lean' });
    if (!granted || project !== owner) return;
    if (selected) editor.focus();
  }
  return owner.pendingAcquireSetup
    ? runPendingAcquireSetup(owner)
    : withTools(startLean);
}

async function installToolchain(owner) {
  const expected = missingToolchain;
  if (
    owner !== project ||
    owner.trust !== 'trusted' ||
    !expected ||
    transition ||
    toolsBusy()
  )
    return;
  element('install-question').textContent = `Install ${expected} with elan?`;
  const decision = await projectTransition(() =>
    dialogDecision(element('install-consent')),
  );
  if (decision !== 'install' || owner !== project) return;
  let installedOk = false;
  await withTools(async () => {
    setStatus(`Installing ${expected}…`);
    await invoke('install_toolchain', {
      id: owner.id,
      expected,
      envPathExtensions: [...serverPreferences.envPathExtensions],
    });
    setMissingToolchain(undefined);
    installedOk = true;
    if (project === owner && !owner.pendingAcquireSetup) await startLean();
  }, true);
  if (installedOk && project === owner && owner.pendingAcquireSetup) {
    await runPendingAcquireSetup(owner);
  }
}

function leanContextCard() {
  if (!project || toolsBusy()) return null;
  if (project.trust === 'deferred')
    return {
      title: 'Lean is not running',
      copy: 'Editing and saving remain available. Use Lean → Start Lean when you are ready.',
    };
  if (missingToolchain)
    return {
      title: 'Lean toolchain required',
      copy: missingToolchain,
      action: { id: 'install', label: 'Install Toolchain…' },
    };
  if (project.leanFailure)
    return {
      title: project.standaloneFile
        ? 'Lean could not check this file'
        : 'Lean could not check this project',
      copy: project.leanFailure,
      action: { id: 'retry-lean', label: 'Retry Lean' },
    };
  if (active?.ready && configurationNotice)
    return {
      title: configurationNotice.title,
      copy: configurationNotice.copy,
      action: { id: 'retry-lean', label: 'Restart Lean' },
    };
  return null;
}

function activateLeanContext(id) {
  if (transition || toolsBusy() || !id || leanContextCard()?.action?.id !== id)
    return;
  return id === 'install' ? installToolchain(project) : requestLean();
}

function showInfoviewProof() {
  return Boolean(
    active?.ready && !active.broken && isEditableLeanSource(selected),
  );
}

function syncDetachedPresentation(
  showProof = showInfoviewProof(),
  card = leanContextCard(),
) {
  const sandbox = dockedWidget?.sandbox;
  if (!infoview.detached && !sandbox) return;
  const next = {
    showProof,
    card,
    empty: toolsBusy() ? 'Waiting for Lean…' : 'No active Lean file.',
    dark: appearance.matches,
    typography: infoviewTypography,
    blocked: Boolean(transition),
    interactive: showProof && canUseInfoViewDisplay(),
    revision: infoviewRevision,
    detached: infoview.detached,
  };
  if (sandbox) {
    const key = JSON.stringify(next);
    if (sandbox.sink && key !== dockedWidget.presentation) {
      dockedWidget.presentation = key;
      void sandbox.notify('presentation', next);
    }
    return;
  }
  const key = JSON.stringify(next);
  if (key === lastDetachedPresentation) return;
  lastDetachedPresentation = key;
  void infoview.notify('presentation', next);
}

function renderLeanContext() {
  reconcileWidgetRenderer();
  const proof = showInfoviewProof();
  const sandbox = dockedWidget?.sandbox;
  element('infoview').hidden = !proof || Boolean(sandbox);
  if (sandbox) sandbox.frame.hidden = !proof || !sandbox.sink;
  const card = leanContextCard();
  const owner = project;
  const key = JSON.stringify([owner?.id, card]);
  if (key !== leanContextKey) {
    leanContextKey = key;
    renderLeanContextCard(element('lean-context'), card, () => {
      if (owner === project)
        void runAction(() => activateLeanContext(card?.action?.id));
    });
  }
  syncDetachedPresentation(proof, card);
}

function invokeEditorCommand(id, ...args) {
  return editor.invokeWithinContext((accessor) =>
    accessor.get(ICommandService).executeCommand(id, ...args),
  );
}

async function editorAction(id, current = () => true) {
  if (!selected || transition) return;
  const focusing = focusMainWindow();
  if (focusing) await focusing;
  if (!selected || transition || !current()) return;
  dismissInfoviewMenu();
  editor.focus();
  const action = editor.getAction(id);
  return action ? action.run() : invokeEditorCommand(id);
}

async function sourceJump(capability, action) {
  const lease = captureNavigationOrigin(model);
  if (!lease?.run.capabilities?.[capability]) return;
  const ownsIntent = reserveNavigation();
  const current = () => ownsIntent() && lease.current();
  return editorAction(action, current);
}

async function openHelpResource(resource) {
  await invoke('open_help_url', { resource });
}

const setupHelpDialog = (() => {
  const dialog = element('setup-help-dialog');
  const statusEl = element('setup-help-status');
  const errorEl = element('setup-help-error');
  const checklistEl = element('setup-checklist');
  const issuesEl = element('setup-issues');
  const issuesEmptyEl = element('setup-issues-empty');
  const markdownEl = element('setup-info-markdown');
  const resourcesEl = element('setup-resources-list');
  const copyButton = element('setup-copy-markdown');
  const exportButton = element('setup-export-markdown');
  const closeButton = element('setup-help-close');
  const tabs = ['guide', 'troubleshooting', 'info', 'resources'];

  let activeTab = 'guide';
  let latestReport = null;
  let fetchToken = 0;
  let exporting = false;
  let pendingFollowUp;

  const setDialogStatus = (text) => {
    statusEl.textContent = text;
  };
  const showDialogError = (text = '') => {
    errorEl.textContent = text;
    errorEl.hidden = !text;
  };

  function makeListItem(label, detail, className) {
    const li = document.createElement('li');
    if (className) li.className = className;
    const strong = document.createElement('strong');
    strong.textContent = label;
    li.append(strong, detail ? ` — ${detail}` : '');
    return li;
  }

  function updateActionButtons() {
    for (const button of dialog.querySelectorAll('[data-setup-action]')) {
      const action = button.dataset.setupAction;
      if (action === 'troubleshooting-show-output') {
        button.disabled = exporting || !(hasProject() || hasOutput);
      } else if (action === 'lean-restart') {
        button.disabled = exporting || !(canStart() && serverReady());
      } else if (
        action === 'app-settings' ||
        action === 'file-new-lean-project' ||
        action === 'setup-install-lean'
      ) {
        button.disabled = exporting || installing || toolsBusy();
      } else if (action === 'file-open-project') {
        button.disabled = exporting || installing;
      } else if (action === 'refresh') {
        button.disabled = exporting;
      }
    }
    copyButton.disabled = !latestReport;
    exportButton.disabled = !latestReport || exporting;
    closeButton.disabled = exporting;
  }

  function renderReport() {
    checklistEl.replaceChildren();
    issuesEl.replaceChildren();
    if (!latestReport) {
      issuesEmptyEl.hidden = true;
      markdownEl.textContent = '';
      updateActionButtons();
      return;
    }
    const { summary } = latestReport;
    const { errors, warnings } = visibleSetupIssues(
      latestReport,
      diagnosticsPreferences.showSetupWarnings,
    );

    const installedDesc =
      summary.totalInstalledToolchains === 0
        ? 'None'
        : `${summary.totalInstalledToolchains} installed (${summary.installedToolchains.slice(0, 3).join(', ')}${summary.totalInstalledToolchains > 3 ? ', …' : ''})`;
    const wsDesc = summary.workspacePath
      ? `${summary.workspaceKind}: ${summary.workspacePath}${summary.declaredToolchain ? ` (${summary.declaredToolchain})` : ''}`
      : summary.workspaceKind;

    checklistEl.append(
      makeListItem(
        'System',
        `${summary.operatingSystem} · ${summary.cpuArchitecture} · ${summary.totalMemory}`,
      ),
      makeListItem('curl', summary.curlStatus),
      makeListItem(
        'Apple Command Line Tools & Git',
        `${summary.cltStatus} · Git: ${summary.gitStatus}`,
      ),
      makeListItem('Elan', summary.elanStatus),
      makeListItem(
        'Lean & Lake',
        `Lean: ${summary.leanStatus} · Lake: ${summary.lakeStatus}`,
      ),
      makeListItem(
        'Active Toolchain',
        `${summary.activeToolchain} (${summary.activeResolution})`,
      ),
      makeListItem('Installed Toolchains', installedDesc),
      makeListItem('Workspace', wsDesc),
    );
    for (const issue of errors) {
      checklistEl.append(
        makeListItem(`Error: ${issue.title}`, issue.detail, 'setup-error'),
      );
      issuesEl.append(
        makeListItem(`Error: ${issue.title}`, issue.detail, 'setup-error'),
      );
    }
    for (const issue of warnings) {
      checklistEl.append(
        makeListItem(`Warning: ${issue.title}`, issue.detail, 'setup-warning'),
      );
      issuesEl.append(
        makeListItem(`Warning: ${issue.title}`, issue.detail, 'setup-warning'),
      );
    }
    issuesEmptyEl.hidden = errors.length > 0 || warnings.length > 0;
    markdownEl.textContent = latestReport.markdown;
    updateActionButtons();
  }

  async function refresh() {
    const token = ++fetchToken;
    showDialogError();
    setDialogStatus('Checking Lean setup…');
    try {
      const report = await invoke('collect_setup_information', {
        id: project?.id ?? null,
        envPathExtensions: [...serverPreferences.envPathExtensions],
      });
      if (token !== fetchToken || !dialog.open) return;
      latestReport = report;
      renderReport();
      const { errors, warnings } = visibleSetupIssues(
        report,
        diagnosticsPreferences.showSetupWarnings,
      );
      if (errors.length > 0) {
        setDialogStatus(`${errors.length} setup error(s) found.`);
      } else if (warnings.length > 0) {
        setDialogStatus(`Setup ready with ${warnings.length} warning(s).`);
      } else {
        setDialogStatus('Lean setup looks healthy.');
      }
    } catch (error) {
      if (token !== fetchToken || !dialog.open) return;
      showDialogError(error instanceof Error ? error.message : String(error));
      setDialogStatus('Could not collect setup information.');
    }
  }

  function selectTab(tab, fetchIfNeeded = true) {
    activeTab = tabs.includes(tab) ? tab : 'guide';
    for (const button of dialog.querySelectorAll('[data-setup-tab]')) {
      button.setAttribute(
        'aria-selected',
        String(button.dataset.setupTab === activeTab),
      );
    }
    for (const id of tabs) {
      element(`setup-tab-${id}`).hidden = id !== activeTab;
    }
    if (fetchIfNeeded && activeTab !== 'resources' && !latestReport) {
      void refresh();
    }
  }

  // Populate curated documentation resources once.
  for (const resource of HELP_RESOURCES) {
    const li = document.createElement('li');
    li.className = 'setup-resource-row';
    const text = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = resource.title;
    const desc = document.createElement('div');
    desc.textContent = resource.description;
    text.append(title, desc);
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.textContent = 'Open';
    openBtn.dataset.helpResource = resource.id;
    openBtn.addEventListener('click', async () => {
      showDialogError();
      try {
        await openHelpResource(resource.id);
        setDialogStatus(`Opened ${resource.title}.`);
      } catch (error) {
        showDialogError(error instanceof Error ? error.message : String(error));
      }
    });
    li.append(text, openBtn);
    resourcesEl.append(li);
  }

  for (const button of dialog.querySelectorAll('[data-setup-tab]')) {
    button.addEventListener('click', () => {
      selectTab(button.dataset.setupTab);
    });
  }
  for (const button of dialog.querySelectorAll('[data-setup-action]')) {
    button.addEventListener('click', () => {
      const action = button.dataset.setupAction;
      if (action === 'refresh') {
        if (!exporting) void refresh();
        return;
      }
      if (action === 'tab-info') {
        selectTab('info');
        return;
      }
      if (exporting) return;
      pendingFollowUp = action;
      dialog.close('action');
    });
  }
  copyButton.addEventListener('click', async () => {
    if (!latestReport) return;
    showDialogError();
    try {
      await copyToClipboard(latestReport.markdown);
      setDialogStatus('Copied setup information to clipboard.');
    } catch (error) {
      showDialogError(error instanceof Error ? error.message : String(error));
    }
  });
  exportButton.addEventListener('click', async () => {
    if (!latestReport || exporting) return;
    exporting = true;
    showDialogError();
    setDialogStatus('Exporting setup information…');
    updateActionButtons();
    try {
      const outcome = await invoke('export_setup_information', {
        id: project?.id ?? null,
        envPathExtensions: [...serverPreferences.envPathExtensions],
      });
      if (!dialog.open) return;
      if (outcome.kind === 'saved') {
        setDialogStatus(`Exported setup information to ${outcome.path}.`);
      } else {
        setDialogStatus('Setup report export cancelled.');
      }
    } catch (error) {
      if (dialog.open) {
        showDialogError(error instanceof Error ? error.message : String(error));
        setDialogStatus('Setup report export failed.');
      }
    } finally {
      exporting = false;
      updateActionButtons();
    }
  });
  dialog.addEventListener('cancel', (event) => {
    if (exporting) event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    fetchToken++;
  });

  return {
    async open(initialTab = 'guide') {
      if (installing || toolsBusy()) return;
      pendingFollowUp = undefined;
      await projectTransition(async (owner) => {
        latestReport = null;
        showDialogError();
        setDialogStatus(
          initialTab === 'resources'
            ? 'Curated Lean 4 documentation and community resources.'
            : '',
        );
        renderReport();
        selectTab(initialTab, false);
        await dialogDecision(
          dialog,
          () => {
            if (activeTab !== 'resources') void refresh();
          },
          () => transition === owner,
        );
      });
      const next = pendingFollowUp;
      pendingFollowUp = undefined;
      if (next) return dispatchWorkbenchCommand(next);
    },
  };
})();

let elanJobId = 0;

async function withElanProgressDialog(title, stepText, runner) {
  const dialog = element('lake-job-progress');
  const heading = element('lake-job-progress-title');
  const stepLabel = element('lake-job-progress-step');
  const statusLabel = element('lake-job-progress-status');
  const cancelButton = element('cancel-lake-job');
  heading.textContent = title;
  stepLabel.textContent = stepText;
  statusLabel.textContent = `${stepText}…`;
  cancelButton.disabled = false;

  const job = ++elanJobId;
  let cancelling = false;
  let settled = false;
  const requestCancel = () => {
    if (cancelling) return;
    cancelling = true;
    cancelButton.disabled = true;
    statusLabel.textContent = 'Cancelling…';
    void invoke('cancel_elan_job', { job }).catch(() => {});
  };
  const onCancel = (event) => {
    event.preventDefault();
    event.stopPropagation();
    requestCancel();
  };
  const onKeyDown = (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    requestCancel();
  };
  const events = new Channel((event) => {
    if (settled) return;
    if (event.kind === 'progress') {
      if (!cancelling) statusLabel.textContent = event.line;
    } else if (event.kind === 'output') {
      writeOutput(event.line);
    }
  });

  installing = true;
  editor.updateOptions({ readOnly: true });
  updateControls();
  dialog.addEventListener('cancel', onCancel);
  dialog.addEventListener('keydown', onKeyDown);
  cancelButton.addEventListener('click', requestCancel);
  if (!dialog.open) dialog.showModal();
  cancelButton.focus();

  try {
    // Preserve committed `{ kind: 'completed' }` outcomes even if Cancel raced commit.
    return await runner({ job, events });
  } catch (error) {
    if (cancelling) return { kind: 'cancelled' };
    throw error;
  } finally {
    settled = true;
    dialog.removeEventListener('cancel', onCancel);
    dialog.removeEventListener('keydown', onKeyDown);
    cancelButton.removeEventListener('click', requestCancel);
    if (dialog.open) dialog.close();
    installing = false;
    updateControls();
  }
}

function applyGlobalElanOutcome(installedNames, newDefault) {
  if (
    missingToolchain &&
    shouldClearMissingToolchain(
      missingToolchain,
      installedNames,
      missingToolchainDeclared ?? active?.declaredToolchain ?? null,
      newDefault,
    )
  ) {
    setMissingToolchain(undefined);
  }
  if (active?.ready && !active.broken && !active.declaredToolchain) {
    const resolved =
      newDefault?.resolvedLive ?? newDefault?.resolvedCached ?? null;
    active.defaultToolchainChanged = Boolean(
      newDefault?.channel || (resolved && resolved !== active.toolchain),
    );
    refreshConfigurationNotice(active);
  }
}

async function selectDefaultToolchainWithOwner(owner, envPathExtensions) {
  const current = () => transition === owner;
  const inventory = await invoke('inspect_elan_toolchains', {
    includeUsage: false,
    envPathExtensions,
  });
  if (!current()) return false;

  let published = [];
  let choice;
  const currentDisplay =
    inventory.defaultToolchain?.display ?? 'None configured';
  await workbenchPicker.open({
    title: 'Select Default Lean Version',
    description: `Current Elan default: ${currentDisplay}`,
    placeholder: 'Filter channels/versions or enter an exact tag',
    empty: 'No matching versions. Enter an exact tag such as v4.36.0.',
    acceptLabel: 'Select',
    current,
    additionalChoices: {
      label: 'Browse Published Releases',
      loading: 'Loading published Lean releases…',
      loaded: 'Published Lean releases loaded.',
      failed:
        'Could not load published Lean releases. Channels, installed versions, and exact tags remain available.',
      async load(isCurrent) {
        const pending =
          import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
          window.ironLeanTest.publishedReleaseRequest
            ? window.ironLeanTest.publishedReleaseRequest()
            : invoke('list_published_toolchains');
        const releases = await awaitWithCancellation(
          pending,
          AbortSignal.timeout(12_000),
        );
        if (isCurrent()) published = releases;
      },
    },
    lookup: (query) => defaultToolchainPicks(inventory, published, query),
    accept(item, isCurrent, commit) {
      if (!isCurrent()) return false;
      choice = item;
      commit();
      return true;
    },
  });
  if (!choice || !current()) return false;

  if (choice.requiresInstall) {
    const targetLabel =
      choice.target.kind === 'channel'
        ? choice.target.channel
        : choice.target.version;
    const message =
      choice.target.kind === 'channel'
        ? `Install the latest '${targetLabel}' Lean 4 release and set Elan's default toolchain to '${targetLabel}'?\n\nNote: Unpinned standalone Lean files in Iron Lean require an exact default version pin (or a lean-toolchain file) under offline preflight.`
        : `Download and install ${targetLabel} via Elan and set it as the default Lean version?`;
    const decision = await confirmLakeAction(
      'Set Default Lean Version',
      message,
      'Install and Set Default',
      'Cancel',
    );
    if (decision !== 'confirm' || !current()) return false;
  }

  const stepText = choice.requiresInstall
    ? `Installing and setting default Lean version (${choice.label})`
    : `Setting default Lean version to ${choice.label}`;
  const outcome = await withElanProgressDialog(
    'Select Default Lean Version',
    stepText,
    ({ job, events }) =>
      invoke('set_default_toolchain', {
        job,
        target: choice.target,
        allowInstall: choice.requiresInstall,
        envPathExtensions,
        events,
      }),
  );
  if (!current()) return false;
  if (outcome.kind === 'cancelled') {
    setStatus('Default Lean version update cancelled.');
    return false;
  }
  applyGlobalElanOutcome(outcome.installed, outcome.defaultToolchain);
  if (choice.target.kind === 'channel') {
    setStatus(
      `Default Lean version set to ${outcome.target} (unpinned standalone files require an exact pin under offline preflight).`,
    );
  } else {
    setStatus(`Default Lean version set to ${outcome.target}.`);
  }
  return true;
}

async function selectDefaultToolchain() {
  if (installing || toolsBusy() || transition) return;
  return projectTransition((owner) =>
    selectDefaultToolchainWithOwner(owner, [
      ...serverPreferences.envPathExtensions,
    ]),
  );
}

async function updateReleaseChannel() {
  if (installing || toolsBusy() || transition) return;
  return projectTransition(async (owner) => {
    const current = () => transition === owner;
    const envPathExtensions = [...serverPreferences.envPathExtensions];
    const inventory = await invoke('inspect_elan_toolchains', {
      includeUsage: false,
      envPathExtensions,
    });
    if (!current()) return;

    let chosenChannel;
    await workbenchPicker.open({
      title: 'Update Release Channel',
      description: `Current Elan default: ${inventory.defaultToolchain?.display ?? 'None configured'}`,
      placeholder: 'Choose stable, beta, or nightly',
      empty: 'No matching release channels.',
      acceptLabel: 'Select Channel',
      current,
      lookup: (query) => releaseChannelPicks(inventory, query),
      accept(item, isCurrent, commit) {
        if (!isCurrent()) return false;
        chosenChannel = item.channel;
        commit();
        return true;
      },
    });
    if (!chosenChannel || !current()) return;

    const decision = await confirmLakeAction(
      'Update Release Channel',
      `Check for and install the latest Lean 4 '${chosenChannel}' release via Elan?`,
      'Update Channel',
      'Cancel',
    );
    if (decision !== 'confirm' || !current()) return;

    const outcome = await withElanProgressDialog(
      'Update Release Channel',
      `Updating '${chosenChannel}' release channel`,
      ({ job, events }) =>
        invoke('update_release_channel', {
          job,
          channel: chosenChannel,
          envPathExtensions,
          events,
        }),
    );
    if (!current()) return;
    if (outcome.kind === 'cancelled') {
      setStatus('Release channel update cancelled.');
      return;
    }
    applyGlobalElanOutcome(outcome.installed, outcome.defaultToolchain);
    if (outcome.offlineFallback) {
      setStatus(
        `Could not reach the release server for '${outcome.channel}'; kept existing installed version.`,
      );
    } else {
      setStatus(
        `Updated '${outcome.channel}' release channel${outcome.resolved ? ` (${outcome.resolved})` : ''}.`,
      );
    }
  });
}

async function uninstallLeanVersions() {
  if (installing || toolsBusy() || transition) return;
  return projectTransition(async (owner) => {
    const current = () => transition === owner;
    const envPathExtensions = [...serverPreferences.envPathExtensions];
    const inventory = await invoke('inspect_elan_toolchains', {
      includeUsage: true,
      envPathExtensions,
    });
    if (!current()) return;

    const dialog = element('elan-uninstall-dialog');
    const statusEl = element('elan-uninstall-status');
    const noteEl = element('elan-uninstall-note');
    const listEl = element('elan-uninstall-list');
    const emptyEl = element('elan-uninstall-empty');
    const selectUnusedBtn = element('elan-select-unused');
    const clearBtn = element('elan-clear-selection');
    const confirmBtn = element('elan-uninstall-confirm');

    const unusedCount = inventory.installed.filter(
      (e) => e.usage === 'unused',
    ).length;
    statusEl.textContent = `${inventory.installed.length} installed (${unusedCount} unused) · Default: ${inventory.defaultToolchain?.display ?? 'None'}`;
    noteEl.textContent = '';
    noteEl.hidden = true;
    emptyEl.hidden = inventory.installed.length > 0;
    listEl.hidden = inventory.installed.length === 0;

    const boxes = inventory.installed.map((entry) => {
      const row = document.createElement('label');
      row.className = 'elan-toolchain-row';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = entry.name;
      box.dataset.usage = entry.usage;
      box.disabled = entry.activeInSession;

      const meta = document.createElement('div');
      meta.className = 'elan-toolchain-meta';
      const head = document.createElement('div');
      const nameEl = document.createElement('strong');
      nameEl.textContent = entry.name;
      const badge = document.createElement('span');
      badge.className = `elan-badge ${entry.usage === 'inUse' ? 'elan-badge-in-use' : entry.usage === 'unused' ? 'elan-badge-unused' : ''}`;
      if (entry.usage === 'inUse') {
        badge.textContent = entry.isLinked
          ? 'In use · Custom / Linked'
          : 'In use';
      } else if (entry.usage === 'unused') {
        badge.textContent = 'Unused';
      } else {
        badge.textContent = 'Custom / Linked';
      }
      head.append(nameEl, badge);
      meta.append(head);

      const details = [];
      if (entry.activeInSession) {
        details.push('Active Iron Lean session — stop Lean first to uninstall');
      } else if (entry.usedBy.length > 0) {
        const suffix =
          entry.totalUsers > entry.usedBy.length
            ? ` (+${entry.totalUsers - entry.usedBy.length} more)`
            : '';
        details.push(`Used by: ${entry.usedBy.join(', ')}${suffix}`);
      } else if (entry.isLinked) {
        details.push('Linked local build (uninstalling removes only the link)');
      }
      if (details.length > 0) {
        const sub = document.createElement('small');
        sub.textContent = details.join(' · ');
        meta.append(sub);
      }

      row.append(box, meta);
      return box;
    });
    listEl.replaceChildren(...boxes.map((b) => b.parentElement));

    const getSelected = () =>
      boxes.filter((b) => b.checked).map((b) => b.value);
    const syncState = () => {
      const selected = getSelected();
      const summary = summarizeUninstallSelection(
        inventory.installed,
        selected,
      );
      if (summary.exceedsLimit) {
        noteEl.textContent = `Select at most ${MAX_UNINSTALL_SELECTION} Lean versions at a time.`;
        noteEl.hidden = false;
      } else {
        noteEl.textContent = '';
        noteEl.hidden = true;
      }
      selectUnusedBtn.disabled = unusedCount === 0;
      clearBtn.disabled = selected.length === 0;
      confirmBtn.disabled = selected.length === 0 || summary.exceedsLimit;
    };

    const onSelectUnused = () => {
      let picked = 0;
      for (const box of boxes) {
        if (
          !box.disabled &&
          box.dataset.usage === 'unused' &&
          picked < MAX_UNINSTALL_SELECTION
        ) {
          box.checked = true;
          picked++;
        } else {
          box.checked = false;
        }
      }
      syncState();
    };
    const onClear = () => {
      for (const box of boxes) box.checked = false;
      syncState();
    };
    for (const box of boxes) box.addEventListener('change', syncState);
    selectUnusedBtn.addEventListener('click', onSelectUnused);
    clearBtn.addEventListener('click', onClear);
    syncState();

    let chosen = [];
    try {
      const decision = await dialogDecision(dialog, undefined, current);
      if (decision !== 'uninstall' || !current()) return;
      chosen = getSelected();
    } finally {
      for (const box of boxes) box.removeEventListener('change', syncState);
      selectUnusedBtn.removeEventListener('click', onSelectUnused);
      clearBtn.removeEventListener('click', onClear);
      listEl.replaceChildren();
    }

    const summary = summarizeUninstallSelection(inventory.installed, chosen);
    if (!summary.selected.length || summary.exceedsLimit) return;

    const lines = [
      `Uninstall ${summary.selected.length} Lean version(s)?`,
      '',
      ...summary.selected.map((name) => `• ${name}`),
    ];
    if (summary.defaultSelected) {
      lines.push(
        '',
        'Warning: The current default Lean version is selected for removal.',
      );
    }
    if (summary.inUseCount > 0) {
      lines.push(
        '',
        `Warning: ${summary.inUseCount} selected version(s) are currently referenced by known projects or overrides.`,
      );
    }
    const confirmed = await confirmLakeAction(
      'Uninstall Lean Versions',
      lines.join('\n'),
      'Uninstall',
      'Cancel',
    );
    if (confirmed !== 'confirm' || !current()) return;

    const outcome = await withElanProgressDialog(
      'Uninstall Lean Versions',
      `Uninstalling ${summary.selected.length} Lean version(s)`,
      ({ job, events }) =>
        invoke('uninstall_toolchains', {
          job,
          toolchains: summary.selected,
          envPathExtensions,
          events,
        }),
    );
    if (!current()) return;
    if (outcome.kind === 'cancelled') {
      const msg =
        outcome.message ??
        'Uninstallation was cancelled. Open Uninstall Lean Versions to inspect remaining toolchains.';
      writeOutput(msg);
      setStatus(msg);
      return;
    }
    writeOutput(
      `Uninstalled Lean versions: ${outcome.removed.join(', ') || 'none'}`,
    );
    setStatus(`Removed ${outcome.removed.length} Lean version(s).`);
  });
}

async function runInstallAppleClt(
  owner,
  { allowSkip = false, report: initialReport } = {},
) {
  const current = () => transition === owner;
  const envPathExtensions = [...serverPreferences.envPathExtensions];
  const report =
    initialReport ??
    (await invoke('collect_setup_information', {
      id: project?.id ?? null,
      envPathExtensions,
    }));
  if (!current()) return 'cancel';
  if (report.summary.cltInstalled) {
    setStatus(
      `Apple Command Line Tools are already installed (${report.summary.cltStatus}).`,
    );
    return 'already-installed';
  }
  const decision = await confirmLakeAction(
    'Install Apple Command Line Tools',
    buildInstallCltConfirmCopy(),
    'Install Command Line Tools',
    'Cancel',
    allowSkip ? 'Skip for Now' : undefined,
  );
  if (!current() || decision === 'cancel') return 'cancel';
  if (decision === 'secondary') return 'skip';

  const outcome = await withElanProgressDialog(
    'Install Apple Command Line Tools',
    'Launching Apple Command Line Tools installer',
    ({ job }) => invoke('install_apple_clt', { job }),
  );
  if (!current()) return 'cancel';
  if (outcome.kind === 'cancelled') {
    setStatus('Apple Command Line Tools installation cancelled.');
    return 'cancel';
  }
  if (outcome.kind === 'alreadyInstalled') {
    setStatus(
      `Apple Command Line Tools are already installed at ${outcome.developerDir}.`,
    );
    return 'already-installed';
  }
  writeOutput(outcome.message);
  setStatus(outcome.message);
  return 'prompt-launched';
}

async function runInstallElan(owner, envPathExtensions, report) {
  const current = () => transition === owner;
  if (report.summary.elanState === 'error') {
    const elanErr = report.errors?.find((issue) => issue.id === 'elan');
    throw new Error(
      elanErr?.detail ||
        report.summary.elanStatus ||
        'Elan failed to run. Inspect Setup Information before continuing.',
    );
  }
  if (report.summary.elanState !== 'missing') {
    const ver = report.summary.elanVersion
      ? ` (${report.summary.elanVersion})`
      : '';
    setStatus(`Elan is already installed${ver}.`);
    return 'already-installed';
  }
  if (!report.summary.elanHome) {
    throw new Error(
      'ELAN_HOME must be an absolute path (or unset with an absolute HOME) before installing Elan.',
    );
  }
  const decision = await confirmLakeAction(
    'Install Elan',
    buildInstallElanConfirmCopy(report.summary.elanHome),
    'Install Elan',
    'Cancel',
  );
  if (decision !== 'confirm' || !current()) return 'cancel';

  const outcome = await withElanProgressDialog(
    'Install Elan',
    'Downloading and installing Elan',
    ({ job, events }) =>
      invoke('install_elan', {
        job,
        envPathExtensions,
        events,
      }),
  );
  if (!current()) return 'cancel';
  if (outcome.kind === 'cancelled') {
    setStatus('Elan installation cancelled.');
    return 'cancel';
  }
  if (outcome.kind === 'alreadyInstalled') {
    setStatus(`Elan ${outcome.version} is already installed.`);
    return 'already-installed';
  }
  if (project) project.leanFailure = undefined;
  writeOutput(`Installed Elan ${outcome.version} into ${outcome.elanHome}.`);
  setStatus(`Installed Elan ${outcome.version}.`);
  return 'completed';
}

async function runUpdateElan(owner, envPathExtensions, report) {
  const current = () => transition === owner;
  if (active && !active.broken) {
    throw new Error('Stop Lean before updating Elan.');
  }
  if (report.summary.elanState === 'missing') {
    throw new Error('Elan is not installed. Run Install Elan first.');
  }
  if (report.summary.elanManagedExternally) {
    throw new Error(
      'Elan is managed outside ELAN_HOME (for example, by Homebrew). Update Elan using your package manager.',
    );
  }
  const decision = await confirmLakeAction(
    'Update Elan',
    buildUpdateElanConfirmCopy(report.summary.elanVersion),
    'Update Elan',
    'Cancel',
  );
  if (decision !== 'confirm' || !current()) return 'cancel';

  const outcome = await withElanProgressDialog(
    'Update Elan',
    'Updating Elan',
    ({ job, events }) =>
      invoke('update_elan', {
        job,
        envPathExtensions,
        events,
      }),
  );
  if (!current()) return 'cancel';
  if (outcome.kind === 'cancelled') {
    setStatus('Elan update cancelled.');
    return 'cancel';
  }
  if (project) project.leanFailure = undefined;
  writeOutput(
    `Updated Elan from ${outcome.beforeVersion} to ${outcome.afterVersion}.`,
  );
  setStatus(`Updated Elan to ${outcome.afterVersion}.`);
  return 'completed';
}

async function installAppleClt() {
  if (installing || toolsBusy() || transition) return;
  return projectTransition((owner) => runInstallAppleClt(owner));
}

async function installElan() {
  if (installing || toolsBusy() || transition) return;
  return projectTransition(async (owner) => {
    const envPathExtensions = [...serverPreferences.envPathExtensions];
    const report = await invoke('collect_setup_information', {
      id: project?.id ?? null,
      envPathExtensions,
    });
    if (transition !== owner) return;
    await runInstallElan(owner, envPathExtensions, report);
  });
}

async function updateElan() {
  if (installing || toolsBusy() || transition) return;
  return projectTransition(async (owner) => {
    if (active && !active.broken) {
      throw new Error('Stop Lean before updating Elan.');
    }
    const envPathExtensions = [...serverPreferences.envPathExtensions];
    const report = await invoke('collect_setup_information', {
      id: project?.id ?? null,
      envPathExtensions,
    });
    if (transition !== owner) return;
    await runUpdateElan(owner, envPathExtensions, report);
  });
}

async function uninstallElan() {
  if (installing || toolsBusy() || transition) return;
  return projectTransition(async (owner) => {
    const current = () => transition === owner;
    if (active && !active.broken) {
      throw new Error('Stop Lean before uninstalling Elan.');
    }
    const envPathExtensions = [...serverPreferences.envPathExtensions];
    const report = await invoke('collect_setup_information', {
      id: project?.id ?? null,
      envPathExtensions,
    });
    if (!current()) return;
    if (report.summary.elanState === 'missing') {
      setStatus('Elan is not installed.');
      return;
    }
    if (report.summary.elanManagedExternally || !report.summary.elanHome) {
      throw new Error(
        'Elan is managed outside ELAN_HOME (for example, by Homebrew). Uninstall it using your package manager.',
      );
    }
    const targetHome = report.summary.elanHome;
    const decision = await confirmLakeAction(
      'Uninstall Elan',
      buildUninstallElanConfirmCopy(targetHome),
      'Uninstall Elan',
      'Cancel',
    );
    if (decision !== 'confirm' || !current()) return;

    const outcome = await withElanProgressDialog(
      'Uninstall Elan',
      `Uninstalling Elan from ${targetHome}`,
      ({ job, events }) =>
        invoke('uninstall_elan', {
          job,
          expectedElanHome: targetHome,
          envPathExtensions,
          events,
        }),
    );
    if (!current()) return;
    if (outcome.kind === 'cancelled') {
      const msg =
        outcome.message ??
        'Elan uninstallation was cancelled. Open Setup Guide to inspect its current state.';
      writeOutput(msg);
      setStatus(msg);
      return;
    }
    setMissingToolchain(undefined);
    writeOutput(`Uninstalled Elan from ${outcome.elanHome}.`);
    setStatus(`Uninstalled Elan from ${outcome.elanHome}.`);
  });
}

async function installLeanGuided() {
  if (installing || toolsBusy() || transition) return;
  return projectTransition(async (owner) => {
    const current = () => transition === owner;
    const envPathExtensions = [...serverPreferences.envPathExtensions];
    let skipClt = false;
    let updatedElanOnce = false;
    for (let stepCount = 0; stepCount < 5; stepCount++) {
      if (!current()) return;
      const report = await invoke('collect_setup_information', {
        id: project?.id ?? null,
        envPathExtensions,
      });
      if (!current()) return;
      const plan = planInstallLeanStep(report, { skipClt });
      if (plan.step === 'error') {
        throw new Error(plan.reason);
      }
      if (plan.step === 'clt') {
        const res = await runInstallAppleClt(owner, {
          allowSkip: true,
          report,
        });
        if (res === 'skip') {
          skipClt = true;
          continue;
        }
        if (res === 'already-installed') continue;
        return;
      }
      if (plan.step === 'install-elan') {
        const res = await runInstallElan(owner, envPathExtensions, report);
        if (res === 'cancel') return;
        continue;
      }
      if (plan.step === 'update-elan') {
        if (updatedElanOnce) {
          throw new Error(
            'Elan is still older than 4.0.0 after updating. Update Elan manually and retry.',
          );
        }
        const res = await runUpdateElan(owner, envPathExtensions, report);
        if (res === 'cancel') return;
        updatedElanOnce = true;
        continue;
      }
      if (plan.step === 'select-toolchain') {
        await selectDefaultToolchainWithOwner(owner, envPathExtensions);
        return;
      }
      const choice = await confirmLakeAction(
        'Install Lean',
        `Elan (${report.summary.elanVersion ?? 'installed'}) and Lean 4 are already installed.\n\nChoose a default Lean version now, or cancel to keep your current setup.`,
        'Select Default Lean Version…',
        'Cancel',
      );
      if (choice === 'confirm' && current()) {
        await selectDefaultToolchainWithOwner(owner, envPathExtensions);
      } else if (current()) {
        setStatus('Lean 4 is already installed.');
      }
      return;
    }
  });
}

const loogleDialog = (() => {
  const dialog = element('loogle-dialog');
  const form = element('loogle-form');
  const queryInput = element('loogle-query');
  const searchButton = element('loogle-search-button');
  const cancelButton = element('loogle-cancel-button');
  const unicodeHint = element('loogle-unicode-hint');
  const historyBar = element('loogle-history');
  const suggestionsBar = element('loogle-suggestions');
  const statusEl = element('loogle-status');
  const errorEl = element('loogle-error');
  const resultsEl = element('loogle-results');
  const closeButton = element('loogle-close');

  let loogleJobId = 0;
  let activeJob = null;
  let lastQuery = '';
  let history = [];
  let insertTarget;

  const showError = (text = '') => {
    errorEl.textContent = text;
    errorEl.hidden = !text;
  };
  const setDialogStatus = (text = '') => {
    statusEl.textContent = text;
  };
  const setSearching = (job) => {
    activeJob = job;
    const busy = job !== null;
    searchButton.disabled = busy;
    cancelButton.hidden = !busy;
    cancelButton.disabled = !busy;
  };

  function updateUnicodeHint() {
    if (
      !unicodePreferences.enabled ||
      queryInput.selectionStart !== queryInput.selectionEnd
    ) {
      unicodeHint.textContent = '';
      unicodeHint.hidden = true;
      return;
    }
    const hint = previewLoogleAbbreviation(
      queryInput.value,
      queryInput.selectionStart ?? 0,
      unicodePreferences.leader,
      unicodeInput.abbreviations(),
    );
    unicodeHint.textContent = hint;
    unicodeHint.hidden = !hint;
  }

  function renderHistory() {
    historyBar.replaceChildren();
    if (!history.length) {
      historyBar.hidden = true;
      return;
    }
    historyBar.hidden = false;
    const label = document.createElement('span');
    label.textContent = 'Recent:';
    historyBar.append(label);
    for (const item of history) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = item;
      btn.addEventListener('click', () => {
        queryInput.value = item;
        updateUnicodeHint();
        void runSearch(item);
      });
      historyBar.append(btn);
    }
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.textContent = 'Clear History';
    clearBtn.addEventListener('click', () => {
      history = [];
      renderHistory();
    });
    historyBar.append(clearBtn);
  }

  function renderSuggestions(suggestions) {
    suggestionsBar.replaceChildren();
    if (!suggestions?.length) {
      suggestionsBar.hidden = true;
      return;
    }
    suggestionsBar.hidden = false;
    const label = document.createElement('span');
    label.textContent = 'Did you mean:';
    suggestionsBar.append(label);
    for (const item of suggestions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = item;
      btn.addEventListener('click', () => {
        queryInput.value = item;
        updateUnicodeHint();
        void runSearch(item);
      });
      suggestionsBar.append(btn);
    }
  }

  function insertIntoTarget(name) {
    if (!insertTarget?.current()) {
      showError('The target Lean editor changed; copy the name instead.');
      return;
    }
    const { model: targetModel, selections } = insertTarget;
    const ranges = selections
      .map((range, index) => ({
        index,
        start: targetModel.getOffsetAt({
          lineNumber: range.startLineNumber,
          column: range.startColumn,
        }),
        end: targetModel.getOffsetAt({
          lineNumber: range.endLineNumber,
          column: range.endColumn,
        }),
      }))
      .sort((a, b) => a.start - b.start);
    const carets = Array(ranges.length);
    let delta = 0;
    for (const { index, start, end } of ranges) {
      carets[index] = start + delta + name.length;
      delta += name.length - (end - start);
    }
    const applied = unicodeInput.withoutTracking(() => {
      editor.pushUndoStop();
      const ok = editor.executeEdits(
        'iron-lean.loogle',
        selections.map((range) => ({ range, text: name })),
        () =>
          carets.map((offset) => {
            const { lineNumber, column } = targetModel.getPositionAt(offset);
            return {
              selectionStartLineNumber: lineNumber,
              selectionStartColumn: column,
              positionLineNumber: lineNumber,
              positionColumn: column,
              startLineNumber: lineNumber,
              startColumn: column,
              endLineNumber: lineNumber,
              endColumn: column,
            };
          }),
      );
      if (ok) editor.pushUndoStop();
      return ok;
    });
    if (!applied) {
      showError('Could not insert the declaration name into the editor.');
      return;
    }
    setStatus(`Inserted ${name}`);
    dialog.close('inserted');
  }

  function renderResults(result) {
    resultsEl.replaceChildren();
    renderSuggestions(result.suggestions);
    if (result.error) {
      showError(result.error);
      setDialogStatus('');
      return;
    }
    showError();
    if (!result.hits.length) {
      setDialogStatus(result.header || 'No results found.');
      return;
    }
    const headerParts = [];
    if (result.header) headerParts.push(result.header);
    else if (typeof result.count === 'number')
      headerParts.push(`Found ${result.count} declaration(s).`);
    if (result.truncatedHits) {
      headerParts.push(`Showing first ${result.hits.length} results.`);
    }
    setDialogStatus(headerParts.join('\n'));

    const canInsert = Boolean(insertTarget?.current());
    for (const hit of result.hits) {
      const li = document.createElement('li');
      li.className = 'loogle-hit';

      const head = document.createElement('div');
      head.className = 'loogle-hit-head';
      const nameEl = document.createElement('strong');
      nameEl.textContent = hit.name;
      const modEl = document.createElement('span');
      modEl.className = 'loogle-hit-module';
      modEl.textContent = hit.module;
      head.append(nameEl, modEl);

      const typeEl = document.createElement('pre');
      typeEl.className = 'loogle-hit-type';
      typeEl.textContent = hit.type;

      li.append(head, typeEl);
      if (hit.doc) {
        const docEl = document.createElement('p');
        docEl.className = 'loogle-hit-doc';
        docEl.textContent = hit.doc;
        li.append(docEl);
      }

      const actions = document.createElement('div');
      actions.className = 'loogle-hit-actions';

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.textContent = 'Copy Name';
      copyBtn.addEventListener('click', async () => {
        showError();
        try {
          await copyToClipboard(hit.name);
          if (dialog.open && activeJob === null) {
            setDialogStatus(`Copied ${hit.name}.`);
          }
        } catch (error) {
          if (dialog.open && activeJob === null) {
            showError(error instanceof Error ? error.message : String(error));
          }
        }
      });

      const insertBtn = document.createElement('button');
      insertBtn.type = 'button';
      insertBtn.textContent = 'Insert Name';
      insertBtn.disabled = !canInsert;
      insertBtn.addEventListener('click', () => {
        insertIntoTarget(hit.name);
      });

      const docsBtn = document.createElement('button');
      docsBtn.type = 'button';
      docsBtn.textContent = 'Docs';
      docsBtn.addEventListener('click', async () => {
        showError();
        try {
          await invoke('open_loogle_doc', {
            module: hit.module,
            name: hit.name,
          });
          if (dialog.open && activeJob === null) {
            setDialogStatus(`Opened docs for ${hit.name}.`);
          }
        } catch (error) {
          if (dialog.open && activeJob === null) {
            showError(error instanceof Error ? error.message : String(error));
          }
        }
      });

      actions.append(copyBtn, insertBtn, docsBtn);
      li.append(actions);
      resultsEl.append(li);
    }
  }

  function clearResultsView() {
    resultsEl.replaceChildren();
    renderSuggestions([]);
    showError();
    setDialogStatus('');
  }

  async function runSearch(rawQuery) {
    const query = rawQuery.trim();
    if (!query) {
      showError('Enter a Loogle query to search.');
      return;
    }
    if (utf8ByteLength(query) > MAX_LOOGLE_QUERY_BYTES) {
      showError('Loogle query exceeds the 512-byte limit.');
      return;
    }
    if (activeJob !== null) {
      void invoke('cancel_loogle_search', { job: activeJob }).catch(() => {});
    }
    const job = ++loogleJobId;
    lastQuery = query;
    history = pushLoogleHistory(history, query);
    renderHistory();
    renderSuggestions([]);
    showError();
    setDialogStatus('Searching Loogle…');
    setSearching(job);
    try {
      const outcome = await invoke('search_loogle', { job, query });
      if (job !== loogleJobId || !dialog.open) return;
      setSearching(null);
      if (outcome.kind === 'cancelled') {
        setDialogStatus('Search cancelled.');
        return;
      }
      renderResults(outcome.result);
    } catch (error) {
      if (job !== loogleJobId || !dialog.open) return;
      setSearching(null);
      showError(error instanceof Error ? error.message : String(error));
      setDialogStatus('');
    }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void runSearch(queryInput.value);
  });
  queryInput.addEventListener('input', updateUnicodeHint);
  queryInput.addEventListener('click', updateUnicodeHint);
  queryInput.addEventListener('keyup', updateUnicodeHint);
  queryInput.addEventListener('keydown', (event) => {
    if (
      event.isComposing ||
      !unicodePreferences.enabled ||
      queryInput.selectionStart !== queryInput.selectionEnd
    ) {
      return;
    }
    if (event.key === 'Tab' || event.key === ' ') {
      const converted = convertLoogleAbbreviation(
        queryInput.value,
        queryInput.selectionStart ?? 0,
        unicodePreferences.leader,
        unicodeInput.abbreviations(),
        event.key === ' ',
      );
      if (converted.matched) {
        event.preventDefault();
        queryInput.value = converted.nextValue;
        queryInput.setSelectionRange(converted.nextCaret, converted.nextCaret);
        updateUnicodeHint();
      }
    }
  });
  cancelButton.addEventListener('click', () => {
    if (activeJob === null) return;
    const job = activeJob;
    loogleJobId++;
    setSearching(null);
    setDialogStatus('Search cancelled.');
    void invoke('cancel_loogle_search', { job }).catch(() => {});
  });
  closeButton.addEventListener('click', () => {
    dialog.close('cancel');
  });
  dialog.addEventListener('close', () => {
    if (activeJob !== null) {
      const job = activeJob;
      loogleJobId++;
      setSearching(null);
      setDialogStatus('Search cancelled.');
      void invoke('cancel_loogle_search', { job }).catch(() => {});
    }
  });

  return {
    async open() {
      if (installing || toolsBusy() || transition) return;
      return projectTransition(async (owner) => {
        insertTarget = captureSymbolTarget();
        const selectionText =
          selected && model && editor.getSelection()
            ? model.getValueInRange(editor.getSelection())
            : '';
        const prefill = extractLooglePrefill(selectionText);
        if (prefill) {
          queryInput.value = prefill;
          if (prefill !== lastQuery) clearResultsView();
        } else if (!queryInput.value && lastQuery) {
          queryInput.value = lastQuery;
        }
        // Re-sync Insert Name disabled states for the current tab when retaining prior results.
        const canInsert = Boolean(insertTarget?.current());
        for (const btn of resultsEl.querySelectorAll('button')) {
          if (btn.textContent === 'Insert Name') btn.disabled = !canInsert;
        }
        renderHistory();
        updateUnicodeHint();
        const decision = await dialogDecision(
          dialog,
          () => {
            queryInput.focus();
            queryInput.select();
          },
          () => transition === owner,
        );
        insertTarget = undefined;
        if (decision === 'inserted' && transition === owner && model) {
          editor.focus();
        }
      });
    },
  };
})();

function permitsWorkbench(owner = false) {
  return !transition || transition === owner;
}
const workbenchCommand = (run, when = () => true) => ({ run, when });
const hasProject = () => Boolean(project);
const hasLakeProject = () => Boolean(project && !project.standaloneFile);
const hasTab = () => Boolean(selected);
const hasFindQuery = ({ find }) =>
  selected && find?.isRevealed && find.searchString;
const canStart = () => project && !toolsBusy() && canRequestLean();
const serverReady = () => active?.ready && !active.broken;
const nativeClose = new Set([
  'file-close-editor',
  'file-close-window',
  'quit-iron-lean',
]);
const commands = {
  'app-settings': workbenchCommand(
    () =>
      editorSettings.open((dialog) =>
        projectTransition(() => dialogDecision(dialog)),
      ),
    () => !installing && !toolsBusy(),
  ),
  'file-open-project': workbenchCommand(
    () => openProject(),
    () => !installing,
  ),
  'file-new-lean-project': workbenchCommand(
    newLeanProject,
    () => !installing && !toolsBusy(),
  ),
  'file-download-lean-project': workbenchCommand(
    downloadLeanProject,
    () => !installing && !toolsBusy(),
  ),
  'file-open-lean-file': workbenchCommand(
    () => openLeanFile(),
    () => !installing,
  ),
  'project-select-toolchain': workbenchCommand(
    selectProjectToolchain,
    () => hasLakeProject() && !toolsBusy(),
  ),
  'project-build': workbenchCommand(
    () => runLakeWorkflow('build'),
    () => hasLakeProject() && !installing && !toolsBusy() && !stopFailure,
  ),
  'project-clean': workbenchCommand(
    () => runLakeWorkflow('clean'),
    () => hasLakeProject() && !installing && !toolsBusy() && !stopFailure,
  ),
  'project-update-dependency': workbenchCommand(
    runUpdateDependency,
    () => hasLakeProject() && !installing && !toolsBusy() && !stopFailure,
  ),
  'project-fetch-cache': workbenchCommand(
    () => runLakeWorkflow('fetch-project-cache'),
    () => hasLakeProject() && !installing && !toolsBusy() && !stopFailure,
  ),
  'project-fetch-file-cache': workbenchCommand(
    () => runLakeWorkflow('fetch-current-file-cache'),
    () =>
      hasLakeProject() &&
      !installing &&
      !toolsBusy() &&
      !stopFailure &&
      isEditableLeanSource(selected),
  ),
  'project-fetch-all-open-file-caches': workbenchCommand(
    () => runLakeWorkflow('fetch-all-open-file-caches'),
    () =>
      hasLakeProject() &&
      !installing &&
      !toolsBusy() &&
      !stopFailure &&
      documents.all().some(isEditableLeanSource),
  ),
  'project-fetch-open-file-caches': workbenchCommand(
    () => runLakeWorkflow('fetch-open-file-caches'),
    () =>
      hasLakeProject() &&
      !installing &&
      !toolsBusy() &&
      !stopFailure &&
      documents.all().some(isEditableLeanSource),
  ),
  'file-save': workbenchCommand(
    () => saveTab(selected),
    () => selected && !selected.readOnly && documents.canSave(selected),
  ),
  'file-save-all': workbenchCommand(
    () => saveAll(),
    () => documents.all().some((tab) => !tab.readOnly && documents.dirty(tab)),
  ),
  'file-close-editor': workbenchCommand(() => closeTab(selected), hasTab),
  'file-close-window': workbenchCommand(undefined, () => !installing),
  'quit-iron-lean': workbenchCommand(undefined, () => !installing),
  'edit-find': workbenchCommand(() => editorAction('actions.find'), hasTab),
  'edit-find-files': workbenchCommand(showProjectSearch, hasLakeProject),
  'edit-find-next': workbenchCommand(
    () => editorAction('editor.action.nextMatchFindAction'),
    hasFindQuery,
  ),
  'edit-find-previous': workbenchCommand(
    () => editorAction('editor.action.previousMatchFindAction'),
    hasFindQuery,
  ),
  ...Object.fromEntries(
    Object.entries(sourceJumps).map(([id, [capability, action]]) => [
      id,
      workbenchCommand(
        () => sourceJump(capability, action),
        ({ synchronized }) => synchronized && active.capabilities?.[capability],
      ),
    ]),
  ),
  ...Object.fromEntries(
    Object.entries(indexedNavigation).map(([id, kind]) => [
      id,
      workbenchCommand(
        () => startIndexedNavigation(kind),
        ({ source }) => source && supportsNavigation(active, kind),
      ),
    ]),
  ),
  'go-copy-module-name': workbenchCommand(
    copyModuleName,
    ({ source }) => source && hasModuleHierarchy(active.capabilities),
  ),
  'go-document-symbol': workbenchCommand(
    openDocumentSymbols,
    ({ synchronized }) =>
      synchronized && active.capabilities?.documentSymbolProvider,
  ),
  'go-workspace-symbol': workbenchCommand(openWorkspaceSymbols, ({ owner }) =>
    canOpenWorkspaceSymbols(owner),
  ),
  'go-file': workbenchCommand(openQuickFile, hasProject),
  'view-lean-output': workbenchCommand(
    () => toggleBottomPanel('output'),
    () => hasProject() || hasOutput,
  ),
  'view-problems': workbenchCommand(
    () => toggleBottomPanel('problems'),
    hasProject,
  ),
  'view-project-terminal': workbenchCommand(
    openProjectTerminal,
    () => hasLakeProject() && !installing,
  ),
  'close-project-terminal': workbenchCommand(
    closeProjectTerminal,
    () => hasLakeProject() && !installing && terminal.hasSession(),
  ),
  'view-lean-infoview': workbenchCommand(
    toggleLeanInfoView,
    () => !infoview.pending,
  ),
  'view-detach-infoview': workbenchCommand(
    toggleDetachedInfoView,
    () => !infoview.pending,
  ),
  'view-command-palette': workbenchCommand(openCommandPalette),
  'lean-start': workbenchCommand(
    requestLean,
    () => canStart() && !serverReady(),
  ),
  'lean-restart': workbenchCommand(
    requestLean,
    () => canStart() && serverReady(),
  ),
  'lean-stop': workbenchCommand(stopLean, ({ owner }) => canStopLean(owner)),
  'lean-restart-file': workbenchCommand(
    () => restartLeanFile(selected?.uri),
    ({ owner }) => canRestartLeanFile(selected?.uri, owner),
  ),
  'lean-show-setup-error': workbenchCommand(showSetupError, ({ owner }) =>
    canShowSetupError(owner),
  ),
  ...Object.fromEntries(
    [
      ['lean-show-goal', 'showGoal'],
      ['lean-toggle-all-messages', 'toggleAllMessages'],
      ['lean-toggle-expected-type', 'toggleExpectedType'],
      ['lean-toggle-live-updates', 'togglePaused'],
      ['lean-toggle-pin', 'togglePin'],
    ].map(([id, kind]) => [
      id,
      workbenchCommand(
        () => infoViewDisplay(kind),
        ({ owner }) => canUseInfoViewDisplay(kind, owner),
      ),
    ]),
  ),
  'lean-copy-proof-comment': workbenchCommand(
    copyProofComment,
    ({ synchronized }) =>
      synchronized && !infoview.pending && active.goals?.length,
  ),
  'lean-convert-abbreviation': workbenchCommand(
    () => unicodeInput.convert(),
    () => selected && unicodeInput.canConvert(),
  ),
  'lean-find-symbol': workbenchCommand(() => openSymbolPicker('find')),
  'lean-insert-symbol': workbenchCommand(
    () => openSymbolPicker('insert'),
    () => isEditableLeanSource(selected),
  ),
  'lean-copy-symbol': workbenchCommand(() => openSymbolPicker('copy')),
  'lean-loogle-search': workbenchCommand(
    () => loogleDialog.open(),
    () => !installing && !toolsBusy(),
  ),
  'setup-select-default-toolchain': workbenchCommand(
    selectDefaultToolchain,
    () => !installing && !toolsBusy(),
  ),
  'setup-update-release-channel': workbenchCommand(
    updateReleaseChannel,
    () => !installing && !toolsBusy(),
  ),
  'setup-uninstall-toolchains': workbenchCommand(
    uninstallLeanVersions,
    () => !installing && !toolsBusy(),
  ),
  'setup-install-lean': workbenchCommand(
    installLeanGuided,
    () => !installing && !toolsBusy(),
  ),
  'setup-install-deps': workbenchCommand(
    installAppleClt,
    () => !installing && !toolsBusy(),
  ),
  'setup-install-elan': workbenchCommand(
    installElan,
    () => !installing && !toolsBusy(),
  ),
  'setup-update-elan': workbenchCommand(
    updateElan,
    () => !installing && !toolsBusy(),
  ),
  'setup-uninstall-elan': workbenchCommand(
    uninstallElan,
    () => !installing && !toolsBusy(),
  ),
  'docs-show-setup-guide': workbenchCommand(
    () => setupHelpDialog.open('guide'),
    () => !installing && !toolsBusy(),
  ),
  'troubleshooting-show-guide': workbenchCommand(
    () => setupHelpDialog.open('troubleshooting'),
    () => !installing && !toolsBusy(),
  ),
  'troubleshooting-show-setup-information': workbenchCommand(
    () => setupHelpDialog.open('info'),
    () => !installing && !toolsBusy(),
  ),
  'troubleshooting-show-output': workbenchCommand(
    showLeanOutput,
    () => hasProject() || hasOutput,
  ),
  'docs-show-manual': workbenchCommand(
    () => openHelpResource('extensionManual'),
    () => !installing,
  ),
  'docs-show-resources': workbenchCommand(
    () => setupHelpDialog.open('resources'),
    () => !installing && !toolsBusy(),
  ),
  'docs-show-abbreviations': workbenchCommand(
    () => openSymbolPicker('find'),
    () => !installing && !toolsBusy(),
  ),
  'editor-rename': workbenchCommand(
    () => editorAction('editor.action.rename'),
    ({ source }) =>
      source && active.capabilities?.renameProvider?.prepareProvider,
  ),
};

function commandContext(owner = false) {
  const allowed = permitsWorkbench(owner);
  const source = allowed && captureNavigationOrigin(model, false, owner);
  return {
    owner,
    allowed,
    source,
    synchronized: source && synchronizedLeanDocument(source.run, selected),
    find: FindController.get(editor)?.getState(),
  };
}

function commandEnabled(id, context = commandContext()) {
  return (
    context.allowed &&
    Object.hasOwn(commands, id) &&
    Boolean(commands[id].when(context))
  );
}

function dispatchWorkbenchCommand(id, viaNative = false) {
  if (!menuReady || !commandEnabled(id)) return;
  const command = commands[id];
  if (!viaNative && nativeClose.has(id))
    return runAction(() => invoke('request_workbench_close', { action: id }));
  if (command.run) return runAction(command.run);
}

async function openCommandPalette() {
  let chosen;
  await projectTransition((owner) =>
    workbenchPicker.open({
      title: 'Command Palette',
      placeholder: 'Type a command',
      empty: 'No matching commands.',
      acceptLabel: 'Run',
      current: () => transition === owner,
      lookup(query) {
        const context = commandContext(owner);
        const needle = query.toLowerCase();
        return Object.entries(commandCatalog)
          .filter(
            ([id, { title }]) =>
              id !== 'view-command-palette' &&
              (!['view-project-terminal', 'close-project-terminal'].includes(
                id,
              ) ||
                hasLakeProject()) &&
              (title.toLowerCase().includes(needle) || id.includes(needle)),
          )
          .sort((a, b) => a[1].title.localeCompare(b[1].title))
          .map(([id, { title, shortcut }]) => {
            const enabled = commandEnabled(id, context);
            const detail = [
              shortcut,
              customShortcuts[id]?.join(' '),
              !enabled && 'Unavailable',
            ]
              .filter(Boolean)
              .join(' · ');
            return { id, label: title, detail, enabled };
          });
      },
      accept(item, current, commit) {
        if (!current() || !commandEnabled(item.id, commandContext(owner)))
          return false;
        chosen = item.id;
        commit();
        return true;
      },
    }),
  );
  if (chosen) return dispatchWorkbenchCommand(chosen);
}

async function loadCommandCatalog() {
  commandCatalog = await invoke('workbench_commands');
  commandCatalog['editor-rename'] = { title: 'Rename Symbol…', shortcut: 'F2' };
  commandCatalog['lean-convert-abbreviation'].shortcut = 'Tab';
  for (const id of ['lean-insert-symbol', 'lean-copy-symbol'])
    commandCatalog[id].shortcut = 'Alt+Cmd+\\';
  await editorSettings.load();
}

void Promise.all([
  appWindow.listen('file-command', ({ payload }) => {
    void dispatchWorkbenchCommand(payload, true);
  }),
  appWindow.listen(
    'infoview-from-detached',
    ({ payload: { epoch, packet } }) => {
      if (
        import.meta.env.VITE_IRON_LEAN_E2E === '1' &&
        packet.kind === 'ready' &&
        window.ironLeanTest.dropInfoviewReady
      )
        return;
      infoview.receive(epoch, packet);
    },
  ),
  appWindow.listen('infoview-window-closed', ({ payload }) =>
    infoview.closed(payload),
  ),
  appWindow.listen('workbench-close-requested', () => {
    void handleWorkbenchClose();
  }),
  loadCommandCatalog(),
])
  .then(() => {
    menuReady = true;
    updateControls();
  })
  .catch(displayOperationError);
element('welcome-open').addEventListener(
  'click',
  () => void dispatchWorkbenchCommand('file-open-project'),
);
action('explorer-actions-button', () => explorerActions());
for (const event of ['contextmenu', 'keydown']) {
  element('files').addEventListener(event, (event) => {
    if (
      event.type === 'keydown' &&
      (event.key !== 'F10' || !event.shiftKey || event.isComposing)
    )
      return;
    if (transition || !project) return;
    const target = event.target.closest('[data-file], summary[data-folder]');
    event.preventDefault();
    target?.focus();
    void runAction(() => explorerActions(target));
  });
}
element('dismiss-operation-error').addEventListener(
  'click',
  dismissOperationError,
);
window.addEventListener('resize', updateNotificationScrollTarget);
window.addEventListener('resize', updateWorkspaceEditOverflow);
window.addEventListener(
  'keydown',
  (event) => {
    if (
      !menuReady ||
      transition ||
      event.isComposing ||
      event.code !== 'Backslash' ||
      !event.metaKey ||
      !event.altKey ||
      event.shiftKey ||
      event.ctrlKey
    )
      return;
    event.preventDefault();
    void dispatchWorkbenchCommand(
      editor.hasTextFocus() && isEditableLeanSource(selected)
        ? 'lean-insert-symbol'
        : 'lean-copy-symbol',
    );
  },
  { capture: true },
);
element('problems-button').addEventListener(
  'click',
  () => void dispatchWorkbenchCommand('view-problems'),
);
element('output-button').addEventListener(
  'click',
  () => void dispatchWorkbenchCommand('view-lean-output'),
);
element('terminal-button').addEventListener(
  'click',
  () => void dispatchWorkbenchCommand('view-project-terminal'),
);
element('terminal-close').addEventListener(
  'click',
  () => void dispatchWorkbenchCommand('close-project-terminal'),
);
FindController.get(editor)?.getState().onFindReplaceStateChange(updateControls);

appearance.addEventListener('change', () => {
  terminal.setAppearance(appearance.matches);
  syncDetachedPresentation();
});

async function handleWorkbenchClose() {
  if (installing) return;
  await runAction(() =>
    projectTransition(async () => {
      if (!(await resolveUnsaved(documents.all()))) return;
      if (terminal.active || terminal.unconfirmed || terminal.retiring) {
        const decision = await confirmLakeAction(
          'Close Project Terminal',
          'Close the active project terminal and quit Iron Lean?',
          'Close Terminal',
          'Cancel',
        );
        if (decision !== 'confirm') return;
      }
      const previous = project?.id ?? null;
      const expectedTerminal = terminal.trackedId();
      const lease = await invoke('begin_close_cutover', {
        previous,
        expectedTerminal,
      });
      try {
        editor.updateOptions({ readOnly: true });
        if (expectedTerminal !== null) {
          await terminal.stop(true);
        }
        await stop().catch(displayOperationError);
        await infoview.attach(false, { focus: false });
        await invoke('finalize_workbench_close', { lease });
      } catch (error) {
        await invoke('release_workspace_cutover', { lease }).catch(
          () => undefined,
        );
        throw error;
      }
    }),
  );
}
