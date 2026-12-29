/*
 * Which calls and assignments are dangerous when they receive a value that is not a constant.
 * Data and matching only. Argument texts come from a summary, so literals are already placeholders.
 */

import type { AssignmentSummary, CallSummary } from '../../ports/language_adapter.js';

export type SinkId =
  | 'GR_SQL_INJECTION'
  | 'GR_COMMAND_INJECTION'
  | 'GR_SSRF'
  | 'GR_PATH_TRAVERSAL'
  | 'GR_XSS'
  | 'GR_UNSAFE_EVAL'
  | 'GR_UNSAFE_DESERIALIZATION';

/**
 * What the argument must look like before a candidate is made.
 * - dynamic: it is not a constant.
 * - sql: it is not a constant and it reads as query text.
 * - built: it is joined together, or it comes from the request.
 * - request: it comes from the request.
 * - code_text: it is text built from a value, not a function.
 * - remote_address: the host is not fixed.
 */
export type Requirement = 'dynamic' | 'sql' | 'built' | 'request' | 'code_text' | 'remote_address';

export interface SinkMatch {
  readonly ruleId: SinkId;
  readonly argument: string;
  readonly requirement: Requirement;
  /** Calls that make their argument safe for this sink. */
  readonly sanitizers: readonly string[];
  /** For `sql`: the method only takes query text, or the receiver looks like a database. */
  readonly rawQuery?: boolean;
  readonly databaseReceiver?: boolean;
}

export interface SinkFileFacts {
  readonly path: string;
  readonly language: string;
  readonly imports: ReadonlySet<string>;
}

const SHELL_SANITIZERS = ['shlex.quote'];
const PATH_SANITIZERS = ['path.basename', 'os.path.basename', 'secure_filename', 'basename'];
const URL_SANITIZERS = ['encodeURIComponent', 'urllib.parse.quote', 'quote'];
const HTML_SANITIZERS = [
  'DOMPurify.sanitize',
  'sanitizeHtml',
  'sanitize',
  'escapeHtml',
  'escape_html',
  'html.escape',
  'bleach.clean',
  'conditional_escape',
  'escape',
  'encodeURIComponent',
];

const DATABASE_RECEIVER = /(?:^|\.)(?:db|database|pool|client|conn|connection|cursor|cur|knex|sequelize|prisma|session|engine|queryRunner|dataSource|entityManager)$/i;
const RAW_QUERY_METHODS = new Set(['$queryRawUnsafe', '$executeRawUnsafe', 'executescript', 'RawSQL']);
const QUERY_METHODS = new Set(['query', 'execute', 'raw', 'unsafe', 'prepare', 'executemany', 'whereRaw', 'orderByRaw']);
const FILE_FUNCTIONS = new Set([
  'readFile',
  'readFileSync',
  'writeFile',
  'writeFileSync',
  'appendFile',
  'appendFileSync',
  'createReadStream',
  'createWriteStream',
  'unlink',
  'unlinkSync',
  'readdir',
  'readdirSync',
  'rmSync',
  'sendFile',
  'download',
]);
const PYTHON_FILE_CALLS = new Set(['open', 'io.open', 'os.remove', 'os.unlink', 'send_file', 'FileResponse', 'shutil.rmtree']);
const JS_HTTP_CALL =
  /^(?:fetch|axios|got|request|(?:axios|got|superagent|needle|undici)\.(?:get|post|put|delete|patch|head|request|fetch)|https?\.(?:get|request))$/;
const PYTHON_HTTP_CALL = /^(?:(?:requests|httpx)\.(?:get|post|put|delete|patch|head|request)|(?:urllib\.request\.)?urlopen)$/;

/** Splits `a.b.c` into the receiver `a.b` and the method `c`. */
function split(callee: string): { receiver: string; method: string } {
  const name = callee.replace(/^new /, '').replace(/\?\./g, '.');
  const dot = name.lastIndexOf('.');
  return dot === -1 ? { receiver: '', method: name } : { receiver: name.slice(0, dot), method: name.slice(dot + 1) };
}

export function matchCall(call: CallSummary, facts: SinkFileFacts): SinkMatch | null {
  const first = call.argumentTexts[0];
  if (first === undefined) return null;
  return facts.language === 'python' ? matchPython(call, first) : matchJavaScript(call, first, facts);
}

function sqlMatch(argument: string, receiver: string, method: string): SinkMatch {
  return {
    ruleId: 'GR_SQL_INJECTION',
    argument,
    requirement: 'sql',
    sanitizers: [],
    rawQuery: RAW_QUERY_METHODS.has(method),
    databaseReceiver: DATABASE_RECEIVER.test(receiver),
  };
}

function simple(
  ruleId: SinkId,
  argument: string,
  requirement: Requirement,
  sanitizers: readonly string[] = [],
): SinkMatch {
  return { ruleId, argument, requirement, sanitizers };
}

