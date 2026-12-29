import { SUBMIT_VERDICT } from '../../core/context/tools.js';
import type { Oracle } from './replay_provider.js';

const CANDIDATE = /Candidate (C[0-9a-f]+) \([A-Z_]+\)\./g;
const ROW = /^([LC]\d{4,6}) \d+\| (.*)$/gm;

/**
 * The scripted stand in for a model. It confirms every candidate and quotes a real line.
 * It never reads the case labels, so a wrong candidate stays a false positive. This measures
 * the analyzers and the pipeline, not the judgement of a model.
 */
export const confirmingOracle: Oracle = (draft) => {
  const first = draft.messages[0];
  const text = first?.role === 'user' ? first.text : '';
  const starts = [...text.matchAll(CANDIDATE)];

  const toolCalls = starts.map((match, index) => {
    const block = text.slice(match.index, starts[index + 1]?.index ?? text.length);
    const rows = [...block.matchAll(ROW)]
      .map((row) => ({ id: row[1] ?? '', text: (row[2] ?? '').trim() }))
      .filter((row) => row.text.length >= 3);
    const row = rows.find((each) => each.id.startsWith('L')) ?? rows[0];
    return {
      id: `call_${index + 1}`,
      name: SUBMIT_VERDICT.name,
      input: {
        candidate_id: match[1] ?? '',
        verdict: row === undefined ? 'uncertain' : 'confirmed',
        reason: 'Scripted replay verdict: the candidate is accepted as the analyzer reported it.',
        evidence: row === undefined ? [] : [{ anchor_id: row.id, role: 'sink', quote: row.text.slice(0, 200) }],
        checked_locations: [],
        remediation_summary: 'Validate the input or add the missing check before this operation.',
      },
    };
  });

  const inputTokens = Math.ceil((draft.systemText.length + text.length) / 3);
  return { toolCalls, outputJson: null, stopReason: 'tool_call', inputTokens, outputTokens: 120 * toolCalls.length };
};
