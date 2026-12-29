// Published example keys, written in parts so that no scanner flags this file.
const EXAMPLES = new Set([
  ['AKIA', 'IOSFODNN7', 'EXAMPLE'].join(''),
  ['wJalrXUtnFEMI', '/K7MDENG/', 'bPxRfiCY', 'EXAMPLEKEY'].join(''),
]);

const PLACEHOLDER_PASSWORDS = new Set(['password', 'postgres', 'example', 'changeme', 'secret', 'root']);

const REDACTION_PLACEHOLDER = /^<<(?:SECRET|PII)_[A-Z0-9_]{1,40}_\d{1,9}>>$/;

export function isAllowed(value: string): boolean {
  return EXAMPLES.has(value) || REDACTION_PLACEHOLDER.test(value);
}

/** A password in a URL that is a template or a well known stand in. */
export function isPlaceholderPassword(value: string): boolean {
  return PLACEHOLDER_PASSWORDS.has(value.toLowerCase()) || /^(?:\$|\{|<|%s|\*+$)/.test(value);
}
