export interface CommandContext {
  readonly cwd: string;
  write(text: string): void;
  writeError(text: string): void;
}
