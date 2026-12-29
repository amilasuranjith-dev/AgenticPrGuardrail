/** Events carry counts and names only, never source code or secrets. */
export interface GuardrailEvent {
  readonly name: string;
  readonly atMs: number;
  readonly fields: Readonly<Record<string, string | number | boolean>>;
}

export interface EventSink {
  emit(event: GuardrailEvent): void;
}
