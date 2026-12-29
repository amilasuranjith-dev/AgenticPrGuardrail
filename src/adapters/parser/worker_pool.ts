import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { grammarFor } from '../../core/languages/typescript.js';
import { err, type Result } from '../../domain/result.js';
import type { FileSummary, LanguageError, SourceFile, SourceParser } from '../../ports/language_adapter.js';
import { GrammarStore, type GrammarStoreOptions } from './grammar_loader.js';
import type { ParseJob } from './parse_worker.js';
import { DEFAULT_TIMEOUT_MS, summarizeSource } from './summarize.js';

/** Time a worker may use on top of the parse limit, mostly to load a grammar. */
const GRACE_MS = 5_000;

export interface ParserOptions extends GrammarStoreOptions {
  readonly timeoutMs?: number;
  readonly size?: number;
  /** null parses on this thread. The default uses the built worker file when there is one. */
  readonly workerUrl?: URL | null;
}

type Outcome = Result<FileSummary, LanguageError>;

interface Task {
  readonly job: ParseJob;
  resolve(outcome: Outcome): void;
}

export function createParser(options: ParserOptions = {}): SourceParser {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const workerUrl = options.workerUrl === undefined ? builtWorker() : options.workerUrl;
  const pool =
    workerUrl === null
      ? null
      : new WorkerPool(workerUrl, options.size ?? Math.min(4, Math.max(1, availableParallelism() - 1)));
  const store = new GrammarStore(options);

  return {
    supports: (path) => grammarFor(path) !== null,
    summarize(file: SourceFile) {
      const grammar = grammarFor(file.path);
      if (grammar === null) {
        return Promise.resolve(err({ kind: 'parse_failed' as const, message: 'this language is not analyzed' }));
      }
      return pool === null
        ? summarizeSource(store, grammar, file, timeoutMs)
        : pool.run({ grammar, file, timeoutMs });
    },
    async close() {
      await pool?.close();
    },
  };
}

function builtWorker(): URL | null {
  const url = new URL('./parse_worker.js', import.meta.url);
  return existsSync(fileURLToPath(url)) ? url : null;
}

class WorkerPool {
  private readonly idle: Worker[] = [];
  private readonly all = new Set<Worker>();
  private readonly queue: Task[] = [];

  constructor(
    private readonly url: URL,
    private readonly size: number,
  ) {}

  run(job: ParseJob): Promise<Outcome> {
    return new Promise((resolve) => {
      this.queue.push({ job, resolve });
      this.dispatch();
    });
  }

  async close(): Promise<void> {
    const workers = [...this.all];
    this.all.clear();
    this.idle.length = 0;
    await Promise.all(workers.map((worker) => worker.terminate()));
  }

  private dispatch(): void {
    while (this.queue.length > 0) {
      let worker = this.idle.pop();
      if (worker === undefined) {
        if (this.all.size >= this.size) return;
        worker = new Worker(this.url);
        this.all.add(worker);
      }
      this.start(worker, this.queue.shift() as Task);
    }
  }

  private start(worker: Worker, task: Task): void {
    const finish = (outcome: Outcome, reusable: boolean): void => {
      clearTimeout(timer);
      worker.removeAllListeners('message');
      worker.removeAllListeners('error');
      worker.removeAllListeners('exit');
      if (reusable) {
        this.idle.push(worker);
      } else {
        this.all.delete(worker);
        // A late error from a dying worker must not end the process.
        worker.on('error', () => undefined);
        void worker.terminate();
      }
      task.resolve(outcome);
      this.dispatch();
    };
    const stopped = err({ kind: 'parse_failed' as const, message: 'the parser worker stopped' });
    const timer = setTimeout(() => {
      finish(err({ kind: 'timeout', message: `parsing took longer than ${task.job.timeoutMs} ms` }), false);
    }, task.job.timeoutMs + GRACE_MS);
    worker.once('message', (outcome: Outcome) => finish(outcome, true));
    worker.once('error', () => finish(stopped, false));
    worker.once('exit', () => finish(stopped, false));
    worker.postMessage(task.job);
  }
}
