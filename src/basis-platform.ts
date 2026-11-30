import type { BigIntStats } from 'node:fs';
import { createRequire } from 'node:module';

type Directory = { path: string; dev: bigint; ino: bigint };
type BasisPlatform = {
  COMMON_PERSON_TEXTS: Record<'codes' | 'contextCodes' | 'initDetails' | 'questions', Record<string, { sv: string; en: string }>>;
  languageTag(value: unknown): value is string;
  readPointer(stateDir: string, allowedRoot: string, marker: string): Promise<{ ok: boolean; code: string }>;
  checkWindowsPath(path: string): void;
  windowsName(name: string): boolean;
  failureDetail(error: { code: string }, config: object): { message?: string };
  directory(path: string): Promise<Directory>;
  still(guards: Directory[]): Promise<void>;
  noLinks(path: string, missingLeaf?: boolean): Promise<void>;
  stat(path: string): Promise<BigIntStats | null>;
  isOsNoise(name: string): boolean;
};

const requireBasis = createRequire(import.meta.url);
let installed: BasisPlatform | undefined;
/** Load only when needed: POSIX readers and verifiers do not require workspace setup. */
export function basisPlatform(): BasisPlatform {
  return installed ??= requireBasis('../vendor/init-basis/basis.mjs') as BasisPlatform;
}
