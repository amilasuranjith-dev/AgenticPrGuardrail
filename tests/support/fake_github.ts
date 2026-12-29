/** An in-memory GitHub with just the requests the action makes. Nothing leaves the process. */
export const REPOSITORY = 'acme/app';
export const API_URL = 'https://api.github.com';
const BOT = { login: 'github-actions[bot]', type: 'Bot' };

export interface SeenRequest {
  readonly method: string;
  readonly path: string;
  readonly ref: string | null;
  readonly body: Record<string, any> | null;
}

export interface FakeCheckRun {
  id: number;
  name: string;
  head_sha: string;
  external_id: string;
  status: string;
  conclusion: string | null;
  output: { title: string; summary: string } | null;
  annotations: Array<Record<string, any>>;
}

export interface FakeComment {
  id: number;
  body: string;
  path: string;
  line: number;
  user: { login: string; type: string };
}

export class FakeGitHub {
  headSha = '';
  /** Files by commit. A commit that is not here does not exist. */
  readonly commits = new Map<string, Map<string, string>>();
  readonly checkRuns: FakeCheckRun[] = [];
  readonly comments: FakeComment[] = [];
  readonly reviews: Array<Record<string, any>> = [];
  readonly requests: SeenRequest[] = [];
  /** Return a status to make a request fail. */
  fail: (request: SeenRequest) => number | undefined = () => undefined;
  private nextId = 1;

  get writes(): SeenRequest[] {
    return this.requests.filter((request) => request.method !== 'GET');
  }

  readonly http = async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const target = new URL(url);
    const request: SeenRequest = {
      method: (init?.method ?? 'GET').toUpperCase(),
      path: decodeURIComponent(target.pathname),
      ref: target.searchParams.get('ref'),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
    };
    this.requests.push(request);
    const answer = (status: number, data: unknown): Response =>
      new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
    const failure = this.fail(request);
    if (failure !== undefined) return answer(failure, { message: 'failed' });

    const { method, body } = request;
    const path = request.path.replace(`/repos/${REPOSITORY}/`, '');
    const page = Number(target.searchParams.get('page') ?? 1);
    const size = Number(target.searchParams.get('per_page') ?? 30);
    const paged = <T>(items: readonly T[]): T[] => items.slice((page - 1) * size, page * size);
    let match: RegExpExecArray | null;

    if ((match = /^git\/commits\/(\w+)$/.exec(path))) {
      return this.commits.has(match[1]!) ? answer(200, { sha: match[1] }) : answer(404, {});
    }
    if ((match = /^contents\/(.+)$/.exec(path))) {
      const text = this.commits.get(request.ref ?? '')?.get(match[1]!);
      if (text === undefined) return answer(404, {});
      const content = Buffer.from(text).toString('base64');
      return answer(200, { type: 'file', encoding: 'base64', size: Buffer.byteLength(text), content });
    }
    if (/^pulls\/\d+$/.test(path)) return answer(200, { head: { sha: this.headSha } });
    if ((match = /^commits\/(\w+)\/check-runs$/.exec(path))) {
      const runs = this.checkRuns.filter((run) => run.head_sha === match![1]);
      return answer(200, { total_count: runs.length, check_runs: paged(runs) });
    }
    if (path === 'check-runs' && method === 'POST') {
      const run: FakeCheckRun = {
        id: this.nextId++,
        name: body!['name'],
        head_sha: body!['head_sha'],
        external_id: body!['external_id'],
        status: body!['status'],
        conclusion: null,
        output: null,
        annotations: [],
      };
      this.checkRuns.push(run);
      return answer(201, run);
    }
    if ((match = /^check-runs\/(\d+)(\/annotations)?$/.exec(path))) {
      const run = this.checkRuns.find((item) => item.id === Number(match![1]));
      if (run === undefined) return answer(404, {});
      if (match[2] !== undefined) return answer(200, paged(run.annotations));
      const { annotations, ...output } = body!['output'];
      run.output = output;
      // GitHub adds annotations and never replaces them.
      run.annotations.push(...annotations);
      run.status = body!['status'] ?? run.status;
      run.conclusion = body!['conclusion'] ?? run.conclusion;
      return answer(200, run);
    }
    if (/^pulls\/\d+\/comments$/.test(path)) return answer(200, paged(this.comments));
    if ((match = /^pulls\/comments\/(\d+)$/.exec(path))) {
      const comment = this.comments.find((item) => item.id === Number(match![1]));
      if (comment === undefined) return answer(404, {});
      comment.body = body!['body'];
      return answer(200, comment);
    }
    if (/^pulls\/\d+\/reviews$/.test(path)) {
      this.reviews.push(body!);
      for (const item of body!['comments']) {
        this.comments.push({ id: this.nextId++, body: item.body, path: item.path, line: item.line, user: BOT });
      }
      return answer(200, { id: this.nextId++ });
    }
    return answer(404, {});
  };
}
