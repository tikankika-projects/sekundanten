import { publishGuardedFile } from './publication.js';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { acquireUsageLock } from './usage-lock.js';
import { validateUsageLocation } from './usage-location.js';
import { lstat, mkdir, open, readdir, rename, rmdir, unlink } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { z } from 'zod';
import { canonical, openRegular, sameIdentity, verifyRegular, withinPath, pathAncestors, verifyComponent } from './platform.js';
import { loggedTools } from './workspace-logs.js';
import { initOutcomes } from './diagnostics.js';
import { refusalTexts, workspaceReadTexts } from './person-texts.js';
import { BoxUsageRefused } from './usage-box.js';
import { usageLines, UsageExportRows } from './usage-export.js';
import { publicationTemporary } from './publication-temporary.js';

export const usageLimits = { segmentBytes: 512 * 1024, parentBytes: 16 * 1024 * 1024, maxAgeDays: 30 } as const;
export const usageExportFile = 'usage-export.jsonl';
export const usageExportSchema = z.strictObject({ status: z.enum(['exported', 'empty', 'truncated', 'failed']),
  file: z.literal(usageExportFile), entries: z.number().int().nonnegative() });
export type UsageExport = z.infer<typeof usageExportSchema>;
type Limits = { segmentBytes: number; parentBytes: number; maxAgeDays: number };
export const documentWritingTools = ['own_work_create', 'own_work_commit', 'material_add_sek', 'init_context_sek', 'init_course', 'init_workspace_sek'] as const;
export const documentKinds = ['own-work', 'material', 'template', 'method', 'riktning-kontext', 'manifest', 'unknown'] as const;
const clients = ['claude-desktop', 'nova', 'unknown'] as const;
// Exact MCP name evidenced by tests/consumer-routes.test.mjs; labels are never consulted.
export const usageClient = (name: string) => name === 'NOVA' ? 'nova' as const : 'unknown' as const;
const codes = new Set(['USAGE_REMOVAL_UNCONFIRMED', 'USAGE_LOG_STOPPED', 'USAGE_UNAVAILABLE', 'USAGE_CHOICE_EXPIRED', 'OK', 'INTERNAL_ERROR', 'INVALID_INPUT', 'unknown_tool', 'UNKNOWN', ...initOutcomes,
  ...Object.keys(refusalTexts), ...Object.keys(workspaceReadTexts)]);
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
type Segment = { path: string; bytes: number; oldest: number };
type Status = 'recorded' | 'unavailable';
class UnsafeUsageFile extends Error {}

/** Private content-free segments. All writers and maintenance share one parent mutex. */
export class UsageStore {
  private pending: Promise<unknown> = Promise.resolve();
  private maintenanceAt: number | undefined;
  private reminderRetryAt = 0;
  private current = `usage-${randomUUID()}.jsonl`;
  constructor(readonly directory: string, readonly parent: string, private readonly permitted: () => Promise<boolean>,
    private readonly check: () => Promise<void> = async () => {}, private readonly now = Date.now,
    private readonly limits: Limits = usageLimits, private readonly lock: typeof acquireUsageLock = acquireUsageLock) {}

