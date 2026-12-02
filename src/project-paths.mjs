export function filePicks(files, query) {
  const needle = query.toLowerCase();
  const prefixes = [];
  const matches = [];
  for (const path of files) {
    const name = path.split('/').at(-1);
    const entry = { label: name, detail: path, path };
    if (name.toLowerCase().startsWith(needle)) prefixes.push(entry);
    else if (path.toLowerCase().includes(needle)) matches.push(entry);
  }
  return [...prefixes, ...matches];
}
