import { lstat, mkdir, open, opendir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import { acquireNotesLock } from './notes-lock.js';
import { publishedUsageEdit } from './usage-observation.js';
import { appendLog, changeLine } from './workspace-logs.js';
import { hashBytes, OwnWorkError } from './own-work-document.js';
import { creationFlags, directoryFlags, heldPath, openRegular, pathAncestors, removeTemporary, sameIdentity, synchroniseDirectory, verifyComponent, verifyRegular, type Identity } from './platform.js';
import { publishGuardedFile } from './publication.js';
import { publicationPair } from './publication-pair.js';
import { publicationTemporary, temporaryName } from './publication-temporary.js';
import { workspaceReadAdmitted } from './workspace-read.js';

export const notesBounds = Object.freeze({ candidates: 1000, listBytes: 512 * 1024, noteBytes: 64 * 1024,
  headerBytes: 4096, targetBytes: 16 * 1024 * 1024, records: 1000, journalBytes: 32 * 1024 * 1024 });
const uuid = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const wellFormed = (value: string) => Buffer.from(value).toString('utf8') === value;
const workspace = z.string().min(1).max(256).refine(value => wellFormed(value) && !/[\p{Cc}]/u.test(value));
const pathSchema = z.string().min(1).max(2048).refine(value => wellFormed(value) && workspaceReadAdmitted(value));
const targetSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('file'), path: pathSchema, revision: hash,
    range: z.strictObject({ offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), length: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) }).nullable() }),
  z.strictObject({ kind: z.literal('workspace'), workspaceRef: workspace }),
]);
const callerSchema = z.strictObject({ route: z.enum(['client', 'shell']), client: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/) });
const provenanceSchema = callerSchema.extend({ tool: z.enum(['ai_request_add_sek', 'ai_request_add_workspace_sek']) });
// Keep this independent of a schema library's Unicode counting convention.
const textSchema = z.string().refine(value => value.length >= 1 && value.length <= 20000 && wellFormed(value));
const addSchema = z.strictObject({ workspaceRef: workspace, operationId: uuid, target: targetSchema, text: textSchema });
const memoTextSchema = z.string().refine(value => value.length >= 1 && value.length <= 8000 && wellFormed(value));
const memoAddSchema = z.strictObject({ workspaceRef: workspace, operationId: uuid, text: memoTextSchema });
const memoSchema = z.strictObject({ format: z.literal('sek-memo-1'), id: uuid,
  createdAt: z.iso.datetime({ precision: 3 }), sha256: hash,
  provenance: callerSchema.extend({ tool: z.literal('memo_add_sek') }) });
const changeSchema = z.strictObject({ workspaceRef: workspace, operationId: uuid, ref: pathSchema, expectedRevision: hash, state: z.enum(['done', 'dropped']) });
const headerSchema = z.strictObject({ format: z.literal('sek-ai-request-1'), id: uuid,
  createdAt: z.iso.datetime({ precision: 3 }), state: z.enum(['open', 'done', 'dropped']), target: targetSchema, provenance: provenanceSchema });
const outcomeSchema = z.strictObject({ status: z.enum(['confirmed', 'refused', 'unknown']), effect: z.enum(['none', 'confirmed', 'unknown']),
  code: z.string(), operationId: uuid, path: pathSchema, revision: hash.nullable() });
const recordSchema = z.strictObject({ format: z.literal('sek-notes-operation-1'), operationId: uuid,
  type: z.enum(['add', 'change', 'memo']), workspaceRef: workspace, destination: pathSchema, requestDigest: hash,
  route: z.enum(['client', 'shell']), beforeHash: hash.nullable(), outputHash: hash.nullable(),
  sidecarHash: hash.optional(), state: z.enum(['prepared', 'settled']), outcome: outcomeSchema });
const configSchema = z.strictObject({ format: z.literal('sek-notes-config-1'), requestsFolder: z.enum(['AI-uppdrag', 'AI requests']),
  memosFolder: z.enum(['Memon', 'Memos']).optional() });