  private queue<T>(work: () => Promise<T>): Promise<T> {
    const result = this.pending.then(work); this.pending = result.catch(() => undefined); return result;
  }
  async canRecord(): Promise<boolean> {
    try { return await this.permitted(); }
    catch (error) { if (error instanceof BoxUsageRefused) return false; throw error; }
  }
  async flush(): Promise<void> { await this.pending; }
  /** A requested local snapshot; reading retained rows does not require logging to be enabled. */
  export(): Promise<UsageExport> {
    return this.queue(async () => {
      const empty: UsageExport = { status: 'empty', file: usageExportFile, entries: 0 };
      try {
        return await this.locked(false, async verifyLock => {
          const directories = new Map<string, Awaited<ReturnType<typeof verifyComponent>>>();
          const roots = pathAncestors(this.parent);
          for (const path of roots) directories.set(path, await verifyComponent(path));
          const files = new Map<string, Awaited<ReturnType<typeof verifyComponent>>>();
          const verifyDirectories = async (paths: Iterable<string> = directories.keys()) => {
            await verifyLock();
            await this.boundaries();
            for (const path of paths) {
              const before = directories.get(path)!;
              const current = await verifyComponent(path);
              if (!current.isDirectory() || !sameIdentity(before, current)) throw Error('Changed usage folder');
            }
          };
          const verifyFile = async (path: string, before: Awaited<ReturnType<typeof verifyComponent>>) => {
            const current = await verifyComponent(path);
            if (!sameIdentity(before, current) || current.size !== before.size || current.mtimeNs !== before.mtimeNs ||
                  current.ctimeNs !== before.ctimeNs || current.nlink !== 1n || current.mode !== before.mode)
              throw Error('Changed usage file');
          };
          const verify = async () => {
            await verifyDirectories();
            for (const [path, before] of files) await verifyFile(path, before);
          };
          const destination = join(this.parent, usageExportFile);
          const previous = await lstat(destination, { bigint: true }).catch(error => {
            if (error.code === 'ENOENT') return undefined; throw error;
          });
          if (previous) {
            // Validate the old destination without using its rows as snapshot input.
            await this.read(destination, usageLimits.parentBytes);
            files.set(destination, previous);
          }
          const paths = [this.parent];
          for (const entry of (await readdir(this.parent, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
            if (!processFolder.test(entry.name)) continue;
            if (!entry.isDirectory() || entry.isSymbolicLink()) throw Error('Unsafe usage process folder');
            const path = join(this.parent, entry.name), current = await verifyComponent(path);
            if (process.platform !== 'win32' && (current.uid !== BigInt(process.getuid!()) || current.mode & 0o077n))
              throw Error('Unsafe usage process folder');
            directories.set(path, current); paths.push(path);
          }
          type SourceRow = { path: string; start: number; end: number; terminated: boolean };
          const candidates = new UsageExportRows<SourceRow>(Math.min(usageLimits.parentBytes, this.limits.parentBytes));
          const cutoff = this.now() - this.limits.maxAgeDays * 86400_000;
          for (const directory of paths) {
            await verifyDirectories([...roots, directory]);
            for (const name of (await readdir(directory)).sort()) {
              if (!segmentName.test(name)) continue;
              const path = join(directory, name), before = await verifyComponent(path);
              files.set(path, before);
              const content = await this.read(path, this.limits.segmentBytes);
              if (content.length > this.limits.segmentBytes) throw Error('Oversized usage segment');
              await verifyFile(path, before);
              for (const value of usageLines(content, value => usageRowSchema.parse(value)))
                if (value.at >= cutoff) candidates.add({ at: value.at, length: value.bytes.length,
                  value: { path, start: value.start, end: value.end, terminated: value.terminated } });
            }
          }
          await verify();
          // A new entry must not overwrite a destination introduced during the snapshot.
          const verifyPublication = async () => {
            await verify();
            if (!previous && await lstat(destination).catch(error => {
              if (error.code === 'ENOENT') return undefined; throw error;
            })) throw Error('Changed usage export');
          };
          const selected = candidates.select(), content = Buffer.alloc(selected.bytes);
          const copies = new Map<string, { source: SourceRow; offset: number }[]>();
          let offset = 0;
          for (const row of selected.rows) {
            const entries = copies.get(row.value.path) ?? [];
            entries.push({ source: row.value, offset }); copies.set(row.value.path, entries);
            offset += row.length;
          }
          for (const [path, entries] of copies) {
            await verifyDirectories([...roots, dirname(path)]);
            const source = await this.read(path, this.limits.segmentBytes);
            await verifyFile(path, files.get(path)!);
            if (source.length !== Number(files.get(path)!.size)) throw Error('Changed usage file');
            for (const { source: row, offset } of entries) {
              source.copy(content, offset, row.start, row.end);
              if (!row.terminated) content[offset + row.end - row.start] = 10;
            }
          }
          let published = false;
          try {
            await publishGuardedFile(destination, content, { replace: true, temporarySuffix: Buffer.from(usageExportFile).toString('base64url'),
              verify: async () => { if (published) await verifyDirectories(); else await verifyPublication(); }, renamed: () => { published = true; } });
          } catch (error) {
            if (!published) throw error;
            // The data was synchronised before replacement. A later sync failure does not undo that publication.
            await verifyDirectories();
            if (!(await this.read(destination, usageLimits.parentBytes)).equals(content)) throw error;
          }
          return { status: selected.truncated ? 'truncated' : selected.entries ? 'exported' : 'empty',
            file: usageExportFile, entries: selected.entries } satisfies UsageExport;
        }) ?? empty;
      } catch { return { status: 'failed', file: usageExportFile, entries: 0 }; }
    });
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
  private async locked<T>(create: boolean, work: (verify: () => Promise<void>) => Promise<T>, budgetMs = 1000): Promise<T | undefined> {
    await this.boundaries();
    if (create) await mkdir(this.parent, { recursive: true, mode: 0o700 });
    else if (!await lstat(this.parent).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; })) return undefined;
    const parent = await lstat(this.parent, { bigint: true });
    if (!parent.isDirectory() || parent.isSymbolicLink() || process.platform !== 'win32' &&
        (parent.uid !== BigInt(process.getuid!()) || parent.mode & 0o077n)) throw Error('Unsafe usage parent');
    let release: Awaited<ReturnType<typeof acquireUsageLock>>;
    try {
      release = await this.lock(join(this.parent, '.usage.lock'), { budgetMs });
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
    if (!directories.includes(this.directory)) directories.push(this.directory);
    return directories;
  }
  private async segments(expire: boolean): Promise<{ segments: Segment[]; seen: boolean }> {
    const segments: Segment[] = [];
    let seen = false;
    for (const directory of await this.directories()) {
      await canonical(directory, true);
      for (const entry of await readdir(directory, { withFileTypes: true }).catch(error => {
        if (error.code === 'ENOENT') return []; throw error;
      })) {
        const path = join(directory, entry.name);
        if (expire && (pendingName.test(entry.name) || exportTemporary(entry.name)) &&
            (entry.isFile() || entry.isSymbolicLink())) { await unlink(path); continue; }
        if (!segmentName.test(entry.name) || entry.isDirectory()) continue;
        seen = true;
        const stat = await lstat(path, { bigint: true });
        if (!stat.isFile() || stat.nlink !== 1n || stat.size > BigInt(this.limits.segmentBytes) || process.platform !== 'win32' &&
            (stat.uid !== BigInt(process.getuid!()) || stat.mode & 0o077n)) { await unlink(path); continue; }
        let bytes = Number(stat.size);
        if (expire) {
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
          if (rows.length !== oldRows.length) {
            await this.replace(path, rows);
            bytes = Buffer.byteLength(rows.map(row => JSON.stringify(row) + '\n').join(''));
          }
        }
        if (bytes) segments.push({ path, bytes, oldest: Number(stat.mtimeMs) });
      }
    }
    return { segments: segments.sort((a, b) => a.oldest - b.oldest || a.path.localeCompare(b.path)), seen };
  }
  private async maintenanceDue(): Promise<boolean> {
    if (this.maintenanceAt === undefined) return true;
    try {
      const value = z.strictObject({ at: z.iso.datetime({ precision: 3 }) }).parse(
        JSON.parse((await this.read(join(this.parent, '.usage-maintenance.json'), 256)).toString('utf8')));
      return this.now() - Math.max(this.maintenanceAt, Date.parse(value.at)) >= 3600_000;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== 'ENOENT' || this.now() - this.maintenanceAt >= 3600_000;
    }
  }
  private async expireSegments(): Promise<Segment[]> {
    const { segments, seen } = await this.segments(true);
    const parent = await verifyComponent(this.parent);
    await this.expireExport().catch(() => undefined);
    await this.boundaries();
    if (!sameIdentity(parent, await verifyComponent(this.parent))) throw Error('Changed usage folder');
    const at = this.now();
    if (seen) await publishGuardedFile(join(this.parent, '.usage-maintenance.json'),
      Buffer.from(JSON.stringify({ at: new Date(at).toISOString() })), { replace: true });
    this.maintenanceAt = at;
    return segments;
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
      try { await this.locked(false, async () => { await this.removeLegacyLocks(); await this.expireSegments(); }); }
      catch (error) { if ((error as { code?: string }).code !== 'USAGE_UNAVAILABLE') throw error; }
    });
  }
  append(input: UsageRow): Promise<Status> {
    return this.queue(async () => {
      try {
        const row = usageRowSchema.parse(input);
        if (!await this.canRecord()) return 'unavailable';
        return await this.locked(true, async () => {
          if (!await this.canRecord()) return 'unavailable' as const;
          await mkdir(this.directory, { recursive: true, mode: 0o700 });
          await this.boundaries();
          const line = Buffer.from(JSON.stringify(row) + '\n');
          if (line.length > this.limits.segmentBytes || line.length > this.limits.parentBytes) return 'unavailable' as const;
          const segments = await this.maintenanceDue() ? await this.expireSegments() : (await this.segments(false)).segments;
          let total = segments.reduce((sum, segment) => sum + segment.bytes, 0);
          while (total + line.length > this.limits.parentBytes && segments.length) {
            const oldest = segments.shift()!; await unlink(oldest.path); total -= oldest.bytes;
          }
          const path = join(this.directory, this.current);
          const current = segments.find(segment => segment.path === path);
          if (current && current.bytes + line.length > this.limits.segmentBytes) this.current = `usage-${randomUUID()}.jsonl`;
          if (!await this.canRecord()) return 'unavailable' as const;
          const target = join(this.directory, this.current);
          const file = await open(target, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600);
          try {
            const stat = await verifyRegular(target, file);
            if (stat.nlink !== 1n || process.platform !== 'win32' && (stat.uid !== BigInt(process.getuid!()) || stat.mode & 0o077n)) throw Error('Unsafe usage segment');
            let recorded = false, refused = false;
            try {
              await file.writeFile(line);
              try { recorded = await this.permitted(); }
              catch (error) { if (error instanceof BoxUsageRefused) refused = true; else throw error; }
            } finally {
              // Windows append handles lack write-data access. Settle and close the append
              // before using a separate writable handle; retain the lock through all cleanup.
              await file.close();
              if (!recorded) {
                try {
                  const rollback = await openRegular(target, true);
                  try {
                    if (!sameIdentity(stat, await verifyRegular(target, rollback))) throw Error('Changed usage segment');
                    await rollback.truncate(Number(stat.size));
                  } finally { await rollback.close(); }
                } catch (error) {
                  // Only an established refusal in the administrator's one-person box slot
                  // permits discarding earlier rows in this segment. Other failures retain it.
                  if (!refused) throw error;
                  if (!sameIdentity(stat, await lstat(target, { bigint: true }))) throw Error('Changed usage segment');
                  await unlink(target);
                }
              }
            }
            return recorded ? 'recorded' as const : 'unavailable' as const;
          }
          finally { await file.close(); }
        }) ?? 'unavailable';
      } catch { return 'unavailable'; }
    });
  }
  async control<T>(work: () => Promise<T>): Promise<T | undefined> {
    try { return await this.locked(true, work); }
    catch (error) { if ((error as { code?: string }).code !== 'USAGE_UNAVAILABLE') throw error; return undefined; }
  }

