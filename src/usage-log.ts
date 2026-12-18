import { publishGuardedFile } from './publication.js';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { acquireUsageLock } from './usage-lock.js';
import { validateUsageLocation } from './usage-location.js';
import { lstat, open, readdir, rename, rmdir, unlink } from 'node:fs/promises';
import { join, dirname, basename, isAbsolute } from 'node:path';
import { z } from 'zod';
import { canonical, openRegular, sameIdentity, verifyRegular, withinPath, pathAncestors, verifyComponent } from './platform.js';
import { loggedTools } from './workspace-logs.js';
import { notesRefusalTexts } from './notes-texts.js';
import { initOutcomes } from './diagnostics.js';
import { refusalTexts, workspaceReadTexts } from './person-texts.js';
import { usageLines } from './usage-export.js';
import { publicationTemporary } from './publication-temporary.js';

export const usageLimits = { segmentBytes: 512 * 1024, parentBytes: 16 * 1024 * 1024, maxAgeDays: 30 } as const;
export const usageExportFile = 'usage-export.jsonl';
export const usageExportSchema = z.strictObject({ status: z.enum(['exported', 'empty', 'truncated', 'failed']),
  file: z.literal(usageExportFile), entries: z.number().int().nonnegative() });
export type UsageExport = z.infer<typeof usageExportSchema>;
export const documentWritingTools = ['own_work_create', 'own_work_commit', 'material_add_sek', 'init_context_sek', 'init_course', 'init_workspace_sek',
  'memo_add_sek', 'ai_request_done_sek', 'ai_request_drop_sek'] as const;
export const documentKinds = ['own-work', 'material', 'template', 'method', 'riktning-kontext', 'manifest', 'unknown'] as const;
export const clients = ['claude-desktop', 'nova', 'unknown'] as const;
// Exact MCP name evidenced by tests/consumer-routes.test.mjs; labels are never consulted.
export const usageClient = (name: string) => name === 'NOVA' ? 'nova' as const : 'unknown' as const;
export const codes = new Set(['USAGE_REMOVAL_UNCONFIRMED', 'USAGE_LOG_STOPPED', 'USAGE_UNAVAILABLE', 'USAGE_CHOICE_EXPIRED', 'OK', 'INTERNAL_ERROR', 'INVALID_INPUT', 'unknown_tool', 'UNKNOWN', ...initOutcomes,
  ...Object.keys(refusalTexts), ...Object.keys(workspaceReadTexts), ...Object.keys(notesRefusalTexts),
  'SAVED', 'MEMO_PARTIAL', 'OPERATION_CONFLICT', 'JOURNAL_CAPACITY', 'WORKSPACE_BINDING_CHANGED', 'REVISION_UNAVAILABLE']);
const base = { at: z.iso.datetime({ precision: 3 }), kind: z.string(), session: z.uuid(), route: z.enum(['client', 'shell']),
  client: z.enum(clients), serviceVersion: z.string().regex(/^\d+\.\d+\.\d+$/) };
export const usageRowSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...base, kind: z.literal('connection.open') }),
  z.strictObject({ ...base, kind: z.literal('connection.close'), end: z.enum(['closed', 'lost', 'stopped', 'unknown']), calls: z.number().int().nonnegative() }),
  z.strictObject({ ...base, kind: z.literal('call'), tool: z.enum(loggedTools), outcome: z.enum(['ok', 'error']),
    code: z.string().refine(code => codes.has(code)), durationMs: z.number().finite().nonnegative(), resultBytes: z.number().int().nonnegative() }),
  z.strictObject({ ...base, kind: z.literal('edit'), act: z.enum(['added', 'changed', 'moved', 'deleted']), documentKind: z.enum(documentKinds) }),
]).refine(row => row.kind !== 'edit' && !(row.kind === 'call' && documentWritingTools.some(tool => tool === row.tool)) || row.at.endsWith(':00.000Z'));
export type UsageRow = z.infer<typeof usageRowSchema>;
export type UsageEnd = Extract<UsageRow, { kind: 'connection.close' }>['end'];
export type UsageAct = Extract<UsageRow, { kind: 'edit' }>['act'];
export type DocumentKind = typeof documentKinds[number];
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const processFolder = new RegExp(`^${uuid}$`);
const segmentName = new RegExp(`^usage-${uuid}\\.jsonl$`);
const legacyLockName = new RegExp(`^(?:\\.usage-lock|\\.usage-(?:owner|retired)-${uuid}|\\.usage-recover-[0-9]+-[0-9]+)$`);
const pendingName = new RegExp(`^\\.usage-pending-${uuid}$`);
const exportTemporary = (name: string) => publicationTemporary(name, usageExportFile);
class UnsafeUsageFile extends Error {}

