import { parentPort } from 'node:worker_threads';
import type { GrammarName } from '../../core/languages/typescript.js';
import type { SourceFile } from '../../ports/language_adapter.js';
import { GrammarStore } from './grammar_loader.js';
import { summarizeSource } from './summarize.js';

export interface ParseJob {
  readonly grammar: GrammarName;
  readonly file: SourceFile;
  readonly timeoutMs: number;
}

const port = parentPort;
if (port !== null) {
  const store = new GrammarStore();
  port.on('message', (job: ParseJob) => {
    void summarizeSource(store, job.grammar, job.file, job.timeoutMs).then((result) => {
      port.postMessage(result);
    });
  });
}
