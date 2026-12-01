export function defaultUnicodePreferences() {
  return {
    enabled: true,
    leader: '\\',
    languages: ['lean4', 'lean'],
    customTranslations: {},
    eagerReplacementEnabled: true,
  };
}

export function validateUnicodePreferences(value) {
  const {
    enabled,
    leader,
    languages,
    customTranslations,
    eagerReplacementEnabled,
  } = value ?? {};
  if (
    typeof enabled !== 'boolean' ||
    typeof eagerReplacementEnabled !== 'boolean'
  ) {
    throw new Error('Unicode input and eager replacement must be on or off.');
  }
  if (
    typeof leader !== 'string' ||
    leader.length !== 1 ||
    /[\s\p{Cc}\p{Surrogate}]/u.test(leader)
  ) {
    throw new Error(
      'The Unicode input leader must be one visible UTF-16 code unit.',
    );
  }
  if (
    !Array.isArray(languages) ||
    !languages.every(
      (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9_.-]*$/.test(id),
    )
  ) {
    throw new Error(
      'Enter comma-separated editor language IDs, such as lean4 and lean.',
    );
  }
  if (
    !customTranslations ||
    typeof customTranslations !== 'object' ||
    Array.isArray(customTranslations) ||
    !Object.entries(customTranslations).every(
      ([key, text]) =>
        key &&
        !/\s/.test(key) &&
        !Object.hasOwn(Object.prototype, key) &&
        typeof text === 'string' &&
        text.length > 0,
    )
  ) {
    throw new Error(
      'Custom translations must be a JSON object mapping abbreviation names to nonempty strings.',
    );
  }
  return {
    enabled,
    leader,
    languages: [...new Set(languages)],
    customTranslations: { ...customTranslations },
    eagerReplacementEnabled,
  };
}