  /** Read-only due check, repeated under reminderControl before attaching and marking. */
  async reminderDue(): Promise<boolean> {
    try {
      if (!await this.canRecord()) return false;
      await this.boundaries();
      let last = 0;
      try {
        const value = z.strictObject({ at: z.iso.datetime({ precision: 3 }) }).parse(
          JSON.parse((await this.read(join(this.parent, '.usage-reminder.json'), 256)).toString('utf8')));
        last = Date.parse(value.at);
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false; }
      return this.now() - last >= 7 * 86400_000;
    } catch { return false; }
  }
  /** Publish the marker before attaching a reminder; failure leaves the reply unchanged. */
  async markReminder(): Promise<boolean> {
    if (!await this.canRecord()) return false;
    await publishGuardedFile(join(this.parent, '.usage-reminder.json'),
      Buffer.from(JSON.stringify({ at: new Date(this.now()).toISOString() })), { replace: true });
    return true;
  }
  /** Bypass pending appends; only due reminders spend up to 50 ms acquiring the shared lock. */
  async reminderControl(work: () => Promise<void>): Promise<void | undefined> {
    if (this.now() < this.reminderRetryAt || !await this.reminderDue()) return;
    let completed = false;
    try {
      await this.locked(true, async () => { if (await this.reminderDue()) await work(); }, 50);
      completed = true;
    } catch (error) { if ((error as { code?: string }).code !== 'USAGE_UNAVAILABLE') throw error; }
    finally { if (!completed) this.reminderRetryAt = this.now() + 60_000; }
  }

