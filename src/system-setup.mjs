export function planInstallLeanStep(report, { skipClt = false } = {}) {
  const summary = report?.summary;
  const errors = Array.isArray(report?.errors) ? report.errors : [];
  if (!summary) {
    return {
      step: 'error',
      reason: 'Could not inspect the local Lean environment.',
    };
  }
  if (errors.some((issue) => issue.id === 'curl')) {
    return {
      step: 'error',
      reason: '/usr/bin/curl is unavailable. Fix curl before installing Elan.',
    };
  }
  if (summary.elanState === 'error') {
    const elanErr = errors.find((issue) => issue.id === 'elan');
    return {
      step: 'error',
      reason:
        elanErr?.detail ||
        'Elan failed to run. Inspect Setup Information before continuing.',
    };
  }
  if (summary.elanState === 'outdated' && summary.elanManagedExternally) {
    return {
      step: 'error',
      reason:
        'Your installed Elan version is outdated and managed outside ELAN_HOME (for example, by Homebrew). Update Elan using your package manager.',
    };
  }
  if (summary.elanState === 'missing' && !summary.elanHome) {
    return {
      step: 'error',
      reason:
        'ELAN_HOME must be an absolute path (or unset with an absolute HOME) before installing Elan.',
    };
  }
  if (!summary.cltInstalled && !skipClt) {
    return { step: 'clt' };
  }
  if (summary.elanState === 'missing') {
    return { step: 'install-elan' };
  }
  if (summary.elanState === 'outdated') {
    return { step: 'update-elan' };
  }
  if (
    summary.totalInstalledToolchains === 0 ||
    summary.activeToolchain === 'None'
  ) {
    return { step: 'select-toolchain' };
  }
  return { step: 'ready' };
}

export function buildInstallCltConfirmCopy() {
  return "Launch Apple's Command Line Tools installer (`xcode-select --install`)?\n\nGit and macOS Command Line Tools are used to create and download Lean projects.";
}

export function buildInstallElanConfirmCopy(elanHome) {
  return [
    `Download the official Elan installer binary from https://github.com/leanprover/elan/releases and install Elan into:`,
    '',
    `${elanHome}`,
    '',
    'Iron Lean runs `elan-init -y --default-toolchain none` so no Lean version is downloaded without separate consent.',
    'Note: `elan-init` also appends Elan to your shell startup files (~/.profile, ~/.bash_profile, ~/.zprofile).',
  ].join('\n');
}

export function buildUpdateElanConfirmCopy(currentVersion) {
  const ver = currentVersion ? ` (currently ${currentVersion})` : '';
  return `Check for and install updates to Elan${ver} via \`elan self update\`?`;
}

export function buildUninstallElanConfirmCopy(elanHome) {
  return [
    `Uninstall Elan from:`,
    '',
    `${elanHome}`,
    '',
    'Warning: This runs `elan self uninstall -y` and permanently removes Elan and all installed Lean toolchains inside this directory.',
  ].join('\n');
}
