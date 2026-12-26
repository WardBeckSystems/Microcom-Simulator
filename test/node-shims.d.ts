/**
 * The few Node APIs that the parity and venues-fresh tests use (the project has no @types/node; vitest runs the tests in Node).
 *
 * Why a separate file: TypeScript reads it for the types of the tests.
 */
declare module 'node:child_process' {
  export function execFileSync(file: string, commandArguments: string[], options?: { maxBuffer?: number; stdio?: string }): { toString(): string };
}
declare module 'node:fs' {
  export function existsSync(path: string): boolean;
  export function cpSync(from: string, to: string, options?: { recursive?: boolean }): void;
  export function mkdirSync(path: string): void;
  export function mkdtempSync(prefix: string): string;
  export function writeFileSync(path: string, data: string): void;
  export function readFileSync(path: string): Uint8Array;
  export function readFileSync(path: string, encoding: 'utf8'): string;
}
declare module 'node:crypto' {
  export function createHash(algorithm: 'sha256'): { update(text: string): { digest(encoding: 'hex'): string } };
}
declare const process: { env: Record<string, string | undefined> };
declare module 'node:os' { export function tmpdir(): string }
declare module 'node:path' {
  export function join(...path: string[]): string;
  export function resolve(...path: string[]): string;
}
/** Adds import.meta.dirname. Why: the tests find their fixtures with it. */
interface ImportMeta { readonly dirname: string }