  /** Retire exact recognised private usage files from an earlier default. */
  retire(): Promise<void> {
    return this.queue(async () => {
      await this.locked(false, async verifyLock => {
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
      await this.locked(false, async () => {
        const directories = [this.parent, this.directory];
        for (const entry of await readdir(this.parent, { withFileTypes: true }))
          if (entry.isDirectory() && processFolder.test(entry.name)) directories.push(join(this.parent, entry.name));
        for (const directory of new Set(directories)) {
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

/** Every-start maintenance for launches without a usage session; never creates folders or rows. */
export async function expireUsage(parent: string, refused = false, check: () => Promise<void> = async () => {}, now = Date.now): Promise<void> {
  const store = new UsageStore(parent, parent, async () => false, check, now);
  try { if (refused) await store.remove(); else await store.maintain(); }
  catch { /* Startup expiry is best effort and never changes service admission. */ }
}

/** One random identity per connection. All submitted values are projected to fixed codes. */
export class UsageSession {
  readonly id = randomUUID();
  calls = 0;
  endReason: UsageEnd = 'unknown';
  private opened = false;
  private opening: Promise<Status> | undefined;
  private closed = false;
  constructor(readonly store: UsageStore, private readonly route: 'client' | 'shell', private name: string,
    private readonly serviceVersion: string, private readonly now = Date.now) {}
  clientName(name: string) { this.name = name; }
  private base(kind: UsageRow['kind'], rounded = false) {
    const time = this.now();
    return { at: new Date(rounded ? Math.floor(time / 60_000) * 60_000 : time).toISOString(), kind,
      session: this.id, route: this.route, client: usageClient(this.name), serviceVersion: this.serviceVersion };
  }
  open(): Promise<Status> {
    if (this.opened) return Promise.resolve('recorded');
    return this.opening ??= this.store.append({ ...this.base('connection.open'), kind: 'connection.open' }).then(status => {
      if (status === 'recorded') this.opened = true;
      return status;
    }).finally(() => { this.opening = undefined; });
  }
  async call(toolName: string, outcome: 'ok' | 'error', code: string, durationMs: number, resultBytes: number, count = true): Promise<Status> {
    if (this.closed) return 'unavailable';
    if (await this.open() !== 'recorded') return 'unavailable';
    if (count) this.calls++;
    const tool = loggedTools.find(value => value === toolName) ?? 'unknown_tool';
    return this.store.append({ ...this.base('call', documentWritingTools.some(value => value === tool)), kind: 'call', tool, outcome,
      code: codes.has(code) ? code : 'INTERNAL_ERROR', durationMs, resultBytes });
  }
  async edit(act: UsageAct, documentKind: DocumentKind): Promise<Status> {
    if (this.closed) return 'unavailable';
    if (await this.open() !== 'recorded') return 'unavailable';
    return this.store.append({ ...this.base('edit', true), kind: 'edit', act, documentKind });
  }
  async close(end: UsageEnd): Promise<void> {
    if (this.closed) return; this.closed = true;
    if (await this.open() === 'recorded') await this.store.append({ ...this.base('connection.close'), kind: 'connection.close', end, calls: this.calls });
  }
}
