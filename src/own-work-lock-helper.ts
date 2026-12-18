import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));

/** Normal builds use their copied helper; tsc-only checkouts use the source helper. */
export function ownWorkLockHelperPath(): string {
  return join(packageRoot, lstatSync(join(packageRoot, 'dist/build.json'), { throwIfNoEntry: false })
    ? 'dist/own-work-lock.py' : 'src/own-work-lock.py');
}
