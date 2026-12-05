import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildInstallCltConfirmCopy,
  buildInstallElanConfirmCopy,
  buildUninstallElanConfirmCopy,
  buildUpdateElanConfirmCopy,
  planInstallLeanStep,
} from '../src/system-setup.mjs';

function makeReport(summaryOverrides = {}, errors = []) {
  return {
    summary: {
      cltInstalled: true,
      elanHome: '/Users/alice/.elan',
      elanState: 'ready',
      elanManagedExternally: false,
      totalInstalledToolchains: 1,
      activeToolchain: 'leanprover/lean4:v4.36.0 (default Lean version)',
      ...summaryOverrides,
    },
    errors,
    warnings: [],
  };
}

test('planInstallLeanStep classifies every setup state accurately', () => {
  // Missing curl -> error
  assert.equal(
    planInstallLeanStep(makeReport({}, [{ id: 'curl', title: 'curl missing' }]))
      .step,
    'error',
  );

  // Broken Elan -> error (must NOT misclassify as install-elan)
  assert.equal(
    planInstallLeanStep(makeReport({ elanState: 'error' })).step,
    'error',
  );

  // Externally managed outdated Elan -> error
  assert.equal(
    planInstallLeanStep(
      makeReport({ elanState: 'outdated', elanManagedExternally: true }),
    ).step,
    'error',
  );

  // Missing Elan with invalid/missing elanHome -> error
  assert.equal(
    planInstallLeanStep(makeReport({ elanState: 'missing', elanHome: null }))
      .step,
    'error',
  );

  // Missing CLT -> clt, then skipClt advances to install-elan
  const missingBoth = makeReport({
    cltInstalled: false,
    elanState: 'missing',
    totalInstalledToolchains: 0,
    activeToolchain: 'None',
  });
  assert.equal(planInstallLeanStep(missingBoth).step, 'clt');
  assert.equal(
    planInstallLeanStep(missingBoth, { skipClt: true }).step,
    'install-elan',
  );

  // Outdated self-managed Elan -> update-elan
  assert.equal(
    planInstallLeanStep(makeReport({ elanState: 'outdated' })).step,
    'update-elan',
  );

  // Ready Elan with 0 toolchains -> select-toolchain
  assert.equal(
    planInstallLeanStep(
      makeReport({ totalInstalledToolchains: 0, activeToolchain: 'None' }),
    ).step,
    'select-toolchain',
  );

  // Ready Elan with toolchains installed but no active default -> select-toolchain
  assert.equal(
    planInstallLeanStep(
      makeReport({ totalInstalledToolchains: 2, activeToolchain: 'None' }),
    ).step,
    'select-toolchain',
  );

  // Healthy setup -> ready
  assert.equal(planInstallLeanStep(makeReport()).step, 'ready');
});

test('confirmation copy builders disclose exact paths, shell profiles, and destructive scope', () => {
  const cltMsg = buildInstallCltConfirmCopy();
  assert.match(cltMsg, /xcode-select --install/i);

  const installMsg = buildInstallElanConfirmCopy('/Users/alice/.elan');
  assert.match(installMsg, /\/Users\/alice\/\.elan/);
  assert.match(installMsg, /--default-toolchain none/i);
  assert.match(installMsg, /\.zprofile/);
  assert.match(installMsg, /github\.com\/leanprover\/elan/i);

  const updateMsg = buildUpdateElanConfirmCopy('3.1.1');
  assert.match(updateMsg, /3\.1\.1/);
  assert.match(updateMsg, /elan self update/i);

  const uninstallMsg = buildUninstallElanConfirmCopy('/Users/alice/.elan');
  assert.match(uninstallMsg, /\/Users\/alice\/\.elan/);
  assert.match(uninstallMsg, /all installed Lean/i);
});
