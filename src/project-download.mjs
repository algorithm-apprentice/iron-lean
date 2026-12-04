const CONFIGURATION_MARKERS = new Set([
  'lean-toolchain',
  'lakefile.lean',
  'lakefile.toml',
  'lake-manifest.json',
]);

export const DOWNLOAD_PRESETS = [
  {
    id: 'mathlib',
    label: 'Mathlib',
    description: "Lean's math library",
    url: 'https://github.com/leanprover-community/mathlib4',
    folder: 'mathlib4',
  },
  {
    id: 'mathematics-in-lean',
    label: 'Mathematics in Lean',
    description: 'Introduction to Lean for users with a mathematics background',
    url: 'https://github.com/leanprover-community/mathematics_in_lean',
    folder: 'mathematics_in_lean',
  },
];

export function validDownloadFolderName(name) {
  if (typeof name !== 'string' || name.length < 1 || name.length > 64)
    return false;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || name.endsWith('.'))
    return false;
  return !CONFIGURATION_MARKERS.has(name.toLowerCase());
}

export function suggestDownloadFolderName(rawUrl) {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (
    !trimmed ||
    trimmed.length > 2048 ||
    /[\s\\?#@]/.test(trimmed) ||
    !/^https:\/\//i.test(trimmed)
  )
    return '';
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return '';
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname) return '';
  const path = parsed.pathname.replace(/\/+$/, '');
  if (!path) return '';
  const segment = path.split('/').at(-1) ?? '';
  const candidate = segment.replace(/\.git$/i, '');
  return validDownloadFolderName(candidate) ? candidate : '';
}
