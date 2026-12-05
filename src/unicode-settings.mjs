import { defaultInfoviewConfig } from '@leanprover/infoview';
import { invoke } from '@tauri-apps/api/core';
import {
  DEFAULT_LOGGING_ALLOWED_METHODS,
  defaultEditorPreferences,
  defaultInfoviewHostPreferences,
  infoviewGearPreferences,
  parseEditorPreferences,
  validateDiagnosticsPreferences,
  validateInfoviewPreferences,
  validateProofPreferences,
  validateServerPreferences,
} from './editor-preferences.mjs';
import { validateUnicodePreferences } from './unicode-preferences.mjs';

function parseMultilineEntries(text) {
  return text
    .split('\n')
    .map((line) => line.replace(/\r$/, '').trim())
    .filter(Boolean);
}

export function bindEditorSettings(
  dialog,
  apply,
  report,
  applyInfoview,
  applyServer = () => {},
  serverStatus = () => ({}),
  shortcuts,
  applyDiagnostics = () => {},
) {
  let current = defaultEditorPreferences();
  let record = null;
  let unsupported;
  let saving = false;
  const field = (name) => dialog.querySelector(`#unicode-${name}`);
  const infoviewField = (name) => dialog.querySelector(`#infoview-${name}`);
  const serverField = (name) => dialog.querySelector(`#server-${name}`);
  const diagField = (name) => dialog.querySelector(`#diagnostics-${name}`);
  const form = dialog.querySelector('form');
  const applyButton = form.querySelector('button[value=apply]');
  const resetButton = form.querySelector('button[value=reset]');
  const cancelButton = form.querySelector('button[value=cancel]');
  diagField('reset-logging-methods')?.addEventListener('click', () => {
    const area = diagField('logging-allowed');
    if (area) area.value = DEFAULT_LOGGING_ALLOWED_METHODS.join('\n');
  });

  function refreshServerStatus() {
    const checkbox = serverField('auto-build-deps');
    const note = serverField('auto-build-note');
    if (!checkbox || !note) return;
    const reason = serverStatus()?.dependencyBuildUnavailableReason;
    if (reason) {
      checkbox.disabled = true;
      checkbox.setAttribute('aria-describedby', 'server-auto-build-note');
      note.textContent = reason;
      note.hidden = false;
    } else {
      checkbox.disabled = false;
      checkbox.removeAttribute('aria-describedby');
      note.textContent = '';
      note.hidden = true;
    }
  }

  function showError(message) {
    const error = field('settings-error');
    error.textContent = message ?? '';
    error.hidden = !message;
  }

  function updateButtons() {
    applyButton.disabled = saving || Boolean(unsupported);
    resetButton.hidden = !unsupported || record === null;
    resetButton.disabled = saving;
    cancelButton.disabled = saving;
  }

  async function commit(next, reset = false) {
    const updated = `${JSON.stringify({ version: 1, ...next }, null, 2)}\n`;
    if (import.meta.env.VITE_IRON_LEAN_E2E === '1')
      await window.ironLeanTest.beforePreferencesWrite?.();
    await invoke('save_preferences', {
      record: updated,
      expected: record,
      reset,
    });
    record = updated;
    current = next;
    unsupported = undefined;
  }

  const infoviewDefaults = () => ({
    ...defaultInfoviewConfig,
    ...defaultInfoviewHostPreferences(),
  });

  function readInfoview() {
    const defaults = infoviewDefaults();
    const draft = {
      autoOpen: infoviewField('auto-open').checked,
      enableWidgets: infoviewField('enable-widgets').checked,
      fontFamily: infoviewField('font-family').value,
      fontSize: infoviewField('font-size').valueAsNumber,
      lineSpacing: infoviewField('line-spacing').value,
      autoOpenShowsGoal: infoviewField('all-messages-collapsed').checked,
      showTooltipOnHover: infoviewField('hover-tooltips').checked,
      debounceTime: infoviewField('update-delay').valueAsNumber,
      expectedTypeVisibility: infoviewField('expected-type').value,
      messageOrder: infoviewField('message-order').value,
    };
    const infoview = { ...current.infoview };
    for (const [key, value] of Object.entries(draft)) {
      if (Object.hasOwn(infoview, key) || value !== defaults[key]) {
        infoview[key] = value;
      }
    }
    return validateInfoviewPreferences(infoview);
  }

  function readServer() {
    const autoBuild = serverField('auto-build-deps');
    return validateServerPreferences({
      automaticallyBuildDependencies: autoBuild.disabled
        ? current.server.automaticallyBuildDependencies
        : autoBuild.checked,
      serverArgs: parseMultilineEntries(serverField('args').value),
      envPathExtensions: parseMultilineEntries(serverField('env-path').value),
      traceServer: serverField('trace').value,
    });
  }

  function readDiagnostics() {
    return validateDiagnosticsPreferences({
      autofocusOutput: diagField('autofocus-output').checked,
      showSetupWarnings: diagField('show-setup-warnings').checked,
      logging: {
        enabled: diagField('logging-enabled').checked,
        dir: diagField('logging-dir').value,
        allowedMethods: parseMultilineEntries(
          diagField('logging-allowed').value,
        ),
        disallowedMethods: parseMultilineEntries(
          diagField('logging-disallowed').value,
        ),
      },
    });
  }

  dialog.addEventListener('cancel', (event) => {
    if (saving) event.preventDefault();
  });
  form.addEventListener('submit', async (event) => {
    const action = event.submitter?.value ?? 'apply';
    if (action === 'cancel' && !saving) return;
    event.preventDefault();
    const reset = action === 'reset';
    if (saving || Boolean(unsupported) !== reset || (reset && record === null))
      return;
    saving = true;
    updateButtons();
    showError();
    try {
      const next = reset
        ? defaultEditorPreferences()
        : {
            ...current,
            unicode: validateUnicodePreferences({
              enabled: field('enabled').checked,
              leader: field('leader').value,
              languages: field('languages')
                .value.split(',')
                .map((id) => id.trim())
                .filter(Boolean),
              customTranslations: JSON.parse(
                field('translations').value || '{}',
              ),
              eagerReplacementEnabled: field('eager').checked,
            }),
            proof: validateProofPreferences({
              showUnsolved: dialog.querySelector('#show-unsolved').checked,
              accomplished: dialog.querySelector('#accomplished-style').value,
              showDiagnosticGutter: dialog.querySelector(
                '#show-diagnostic-gutter',
              ).checked,
              editDelayMs:
                dialog.querySelector('#proof-edit-delay').valueAsNumber,
              unsolvedLightColor:
                dialog.querySelector('#unsolved-light-color').value.trim() ||
                null,
              unsolvedDarkColor:
                dialog.querySelector('#unsolved-dark-color').value.trim() ||
                null,
            }),
            infoview: readInfoview(),
            server: readServer(),
            diagnostics: readDiagnostics(),
            shortcuts: shortcuts.read(),
          };
      const previous = current;
      await commit(next, reset);
      shortcuts.load(next.shortcuts);
      if (
        reset ||
        JSON.stringify(previous.unicode) !== JSON.stringify(next.unicode) ||
        JSON.stringify(previous.proof) !== JSON.stringify(next.proof)
      )
        apply(next);
      if (
        reset ||
        JSON.stringify(previous.infoview) !== JSON.stringify(next.infoview)
      ) {
        applyInfoview(next.infoview, { reset });
      }
      if (
        reset ||
        JSON.stringify(previous.server) !== JSON.stringify(next.server)
      ) {
        applyServer(next.server, { reset });
      }
      if (
        reset ||
        JSON.stringify(previous.diagnostics) !==
          JSON.stringify(next.diagnostics)
      ) {
        applyDiagnostics(next.diagnostics, { reset });
      }
      dialog.close('applied');
    } catch (error) {
      showError(error instanceof Error ? error.message : String(error));
    } finally {
      saving = false;
      updateButtons();
    }
  });

  return {
    async saveInfoview(config) {
      if (unsupported)
        throw new Error(
          'Reset unsupported preferences in Settings before saving InfoView defaults.',
        );
      if (saving || dialog.open)
        throw new Error(
          'Finish the open settings change before saving InfoView defaults.',
        );
      const infoview = infoviewGearPreferences(config);
      saving = true;
      try {
        await commit({
          ...current,
          infoview: { ...current.infoview, ...infoview },
        });
        applyInfoview(current.infoview);
      } finally {
        saving = false;
      }
    },
    async load() {
      try {
        record = await invoke('load_preferences');
        const loaded = parseEditorPreferences(record);
        shortcuts.load(loaded.shortcuts);
        current = loaded;
        apply(current);
        applyInfoview(current.infoview, { startup: true });
        applyServer(current.server, { startup: true });
        applyDiagnostics(current.diagnostics, { startup: true });
      } catch (error) {
        const action =
          record === null
            ? 'The unreadable record has been left unchanged.'
            : 'Reset explicitly to replace the stored preferences.';
        unsupported = `${error instanceof Error ? error.message : String(error)} Iron Lean is using defaults. ${action}`;
        applyInfoview(current.infoview, { startup: true });
        applyServer(current.server, { startup: true });
        applyDiagnostics(current.diagnostics, { startup: true });
        report(unsupported);
      }
    },
    refreshServerStatus,
    open(decide) {
      if (saving)
        throw new Error(
          'Wait for InfoView defaults to finish saving before opening Settings.',
        );
      const { unicode, proof, server, diagnostics } = current;
      shortcuts.open(current.shortcuts);
      field('enabled').checked = unicode.enabled;
      field('leader').value = unicode.leader;
      field('languages').value = unicode.languages.join(', ');
      field('translations').value = JSON.stringify(
        unicode.customTranslations,
        null,
        2,
      );
      field('eager').checked = unicode.eagerReplacementEnabled;
      dialog.querySelector('#show-unsolved').checked = proof.showUnsolved;
      dialog.querySelector('#accomplished-style').value = proof.accomplished;
      dialog.querySelector('#show-diagnostic-gutter').checked =
        proof.showDiagnosticGutter;
      dialog.querySelector('#proof-edit-delay').value = proof.editDelayMs;
      dialog.querySelector('#unsolved-light-color').value =
        proof.unsolvedLightColor ?? '';
      dialog.querySelector('#unsolved-dark-color').value =
        proof.unsolvedDarkColor ?? '';
      const infoview = { ...infoviewDefaults(), ...current.infoview };
      infoviewField('auto-open').checked = infoview.autoOpen;
      infoviewField('enable-widgets').checked = infoview.enableWidgets;
      infoviewField('font-family').value = infoview.fontFamily;
      infoviewField('font-size').value = infoview.fontSize;
      infoviewField('line-spacing').value = infoview.lineSpacing;
      infoviewField('all-messages-collapsed').checked =
        infoview.autoOpenShowsGoal;
      infoviewField('hover-tooltips').checked = infoview.showTooltipOnHover;
      infoviewField('update-delay').value = infoview.debounceTime;
      infoviewField('expected-type').value = infoview.expectedTypeVisibility;
      infoviewField('message-order').value = infoview.messageOrder;
      serverField('auto-build-deps').checked =
        server.automaticallyBuildDependencies;
      serverField('trace').value = server.traceServer;
      serverField('args').value = server.serverArgs.join('\n');
      serverField('env-path').value = server.envPathExtensions.join('\n');
      diagField('autofocus-output').checked = diagnostics.autofocusOutput;
      diagField('show-setup-warnings').checked = diagnostics.showSetupWarnings;
      diagField('logging-enabled').checked = diagnostics.logging.enabled;
      diagField('logging-dir').value = diagnostics.logging.dir;
      diagField('logging-allowed').value =
        diagnostics.logging.allowedMethods.join('\n');
      diagField('logging-disallowed').value =
        diagnostics.logging.disallowedMethods.join('\n');
      refreshServerStatus();
      showError(unsupported);
      updateButtons();
      return decide(dialog);
    },
  };
}
