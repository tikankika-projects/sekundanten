import fs from 'node:fs/promises';
import { basename, dirname } from 'node:path';

/** Match only the selected leaf in the expected parent, including a held Linux parent. */
export async function destinationMatches(candidate, destination, acceptsName = name => name === basename(destination)) {
  const pathname = String(candidate);
  if (!acceptsName(basename(pathname))) return false;
  if (dirname(pathname) === dirname(destination)) return true;
  if (!/^\/proc\/self\/fd\/\d+\/[^/]+$/.test(pathname)) return false;
  const [held, expected] = await Promise.all([fs.stat(dirname(pathname)), fs.stat(dirname(destination))]);
  return held.isDirectory() && expected.isDirectory() && held.dev === expected.dev && held.ino !== 0 && held.ino === expected.ino;
}
