/** The entry of the bundled action. */
import { runAction } from './run.js';

try {
  process.exitCode = await runAction({
    env: process.env,
    write: (text) => void process.stdout.write(text),
    writeError: (message) => void process.stderr.write(`${message}\n`),
  });
} catch (error) {
  const name = error instanceof Error ? error.name : 'unknown';
  process.stderr.write(`guardrail: the run did not finish (${name}).\n`);
  process.exitCode = 2;
}
