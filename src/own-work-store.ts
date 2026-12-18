import { ownWorkLockHelperPath } from './own-work-lock-helper.js';
import { damagedOwnWork, olderOwnWork, duplicateIdentity, saveOutcomeUnknown, courseListFolder, courseFolderNameInvalid, courseFolderMissing, courseFolderNameUnavailable, courseFolderOutcomeUnknown, courseFolderJournalFull, courseFolderCreated } from './person-texts.js';
import { coursePath, courseSegments, courseFolderPath, refuseCourse, refuseCourseFolderName, type CourseLocation } from './course-location.js';
import { loadCourseLayout, type CourseLayout } from './course-layout.js';
import { loadCourseKinds, type CourseKinds } from './course-kinds.js';
import { courseFolderKindInvalid, courseFolderKindUnrecorded } from './person-texts.js';
import { resolvedRead } from './resolved-read.js';
import { OlderWorkDocument } from './older-work-document.js';
import { firstSentenceView } from './person-view.js';
import { namedSave } from './saved-file.js';
import { modifiedAt, workspaceReadAdmitted, workspaceReadPath, workspaceReadRef } from './workspace-read.js';
import { appendLog, changeLine, callerSchema, stdioCaller, sameCallerRoute, type Caller, type EventLine } from './workspace-logs.js';
import { withCleanup } from './cleanup.js';
import { deletedRecord, isDeletedRecord, missingSaveTexts, refuseOlderSaveRecord, type DeletedRecord } from './journal-record.js';
import { osMetadata } from './os-metadata.js';
import { constants, type BigIntStats, type Dirent } from 'node:fs';
import { temporaryName } from './publication-temporary.js';
import { hasVisiblePublicationPair, publicationPair } from './publication-pair.js';
import { inspectStudyFolder } from './older-study-folder.js';
import { olderStudyFolder, personLanguage } from './person-texts.js';
import { publishFile } from './publication.js';
import { unsupportedDrive, supportedIdentity, supportedLocation, flushFile, heldPath, openInHeldDirectory, openRegular, pathHandleStat, pathAncestors, removeTemporary, replaceFile, sameIdentity, samePath, nativePath, storedBase, synchroniseDirectory as windowsSynchroniseDirectory, validStoredSegment, verifyComponent, verifyRegular, withinPath, type Identity } from './platform.js';
import { metadataWriter as writer } from './ps-metadata.js';
import { publishedUsageEdit } from './usage-observation.js';
import { confirmedRegisterWrite } from './register-observation.js';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, opendir, readdir, realpath, rename, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { LockRelease } from './python-lock.js';
import { acquireQueuedLock } from './writer-lock.js';
import { fileURLToPath } from 'node:url';
import { isMap, isSeq } from 'yaml';
import { z } from 'zod';
import { Changes, type RunContent, validateRunContent, createOwnDocument, documentLimit, hashBytes, isUuid, ownWorkFrontmatter, OwnDocument, OwnWorkError, refuse } from './own-work-document.js';

export async function synchroniseDirectory(path: string) {
  if (process.platform === 'win32') return windowsSynchroniseDirectory(path);
  const handle = await open(path, constants.O_RDONLY);
  try { await handle.sync(); } finally { await handle.close(); }
}