const namePattern = /^\d{8}T\d{9}Z-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.md$/;
const memoNamePattern = new RegExp(namePattern.source.replace('md', 'txt'));
type Header = z.infer<typeof headerSchema>;
type RecordEntry = z.infer<typeof recordSchema>;
export type RequestOutcome = z.infer<typeof outcomeSchema>;
export type RequestRow = Header & { path: string; revision: string; text: string };
export type MemoRow = z.infer<typeof memoSchema> & { path: string; revision: string; text: string };
export type Coverage = { complete: boolean; inspected: number; unreadable: number; invalid: number; oversized: number; limited: boolean };
const listSchema = z.strictObject({ limit: z.number().int().min(1).max(100).default(50), cursor: z.string().max(512).optional() });
type ListInput = { limit?: number; cursor?: string };
type NotePage<T> = { items: T[]; coverage: Coverage; nextCursor: string | null };
type Options = {
  root: string; workspaceRef: string; language: 'sv' | 'en'; caller: z.infer<typeof callerSchema>;
  /** The binding owner validates the current workspace marker/reservation.
   * Called for reads too; current target admission happens only for new writes. */
  verifyWorkspace: () => Promise<void>;
  /** Additional admission from trusted installed-method evidence, when needed. */
  admitTarget?: (target: z.infer<typeof targetSchema>) => Promise<void>;
  now?: () => Date;
  fault?: (point: 'prepared' | 'published' | 'memo-sidecar' | 'confirmed') => void;
};
const absent = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const fail = (code: string): never => { throw new OwnWorkError(code); };
function canonical(value: unknown, depth = 0): string {
  if (depth > 12) fail('INVALID_INPUT');
  if (Array.isArray(value)) return '[' + value.map(item => canonical(item, depth + 1)).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical((value as Record<string, unknown>)[key], depth + 1)).join(',') + '}';
  return JSON.stringify(value) ?? fail('INVALID_INPUT');
}
function encode(header: Header, text: string): Buffer {
  // JSON is a safe YAML subset. Only metadata is serialised; the submitted UTF-8
  // body is appended unchanged, including CR/LF and an absent final newline.
  const front = Buffer.from('---\n' + JSON.stringify(header) + '\n---\n');
  if (front.length > notesBounds.headerBytes) fail('INVALID_INPUT');
  const bytes = Buffer.concat([front, Buffer.from(text)]);
  if (bytes.length > notesBounds.noteBytes) fail('REQUEST_TOO_LARGE');
  return bytes;
}
const stamp = (date: string) => date.replace(/[-:.]/g, '');
function decode(bytes: Buffer, path: string): RequestRow {
  if (!bytes.subarray(0, 4).equals(Buffer.from('---\n'))) fail('INVALID_REQUEST');
  const end = bytes.indexOf('\n---\n', 4);
  if (end < 0 || end + 5 > notesBounds.headerBytes) fail('INVALID_REQUEST');
  const header = headerSchema.parse(JSON.parse(bytes.subarray(4, end).toString('utf8')));
  if (!path.endsWith('-' + header.id + '.md') || !basename(path).startsWith(stamp(header.createdAt))) fail('INVALID_REQUEST');
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(end + 5));
  textSchema.parse(text);
  return { ...header, path, revision: hashBytes(bytes), text };
}

/** Narrow request and memo storage only. No tool inventory, AI interpretation or learner
 * file writer is enabled by constructing this store. Reads create nothing.
 */
