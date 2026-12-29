import { clearCache } from '../../composition/create_cache.js';
import { EXIT_CLEAN, EXIT_ERROR } from '../exit_codes.js';
import type { CommandContext } from './context.js';

export async function runCacheClear(context: CommandContext): Promise<number> {
  const removed = await clearCache(process.env);
  if (removed === null) {
    context.writeError('guardrail: the cache database could not be cleared');
    return EXIT_ERROR;
  }
  context.write(`Removed ${removed} cached entries.\n`);
  return EXIT_CLEAN;
}
