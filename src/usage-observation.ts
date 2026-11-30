import { AsyncLocalStorage } from 'node:async_hooks';
import type { DocumentKind, UsageAct } from './usage-log.js';
export type UsageEdit = { act: UsageAct; documentKind: DocumentKind };
const edits = new AsyncLocalStorage<UsageEdit[]>();
/** Values come only from fixed publication sites, never document properties or paths. */
export const observeUsageEdits = <T>(target: UsageEdit[], work: () => T): T => edits.run(target, work);
export function publishedUsageEdit(act: UsageAct, documentKind: DocumentKind) { edits.getStore()?.push({ act, documentKind }); }
