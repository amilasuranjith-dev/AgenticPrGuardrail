import { RULES } from '../../core/rules/registry.js';
import { closest } from '../../domain/closest.js';
import { EXIT_CLEAN, EXIT_ERROR } from '../exit_codes.js';
import type { CommandContext } from './context.js';

export function runExplain(context: CommandContext, ruleId: string): number {
  const rule = RULES.get(ruleId);
  if (rule === undefined) {
    const near = closest(ruleId, [...RULES.keys()]);
    const hint = near === null ? '' : ` Did you mean "${near}"?`;
    context.writeError(`guardrail: unknown rule "${ruleId}".${hint}`);
    return EXIT_ERROR;
  }
  context.write(
    [
      `${rule.rule_id}: ${rule.title}`,
      `Severity: ${rule.default_severity}. Mode: ${rule.default_mode}.${rule.cwe.length > 0 ? ` ${rule.cwe.join(', ')}.` : ''}`,
      '',
      rule.message,
      '',
      `Fix: ${rule.remediation}`,
      '',
      rule.lesson,
      '',
    ].join('\n'),
  );
  return EXIT_CLEAN;
}
