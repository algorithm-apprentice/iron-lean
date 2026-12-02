import { Emitter } from 'monaco-editor/base/common/event.js';
import { ILanguageFeaturesService } from 'monaco-editor/editor/common/services/languageFeatures.js';
import * as monaco from 'monaco-editor/editor/editor.api.js';
import { StandaloneServices } from 'monaco-editor/editor/standalone/browser/standaloneServices.js';
import 'monaco-editor/editor/contrib/codeAction/browser/codeActionContributions.js';
import 'monaco-editor/editor/contrib/folding/browser/folding.js';
import 'monaco-editor/editor/contrib/gotoSymbol/browser/goToCommands.js';
import 'monaco-editor/editor/contrib/gotoSymbol/browser/link/goToDefinitionAtPosition.js';
import 'monaco-editor/editor/contrib/hover/browser/hoverContribution.js';
import 'monaco-editor/editor/contrib/snippet/browser/snippetController2.js';
import 'monaco-editor/editor/contrib/stickyScroll/browser/stickyScrollContribution.js';
import { StickyScrollController } from 'monaco-editor/editor/contrib/stickyScroll/browser/stickyScrollController.js';
import 'monaco-editor/editor/contrib/suggest/browser/suggestController.js';
import 'monaco-editor/editor/contrib/parameterHints/browser/parameterHints.js';
import { InlayHintsController } from 'monaco-editor/editor/contrib/inlayHints/browser/inlayHintsController.js';
import 'monaco-editor/editor/contrib/inlayHints/browser/inlayHintsContribution.js';
import { WordHighlighterContribution } from 'monaco-editor/editor/contrib/wordHighlighter/browser/wordHighlighter.js';
import { awaitWithCancellation } from './connection.mjs';
import {
  documentHighlights,
  foldingRanges,
  hintRefresh,
  inlayHints,
  signatureContext,
  signatureHelp,
} from './editor-annotations.mjs';
import {
  completionList,
  definitionTargets,
  editorRange,
  hoverContents,
} from './editor-protocol.mjs';
import { bindLeanRename } from './lean-rename.mjs';
import { documentSymbols } from './lean-symbols.mjs';
import { toLspPosition } from './proof-state.mjs';
import { diagnosticsInRange } from './workspace-edit.mjs';

export const leanCodeActionCapabilities = {
  codeActionLiteralSupport: {
    codeActionKind: {
      valueSet: ['quickfix', 'refactor', 'source', 'source.organizeImports'],
    },
  },
  disabledSupport: true,
  isPreferredSupport: true,
  dataSupport: true,
  resolveSupport: { properties: ['edit'] },
};

export const leanSignatureCapabilities = {
  contextSupport: true,
  signatureInformation: {
    parameterInformation: { labelOffsetSupport: true },
    activeParameterSupport: true,
  },
};

export function hasCodeActionProvider(model) {
  return StandaloneServices.get(
    ILanguageFeaturesService,
  ).codeActionProvider.has(model);
}

