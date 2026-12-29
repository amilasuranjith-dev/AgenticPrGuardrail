import { afterAll, describe, expect, it } from 'vitest';
import { createParser } from '../../../src/adapters/parser/worker_pool.js';
import { sinkAnalyzer } from '../../../src/core/analyzers/sink_analyzer.js';
import { DEFAULT_POLICY } from '../../../src/core/policy/defaults.js';
import type { Candidate, Policy } from '../../../src/domain/types.js';
import { validateCandidate } from '../../../src/generated/validators.js';
import type { ChangedLines } from '../../../src/ports/analyzer.js';

const parser = createParser({ timeoutMs: 10_000, workerUrl: null });
afterAll(() => parser.close());

/** Analyzes one file. Every line counts as added unless `changed` says otherwise. */
async function candidates(
  path: string,
  lines: readonly string[],
  changed?: ChangedLines,
  policy: Policy = DEFAULT_POLICY,
): Promise<readonly Candidate[]> {
  const summary = await parser.summarize({ path, text: lines.join('\n') });
  if (!summary.ok) throw new Error(summary.error.message);
  const all = { added: lines.map((_, index) => index + 1), removed: [] };
  const output = await sinkAnalyzer.analyze(
    { files: [summary.value], changedLines: new Map([[path, changed ?? all]]), policy },
    new AbortController().signal,
  );
  expect(output.findings).toEqual([]);
  return output.candidates;
}

type Case = readonly [rule: string, path: string, unsafe: readonly string[], safe: readonly string[]];

const inFunction = (body: string): string[] => ['export function run(input: string, el: HTMLElement) {', `  ${body}`, '}'];
const inDef = (body: string): string[] => ['def run(value, cursor):', `    ${body}`];

const CASES: readonly Case[] = [
  [
    'GR_SQL_INJECTION',
    'src/a.ts',
    inFunction("return db.query('SELECT * FROM users WHERE id = ' + input);"),
    inFunction("return db.query('SELECT * FROM users WHERE id = $1', [input]);"),
  ],
  [
    'GR_SQL_INJECTION',
    'app/a.py',
    inDef('cursor.execute(f"SELECT * FROM users WHERE id = {value}")'),
    inDef('cursor.execute("SELECT * FROM users WHERE id = %s", (value,))'),
  ],
  [
    'GR_COMMAND_INJECTION',
    'src/a.ts',
    ["import { exec } from 'node:child_process';", ...inFunction('exec(`ping ${input}`);')],
    ["import { execFile } from 'node:child_process';", ...inFunction("execFile('ping', [input]);")],
  ],
  [
    'GR_COMMAND_INJECTION',
    'app/a.py',
    inDef('os.system("ping " + value)'),
    inDef('subprocess.run(["ping", value])'),
  ],
  [
    'GR_SSRF',
    'src/a.ts',
    inFunction('return fetch(input);'),
    inFunction('return fetch(`https://api.example.test/users/${input}`);'),
  ],
  [
    'GR_SSRF',
    'app/a.py',
    inDef('requests.get(value)'),
    inDef('requests.get(f"https://api.example.test/users/{value}")'),
  ],
  [
    'GR_PATH_TRAVERSAL',
    'src/a.ts',
    inFunction("return fs.readFileSync('/data/' + input);"),
    inFunction("return fs.readFileSync(path.join(__dirname, 'notes.txt'));"),
  ],
  [
    'GR_PATH_TRAVERSAL',
    'app/a.py',
    inDef('return open(os.path.join("/data", value))'),
    inDef('return open(os.path.join("/data", secure_filename(value)))'),
  ],
  [
    'GR_XSS',
    'src/a.ts',
    inFunction('el.innerHTML = input;'),
    inFunction('el.innerHTML = DOMPurify.sanitize(input);'),
  ],
  [
    'GR_XSS',
    'src/a.tsx',
    ['export function Bio({ bio }: { bio: string }) {', '  return <div dangerouslySetInnerHTML={{ __html: bio }} />;', '}'],
    ['export function Bio({ bio }: { bio: string }) {', '  return <div>{bio}</div>;', '}'],
  ],
  ['GR_XSS', 'app/a.py', inDef('return mark_safe(value)'), inDef('return mark_safe(escape(value))')],
  ['GR_UNSAFE_EVAL', 'src/a.ts', inFunction('return eval(input);'), inFunction("return eval('1 + 1');")],
  ['GR_UNSAFE_EVAL', 'app/a.py', inDef('return eval(value)'), inDef('return eval("1 + 1")')],
  [
    'GR_UNSAFE_DESERIALIZATION',
    'src/a.ts',
    ["import serialize from 'node-serialize';", ...inFunction('return serialize.unserialize(input);')],
    inFunction('return JSON.parse(input);'),
  ],
  [
    'GR_UNSAFE_DESERIALIZATION',
    'app/a.py',
    inDef('return pickle.loads(value)'),
    inDef('return yaml.load(value, Loader=yaml.SafeLoader)'),
  ],
];

describe('dangerous sink candidates', () => {
  it.each(CASES)('%s in %s: asks about the unsafe call only', async (rule, path, unsafe, safe) => {
    const found = await candidates(path, unsafe);
    expect(found.map((item) => item.rule_id)).toEqual([rule]);
    expect(validateCandidate(found[0]).ok).toBe(true);
    expect(await candidates(path, safe)).toEqual([]);
  });

  it('follows a variable to the text that was built', async () => {
    const [found] = await candidates('src/a.ts', [
      'export function find(req: Request) {',
      '  const id = req.params.id;',
      "  const sql = 'SELECT * FROM users WHERE id = ' + id;",
      '  return db.query(sql);',
      '}',
    ]);
    expect(found?.rule_id).toBe('GR_SQL_INJECTION');
    expect(found?.source?.start_line).toBe(3);
    expect(found?.location).toMatchObject({ start_line: 4, symbol: 'find', in_diff: true });
  });

  it('accepts a variable that only holds constants', async () => {
    const found = await candidates('src/a.ts', [
      "const TABLE = 'users';",
      'export function all() {',
      "  const sql = 'SELECT * FROM ' + TABLE;",
      '  return db.query(sql);',
      '}',
    ]);
    expect(found).toEqual([]);
  });

  it('asks only about code the change touched', async () => {
    const lines = ['export function a(input: string) {', '  eval(input);', '}', 'export const b = 1;'];
    expect(await candidates('src/a.ts', lines, { added: [4], removed: [] })).toEqual([]);
    const [touched] = await candidates('src/a.ts', lines, { added: [1], removed: [] });
    expect(touched?.location.in_diff).toBe(false);
  });

  it('keeps literal values out of a candidate', async () => {
    const [found] = await candidates('src/a.ts', inFunction("return db.query('SELECT secret_value FROM t WHERE a=' + input);"));
    expect(JSON.stringify(found)).not.toContain('secret_value');
  });

  it('is silent for a rule the policy turns off', async () => {
    const policy: Policy = { ...DEFAULT_POLICY, rules: { GR_UNSAFE_EVAL: { mode: 'off' } } };
    expect(await candidates('src/a.ts', inFunction('eval(input);'), undefined, policy)).toEqual([]);
  });
});