function matchJavaScript(call: CallSummary, first: string, facts: SinkFileFacts): SinkMatch | null {
  const name = call.callee.replace(/\?\./g, '.');
  const { receiver, method } = split(call.callee);
  const childProcess = facts.imports.has('child_process') || facts.imports.has('node:child_process');

  if (QUERY_METHODS.has(method) || RAW_QUERY_METHODS.has(method)) return sqlMatch(first, receiver, method);

  const processReceiver = /^(?:cp|childProcess|child_process|require\(<str>\))$/.test(receiver);
  if ((method === 'exec' || method === 'execSync') && (processReceiver || (receiver === '' && childProcess))) {
    return simple('GR_COMMAND_INJECTION', first, 'dynamic');
  }
  if (/^(?:execa\.command|execa\.commandSync|execaCommand|shell\.exec|shelljs\.exec)$/.test(name)) {
    return simple('GR_COMMAND_INJECTION', first, 'dynamic');
  }
  if (
    childProcess &&
    /^(?:spawn|spawnSync|execFile|execFileSync)$/.test(method) &&
    call.argumentTexts.some((text) => /\bshell\s*:\s*true\b/.test(text))
  ) {
    const argument = call.argumentTexts.slice(0, 2).filter((text) => !/\bshell\s*:/.test(text)).join(', ');
    return simple('GR_COMMAND_INJECTION', argument, 'dynamic');
  }

  // A request from browser code is not sent by the server.
  if (JS_HTTP_CALL.test(name) && !/\.(?:tsx|jsx)$/i.test(facts.path)) {
    return simple('GR_SSRF', first, 'remote_address', URL_SANITIZERS);
  }

  const fileSystem = /^(?:fs|fsp|fs\.promises|fsPromises)$/.test(receiver);
  if (FILE_FUNCTIONS.has(method) || (fileSystem && (method === 'open' || method === 'openSync' || method === 'rm'))) {
    return simple('GR_PATH_TRAVERSAL', first, 'built', PATH_SANITIZERS);
  }

  if (name === 'document.write' || name === 'document.writeln') {
    return simple('GR_XSS', first, 'dynamic', HTML_SANITIZERS);
  }
  const html = call.argumentTexts[1];
  if (method === 'insertAdjacentHTML' && html !== undefined) return simple('GR_XSS', html, 'dynamic', HTML_SANITIZERS);
  if (/^(?:res|reply|response)\.(?:send|write|end)$/.test(name)) {
    return /[+`]/.test(first) ? simple('GR_XSS', first, 'request', HTML_SANITIZERS) : null;
  }

  if (name === 'eval' || /^vm\.(?:runInNewContext|runInThisContext|runInContext|compileFunction)$/.test(name)) {
    return simple('GR_UNSAFE_EVAL', first, 'dynamic');
  }
  if (name === 'new Function' || name === 'Function') {
    return simple('GR_UNSAFE_EVAL', call.argumentTexts.join(', '), 'dynamic');
  }
  if (name === 'setTimeout' || name === 'setInterval') return simple('GR_UNSAFE_EVAL', first, 'code_text');

  if (method === 'unserialize' && facts.imports.has('node-serialize')) {
    return simple('GR_UNSAFE_DESERIALIZATION', first, 'dynamic');
  }
  return null;
}

function matchPython(call: CallSummary, first: string): SinkMatch | null {
  const name = call.callee;
  const { receiver, method } = split(name);
  const keyword = (pattern: RegExp): boolean => call.argumentTexts.some((text) => pattern.test(text));

  if (name === 'eval' || name === 'exec') return simple('GR_UNSAFE_EVAL', first, 'dynamic');

  if (QUERY_METHODS.has(method) || RAW_QUERY_METHODS.has(method)) {
    return sqlMatch(first, receiver.replace(/\(.*\)$/, ''), method);
  }
  if (name === 'text' || name === 'sqlalchemy.text') return sqlMatch(first, '', method);

  if (/^(?:os\.system|os\.popen|subprocess\.getoutput|subprocess\.getstatusoutput|asyncio\.create_subprocess_shell)$/.test(name)) {
    return simple('GR_COMMAND_INJECTION', first, 'dynamic', SHELL_SANITIZERS);
  }
  if (/^subprocess\.(?:run|call|check_call|check_output|Popen)$/.test(name) && keyword(/^shell\s*=\s*True$/)) {
    return simple('GR_COMMAND_INJECTION', first, 'dynamic', SHELL_SANITIZERS);
  }

  if (PYTHON_HTTP_CALL.test(name)) {
    const address = method === 'request' ? call.argumentTexts[1] : first;
    if (address === undefined) return null;
    return simple('GR_SSRF', address.replace(/^url\s*=\s*/, ''), 'remote_address', URL_SANITIZERS);
  }

  if (PYTHON_FILE_CALLS.has(name)) return simple('GR_PATH_TRAVERSAL', first, 'built', PATH_SANITIZERS);

  if (name === 'mark_safe' || name === 'Markup' || name === 'render_template_string') {
    return simple('GR_XSS', first, 'dynamic', HTML_SANITIZERS);
  }
  if (name === 'HttpResponse' || name === 'HTMLResponse') {
    return /[+{%]|\.format\(/.test(first) ? simple('GR_XSS', first, 'request', HTML_SANITIZERS) : null;
  }

  if (/^(?:pickle|cPickle|dill|marshal)\.loads?$|^yaml\.(?:unsafe_load|unsafe_load_all)$|^jsonpickle\.decode$/.test(name)) {
    return simple('GR_UNSAFE_DESERIALIZATION', first, 'dynamic');
  }
  if ((name === 'yaml.load' || name === 'yaml.load_all') && !keyword(/\bC?SafeLoader\b|\bCBaseLoader\b|\bBaseLoader\b/)) {
    return simple('GR_UNSAFE_DESERIALIZATION', first, 'dynamic');
  }
  return null;
}

/** Writes that put text into a page as HTML. */
export function matchAssignment(assignment: AssignmentSummary): SinkMatch | null {
  if (assignment.target === 'dangerouslySetInnerHTML' || /\.(?:inner|outer)HTML$/.test(assignment.target)) {
    return simple('GR_XSS', assignment.valueText, 'dynamic', HTML_SANITIZERS);
  }
  return null;
}