async function releaseWriter(release: () => Promise<void>) {
  try { await release(); }
  catch (error) {
    if (unsupportedDrive(error)) Object.assign(error as Error, { effect: 'unknown' });
    throw error;
  }
}
export const serviceId = 'sekundanten';
export const requestLimit = 512 * 1024;
const journalLimit = 32 * 1024 * 1024;
const recordLimit = 1000;
const listCursorKey = randomBytes(32);
const listPathCompare = (left: string, right: string) => {
  const a = left.normalize('NFC'), b = right.normalize('NFC');
  return a < b ? -1 : a > b ? 1 : left < right ? -1 : left > right ? 1 : 0;
};
function listCursor(value: object) {
  const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', listCursorKey, nonce);
  const payload = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), payload]).toString('base64url');
}
function listAfter(cursor: string, stamp: string): string {
  try {
    const bytes = Buffer.from(cursor, 'base64url');
    if (bytes.length < 29 || bytes.toString('base64url') !== cursor) return refuse('INVALID_INPUT');
    const decipher = createDecipheriv('aes-256-gcm', listCursorKey, bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const value = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'));
    if (value.stamp !== stamp || typeof value.path !== 'string') return refuse('INVALID_INPUT');
    return value.path;
  } catch { return refuse('INVALID_INPUT'); }
}
export type Actor = 'learner' | 'observer' | 'ai';
export interface Target { serviceId: string; workspaceId: string; objectId: string }
export interface CommitRequest { target: Target; operationId: string; expectedRevision: string; changes: Changes }
const uuidSchema = z.string().refine(isUuid);
const markerSchema = z.strictObject({
  format: z.literal(1), purpose: z.literal('synthetic-development'), serviceId: z.literal(serviceId),
  storeId: uuidSchema, root: z.string(),
  documents: z.array(z.strictObject({ objectId: uuidSchema, path: z.string(), role: z.enum(['master', 'snapshot']), editable: z.boolean() })).length(2),
  source: z.strictObject({ path: z.string(), sha256: z.string(), reference: z.strictObject({ serviceId: z.literal(serviceId), workspaceId: uuidSchema, objectId: uuidSchema, revision: z.string() }) }),
  result: z.strictObject({ objectId: uuidSchema, path: z.string(), sha256: z.string() }),
});
type Marker = z.infer<typeof markerSchema>;
interface CatalogueEvidence { documents: Map<string, Entry>; duplicates: Set<string>; uncertain: boolean; folder: string; stat: BigIntStats }
interface DamagedDocument { path: string; code: string; diagnosticObjectId: string | undefined }
interface Entry { objectId: string; path: string; role: 'master' | 'snapshot'; editable: boolean; format?: 'older' }
/**
 * Where the store finds its documents and keeps its journal. A synthetic workspace catalogues them in its own marker;
 * her folder, made by init, has no such marker (the basis would read one as an overlap), so its documents are the
 * service-managed Markdown files directly in the layout's own-material folder, and its journal sits under `_system/`.
 */
interface Layout {
  purpose: 'synthetic-development' | 'learner-folder'; storeId: string; markerPath: string; markerLimit: number; journal: string;
  documents?: Entry[]; own?: string; created?: string; source?: Marker['source']; result?: Marker['result'];
  courseLayout?: CourseLayout;
  courseKinds?: CourseKinds;
  course?: { folder: string; digest: string; reserved: string[]; layout: '1' | '2' };
}
export interface CreateRequest extends CourseLocation, RunContent { operationId: string; title: string }
interface Created { caller?: Caller; format: 2; state: 'prepared' | 'confirmed'; operationId: string; actor: Actor; requestDigest: string; target: Target; name?: string; ref?: string; receiptPending?: true; revision: string; at?: string; instance?: string }
const initMarkerSchema = z.object({ format: z.literal('init-workspace-basis-1'), service: z.literal('sek'), workspace: z.string().regex(/^workspace:[0-9a-f-]{36}$/) });
const createdKeys = ['format', 'state', 'operationId', 'actor', 'requestDigest', 'target', 'revision'];
const folderRecordSchema = z.strictObject({
  format: z.literal('sek-course-folder-1'), state: z.enum(['prepared', 'confirmed']), operationId: uuidSchema,
  requestDigest: z.string().regex(/^[a-f0-9]{64}$/), caller: callerSchema, actor: z.literal('learner'),
  course: z.string(), path: z.string(), name: z.string(), objectId: uuidSchema, at: z.string().datetime({ precision: 3 }), instance: uuidSchema,
  identity: z.strictObject({ dev: z.string().regex(/^\d+$/), ino: z.string().regex(/^-?[1-9]\d*$/) }).optional(),
}).refine(record => record.state !== 'confirmed' || !!record.identity);
type FolderRecord = z.infer<typeof folderRecordSchema>;
const folderKindsLimit = 64 * 1024;
const folderKindsSchema = z.strictObject({
  format: z.literal('sek-folder-kinds-1'),
  folders: z.record(z.string().min(1).refine(courseFolderPath), z.string().regex(/^[a-z][a-z-]*$/)),
});
const folderPresentation = (personTexts: { sv: string; en: string }) => ({ message: personTexts.sv, personTexts, personView: firstSentenceView('/personTexts') });
// New names share the stored-name rule on every platform; existing documents keep their names.
function fileBase(title: string) {
  return storedBase(title, 'Utan titel');
}
interface ReceiptDetails { ref: string | null; name: string | null; at: string; instance: string }
interface Operation { receiptDetails?: ReceiptDetails; caller?: Caller; format: 2; state: 'prepared' | 'unconfirmed' | 'confirmed' | 'conflict' | 'no_change'; target: Target; operationId: string; actor: Actor; requestDigest: string; beforeRevision: string; resultingRevision?: string; proposedRevision?: string; observedRevision?: string; preparedAt?: string }
interface Refusal { receiptDetails?: ReceiptDetails; blockingOperationId?: string; caller?: Caller; format: 2; state: 'refused'; target: Target; operationId: string; actor: Actor; requestDigest: string; code: string; effect: 'none' }
type JournalEntry = Operation | Refusal | DeletedRecord;
// The only codes a refused record may hold: refusals of the request or the document after the target and writer are established.
// Anything else (an unpermitted writer, an unestablished target, the journal itself) leaves no record, and a journal entry with any other code is unreadable.
const recordableCodes = new Set(['ALIAS_REFUSED', 'AMBIGUOUS_PATCH', 'BODY_FRONTMATTER_REFUSED', 'DOCUMENT_TOO_LARGE', 'DUPLICATE_IDENTITY', 'DUPLICATE_KEY', 'EMPTY_CHANGE', 'FRONTMATTER_MISSING',
  'FRONTMATTER_UNCLOSED', 'IDENTITY_CHANGED', 'IMMUTABLE_RESULT_CHANGED', 'INVALID_BLOCK', 'INVALID_BLOCK_TEXT', 'INVALID_LINE_ENDINGS', 'INVALID_PROPERTIES', 'INVALID_PROPERTY_KEY', 'INVALID_PROPERTY_VALUE',
  'INVALID_UTF8', 'IO_ERROR', 'MALFORMED_YAML', 'NOT_SAVED', 'MAPPING_UNAVAILABLE', 'NON_STRING_KEY', 'PATCH_VALIDATION_FAILED', 'PROPERTY_LIMIT', 'PROPERTY_UNSUPPORTED', 'REQUEST_TOO_LARGE',
  'OLD_DOCUMENT_FORMAT', 'RESERVED_PROPERTY', 'SERVICE_MAPPING_UNSUPPORTED', 'UNRESOLVED_OPERATION', 'UNSUPPORTED_YAML']);
const refusalCode = (value: unknown) => typeof value === 'string' && recordableCodes.has(value);
// Requests nested deeper than this are refused before any digest, because canonicalisation recurses.
const nestingLimit = 64;
function withinNesting(value: unknown) {
  const pending: [unknown, number][] = [[value, 0]];
  while (pending.length) {
    const [item, depth] = pending.pop()!;
    if (!item || typeof item !== 'object') continue;
    if (depth >= nestingLimit) return false;
    for (const child of Object.values(item)) pending.push([child, depth + 1]);
  }
  return true;
}
const exactKeys = (value: object, required: string[], optional: string[] = []) => required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
const validTarget = (value: unknown): value is Target => !!value && typeof value === 'object' && !Array.isArray(value) && exactKeys(value, ['serviceId', 'workspaceId', 'objectId']) &&
  (value as Target).serviceId === serviceId && isUuid((value as Target).workspaceId) && isUuid((value as Target).objectId);
const operationKeys = ['format', 'state', 'target', 'operationId', 'actor', 'requestDigest', 'beforeRevision'];
const canonicalValue = (value: unknown): unknown => Array.isArray(value) ? value.map(canonicalValue) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalValue((value as Record<string, unknown>)[key])])) : value;
export const canonical = (value: unknown) => JSON.stringify(canonicalValue(value));
/** A damaged service mapping is evidence of uncertainty, never a source of an inferred identity. */
function serviceMappingCandidate(text: string) {
  // When parsing fails, retain collection starts and truncated headers as evidence,
  // but ordinary scalar ps/parts values do not make a note a service document.
  const carriesServiceKey = (front: string) => {
    for (const match of front.matchAll(/(?:^|[\n{,])[ \t]*(sek|ps|parts|"sek"|"ps"|"parts"|'sek'|'ps'|'parts')[ \t]*:/g)) {
      const key = match[1]!.replace(/["']/g, '');
      if (key === 'sek') return true;
      const rest = front.slice(match.index! + match[0].length);
      if (/^[ \t]*(?:[\[{]|(?:#[^\r\n]*)?\s*$)/.test(rest)) return true;
      const gap = /^[ \t]*(?:#[^\r\n]*)?\r?\n(?:[ \t]*(?:#[^\r\n]*)?\r?\n)*/.exec(rest);
      if (!gap) continue;
      const child = rest.slice(gap[0].length);
      if (key === 'ps' && /^[ \t]+[^\s#][^\r\n]*:/.test(child)) return true;
      if (key === 'parts' && /^[ \t]*-/.test(child)) return true;
    }
    return false;
  };
  try {
    const { front, yaml } = ownWorkFrontmatter(text);
    const parts = yaml.get('parts', true);
    return yaml.has('sek') || isMap(yaml.get('ps', true)) || isSeq(parts) && parts.items.every(isMap) ||
      yaml.errors.length > 0 && carriesServiceKey(front);
  } catch {
    if (!/^\uFEFF?---\r?\n/.test(text)) return false;
    return carriesServiceKey(text.replace(/^\uFEFF?---\r?\n/, '').split(/^---(?:\r?\n|$)/m)[0]!);
  }
}

// A parsed ID may narrow refusal wording only. It never selects or authorises a file.
function diagnosticObjectId(text: string) {
  try {
    const { yaml } = ownWorkFrontmatter(text);
    if (yaml.errors.length || yaml.warnings.length) return undefined;
    const ps = yaml.get('ps', true), sek = yaml.get('sek', true);
    const ids = [isMap(ps) ? ps.get('id') : undefined, isMap(sek) ? sek.get('document_id') : undefined].filter(isUuid);
    return ids.length && new Set(ids).size === 1 ? ids[0] : undefined;
  } catch { return undefined; }
}
const validRevision = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export async function exclusiveFile(path: string, bytes: Buffer, published?: (identity: Identity) => void) {
  if (osMetadata(basename(path))) refuse('UNSAFE_PATH');
  return publishFile(path, bytes, { ...(published ? { published } : {}) });
}
interface ReadOptions { readOnly?: boolean }
async function boundedRead(path: string, maximum: number, { prefix = false, readOnly = false }: ReadOptions & { prefix?: boolean } = {}): Promise<Buffer> {
  if (process.platform !== 'win32') {
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = supportedIdentity(await handle.stat());
      if (!stat.isFile() || stat.nlink !== 1 || !prefix && stat.size > maximum) refuse('UNSUPPORTED_FILE');
      const buffer = Buffer.alloc(maximum + 1);
      let used = 0;
      while (used < buffer.length) { const result = await handle.read(buffer, used, buffer.length - used); if (!result.bytesRead) break; used += result.bytesRead; }
      if (!prefix && used > maximum) refuse('DOCUMENT_TOO_LARGE');
      return buffer.subarray(0, used);
    } finally { await handle.close(); }
  }

  const handle = await openRegular(path).catch(error => { if (error.code === 'UNSAFE_FILE') refuse('UNSUPPORTED_FILE'); throw error; });
  return withCleanup(async () => {
    const stat = supportedIdentity(await handle.stat());
    if (readOnly && stat.nlink !== 1) refuse('NOT_FOUND');
    if (!stat.isFile() || !prefix && stat.size > maximum) refuse('UNSUPPORTED_FILE');
    const buffer = Buffer.alloc(maximum + 1);
    let used = 0;
    while (used < buffer.length) { const result = await handle.read(buffer, used, buffer.length - used); if (!result.bytesRead) break; used += result.bytesRead; }
    if (!prefix && used > maximum) refuse('DOCUMENT_TOO_LARGE');
    const after = await verifyRegular(path, handle);
    if (readOnly && after.nlink !== 1n) refuse('NOT_FOUND');
    return buffer.subarray(0, used);
  }, () => handle.close());
}
/** Re-check inside each Windows replacement attempt, retaining the observed conflict revision. */
export async function replaceOwnWorkFile(from: string, to: string, expectedRevision: string, verify: () => Promise<void>, platform = process.platform) {
  await replaceFile(from, to, platform, undefined, undefined, async () => {
    await verify();
    const currentRevision = hashBytes(await boundedRead(to, documentLimit));
    if (currentRevision !== expectedRevision) throw Object.assign(new OwnWorkError('CONFLICT'), { currentRevision });
  });
}
// `renamed` is told once the bytes are at their path and before the directory is synchronised.
async function atomicFile(path: string, bytes: Buffer, renamed?: () => void) {
  if (process.platform !== 'win32' && process.platform !== 'linux') {
    const temporary = join(dirname(path), `.pending-${randomUUID()}`);
    try { await exclusiveFile(temporary, bytes); await rename(temporary, path); renamed?.(); await synchroniseDirectory(dirname(path)); }
    finally { await unlink(temporary).catch(() => undefined); }
    return;
  }

  await publishFile(path, bytes, { replace: true, ...(renamed ? { renamed } : {}) });
}

export class OwnWorkStore {
  readonly runtimeId = randomUUID();
  private readonly publicationPlatform = process.platform;
  private readonly materialDirectories = new Map<string, Identity>();
  private heldLock: LockRelease | undefined;
  private readonly windowsMaterialDirectories = new Map<string, Identity>();
  // Keep the connection's read policy through service-file reads and selected course stores.
  private constructor(readonly root: string, private readonly layout: Layout, private readonly markerDigest: string,
    private readonly fault: ((phase: string) => void) | undefined, private readonly caller: Caller = stdioCaller, private readonly validatedCreations = new Map<string, BigIntStats>(), private readonly readOptions: ReadOptions = {}) {}
  private get readOnly() { return this.readOptions.readOnly ?? false; }
  private readBounded(path: string, maximum: number, options: { prefix?: boolean } = {}) {
    return boundedRead(path, maximum, { ...options, ...this.readOptions });
  }
  static async connect(path: string, fault?: (phase: string) => void, caller: Caller = stdioCaller, readOptions: ReadOptions = {}) {
    if (process.platform !== 'win32') {
      const root = resolve(path);
      if (await realpath(root) !== root) refuse('UNSAFE_ROOT');
      const markerBytes = await boundedRead(join(root, '.sekundanten-workspace.json'), 16 * 1024, readOptions);
      const marker = markerSchema.safeParse(JSON.parse(markerBytes.toString('utf8')));
      if (!marker.success || marker.data.root !== root) refuse('WORKSPACE_NOT_PROVISIONED');
      if (new Set(marker.data.documents.map(document => document.objectId)).size !== 2 || new Set(marker.data.documents.map(document => document.path)).size !== 2 || marker.data.documents.some(document => document.objectId === marker.data.result.objectId)) refuse('INVALID_CATALOGUE');
      const store = new OwnWorkStore(root, { purpose: 'synthetic-development', storeId: marker.data.storeId, markerPath: '.sekundanten-workspace.json', markerLimit: 16 * 1024,
        journal: '.journal', documents: marker.data.documents, source: marker.data.source, result: marker.data.result }, hashBytes(markerBytes), fault, caller, undefined, readOptions);
      if (!(await lstat(await store.safePath('.journal'))).isDirectory()) refuse('JOURNAL_UNAVAILABLE');
      for (const item of [...marker.data.documents, marker.data.source, marker.data.result]) await store.safePath(item.path);
      const pinnedRoot = supportedIdentity(await lstat(root, { bigint: true })); store.materialDirectories.set(root, pinnedRoot);
      return store;
    }

    nativePath(path);
    await supportedLocation(path);
    const root = resolve(path);
    if (!samePath(await realpath(root), root)) refuse('UNSAFE_ROOT');
    const markerBytes = await boundedRead(join(root, '.sekundanten-workspace.json'), 16 * 1024, readOptions);
    const marker = markerSchema.safeParse(JSON.parse(markerBytes.toString('utf8')));
    if (!marker.success || !samePath(marker.data.root, root)) refuse('WORKSPACE_NOT_PROVISIONED');
    if (new Set(marker.data.documents.map(document => document.objectId)).size !== 2 || new Set(marker.data.documents.map(document => document.path)).size !== 2 || marker.data.documents.some(document => document.objectId === marker.data.result.objectId)) refuse('INVALID_CATALOGUE');
    const store = new OwnWorkStore(root, { purpose: 'synthetic-development', storeId: marker.data.storeId, markerPath: '.sekundanten-workspace.json', markerLimit: 16 * 1024,
      journal: '.journal', documents: marker.data.documents, source: marker.data.source, result: marker.data.result }, hashBytes(markerBytes), fault, caller, undefined, readOptions);
    if (!(await lstat(await store.safePath('.journal'))).isDirectory()) refuse('JOURNAL_UNAVAILABLE');
    for (const item of [...marker.data.documents, marker.data.source, marker.data.result]) await store.safePath(item.path);
    store.windowsMaterialDirectories.set(root, supportedIdentity(await lstat(root, { bigint: true })));
    return store;
  }
  /**
   * Her folder, completed by init and bound by the runtime check. `own` is the layout's own-material folder; the store id is
   * the init marker's workspace identity. Connection only reads; journal directories wait for an authorised write.
   */
  static async connectFolder(path: string, own: string, ref: string, fault?: (phase: string) => void, caller: Caller = stdioCaller, readOptions: ReadOptions = {}) {
    const courseLayout = await loadCourseLayout(fileURLToPath(new URL('../', import.meta.url)));
    const courseKinds = await loadCourseKinds(fileURLToPath(new URL('../', import.meta.url)));
    if (process.platform !== 'win32') {
      const root = resolve(path);
      if (await realpath(root) !== root) refuse('UNSAFE_ROOT');
      const markerBytes = await boundedRead(join(root, '.sekundanten.json'), 64 * 1024, readOptions);
      const marker = initMarkerSchema.safeParse(JSON.parse(markerBytes.toString('utf8')));
      if (!marker.success || marker.data.workspace !== ref || !isUuid(ref.slice('workspace:'.length))) refuse('WORKSPACE_NOT_PROVISIONED');
      const store = new OwnWorkStore(root, { purpose: 'learner-folder', storeId: ref.slice('workspace:'.length), markerPath: '.sekundanten.json', markerLimit: 64 * 1024,
        journal: '_system/own-work/journal', own, created: '_system/own-work/created', courseLayout, courseKinds }, hashBytes(markerBytes), fault, caller, undefined, readOptions);
      const folder = await lstat(await store.safePath(own), { bigint: true }).catch(error => { if (unsupportedDrive(error)) throw error; return undefined; });
      if (folder) supportedIdentity(folder);
      if (!folder?.isDirectory()) refuse('WORKSPACE_NOT_PROVISIONED');
      const rootStat = supportedIdentity(await lstat(root, { bigint: true }));
      store.materialDirectories.set(root, rootStat);
      store.materialDirectories.set(join(root, own), folder);
      return store;
    }

    nativePath(path);
    await supportedLocation(path);
    const root = resolve(path);
    if (!samePath(await realpath(root), root)) refuse('UNSAFE_ROOT');
    const markerBytes = await boundedRead(join(root, '.sekundanten.json'), 64 * 1024, readOptions);
    const marker = initMarkerSchema.safeParse(JSON.parse(markerBytes.toString('utf8')));
    if (!marker.success || marker.data.workspace !== ref || !isUuid(ref.slice('workspace:'.length))) refuse('WORKSPACE_NOT_PROVISIONED');
    const store = new OwnWorkStore(root, { purpose: 'learner-folder', storeId: ref.slice('workspace:'.length), markerPath: '.sekundanten.json', markerLimit: 64 * 1024,
      journal: '_system/own-work/journal', own, created: '_system/own-work/created', courseLayout, courseKinds }, hashBytes(markerBytes), fault, caller, undefined, readOptions);
    const folder = await lstat(await store.safePath(own), { bigint: true }).catch(error => { if (unsupportedDrive(error)) throw error; return undefined; });
    if (folder) supportedIdentity(folder);
    if (!folder?.isDirectory()) refuse('WORKSPACE_NOT_PROVISIONED');
    const rootStat = supportedIdentity(await lstat(root, { bigint: true }));
    store.windowsMaterialDirectories.set(root, rootStat);
    store.windowsMaterialDirectories.set(join(root, own), supportedIdentity(await lstat(join(root, own), { bigint: true })));
    return store;
  }
  /** Log acts only in a learner folder. A failed line never changes the operation outcome. */
  async logChange(input: Pick<EventLine, 'eventRef' | 'kind' | 'ref' | 'revision' | 'route' | 'operationId'> & { path: string; scan?: 'unscanned' | null; caller?: Caller | undefined }) {
    if (this.layout.purpose !== 'learner-folder') return;
    const identity = this.windowsMaterialDirectories.get(this.root) ?? this.materialDirectories.get(this.root);
    if (!identity) return;
    await appendLog({ path: this.root, identity, ...(this.layout.course ? { under: this.layout.course.folder } : {}) }, 'events.jsonl',
      changeLine({ caller: this.caller, ...input, path: relative(this.root, input.path).split('\\').join('/') }),
      { sync: true, ...(this.layout.course ? { beforeWrite: () => this.verify() } : {}) });
  }
  /** Bounded unchanged-byte imports share the native writer lock and folder safety checks. */
  materialStorage() {
    if (!this.layout.own || !this.layout.created) refuse('CREATE_UNSUPPORTED');
    return { own: this.layout.own, path: (locator: string) => this.safePath(locator),
      write: (locator: string, bytes: Buffer, replace = false, publicationKind?: 'material') => this.writeMaterial(locator, bytes, replace, publicationKind),
      verify: async () => {
        await this.verify(); await this.verifyDirectoryBinding(this.root);
        await this.verifyDirectoryBinding(await this.safePath(this.layout.own!));
      }, lock: () => this.lock() };
  }
  private async writeMaterial(locator: string, bytes: Buffer, replace: boolean, publicationKind?: 'material') {
    if (process.platform !== 'win32') {
      const own = this.layout.own!;
      if (replace ? !/^_system\/own-work\/material\/[0-9a-f-]{36}\.json$/.test(locator)
        : dirname(locator) !== own) refuse('UNSAFE_PATH');
      const path = await this.safePath(locator), directory = dirname(path);
      const guards: { path: string; handle: Awaited<ReturnType<typeof open>>; dev: bigint; ino: bigint }[] = [];
      const handles: Awaited<ReturnType<typeof open>>[] = [];
      const noFollow = process.platform === 'darwin' ? 0x20000000 : constants.O_NOFOLLOW;
      let temporary: string | undefined, recorded = false;
      const verify = async () => {
        await this.heldLock?.verify();
        for (const guard of guards) {
          const stat = supportedIdentity(await lstat(guard.path, { bigint: true })), held = supportedIdentity(await guard.handle.stat({ bigint: true }));
          if (!stat.isDirectory() || stat.isSymbolicLink() || stat.dev !== guard.dev || stat.ino !== guard.ino ||
              held.dev !== guard.dev || held.ino !== guard.ino || await realpath(guard.path) !== guard.path) refuse('WORKSPACE_BINDING_CHANGED');
        }
      };
      try {
        let ancestor = '/';
        for (const part of ['', ...directory.split('/').filter(Boolean)]) {
          if (part) ancestor = join(ancestor, part);
          const handle = await open(ancestor, constants.O_RDONLY | constants.O_DIRECTORY | noFollow);
          handles.push(handle);
          const stat = supportedIdentity(await handle.stat({ bigint: true }));
          guards.push({ path: ancestor, handle, dev: stat.dev, ino: stat.ino });
          const previous = this.materialDirectories.get(ancestor);
          if (!stat.isDirectory() || previous && (previous.dev !== stat.dev || previous.ino !== stat.ino)) refuse('WORKSPACE_BINDING_CHANGED');
          if (ancestor === this.root || ancestor.startsWith(this.root + '/')) this.materialDirectories.set(ancestor, stat);
        }
        await verify();
        temporary = replace ? `${path}.pending-${randomUUID()}` : undefined;
        // Linux O_NOFOLLOW guards only the leaf. Resolve creation from the held parent instead.
        const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow;
        const handle = process.platform === 'linux'
          ? await openInHeldDirectory(guards.at(-1)!.handle, basename(temporary ?? path), flags)
          : await open(temporary ?? path, flags, 0o600);
        try {
          await verify();
          await handle.writeFile(bytes);
          if (publicationKind === 'material') publishedUsageEdit('added', 'material');
          await handle.sync();
          await verify();
        } finally { await handle.close(); }
        if (temporary) {
          await verify();
          await rename(process.platform === 'linux' ? heldPath(guards.at(-1)!.handle.fd, basename(temporary)) : temporary,
            process.platform === 'linux' ? heldPath(guards.at(-1)!.handle.fd, basename(path)) : path); recorded = true;
          await verify();
          temporary = undefined;
        }
        await guards.at(-1)!.handle.sync();
        await verify();
      } catch (error) { throw Object.assign(error as Error, { recorded }); }
      finally {
        // A changed ancestor cannot authorise cleanup through its current name.
        if (temporary) await verify().then(() => unlink(temporary!)).catch(() => undefined);
        for (const handle of handles.reverse()) await handle.close();
      }
      return;
    }

    const own = this.layout.own!;
    if (replace ? !/^_system\/own-work\/material\/[0-9a-f-]{36}\.json$/.test(locator)
      : locator.slice(0, locator.lastIndexOf('/')) !== own) refuse('UNSAFE_PATH');
    const path = await this.safePath(locator), directory = dirname(path);
    const guards: { path: string; identity: Identity }[] = [];
    let recorded = false;
    const verify = async () => {
      await this.heldLock?.verify();
      for (const guard of guards) {
        const stat = supportedIdentity(await lstat(guard.path, { bigint: true }));
        const held = stat;
        if (!stat.isDirectory() || stat.isSymbolicLink() || !sameIdentity(stat, guard.identity) ||
            !sameIdentity(held, guard.identity) || !samePath(await realpath(guard.path), guard.path)) refuse('WORKSPACE_BINDING_CHANGED');
      }
    };
    try {
      for (const ancestor of pathAncestors(directory)) {
        const before = supportedIdentity(await lstat(ancestor, { bigint: true }));
        if (!before.isDirectory() || before.isSymbolicLink()) refuse('WORKSPACE_BINDING_CHANGED');
        guards.push({ path: ancestor, identity: before });
        const stat = supportedIdentity(await lstat(ancestor, { bigint: true }));
        const previous = this.windowsMaterialDirectories.get(ancestor);
        if (!sameIdentity(before, stat) || previous && !sameIdentity(previous, stat)) refuse('WORKSPACE_BINDING_CHANGED');
        if (withinPath(this.root, ancestor)) this.windowsMaterialDirectories.set(ancestor, stat);
      }
      await verify();
      await publishFile(path, bytes, { replace, verify, allComponents: true, renamed: () => { recorded = true; if (publicationKind === 'material') publishedUsageEdit('added', 'material'); },
        synchronise: () => synchroniseDirectory(directory) });
      await verify();
    } catch (error) { throw Object.assign(error as Error, { recorded }); }
  }
  /** A course selection reuses the workspace's writer and journals, with a separately bounded publication folder. */
  async atLocation(location?: CourseLocation): Promise<OwnWorkStore> {
    if (location?.course === undefined && location?.folder === undefined) return this;
    const course = location?.course, folder = location?.folder ?? '';
    if (!this.layout.created || !course || !coursePath(course)) refuseCourse();
    if (!courseFolderPath(folder)) refuseCourseFolderName();
    try {
      await this.verify(); await this.verifyDirectoryBinding(this.root);
      const own = folder ? `${course}/${folder}` : course;
      const selected = new OwnWorkStore(this.root, { ...this.layout, own }, this.markerDigest, this.fault, this.caller, this.validatedCreations, this.readOptions);
      for (const [path, identity] of this.materialDirectories) selected.materialDirectories.set(path, identity);
      for (const [path, identity] of this.windowsMaterialDirectories) selected.windowsMaterialDirectories.set(path, identity);
      const bytes = await selected.readBounded(await selected.safePath(`${course}/_system/kurs.json`), 64 * 1024);
      const record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      const reserved = record.layout === undefined ? this.layout.courseLayout?.earlier.find(earlier => earlier.layout === '1')?.reserved
        : record.layout === '2' ? this.layout.courseLayout?.reserved : undefined;
      if (!reserved) refuseCourse();
      selected.layout.course = { folder: course, digest: hashBytes(bytes), reserved, layout: record.layout === '2' ? '2' : '1' };
      let locator = '';
      for (const [index, part] of own.split('/').entries()) {
        locator = locator ? `${locator}/${part}` : part;
        const path = await selected.safePath(locator), stat = await selected.verifyDirectoryBinding(path);
        await selected.verifyCourseEntry(path, part, stat, course, index === 2);
        (process.platform === 'win32' ? selected.windowsMaterialDirectories : selected.materialDirectories).set(path, stat);
      }
      if (record.format !== 'sek-course-1' || record.workspace !== `workspace:${this.layout.storeId}`) refuseCourse();
      if (record.name !== basename(course)) refuse('COURSE_RENAMED');
      await selected.verify();
      return selected;
    } catch (error) { if (unsupportedDrive(error) || error instanceof OwnWorkError && error.code === 'COURSE_RENAMED') throw error; refuseCourse(); }
  }
  /** Read one verified course without acquiring a writer lock or creating service files. */
  async courseOverview(course: string) {
    const selected = await this.atLocation({ course, folder: '' });
    return selected.selectedCourseOverview();
  }
  private async selectedCourseOverview() {
    const { folder: course, layout } = this.layout.course!;
    const admitted = (folder: string) => workspaceReadAdmitted(`${course}/${folder}`) &&
      !folder.split('/').some(part => part.startsWith('.'));
    const directory = async (folder: string) => {
      try {
        const path = await this.safePath(`${course}/${folder}`), stat = supportedIdentity(await lstat(path, { bigint: true }));
        if (!stat.isDirectory()) return undefined;
        await this.verifyDirectoryBinding(path);
        (process.platform === 'win32' ? this.windowsMaterialDirectories : this.materialDirectories).set(path, stat);
        return path;
      } catch (error) {
        if (['ENOENT', 'ENOTDIR', 'UNSAFE_PATH'].includes((error as NodeJS.ErrnoException).code ?? '')) return undefined;
        throw error;
      }
    };
    const childrenWithinLimit = async (path: string) => {
      const children: Dirent[] = [], handle = await opendir(path);
      try {
        while (children.length < 2000) {
          const child = await handle.read();
          if (!child) return { children, truncated: false };
          children.push(child);
        }
        // One lookahead establishes whether any entries remain, without expanding them.
        return { children, truncated: await handle.read() !== null };
      } finally { await handle.close(); }
    };
    const contents = async (folder: string | null) => {
      const entries: { name: string; type: 'file' | 'folder'; modifiedAt: string; ref: string }[] = [];
      const path = folder === null ? undefined : await directory(folder);
      if (!path) return { present: false, entries, truncated: false };
      const { children, truncated } = await childrenWithinLimit(path), frequencies = new Map<string, number>();
      // A truncated scan checks name ambiguity only among inspected entries; file_read_sek still refuses an ambiguous name.
      for (const { name } of children) frequencies.set(name.normalize('NFC'), (frequencies.get(name.normalize('NFC')) ?? 0) + 1);
      for (const child of children) {
        const name = child.name.normalize('NFC'), relativeFolder = `${folder}/${name}`;
        if (!admitted(relativeFolder) || frequencies.get(name) !== 1 || !child.isDirectory() && !child.isFile()) continue;
        const locator = `${course}/${folder}/${child.name}`;
        const stat = supportedIdentity(await lstat(await this.safePath(locator), { bigint: true }));
        if (stat.isDirectory() !== child.isDirectory() || !stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1n)) continue;
        entries.push({ name, type: stat.isDirectory() ? 'folder' : 'file', modifiedAt: modifiedAt(stat), ref: workspaceReadRef(locator) });
      }
      await this.verifyDirectoryBinding(path);
      entries.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      return { present: true, entries: entries.slice(0, 100), truncated: truncated || entries.length > 100 };
    };
    let folderKindsReadable = true, recorded: Record<string, string> = {};
    try {
      const bytes = await this.readBounded(await this.safePath(`${course}/_system/folder-kinds.json`), folderKindsLimit);
      recorded = folderKindsSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))).folders;
    } catch (error) {
      if (unsupportedDrive(error)) throw error;
      folderKindsReadable = (error as NodeJS.ErrnoException).code === 'ENOENT';
    }
    const kinds = [];
    for (const kind of this.layout.courseKinds!.kinds) {
      const folder = layout === '1' ? kind.earlierFolder ?? null : kind.folder;
      kinds.push({ id: kind.id, name: kind.name, description: kind.description, folder, ...await contents(folder) });
    }
    const kindFolders = new Set(kinds.map(kind => kind.folder)), ownPaths = new Set<string>();
    const topLevel = await childrenWithinLimit(await this.safePath(course));
    for (const child of topLevel.children) {
      const folder = child.name.normalize('NFC');
      if (child.isDirectory() && admitted(folder) && !kindFolders.has(folder)) ownPaths.add(folder);
    }
    for (const folder of Object.keys(recorded)) if (admitted(folder)) ownPaths.add(folder);
    const ownFolders = [];
    for (const folder of [...ownPaths].sort().slice(0, 200)) {
      const kind = this.layout.courseKinds!.kinds.find(kind => kind.id === recorded[folder]);
      ownFolders.push({ folder, kind: kind?.id ?? null, kindName: kind?.name ?? null, ...await contents(folder) });
    }
    await this.verify();
    return { course, layout, kinds, ownFolders, ownFoldersTruncated: topLevel.truncated || ownPaths.size > 200, folderKindsReadable };
  }
  /** File-system aliases do not supply a different spelling or escape a reserved directory's identity. */
  private async verifyCourseEntry(path: string, part: string, stat: BigIntStats, course: string, top: boolean) {
    const parent = dirname(path), names: string[] = [];
    for (const entry of await readdir(parent, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const current = supportedIdentity(await lstat(join(parent, entry.name), { bigint: true }));
      if (sameIdentity(stat, current)) names.push(entry.name);
    }
    if (names.length !== 1 || names[0]!.normalize('NFC') !== part) refuseCourse();
    if (top) for (const name of this.layout.course!.reserved) {
      const reserved = await lstat(join(this.root, course, name), { bigint: true })
        .catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
      if (reserved?.isDirectory() && sameIdentity(stat, supportedIdentity(reserved))) refuseCourse();
    }
    await this.verifyDirectoryBinding(parent);
    if (!sameIdentity(stat, await this.verifyDirectoryBinding(path))) refuseCourse();
  }
  async verify() {
    await this.heldLock?.verify();
    if (hashBytes(await this.readBounded(await this.safePath(this.layout.markerPath), this.layout.markerLimit)) !== this.markerDigest) refuse('WORKSPACE_BINDING_CHANGED');
    if (this.layout.course) {
      for (const [path] of [...this.materialDirectories, ...this.windowsMaterialDirectories])
        await this.verifyDirectoryBinding(path === this.root ? this.root : await this.safePath(relative(this.root, path).split('\\').join('/')));
      if (hashBytes(await this.readBounded(await this.safePath(`${this.layout.course.folder}/_system/kurs.json`), 64 * 1024)) !== this.layout.course.digest) refuse('WORKSPACE_BINDING_CHANGED');
    }
  }
  private courseReceipt(ref?: string | null) {
    const course = this.layout.course?.folder;
    return { ...(course ? { course } : {}), folder: course && ref ? dirname(workspaceReadPath(ref)).split('\\').join('/').slice(course.length + 1) : null };
  }
  private admitsRecordedRef(ref: string | null | undefined) {
    if (this.layout.documents) return true;
    if (!ref) return !this.layout.course;
    return dirname(workspaceReadPath(ref)).split('\\').join('/') === this.layout.own;
  }
  private async recordedLocation(ref: string | null | undefined): Promise<OwnWorkStore> {
    if (!ref) return this;
    const path = workspaceReadPath(ref), parts = path.split('/');
    return parts[0] === 'kurser' && parts.length >= 3
      ? this.atLocation({ course: parts.slice(0, 2).join('/'), folder: parts.slice(2, -1).join('/') }) : this;
  }
  // A synthetic workspace's catalogue is its marker; her folder's is read anew each time. A document identity found in two files selects neither.
  private async catalogue(): Promise<{ documents: Entry[]; duplicates: Set<string>; copies: Entry[]; parsed: Map<string, OwnDocument>; older: Map<string, OlderWorkDocument>; damaged: DamagedDocument[] }> {
    if (this.layout.documents) return { documents: this.layout.documents, duplicates: new Set(), copies: [], parsed: new Map(), older: new Map(), damaged: [] };
    const own = this.layout.own!, found = new Map<string, Entry>(), duplicates = new Set<string>(), parsed = new Map<string, OwnDocument>(), all: Entry[] = [];
    const damaged: DamagedDocument[] = [];
    const older = new Map<string, OlderWorkDocument>();
    for (const item of await readdir(await this.safePath(own), { withFileTypes: true })) {
      if (osMetadata(item.name) || !item.isFile() || item.name.startsWith('.') || !item.name.endsWith('.md') || item.name.includes('\\')) continue;
      let document: OwnDocument;
      let bytes: Buffer | undefined;
      try {
        bytes = await this.readBounded(await this.safePath(`${own}/${item.name}`), documentLimit, { prefix: true });
        document = new OwnDocument(bytes);
      }
      catch (error) {
        if (unsupportedDrive(error)) throw error;
        if (bytes && error instanceof OwnWorkError && error.code === 'OLD_DOCUMENT_FORMAT') {
          try {
            const document = new OlderWorkDocument(bytes), path = `${own}/${item.name}`;
            older.set(path, document);
            if (found.has(document.id)) duplicates.add(document.id);
            const entry: Entry = { objectId: document.id, path, role: 'master', editable: false, format: 'older' };
            found.set(document.id, entry); all.push(entry);
            continue;
          } catch { /* An unreadable older mapping retains the damaged-file path. */ }
        }
        if (bytes && serviceMappingCandidate(bytes.toString('utf8')))
          damaged.push({ path: `${own}/${item.name}`, code: error instanceof OwnWorkError && recordableCodes.has(error.code) ? error.code : 'UNREADABLE_DOCUMENT', diagnosticObjectId: diagnosticObjectId(bytes.toString('utf8')) });
        continue;
      }
      const id = document.metadata.id;
      parsed.set(`${own}/${item.name}`, document);
      if (found.has(id)) duplicates.add(id);
      const entry: Entry = { objectId: id, path: `${own}/${item.name}`, role: 'master', editable: true };
      found.set(id, entry); all.push(entry);
    }
    return { documents: [...found.values()].filter(entry => !duplicates.has(entry.objectId)), duplicates, copies: all.filter(entry => duplicates.has(entry.objectId)), parsed, older, damaged };
  }
  private async safePath(locator: string): Promise<string> {
    if (osMetadata(locator.split('/').at(-1)!)) refuse('UNSAFE_PATH');
    if (process.platform !== 'win32') {
      if (isAbsolute(locator) || locator.split(/[\\/]/).includes('..')) refuse('UNSAFE_PATH');
      supportedIdentity(await lstat(this.root));
      if (await realpath(this.root) !== this.root) refuse('UNSAFE_ROOT');
      let path = this.root;
      for (const part of locator.split('/')) {
        if (!part || part === '.') refuse('UNSAFE_PATH');
        path = join(path, part);
        const stat = await lstat(path).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
        if (stat) supportedIdentity(stat);
        if (stat?.isSymbolicLink()) refuse('UNSAFE_PATH');
      }
      if (relative(this.root, path).startsWith('..')) refuse('UNSAFE_PATH');
      return path;
    }

    if (isAbsolute(locator) || locator.split(/[\\/]/).includes('..')) refuse('UNSAFE_PATH');
    await supportedLocation(this.root);
    if (!samePath(await realpath(this.root), this.root)) refuse('UNSAFE_ROOT');
    let path = this.root;
    for (const part of locator.split('/')) {
      if (!validStoredSegment(part)) refuse('UNSAFE_PATH');
      path = join(path, part);
      const stat = await lstat(path).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
      if (stat) supportedIdentity(stat);
      if (stat) await verifyComponent(path).catch(error => { if (error.code === 'UNSAFE_PATH') refuse('UNSAFE_PATH'); throw error; });
    }
    if (!withinPath(this.root, path)) refuse('UNSAFE_PATH');
    return path;
  }
  ref(objectId: string): Target { return { serviceId, workspaceId: this.layout.storeId, objectId }; }
  private grant(actor: Actor, write = false) { if (write && actor !== 'learner') refuse('FORBIDDEN'); }
  // Historical operations establish folder identities even when their current Markdown file is absent or unreadable.
  // Scope, duplicate identities and synthetic catalogue permissions still apply before consulting the journal.
  private async targetIdentity(target: Target, { write = false, readUncertainty = false }: { write?: boolean; readUncertainty?: boolean } = {}) {
    await this.verify();
    if (target.serviceId !== serviceId || target.workspaceId !== this.layout.storeId) refuse('SCOPE_MISMATCH');
    const { documents, duplicates, damaged } = await this.catalogue();
    if (duplicates.has(target.objectId)) refuse('DUPLICATE_IDENTITY');
    let document = documents.find(item => item.objectId === target.objectId);
    if (!document && readUncertainty && damaged.length) {
      try { document = await this.strictTarget(target); }
      catch (error) {
        if (error instanceof OwnWorkError && error.code === 'UNREADABLE_DOCUMENT') {
          // This catalogue lookup has made no write, even when the strict scan cannot establish the target.
          throw Object.assign(new OwnWorkError(error.code), { message: damagedOwnWork.sv, personTexts: damagedOwnWork });
        }
        throw error;
      }
    }
    if (!document && this.layout.documents) refuse('NOT_FOUND');
    if (write && document?.format === 'older') refuse('OLD_DOCUMENT_FORMAT');
    if (write && document && !document.editable) refuse('READ_ONLY_RESOURCE');
    return document;
  }
  private async target(target: Target, { write = false }: { write?: boolean } = {}) {
    const document = await this.targetIdentity(target, { write, readUncertainty: !write });
    if (!document) refuse('NOT_FOUND');
    return { ...document, path: await this.safePath(document.path) };
  }
  private async identities() {
    const ids = new Set<string>();
    for (const item of (await this.catalogue()).documents) {
      if (item.format === 'older') continue;
      const path = await this.safePath(item.path);
      let bytes: Buffer;
      try { bytes = await this.readBounded(path, documentLimit); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
      const document = new OwnDocument(bytes);
      document.validateIdentity(item.objectId);
      if (ids.has(document.metadata.id)) refuse('DUPLICATE_IDENTITY');
      ids.add(document.metadata.id);
    }
  }
  /** The own-material destination selected when this store was connected. */
  get ownFolder(): string | undefined { return this.layout.own; }
  async describe(actor: Actor, language?: string | null) {
    await this.verify();
    const older = this.layout.own !== undefined && await inspectStudyFolder(this.root, `workspace:${this.layout.storeId}`, this.readOptions) === 'older';
    return { serviceId, workspaceId: this.layout.storeId, runtimeId: this.runtimeId, actor,
      ...(older ? { personTexts: olderStudyFolder, message: olderStudyFolder[personLanguage(language)], personView: firstSentenceView('/personTexts') } : {}),
      capabilities: { list: true, read: true, commit: !older && actor === 'learner', operationRead: true, operationRecover: actor === 'learner', create: !older && this.layout.created !== undefined && actor === 'learner' },
      methodAvailability: 'not_requested', limits: { documentBytes: documentLimit, requestBytes: requestLimit, journalBytes: journalLimit, journalRecords: recordLimit,
        ...(this.layout.created ? { creationJournalBytes: journalLimit, creationJournalRecords: recordLimit } : {}) },
      concurrency: 'cooperating_local_writers_and_sequential_external_edits', authentication: 'trusted_local_process_configuration', purpose: this.layout.purpose,
      ...(this.layout.own ? { folder: this.layout.own } : {}) };
  }
  async read(target: Target, actor: Actor, { includeContent = false }: { includeContent?: boolean } = {}) {
    const readOnly = this.readOnly;
    this.grant(actor);
    await this.checkScope(target);
    if (!readOnly) await this.prepareMaterialRead();
    const entry = await this.target(target);
    if (entry.format === 'older') {
      const document = new OlderWorkDocument(await this.readBounded(entry.path, documentLimit)); document.validateIdentity(target.objectId);
      return resolvedRead({ target, format: 'older' as const, revision: null, body: document.body,
        ...(includeContent ? { content: document.body } : {}), properties: document.properties,
        propertyEditable: Object.fromEntries(Object.keys(document.properties).map(key => [key, false])), blocks: [],
        origin: 'unknown', stated: 'unknown', editable: false, diagnostics: [], role: entry.role, relatedResult: null,
        personTexts: olderOwnWork, message: olderOwnWork.sv }, relative(this.root, entry.path).split('\\').join('/'));
    }
    await this.identities();
    const document = new OwnDocument(await this.readBounded(entry.path, documentLimit));
    document.validateIdentity(target.objectId);
    // Her folder has no seeded source, so no block in it can be verified as an exact excerpt.
    const source = this.layout.source;
    const sourceBytes = source ? await this.readBounded(await this.safePath(source.path), documentLimit) : undefined;
    const sourceValid = !!source && !!sourceBytes && hashBytes(sourceBytes) === source.sha256;
    for (const block of document.blocks) {
      const part = document.parts.find(part => part.id === block.id)!;
      if (part.stated !== 'source' || block.diagnostics.length) continue;
      if (sourceValid && Buffer.from(block.text).equals(sourceBytes!) && canonical(block.sourceRefs) === canonical([source!.reference])) block.origin = 'source';
      else block.diagnostics.push('source_binding_unverified');
    }
    return resolvedRead({ target, revision: document.revision, body: document.text.slice(document.bodyOffset), ...(includeContent ? { content: document.text } : {}), properties: document.properties,
      propertyEditable: Object.fromEntries(Object.entries(document.propertyEditable).map(([key, allowed]) => [key, !readOnly && allowed && entry.editable && actor === 'learner'])),
      blocks: document.blocks.map(block => ({ ...block, sourceRelation: block.origin === 'source' ? 'exact_excerpt' : block.sourceRefs.length ? 'historical_or_unverified' : 'none', editable: !readOnly && block.editable && entry.editable && actor === 'learner' })), diagnostics: document.diagnostics,
      editable: !readOnly && entry.editable && actor === 'learner', role: entry.role,
      relatedResult: entry.role === 'master' && this.layout.result ? this.ref(this.layout.result.objectId) : null }, relative(this.root, entry.path).split('\\').join('/'));
  }
  async list(workspaceId: string, actor: Actor, page: { limit?: number | undefined; cursor?: string | undefined } = {}) {
    const readOnly = this.readOnly;
    this.grant(actor); await this.verify();
    if (workspaceId !== this.layout.storeId) refuse('SCOPE_MISMATCH');
    if (!readOnly) await this.prepareMaterialRead();
    const limit = page.limit ?? 100;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) refuse('INVALID_INPUT');
    const stamp = JSON.stringify([this.root, this.markerDigest, this.layout.own ?? null, actor, limit]);
    const after = page.cursor === undefined ? undefined : listAfter(page.cursor, stamp);
    const documents = [];
    const catalogue = await this.catalogue();
    // The whole catalogue establishes duplicate identities and damaged-file admission before paging.
    const entries = [...catalogue.documents, ...catalogue.copies, ...catalogue.damaged]
      .sort((a, b) => listPathCompare(a.path, b.path)).filter(entry => after === undefined || listPathCompare(entry.path, after) > 0);
    const selected = entries.slice(0, limit), truncated = entries.length > selected.length;
    for (const entry of selected) {
      if ('code' in entry) {
        documents.push({ name: basename(entry.path), path: entry.path, editable: false, diagnostics: [entry.code] });
        continue;
      }
      if (catalogue.duplicates.has(entry.objectId) && [...catalogue.older.values()].some(document => document.id === entry.objectId)) {
        documents.push({ name: basename(entry.path), path: entry.path, editable: false, diagnostics: ['DUPLICATE_IDENTITY'], ...(entry.format ? { format: entry.format } : {}) });
        continue;
      }
      if (entry.format === 'older') {
        const document = catalogue.older.get(entry.path)!;
        documents.push({ target: this.ref(entry.objectId), title: document.properties.title ?? '', name: basename(entry.path), path: entry.path,
          editable: false, format: 'older', revision: null, role: entry.role });
        continue;
      }
      const document = catalogue.parsed.get(entry.path) ?? new OwnDocument(await this.readBounded(await this.safePath(entry.path), documentLimit));
      document.validateIdentity(entry.objectId);
      documents.push({ target: this.ref(entry.objectId), title: document.properties.title ?? '', editable: !readOnly && !catalogue.duplicates.has(entry.objectId) && entry.editable && actor === 'learner', role: entry.role, revision: document.revision, name: basename(entry.path), path: entry.path });
    }
    const warnings = [...(this.layout.course ? [courseListFolder(this.layout.own!)] : []), ...(catalogue.copies.length ? [duplicateIdentity] : []), ...(catalogue.older.size ? [olderOwnWork] : []), ...(catalogue.damaged.length ? [damagedOwnWork] : [])];
    const personTexts = { sv: warnings.map(texts => texts.sv).join(' '), en: warnings.map(texts => texts.en).join(' ') };
    return { documents, truncated, ...(truncated ? { nextCursor: listCursor({ stamp, path: selected.at(-1)!.path }) } : {}), ...(warnings.length ? { message: personTexts.sv, personTexts,
      personView: { textFields: ['/personTexts'], firstSentence: '/personTexts', initialView: 'generic' } } : {}) };
  }
  async result(target: Target, actor: Actor) {
    this.grant(actor); await this.verify();
    const result = this.layout.result;
    if (!result) refuse('NOT_FOUND');
    if (target.serviceId !== serviceId || target.workspaceId !== this.layout.storeId || target.objectId !== result.objectId) refuse('SCOPE_MISMATCH');
    const bytes = await this.readBounded(await this.safePath(result.path), documentLimit);
    if (hashBytes(bytes) !== result.sha256) refuse('IMMUTABLE_RESULT_CHANGED');
    return { target, result: JSON.parse(bytes.toString('utf8')) as unknown };
  }
  private async lock(options: { existingOnly?: boolean; pairsOnly?: boolean } = {}) {
    // Ordinary reads never create journal structure; a proven completed pair may use the existing lock.
    await this.verify();
    if (this.layout.created && !options.existingOnly) for (const locator of ['_system', '_system/own-work', this.layout.journal, this.layout.created]) {
      const directory = await this.safePath(locator);
      await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
      if (!(await lstat(directory)).isDirectory()) refuse('JOURNAL_UNAVAILABLE');
    }
    const path = await this.safePath(`${this.layout.journal}/workspace.lock`);
    if (options.existingOnly) {
      const known = supportedIdentity(await lstat(path, { bigint: true }));
      if (!known.isFile() || known.nlink !== 1n) refuse('READ_UNAVAILABLE');
    }
    const release = await acquireQueuedLock(ownWorkLockHelperPath(), path);
    this.heldLock = release;
    const unlock = async () => { try { await release(); } finally { if (this.heldLock === release) this.heldLock = undefined; } };
    try {
      await this.verifyDirectoryBinding(this.root);
      if (this.layout.own) await this.verifyDirectoryBinding(await this.safePath(this.layout.own));
      await this.cleanTemporaries(options.pairsOnly).catch(() => undefined);
    }
    catch (error) {
      await withCleanup(async () => {
        if (this.layout.course && (error as NodeJS.ErrnoException).code === 'ENOENT') refuseCourse();
        throw error;
      }, unlock);
    }
    return unlock;
  }

  private async checkScope(target: Target) {
    await this.verify();
    if (target.serviceId !== serviceId || target.workspaceId !== this.layout.storeId) refuse('SCOPE_MISMATCH');
  }
  private async verifyDirectoryBinding(path: string) {
    const stat = supportedIdentity(await lstat(path, { bigint: true }));
    const expected = this.windowsMaterialDirectories.get(path) ?? this.materialDirectories.get(path);
    if (!stat.isDirectory() || expected && !sameIdentity(stat, expected)) refuse('WORKSPACE_BINDING_CHANGED');
    return stat;
  }
  /** Unreadable candidates retain uncertainty; Reader connections omit multi-link files before reading. */
  private async strictCatalogue({ settledRead = false }: { settledRead?: boolean } = {}): Promise<CatalogueEvidence> {
    await this.verify(); await this.verifyDirectoryBinding(this.root);
    const own = this.layout.own;
    const folder = own ? await this.safePath(own) : this.root;
    const before = await this.verifyDirectoryBinding(folder);
    const candidates = this.layout.documents ?? (await readdir(folder)).filter(name => !osMetadata(name) && !temporaryName(name))
      .map(name => ({ objectId: '', path: `${own}/${name}`, role: 'master' as const, editable: true }));
    const found = new Map<string, Entry>(), duplicates = new Set<string>();
    let uncertain = false;
    for (const candidate of candidates) {
      let bytes: Buffer;
      try {
        const path = await this.safePath(candidate.path), stat = await lstat(path);
        if (!this.layout.documents && !stat.isFile()) { uncertain ||= stat.isSymbolicLink(); continue; }
        if (this.readOnly && stat.nlink !== 1) continue;
        bytes = await this.readBounded(path, documentLimit, { prefix: !this.layout.documents });
        if (bytes.length > documentLimit) {
          // A bounded prefix with frontmatter cannot rule out a native service mapping.
          uncertain ||= /^\uFEFF?---\r?\n/.test(bytes.toString('utf8'));
          continue;
        }
      }
      catch (error) { if (this.layout.documents && (error as NodeJS.ErrnoException).code === 'ENOENT') continue; if (unsupportedDrive(error)) throw error; uncertain = true; continue; }
      let document: OwnDocument;
      try { document = new OwnDocument(bytes); if (candidate.objectId) document.validateIdentity(candidate.objectId); }
      catch {
        const text = bytes.toString('utf8');
        if (this.layout.documents) uncertain = true;
        else {
          uncertain ||= serviceMappingCandidate(text);
        }
        continue;
      }
      const id = document.metadata.id;
      if (found.has(id)) duplicates.add(id);
      found.set(id, { ...candidate, objectId: id });
    }
    await this.verify();
    const after = supportedIdentity(await lstat(own ? await this.safePath(own) : this.root, { bigint: true }));
    if (!sameIdentity(before, after)) refuse('WORKSPACE_BINDING_CHANGED');
    if (before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
      if (!settledRead) refuse('WORKSPACE_BINDING_CHANGED');
      // Another writer can add a file while lookup reads a settled mapping.
      // Such a snapshot can establish presence, but cannot establish absence.
      uncertain = true;
    }
    return { documents: found, duplicates, uncertain, folder, stat: after };
  }
  private async strictTarget(target: Target, { settledRead = false }: { settledRead?: boolean } = {}): Promise<Entry | undefined> {
    await this.checkScope(target);
    const scan = await this.strictCatalogue({ settledRead });
    await this.verifyDirectoryBinding(this.root);
    const current = await this.verifyDirectoryBinding(scan.folder);
    if (!sameIdentity(scan.stat, current)) refuse('WORKSPACE_BINDING_CHANGED');
    if (scan.stat.mtimeNs !== current.mtimeNs || scan.stat.ctimeNs !== current.ctimeNs) {
      if (!settledRead) refuse('WORKSPACE_BINDING_CHANGED');
      scan.uncertain = true;
    }
    if (scan.duplicates.has(target.objectId)) refuse('DUPLICATE_IDENTITY');
    const entry = scan.documents.get(target.objectId);
    if (!entry && scan.uncertain) throw new OwnWorkError('UNREADABLE_DOCUMENT', 'unknown');
    return entry;
  }
  private async liveOperation(operation: Exclude<JournalEntry, DeletedRecord>, write: boolean) {
    const live = operation.state === 'refused' ? await this.refusedTarget(operation.target) : await this.strictTarget(operation.target);
    if (live) { if (write && typeof live === 'object' && !live.editable) refuse('READ_ONLY_RESOURCE'); return live; }
    if (write) {
      await this.writeOperation(deletedRecord(operation.operationId));
    }
    this.deleted();
  }
  private async hasPublicationPair() {
    const own = this.layout.own!;
    const directory = await this.safePath(own);
    await this.verifyDirectoryBinding(this.root); await this.verifyDirectoryBinding(directory);
    return hasVisiblePublicationPair(directory);
  }
  /** First reads may remove only a proved completed publication link; no document or history is repaired. */
  async prepareMaterialRead() {
    if (!this.layout.own || !this.layout.created) return;
    await this.verify();
    if (!await this.hasPublicationPair()) return;
    const release = await this.lock({ existingOnly: true, pairsOnly: true });
    await withCleanup(async () => {
      await this.verify();
      if (await this.hasPublicationPair()) refuse('READ_UNAVAILABLE');
    }, release);
  }
  private async cleanTemporaries(pairsOnly = false) {
    const own = this.layout.own;
    const ownFolders = own ? [own] : [...new Set(this.layout.documents!.map(entry => dirname(entry.path)))];
    const pending = (name: string) => name.startsWith('.pending-') && temporaryName(name);
    const compact = (name: string) => name.startsWith('.p-') && temporaryName(name);
    // Only a recognised publication name and the exact same two-link inode prove a completed pair.
    // Arbitrary hard links remain unsupported and are never removed as abandoned publications.
    const removable = async (name: string, names: string[], pathFor: (name: string) => Promise<string>) => {
      const stat = supportedIdentity(await lstat(await pathFor(name), { bigint: true }));
      if (!stat.isFile() || stat.isSymbolicLink()) return undefined;
      if (stat.nlink === 1n) return stat;
      return publicationPair(name, names, pathFor, stat, pairsOnly);
    };
    const folders = [
      ...ownFolders.map(locator => ({ locator, matches: (name: string) => /^\.replacement-[0-9a-f-]{36}$/.test(name) || compact(name) })),
      ...[this.layout.journal, this.layout.created].filter((locator): locator is string => !!locator)
        .map(locator => ({ locator, matches: (name: string) => pending(name) || compact(name) })),
      ...(this.layout.created ? [{ locator: '_system/own-work/material', matches: (name: string) => /^[0-9a-f-]{36}\.json\.pending-[0-9a-f-]{36}$/.test(name) || compact(name) }] : []),
    ];
    for (const { locator, matches } of pairsOnly ? folders.slice(0, ownFolders.length) : folders) {
      try {
        const directory = await this.safePath(locator);
        await this.verifyDirectoryBinding(this.root); await this.verifyDirectoryBinding(directory);
        // A compact publication can point to another hidden temporary. Remove its link first.
        const names = (await readdir(directory)).sort((a, b) => Number(compact(b)) - Number(compact(a)));
        if (process.platform === 'win32') {
          const before = supportedIdentity(await lstat(directory, { bigint: true }));
          const pathFor = (name: string) => this.safePath(`${locator}/${name}`);
          for (const name of names) {
            if (!matches(name) || pairsOnly && !compact(name)) continue;
            try {
              await this.verify();
              if (!sameIdentity(before, supportedIdentity(await lstat(await this.safePath(locator), { bigint: true })))) refuse('WORKSPACE_BINDING_CHANGED');
              const path = await pathFor(name), stat = await removable(name, names, pathFor);
              if (!stat || pairsOnly && stat.nlink !== 2n) continue;
              const identity = await pathHandleStat(path, false, process.platform, lstat, open, true);
              await this.verify(); await this.verifyDirectoryBinding(this.root);
              if (!sameIdentity(before, await this.verifyDirectoryBinding(await this.safePath(locator)))) refuse('WORKSPACE_BINDING_CHANGED');
              const final = await removable(name, names, pathFor);
              if (!final || !sameIdentity(stat, final) || !sameIdentity(identity, await pathHandleStat(path, false, process.platform, lstat, open, true))) continue;
              await removeTemporary(path, identity);
            } catch { /* A leftover never refuses a save. */ }
          }
          await synchroniseDirectory(directory);
          continue;
        }
        const handle = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | (process.platform === 'darwin' ? 0x20000000 : constants.O_NOFOLLOW));
        try {
          const before = supportedIdentity(await handle.stat({ bigint: true }));
          const pathFor = async (name: string) => process.platform === 'linux' ? heldPath(handle.fd, name) : this.safePath(`${locator}/${name}`);
          for (const name of names) {
            if (!matches(name) || pairsOnly && !compact(name)) continue;
            try {
              await this.verify();
              const current = supportedIdentity(await lstat(await this.safePath(locator), { bigint: true }));
              if (!sameIdentity(before, current)) refuse('WORKSPACE_BINDING_CHANGED');
              const path = await pathFor(name), stat = await removable(name, names, pathFor);
              if (!stat || pairsOnly && stat.nlink !== 2n) continue;
              await this.verify(); await this.verifyDirectoryBinding(this.root);
              if (!sameIdentity(before, await this.verifyDirectoryBinding(await this.safePath(locator)))) refuse('WORKSPACE_BINDING_CHANGED');
              const final = await removable(name, names, pathFor);
              if (!final || !sameIdentity(stat, final)) continue;
              await unlink(path);
            } catch { /* A leftover never refuses a save. */ }
          }
          await handle.sync();
        } finally { await handle.close(); }
      } catch { /* An unavailable cleanup folder is skipped. */ }
    }
  }
  private async refusedTarget(target: Target) {
    try { return await this.strictTarget(target); }
    catch (error) {
      if (unsupportedDrive(error) || ['WORKSPACE_BINDING_CHANGED', 'UNSAFE_ROOT', 'WRITER_UNAVAILABLE'].includes((error as { code: string }).code)) throw error;
      // An unreadable or ambiguous candidate prevents proof of absence. Keep the record.
      return true;
    }
  }
  private async operationPath(operationId: string) { if (!isUuid(operationId)) refuse('INVALID_OPERATION_ID'); return this.safePath(`${this.layout.journal}/${operationId}.json`); }
  private async journalNames() {
    try { return (await readdir(await this.safePath(this.layout.journal))).filter(name => !osMetadata(name)); }
    catch (error) { if (this.layout.created && (error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  }
  /** The journal's record files; every other entry is accounted for separately. */
  private async journalRecords() { return (await this.journalNames()).filter(name => name.endsWith('.json')); }
  private async operation(operationId: string, effect: 'none' | 'unknown' = 'unknown'): Promise<JournalEntry | null> {
    const path = await this.operationPath(operationId);
    let bytes: Buffer;
    try { bytes = await this.readBounded(path, 2 * 1024 * 1024); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; if (unsupportedDrive(error)) throw error; throw new OwnWorkError('UNREADABLE_OPERATION', effect); }
    try {
      const entry = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)) as JournalEntry;
      refuseOlderSaveRecord(entry, effect, 'change');
      if (isDeletedRecord(entry, operationId)) return entry;
      if (entry && 'caller' in entry && !callerSchema.safeParse(entry.caller).success) throw new Error('Invalid caller');
      if (!entry || entry.format !== 2 || entry.operationId !== operationId || entry.actor !== 'learner' || !validTarget(entry.target) || !validRevision(entry.requestDigest)) throw new Error('Invalid entry');
      if (entry.receiptDetails) {
        const details = entry.receiptDetails, path = details.ref === null ? null : workspaceReadPath(details.ref);
        if (!exactKeys(details, ['ref', 'name', 'at', 'instance']) || (details.ref === null ? details.name !== null : !path || !workspaceReadAdmitted(path) || basename(path) !== details.name) ||
          !z.string().datetime({ precision: 3 }).safeParse(details.at).success || !isUuid(details.instance)) throw new Error('Invalid receipt details');
      } else if (Object.hasOwn(entry, 'receiptDetails')) throw new Error('Invalid receipt details');
      if (entry.state === 'refused') {
        if (!exactKeys(entry, ['format', 'state', 'target', 'operationId', 'actor', 'requestDigest', 'code', 'effect'], ['caller', 'blockingOperationId', 'receiptDetails']) || entry.blockingOperationId !== undefined && (!isUuid(entry.blockingOperationId) || entry.code !== 'UNRESOLVED_OPERATION') || !refusalCode(entry.code) || entry.effect !== 'none') throw new Error('Invalid refusal');
        return entry;
      }
      if (!validRevision(entry.beforeRevision)) throw new Error('Invalid revision');
      if (entry.state === 'conflict') {
        if (!exactKeys(entry, [...operationKeys, 'proposedRevision'], ['observedRevision', 'caller', 'receiptDetails']) || !validRevision(entry.proposedRevision) || entry.observedRevision !== undefined && !validRevision(entry.observedRevision)) throw new Error('Invalid conflict');
      } else if (!['prepared', 'unconfirmed', 'confirmed', 'no_change'].includes(entry.state) || !validRevision(entry.resultingRevision) ||
        !exactKeys(entry, [...operationKeys, 'resultingRevision', ...(entry.state === 'prepared' ? ['preparedAt', 'observedRevision'] : [])], ['caller', 'receiptDetails']) ||
        entry.state === 'prepared' && (!validRevision(entry.observedRevision) || typeof entry.preparedAt !== 'string' || !z.string().datetime({ precision: 3 }).safeParse(entry.preparedAt).success)) throw new Error('Invalid operation');
      return entry;
    } catch (error) { if (error instanceof OwnWorkError && 'personTexts' in error) throw error; throw new OwnWorkError('UNREADABLE_OPERATION', effect); }
  }
  private deleted(): never {
    const error = new OwnWorkError('NOT_FOUND');
    error.message = missingSaveTexts.sv;
    throw Object.assign(error, { personTexts: missingSaveTexts });
  }
  /** Pure history admission, shared by reads and both phases of explicit recovery. */
  private async admittedOperation(target: Target, operationId: string, actor: Actor) {
    if (actor !== 'learner') refuse('NOT_FOUND');
    await this.checkScope(target);
    const operation = await this.operation(operationId);
    if (!operation) refuse('NOT_FOUND');
    if (operation.state === 'deleted') this.deleted();
    if (operation.actor !== actor || !sameCallerRoute(operation.caller, this.caller)) refuse('NOT_FOUND');
    if (!this.admitsRecordedRef(operation.receiptDetails?.ref)) refuse('NOT_FOUND');
    if (canonical(operation.target) !== canonical(target)) refuse('OPERATION_CONFLICT');
    return operation;
  }
  private async boundOperation(target: Target, operationId: string, actor: Actor, write = false) {
    const operation = await this.admittedOperation(target, operationId, actor);
    await this.liveOperation(operation, write);
    return operation;
  }
  private operationReceipt(operation: Operation | Refusal): Record<string, unknown> {
    if (operation.state === 'prepared' || operation.state === 'unconfirmed') throw new OwnWorkError('UNREADABLE_OPERATION', 'unknown');
    const conflict = operation.state === 'conflict', refused = operation.state === 'refused';
    return { target: operation.target, operationId: operation.operationId, actor: operation.actor,
      ...('caller' in operation ? { caller: operation.caller } : {}), requestDigest: operation.requestDigest,
      beforeRevision: refused ? null : operation.beforeRevision,
      ...(!conflict && !refused ? { resultingRevision: operation.resultingRevision } : {}),
      outcome: refused ? 'refused' : conflict ? 'conflict' : 'confirmed', code: refused ? operation.code : conflict ? 'CONFLICT' : null, reason: null,
      currentRevision: conflict ? operation.observedRevision ?? operation.beforeRevision : null,
      revision: refused ? null : conflict ? operation.beforeRevision : operation.resultingRevision,
      ref: operation.receiptDetails?.ref ?? null, name: operation.receiptDetails?.name ?? null,
      at: operation.receiptDetails?.at ?? null, instance: operation.receiptDetails?.instance ?? null,
      workspace: `workspace:${operation.target.workspaceId}`, scan: null, ...this.courseReceipt(operation.receiptDetails?.ref) };
  }
  private outcome(operation: JournalEntry | null): Record<string, unknown> {
    if (operation?.state === 'deleted') this.deleted();
    if (!operation) refuse('NOT_FOUND');
    if (operation.state === 'prepared' || operation.state === 'unconfirmed') return { state: 'unknown', effect: 'unknown' };
    if (operation.state === 'refused') return { state: 'refused', effect: 'none', code: operation.code, target: operation.target, operationId: operation.operationId, actor: operation.actor, ...('caller' in operation ? { caller: operation.caller } : {}), requestDigest: operation.requestDigest, ...(operation.blockingOperationId ? { blockingOperationId: operation.blockingOperationId } : {}), receipt: this.operationReceipt(operation) };
    if (operation.state === 'confirmed') return { state: 'confirmed', receipt: this.operationReceipt(operation) };
    if (operation.state === 'conflict') return { ok: false, state: 'conflict', code: 'CONFLICT', effect: 'none', currentRevision: operation.observedRevision ?? operation.beforeRevision,
      target: operation.target, operationId: operation.operationId, actor: operation.actor, ...('caller' in operation ? { caller: operation.caller } : {}),
      requestDigest: operation.requestDigest, receipt: this.operationReceipt(operation) };
    return { state: operation.state, effect: 'none', target: operation.target, operationId: operation.operationId, actor: operation.actor, ...('caller' in operation ? { caller: operation.caller } : {}),
      requestDigest: operation.requestDigest, revision: operation.beforeRevision };
  }
  async inspect(target: Target, operationId: string, actor: Actor) { this.grant(actor); return this.outcome(await this.boundOperation(target, operationId, actor)); }
  private confirmed(operation: Operation): Operation {
    const { preparedAt: _preparedAt, observedRevision: _observedRevision, ...record } = operation;
    return { ...record, state: 'confirmed' };
  }
  /** Close uncertainty without inventing a successful publication or a no-effect refusal. */
  private unconfirmed(operation: Operation): Operation {
    const { preparedAt: _preparedAt, observedRevision: _observedRevision, ...record } = operation;
    return { ...record, state: 'unconfirmed' };
  }
  private conflicted(operation: Operation, observedRevision?: string): Operation {
    const { resultingRevision, preparedAt: _preparedAt, observedRevision: _observedRevision, ...rest } = operation;
    return { ...rest, state: 'conflict', proposedRevision: resultingRevision!, ...(observedRevision ? { observedRevision } : {}) };
  }
  private async writeOperation(operation: JournalEntry, renamed?: () => void) { await this.verify(); await atomicFile(await this.operationPath(operation.operationId), Buffer.from(canonical(operation)), renamed); }
  // Count actual bytes and validate every record format; confirmation shrinks each prepared record.
  private async usage(effect: 'none' | 'unknown' = 'none') {
    const names = (await this.journalNames()).filter(name => !temporaryName(name));
    const records = names.filter(name => name.endsWith('.json'));
    let used = 0;
    for (const name of names) { const stat = await lstat(await this.safePath(`${this.layout.journal}/${name}`)); if (!stat.isFile()) refuse('UNSUPPORTED_FILE'); used += stat.size; }
    for (const name of records) await this.operation(name.slice(0, -5), effect);
    return { records: records.length, used };
  }
  // Whether the refusal is on record: true once written and synchronised; false only when its absence is proven (an unrecordable
  // code, no room, or a failure before the record was renamed into the journal); undefined when a record may exist whose persistence
  // is unconfirmed. Confirmation needs no reserved payload space.
  private async recordRefusal(refusal: Refusal): Promise<boolean | undefined> {
    if (!refusalCode(refusal.code)) return false;
    let existing: JournalEntry | null;
    try { existing = await this.operation(refusal.operationId); } catch (error) { if (unsupportedDrive(error)) throw error; return undefined; }
    if (existing) return undefined;
    let renamed = false;
    try {
      // A full record journal cannot accept even a refusal; no record contents are needed.
      if ((await this.journalRecords()).length >= recordLimit) return false;
      const { records, used } = await this.usage();
      if (records >= recordLimit || used + Buffer.byteLength(canonical(refusal)) > journalLimit) return false;
      await this.writeOperation(refusal, () => { renamed = true; this.fault?.('after_refusal_renamed'); }); this.fault?.('after_refusal_recorded');
      return true;
    } catch (error) { if (unsupportedDrive(error)) throw error; return renamed ? undefined : false; }
  }
  private async capacity(operation: Operation) {
    const { records, used } = await this.usage();
    const required = Buffer.byteLength(canonical(operation));
    if (records >= recordLimit || used + required > journalLimit) refuse('JOURNAL_CAPACITY');
  }
  async commit(request: CommitRequest, actor: Actor, instance: string = this.runtimeId): Promise<Record<string, unknown>> {
    this.grant(actor, true);
    for (const block of request.changes.blocks ?? []) validateRunContent(block);
    // An older document is read only, even before a writer lock or journal directory exists.
    if ((await this.targetIdentity(request.target))?.format === 'older') refuse('OLD_DOCUMENT_FORMAT');
    const release = await this.lock();
    let primaryFailure: unknown;
    let attempted = false;
    let publicationStarted = false;
    // Set once the journal has been seen to hold no record for this id.
    let absent = false;
    let refusal: Refusal | undefined;
    let prepared: Operation | undefined;
    try {
      let identity = await this.targetIdentity(request.target, { write: true });
      // A known id binds the original request digest. A request too deep to digest cannot replay that intention.
      const earlier = await this.operation(request.operationId);
      const requestDigest = withinNesting(request) ? hashBytes(canonical({ actor, request })) : undefined;
      if (earlier?.state === 'deleted') this.deleted();
      if (earlier) {
        if (!sameCallerRoute(earlier.caller, this.caller)) refuse('NOT_FOUND');
        if (!requestDigest || earlier.requestDigest !== requestDigest || canonical(earlier.target) !== canonical(request.target) || earlier.actor !== actor) refuse('OPERATION_CONFLICT');
        if (earlier.state === 'refused') { await this.liveOperation(earlier, true); const replayed = new OwnWorkError(earlier.code); replayed.recorded = true; replayed.blockingOperationId = earlier.blockingOperationId; throw replayed; }
        await this.liveOperation(earlier, true);
        return namedSave(this.outcome(earlier), identity ? basename(identity.path) : undefined);
      }
      // A fresh edit must not describe an admitted but unreadable document as a missing save.
      // Historical route and digest checks above retain priority over this uncertainty diagnosis.
      if (!identity) identity = await this.targetIdentity(request.target, { write: true, readUncertainty: true });
      if (!identity) refuse('NOT_FOUND');
      if (!identity.editable) refuse('READ_ONLY_RESOURCE');
      const entry = { ...identity, path: await this.safePath(identity.path) };
      absent = true;
      if (!requestDigest) refuse('REQUEST_TOO_LARGE');
      const receiptPath = relative(this.root, entry.path).split('\\').join('/');
      const receiptDetails: ReceiptDetails = { ref: workspaceReadAdmitted(receiptPath) ? workspaceReadRef(receiptPath) : null, name: workspaceReadAdmitted(receiptPath) ? basename(entry.path) : null, at: new Date().toISOString(), instance };
      refusal = { ...(isUuid(instance) ? { receiptDetails } : {}), caller: this.caller, format: 2, state: 'refused', target: request.target, operationId: request.operationId, actor, requestDigest, code: '', effect: 'none' };
      if (Buffer.byteLength(canonical(request)) > requestLimit) refuse('REQUEST_TOO_LARGE');
      // Existing ids have already replayed above. Refuse new ids before opening any other record.
      const records = await this.journalRecords();
      if (records.length >= recordLimit) refuse('JOURNAL_CAPACITY');
      await this.identities();
      const before = await this.readBounded(entry.path, documentLimit);
      const document = new OwnDocument(before); document.validateIdentity(request.target.objectId);
      const at = receiptDetails.at < document.metadata.created ? document.metadata.created : receiptDetails.at;
      receiptDetails.at = at;
      const mutation = document.mutate(request.changes, request.operationId, at, actor, writer());
      if (!isUuid(instance)) refuse('INVALID_INPUT');
      let operation: Operation = { caller: this.caller, format: 2, state: 'prepared', target: request.target, operationId: request.operationId, actor, requestDigest, preparedAt: at,
        beforeRevision: document.revision, observedRevision: document.revision, resultingRevision: hashBytes(mutation.bytes),
        ...(receiptDetails ? { receiptDetails } : {}) };
      await this.capacity(operation);
      if (document.revision !== request.expectedRevision) { operation = this.conflicted(operation); attempted = true; await this.writeOperation(operation); return this.outcome(operation); }
      // A fresh explicit save uses the current bytes, never a document-level block. Close older history
      // before publication, while the old before/proposed hashes can still be compared with the file.
      for (const name of records) {
        const other = await this.operation(name.slice(0, -5), 'none');
        if (other?.state === 'prepared' && this.admitsRecordedRef(other.receiptDetails?.ref) && canonical(other.target) === canonical(request.target)) {
          const settled = await this.settleOperation(other);
          if (settled.state === 'prepared') await this.writeOperation(this.unconfirmed(settled));
        }
      }
      if (!mutation.changed) { operation = { ...this.confirmed(operation), state: 'no_change' }; attempted = true; await this.writeOperation(operation); return this.outcome(operation); }
      attempted = true; await this.writeOperation(operation); prepared = operation; this.fault?.('after_prepared');
      const temporary = join(dirname(entry.path), `.replacement-${randomUUID()}`);
      let temporaryIdentity: Identity | undefined;
      let publicationFailure: unknown;
      try {
        await exclusiveFile(temporary, mutation.bytes, identity => { temporaryIdentity = identity; });
        await this.target(request.target, { write: true }); await this.identities();
        const observedRevision = hashBytes(await this.readBounded(entry.path, documentLimit));
        if (observedRevision !== document.revision) { operation = this.conflicted(operation, observedRevision); await this.writeOperation(operation); return this.outcome(operation); }
        publicationStarted = true;
        if (this.publicationPlatform === 'win32') await replaceOwnWorkFile(temporary, entry.path, document.revision, async () => {
          await this.target(request.target, { write: true }); await this.identities();
        }, this.publicationPlatform); else { await this.heldLock?.verify(); await rename(temporary, entry.path); }
        publishedUsageEdit('changed', 'own-work');
        await synchroniseDirectory(dirname(entry.path)); this.fault?.('after_published');
      } catch (error) {
        publicationFailure = error;
        if (error instanceof OwnWorkError && error.code === 'CONFLICT') {
          operation = this.conflicted(operation, (error as OwnWorkError & { currentRevision: string }).currentRevision);
          await this.writeOperation(operation); publicationFailure = undefined; return this.outcome(operation);
        }
        throw error;
      }
      finally {
        if (this.publicationPlatform === 'win32') await withCleanup(async () => { if (publicationFailure !== undefined) throw publicationFailure; }, () => removeTemporary(temporary, temporaryIdentity));
        else await unlink(temporary).catch(() => undefined);
      }
      await this.logChange({ eventRef: operation.operationId, operationId: operation.operationId, caller: operation.caller, kind: 'write', ref: operation.target.objectId, revision: operation.resultingRevision!, path: entry.path, route: 'own_work_commit' });
      operation = this.confirmed(operation); await this.writeOperation(operation); this.fault?.('after_confirmed');
      confirmedRegisterWrite(this.root, entry.path);
      return namedSave(this.outcome(operation), basename(entry.path));
    } catch (error) {
      if (unsupportedDrive(error)) { primaryFailure = Object.assign(error as Error, { effect: attempted ? 'unknown' : 'none' }); throw primaryFailure; }
      let failure = error instanceof OwnWorkError ? error : new OwnWorkError('IO_ERROR', attempted ? 'unknown' : 'none');
      if (publicationStarted && failure.effect === 'none') failure = Object.assign(new OwnWorkError(failure.code, 'unknown'), { message: saveOutcomeUnknown.sv, personTexts: saveOutcomeUnknown });
      // An actual I/O failure can be settled now; injected interruption hooks still model an abrupt stop.
      if (prepared && typeof (error as NodeJS.ErrnoException).code === 'string' && !(error instanceof OwnWorkError)) {
        const settled = await this.settleUnpublished(prepared).catch(() => undefined);
        if (settled) { failure = new OwnWorkError(settled.code); failure.recorded = true; }
      }
      // `recorded` is answered only where the id was seen to be unbound and no journal write was attempted: false means no record
      // exists; a refusal before the lookup, on a known id, or after an attempted write says nothing about the journal and omits it.
      if (absent && !attempted && failure.effect === 'none') failure.recorded = refusal ? await this.recordRefusal({ ...refusal, code: failure.code, ...(failure.blockingOperationId ? { blockingOperationId: failure.blockingOperationId } : {}) }) : false;
      primaryFailure = failure; throw failure;
    } finally {
      if (primaryFailure !== undefined) await withCleanup(async () => { throw primaryFailure; }, release);
      else await releaseWriter(release);
    }
  }
  /** Called under the writer lock. No text is replayed: only an unchanged file and no pending publication prove no saved change. */
  private async settleUnpublished(operation: Operation): Promise<Refusal | undefined> {
    if (operation.state !== 'prepared' || !this.admitsRecordedRef(operation.receiptDetails?.ref)) return undefined;
    const entry = await this.strictTarget(operation.target);
    if (!entry) return undefined;
    const path = await this.safePath(entry.path), folder = dirname(path);
    if (hashBytes(await this.readBounded(path, documentLimit)) !== operation.beforeRevision) return undefined;
    if ((await readdir(folder)).some(temporaryName)) return undefined;
    await this.verify(); await this.verifyDirectoryBinding(folder);
    if (hashBytes(await this.readBounded(path, documentLimit)) !== operation.beforeRevision) return undefined;
    const settled: Refusal = { format: 2, state: 'refused', target: operation.target, operationId: operation.operationId,
      actor: operation.actor, requestDigest: operation.requestDigest, ...(operation.receiptDetails ? { receiptDetails: operation.receiptDetails } : {}), code: 'NOT_SAVED', effect: 'none',
      ...('caller' in operation ? { caller: operation.caller } : {}) };
    await this.writeOperation(settled);
    return settled;
  }
  /** One settlement under the writer lock, shared by recovery and a fresh explicit save. */
  private async settleOperation(operation: Operation): Promise<Operation | Refusal> {
      if (!this.admitsRecordedRef(operation.receiptDetails?.ref)) return operation;
      const notSaved = await this.settleUnpublished(operation);
      if (notSaved) return notSaved;
      const resultingRevision = operation.resultingRevision!;
      let bytes: Buffer; let path: string;
      try {
        path = (await this.target(operation.target, { write: true })).path;
        bytes = await this.readBounded(path, documentLimit);
        const document = new OwnDocument(bytes); document.validateIdentity(operation.target.objectId);
        if (document.metadata.operation !== operation.operationId || hashBytes(bytes) !== resultingRevision) return operation;
      } catch (error) { if (unsupportedDrive(error)) throw error; return operation; }
      if (process.platform === 'win32') await flushFile(path);
      else {
        const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
        try { await handle.sync(); } finally { await handle.close(); }
      }
      await synchroniseDirectory(dirname(path));
      const confirmed = this.confirmed(operation);
      const { used } = await this.usage('unknown');
      if (used - Buffer.byteLength(canonical(operation)) + Buffer.byteLength(canonical(confirmed)) > journalLimit) throw new OwnWorkError('JOURNAL_CAPACITY', 'unknown');
      await this.logChange({ eventRef: operation.operationId, operationId: operation.operationId, caller: operation.caller, kind: 'write', ref: operation.target.objectId, revision: resultingRevision, path, route: 'own_work_commit' });
      await this.writeOperation(confirmed); confirmedRegisterWrite(this.root, path); return confirmed;
  }
  async recover(target: Target, operationId: string, actor: Actor): Promise<Record<string, unknown>> {
    this.grant(actor);
    if ((await this.targetIdentity(target))?.format === 'older') refuse('OLD_DOCUMENT_FORMAT');
    // Refuse unseen and unadmitted ids before even creating the writer lock; recheck under it.
    await this.admittedOperation(target, operationId, actor);
    this.grant(actor, true);
    const release = await this.lock();
    let primaryFailure: unknown;
    let recovering = false;
    try {
      const operation = await this.boundOperation(target, operationId, actor, true);
      if (!operation || operation.state !== 'prepared') return this.outcome(operation);
      recovering = true;
      return this.outcome(await this.settleOperation(operation));
    } catch (error) { primaryFailure = unsupportedDrive(error) ? Object.assign(error as Error, { effect: recovering ? 'unknown' : 'none' }) : error instanceof OwnWorkError ? error : new OwnWorkError('IO_ERROR', 'unknown'); throw primaryFailure; }
    finally {
      if (primaryFailure !== undefined) await withCleanup(async () => { throw primaryFailure; }, release);
      else await releaseWriter(release);
    }
  }
  // Creation records retain original receipt names; replay resolves the live name by document identity.
  private async createdRecord(path: string, effect: 'none' | 'unknown' = 'unknown'): Promise<Created | DeletedRecord | null> {
    let bytes: Buffer;
    try { bytes = await this.readBounded(path, 2 * 1024 * 1024); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; if (unsupportedDrive(error)) throw error; throw new OwnWorkError('UNREADABLE_OPERATION', effect); }
    try {
      const record = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)) as Created | DeletedRecord;
      refuseOlderSaveRecord(record, effect, 'creation');
      if (isDeletedRecord(record, basename(path, '.json'))) return record;
      const stamped = Object.hasOwn(record, 'at') || Object.hasOwn(record, 'instance');
      const retained = Object.hasOwn(record, 'ref'), named = record.state === 'prepared' || retained;
      const pending = record.state === 'prepared' && retained;
      // The journal is shared by stores connected to different publication folders.
      const recordedPath = retained && typeof record.ref === 'string' ? workspaceReadPath(record.ref) : undefined;
      if ('caller' in record && !callerSchema.safeParse(record.caller).success) throw new Error('Invalid caller');
      if (record.format !== 2 || !exactKeys(record, [...createdKeys, ...(named ? ['name'] : []), ...(retained ? ['ref'] : []), ...(pending ? ['receiptPending'] : []), ...(stamped ? ['at', 'instance'] : [])], ['caller']) || !['prepared', 'confirmed'].includes(record.state) || record.actor !== 'learner' ||
        pending && record.receiptPending !== true ||
        stamped && (!isUuid(record.instance) || !z.string().datetime({ precision: 3 }).safeParse(record.at).success) ||
        !isUuid(record.operationId) || record.operationId !== basename(path, '.json') || !validTarget(record.target) || !validRevision(record.requestDigest) || !validRevision(record.revision) ||
        named && (typeof record.name !== 'string' || !/^[^./\\][^/\\]{0,110}\.md$/u.test(record.name) || /\p{Cc}/u.test(record.name)) ||
        retained && (!recordedPath || !recordedPath.includes('/') || !workspaceReadAdmitted(recordedPath) || basename(recordedPath) !== record.name)) throw new Error('Invalid record');
      return record;
    } catch (error) { if (error instanceof OwnWorkError && 'personTexts' in error) throw error; throw new OwnWorkError('UNREADABLE_OPERATION', effect); }
  }
  private creationOutcome(record: Created) {
    const native = { state: 'confirmed', operationId: record.operationId, target: record.target, revision: record.revision };
    // Older structured identity targets cannot yield an original file ref.
    // Preserve their native confirmation without inventing receipt observations.
    if (!record.ref) return { ...native, receiptUnavailable: {
      sv: 'Sparningen är bekräftad. Den äldre posten saknar uppgifter för ett varaktigt kvitto.',
      en: 'The save is confirmed. The older record lacks the details for a durable receipt.',
    } };
    return { ...native, receipt: {
      operationId: record.operationId, requestDigest: record.requestDigest, outcome: 'confirmed', code: null, reason: null,
      currentRevision: null, beforeRevision: null, revision: record.revision,
      ref: record.ref, name: record.name ?? null, at: record.at ?? null, actor: record.actor, instance: record.instance ?? null,
      workspace: `workspace:${record.target.workspaceId}`, scan: null, ...this.courseReceipt(record.ref), ...('caller' in record ? { caller: record.caller } : {}),
    } };
  }
  /** Pure lookup by the retained creation id; never returns document text or another actor's evidence. */
  async inspectCreation(operationId: string, actor: Actor): Promise<Record<string, unknown> | null> {
    this.grant(actor);
    if (actor !== 'learner') return { state: 'unknown', effect: 'unknown' };
    await this.verify();
    if (!isUuid(operationId)) refuse('INVALID_OPERATION_ID');
    if (!this.layout.created) refuse('CREATE_UNSUPPORTED');
    const record = await this.createdRecord(await this.safePath(`${this.layout.created}/${operationId}.json`));
    if (record?.state === 'deleted') this.deleted();
    if (!record || record.actor !== actor || !sameCallerRoute(record.caller, this.caller)) return null;
    if (!this.admitsRecordedRef(record.ref)) return null;
    // Lookup has no writer lock: a prepared save may still be about to publish.
    if (record.state === 'prepared') return { state: 'unknown', effect: 'unknown' };
    const live = await this.strictTarget(record.target, { settledRead: true });
    if (!live) this.deleted();
    return this.creationOutcome(record);
  }
  /** Lookup by id across the native save journals; no caller-supplied target and no journal mutation. */
  async inspectSavedOperation(operationId: string, actor: Actor): Promise<Record<string, unknown> | null> {
    this.grant(actor);
    if (actor !== 'learner') return null;
    await this.verify();
    if (!isUuid(operationId)) refuse('INVALID_OPERATION_ID');
    if (!this.layout.created) refuse('CREATE_UNSUPPORTED');
    const storedCreation = await this.createdRecord(await this.safePath(`${this.layout.created}/${operationId}.json`));
    const storedOperation = await this.operation(operationId);
    const storedFolder = await this.folderRecord(operationId);
    const creation = storedCreation && storedCreation.state !== 'deleted' && sameCallerRoute(storedCreation.caller, this.caller) ? storedCreation : null;
    const operation = storedOperation && storedOperation.state !== 'deleted' && sameCallerRoute(storedOperation.caller, this.caller) ? storedOperation : null;
    const folder = storedFolder && sameCallerRoute(storedFolder.caller, this.caller) ? storedFolder : null;
    // Native creation and edit ids occupy separate journals. A reused id cannot select one history by itself.
    if ([creation, operation, folder].filter(Boolean).length > 1) return { state: 'unknown', effect: 'unknown' };
    if (folder) {
      const selected = await this.atLocation({ course: folder.course, folder: dirname(folder.path).slice(folder.course.length + 1) });
      return selected.folderOutcome(folder);
    }
    if (creation) return (await this.recordedLocation(creation.ref)).inspectCreation(operationId, actor);
    if (!operation) return null;
    if (operation.actor !== actor) return null;
    const selected = await this.recordedLocation(operation.receiptDetails?.ref);
    const live = operation.state === 'refused' ? await selected.refusedTarget(operation.target) : await selected.strictTarget(operation.target, { settledRead: true });
    if (!live) this.deleted();
    if (operation.state === 'prepared' || operation.state === 'unconfirmed') return { state: 'unknown', effect: 'unknown' };
    if (operation.state === 'refused' || operation.state === 'conflict') return selected.outcome(operation);
    return { state: operation.state, receipt: selected.operationReceipt(operation) };
  }
  private async createdUsage(adding = false) {
    const directory = await this.safePath(this.layout.created!);
    const before = supportedIdentity(await lstat(directory, { bigint: true }));
    const names = (await readdir(directory)).filter(name => !osMetadata(name) && !temporaryName(name));
    const records = names.filter(name => name.endsWith('.json')).length;
    if (adding && records >= recordLimit) refuse('JOURNAL_CAPACITY');
    let used = 0;
    const entries = [];
    for (const name of names) {
      if (!validStoredSegment(name)) refuse('UNSAFE_PATH');
      let path: string;
      try { path = await this.safePath(`${this.layout.created!}/${name}`); }
      catch (error) { if (['UNSAFE_PATH', 'PATH_LIMIT'].includes((error as { code: string }).code)) refuse('UNSAFE_PATH'); throw error; }
      const stat = supportedIdentity(await lstat(path, { bigint: true }));
      if (!stat.isFile() || stat.nlink !== 1n) refuse('UNSUPPORTED_FILE');
      used += Number(stat.size); entries.push({ path, stat });
    }
    // Reuse validation only while all named metadata remains unchanged. New or changed records
    // still pass the complete format check; the second stat below bounds concurrent replacement.
    for (const { path, stat } of entries) if (path.endsWith('.json')) {
      const previous = this.validatedCreations.get(path);
      if (!previous || !sameIdentity(previous, stat) || previous.size !== stat.size || previous.mtimeNs !== stat.mtimeNs || previous.ctimeNs !== stat.ctimeNs)
        await this.createdRecord(path, 'none');
    }
    for (const { path, stat } of entries) {
      const current = supportedIdentity(await lstat(path, { bigint: true }));
      if (!sameIdentity(stat, current) || stat.size !== current.size || stat.mtimeNs !== current.mtimeNs || stat.ctimeNs !== current.ctimeNs) refuse('UNSUPPORTED_FILE');
    }
    const after = supportedIdentity(await lstat(await this.safePath(this.layout.created!), { bigint: true }));
    if (!after.isDirectory() || !sameIdentity(before, after) || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) refuse('UNSAFE_PATH');
    this.validatedCreations.clear();
    for (const { path, stat } of entries) if (path.endsWith('.json')) this.validatedCreations.set(path, stat);
    return { used, records };
  }
  private async folderRecord(operationId: string): Promise<FolderRecord | null> {
    let bytes: Buffer;
    try { bytes = await this.readBounded(await this.safePath(`_system/own-work/folders/${operationId}.json`), 16 * 1024); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
    try {
      const record = folderRecordSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
      if (record.operationId !== operationId || !coursePath(record.course) || !record.path.startsWith(record.course + '/') ||
          !courseFolderPath(record.path.slice(record.course.length + 1)) || basename(record.path) !== record.name) throw Error('Invalid folder record');
      return record;
    } catch { throw new OwnWorkError('UNREADABLE_OPERATION', 'unknown'); }
  }
  private async folderOutcome(record: FolderRecord): Promise<Record<string, unknown>> {
    await this.verify();
    if (record.course !== this.layout.course?.folder || dirname(record.path).split('\\').join('/') !== this.layout.own) refuse('NOT_FOUND');
    if (!record.identity) return { state: 'unknown', effect: 'unknown', ...folderPresentation(courseFolderOutcomeUnknown) };
    const path = await this.safePath(record.path);
    const stat = await lstat(path, { bigint: true }).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
    if (!stat) {
      const personTexts = courseFolderMissing;
      throw Object.assign(new OwnWorkError('NOT_FOUND'), { message: personTexts.sv, personTexts });
    }
    if (!stat.isDirectory() || !sameIdentity(stat, { dev: BigInt(record.identity.dev), ino: BigInt(record.identity.ino) }))
      throw Object.assign(new OwnWorkError('UNRESOLVED_OPERATION', 'unknown'), { message: courseFolderOutcomeUnknown.sv, personTexts: courseFolderOutcomeUnknown });
    await this.verifyCourseEntry(path, record.name, stat, record.course, this.layout.own === record.course);
    if (record.state !== 'confirmed') return { state: 'unknown', effect: 'unknown', ...folderPresentation(courseFolderOutcomeUnknown) };
    return { state: 'confirmed', folder: record.path, name: record.name, receipt: {
      operationId: record.operationId, requestDigest: record.requestDigest, outcome: 'confirmed', code: null, reason: null,
      currentRevision: null, beforeRevision: null, revision: null, ref: workspaceReadRef(record.path), name: record.name,
      at: record.at, actor: record.actor, caller: record.caller, instance: record.instance,
      workspace: `workspace:${this.layout.storeId}`, course: record.course, folder: dirname(record.path).split('\\').join('/').slice(record.course.length + 1), scan: null,
    }, ...folderPresentation(courseFolderCreated(record.name, record.course)) };
  }
  private async readFolderKinds(path: string): Promise<z.infer<typeof folderKindsSchema>> {
    let bytes: Buffer | undefined;
    try { bytes = await this.readBounded(path, folderKindsLimit); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    return bytes === undefined ? { format: 'sek-folder-kinds-1', folders: {} }
      : folderKindsSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  }
  private async recordFolderKind(record: FolderRecord, kind: string): Promise<boolean> {
    const path = await this.safePath(`${record.course}/_system/folder-kinds.json`);
    const existing = await this.readFolderKinds(path);
    const folder = record.path.slice(record.course.length + 1);
    if (Object.hasOwn(existing.folders, folder)) {
      await this.verify();
      return existing.folders[folder] === kind;
    }
    const updated = Buffer.from(canonical({ ...existing, folders: { ...existing.folders, [folder]: kind } }));
    if (updated.length > folderKindsLimit) return false;
    await this.verify();
    await atomicFile(path, updated);
    return true;
  }
  /** The native folder operation shares saving's lock and never populates or replaces an existing directory. */
  async createFolder(request: CourseLocation & { operationId: string; name: string; kind?: string | undefined }, actor: Actor, instance: string = this.runtimeId): Promise<Record<string, unknown>> {
    this.grant(actor, true);
    if (!this.layout.course || !this.layout.own) refuseCourse();
    if (request.kind !== undefined && !this.layout.courseKinds?.kinds.some(kind => kind.id === request.kind))
      return { ok: false, code: 'INVALID_INPUT', effect: 'none', ...folderPresentation(courseFolderKindInvalid),
        kinds: this.layout.courseKinds?.kinds.map(({ id, name }) => ({ id, name })) ?? [] };
    if (!courseSegments(request.name) || request.name.includes('/') || !request.name || Buffer.byteLength(request.name) > 255)
      throw Object.assign(new OwnWorkError('COURSE_FOLDER_NAME_INVALID'), { message: courseFolderNameInvalid.sv, personTexts: courseFolderNameInvalid });
    if (this.layout.own === this.layout.course.folder && this.layout.course.reserved.includes(request.name)) refuseCourse();
    const relativeFolder = `${this.layout.own.slice(this.layout.course.folder.length + 1)}/${request.name}`.replace(/^\//, '');
    if (!courseFolderPath(relativeFolder) || !isUuid(request.operationId) || !isUuid(instance)) refuseCourse();
    const release = await this.lock();
    let attempted = false, publicationStarted = false, primaryFailure: unknown;
    try {
      const requestDigest = hashBytes(canonical({ actor, request }));
      let record = await this.folderRecord(request.operationId);
      if (record && !sameCallerRoute(record.caller, this.caller)) refuse('NOT_FOUND');
      if (record && record.requestDigest !== requestDigest) refuse('OPERATION_CONFLICT');
      const directory = await this.safePath('_system/own-work/folders');
      const recordPath = await this.safePath(`_system/own-work/folders/${request.operationId}.json`);
      if (!record) {
        const names = await readdir(await this.safePath(this.layout.own));
        const occupied = await lstat(await this.safePath(`${this.layout.own}/${request.name}`))
          .catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
        if (occupied || names.some(name => name.normalize('NFC').toLowerCase() === request.name.toLowerCase())) {
          const personTexts = courseFolderNameUnavailable;
          throw Object.assign(new OwnWorkError('NAME_UNAVAILABLE'), { message: personTexts.sv, personTexts });
        }
        await mkdir(directory, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
        const records = (await readdir(directory)).filter(name => !osMetadata(name) && !temporaryName(name));
        if (records.length >= recordLimit) throw Object.assign(new OwnWorkError('JOURNAL_CAPACITY'), { message: courseFolderJournalFull.sv, personTexts: courseFolderJournalFull });
        for (const name of records) {
          if (!name.endsWith('.json') || !isUuid(name.slice(0, -5))) refuse('UNREADABLE_OPERATION');
          await this.folderRecord(name.slice(0, -5));
        }
        record = { format: 'sek-course-folder-1', state: 'prepared', operationId: request.operationId, requestDigest,
          caller: this.caller, actor: 'learner', course: this.layout.course.folder, path: `${this.layout.own}/${request.name}`,
          name: request.name, objectId: randomUUID(), at: new Date().toISOString(), instance };
        await this.verify(); attempted = true;
        await atomicFile(recordPath, Buffer.from(canonical(record)));
        const path = await this.safePath(record.path);
        await this.verify(); publicationStarted = true; await mkdir(path, { mode: 0o700 });
        const stat = await this.verifyDirectoryBinding(path);
        await synchroniseDirectory(path); await synchroniseDirectory(dirname(path));
        record = { ...record, identity: { dev: String(stat.dev), ino: String(stat.ino) } };
        await this.verify(); await atomicFile(recordPath, Buffer.from(canonical(record)));
      }
      if (record.state === 'prepared') {
        if (!record.identity) return { state: 'unknown', effect: 'unknown', ...folderPresentation(courseFolderOutcomeUnknown) };
        await this.folderOutcome({ ...record, state: 'confirmed' });
        await this.logChange({ eventRef: record.operationId, operationId: record.operationId, caller: record.caller,
          kind: 'folder.create', ref: record.objectId, revision: null, path: join(this.root, record.path), route: 'course_folder_create' });
        record = { ...record, state: 'confirmed' };
        await this.verify(); attempted = true; await atomicFile(recordPath, Buffer.from(canonical(record)));
      }
      const outcome = await this.folderOutcome(record);
      if (request.kind === undefined || outcome.state !== 'confirmed') return outcome;
      let kindRecorded = false;
      try { kindRecorded = await this.recordFolderKind(record, request.kind); }
      catch {
        try {
          const existing = await this.readFolderKinds(await this.safePath(`${record.course}/_system/folder-kinds.json`));
          const folder = record.path.slice(record.course.length + 1);
          kindRecorded = Object.hasOwn(existing.folders, folder) && existing.folders[folder] === request.kind;
        } catch { /* The confirmed folder stays even if its kind cannot be read back. */ }
      }
      return kindRecorded ? { ...outcome, kind: request.kind, kindRecorded: true }
        : { ...outcome, kindRecorded: false, ...folderPresentation(courseFolderKindUnrecorded) };
    } catch (error) {
      primaryFailure = unsupportedDrive(error) ? Object.assign(error as Error, { effect: attempted ? 'unknown' : 'none' })
        : error instanceof OwnWorkError ? error : new OwnWorkError('IO_ERROR', attempted ? 'unknown' : 'none');
      if (publicationStarted && primaryFailure instanceof OwnWorkError && primaryFailure.effect === 'none')
        primaryFailure = Object.assign(new OwnWorkError(primaryFailure.code, 'unknown'), { message: courseFolderOutcomeUnknown.sv, personTexts: courseFolderOutcomeUnknown });
      throw primaryFailure;
    } finally {
      if (primaryFailure !== undefined) await withCleanup(async () => { throw primaryFailure; }, release);
      else await releaseWriter(release);
    }
  }
  /**
   * Save a new text as one service-managed document. Only identifiers, hashes, receipt metadata and the prepared destination are journalled.
   * The first call publishes from memory; retries only confirm an existing matching document. The block's origin is unknown: the learner actor records her save decision,
   * while text arriving through the model does not establish authorship.
   */
  async create(request: CreateRequest, actor: Actor, instance: string = this.runtimeId): Promise<Record<string, unknown>> {
    this.grant(actor, true);
    validateRunContent(request, request.title);
    const own = this.layout.own, created = this.layout.created;
    if (!own || !created) refuse('CREATE_UNSUPPORTED');
    const release = await this.lock();
    let primaryFailure: unknown;
    let attempted = false;
    let publicationStarted = false;
    try {
      await this.verify();
      if (!isUuid(request.operationId)) refuse('INVALID_OPERATION_ID');
      if (Buffer.byteLength(canonical(request)) > requestLimit) refuse('REQUEST_TOO_LARGE');
      const requestDigest = hashBytes(canonical({ actor, request }));
      const recordPath = await this.safePath(`${created}/${request.operationId}.json`);
      let record = await this.createdRecord(recordPath);
      if (record?.state === 'deleted') this.deleted();
      if (record && !sameCallerRoute(record.caller, this.caller)) refuse('NOT_FOUND');
      if (record && (record.requestDigest !== requestDigest || record.actor !== actor)) refuse('OPERATION_CONFLICT');
      let publication: Buffer | undefined, publishedName: string | undefined;
      if (!record) {
        const objectId = randomUUID(), at = new Date().toISOString();
        const document = createOwnDocument(request, { id: objectId, actor, at, writer: writer() });
        const bytes = document.bytes;
        const base = fileBase(request.title);
        const existing = new Set((await readdir(await this.safePath(own))).map(name => name.normalize('NFC').toLowerCase()));
        let name: string | undefined;
        for (let index = 1; index <= 100 && !name; index++) {
          const candidate = index === 1 ? `${base}.md` : `${base} ${index}.md`;
          if (existing.has(candidate.normalize('NFC').toLowerCase())) continue;
          const destination = await this.safePath(`${own}/${candidate}`);
          const occupied = await lstat(destination).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
          if (!occupied) name = candidate;
        }
        if (!name) refuse('NAME_UNAVAILABLE');
        // Check the final destination through the writer's own admission before journalling.
        await this.safePath(`${own}/${name}`);
        if (!isUuid(instance)) refuse('INVALID_INPUT');
        record = { caller: this.caller, format: 2, state: 'prepared', operationId: request.operationId, actor, requestDigest, target: this.ref(objectId), name, ref: workspaceReadRef(`${own}/${name}`), receiptPending: true, revision: document.revision,
          at, instance };
        publication = bytes; publishedName = name;
        // The prepared-only marker makes confirmation shrink even with retained names.
        // Its bytes remain charged by every writer after an interruption.
        const required = Buffer.byteLength(canonical(record));
        const { used, records } = await this.createdUsage(true);
        if (records >= recordLimit || used + required > journalLimit) refuse('JOURNAL_CAPACITY');
        attempted = true; await this.verify(); await atomicFile(recordPath, Buffer.from(canonical(record))); this.fault?.('after_create_prepared');
      }
      if (record.state === 'prepared') {
        attempted = true;
        let live: Entry | undefined;
        if (!publication) live = await this.strictTarget(record.target);
        if (!publication && !live && await lstat(await this.safePath(`${own}/${record.name!}`)).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; })) throw new OwnWorkError('UNRESOLVED_OPERATION', 'unknown');
        if (!publication && !live) {
          await atomicFile(recordPath, Buffer.from(canonical(deletedRecord(record.operationId))));
          this.deleted();
        }
        const path = await this.safePath(live?.path ?? `${own}/${record.name!}`);
        if (publication) {
          await this.verify(); await exclusiveFile(path, publication, () => { publicationStarted = true; publishedUsageEdit('added', 'own-work'); });
        } else {
          if (hashBytes(await this.readBounded(path, documentLimit)) !== record.revision) throw new OwnWorkError('UNRESOLVED_OPERATION', 'unknown');
          if (process.platform === 'win32') await flushFile(path);
          else { const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW); try { await handle.sync(); } finally { await handle.close(); } }
        }
        await synchroniseDirectory(dirname(path));
        this.fault?.('after_create_published');
        await this.logChange({ eventRef: record.operationId, operationId: record.operationId, caller: record.caller, kind: 'create', ref: record.target.objectId, revision: record.revision, path, route: 'own_work_create' });
        const { receiptPending: _pending, ...settled } = record;
        const { name: _name, ...compact } = settled;
        record = { ...(settled.ref ? settled : compact), state: 'confirmed' };
        await this.verify(); await atomicFile(recordPath, Buffer.from(canonical(record))); this.fault?.('after_create_confirmed');
        confirmedRegisterWrite(this.root, path);
      }
      const live = publishedName ? { path: `${own}/${publishedName}` } : await this.strictTarget(record.target);
      if (!live) { await atomicFile(recordPath, Buffer.from(canonical(deletedRecord(record.operationId)))); this.deleted(); }
      return { ...this.creationOutcome(record), name: basename(live.path), folder: own };
    } catch (error) {
      primaryFailure = unsupportedDrive(error) ? Object.assign(error as Error, { effect: attempted ? 'unknown' : 'none' }) : error instanceof OwnWorkError ? error : new OwnWorkError('IO_ERROR', attempted ? 'unknown' : 'none');
      if (publicationStarted && primaryFailure instanceof OwnWorkError && primaryFailure.effect === 'none')
        primaryFailure = Object.assign(new OwnWorkError(primaryFailure.code, 'unknown'), { message: saveOutcomeUnknown.sv, personTexts: saveOutcomeUnknown });
      throw primaryFailure;
    } finally {
      if (primaryFailure !== undefined) await withCleanup(async () => { throw primaryFailure; }, release);
      else await releaseWriter(release);
    }
  }
}
