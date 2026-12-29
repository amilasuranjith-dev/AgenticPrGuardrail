import type { Analyzer, AnalyzerInput, AnalyzerOutput } from '../../ports/analyzer.js';
import type { CallSummary, FileSummary, LineRange } from '../../ports/language_adapter.js';
import { matchAssignment, matchCall, type SinkMatch } from '../languages/sink_queries.js';
import { SINK_RULES } from '../rules/sink_rules.js';
import { CandidateList, symbolChanged, touches, type Place } from './candidates.js';
import { readValue, type Value } from './values.js';

export const SINK_ANALYZER_VERSION = '0.1.0';

/** How much a visible request value raises the estimate. */
const REQUEST_BOOST = 0.2;

interface Site extends LineRange {
  readonly symbol: string | null;
  /** What the sink looks like, for the reader and the fingerprint. */
  readonly label: string;
  readonly text: string;
  readonly match: SinkMatch;
}

/** Asks questions about dangerous calls. Its candidates are never findings and never block. */
export const sinkAnalyzer: Analyzer = {
  name: 'ast_analyzer',
  version: SINK_ANALYZER_VERSION,
  analyze(input: AnalyzerInput, signal: AbortSignal): Promise<AnalyzerOutput> {
    const list = new CandidateList();
    for (const file of input.files) {
      signal.throwIfAborted();
      analyzeFile(input, file, list);
    }
    return Promise.resolve({ candidates: list.ranked(), findings: [] });
  },
};

function sites(file: FileSummary): Site[] {
  const imports = new Set(file.imports.map((item) => item.specifier));
  const facts = { path: file.path, language: file.language, imports };
  const found: Site[] = [];

  for (const call of file.calls) {
    const match = matchCall(call, facts);
    if (match !== null) found.push(callSite(call, match));
  }
  for (const item of file.assignments) {
    const match = matchAssignment(item);
    if (match === null) continue;
    found.push({
      startLine: item.startLine,
      endLine: item.endLine,
      symbol: item.enclosingSymbol,
      label: item.target,
      text: `${item.target} = ${item.valueText}`,
      match,
    });
  }
  return found;
}

function callSite(call: CallSummary, match: SinkMatch): Site {
  return {
    startLine: call.startLine,
    endLine: call.endLine,
    symbol: call.enclosingSymbol,
    label: call.callee,
    text: `${call.callee}(${call.argumentTexts.join(', ')})`,
    match,
  };
}

function analyzeFile(input: AnalyzerInput, file: FileSummary, list: CandidateList): void {
  const changed = input.changedLines.get(file.path);
  if (changed === undefined) return;

  for (const site of sites(file)) {
    const { match } = site;
    // An assignment site may sit on the same line as the assignment that feeds it.
    const value = readValue(file, match.argument, site.symbol, site.startLine, match.sanitizers);
    if (value.constant || !meets(file, site, value)) continue;

    const inDiff = touches(changed.added, site);
    const sourceChanged = value.source !== null && touches(changed.added, value.source);
    if (!inDiff && !sourceChanged && !symbolChanged(input, file, site.symbol)) continue;

    const rule = SINK_RULES[match.ruleId];
    list.add(input.policy, {
      ruleId: match.ruleId,
      rule,
      path: file.path,
      symbol: site.symbol,
      sink: { startLine: site.startLine, endLine: site.endLine, text: site.text },
      source: sourceOf(site, value),
      prior: rule.prior + (value.request === null ? 0 : REQUEST_BOOST),
      inDiff,
    });
  }
}

function sourceOf(site: Site, value: Value): Place | null {
  const { source } = value;
  if (source !== null) {
    return { startLine: source.startLine, endLine: source.endLine, text: `${source.target} = ${source.valueText}` };
  }
  if (value.request === null) return null;
  return { startLine: site.startLine, endLine: site.endLine, text: value.request };
}

function meets(file: FileSummary, site: Site, value: Value): boolean {
  const { match } = site;
  const some = (pattern: RegExp): boolean => value.texts.some((text) => pattern.test(text));
  const joined = /\+|\$\{|%|\.format\(|\.concat\(|(?<![\w$])f["']/;

  switch (match.requirement) {
    case 'dynamic':
      return true;
    case 'request':
      return value.request !== null;
    case 'built':
      return value.request !== null || some(joined) || some(/\b(?:join|resolve)\(| \/ /);
    case 'code_text':
      return some(/<(?:str|sql|url)>/);
    case 'remote_address':
      return !value.texts.some((text) => hasFixedHost(file, site, text));
    case 'sql':
      if (match.rawQuery === true || some(/<sql>/)) return true;
      if (match.databaseReceiver !== true) return false;
      return (some(/<str>/) && some(joined)) || /^\w*(?:sql|query|stmt|statement)\w*$/i.test(match.argument);
  }
}

/** A literal address with a path, or a constant base followed by a path, keeps the host fixed. */
function hasFixedHost(file: FileSummary, site: Site, text: string): boolean {
  if (/^(?:[rRbBfF]{0,2}["'`])?<url>/.test(text)) return true;
  const base = /^[fF]?["'`]\$?\{([\w$.]+)\}<str>/.exec(text)?.[1] ?? /^([\w$.]+) \+ <str>/.exec(text)?.[1];
  return base !== undefined && readValue(file, base, site.symbol, site.startLine).constant;
}
