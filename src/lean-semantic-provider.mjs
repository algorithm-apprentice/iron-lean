import * as monaco from 'monaco-editor/editor/editor.api.js';
import 'monaco-editor/editor/contrib/semanticTokens/browser/documentSemanticTokens.js';
import {
  decodeLeanSemanticTokens,
  fullSemanticLegend,
  SemanticProgress,
  semanticLegend,
  semanticProgressReady,
} from './semantic-highlighting.mjs';

export function bindLeanSemanticProvider({ capture, request }) {
  let registration;
  let progress;
  const listeners = new Set();
  const refresh = () => {
    for (const listener of listeners) listener();
  };

  return {
    refresh,
    configure(provider) {
      registration?.dispose();
      registration = undefined;
      progress = undefined;
      const legend = fullSemanticLegend(provider);
      if (!legend) return;
      const scoped = new SemanticProgress();
      progress = scoped;
      registration = monaco.languages.registerDocumentSemanticTokensProvider(
        'lean4',
        {
          getLegend: () => semanticLegend,
          onDidChange(listener) {
            listeners.add(listener);
            return {
              dispose: () => {
                listeners.delete(listener);
              },
            };
          },
          async provideDocumentSemanticTokens(model, _lastResult, token) {
            const lease = capture(model);
            if (!lease || token.isCancellationRequested) return null;
            const currentProgress = scoped.capture(lease.document);
            const cancellation = new AbortController();
            const subscription = token.onCancellationRequested(() =>
              cancellation.abort(),
            );
            const current = () =>
              progress === scoped &&
              lease.current() &&
              currentProgress() &&
              !token.isCancellationRequested;
            try {
              const reply = await request(lease, cancellation.signal);
              if (!current()) return null;
              return {
                data:
                  decodeLeanSemanticTokens(reply?.data, legend, model) ??
                  new Uint32Array(),
              };
            } catch {
              return current() ? { data: new Uint32Array() } : null;
            } finally {
              subscription.dispose();
            }
          },
          releaseDocumentSemanticTokens() {},
        },
      );
    },
    complete(document, version) {
      if (
        semanticProgressReady(document, version) &&
        progress?.complete(document, version)
      )
        refresh();
    },
  };
}
