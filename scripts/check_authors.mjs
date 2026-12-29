// Fails if any commit has a second identity or a tool attribution line.
import { execFileSync } from 'node:child_process';

const NAME = 'amilasuranjith-dev';
const EMAIL = 'amilasuranjith.dev@gmail.com';

const ATTRIBUTION = [
  /^\s*co-authored-by\s*:/im,
  /^\s*signed-off-by\s*:.*(claude|anthropic|gemini|copilot|openai|antigravity|\bbot\b)/im,
  /generated\s+(with|by)\s+\[?(claude|anthropic|copilot|gemini|chatgpt|openai|antigravity|ai\b)/i,
  /noreply@anthropic\.com/i,
];

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

if (git(['rev-parse', '--is-shallow-repository']).trim() === 'true') {
  console.error('authors:check needs the full history. Fetch with depth 0.');
  process.exit(2);
}

// NUL ends each field, so no commit text can fake a record boundary.
const fields = git(['log', '-z', '--format=%H%x00%an%x00%ae%x00%cn%x00%ce%x00%B', 'HEAD']).split('\0');
const problems = [];
let count = 0;

for (let i = 0; i + 5 < fields.length; i += 6) {
  const [hash, authorName, authorEmail, committerName, committerEmail, message] = fields.slice(i, i + 6);
  count += 1;
  const short = hash.slice(0, 10);
  if (authorName !== NAME || authorEmail !== EMAIL) {
    problems.push(`${short}: author is ${authorName} <${authorEmail}>`);
  }
  if (committerName !== NAME || committerEmail !== EMAIL) {
    problems.push(`${short}: committer is ${committerName} <${committerEmail}>`);
  }
  if (ATTRIBUTION.some((pattern) => pattern.test(message))) {
    problems.push(`${short}: message has a co author or tool attribution line`);
  }
}

if (count === 0) problems.push('no commits were read');

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`authors:check passed for ${count} commit(s)`);
