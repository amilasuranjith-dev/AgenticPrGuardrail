import type { Category, Severity } from '../../domain/types.js';

export interface CandidateRule {
  readonly category: Category;
  readonly title: string;
  readonly severity: Severity;
  readonly cwe: string;
  /** Starting estimate that a candidate is real. No samples yet. */
  readonly prior: number;
  /** One yes or no question. `{sink}` and `{source}` are filled in. */
  readonly hypothesis: string;
  readonly message: string;
  readonly remediation: string;
  readonly lesson: string;
}

export const SINK_RULES = {
  GR_SQL_INJECTION: {
    category: 'sql_injection',
    title: 'Query text built from a value',
    severity: 'high',
    cwe: 'CWE89',
    prior: 0.55,
    hypothesis: 'Can a value an attacker controls change the meaning of the query run by {sink}?',
    message: 'A query is built from text and values, so a value may be read as part of the query.',
    remediation: 'Pass values as query parameters instead of joining them into the text.',
    lesson:
      'A parameterized query sends the command and the data separately. The database then never reads a value as a command, whatever characters it holds.',
  },
  GR_COMMAND_INJECTION: {
    category: 'command_injection',
    title: 'Shell command built from a value',
    severity: 'critical',
    cwe: 'CWE78',
    prior: 0.55,
    hypothesis: 'Can a value an attacker controls add to the shell command run by {sink}?',
    message: 'A command line is built from a value, so shell characters in it may run other programs.',
    remediation: 'Run the program directly with a list of arguments and no shell.',
    lesson:
      'A shell reads characters such as ; and | as instructions. Passing an argument list to the program skips the shell, so a value stays one argument.',
  },
  GR_SSRF: {
    category: 'ssrf',
    title: 'Request sent to an address from a value',
    severity: 'high',
    cwe: 'CWE918',
    prior: 0.45,
    hypothesis: 'Can an attacker choose the host that {sink} sends a request to?',
    message: 'The server sends a request to an address that comes from a value.',
    remediation: 'Fix the host, or check it against a list of allowed hosts.',
    lesson:
      'A server can reach internal services that a visitor cannot. If the visitor picks the address, the server does the reaching for them.',
  },
  GR_PATH_TRAVERSAL: {
    category: 'path_traversal',
    title: 'File path built from a value',
    severity: 'high',
    cwe: 'CWE22',
    prior: 0.4,
    hypothesis: 'Can a value an attacker controls make {sink} open a file outside the wanted folder?',
    message: 'A file path is built from a value, which may contain parts such as "..".',
    remediation: 'Resolve the path and check that it stays inside the wanted folder.',
    lesson:
      'Joining a folder and a name does not keep the result inside the folder. Resolve the full path first, then compare it with the folder.',
  },
  GR_XSS: {
    category: 'xss',
    title: 'Value written into a page as HTML',
    severity: 'high',
    cwe: 'CWE79',
    prior: 0.45,
    hypothesis: 'Can a value an attacker controls reach {sink} and run as script in a browser?',
    message: 'A value is written as HTML without being escaped.',
    remediation: 'Write it as text, or sanitize it with a maintained HTML sanitizer.',
    lesson:
      'A browser runs whatever script it finds in HTML. Setting text content shows the same characters without running them.',
  },
  GR_UNSAFE_EVAL: {
    category: 'unsafe_code_execution',
    title: 'Code evaluated from a value',
    severity: 'critical',
    cwe: 'CWE95',
    prior: 0.5,
    hypothesis: 'Can a value an attacker controls be executed as code by {sink}?',
    message: 'Text that is not a constant is executed as code.',
    remediation: 'Replace evaluation with a lookup table or a data parser.',
    lesson:
      'Evaluated text has all the power of your program. A table of allowed actions gives callers a choice without giving them that power.',
  },
  GR_UNSAFE_DESERIALIZATION: {
    category: 'unsafe_code_execution',
    title: 'Unsafe deserialization of a value',
    severity: 'critical',
    cwe: 'CWE502',
    prior: 0.5,
    hypothesis: 'Can an attacker control the data that {sink} turns into objects?',
    message: 'This loader can create any object and run code while it reads the data.',
    remediation: 'Use a safe loader or a plain data format such as JSON.',
    lesson:
      'Formats such as pickle store instructions, not only data. Loading them from an untrusted place runs those instructions.',
  },
} as const satisfies Readonly<Record<string, CandidateRule>>;

export type SinkRuleId = keyof typeof SINK_RULES;
