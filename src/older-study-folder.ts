import { opendir } from 'node:fs/promises';
import { join } from 'node:path';
import { isUuid } from './own-work-document.js';
import { isOlderSaveRecord } from './journal-record.js';
import { openRegular, sameIdentity, verifyComponent, verifyRegular, type Identity } from './platform.js';

export const studyFolderRecordLimit = 32;
export const studyFolderRecordBytes = 64 * 1024;
export type SaveRecordAge = 'current' | 'older' | 'unknown';
const judgements = new Map<string, { checkedAt: number; result?: SaveRecordAge; pending: Promise<SaveRecordAge> }>();

/** A bounded read-only hint, never a migration or proof that saving will succeed. */
export async function inspectStudyFolder(root: string, binding = '', { readOnly = false }: { readOnly?: boolean } = {}): Promise<SaveRecordAge> {
  try {
    const identity = await verifyComponent(root);
    const key = JSON.stringify([root, binding, String(identity.dev), String(identity.ino), readOnly]), now = Date.now();
    const previous = judgements.get(key);
    if (previous && (previous.result === undefined || previous.result === 'older' || now - previous.checkedAt < 60_000)) return previous.pending;
    const entry: { checkedAt: number; result?: SaveRecordAge; pending: Promise<SaveRecordAge> } = {
      checkedAt: now, pending: inspectRecords(root, identity, readOnly),
    };
    judgements.set(key, entry);
    entry.pending = entry.pending.then(result => { entry.result = result; return result; });
    return entry.pending;
  } catch { return 'unknown'; }
}

async function inspectRecords(root: string, identity: Identity, readOnly: boolean): Promise<SaveRecordAge> {
  let read = 0, visited = 0, unknown = false;
  try {
    for (const part of ['_system', '_system/own-work']) {
      try { if (!(await verifyComponent(join(root, part))).isDirectory()) return 'unknown'; }
      catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'current' : 'unknown'; }
    }
    for (const [folder, unversioned] of [['created', 'creation'], ['journal', 'change'], ['material', undefined]] as const) {
      const path = join(root, '_system/own-work', folder);
      try {
        if (!(await verifyComponent(path)).isDirectory()) { unknown = true; continue; }
        const entries = await opendir(path);
        for await (const entry of entries) {
          if (++visited > 128) return 'unknown';
          if (!entry.name.endsWith('.json') || !isUuid(entry.name.slice(0, -5))) continue;
          if (read >= studyFolderRecordLimit) return 'unknown';
          read++;
          try {
            const pathname = join(path, entry.name), file = await openRegular(pathname, false, true);
            let record: unknown;
            try {
              const stat = await file.stat();
              if (readOnly && stat.nlink !== 1 || stat.size > studyFolderRecordBytes) { unknown = true; continue; }
              const bytes = Buffer.alloc(studyFolderRecordBytes + 1);
              let used = 0;
              while (used < bytes.length) {
                const next = await file.read(bytes, used, bytes.length - used, null);
                if (!next.bytesRead) break;
                used += next.bytesRead;
              }
              if (used > studyFolderRecordBytes) { unknown = true; continue; }
              const after = await verifyRegular(pathname, file);
              if (readOnly && after.nlink !== 1n) { unknown = true; continue; }
              record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, used)));
            } finally { await file.close(); }
            if (!sameIdentity(identity, await verifyComponent(root))) return 'unknown';
            if (isOlderSaveRecord(record, unversioned)) return 'older';
            if (!record || typeof record !== 'object' || !('format' in record) || record.format !== 2) unknown = true;
          } catch { unknown = true; }
        }
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') unknown = true; }
    }
    return unknown ? 'unknown' : 'current';
  } catch { return 'unknown'; }
}
