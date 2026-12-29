import type { ToolCall } from '../../ports/llm_provider.js';
import type { Redactor } from '../../ports/redactor.js';
import type { AnchorBook } from '../context/pack_builder.js';
import { READ_TOOLS, runReadTool, type RepoView } from '../context/tools.js';

export const MAX_TOOL_CALLS = 6;
const READ_NAMES: ReadonlySet<string> = new Set(READ_TOOLS.map((tool) => tool.name));

/** Runs the read tools of one session. Every request counts, including a refused or repeated one. */
export class ToolDispatcher {
  private readonly answers = new Map<string, string>();
  private count = 0;

  constructor(
    private readonly view: RepoView,
    private readonly redactor: Redactor,
    private readonly book: AnchorBook,
  ) {}

  get used(): number {
    return this.count;
  }

  async dispatch(call: ToolCall, lastStep: boolean): Promise<string> {
    if (!READ_NAMES.has(call.name)) return 'refused: unknown tool';
    if (lastStep) return 'refused: only submit_verdict is allowed now';
    if (this.count >= MAX_TOOL_CALLS) return 'refused: the tool call limit is reached';
    this.count += 1;

    const key = `${call.name} ${JSON.stringify(call.input)}`;
    const known = this.answers.get(key);
    if (known !== undefined) return known;
    const result = await runReadTool(this.view, this.redactor, this.book, call.name, call.input);
    const answer = result.ok ? result.value : `refused: ${result.error.message}`;
    this.answers.set(key, answer);
    return answer;
  }
}
