import { stdioCaller, sameCallerRoute, type Caller } from './workspace-logs.js';
import { OwnWorkError, isUuid } from './own-work-document.js';
import { operationTexts, isDeletedRecord, deletedRecord, deletedJournalTexts, refuseOlderSaveRecord, type DeletedRecord } from './journal-record.js';
import { materialRecordSchema, mediaTypeTokenPattern, type ImportSidecar } from './material-record.js';
import { metadataBlock } from './ps-metadata.js';
import { confirmedRegisterWrite } from './register-observation.js';
import { workspaceExtension } from './workspace-contract.js';
import { DeliveryError } from './errors.js';
import { savingRefusalTexts } from './python-lock.js';
import { constants } from 'node:fs';
import { withCleanup } from './cleanup.js';
import { open } from 'node:fs/promises';
import { osMetadata } from './os-metadata.js';
import { temporaryName } from './publication-temporary.js';
import { supportedIdentity, unsupportedDrive, flushFile, openRegular, verifyRegular } from './platform.js';
import { ownWorkFrontmatter } from './own-work-document.js';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir } from 'node:fs/promises';
import { basename, dirname, extname } from 'node:path';
import { z } from 'zod';
import { canonical, OwnWorkStore, synchroniseDirectory } from './own-work-store.js';
import { WorkspaceRead, workspaceReadRef, workspaceReadAdmitted, importedMediaType, textMedia } from './workspace-read.js';
import { incompleteImportTexts, driveUnsupported, gateNotRunning, workspaceReadTexts, unsupportedFormat, unresolvedOperation, importBusy, importNotReadable, unreadableOperationLookup } from './person-texts.js';

