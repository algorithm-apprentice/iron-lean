import { WorkerBasedDiffProviderFactoryService } from 'monaco-editor/editor/browser/widget/diffEditor/diffProviderFactoryService.js';
import { DefaultLinesDiffComputer } from 'monaco-editor/editor/common/diff/defaultLinesDiffComputer/defaultLinesDiffComputer.js';
import * as monaco from 'monaco-editor/editor/editor.api.js';
import { StandaloneServices } from 'monaco-editor/editor/standalone/browser/standaloneServices.js';
import { IInstantiationService } from 'monaco-editor/platform/instantiation/common/instantiation.js';

const comparisonScheme = 'iron-lean-compare';
let sequence = 0;
let stockFactory;

// Adapted from Iron Go. These immutable snapshots do not need WKWebView's
// model synchronization to a worker. Other Monaco diff editors use the stock provider.
export const comparisonDiffFactory = {
  createDiffProvider(options) {
    stockFactory ??= StandaloneServices.get(
      IInstantiationService,
    ).createInstance(WorkerBasedDiffProviderFactoryService);
    const provider = stockFactory.createDiffProvider(options);
    const compute = provider.computeDiff.bind(provider);
    provider.computeDiff = async (before, after, settings, token) => {
      const { uri: a } = before;
      const { uri: b } = after;
      if (
        a.scheme !== comparisonScheme ||
        b.scheme !== comparisonScheme ||
        a.authority !== b.authority ||
        a.path !== '/original' ||
        b.path !== '/modified'
      )
        return compute(before, after, settings, token);
      if (
        token.isCancellationRequested ||
        before.isDisposed() ||
        after.isDisposed()
      )
        return { changes: [], moves: [], identical: false, quitEarly: true };
      const left = before.getLinesContent();
      const right = after.getLinesContent();
      const { changes, moves, hitTimeout } =
        new DefaultLinesDiffComputer().computeDiff(left, right, settings);
      return {
        changes,
        moves,
        quitEarly: hitTimeout,
        identical:
          !changes.length &&
          left.length === right.length &&
          left.every((line, i) => line === right[i]),
      };
    };
    return provider;
  },
};

export async function showFileComparison(dialog, decision, load, current) {
  const viewport = dialog.querySelector('#comparison-editor');
  const headings = dialog.querySelector('#comparison-paths');
  const message = dialog.querySelector('#comparison-message');
  const models = [];
  let diff;
  let finished = false;
  viewport.hidden = true;
  headings.hidden = true;
  message.hidden = false;
  message.textContent = 'Reading files…';
  const visible = () => !finished && dialog.open && current();
  try {
    await decision(
      dialog,
      () => {
        void load()
          .then((snapshots) => {
            if (!visible()) return;
            const authority = String(++sequence);
            headings.replaceChildren(
              ...snapshots.map(({ relative }) => {
                const label = document.createElement('span');
                label.textContent = relative;
                return label;
              }),
            );
            for (const [index, snapshot] of snapshots.entries()) {
              const path = index ? '/modified' : '/original';
              models.push(
                monaco.editor.createModel(
                  snapshot.text,
                  snapshot.language,
                  monaco.Uri.from({
                    scheme: comparisonScheme,
                    authority,
                    path,
                  }),
                ),
              );
            }
            headings.hidden = false;
            message.hidden = true;
            viewport.hidden = false;
            diff = monaco.editor.createDiffEditor(viewport, {
              automaticLayout: true,
              readOnly: true,
              originalEditable: false,
              domReadOnly: true,
              ignoreTrimWhitespace: false,
              maxComputationTime: 100,
              minimap: { enabled: false },
              scrollBeyondLastLine: false,
              originalAriaLabel: snapshots[0].relative,
              modifiedAriaLabel: snapshots[1].relative,
            });
            const reveal = diff.onDidUpdateDiff(() => {
              const changes = diff.getLineChanges();
              if (!changes || !visible()) return;
              reveal.dispose();
              if (changes.length)
                diff
                  .getModifiedEditor()
                  .revealLineInCenter(
                    Math.max(1, changes[0].modifiedStartLineNumber),
                  );
              diff.getOriginalEditor().render(true);
              diff.getModifiedEditor().render(true);
            });
            diff.setModel({ original: models[0], modified: models[1] });
          })
          .catch((error) => {
            if (visible()) {
              message.hidden = false;
              message.textContent = String(error);
            }
          });
      },
      current,
    );
  } finally {
    finished = true;
    diff?.dispose();
    for (const model of models) model.dispose();
    viewport.replaceChildren();
  }
}
