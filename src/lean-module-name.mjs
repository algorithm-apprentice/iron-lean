// Lean 4.36's Init.Meta.Defs identifier ranges. Name.toString puts other
// components in guillemets, with the first closing guillemet ending the part.
const letters =
  'A-Za-z_\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u017f' +
  '\u0391-\u039f\u03a1-\u03a2\u03a4-\u03a9\u03b1-\u03ba\u03bc-\u03fb' +
  '\u1f00-\u1ffe\u2100-\u214f\u{1d49c}-\u{1d59f}';
const rest = `${letters}0-9'!?\u2080-\u2089\u2090-\u209c\u1d62-\u1d6a\u2c7c`;
const component = `(?:[${letters}][${rest}]*|«[^»]*»)`;
const pattern = new RegExp(`^${component}(?:\\.${component})*$`, 'u');

export function validLeanModuleName(name) {
  return (
    typeof name === 'string' &&
    name.length <= 4096 &&
    new TextEncoder().encode(name).length <= 4096 &&
    !/[\p{Cc}\p{Cs}]/u.test(name) &&
    !/^«external:[^»]*»$/u.test(name) &&
    pattern.test(name)
  );
}