export const addLimit = 1048576;
export const receiptRetention = 7;
const recordBytes = 16 * 1024;
const storedExtensions: Record<string, string> = {
  'text/plain': '.txt', 'text/markdown': '.md', 'text/csv': '.csv', 'text/tab-separated-values': '.tsv', 'text/html': '.html',
  'application/json': '.json', 'application/pdf': '.pdf', 'application/octet-stream': '.bin', 'application/xml': '.xml', 'application/yaml': '.yaml',
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/svg+xml': '.svg',
};
// Extensions safe to retain as ordinary documents, images, audio, video or data on disk.
export const ordinaryStoredExtensions = '.doc .docx .odt .rtf .pages .xls .xlsx .ods .ppt .pptx .odp .pdf .txt .md .csv .tsv .json .xml .yaml .yml .html .htm .png .jpg .jpeg .gif .webp .heic .mp3 .m4a .wav .mp4 .mov'.split(' ');
export const accepts = Object.keys(storedExtensions);
const wellFormed = (value: string) => Buffer.from(value, 'utf8').toString('utf8') === value;
const uuid = z.string().refine(isUuid);
const name = z.string().refine(value => wellFormed(value) && value === value.normalize('NFC') && Buffer.byteLength(value) >= 1 && Buffer.byteLength(value) <= 255 && !/^[._]|[/\\\p{Cc}\p{Cf}]/u.test(value));
const input = z.object({ operationId: uuid, under: z.string().min(1), name, content: z.string(),
  mediaType: z.string().max(255).regex(mediaTypeTokenPattern).optional(), encoding: z.enum(['base64', 'utf-8']).optional(),
  source: z.object({ kind: z.enum(['own', 'excerpt']), note: z.string().refine(wellFormed).optional() }).passthrough().optional(),
}).passthrough();
type Request = z.infer<typeof input>;
const hash = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
// Serialise object keys directly: JSON.stringify on a sorted object reorders integer-like keys.
function jcs(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(jcs).join(',') + ']';
  if (value && typeof value === 'object' && Object.keys(value).some(key => !wellFormed(key))) throw Error('INVALID_INPUT');
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + jcs((value as Record<string, unknown>)[key])).join(',') + '}';
  if (typeof value === 'string' && !wellFormed(value) || typeof value === 'number' && !Number.isFinite(value) || value === undefined) throw Error('INVALID_INPUT');
  return JSON.stringify(value);
}
function protectedStructure(bytes: Buffer) {
  const text = bytes.toString('utf8');
  if (text.includes('<!-- sek:block:') || /(?:^|\n)[ \t]*sek\s*:/.test(text)) return 'sek';
  try {
    const { front, yaml } = ownWorkFrontmatter(text);
    const key = ['ps', 'parts', 'sek'].find(key => yaml.has(key));
    if (key) return key;
    if (!yaml.errors.length) return false;
    return protectedFrontmatter(front);
  } catch {
    if (!/^\uFEFF?---\r?\n/.test(text)) return false;
    return protectedFrontmatter(text.replace(/^\uFEFF?---\r?\n/, '').split(/^---(?:\r?\n|$)/m)[0]!);
  }
}
function protectedFrontmatter(front: string) {
  const raw = /(?:^|[\n{,])[ \t]*(ps|parts|sek|"ps"|"parts"|"sek"|'ps'|'parts'|'sek')[ \t]*:/.exec(front);
  return raw ? raw[1]!.replace(/["']/g, '') : false;
}
const addTextMedia = (type: string) => type.startsWith('text/') || ['application/json', 'application/xml', 'application/markdown', 'application/x-markdown', 'application/yaml', 'application/x-yaml'].includes(type);
function decode(content: string, encoding: Request['encoding'], mediaType?: string) {
  if (encoding === 'utf-8') {
    if (!wellFormed(content) || mediaType !== undefined && !addTextMedia(mediaType)) throw Error('INVALID_INPUT');
    return Buffer.from(content, 'utf8');
  }
  const bytes = Buffer.from(content, 'base64');
  if (bytes.toString('base64') !== content) throw Error('INVALID_INPUT');
  return bytes;
}
/** Conservative derivation from the sent name and decoded bytes; contradictory evidence is ambiguous. */
function derivedMediaType(name: string, bytes: Buffer): string | undefined {
  const extension = extname(name).toLowerCase();
  const named = Object.entries(storedExtensions).find(([, suffix]) => suffix === extension)?.[0]
    ?? ({ '.jpeg': 'image/jpeg', '.yml': 'application/yaml', '.htm': 'text/html' } as Record<string, string>)[extension];
  const signature = bytes.subarray(0, 12);
  const detected = signature.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? 'image/png'
    : signature.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? 'image/jpeg'
    : /^(GIF87a|GIF89a)/.test(signature.toString('latin1')) ? 'image/gif'
    : signature.subarray(0, 5).toString('latin1') === '%PDF-' ? 'application/pdf'
    : signature.subarray(0, 4).toString('latin1') === 'RIFF' && signature.subarray(8, 12).toString('latin1') === 'WEBP' ? 'image/webp'
    : undefined;
  if (detected) return named && named !== detected ? undefined : detected;
  if (named === 'application/octet-stream') return named;
  if (named && addTextMedia(named) && Buffer.from(bytes.toString('utf8'), 'utf8').equals(bytes)) return named;
  return undefined;
}
function bounded(value: unknown) {
  const stack: [unknown, number][] = [[value, 0]];
  let count = 0;
  while (stack.length) {
    const [item, depth] = stack.pop()!;
    if (++count > 10000 || depth > 64) return false;
    if (item && typeof item === 'object') for (const child of Object.values(item)) stack.push([child, depth + 1]);
  }
  return true;
}
function requestDigest(request: Request, legacyBase64 = false) {
  const extensions: Record<string, unknown> = Object.fromEntries(Object.entries(request).filter(([key]) => !['operationId', 'under', 'name', 'content', 'mediaType', 'source', 'encoding'].includes(key)));
  if (legacyBase64) extensions.encoding = 'base64';
  if (request.source) {
    const extra = Object.fromEntries(Object.entries(request.source).filter(([key]) => !['kind', 'note'].includes(key)));
    if (Object.keys(extra).length) extensions.source = extra;
  }
  return hash(jcs({ target: { add: { under: request.under, name: request.name } }, expectedRevision: null,
    changes: { sha256: hash(decode(request.content, request.encoding, request.mediaType)), mediaType: request.mediaType ?? null,
      source: request.source ? { kind: request.source.kind, note: request.source.note ?? null } : null },
    ...(Object.keys(extensions).length ? { extensions } : {}) }));
}
export const addDigest = (request: Request) => requestDigest(request);
type Reason = { code: string; message?: string; detail?: { key: string } | { fields: ['mediaType'] } };
type Receipt = { caller?: Caller; operationId: string; requestDigest: string; outcome: 'confirmed' | 'refused' | 'unknown'; code: string | null;
  changes?: { mediaType: string };
  reason: Reason | null; currentRevision: null; beforeRevision: null; revision: string | null; ref: string | null; name: string | null;
  at: string; actor: string; instance: string; workspace: string; scan: 'unscanned' | null; sidecar?: 'saved' | 'unavailable' };
type RecordEntry = { caller?: Caller; format: 2; workspace: string; authority: string; under: string | null; expires: number; operationId: string; requestDigest: string;
  confirmationVersion?: 1; digestVersion?: 1;
  plan: { name: string; ref: string; revision: string; scan: 'unscanned'; origin: 'unknown'; mediaType?: string; sidecar?: ImportSidecar } | null; receipt: Receipt | null };
type Options = { caller?: Caller; instance: string; workspace?: string; under: string; store: () => Promise<OwnWorkStore>; reads: WorkspaceRead; readOnly?: boolean;
  lookupFolders?: string[];
  lookupStore?: () => Promise<OwnWorkStore>;
  workspaceRef?: () => Promise<string | undefined>; authority?: string; now?: () => number; fault?: (phase: string) => void };
/** Pending records contain selectors, hashes and chosen sidecar metadata. Replay only confirms existing file bytes; no submitted body is journalled. */
export class MaterialAdd {
  private readonly unreadableRecords = new WeakSet<object>();
  constructor(private readonly options: Options) {}
  private envelope(workspace = this.options.workspace) { return { contractVersion: workspaceExtension, instance: this.options.instance, ...(workspace ? { workspace } : {}) }; }
  private failure(code: string, workspace?: string, reason: Reason = { code }) {
    return { ...this.envelope(workspace), ok: false, code, ...(code === 'UNRESOLVED_OPERATION' ? { message: unresolvedOperation.sv, personTexts: unresolvedOperation } : {}), ...(code === 'BUSY' && reason.code === 'UNRESOLVED_OPERATION' ? { message: importBusy.sv, personTexts: importBusy } : {}), ...(code === 'UNSUPPORTED_FORMAT' ? { message: unsupportedFormat.sv, personTexts: unsupportedFormat } : {}), ...(code === 'INVALID_INPUT' ? { message: workspaceReadTexts.INVALID_INPUT.sv, personTexts: workspaceReadTexts.INVALID_INPUT } : {}), ...(reason.code === 'DRIVE_UNSUPPORTED' ? { code: 'DRIVE_UNSUPPORTED', message: driveUnsupported.sv } : {}), effect: ['UNKNOWN', 'OPERATION_DRIFT'].includes(code) ? 'unknown' : 'none', reason };
  }
  private missing(workspace?: string) {
    return { ...this.failure('NOT_FOUND', workspace), message: deletedJournalTexts.sv, personTexts: deletedJournalTexts };
  }
  private reply(receipt: Receipt, lookup = false, mediaType?: string): Record<string, unknown> {
    const unreadable = receipt.outcome === 'confirmed' && receipt.name !== null && (mediaType?.startsWith('image/') || /\.svg$/i.test(receipt.name) || !textMedia(importedMediaType(receipt.name, mediaType)));
    const incomplete = receipt.reason?.code === 'INCOMPLETE_PUBLICATION' && receipt.name ? incompleteImportTexts(receipt.name) : undefined;
    const notice = unreadable ? { sv: `${gateNotRunning.sv} ${importNotReadable.sv}`, en: `${gateNotRunning.en} ${importNotReadable.en}` } : gateNotRunning;
    return { ...(lookup || receipt.outcome === 'confirmed' ? { ...this.envelope(receipt.workspace), ok: true }
      : this.failure(receipt.code!, receipt.workspace, receipt.reason!)), receipt,
      ...(receipt.scan === 'unscanned' ? { message: notice.sv, ...(unreadable ? { personTexts: notice } : {}) } : {}), ...(incomplete ? { code: receipt.code, effect: 'unknown', message: incomplete.sv, personTexts: incomplete } : {}) };
  }
  private time() { return this.options.now?.() ?? Date.now(); }
  private unreadableRecord(error: unknown): never {
    if (unsupportedDrive(error) || error instanceof OwnWorkError) throw error;
    const failure = error && typeof error === 'object' ? error : new Error('Unreadable save record');
    this.unreadableRecords.add(failure);
    throw failure;
  }
  private async readRecord(path: string, inspectedStore?: OwnWorkStore): Promise<RecordEntry | DeletedRecord | null> {
    const handle = await (process.platform === 'win32' ? openRegular(path) : open(path, constants.O_RDONLY | constants.O_NOFOLLOW)).catch(error => { if (error.code === 'ENOENT') return null; return this.unreadableRecord(error); });
    if (!handle) return null;
    const read = async () => {
      const stat = supportedIdentity(await handle.stat());
      if (!stat.isFile() || ((process.platform !== 'win32' || this.options.readOnly) && stat.nlink !== 1) || stat.size > recordBytes) throw Error('UNAVAILABLE');
      const record = JSON.parse(await handle.readFile('utf8'));
      if (process.platform === 'win32') {
        const after = await verifyRegular(path, handle);
        if (this.options.readOnly && after.nlink !== 1n) throw Error('UNAVAILABLE');
      }
      refuseOlderSaveRecord(record, 'unknown');
      if (isDeletedRecord(record, basename(path, '.json'))) return record;
      if (!materialRecordSchema.safeParse(record).success || (process.platform === 'win32' ? basename(path) !== record.operationId + '.json' : !path.endsWith('/' + record.operationId + '.json'))) throw Error('UNAVAILABLE');
      if (record.receipt) {
        const receipt = record.receipt;
        if (receipt.operationId !== record.operationId || receipt.requestDigest !== record.requestDigest || receipt.workspace !== record.workspace ||
            (receipt.outcome === 'confirmed' ? (!record.plan || receipt.code !== null || receipt.reason !== null || receipt.scan !== 'unscanned' || receipt.revision !== record.plan.revision)
              : (!receipt.code || !receipt.reason || receipt.revision !== null || receipt.scan !== null)) ||
            receipt.ref !== (record.plan?.ref ?? null) || receipt.name !== (record.plan?.name ?? null) ||
            (receipt.outcome === 'unknown' && receipt.code !== 'OPERATION_DRIFT')) throw Error('UNAVAILABLE');
      }
      const store = inspectedStore ?? await this.options.store();
      const folder = [store.materialStorage().own, ...this.options.lookupFolders ?? []]
        .find(folder => workspaceReadRef(folder) === record.under);
      if (record.workspace !== `workspace:${(await store.describe('learner')).workspaceId}` ||
          record.plan && (folder === undefined || record.plan.ref !== workspaceReadRef(`${folder}/${record.plan.name}`))) throw Error('UNAVAILABLE');
      return record;
    };
    return withCleanup(read, () => handle.close()).catch(error => this.unreadableRecord(error));
  }
  private async writeRecord(path: string, record: RecordEntry | DeletedRecord) {
    if (Buffer.byteLength(canonical(record)) > recordBytes) throw Object.assign(Error('OPERATION_RECORD_FULL'), { code: 'OPERATION_RECORD_FULL' });
    const store = await this.options.store(), storage = store.materialStorage();
    await storage.verify();
    if (!('state' in record) && record.workspace !== `workspace:${(await store.describe('learner')).workspaceId}` ||
        path !== await storage.path(`_system/own-work/material/${record.operationId}.json`)) throw Error('WORKSPACE_BINDING_CHANGED');
    await storage.write(`_system/own-work/material/${record.operationId}.json`, Buffer.from(canonical(record)), true);
  }
  /** Sidecar-only failures preserve saved bytes; identity failures leave confirmation pending. Existing metadata is never replaced. */
  private async writeSidecar(store: OwnWorkStore, record: RecordEntry): Promise<Receipt['sidecar']> {
    if (!record.plan?.sidecar) return undefined; // Earlier imports are never migrated.
    const storage = store.materialStorage(), locator = `${storage.own}/${record.plan.name}.ps.json`;
    const bytes = Buffer.from(canonical(record.plan.sidecar) + '\n');
    try {
      await storage.verify();
      try { await storage.write(locator, bytes); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const path = await storage.path(locator);
        const handle = await (process.platform === 'win32' ? openRegular(path) : open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK));
        await withCleanup(async () => {
          const stat = supportedIdentity(await handle.stat());
          if (!stat.isFile() || stat.nlink !== 1 || stat.size !== bytes.length || !(await handle.readFile()).equals(bytes)) throw Error('Different sidecar');
          await verifyRegular(path, handle); await storage.verify();
          if (process.platform === 'win32') await flushFile(path); else await handle.sync();
        }, () => handle.close());
      }
      await storage.verify(); await synchroniseDirectory(dirname(await storage.path(locator)));
      return 'saved';
    } catch (error) {
      if (unsupportedDrive(error) || ['WORKSPACE_BINDING_CHANGED', 'UNSAFE_ROOT', 'UNSAFE_PATH'].includes((error as { code?: string }).code ?? '') ||
          (error as Error).message === 'WORKSPACE_BINDING_CHANGED') throw error;
      await storage.verify();
      return 'unavailable';
    }
  }
  private readable(reply: { ok: boolean; code?: string }) {
    if (reply.code === 'DRIVE_UNSUPPORTED') throw new DeliveryError('DRIVE_UNSUPPORTED', driveUnsupported.sv);
    return reply.ok;
  }
  private async visible(record: RecordEntry, reads = this.options.reads, lookup = false, lookupFolder?: string, checkFile = true) {
    const target = record.under === this.options.under || lookup &&
      [...this.options.lookupFolders ?? [], ...lookupFolder === undefined ? [] : [lookupFolder]].some(folder => workspaceReadRef(folder) === record.under);
    if (!sameCallerRoute(record.caller, this.options.caller ?? stdioCaller)) return false;
    if (record.authority !== (this.options.authority ?? 'local:learner:ai') || !target) return false;
    if (!this.readable(await reads.tree({ under: record.under, limit: 1 }))) return false;
    return !checkFile || !record.receipt?.ref || this.readable(await reads.read({ ref: record.receipt.ref, range: { offset: 0, length: 0 } }));
  }
  private async workspaceContext() {
    return await this.options.workspaceRef?.().catch(error => {
      if (unsupportedDrive(error)) throw error;
      return undefined;
    }) ?? this.options.workspace;
  }
  /** Check journal ownership without requiring the current publication destination to be intact. */
  async ownsOperation(operationId: string): Promise<boolean> {
    if (!uuid.safeParse(operationId).success) return false;
    const store = await (this.options.lookupStore ?? this.options.store)();
    await store.verify();
    const storage = store.materialStorage();
    const record = await this.readRecord(await storage.path(`_system/own-work/material/${operationId}.json`), store);
    return !!record && !('state' in record) && sameCallerRoute(record.caller, this.options.caller ?? stdioCaller);
  }
  async lookup(value: unknown): Promise<Record<string, unknown>> {
    let context;
    try { context = await this.workspaceContext(); }
    catch (error) { return this.storageFailure('UNAVAILABLE', undefined, error); }
    if (!context && this.options.workspaceRef) return this.failure('PS_NOT_READY');
    const parsed = z.strictObject({ operationId: uuid }).safeParse(value);
    if (!parsed.success) return this.failure('INVALID_INPUT', context);
    try {
      const provider = this.options.lookupStore ?? this.options.store;
      const store = await provider(), storage = store.materialStorage(); await storage.verify();
      const workspace = `workspace:${(await store.describe('learner')).workspaceId}`;
      const reads = this.pinnedReads(store, workspace, provider);
      const record = await this.readRecord(await storage.path(`_system/own-work/material/${parsed.data.operationId}.json`), store);
      if (record && 'state' in record) return this.missing(context);
      if (!record || !await this.visible(record, reads, true, storage.own)) return this.failure('NOT_FOUND', workspace);
      if (this.time() > record.expires) return this.failure('OPERATION_EXPIRED', workspace);
      return record.receipt ? this.reply(record.receipt, true, record.plan?.mediaType) : this.failure('UNKNOWN', workspace);
    } catch (error) { return this.storageFailure((error as { code?: string }).code === 'WORKSPACE_NOT_PROVISIONED' ? 'PS_NOT_READY' : 'UNAVAILABLE', context, error, 'unknown', true); }
  }
  private pinnedReads(store: OwnWorkStore, workspace: string, provider = this.options.store) {
    return new WorkspaceRead(this.options.instance, async () => {
      if (await provider() !== store) throw Error('WORKSPACE_BINDING_CHANGED');
      await store.verify();
      return { path: store.root, ref: workspace };
    }, { hashLimit: this.options.reads.hashLimit, readOnly: this.options.readOnly ?? false });
  }
  private storageFailure(code: string, workspace: string | undefined, error: unknown, effect: 'none' | 'unknown' = 'none', lookup = false) {
    const texts = savingRefusalTexts(error);
    if ((error as { code?: string }).code === 'UNREADABLE_OPERATION' || error !== null && typeof error === 'object' && this.unreadableRecords.has(error)) {
      const original = operationTexts(error);
      const personTexts = lookup ? unreadableOperationLookup(original) : original;
      return { ...this.failure('UNREADABLE_OPERATION', workspace), effect, message: personTexts.sv, personTexts };
    }
    return { ...this.failure(code, workspace, this.storageReason(error)), ...(texts ? { message: texts.sv, personTexts: texts } : {}) };
  }
  private storageReason(error: unknown): Reason {
    const code = (error as { code?: string }).code;
    if (unsupportedDrive(error)) return { code: 'DRIVE_UNSUPPORTED' };
    const texts = savingRefusalTexts(error);
    if (texts) return { code: 'WRITER_UNAVAILABLE', message: texts.sv };
    if (code === 'WORKSPACE_LAYOUT_MISMATCH') return { code, message: 'Den anslutna arbetsytans struktur skiljer sig från den aktuella strukturen för eget material.' };
    return { code: code === 'ENOSPC' || code === 'EDQUOT' ? 'JOURNAL_CAPACITY' : code === 'OPERATION_RECORD_FULL' ? 'OPERATION_RECORD_FULL' : code === 'JOURNAL_CAPACITY' ? 'JOURNAL_CAPACITY' : code === 'WORKSPACE_NOT_PROVISIONED' ? 'WORKSPACE_NOT_PROVISIONED' : code === 'WRITER_BUSY' ? 'WRITER_BUSY' : 'WORKSPACE_BINDING_CHANGED' };
  }
  async add(value: unknown): Promise<Record<string, unknown>> {
    let context;
    try { context = await this.workspaceContext(); }
    catch (error) { return this.storageFailure('UNAVAILABLE', undefined, error); }
    if (!context && this.options.workspaceRef) return this.failure('PS_NOT_READY');
    if (!bounded(value)) return this.failure('INVALID_INPUT', context);
    const parsed = input.safeParse(value);
    if (!parsed.success) return this.failure('INVALID_INPUT', context);
    // Keep the original object so optional undefined values and ignored nested members cannot disappear before binding.
    const request = value as Request;
    // Bound allocation before decode or digest work; this preflight creates no operation evidence.
    if (request.encoding === 'utf-8' ? Buffer.byteLength(request.content, 'utf8') > addLimit
      : request.content.length > 4 * Math.ceil(addLimit / 3)) return this.failure('TOO_LARGE', context);
    let bytes: Buffer, digest: string;
    try { bytes = decode(request.content, request.encoding, request.mediaType); digest = addDigest(request); } catch { return this.failure('INVALID_INPUT', context); }
    const mediaType = request.mediaType ?? derivedMediaType(request.name, bytes);
    if (!mediaType || request.encoding === 'utf-8' && !addTextMedia(mediaType))
      return this.failure('INVALID_INPUT', context, { code: 'INVALID_INPUT', detail: { fields: ['mediaType'] } });
    let release: (() => Promise<void>) | undefined, pending = false, readingRequestedRecord = false;
    const run = async () => {
    try {
      const store = await this.options.store(), storage = store.materialStorage();
      const workspace = `workspace:${(await store.describe('learner')).workspaceId}`;
      const reads = this.pinnedReads(store, workspace);
      release = await storage.lock(); await storage.verify();
      const directory = await storage.path('_system/own-work/material');
      await mkdir(directory, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
      if (!(await lstat(directory)).isDirectory()) return this.failure('UNAVAILABLE', workspace);
      // Persist the new journal's directory entry and every ancestor created by the native lock.
      for (const locator of ['_system/own-work/material', '_system/own-work/journal', '_system/own-work/created', '_system/own-work', '_system']) {
        await synchroniseDirectory(await storage.path(locator));
      }
      await synchroniseDirectory(store.root);
      const path = await storage.path(`_system/own-work/material/${request.operationId}.json`);
      readingRequestedRecord = true;
      const loaded = await this.readRecord(path);
      readingRequestedRecord = false;
      if (loaded && 'state' in loaded) return this.missing(workspace);
      let record: RecordEntry | null = loaded;
      if (record) {
        if (!await this.visible(record, reads, false, undefined, false)) return this.failure('NOT_FOUND', workspace);
        if (this.time() > record.expires) return this.failure('OPERATION_EXPIRED', workspace);
        // Before encoding support, explicit base64 was digested as an extension. Only
        // unversioned records may match that exact earlier form; retain their original digest.
        if (record.requestDigest !== digest && !(record.digestVersion === undefined && request.encoding === 'base64' &&
            record.requestDigest === requestDigest(request, true))) return this.failure('OPERATION_MISMATCH', workspace);
        if (record.plan) {
          const target = await storage.path(`${storage.own}/${record.plan.name}`);
          const stat = await lstat(target).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
          if (stat) supportedIdentity(stat);
          await storage.verify();
          if (!stat || !record.receipt && (stat.isDirectory() || stat.isFile() && stat.size > addLimit)) {
            await this.writeRecord(path, deletedRecord(record.operationId)); return this.missing(workspace);
          }
        }
        if (record.receipt) {
          if (!await this.visible(record, reads)) return this.failure('NOT_FOUND', workspace);
          return this.reply(record.receipt, false, record.plan?.mediaType);
        }
      } else {
        // Bound record count and reserve the full receipt before recording or publishing anything.
        const files = (await readdir(directory)).filter(name => !osMetadata(name) && !temporaryName(name) && !/^[0-9a-f-]{36}\.json\.pending-[0-9a-f-]{36}$/.test(name));
        let used = 0;
        for (const file of files) used += (await lstat(await storage.path(`_system/own-work/material/${file}`))).size;
        if (files.filter(name => name.endsWith('.json')).length >= 1_000 || used + recordBytes > 32 * 1024 * 1024) return this.failure('UNAVAILABLE', workspace, { code: 'JOURNAL_CAPACITY' });
        const reservedNames = new Set<string>();
        for (const file of files.filter(file => /^[0-9a-f-]{36}\.json$/.test(file))) {
          const earlier = await this.readRecord(await storage.path('_system/own-work/material/' + file));
          if (earlier && 'state' in earlier) continue;
          if (earlier?.plan && !earlier.receipt) {
            reservedNames.add(earlier.plan.name.toLowerCase());
            if (earlier.plan.sidecar) reservedNames.add((earlier.plan.name + '.ps.json').toLowerCase());
          }
          if (earlier && !earlier.receipt && this.time() <= earlier.expires) return { ...this.failure('BUSY', workspace, { code: 'UNRESOLVED_OPERATION' }),
            ...(earlier.authority === (this.options.authority ?? 'local:learner:ai') && sameCallerRoute(earlier.caller, this.options.caller ?? stdioCaller) ? { blockingOperationId: earlier.operationId } : {}) };
        }
        record = { caller: this.options.caller ?? stdioCaller, format: 2, digestVersion: 1, workspace, authority: this.options.authority ?? 'local:learner:ai', under: request.under === this.options.under ? request.under : null,
          operationId: request.operationId, requestDigest: digest, expires: this.time() + receiptRetention * 86400000, plan: null, receipt: null };
        const refuse = async (code: string, reason: Reason = { code }) => {
          record!.receipt = this.receipt(record!, workspace, 'refused', code, reason);
          await this.writeRecord(path, record!); return this.reply(record!.receipt!);
        };
        if (request.under !== this.options.under || !this.readable(await reads.tree({ under: request.under, limit: 1 }))) return await refuse('NOT_FOUND');
        if (bytes.length > addLimit) return await refuse('TOO_LARGE');
        if (!accepts.includes(mediaType)) return await refuse('UNSUPPORTED_FORMAT');
        // Imported text may never mint native document identities or block markers.
        const protectedKey = protectedStructure(bytes);
        if (protectedKey) return await refuse('NOT_WRITABLE', { code: 'PROTECTED_KEY', detail: { key: protectedKey } });
        if (!workspaceReadAdmitted(`${storage.own}/${request.name}`)) return await refuse('NOT_ADMITTED');
        const originalExtension = extname(request.name), mediaExtension = storedExtensions[mediaType]!;
        const ext = originalExtension + (originalExtension && !ordinaryStoredExtensions.includes(originalExtension.toLowerCase()) &&
          originalExtension.toLowerCase() !== mediaExtension ? mediaExtension : '');
        const base = request.name.slice(0, request.name.length - originalExtension.length);
        const existing = new Set((await readdir(await storage.path(storage.own))).map(item => item.normalize('NFC').toLowerCase()));
        let stored = '';
        for (let index = 1; index <= 1000; index++) {
          const candidate = `${base}${index === 1 ? '' : ` ${index}`}${ext}`;
          if (![candidate, candidate + '.ps.json'].some(value => existing.has(value.toLowerCase()) || reservedNames.has(value.toLowerCase()))) { stored = candidate; break; }
        }
        if (!stored || Buffer.byteLength(stored) > 255 || !workspaceReadAdmitted(`${storage.own}/${stored}`)) return await refuse('NOT_ADMITTED');
        record.plan = { name: stored, ref: workspaceReadRef(`${storage.own}/${stored}`), revision: hash(bytes), scan: 'unscanned', origin: 'unknown', mediaType,
          sidecar: { ps: metadataBlock('unknown', 'learner', request.operationId, new Date(this.time()).toISOString()), file: { sha256: hash(bytes), bytes: bytes.length } } };
        await this.writeRecord(path, record); pending = true; this.options.fault?.('prepared');
      }
      pending = true;
      if (!record.plan) return this.failure('UNKNOWN', workspace);
      const target = await storage.path(`${storage.own}/${record.plan.name}`);
      if (await this.options.store() !== store) throw Error('WORKSPACE_BINDING_CHANGED');
      await storage.verify();
      // Only the call that prepared the record may publish; a retry only inspects.
      let inspect = loaded !== null;
      if (!inspect) {
        try { await storage.write(`${storage.own}/${record.plan.name}`, bytes, false, 'material'); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; inspect = true; }
      }
      if (inspect) {
        const refuseCollision = async () => {
          record.receipt = this.receipt(record, workspace, 'refused', 'NOT_WRITABLE', { code: 'NOT_WRITABLE' });
          await this.writeRecord(path, record); return this.reply(record.receipt, false, record.plan?.mediaType);
        };
        const read = await reads.read({ ref: record.plan.ref });
        this.readable(read);
        if (!loaded && !read.ok && ['TOO_LARGE', 'NOT_A_FILE'].includes(read.code!)) return await refuseCollision();
        if (!read.ok) throw Error('Existing publication is unreadable');
        const content = Buffer.from(read.content!, read.encoding === 'base64' ? 'base64' : 'utf8');
        const restored = read.bom ? Buffer.concat([Buffer.from([239, 187, 191]), content]) : content;
        if (hash(restored) !== record.plan.revision) {
          if (loaded) {
            record.receipt = this.receipt(record, workspace, 'unknown', 'OPERATION_DRIFT', { code: 'INCOMPLETE_PUBLICATION' });
            await storage.verify(); await this.writeRecord(path, record);
            return this.reply(record.receipt, false, record.plan?.mediaType);
          }
          return await refuseCollision();
        }
        if (process.platform === 'win32') await flushFile(target);
        else { const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
          try { await handle.sync(); } finally { await handle.close(); } }
      }
      if (await this.options.store() !== store) return this.failure('UNKNOWN', workspace);
      await storage.verify();
      await synchroniseDirectory(dirname(target)); this.options.fault?.('file_published');
      const sidecar = await this.writeSidecar(store, record);
      this.options.fault?.('published');
      await store.logChange({ eventRef: record.operationId, operationId: record.operationId, caller: record.caller, kind: 'add', ref: record.operationId, revision: record.plan.revision, path: target, route: 'material_add_sek', scan: record.plan.scan });
      // Earlier pending plans may lack a type. The bound replay supplies it at first confirmation;
      // settled historical receipts returned above are never backfilled.
      record.plan.mediaType ??= mediaType;
      record.confirmationVersion = 1;
      record.receipt = this.receipt(record, workspace, 'confirmed');
      if (sidecar !== undefined) record.receipt.sidecar = sidecar;
      await this.writeRecord(path, record);
      this.options.fault?.('confirmed');
      confirmedRegisterWrite(store.root, `${storage.own}/${record.plan.name}`);
      return this.reply(record.receipt, false, record.plan?.mediaType);
    } catch (error) {
      return pending || (error as { recorded?: boolean }).recorded ? this.failure('UNKNOWN', context, unsupportedDrive(error) ? this.storageReason(error) : { code: 'UNKNOWN' }) : this.storageFailure((error as { code?: string }).code === 'WRITER_BUSY' ? 'BUSY' : (error as { code?: string }).code === 'WORKSPACE_NOT_PROVISIONED' ? 'PS_NOT_READY' : 'UNAVAILABLE', context, error, readingRequestedRecord ? 'unknown' : 'none');
    }
    };
    const reply = await run();
    // The primary refusal survives cleanup; a release failure after success leaves an uncertain effect.
    if (!reply.ok) await release?.().catch(() => undefined);
    else try { await release?.(); }
    catch (error) { return this.failure('UNKNOWN', context, unsupportedDrive(error) ? this.storageReason(error) : { code: 'UNKNOWN' }); }
    return reply;
  }

  private receipt(record: RecordEntry, workspace: string, outcome: Receipt['outcome'], code: string | null = null, reason: Reason | null = null): Receipt {
    record.expires = this.time() + receiptRetention * 86400000;
    return { ...('caller' in record ? { caller: record.caller } : {}), operationId: record.operationId, requestDigest: record.requestDigest, outcome, code, reason, currentRevision: null,
      beforeRevision: null, revision: outcome === 'confirmed' ? record.plan!.revision : null,
      ...(outcome === 'confirmed' ? { changes: { mediaType: record.plan!.mediaType! } } : {}),
      ref: record.plan?.ref ?? null, name: record.plan?.name ?? null, at: record.plan?.sidecar?.ps.created ?? new Date(this.time()).toISOString(), actor: 'learner',
      instance: this.options.instance, workspace, scan: outcome === 'confirmed' ? record.plan!.scan : null };
  }
}
