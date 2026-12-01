import {
  defaultUnicodePreferences,
  validateUnicodePreferences,
} from './unicode-preferences.mjs';

const accomplishedStyles = [
  'off',
  'double-checkmark',
  'circled-checkmark',
  'octopus',
  'tada',
];
const infoviewGearFields = [
  'reverseTacticState',
  'showGoalNames',
  'emphasizeFirstGoal',
  'hideTypeAssumptions',
  'hideInstanceAssumptions',
  'hideInaccessibleAssumptions',
  'hideLetValues',
];

const isBoolean = (value) => typeof value === 'boolean';
const infoviewValidators = new Map([
  ...infoviewGearFields.map((field) => [field, isBoolean]),
  ['autoOpenShowsGoal', isBoolean],
  ['showTooltipOnHover', isBoolean],
  [
    'debounceTime',
    (value) => Number.isInteger(value) && value >= 0 && value <= 10_000,
  ],
  [
    'expectedTypeVisibility',
    (value) =>
      ['Expanded by default', 'Collapsed by default', 'Hidden'].includes(value),
  ],
  [
    'messageOrder',
    (value) =>
      ['Sort by proximity to text cursor', 'Sort by message location'].includes(
        value,
      ),
  ],
]);

export function validateInfoviewPreferences(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.entries(value).some(
      ([key, setting]) => !infoviewValidators.get(key)?.(setting),
    )
  ) {
    throw new Error('Invalid InfoView preferences.');
  }
  return { ...value };
}

export function infoviewGearPreferences(config) {
  return validateInfoviewPreferences(
    Object.fromEntries(infoviewGearFields.map((key) => [key, config?.[key]])),
  );
}

export function defaultProofPreferences() {
  return {
    showUnsolved: true,
    accomplished: 'double-checkmark',
    showDiagnosticGutter: true,
    editDelayMs: 750,
    unsolvedLightColor: null,
    unsolvedDarkColor: null,
  };
}

function proofColor(value = null) {
  if (value === null) return null;
  if (typeof value !== 'string' || !/^#[\da-f]{6}$/i.test(value)) {
    throw new Error(
      'Proof decorations colors must be blank or in #RRGGBB format.',
    );
  }
  return value.toUpperCase();
}

export function validateProofPreferences(value) {
  const { showDiagnosticGutter = true, editDelayMs = 750 } = value ?? {};
  if (
    typeof value?.showUnsolved !== 'boolean' ||
    !accomplishedStyles.includes(value?.accomplished) ||
    typeof showDiagnosticGutter !== 'boolean' ||
    !Number.isInteger(editDelayMs) ||
    editDelayMs < 0 ||
    editDelayMs > 30_000
  ) {
    throw new Error('Invalid proof decorations preferences.');
  }
  return {
    showUnsolved: value.showUnsolved,
    accomplished: value.accomplished,
    showDiagnosticGutter,
    editDelayMs,
    unsolvedLightColor: proofColor(value.unsolvedLightColor),
    unsolvedDarkColor: proofColor(value.unsolvedDarkColor),
  };
}

export function defaultEditorPreferences() {
  return {
    unicode: defaultUnicodePreferences(),
    proof: defaultProofPreferences(),
    infoview: {},
  };
}

export function parseEditorPreferences(record) {
  if (record === null) return defaultEditorPreferences();
  const parsed = JSON.parse(record);
  if (parsed?.version !== 1)
    throw new Error('Unsupported preferences file version.');
  return {
    unicode: validateUnicodePreferences(parsed.unicode),
    proof: Object.hasOwn(parsed, 'proof')
      ? validateProofPreferences(parsed.proof)
      : defaultProofPreferences(),
    infoview: Object.hasOwn(parsed, 'infoview')
      ? validateInfoviewPreferences(parsed.infoview)
      : {},
  };
}
