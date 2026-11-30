import { AsyncLocalStorage } from 'node:async_hooks';
import { isAbsolute, relative } from 'node:path';

export type ConfirmedWrites = Map<string, Set<string>>;
const observations = new AsyncLocalStorage<ConfirmedWrites>();
export function observeConfirmedWrites<T>(writes: ConfirmedWrites, work: () => T): T { return observations.run(writes, work); }
/** Internal observation only, after confirmation. It is never a request field or part of a reply. */
export function confirmedRegisterWrite(root: string, path: string) {
  const observed = observations.getStore();
  if (!observed) return;
  const locator = (isAbsolute(path) ? relative(root, path) : path).split('\\').join('/').normalize('NFC');
  if (!locator || locator.split('/').some(part => !part || part === '.' || part === '..')) return;
  let paths = observed.get(root);
  if (!paths) { paths = new Set(); observed.set(root, paths); }
  paths.add(locator);
}
