import { realpath } from 'node:fs/promises';
import { dirname, join, win32 } from 'node:path';
import { nativePath } from './platform.js';

/** Usage state is independent of the workspace-choice state on Windows. No fallback on refusal. */
export function defaultUsageParent(state: string, platform: NodeJS.Platform = process.platform, environment = process.env) {
  if (platform !== 'win32') return join(state, 'logs');
  const local = environment.LOCALAPPDATA;
  if (!local || !/^[a-z]:[\\/]/i.test(local) || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(local)) return undefined;
  try { const parent = win32.join(local, 'sekundanten', 'logs'); nativePath(parent, platform); return parent; }
  catch { return undefined; }
}

/** Use only Node's path resolution; an unreported remote mapping cannot be inferred. */
export async function validateUsageLocation(directory: string, platform: NodeJS.Platform = process.platform, canonical = realpath) {
  if (platform !== 'win32') return;
  nativePath(directory, platform);
  const parent = /^[a-z]:[\\/]/i.test(directory) ? win32.dirname : dirname;
  for (let path = directory; ; path = parent(path)) {
    try { nativePath(String(await canonical(path)), platform); return; }
    catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '') || parent(path) === path) throw error;
    }
  }
}