export class NotesStore {
  private readonly identities = new Map<string, Identity>();
  private readonly locks = new AsyncLocalStorage<Awaited<ReturnType<typeof acquireNotesLock>>>();
  constructor(private readonly options: Options) {
    if (!isAbsolute(options.root) || resolve(options.root) !== options.root) fail('WORKSPACE_BINDING_CHANGED');
    workspace.parse(options.workspaceRef); callerSchema.parse(options.caller);
  }
  private get root() { return this.options.root; }
  get workspaceRef() { return this.options.workspaceRef; }
  private absolute(path: string) {
    const absolute = join(this.root, path);
    if (relative(this.root, absolute).startsWith('..') || absolute === this.root) fail('INVALID_INPUT');
    return absolute;
  }
  private async guard(path: string, privateDirectory = false) {
    const stat = await verifyComponent(path);
    if (!stat.isDirectory() || privateDirectory && process.platform !== 'win32' &&
      (stat.uid !== BigInt(process.getuid!()) || stat.mode & 0o077n)) fail('UNSAFE_PATH');
    // Keep only the workspace binding across calls. A removed target parent or
    // request folder must not prevent replay of a retained outcome.
    if (pathAncestors(this.root).includes(path)) {
      const earlier = this.identities.get(path);
      if (earlier && !sameIdentity(earlier, stat)) fail('WORKSPACE_BINDING_CHANGED');
      this.identities.set(path, stat);
    }
  }
  private async verify() {
    await this.options.verifyWorkspace();
    await this.locks.getStore()?.verify();
    for (const ancestor of pathAncestors(this.root)) await this.guard(ancestor);
    for (const [path, identity] of this.identities) {
      const current = await verifyComponent(path);
      if (!current.isDirectory() || !sameIdentity(current, identity)) fail('WORKSPACE_BINDING_CHANGED');
    }
  }
  private async directory(path: string, create: boolean, privateDirectory = false): Promise<boolean> {
    await this.verify();
    try { await this.guard(path, privateDirectory); return true; }
    catch (error) { if (!absent(error)) throw error; if (!create) return false; }
    // Linux mkdir resolves through the held parent. Other platforms retain the
    // guarded publication primitive's documented same-user race bound.
    const parent = await open(dirname(path), directoryFlags());
    try {
      await this.verify();
      await mkdir(process.platform === 'linux' ? heldPath(parent.fd, basename(path)) : path, { mode: 0o700 })
        .catch(error => { if (error.code !== 'EEXIST') throw error; });
      await this.guard(path, privateDirectory); await this.verify(); return true;
    } finally { await parent.close(); }
  }
  private async privateRoot(create: boolean): Promise<boolean> {
    for (const path of ['_system', '_system/notes'])
      if (!await this.directory(this.absolute(path), create, path !== '_system')) return false;
    return true;
  }
  private async bytes(path: string, limit: number, privateFile = false, consumed?: (bytes: number) => void): Promise<Buffer> {
    await this.verify();
    const parents = [];
    for (const ancestor of pathAncestors(dirname(path))) {
      const identity = await verifyComponent(ancestor);
      if (!identity.isDirectory()) fail('UNSAFE_PATH');
      parents.push({ path: ancestor, identity });
    }
    const handle = await openRegular(path, false, true);
    try {
      const before = await verifyRegular(path, handle);
      if (before.nlink !== 1n || privateFile && process.platform !== 'win32' &&
        (before.uid !== BigInt(process.getuid!()) || before.mode & 0o077n)) fail('UNSAFE_FILE');
      if (before.size > BigInt(limit)) fail('FILE_TOO_LARGE');
      const buffer = Buffer.alloc(Number(before.size) + 1);
      let size = 0;
      while (size < buffer.length) {
        const read = await handle.read(buffer, size, buffer.length - size, size);
        consumed?.(read.bytesRead);
        if (!read.bytesRead) break; size += read.bytesRead;
      }
      const after = await verifyRegular(path, handle); await this.verify();
      for (const parent of parents) if (!sameIdentity(parent.identity, await verifyComponent(parent.path))) fail('WORKSPACE_BINDING_CHANGED');
      if (after.nlink !== 1n || size !== Number(before.size) || before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) fail('REVISION_CONFLICT');
      return buffer.subarray(0, size);
    } finally { await handle.close(); }
  }
  private async config(create: boolean, memo = false) {
    if (!await this.privateRoot(create)) return null;
    const path = this.absolute('_system/notes/config.json');
    try {
      const config = configSchema.parse(JSON.parse((await this.bytes(path, 1024, true)).toString('utf8')));
      if (create && memo && !config.memosFolder) {
        config.memosFolder = this.options.language === 'sv' ? 'Memon' : 'Memos';
        await this.write(path, Buffer.from(JSON.stringify(config)), true);
      }
      return config;
    }
    catch (error) { if (!absent(error)) throw error; if (!create) return null; }
    const config = { format: 'sek-notes-config-1' as const,
      requestsFolder: this.options.language === 'sv' ? 'AI-uppdrag' as const : 'AI requests' as const,
      memosFolder: this.options.language === 'sv' ? 'Memon' as const : 'Memos' as const };
    await this.write(path, Buffer.from(JSON.stringify(config)), false); return config;
  }
  private async write(path: string, bytes: Buffer, replace: boolean, verify?: () => Promise<void>, published?: () => void) {
    await this.verify();
    if (replace) await this.bytes(path, notesBounds.noteBytes, path.includes('/_system/notes/'));
    let replaced = false;
    await publishGuardedFile(path, bytes, { replace, renamed: () => { replaced = true; published?.(); },
      verify: async () => { await this.verify(); if (!replaced) await verify?.(); } });
  }
  private operationPath(id: string) { return this.absolute('_system/notes/operations/' + uuid.parse(id) + '.json'); }
  private sidecarRef(id: string) { return '_system/notes/memos/' + uuid.parse(id) + '.json'; }
  private async record(id: string): Promise<RecordEntry | null> {
    if (!await this.privateRoot(false) || !await this.directory(this.absolute('_system/notes/operations'), false, true)) return null;
    try {
      let bytes: Buffer, paired = false;
      try { bytes = await this.bytes(this.operationPath(id), notesBounds.noteBytes, true); }
      catch (error) {
        if ((error as { code?: string }).code !== 'UNSAFE_FILE') throw error;
        bytes = await this.pairedRecordBytes(this.operationPath(id)); paired = true;
      }
      const record = recordSchema.parse(JSON.parse(bytes.toString('utf8')));
      if (record.operationId !== id || record.workspaceRef !== this.options.workspaceRef || record.route !== this.options.caller.route) fail('NOT_FOUND');
      if (paired) {
        // Establish route authority from read-only evidence before any tidying.
        if (!this.locks.getStore()) throw new OwnWorkError('UNKNOWN', 'unknown');
        await this.tidyPublication('_system/notes/operations/' + id + '.json', false);
      }
      return record;
    } catch (error) {
      if (absent(error)) return null;
      if (error instanceof OwnWorkError && error.code === 'NOT_FOUND') throw error;
      throw new OwnWorkError('UNKNOWN', 'unknown');
    }
  }
  private async saveRecord(record: RecordEntry, replace: boolean) {
    await this.write(this.operationPath(record.operationId), Buffer.from(canonical(record)), replace);
  }
  private async capacity() {
    let count = 0, bytes = 0;
    for await (const entry of await opendir(this.absolute('_system/notes/operations'))) {
      if (++count >= notesBounds.records) fail('JOURNAL_CAPACITY');
      const stat = await lstat(this.absolute('_system/notes/operations/' + entry.name), { bigint: true });
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n) fail('UNSAFE_FILE');
      bytes += Number(stat.size); if (bytes + notesBounds.noteBytes > notesBounds.journalBytes) fail('JOURNAL_CAPACITY');
    }
  }
  private outcome(record: RecordEntry, status: RequestOutcome['status'], code: string): RequestOutcome {
    return { status, code, effect: status === 'confirmed' ? 'confirmed' : status === 'unknown' ? 'unknown' : 'none',
      operationId: record.operationId, path: record.destination, revision: status === 'confirmed' ? record.outputHash : null };
  }
  private async pair(path: string, visibleOnly: boolean) {
    const parent = dirname(path), named = await lstat(path, { bigint: true });
    if (!named.isFile() || named.isSymbolicLink() || named.nlink !== 2n) return null;
    const names: string[] = [];
    for await (const entry of await opendir(parent)) {
      if (names.length >= notesBounds.candidates) return null;
      names.push(entry.name);
    }
    for (const name of names) {
      if (!publicationTemporary(name, basename(path))) continue;
      const temporary = join(parent, name), stat = await lstat(temporary, { bigint: true });
      if (!sameIdentity(named, stat) || !await publicationPair(name, [basename(path)], async item => join(parent, item), stat, visibleOnly)) continue;
      return { temporary, stat };
    }
    return null;
  }
  private async pairedRecordBytes(path: string) {
    const pair = await this.pair(path, false); if (!pair) fail('UNKNOWN');
    const parent = await verifyComponent(dirname(path));
    const handle = await open(path, creationFlags(constants.O_RDONLY, true));
    try {
      const before = await handle.stat({ bigint: true });
      if (!before.isFile() || before.nlink !== 2n || !sameIdentity(pair!.stat, before) || before.size > BigInt(notesBounds.noteBytes) ||
        process.platform !== 'win32' && (before.uid !== BigInt(process.getuid!()) || before.mode & 0o077n)) fail('UNKNOWN');
      const buffer = Buffer.alloc(Number(before.size) + 1);
      let size = 0;
      while (size < buffer.length) {
        const read = await handle.read(buffer, size, buffer.length - size, size);
        if (!read.bytesRead) break; size += read.bytesRead;
      }
      const after = await handle.stat({ bigint: true }), current = await this.pair(path, false);
      await this.verify();
      if (size !== Number(before.size) || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs || !current ||
        !sameIdentity(before, current.stat) || !sameIdentity(parent, await verifyComponent(dirname(path)))) fail('UNKNOWN');
      return buffer.subarray(0, size);
    } finally { await handle.close(); }
  }
  private async tidyPublication(destination: string, visibleOnly = true) {
    const path = this.absolute(destination), parent = dirname(path), pair = await this.pair(path, visibleOnly);
    if (!pair) return;
    await this.verify();
    const directory = await open(parent, directoryFlags());
    try {
      if (!sameIdentity(await verifyComponent(parent), await directory.stat({ bigint: true }))) fail('WORKSPACE_BINDING_CHANGED');
      // Only a proved same-folder temporary is removed. Arbitrary hard links stay.
      await removeTemporary(process.platform === 'linux' ? heldPath(directory.fd, basename(pair.temporary)) : pair.temporary, pair.stat);
      await synchroniseDirectory(parent);
    } finally { await directory.close(); }
  }
  private async settle(record: RecordEntry): Promise<RequestOutcome> {
    if (record.state === 'settled') return record.outcome;
    let current: string | null;
    try { await this.tidyPublication(record.destination, record.type !== 'memo'); current = hashBytes(await this.bytes(this.absolute(record.destination), notesBounds.noteBytes)); }
    catch (error) { if (absent(error)) current = null; else return this.outcome(record, 'unknown', 'UNKNOWN'); }
    let sidecar: string | null = null;
    if (record.type === 'memo') {
      try {
        await this.directory(this.absolute('_system/notes/memos'), false, true);
        await this.tidyPublication(this.sidecarRef(record.operationId), false);
        sidecar = hashBytes(await this.bytes(this.absolute(this.sidecarRef(record.operationId)), notesBounds.headerBytes, true));
      } catch (error) {
        if (!absent(error)) return this.outcome(record, 'unknown', current === record.outputHash && current !== null ? 'MEMO_PARTIAL' : 'UNKNOWN');
      }
      if (current === record.outputHash && current !== null && sidecar !== record.sidecarHash)
        return this.outcome(record, 'unknown', 'MEMO_PARTIAL');
      if (current === null && sidecar !== null) return this.outcome(record, 'unknown', 'UNKNOWN');
    }
    let outcome: RequestOutcome;
    if (current === record.outputHash && current !== null) {
      // Publication can have removed its temporary before directory sync failed.
      // Matching bytes alone do not establish that the publication was synchronised.
      try {
        await this.verify();
        const parent = dirname(this.absolute(record.destination));
        await this.guard(parent);
        await synchroniseDirectory(parent);
        if (record.type === 'memo') {
          const sidecarParent = dirname(this.absolute(this.sidecarRef(record.operationId)));
          await this.guard(sidecarParent, true);
          await synchroniseDirectory(sidecarParent);
        }
        await this.verify();
      } catch {
        return this.outcome(record, 'unknown', record.type === 'memo' ? 'MEMO_PARTIAL' : 'UNKNOWN');
      }
      outcome = this.outcome(record, 'confirmed', 'SAVED');
    }
    else if (record.type !== 'change' && current === null || record.type === 'change' && current === record.beforeHash)
      outcome = this.outcome(record, 'refused', 'NOT_SAVED');
    else return this.outcome(record, 'unknown', 'UNKNOWN');
    try { await this.saveRecord({ ...record, state: 'settled', outcome }, true); }
    catch (error) {
      if (record.type === 'memo' && outcome.status === 'confirmed') return this.outcome(record, 'unknown', 'MEMO_PARTIAL');
      throw error;
    }
    return outcome;
  }
  private async locked<T>(act: () => Promise<T>): Promise<T> {
    await this.privateRoot(true);
    await this.directory(this.absolute('_system/notes/lock'), true, true);
    const release = await acquireNotesLock(this.absolute('_system/notes/lock'));
    try { return await this.locks.run(release, async () => { await this.verify(); return act(); }); }
    finally { await release(); }
  }
  private async settleEarlier(destination: string) {
    let inspected = 0;
    for await (const entry of await opendir(this.absolute('_system/notes/operations'))) {
      if (++inspected > notesBounds.records) fail('JOURNAL_CAPACITY');
      if (temporaryName(entry.name)) continue;
      if (!/^[a-f0-9-]{36}\.json$/.test(entry.name)) fail('OPERATION_UNAVAILABLE');
      await this.tidyPublication('_system/notes/operations/' + entry.name, false);
      const record = recordSchema.parse(JSON.parse((await this.bytes(this.absolute('_system/notes/operations/' + entry.name), notesBounds.noteBytes, true)).toString('utf8')));
      if (record.workspaceRef !== this.options.workspaceRef) fail('OPERATION_UNAVAILABLE');
      if (record.destination !== destination || record.state !== 'prepared') continue;
      const outcome = await this.settle(record);
      // Freeze an ambiguous earlier act before this new explicit write changes
      // its evidence. A later matching state must not certify that earlier act.
      if (outcome.status === 'unknown') await this.saveRecord({ ...record, state: 'settled', outcome }, true);
    }
  }
  async add(input: unknown): Promise<RequestOutcome> { return this.mutate('add', input); }
  async addMemo(input: unknown): Promise<RequestOutcome> { return this.mutate('memo', input); }
  async change(input: unknown): Promise<RequestOutcome> { return this.mutate('change', input); }
  private async mutate(type: RecordEntry['type'], input: unknown): Promise<RequestOutcome> {
    const id = uuid.parse((input as { operationId?: unknown } | null)?.operationId);
    const request = canonical({ type, input });
    if (Buffer.byteLength(request) > 256 * 1024) fail('REQUEST_TOO_LARGE');
    const digest = hashBytes(request);
    return this.locked(async () => {
      const earlier = await this.record(id);
      if (earlier) {
        if (earlier.type !== type || earlier.requestDigest !== digest) fail('OPERATION_CONFLICT');
        return this.settle(earlier);
      }
      const args = type === 'add' ? addSchema.parse(input) : type === 'memo' ? memoAddSchema.parse(input) : changeSchema.parse(input);
      await this.directory(this.absolute('_system/notes/operations'), true, true);
      await this.capacity();
      const createdAt = (this.options.now?.() ?? new Date()).toISOString();
      const existingConfig = await this.config(false);
      const folder = type === 'memo' ? existingConfig?.memosFolder ?? (this.options.language === 'sv' ? 'Memon' : 'Memos')
        : existingConfig?.requestsFolder ?? (this.options.language === 'sv' ? 'AI-uppdrag' : 'AI requests');
      const destination = type === 'change' ? changeSchema.parse(args).ref
        : folder + '/' + stamp(createdAt) + '-' + id + (type === 'memo' ? '.txt' : '.md');
      if (type === 'change') await this.settleEarlier(destination);
      let record: RecordEntry = { format: 'sek-notes-operation-1', operationId: id, type, workspaceRef: this.options.workspaceRef,
        route: this.options.caller.route, destination, requestDigest: digest, beforeHash: null, outputHash: null,
        state: 'prepared', outcome: { status: 'unknown', code: 'UNKNOWN', effect: 'unknown', operationId: id, path: destination, revision: null } };
      let output: Buffer, sidecar: Buffer | undefined;
      try {
        if (args.workspaceRef !== this.options.workspaceRef) fail('WORKSPACE_BINDING_CHANGED');
        if (type === 'add') {
          const add = addSchema.parse(args);
          if (add.target.kind === 'workspace' && add.target.workspaceRef !== this.options.workspaceRef) fail('WORKSPACE_BINDING_CHANGED');
          await this.options.admitTarget?.(add.target);
          if (add.target.kind === 'file') {
            let bytes: Buffer;
            try { bytes = await this.bytes(this.absolute(add.target.path), notesBounds.targetBytes); }
            catch (error) { fail((error as { code?: string }).code === 'FILE_TOO_LARGE' ? 'REVISION_UNAVAILABLE' : 'TARGET_UNAVAILABLE'); }
            if (hashBytes(bytes!) !== add.target.revision) fail('REVISION_CONFLICT');
            if (add.target.range && add.target.range.offset + add.target.range.length > bytes!.length) fail('INVALID_INPUT');
          }
          output = encode({ format: 'sek-ai-request-1', id, createdAt, state: 'open', target: add.target,
            provenance: { tool: add.target.kind === 'file' ? 'ai_request_add_sek' : 'ai_request_add_workspace_sek', ...this.options.caller } }, add.text);
        } else if (type === 'memo') {
          output = Buffer.from(memoAddSchema.parse(args).text);
          sidecar = Buffer.from(canonical(memoSchema.parse({ format: 'sek-memo-1', id, createdAt, sha256: hashBytes(output),
            provenance: { tool: 'memo_add_sek', ...this.options.caller } })));
          record.sidecarHash = hashBytes(sidecar);
        } else {
          const change = changeSchema.parse(args);
          if (!existingConfig || dirname(change.ref) !== existingConfig.requestsFolder || !namePattern.test(basename(change.ref))) fail('REQUEST_MISSING');
          let bytes: Buffer;
          try { bytes = await this.bytes(this.absolute(change.ref), notesBounds.noteBytes); }
          catch (error) { if (absent(error)) fail('REQUEST_MISSING'); throw error; }
          if (hashBytes(bytes!) !== change.expectedRevision) fail('REVISION_CONFLICT');
          const row = decode(bytes!, change.ref);
          if (row.state !== 'open') fail('REQUEST_CLOSED');
          record.beforeHash = row.revision;
          const { path: _path, revision: _revision, text, ...header } = row;
          output = encode({ ...header, state: change.state }, text);
        }
      } catch (error) {
        if (!(error instanceof OwnWorkError)) throw error;
        const outcome = this.outcome(record, 'refused', error.code);
        await this.saveRecord({ ...record, state: 'settled', outcome }, false); return outcome;
      }
      // Only a new, admitted add installs names and creates the visible folder.
      if (type !== 'change') {
        await this.config(true, type === 'memo'); await this.directory(this.absolute(folder), true);
        if (type === 'memo') await this.directory(this.absolute('_system/notes/memos'), true, true);
        let occupied = false;
        for (const path of type === 'memo' ? [destination, this.sidecarRef(id)] : [destination])
          occupied ||= await lstat(this.absolute(path)).then(() => true, error => { if (absent(error)) return false; throw error; });
        if (occupied) {
          const outcome = this.outcome(record, 'refused', 'DESTINATION_OCCUPIED');
          await this.saveRecord({ ...record, state: 'settled', outcome }, false); return outcome;
        }
      }
      record.outputHash = hashBytes(output!);
      let publicationAttempted = false;
      try {
        await this.saveRecord(record, false); this.options.fault?.('prepared');
        publicationAttempted = true;
        await this.write(this.absolute(destination), output!, type === 'change', type === 'change' ? async () => {
          if (hashBytes(await this.bytes(this.absolute(destination), notesBounds.noteBytes)) !== record.beforeHash) fail('REVISION_CONFLICT');
        } : undefined, () => publishedUsageEdit(type === 'change' ? 'changed' : 'added', 'unknown'));
        this.options.fault?.('published');
        if (sidecar) {
          await this.write(this.absolute(this.sidecarRef(id)), sidecar, false);
          this.options.fault?.('memo-sidecar');
        }
        const outcome = this.outcome(record, 'confirmed', 'SAVED');
        const settled: RecordEntry = { ...record, state: 'settled', outcome };
        await this.saveRecord(settled, true); record = settled;
        // Best effort, once on this new publication, never on replay or lookup.
        // Publication and its event are not an atomic transaction.
        const route = type === 'memo' ? 'memo_add_sek' : type === 'change'
          ? changeSchema.parse(args).state === 'done' ? 'ai_request_done_sek' : 'ai_request_drop_sek'
          : addSchema.parse(args).target.kind === 'file' ? 'ai_request_add_sek' : 'ai_request_add_workspace_sek';
        const ref = type === 'change' ? decode(output!, destination).id : id;
        await appendLog({ path: this.root }, 'events.jsonl', changeLine({ caller: this.options.caller,
          eventRef: id, operationId: id, kind: type === 'change' ? 'write' : 'create', ref,
          revision: record.outputHash, path: destination, route }), { beforeWrite: () => this.verify() });
        this.options.fault?.('confirmed'); return outcome;
      } catch (error) {
        if (type === 'memo' && publicationAttempted) {
          // Recovery verifies both publications and never fills in a missing
          // sidecar or republishes words. A proved body gets explicit wording.
          try {
            const outcome = await this.settle(record);
            if (outcome.status === 'confirmed' || outcome.code === 'MEMO_PARTIAL') return outcome;
          } catch { /* Publication has begun: preserve the unknown effect below. */ }
        }
        // The prepared record is the evidence. No retry path republishes words.
        throw new OwnWorkError(error instanceof OwnWorkError ? error.code : 'IO_ERROR', 'unknown');
      }
    });
  }
  async lookup(id: string): Promise<RequestOutcome> {
    uuid.parse(id);
    let record: RecordEntry | null;
    let recover = false;
    try { record = await this.record(id); }
    catch (error) { if (!(error instanceof OwnWorkError) || error.code !== 'UNKNOWN') throw error; record = null; recover = true; }
    // Settled reads acquire no lock and create nothing; only settlement writes.
    if (record?.state === 'settled') return record.outcome;
    if (!record && !recover) fail('NOT_FOUND');
    return this.locked(async () => { const current = await this.record(id); if (!current) fail('NOT_FOUND'); return this.settle(current!); });
  }
  async list(input: ListInput & { openOnly?: boolean } = {}): Promise<NotePage<RequestRow>> {
    const args = z.strictObject({ openOnly: z.boolean().default(false), ...listSchema.shape }).parse(input);
    const config = await this.config(false);
    return this.scan({ ...args, kind: 'requests', folder: config?.requestsFolder, pattern: namePattern,
      decode: (bytes, path) => decode(bytes, path), select: row => !args.openOnly || row.state === 'open' });
  }
  /** Admit a saved-request control only for the exact file revision just read. */
  async request(path: string, revision: string): Promise<RequestRow | null> {
    const config = await this.config(false);
    if (!config || dirname(path) !== config.requestsFolder || !namePattern.test(basename(path))) return null;
    const bytes = await this.bytes(this.absolute(path), notesBounds.noteBytes);
    if (hashBytes(bytes) !== revision) fail('REVISION_CONFLICT');
    return decode(bytes, path);
  }
  /** Read current evidence only; the recorded target and its revision stay unchanged. */
  async targetStatus(target: RequestRow['target']) {
    if (target.kind === 'workspace') { await this.verify(); return { state: 'current' as const }; }
    try {
      const revision = hashBytes(await this.bytes(this.absolute(target.path), notesBounds.targetBytes));
      return { state: revision === target.revision ? 'current' as const : 'changed' as const, revision };
    } catch (error) {
      if (absent(error)) return { state: 'missing' as const };
      if (error instanceof OwnWorkError && error.code === 'FILE_TOO_LARGE') return { state: 'revision-unavailable' as const };
      throw error;
    }
  }
  async listMemos(input: ListInput = {}): Promise<NotePage<MemoRow>> {
    const args = listSchema.parse(input), config = await this.config(false);
    const folder = config?.memosFolder;
    if (folder && await this.directory(this.absolute(folder), false))
      await this.directory(this.absolute('_system/notes/memos'), false, true);
    return this.scan({ ...args, kind: 'memos', folder, pattern: memoNamePattern,
      decode: (bytes, path, metadata) => {
        const memo = memoSchema.parse(JSON.parse(metadata!.toString('utf8')));
        if (basename(path) !== stamp(memo.createdAt) + '-' + memo.id + '.txt' || hashBytes(bytes) !== memo.sha256) fail('INVALID_MEMO');
        const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
        memoTextSchema.parse(text);
        return { ...memo, path, revision: memo.sha256, text };
      }, select: () => true });
  }
  private async scan<T extends { id: string; createdAt: string }>(args: {
    kind: 'requests' | 'memos'; folder: string | undefined; pattern: RegExp; limit: number; cursor?: string | undefined; openOnly?: boolean;
    decode: (bytes: Buffer, path: string, metadata?: Buffer) => T; select: (row: T) => boolean;
  }): Promise<NotePage<T>> {
    const coverage: Coverage = { complete: true, inspected: 0, unreadable: 0, invalid: 0, oversized: 0, limited: false };
    if (!args.folder || !await this.directory(this.absolute(args.folder), false)) {
      if (args.cursor) fail('LIST_CHANGED'); return { items: [], coverage, nextCursor: null };
    }
    const directory = await opendir(this.absolute(args.folder)), rows: T[] = [], evidence: string[] = [];
    // Reserve the maximum config read as part of this call's byte allowance.
    let readBytes = 1024;
    const read = async (path: string, limit: number, privateFile = false) => {
      const stat = await lstat(this.absolute(path), { bigint: true });
      evidence.push(path + ':' + stat.size + ':' + stat.mtimeNs + ':' + stat.ctimeNs);
      if (stat.size > BigInt(limit)) fail('NOTE_TOO_LARGE');
      if (readBytes + Number(stat.size) + 1 > notesBounds.listBytes) fail('LIST_BYTE_LIMIT');
      return this.bytes(this.absolute(path), Math.min(limit, notesBounds.listBytes - readBytes - 1), privateFile,
        bytes => { readBytes += bytes; });
    };
    for await (const entry of directory) {
      if (coverage.inspected === notesBounds.candidates) { coverage.limited = true; break; }
      coverage.inspected++;
      if (!args.pattern.test(entry.name)) continue;
      const path = args.folder + '/' + entry.name;
      try {
        let metadata: Buffer | undefined;
        if (args.kind === 'memos') {
          const stat = await lstat(this.absolute(path), { bigint: true });
          if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n) fail('UNSAFE_FILE');
          // Only a private service sidecar admits a .txt as a memo. Foreign
          // files remain ordinary files, including generated-looking names.
          const id = entry.name.slice(-40, -4);
          try { metadata = await read(this.sidecarRef(id), notesBounds.headerBytes, true); }
          catch (error) { if (absent(error)) continue; throw error; }
        }
        const bytes = await read(path, notesBounds.noteBytes);
        try { rows.push(args.decode(bytes, path, metadata)); } catch { coverage.invalid++; }
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === 'NOTE_TOO_LARGE') { coverage.oversized++; continue; }
        if (code === 'FILE_TOO_LARGE' || code === 'LIST_BYTE_LIMIT') { coverage.limited = true; break; }
        coverage.unreadable++;
      }
    }
    await this.verify();
    coverage.complete = !coverage.limited && !coverage.unreadable && !coverage.invalid && !coverage.oversized;
    rows.sort((a, b) => (args.kind === 'memos' ? -1 : 1) * (a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)));
    const selected = rows.filter(args.select);
    const digest = hashBytes(canonical({ evidence: evidence.sort(), coverage, kind: args.kind, openOnly: args.openOnly ?? false, limit: args.limit }));
    let offset = 0;
    if (args.cursor) {
      try {
        const cursor = z.strictObject({ digest: hash, offset: z.number().int().nonnegative().max(notesBounds.candidates) })
          .parse(JSON.parse(Buffer.from(args.cursor, 'base64url').toString('utf8')));
        if (coverage.limited || cursor.digest !== digest) fail('LIST_CHANGED'); offset = cursor.offset;
      } catch { fail('LIST_CHANGED'); }
    }
    const items = selected.slice(offset, offset + args.limit), more = offset + items.length < selected.length;
    const nextCursor = more && !coverage.limited ? Buffer.from(JSON.stringify({ digest, offset: offset + items.length })).toString('base64url') : null;
    return { items, coverage, nextCursor };
  }
}
