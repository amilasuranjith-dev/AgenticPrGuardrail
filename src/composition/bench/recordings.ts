import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { SecretRedactor } from '../../core/secrets/redactor.js';
import type { CompletionDraft } from '../../ports/llm_provider.js';
import type { ReplayRecordingEntry } from './types.js';

/** Each run draws a random data boundary, which must not change the key of a request. */
const BOUNDARY = /repository_data_[0-9a-f]{32}/g;

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const fields = Object.entries(value)
      .filter(([, field]) => field !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, field]) => `${JSON.stringify(key)}:${canonical(field)}`);
    return `{${fields.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** SHA 256 over the model, system text, messages and tools. Any change of prompt or context changes it. */
export function requestHash(draft: Pick<CompletionDraft, 'modelId' | 'systemText' | 'messages' | 'tools'>): string {
  const text = canonical({
    model: draft.modelId,
    system: draft.systemText,
    messages: draft.messages,
    tools: draft.tools,
  }).replace(BOUNDARY, 'repository_data_X');
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export class RecordingStore {
  private readonly entries: Map<string, ReplayRecordingEntry>;

  constructor(entries: readonly ReplayRecordingEntry[] = []) {
    this.entries = new Map(entries.map((entry) => [entry.hash, entry]));
  }

  get(hash: string): ReplayRecordingEntry | undefined {
    return this.entries.get(hash);
  }

  add(entry: ReplayRecordingEntry): void {
    this.entries.set(entry.hash, entry);
  }

  /** Sorted by hash, so the same recordings always give the same file. */
  list(): ReplayRecordingEntry[] {
    return [...this.entries.values()].sort((a, b) => (a.hash < b.hash ? -1 : 1));
  }
}

/** A missing file is an empty store: every request then fails as not recorded. */
export async function loadRecordings(file: string): Promise<RecordingStore> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return new RecordingStore();
    throw error;
  }
  const parsed = JSON.parse(text) as { version?: unknown; entries?: unknown };
  if (parsed.version !== 1 || !Array.isArray(parsed.entries)) {
    throw new Error('the recording file has an unknown format');
  }
  return new RecordingStore(parsed.entries as ReplayRecordingEntry[]);
}

/** Refuses to write anything that the secret redactor would change. */
export function serializeRecordings(store: RecordingStore): string {
  const text = `${JSON.stringify({ version: 1, entries: store.list() }, null, 2)}\n`;
  const redacted = new SecretRedactor().redact({ text, origin: 'recordings' });
  if (!redacted.ok || redacted.value.text !== text) {
    throw new Error('the recordings look like they hold a secret, so they are not saved');
  }
  return text;
}

export async function saveRecordings(file: string, store: RecordingStore): Promise<void> {
  const text = serializeRecordings(store);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text, 'utf8');
}
