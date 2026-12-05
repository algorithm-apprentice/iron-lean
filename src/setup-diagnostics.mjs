export const HELP_RESOURCES = [
  {
    id: 'learn',
    title: 'Lean 4 Learning Resources',
    description:
      'Official learning guides, tutorials, and books at lean-lang.org.',
  },
  {
    id: 'leanManual',
    title: 'Lean 4 Language Reference',
    description: 'Official Lean 4 reference manual and syntax documentation.',
  },
  {
    id: 'extensionManual',
    title: 'Lean 4 Extension Manual',
    description: 'Reference manual for the pinned Lean 4 editor workflows.',
  },
  {
    id: 'mathlibDocs',
    title: 'Mathlib 4 API Documentation',
    description: 'Searchable Mathlib 4 theorem and definition reference.',
  },
  {
    id: 'zulip',
    title: 'Lean Zulip Community',
    description: 'Community Q&A and troubleshooting support on Zulip.',
  },
];

export function visibleSetupIssues(report, showSetupWarnings) {
  const errors = Array.isArray(report?.errors) ? report.errors : [];
  const warnings =
    showSetupWarnings && Array.isArray(report?.warnings) ? report.warnings : [];
  return { errors, warnings };
}

export function loggingConfigChanged(launched, current) {
  const wasEnabled = Boolean(launched?.enabled);
  const nowEnabled = Boolean(current?.enabled);
  if (!wasEnabled && !nowEnabled) return false;
  if (wasEnabled !== nowEnabled) return true;
  return (
    (launched.dir ?? '') !== (current.dir ?? '') ||
    JSON.stringify(launched.allowedMethods ?? []) !==
      JSON.stringify(current.allowedMethods ?? []) ||
    JSON.stringify(launched.disallowedMethods ?? []) !==
      JSON.stringify(current.disallowedMethods ?? [])
  );
}

export function changedServerPreferenceLabels(
  launched,
  currentServer,
  currentLogging,
) {
  if (!launched) return [];
  const changed = [];
  if (
    JSON.stringify(launched.serverArgs) !==
    JSON.stringify(currentServer.serverArgs)
  ) {
    changed.push('server arguments');
  }
  if (
    JSON.stringify(launched.envPathExtensions) !==
    JSON.stringify(currentServer.envPathExtensions)
  ) {
    changed.push('PATH extensions');
  }
  if (loggingConfigChanged(launched.logging, currentLogging)) {
    changed.push('server logging');
  }
  return changed;
}

export function buildLspLogConfig(logging, authorizedLogDir) {
  if (
    !logging?.enabled ||
    typeof authorizedLogDir !== 'string' ||
    !authorizedLogDir
  )
    return undefined;
  const cfg = { logDir: authorizedLogDir };
  if (
    Array.isArray(logging.allowedMethods) &&
    logging.allowedMethods.length > 0
  ) {
    cfg.allowedMethods = [...logging.allowedMethods];
  }
  if (
    Array.isArray(logging.disallowedMethods) &&
    logging.disallowedMethods.length > 0
  ) {
    cfg.disallowedMethods = [...logging.disallowedMethods];
  }
  return cfg;
}
