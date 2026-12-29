/** Makes text from code, a model, or a repository safe to place in GitHub Markdown. */

// Control, zero width, and direction characters can hide or reorder what a reader sees.
const HIDDEN = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2066-\u2069\uFEFF]/g;
const BREAK = '\u200B';

/** One line of plain text: no HTML, links, images, mentions, or issue references. */
export function escapeInline(text: string): string {
  return (
    text
      .replace(HIDDEN, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replace(/[\\`*_[\](){}!|~+=-]/g, '\\$&')
      .replaceAll('#', `\\#${BREAK}`)
      // GitHub links these even without link syntax, so the pattern has to be broken.
      .replaceAll('@', `@${BREAK}`)
      .replaceAll('://', `:${BREAK}//`)
      .replace(/\b(www|GH)(?=[.\\])/gi, `$1${BREAK}`)
  );
}

/** A code block whose fence is longer than any run of backticks inside it. */
export function codeBlock(code: string): string {
  const clean = code.replace(HIDDEN, '');
  const longest = Math.max(0, ...(clean.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}\n${clean}\n${fence}`;
}