/** Legacy expiry and retirement only; all mutations share the existing parent lock. */
export class UsageStore {
  private pending: Promise<unknown> = Promise.resolve();
  private readonly limits = usageLimits;
  constructor(readonly directory: string, readonly parent: string,
    private readonly check: () => Promise<void> = async () => {}, private readonly now = Date.now,
    private readonly lock: typeof acquireUsageLock = acquireUsageLock) {}

  private queue<T>(work: () => Promise<T>): Promise<T> {
    const result = this.pending.then(work); this.pending = result.catch(() => undefined); return result;
  }
  private async boundaries() {
    await this.check();
    await validateUsageLocation(this.parent); await validateUsageLocation(this.directory);
    if (!withinPath(this.parent, this.directory)) throw Error('Usage directory outside parent');
    await canonical(this.parent, true); await canonical(this.directory, true);
    for (const path of new Set([this.parent, this.directory])) {
      const stat = await lstat(path, { bigint: true }).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
      if (stat && (!stat.isDirectory() || stat.isSymbolicLink() || process.platform !== 'win32' &&
          (stat.uid !== BigInt(process.getuid!()) || stat.mode & 0o077n))) throw Error('Unsafe usage directory');
    }
  }
  private async read(path: string, maximum: number): Promise<Buffer> {
    const file = await openRegular(path, false, true);
    try {
      const stat = await verifyRegular(path, file);
      if (stat.size > BigInt(maximum) || stat.nlink !== 1n ||
          process.platform !== 'win32' && (stat.uid !== BigInt(process.getuid!()) || stat.mode & 0o077n)) throw new UnsafeUsageFile('Unsafe usage file');
      return await file.readFile();
    } finally { await file.close(); }
  }
  /** The existing writer backend releases ownership on process death; the empty file stays. */
  private async locked<T>(work: (verify: () => Promise<void>) => Promise<T>): Promise<T | undefined> {
    await this.boundaries();
    if (!await lstat(this.parent).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; })) return undefined;
    const parent = await lstat(this.parent, { bigint: true });
    if (!parent.isDirectory() || parent.isSymbolicLink() || process.platform !== 'win32' &&
        (parent.uid !== BigInt(process.getuid!()) || parent.mode & 0o077n)) throw Error('Unsafe usage parent');
    let release: Awaited<ReturnType<typeof acquireUsageLock>>;
    try {
      release = await this.lock(join(this.parent, '.usage.lock'), { budgetMs: 1000 });
    } catch {
      throw Object.assign(Error('Usage maintenance busy'), { code: 'USAGE_UNAVAILABLE' });
    }
    try {
      await this.boundaries();
      if (!sameIdentity(parent, await lstat(this.parent, { bigint: true }))) throw Error('Changed usage parent');
      await release.verify();
      return await work(async () => { await release.verify(); });
    } finally { await release(); }
  }
  private async removeLegacyLocks() {
    for (const name of await readdir(this.parent)) {
      if (!legacyLockName.test(name)) continue;
      try {
        const path = join(this.parent, name), stat = await lstat(path);
        if (!stat.isDirectory() || stat.isSymbolicLink() || this.now() - stat.mtimeMs <= 3600_000) continue;
        // Do not recurse or follow links; unexpected contents leave the directory alone.
        const entries = await readdir(path);
        if (entries.some(entry => entry !== 'owner')) continue;
        if (entries.includes('owner')) {
          const owner = await lstat(join(path, 'owner'));
          if (!owner.isFile() && !owner.isSymbolicLink()) continue;
          await unlink(join(path, 'owner'));
        }
        await rmdir(path);
      } catch { /* Skip a raced or inaccessible entry; retry it on the next pass. */ }
    }
  }
  private async replace(path: string, rows: UsageRow[]) {
    if (!rows.length) { await unlink(path); return; }
    const temporary = join(dirname(path), `.usage-pending-${randomUUID()}`);
    const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    try {
      await file.writeFile(rows.map(row => JSON.stringify(row) + '\n').join(''));
      await file.sync(); await file.close();
      await this.boundaries(); await rename(temporary, path);
    } finally { await file.close().catch(() => {}); await unlink(temporary).catch(() => {}); }
  }
  private async directories(): Promise<string[]> {
    const directories = [this.parent];
    for (const entry of await readdir(this.parent, { withFileTypes: true }))
      if (entry.isDirectory() && processFolder.test(entry.name)) directories.push(join(this.parent, entry.name));
    return directories;
  }
  private async expireSegments() {
    for (const directory of await this.directories()) {
      await canonical(directory, true);
      for (const entry of await readdir(directory, { withFileTypes: true }).catch(error => {
        if (error.code === 'ENOENT') return []; throw error;
      })) {
        const path = join(directory, entry.name);
        if ((pendingName.test(entry.name) || exportTemporary(entry.name)) &&
            (entry.isFile() || entry.isSymbolicLink())) { await unlink(path); continue; }
        if (!segmentName.test(entry.name) || entry.isDirectory()) continue;
        const stat = await lstat(path, { bigint: true });
        if (!stat.isFile() || stat.nlink !== 1n || stat.size > BigInt(this.limits.segmentBytes) || process.platform !== 'win32' &&
            (stat.uid !== BigInt(process.getuid!()) || stat.mode & 0o077n)) { await unlink(path); continue; }
        let content: Buffer;
        try { content = await this.read(path, this.limits.segmentBytes); }
        catch (error) {
          if (!(error instanceof UnsafeUsageFile)) throw error;
          await unlink(path); continue;
        }
        let oldRows: UsageRow[];
        try { oldRows = content.toString('utf8').split('\n').filter(Boolean).map(line => usageRowSchema.parse(JSON.parse(line))); }
        catch { await unlink(path); continue; }
        const rows = oldRows.filter(row => Date.parse(row.at) >= this.now() - this.limits.maxAgeDays * 86400_000);
        if (!rows.length) { await unlink(path); continue; }
        if (rows.length !== oldRows.length) await this.replace(path, rows);
      }
    }
    const parent = await verifyComponent(this.parent);
    await this.expireExport().catch(() => undefined);
    await this.boundaries();
    if (!sameIdentity(parent, await verifyComponent(this.parent))) throw Error('Changed usage folder');
  }
  private async expireExport() {
    const path = join(this.parent, usageExportFile);
    const before = await lstat(path, { bigint: true }).catch(error => {
      if (error.code === 'ENOENT') return undefined; throw error;
    });
    if (!before) return;
    const parent = await verifyComponent(this.parent);
    const verify = async () => {
      await this.boundaries();
      if (!sameIdentity(parent, await verifyComponent(this.parent)) || !sameIdentity(before, await lstat(path, { bigint: true })))
        throw Error('Changed usage export');
    };
    let values: { at: number; bytes: Buffer }[];
    if (!before.isDirectory() && (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n ||
        before.size > BigInt(usageLimits.parentBytes) || process.platform !== 'win32' &&
        (before.uid !== BigInt(process.getuid!()) || before.mode & 0o077n))) {
      await verify(); await unlink(path); return;
    }
    const content = await this.read(path, usageLimits.parentBytes);
    try { values = [...usageLines(content, value => usageRowSchema.parse(value))]; }
    catch { await verify(); await unlink(path); return; }
    const rows = values.filter(value => value.at >= this.now() - this.limits.maxAgeDays * 86400_000);
    if (rows.length === values.length) return;
    await verify();
    if (!rows.length) { await unlink(path); return; }
    let published = false;
    await publishGuardedFile(path, Buffer.concat(rows.map(value => value.bytes)), { replace: true,
      temporarySuffix: Buffer.from(usageExportFile).toString('base64url'), verify: async () => { if (!published) await verify(); },
      renamed: () => { published = true; } });
  }
  /** Expiry only: an absent parent stays absent; no usage row or folder is created. */
  maintain(): Promise<void> {
    return this.queue(async () => {
      try { await this.locked(async () => { await this.removeLegacyLocks(); await this.expireSegments(); }); }
      catch (error) { if ((error as { code?: string }).code !== 'USAGE_UNAVAILABLE') throw error; }
    });
  }
  /** Retire exact recognised private usage files from an earlier default. */
  retire(): Promise<void> {
    return this.queue(async () => {
      await this.locked(async verifyLock => {
        const guards = new Map<string, Awaited<ReturnType<typeof verifyComponent>>>();
        for (const path of pathAncestors(this.parent)) guards.set(path, await verifyComponent(path));
        const privateEntry = (stat: Awaited<ReturnType<typeof verifyComponent>>) => process.platform === 'win32' ||
          stat.uid === BigInt(process.getuid!()) && !(stat.mode & 0o077n);
        const directories = [this.parent];
        for (const entry of await readdir(this.parent, { withFileTypes: true })) {
          if (!processFolder.test(entry.name) || !entry.isDirectory() || entry.isSymbolicLink()) continue;
          const path = join(this.parent, entry.name), stat = await verifyComponent(path);
          if (!privateEntry(stat)) continue;
          guards.set(path, stat); directories.push(path);
        }
        const verify = async () => {
          await verifyLock(); await this.boundaries();
          for (const [path, before] of guards) {
            const current = await verifyComponent(path);
            if (!current.isDirectory() || !sameIdentity(before, current)) throw Error('Changed retired usage folder');
            if (withinPath(this.parent, path) && !privateEntry(current)) throw Error('Unsafe retired usage folder');
          }
        };
        const removeFile = async (path: string) => {
          const file = await openRegular(path, false, true);
          let identity: Awaited<ReturnType<typeof verifyComponent>>;
          try {
            const before = await verifyRegular(path, file);
            if (!privateEntry(before) || before.nlink !== 1n) throw Error('Unsafe retired usage file');
            await verify();
            if (!sameIdentity(before, await verifyRegular(path, file))) throw Error('Changed retired usage file');
            identity = before;
          } finally { await file.close(); }
          await verify();
          const current = await verifyComponent(path);
          if (!current.isFile() || !privateEntry(current) || current.nlink !== 1n || !sameIdentity(identity, current))
            throw Error('Changed retired usage file');
          await unlink(path);
        };
        for (const directory of directories) for (const name of await readdir(directory)) {
          if (!segmentName.test(name) && !pendingName.test(name) && !exportTemporary(name) &&
              !legacyLockName.test(name) && name !== usageExportFile) continue;
          try {
            const path = join(directory, name), stat = await verifyComponent(path);
            if (legacyLockName.test(name) && stat.isDirectory() && privateEntry(stat)) {
              guards.set(path, stat);
              const names = await readdir(path);
              if (names.some(name => name !== 'owner')) continue;
              if (names.length) await removeFile(join(path, 'owner'));
              await verify(); await rmdir(path); guards.delete(path);
            } else await removeFile(path);
          } catch { /* Preserve unsafe or inaccessible entries; retry at the next start. */ }
        }
      });
    });
  }

  /** Refusal cleanup also removes unsafe recognised links without following them. */
  remove(): Promise<void> {
    return this.queue(async () => {
      await this.locked(async () => {
        for (const directory of await this.directories()) {
          await canonical(directory, true);
          for (const entry of await readdir(directory).catch(error => { if (error.code === 'ENOENT') return []; throw error; })) {
            if (!segmentName.test(entry) && !pendingName.test(entry) && !exportTemporary(entry) && entry !== usageExportFile) continue;
            const path = join(directory, entry), stat = await lstat(path);
            if (!stat.isFile() && !stat.isSymbolicLink()) throw Error('Unsafe usage segment');
            await unlink(path);
          }
        }
      });
    });
  }
}