export function bindLanguageSupport(editor, host) {
  let providers = [];
  let navigation;
  let navigationSequence = 0;
  let refreshHints;
  let foldingCompleted;
  let highlighting = false;
  let folding = false;
  let symbols = false;
  const configureRename = bindLeanRename(editor, host);
  const inlayController = InlayHintsController.get(editor);
  // Monaco's fast-restore cache keys only by URI and model version.
  // An unchanged model can outlive the Lean session that produced its hints.
  inlayController._inlayHintsCache = {
    get: () => undefined,
    set() {},
  };

  async function ask(
    lease,
    method,
    params,
    token,
    { timeout = 10_000, onTimeout } = {},
  ) {
    if (!lease || token.isCancellationRequested) return undefined;
    const cancellation = new AbortController();
    const subscription = token.onCancellationRequested(() =>
      cancellation.abort(),
    );
    try {
      const signal = lease.synchronized
        ? AbortSignal.any([cancellation.signal, AbortSignal.timeout(timeout)])
        : cancellation.signal;
      if (lease.synchronized) {
        await awaitWithCancellation(lease.pending, signal);
        if (!lease.current() || !lease.synchronized()) return undefined;
      }
      const result = await host.request(
        lease,
        method,
        {
          textDocument: { uri: lease.uri },
          ...params,
        },
        signal,
      );
      return !token.isCancellationRequested && lease.current()
        ? result
        : undefined;
    } catch (error) {
      if (
        !token.isCancellationRequested &&
        lease.current() &&
        error?.code !== -32801
      ) {
        if (error?.name === 'TimeoutError' && onTimeout) onTimeout();
        else host.failed(error);
      }
      return undefined;
    } finally {
      subscription.dispose();
    }
  }

  async function loadDocumentSymbols(model, token) {
    const lease = host.captureForDocument(model);
    const reply = await ask(lease, 'textDocument/documentSymbol', {}, token, {
      onTimeout() {},
    });
    if (
      reply === undefined ||
      !lease?.current() ||
      token.isCancellationRequested
    )
      return undefined;
    return documentSymbols(reply, model);
  }

  const applyAction = 'ironLean.applyCodeAction';
  monaco.editor.registerCommand(applyAction, (_services, lease, action) =>
    host.run(async () => {
      if (!lease.current())
        throw new Error('The Lean action is no longer current.');
      if (action.command != null)
        throw new Error(
          'Iron Lean does not run server commands from code actions.',
        );
      const current = action.edit
        ? action
        : await host.request(
            lease,
            'codeAction/resolve',
            action,
            AbortSignal.timeout(10_000),
          );
      if (!lease.current())
        throw new Error('The Lean action is no longer current.');
      if (current?.command != null)
        throw new Error(
          'Iron Lean does not run server commands from code actions.',
        );
      if (!current?.edit || current.disabled) {
        throw new Error('Lean did not return an applicable text edit.');
      }
      await host.applyEdit(lease, current.edit);
    }),
  );

  function retireNavigation() {
    const previous = navigation;
    navigation = undefined;
    // Monaco 0.57's stock actions use mutable tokens. An obsolete empty
    // reply with a live token would show a message and reveal its old caret.
    previous?.token?.cancel?.();
  }

  function beginNavigation(token, exact) {
    retireNavigation();
    const attempt = { id: ++navigationSequence, targets: [], token, exact };
    navigation = attempt;
    return attempt;
  }

  function locationProvider(kind, exact = false) {
    return async (model, position, token) => {
      const source = host.captureNavigation(model);
      if (!source || (exact && !editor.getPosition()?.equals(position)))
        return [];
      const attempt = beginNavigation(token, exact);
      const lease = {
        ...source,
        current: () =>
          navigation === attempt &&
          !token.isCancellationRequested &&
          source.current(),
      };
      attempt.lease = lease;
      const reply = await ask(
        lease,
        `textDocument/${kind}`,
        { position: toLspPosition(position) },
        token,
      );
      if (!lease.current()) {
        token.cancel?.();
        return [];
      }
      const targets = definitionTargets(reply);
      // One result takes Monaco's direct-open path without arming F12 cycling.
      if (exact) targets.splice(1);
      attempt.targets = targets.map((target) => ({
        ...target,
        resource: exact
          ? monaco.Uri.from({
              scheme: 'iron-lean-jump',
              path: `/${attempt.id}`,
            })
          : monaco.Uri.parse(target.uri),
      }));
      return attempt.targets.map(
        ({ resource: uri, range, selectionRange, originSelectionRange }) => ({
          uri,
          range,
          targetSelectionRange: selectionRange,
          originSelectionRange,
        }),
      );
    };
  }

  monaco.editor.registerEditorOpener({
    async openCodeEditor(source, resource, selection) {
      if (source !== editor || !navigation?.lease?.current()) return false;
      const { lease, targets, exact } = navigation;
      const start =
        selection &&
        ('startLineNumber' in selection
          ? [selection.startLineNumber, selection.startColumn]
          : [selection.lineNumber, selection.column]);
      const target = targets.find(
        ({ resource: candidate, selectionRange }) =>
          candidate.toString() === resource.toString() &&
          (start
            ? selectionRange.startLineNumber === start[0] &&
              selectionRange.startColumn === start[1]
            : !exact),
      );
      if (!target) return false;
      return host.reveal(lease, target.uri, target.selectionRange, { exact });
    },
  });

  function refreshStickyScroll() {
    if (!editor.getOption(monaco.editor.EditorOptions.stickyScroll.id).enabled)
      return;
    // Monaco 0.57 can retain the old candidate model on folding-provider
    // removal and does not request a fresh model on provider registration.
    const candidates =
      StickyScrollController.get(editor)?._stickyLineCandidateProvider;
    if (!candidates) return;
    candidates.updateStickyModelProvider();
    void candidates.update();
  }

  function setCapabilities(capabilities = {}) {
    const retiringFolding = folding && !capabilities.foldingRangeProvider;
    const refreshOutline =
      symbols || Boolean(capabilities.documentSymbolProvider);
    symbols = Boolean(capabilities.documentSymbolProvider);
    folding = Boolean(capabilities.foldingRangeProvider);
    const highlighter =
      WordHighlighterContribution.get(editor)?.wordHighlighter;
    if (highlighting || capabilities.documentHighlightProvider)
      highlighter?.stop();
    for (const provider of providers) provider.dispose();
    providers = [];
    retireNavigation();
    refreshHints = undefined;
    foldingCompleted = undefined;
    if (retiringFolding) refreshStickyScroll();
    highlighting = Boolean(capabilities.documentHighlightProvider);
    if (capabilities.foldingRangeProvider) {
      const { Comment, Imports, Region } = monaco.languages.FoldingRangeKind;
      const kinds = { comment: Comment, imports: Imports, region: Region };
      const changed = new Emitter();
      const retries = new WeakMap();
      let timer;
      let scheduled;
      let retired = false;
      const offerRetry = (model) => {
        const entry = retries.get(model);
        if (
          retired ||
          !entry?.written ||
          entry.retried ||
          scheduled === entry ||
          editor.getModel() !== model
        )
          return;
        const { lease } = entry;
        if (
          !lease.current() ||
          !lease.synchronized() ||
          lease.document.progressVersion !== lease.version ||
          lease.document.progress?.length !== 0
        )
          return;
        clearTimeout(timer);
        scheduled = entry;
        timer = setTimeout(() => {
          scheduled = undefined;
          if (
            !retired &&
            retries.get(model) === entry &&
            lease.current() &&
            editor.getModel() === model
          ) {
            entry.retried = true;
            changed.fire();
          }
        }, 300);
      };
      foldingCompleted = offerRetry;
      providers.push(
        monaco.languages.registerFoldingRangeProvider('lean4', {
          onDidChange: changed.event,
          async provideFoldingRanges(model, _context, token) {
            const lease = host.captureForDocument(model);
            const result = await ask(
              lease,
              'textDocument/foldingRange',
              {},
              token,
              {
                timeout: 2_000,
                onTimeout() {
                  if (retries.get(model)?.lease.version === lease.version) {
                    offerRetry(model);
                    return;
                  }
                  const entry = { lease, written: false, retried: false };
                  retries.set(model, entry);
                  void Promise.resolve(lease.pending).then(
                    () => {
                      entry.written = true;
                      offerRetry(model);
                    },
                    () => {},
                  );
                },
              },
            );
            if (!lease?.current() || token.isCancellationRequested)
              return undefined;
            const ranges = foldingRanges(result, model.getLineCount(), kinds);
            if (ranges !== undefined) retries.delete(model);
            return ranges;
          },
        }),
        changed,
        {
          dispose() {
            retired = true;
            clearTimeout(timer);
          },
        },
      );
    }
    if (highlighting) {
      providers.push(
        monaco.languages.registerDocumentHighlightProvider('lean4', {
          async provideDocumentHighlights(model, position, token) {
            const lease = host.captureForPosition(model);
            const result = await ask(
              lease,
              'textDocument/documentHighlight',
              { position: toLspPosition(position) },
              token,
            );
            if (!lease?.current() || token.isCancellationRequested) return [];
            return documentHighlights(result, model);
          },
        }),
      );
      highlighter?.restore(0);
    }
    if (capabilities.signatureHelpProvider) {
      const options = capabilities.signatureHelpProvider;
      providers.push(
        monaco.languages.registerSignatureHelpProvider('lean4', {
          signatureHelpTriggerCharacters: options.triggerCharacters,
          signatureHelpRetriggerCharacters: options.retriggerCharacters,
          async provideSignatureHelp(model, position, token, context) {
            const result = await ask(
              host.captureForPosition(model),
              'textDocument/signatureHelp',
              {
                position: toLspPosition(position),
                context: signatureContext(context),
              },
              token,
            );
            return signatureHelp(result);
          },
        }),
      );
    }
    if (capabilities.inlayHintProvider) {
      const refresh = hintRefresh();
      refreshHints = refresh.request;
      providers.push(
        monaco.languages.registerInlayHintsProvider('lean4', {
          onDidChangeInlayHints: refresh.event,
          async provideInlayHints(model, range, token) {
            const result = await ask(
              host.captureForDocument(model),
              'textDocument/inlayHint',
              {
                range: {
                  start: toLspPosition(range.getStartPosition()),
                  end: toLspPosition(range.getEndPosition()),
                },
              },
              token,
            );
            return inlayHints(result, model);
          },
        }),
      );
      // Discard the whole running Monaco batch, including sibling ranges that
      // already finished. Checking each reply alone cannot retire those hints.
      providers.push(
        editor.onDidChangeModelContent(() => inlayController._update()),
      );
    }
    const renameProvider = configureRename(capabilities.renameProvider);
    if (renameProvider) providers.push(renameProvider);
    const codeActions = capabilities.codeActionProvider;
    if (codeActions) {
      providers.push(
        monaco.languages.registerCodeActionProvider(
          'lean4',
          {
            async provideCodeActions(model, selection, context, token) {
              const lease = host.captureForEdit(model);
              if (!lease) return undefined;
              const range = {
                start: toLspPosition(selection.getStartPosition()),
                end: toLspPosition(selection.getEndPosition()),
              };
              const reply = await ask(
                lease,
                'textDocument/codeAction',
                {
                  range,
                  context: {
                    diagnostics: diagnosticsInRange(lease.diagnostics, range),
                    only: context.only ? [context.only] : undefined,
                    triggerKind: context.trigger,
                  },
                },
                token,
              );
              if (!Array.isArray(reply)) return undefined;
              const actions = reply.flatMap((action) => {
                if (
                  typeof action?.title !== 'string' ||
                  (action.command != null && !action.edit)
                )
                  return [];
                const disabled = action.disabled?.reason;
                if (
                  !disabled &&
                  !action.edit &&
                  !(codeActions.resolveProvider && action.data != null)
                )
                  return [];
                return [
                  {
                    title: action.title,
                    kind:
                      typeof action.kind === 'string' ? action.kind : undefined,
                    isPreferred: action.isPreferred === true,
                    disabled:
                      typeof disabled === 'string' ? disabled : undefined,
                    command: disabled
                      ? undefined
                      : {
                          id: applyAction,
                          title: action.title,
                          arguments: [lease, action],
                        },
                  },
                ];
              });
              return { actions, dispose() {} };
            },
          },
          { providedCodeActionKinds: codeActions.codeActionKinds },
        ),
      );
    }
    if (capabilities.completionProvider) {
      providers.push(
        monaco.languages.registerCompletionItemProvider('lean4', {
          triggerCharacters: capabilities.completionProvider.triggerCharacters,
          async provideCompletionItems(model, position, context, token) {
            const reply = await ask(
              host.capture(model),
              'textDocument/completion',
              {
                position: toLspPosition(position),
                context: {
                  triggerKind: context.triggerKind + 1,
                  triggerCharacter: context.triggerCharacter,
                },
              },
              token,
            );
            const word = model.getWordUntilPosition(position);
            const fallback = new monaco.Range(
              position.lineNumber,
              word.startColumn,
              position.lineNumber,
              word.endColumn,
            );
            return completionList(
              reply,
              fallback,
              monaco.languages.CompletionItemKind,
              monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            );
          },
        }),
      );
    }
    if (capabilities.hoverProvider) {
      providers.push(
        monaco.languages.registerHoverProvider('lean4', {
          async provideHover(model, position, token) {
            const reply = await ask(
              host.capture(model),
              'textDocument/hover',
              { position: toLspPosition(position) },
              token,
            );
            return (
              reply && {
                range: editorRange(reply.range),
                contents: hoverContents(reply.contents),
              }
            );
          },
        }),
      );
    }
    if (capabilities.definitionProvider) {
      providers.push(
        monaco.languages.registerDefinitionProvider('lean4', {
          provideDefinition: locationProvider('definition'),
        }),
      );
    }
    if (capabilities.declarationProvider) {
      providers.push(
        monaco.languages.registerDeclarationProvider('lean4', {
          provideDeclaration: locationProvider('declaration', true),
        }),
      );
    }
    if (capabilities.typeDefinitionProvider) {
      providers.push(
        monaco.languages.registerTypeDefinitionProvider('lean4', {
          provideTypeDefinition: locationProvider('typeDefinition', true),
        }),
      );
    }
    if (symbols) {
      providers.push(
        monaco.languages.registerDocumentSymbolProvider('lean4', {
          provideDocumentSymbols: loadDocumentSymbols,
        }),
      );
    }
    if (refreshOutline) refreshStickyScroll();
  }
  return {
    setCapabilities,
    loadDocumentSymbols,
    reserveNavigation() {
      const intent = beginNavigation();
      return () => navigation === intent;
    },
    refreshStickyScroll,
    refreshInlayHints: () => refreshHints?.(),
    resetFileAnnotations() {
      inlayController._update();
      WordHighlighterContribution.get(editor)?.wordHighlighter?.stop();
    },
    foldingProgressCompleted: (model) => foldingCompleted?.(model),
  };
}
