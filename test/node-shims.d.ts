/**
 * The few Node APIs that the parity and venues-fresh tests use (the project has no @types/node; vitest runs the tests in Node).
 *
 * Why a separate file: TypeScript reads it for the types of the tests.
 */
declare module 'node:child_process' {
  export function execFileSync(file: string, args: string[], opts?: { maxBuffer?: number; stdio?: string }): { toString(): string };
}
declare module 'node:fs' {
  export function existsSync(p: string): boolean;
  export function cpSync(from: string, to: string, opts?: { recursive?: boolean }): void;
  export function mkdtempSync(prefix: string): string;
  export function writeFileSync(p: string, data: string): void;
  export function readFileSync(p: string): Uint8Array;
  export function readFileSync(p: string, enc: 'utf8'): string;
}
declare module 'node:crypto' {
  export function createHash(alg: 'sha256'): { update(s: string): { digest(enc: 'hex'): string } };
}
declare const process: { env: Record<string, string | undefined> };
declare module 'node:os' { export function tmpdir(): string }
declare module 'node:path' {
  export function join(...p: string[]): string;
  export function resolve(...p: string[]): string;
}
/** Adds import.meta.dirname. Why: the tests find their fixtures with it. */
interface ImportMeta { readonly dirname: string }