const provisionSchema = z.strictObject({ format: z.literal(1), onePerson: z.literal(true), logParent: z.string() });
const choiceSchema = z.strictObject({ format: z.literal(1), parent: z.string(), status: z.enum(['confirmed', 'refused']) });

/** Read the old box configuration solely to locate retained rows and honour a durable refusal. */
class LegacyBoxUsage {
  private parent: string | undefined;
  constructor(private readonly stateDirectory: string, private readonly directory: string,
    private readonly checkParent: (parent: string) => Promise<void>) {}
  private async json(path: string) {
    await canonical(path);
    const file = await openRegular(path, false, true);
    try {
      const stat = await verifyRegular(path, file);
      if (stat.size > 4096n || stat.nlink !== 1n || process.platform !== 'win32' &&
          (stat.uid !== BigInt(process.getuid!()) || stat.mode & 0o077n)) throw Error('Unsafe usage configuration');
      return JSON.parse(await file.readFile('utf8'));
    } finally { await file.close(); }
  }
  async logParent(): Promise<string | undefined> {
    try {
      const provision = provisionSchema.parse(await this.json(join(this.stateDirectory, 'usage-log-provision.json')));
      if (!isAbsolute(provision.logParent)) return undefined;
      const parent = await canonical(provision.logParent);
      if (parent !== provision.logParent || dirname(this.directory) !== parent ||
          !processFolder.test(basename(this.directory)) || !withinPath(parent, this.directory)) return undefined;
      await this.checkParent(parent);
      if (this.parent && this.parent !== parent) return undefined;
      return this.parent = parent;
    } catch { return undefined; }
  }
  async refused(): Promise<boolean> {
    const parent = await this.logParent();
    if (!parent) return false;
    try {
      const choice = choiceSchema.parse(await this.json(join(this.stateDirectory, 'usage-log-choice.json')));
      return choice.parent === parent && choice.status === 'refused';
    } catch { return false; }
  }
}

/** Temporary legacy clean-up: remove in a later version once no old row can remain. */
export async function cleanUpLegacyUsage({ parent, directory, boxStateDirectory }: {
  parent: string | undefined; directory: string; boxStateDirectory?: string;
}, check: (folder: string) => Promise<void> = async () => {}, now = Date.now): Promise<void> {
  try {
    const box = boxStateDirectory === undefined ? undefined : new LegacyBoxUsage(boxStateDirectory, directory, check);
    if (box) parent = await box.logParent();
    if (!parent) return;
    const refused = await box?.refused();
    const selectedParent = parent;
    const store = new UsageStore(directory, selectedParent, async () => { await check(selectedParent); await check(directory); }, now);
    if (refused) await store.remove(); else await store.maintain();
  } catch { /* Startup expiry is best effort and never changes service admission. */ }
}
