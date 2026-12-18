import { materialRecordSchema } from './material-record.js';
import { unreadableOperation, olderStudyFolder, workspaceScopeRequired, courseRenamed } from './person-texts.js';
import { resolvedRead } from './resolved-read.js';
import { firstSentenceView } from './person-view.js';
import { fileRevisionUnavailable, partialFileRead } from './notes-texts.js';
import { isDeletedRecord, isOlderSaveRecord } from './journal-record.js';
import { workspaceReadTexts, noStudyFolder, workspaceFolderEmpty } from './person-texts.js';
import { withCleanup } from './cleanup.js';
import { osMetadata } from './os-metadata.js';
import { temporaryName } from './publication-temporary.js';
import { supportedIdentity, unsupportedDrive, sameIdentity as platformSameIdentity, samePath, nativePath, openRegular, pathHandleStat, verifyRegular, independentFile, validStoredSegment, verifyComponent, type Platform } from './platform.js';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { constants, type Dirent, type Stats, type BigIntStats } from "node:fs";
import { lstat, open, opendir, readdir, realpath, type FileHandle } from "node:fs/promises";
import { extname, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { workspaceExtension } from "./workspace-contract.js";

export const workspaceReadLimit = 1024 * 1024;
export const workspaceHashLimit = 16 * workspaceReadLimit;
export const workspaceReadScope = "scope:workspace";
export const workspaceTreeInput = z.strictObject({
  scope: z.string().optional(), under: z.string().optional(),
  depth: z.number().int().min(1).max(8).optional(),
  cursor: z.string().min(1).max(8192).optional(),
  limit: z.number().int().min(1).max(500).optional(),
});
export const workspaceFileInput = z.strictObject({
  ref: z.string(), range: z.strictObject({ offset: z.number().int().nonnegative(), length: z.number().int().nonnegative().max(workspaceReadLimit) }).optional(),
});

const readTexts = { ...workspaceReadTexts, COURSE_RENAMED: courseRenamed };
type Code = keyof typeof readTexts;
type Binding = { path: string; ref: string };
type FileStats = Stats | BigIntStats;
type Identity = Pick<FileStats, 'dev' | 'ino'>;
const sameIdentity = (left: Identity, right: Identity) => platformSameIdentity(supportedIdentity(left), supportedIdentity(right));
type Located = { absolute: string; path: string; stat: FileStats };
type ImportMarking = { scan: "unscanned"; mediaType?: string | undefined };

type Entry = Partial<ImportMarking> & { ref: string; kind: "folder" | "file"; name: string; path: string; size?: number; sha256?: string | null; revision: null; modifiedAt: string };
export type WorkspaceTreePage = Record<string, unknown> & { entries: Entry[]; nextCursor: string | null };
export type FolderObservation = { name: string; path: string; identity: string };
export type FolderStream = { next: () => Promise<{ done: boolean; folder?: FolderObservation }>; close: () => Promise<void> };
const treePageBudget = 30000;
const internal = new Set([".sekundanten.json", ".sekundanten-workspace.json", ".init-workspace-reservation.json", "_system", ".journal"]);
const messages = Object.fromEntries(Object.entries(readTexts).map(([code, texts]) => [code, texts.sv])) as Record<Code, string>;
export class ReadRefusal extends Error { constructor(readonly code: Code, readonly size?: number) { super(code); } }
function refuse(code: Code, size?: number): never { throw new ReadRefusal(code, size); }
// A changed ctime is refused, including publication transitions; a later read can retry.
const sameFile = (left: FileStats, right: FileStats) => process.platform === 'win32'
  ? sameIdentity(left, right) && left.size === right.size && (left as BigIntStats).mtimeNs === (right as BigIntStats).mtimeNs && (left as BigIntStats).ctimeNs === (right as BigIntStats).ctimeNs
  : sameIdentity(left, right) && left.size === right.size && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
// Match the numeric Stats timestamp rounding used before bigint identity checks.
export const modifiedAt = (stat: BigIntStats) => new Date(Math.round(Number(stat.mtimeNs / 1_000_000_000n) * 1000 + Number(stat.mtimeNs % 1_000_000_000n) / 1_000_000)).toISOString();
const validPath = (value: string, platform: Platform = process.platform) => value.length > 0 && value === value.normalize("NFC") &&
  !/[\\\u0000-\u001f\u007f]/.test(value) && !/^(?:~|[a-z]:)/i.test(value) &&
  value.split("/").every(part => part.length > 0 && validStoredSegment(part, platform));
export const workspaceReadAdmitted = (path: string, platform: Platform = process.platform) => validPath(path, platform) && !osMetadata(path.split("/").at(-1)!, platform) && !path.split("/").some(part => temporaryName(part) || [...internal].some(name => (platform === "win32") ? name.toLowerCase() === part.toLowerCase() : name === part));

/** Path-derived refs encode an NFC, scope-relative path as unpadded UTF-8 base64url. A rename changes the ref. */
export function workspaceReadRef(path: string): string {
  const normal = path.normalize("NFC");
  if (!validPath(normal)) throw new Error("A relative entry path is required.");
  return `sek-entry:${Buffer.from(normal, "utf8").toString("base64url")}`;
}
export function workspaceReadPath(ref: string): string {
  const match = /^sek-entry:([A-Za-z0-9_-]+)$/.exec(ref);
  if (!match) return refuse("INVALID_INPUT");
  const bytes = Buffer.from(match[1]!, "base64url");
  let path: string;
  try { path = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return refuse("INVALID_INPUT"); }
  if (!validPath(path) || workspaceReadRef(path) !== ref) return refuse("INVALID_INPUT");
  return path;
}
function codePointCompare(left: string, right: string) {
  const a = Array.from(left, value => value.codePointAt(0)!), b = Array.from(right, value => value.codePointAt(0)!);
  for (let index = 0; index < Math.min(a.length, b.length); index++) if (a[index] !== b[index]) return a[index]! - b[index]!;
  return a.length - b.length;
}
function entryCompare(left: Pick<Entry, "path" | "kind">, right: Pick<Entry, "path" | "kind">) {
  const a = left.path.split("/"), b = right.path.split("/");
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    if (a[index] === b[index]) continue;
    const ak = index < a.length - 1 ? "folder" : left.kind, bk = index < b.length - 1 ? "folder" : right.kind;
    return ak === bk ? codePointCompare(a[index]!, b[index]!) : ak === "folder" ? -1 : 1;
  }
  return a.length - b.length;
}
function mediaType(path: string): string {
  return ({ ".txt": "text/plain", ".md": "text/markdown", ".markdown": "text/markdown", ".csv": "text/csv", ".tsv": "text/tab-separated-values",
    ".html": "text/plain", ".htm": "text/plain", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".ts": "text/plain",
    ".json": "application/json", ".xml": "text/plain", ".yaml": "application/yaml", ".yml": "application/yaml", ".svg": "text/plain",
    ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif" } as Record<string, string>)[extname(path).toLowerCase()] ?? "application/octet-stream";
}
const inertSourceTypes: Record<string, string> = { ".html": "text/html", ".htm": "text/html", ".svg": "image/svg+xml", ".xml": "application/xml" };
export const textMedia = (type: string) => type.startsWith("text/") || ["application/json", "application/yaml"].includes(type);
/** The same representation rule describes stored imports and their subsequent reads. */
export function importedMediaType(path: string, declaredType?: string) {
  const extension = extname(path).toLowerCase(), suffixType = mediaType(path);
  const sourceType = inertSourceTypes[extension] ?? suffixType;
  const compatibleText = declaredType && textMedia(declaredType) && !Object.hasOwn(inertSourceTypes, extension) && (!extension || textMedia(suffixType));
  return compatibleText ? (extension ? suffixType : declaredType === 'text/html' ? 'text/plain' : declaredType) : declaredType && declaredType !== sourceType ? 'application/octet-stream' : suffixType;
}


/**
 * Identity guards cover every directory before and after use. File descriptors reject links and files with multiple links.
 * Darwin's O_NOFOLLOW_ANY also rejects a symlink swapped into any component while open resolves the path.
 */
class ScopeAccess {
  private readonly guards = new Map<string, Identity>();
  constructor(readonly root: string, private readonly identity: Identity, private readonly readOnly = false) { this.guards.set(root, identity); }
  release(path: string) { this.guards.delete(path); }
  async verify() {
    if (process.platform !== 'win32') {
      for (const [path, identity] of this.guards) {
        const stat = supportedIdentity(await lstat(path));
        if (!stat.isDirectory() || stat.isSymbolicLink() || !sameIdentity(stat, identity) || await realpath(path) !== path) refuse("NOT_FOUND");
      }
      return;
    }

    for (const [path, identity] of this.guards) {
      const stat = supportedIdentity(await lstat(path, { bigint: true }));
      if (!stat.isDirectory() || stat.isSymbolicLink() || !sameIdentity(stat, identity) || !samePath(await realpath(path), path)) refuse("NOT_FOUND");
    }
  }
  async locate(path: string): Promise<Located> {
    if (process.platform !== 'win32') {
      await this.verify();
      let absolute = this.root, stat = supportedIdentity(await lstat(absolute));
      if (!sameIdentity(stat, this.identity)) refuse("NOT_FOUND");
      if (!path) return { absolute, path, stat };
      for (const [index, part] of path.split("/").entries()) {
        const matches = (await readdir(absolute)).filter(name => (index < path.split("/").length - 1 || !osMetadata(name)) && name.normalize("NFC") === part);
        if (matches.length !== 1) refuse("NOT_FOUND");
        absolute = join(absolute, matches[0]!);
        stat = supportedIdentity(await lstat(absolute));
        if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile()) || stat.isFile() && stat.nlink !== 1) refuse("NOT_FOUND");
        if (stat.isDirectory()) {
          if (await realpath(absolute) !== absolute) refuse("NOT_FOUND");
          this.guards.set(absolute, stat);
        } else if (index < path.split("/").length - 1) refuse("NOT_FOUND");
      }
      await this.verify();
      return { absolute, path, stat };
    }

    await this.verify();
    let absolute = this.root, stat = supportedIdentity(await lstat(absolute, { bigint: true }));
    if (!sameIdentity(stat, this.identity)) refuse("NOT_FOUND");
    if (!path) return { absolute, path, stat };
    for (const [index, part] of path.split("/").entries()) {
      const matches = (await readdir(absolute)).filter(name => (index < path.split("/").length - 1 || !osMetadata(name)) && name.normalize("NFC") === part);
      if (matches.length !== 1) refuse("NOT_FOUND");
      absolute = join(absolute, matches[0]!);
      stat = await verifyComponent(absolute);
      if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile()) || stat.isFile() &&
          (this.readOnly ? stat.nlink !== 1n : !await independentFile(absolute, stat))) refuse("NOT_FOUND");
      if (stat.isDirectory()) {
        if (!samePath(await realpath(absolute), absolute)) refuse("NOT_FOUND");
        this.guards.set(absolute, stat);
      } else if (index < path.split("/").length - 1) refuse("NOT_FOUND");
    }
    await this.verify();
    return { absolute, path, stat: stat.isFile() ? await pathHandleStat(absolute) : stat };
  }
  async names(directory: Located) {
    await this.verify();
    const names = (await readdir(directory.absolute)).filter(name => !osMetadata(name));
    await this.verify();
    return names;
  }
  async entries(directory: Located): Promise<Dirent[]> {
    await this.verify();
    const entries = (await readdir(directory.absolute, { withFileTypes: true })).filter(entry => !osMetadata(entry.name));
    await this.verify();
    return entries;
  }
  /** A name already enumerated under a verified parent needs no repeated ancestor name scan. */
  async child(parent: Located, name: string, path: string): Promise<Located> {
    if (process.platform !== 'win32') {
      await this.verify();
      const absolute = join(parent.absolute, name), stat = supportedIdentity(await lstat(absolute));
      if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile()) || stat.isFile() && stat.nlink !== 1) refuse("NOT_FOUND");
      if (stat.isDirectory()) {
        if (await realpath(absolute) !== absolute) refuse("NOT_FOUND");
        this.guards.set(absolute, stat);
      }
      await this.verify();
      return { absolute, path, stat };
    }

    await this.verify();
    const absolute = join(parent.absolute, name), stat = await verifyComponent(absolute);
    if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile()) || stat.isFile() &&
        (this.readOnly ? stat.nlink !== 1n : !await independentFile(absolute, stat))) refuse("NOT_FOUND");
    if (stat.isDirectory()) {
      if (!samePath(await realpath(absolute), absolute)) refuse("NOT_FOUND");
      this.guards.set(absolute, stat);
    }
    await this.verify();
    return { absolute, path, stat: stat.isFile() ? await pathHandleStat(absolute) : stat };
  }
  async file<T>(located: Located, action: (handle: FileHandle, stat: FileStats) => Promise<T>): Promise<T> {
    if (process.platform !== 'win32') {
      await this.verify();
      // The Darwin flag is defined by its native SDK but is not exported by Node's fs.constants.
      const flags = constants.O_RDONLY | constants.O_NONBLOCK | (process.platform === "darwin" ? 0x20000000 : constants.O_NOFOLLOW);
      const handle = await open(located.absolute, flags);
      try {
        const stat = supportedIdentity(await handle.stat());
        if (!stat.isFile() || stat.nlink !== 1 || !sameFile(stat, located.stat)) refuse("NOT_FOUND");
        const value = await action(handle, stat);
        const after = supportedIdentity(await handle.stat()), current = supportedIdentity(await lstat(located.absolute));
        if (after.nlink !== 1 || !sameFile(stat, after) || !sameFile(stat, current)) refuse("NOT_FOUND");
        await this.verify();
        return value;
      } finally { await handle.close(); }
    }

    await this.verify();
    const handle = await openRegular(located.absolute, false, true);
    return withCleanup(async () => {
      const stat = supportedIdentity(await handle.stat({ bigint: true }));
      if (!stat.isFile() || this.readOnly && stat.nlink !== 1n || !sameFile(stat, located.stat)) refuse("NOT_FOUND");
      const value = await action(handle, stat);
      const after = supportedIdentity(await handle.stat({ bigint: true })), current = await verifyRegular(located.absolute, handle);
      if (this.readOnly && (after.nlink !== 1n || current.nlink !== 1n) || !sameFile(stat, after) || !sameFile(stat, current)) refuse("NOT_FOUND");
      await this.verify();
      return value;
    }, () => handle.close());
  }
}
async function hashFile(handle: FileHandle, size: number): Promise<string> {
  const hash = createHash("sha256"), buffer = Buffer.alloc(Math.min(64 * 1024, Math.max(1, size)));
  let position = 0;
  while (position < size) {
    const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - position), position);
    if (bytesRead === 0) refuse("NOT_FOUND");
    hash.update(buffer.subarray(0, bytesRead)); position += bytesRead;
  }
  return hash.digest("hex");
}

/** Its binding getter supplies a verified workspace; an optional local preflight only removes completed publication links. */
export class WorkspaceRead {
  readonly hashLimit: number;
  private readonly cursorKey = randomBytes(32);
  private readonly roots = new Map<string, Identity>();
  private readonly beforeAccess: ((binding: Binding, folder: string) => Promise<void>) | undefined;
  private readonly readOnly: boolean;
  constructor(readonly instance: string, private readonly binding: () => Promise<Binding | undefined>, options: { hashLimit?: number; readOnly?: boolean; beforeAccess?: (binding: Binding, folder: string) => Promise<void> } = {}) {
    this.beforeAccess = options.beforeAccess;
    this.readOnly = options.readOnly ?? false;
    this.hashLimit = options.hashLimit ?? workspaceHashLimit;
    if (!Number.isSafeInteger(this.hashLimit) || this.hashLimit < 0 || this.hashLimit > workspaceHashLimit)
      throw new Error("hashLimit must be an integer between zero and the workspace hash limit.");
  }
  private envelope(binding?: Binding) {
    return { contractVersion: workspaceExtension, instance: this.instance, ...(binding ? { workspace: { ref: binding.ref } } : {}) };
  }
  private failure(error: unknown, binding?: Binding) {
    const refusal = error instanceof ReadRefusal ? error : new ReadRefusal(unsupportedDrive(error) ? "DRIVE_UNSUPPORTED" : "NOT_FOUND");
    return { ...this.envelope(binding), ok: false as const, code: refusal.code, message: messages[refusal.code], personTexts: readTexts[refusal.code], effect: "none" as const,
      ...(refusal.size !== undefined ? { size: refusal.size } : {}) };
  }
  private async prepareAccess(binding: Binding, access: ScopeAccess, folder: string) {
    if (this.beforeAccess) {
      try { await this.beforeAccess(binding, folder); }
      catch (error) { if (unsupportedDrive(error) || error instanceof ReadRefusal && error.code === 'COURSE_RENAMED') throw error; refuse('READ_UNAVAILABLE'); }
      await access.verify();
    }
  }
  private async access(binding: Binding, folder: string) {
    const prepare = async (access: ScopeAccess) => {
      await this.prepareAccess(binding, access, folder);
      return access;
    };
    if (process.platform === 'win32') nativePath(binding.path);
    if (process.platform !== 'win32') {
      if (!isAbsolute(binding.path) || resolve(binding.path) !== binding.path || await realpath(binding.path) !== binding.path) refuse("NOT_FOUND");
      const stat = supportedIdentity(await lstat(binding.path));
      if (!stat.isDirectory() || stat.isSymbolicLink()) refuse("NOT_FOUND");
      const key = JSON.stringify([binding.path, binding.ref]), previous = this.roots.get(key);
      if (previous && !sameIdentity(previous, stat)) refuse("NOT_FOUND");
      this.roots.set(key, stat);
      const access = new ScopeAccess(binding.path, stat, this.readOnly);
      await access.verify();
      return prepare(access);
    }

    if (!isAbsolute(binding.path) || resolve(binding.path) !== binding.path || !samePath(await realpath(binding.path), binding.path)) refuse("NOT_FOUND");
    const stat = supportedIdentity(await lstat(binding.path, { bigint: true }));
    if (!stat.isDirectory() || stat.isSymbolicLink()) refuse("NOT_FOUND");
    const key = JSON.stringify([binding.path, binding.ref]), previous = this.roots.get(key);
    if (previous && !sameIdentity(previous, stat)) refuse("NOT_FOUND");
    this.roots.set(key, stat);
    const access = new ScopeAccess(binding.path, stat, this.readOnly);
    await access.verify();
    return prepare(access);
  }
  /** Bounded callers inspect one immediate entry at a time, with the native read protections. */
  async folderStream(folder: string, binding: Binding): Promise<FolderStream> {
    if (!workspaceReadAdmitted(folder)) refuse('NOT_FOUND');
    const access = await this.access(binding, folder), parent = await access.locate(folder);
    if (!parent.stat.isDirectory()) refuse('NOT_A_FOLDER');
    const directory = await opendir(parent.absolute);
    let closing: Promise<void> | undefined;
    const close = () => closing ??= directory.close();
    return { close, next: async () => {
      await access.verify();
      const child = await directory.read();
      if (!child) { await close(); await access.verify(); return { done: true }; }
      const name = child.name.normalize('NFC'), path = `${folder}/${name}`;
      // macOS exposes decomposed directory names. Elsewhere refuse non-canonical aliases.
      if (!child.isDirectory() || !workspaceReadAdmitted(path) || process.platform !== 'darwin' && name !== child.name)
        return { done: false };
      try {
        const located = await access.child(parent, child.name, path);
        if (!located.stat.isDirectory()) return { done: false };
        await this.prepareAccess(binding, access, path);
        // Establish that a folder can be enumerated without reading all of its children here.
        const probe = await opendir(located.absolute);
        await probe.close();
        await access.verify();
        return { done: false, folder: { name, path, identity: `${located.stat.dev}:${located.stat.ino}` } };
      } catch (error) { if (unsupportedDrive(error)) throw error; return { done: false }; }
      finally { access.release(join(parent.absolute, child.name)); }
    } };
  }
  /** Service records remain authoritative after receipt expiry and across read-only restarts. Never inspect submitted file metadata. */
  private async importMarkings(access: ScopeAccess, binding: Binding) {
    const evidence = { markings: new Map<string, ImportMarking>(), damaged: false, older: false };
    const { markings } = evidence;
    const journal = "_system/own-work/material";
    const exists = await lstat(join(binding.path, journal)).catch(error => { if (error.code === "ENOENT") return undefined; throw error; });
    if (!exists) return evidence;
    const directory = await access.locate(journal);
    if (!directory.stat.isDirectory()) refuse("NOT_FOUND");
    const names = await access.names(directory);
    if (names.length > 1000) refuse("NOT_FOUND");
    for (const name of names.filter(name => /^[0-9a-f-]{36}\.json$/.test(name))) {
      try {
        const located = await access.child(directory, name, `${journal}/${name}`);
        const record = await access.file(located, async (handle, stat) => {
          if (stat.size > 16 * 1024) refuse("NOT_FOUND");
          return JSON.parse(await handle.readFile("utf8"));
        });
        if (isOlderSaveRecord(record)) { evidence.older = true; throw new Error('Older save record'); }
        if (isDeletedRecord(record, name.slice(0, -5))) continue;
        const parsed = materialRecordSchema.safeParse(record);
        if (!parsed.success || parsed.data.workspace !== binding.ref || name !== `${parsed.data.operationId}.json`) throw new Error('Unreadable save record');
        // Only a fully validated record may supply a marking or establish a refusal.
        if (parsed.data.plan === null) continue;
        const path = workspaceReadPath(parsed.data.plan.ref);
        if (!workspaceReadAdmitted(path) || path.split("/").at(-1) !== parsed.data.plan.name) refuse("NOT_FOUND");
        const previousType = markings.get(parsed.data.plan.ref)?.mediaType, nextType = parsed.data.plan.mediaType;
        // A reused path can still have an earlier receipt. Conflicting evidence stays opaque, regardless of enumeration order.
        const declaredType = previousType && nextType && previousType !== nextType ? "application/octet-stream" : previousType ?? nextType;
        markings.set(parsed.data.plan.ref, { scan: "unscanned", ...(declaredType ? { mediaType: declaredType } : {}) });
      } catch (error) {
        if (unsupportedDrive(error)) throw error;
        evidence.damaged = true;
      }
    }
    return evidence;
  }
  private async importEvidence(access: ScopeAccess, binding: Binding) {
    const warning = (personTexts = unreadableOperation) => ({ code: 'UNREADABLE_OPERATION' as const, message: personTexts.sv, personTexts, effect: 'none' as const });
    try {
      const { markings, damaged, older } = await this.importMarkings(access, binding);
      return { markings, warning: damaged ? warning(older ? olderStudyFolder : unreadableOperation) : undefined };
    }
    catch (error) {
      if (unsupportedDrive(error)) throw error;
      return { markings: new Map<string, ImportMarking>(), warning: warning() };
    }
  }
  private cursor(value: object) {
    // The running withheld count is private until the last page, including inside an opaque cursor.
    const nonce = randomBytes(12), cipher = createCipheriv("aes-256-gcm", this.cursorKey, nonce);
    const payload = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), payload]).toString("base64url");
  }
  private previous(cursor: string): Record<string, unknown> {
    try {
      if (!/^[A-Za-z0-9_-]+$/.test(cursor)) return refuse("BAD_CURSOR");
      const bytes = Buffer.from(cursor, "base64url");
      if (bytes.length < 29 || bytes.toString("base64url") !== cursor) return refuse("BAD_CURSOR");
      const decipher = createDecipheriv("aes-256-gcm", this.cursorKey, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8")) as Record<string, unknown>;
    } catch { return refuse("BAD_CURSOR"); }
  }
  /** A trusted adapter can pin its issued snapshot; native callers still resolve the current binding. */
  async tree(input: unknown, pageSize: (page: WorkspaceTreePage) => number = page => JSON.stringify(page).length,
    pinned?: Binding & { generation: number }) {
    let binding: Binding | undefined;
    try {
      binding = pinned ?? await this.binding();
      const parsed = workspaceTreeInput.safeParse(input);
      if (!parsed.success) refuse("INVALID_INPUT");
      const { scope = workspaceReadScope, under, depth = 1, limit = 200, cursor } = parsed.data;
      if (scope !== workspaceReadScope) return { ...this.failure(new ReadRefusal('NOT_FOUND'), binding), message: workspaceScopeRequired.sv, personTexts: workspaceScopeRequired };
      if (!binding) refuse("NOT_FOUND");
      const path = under === undefined || under === workspaceReadScope ? "" : workspaceReadPath(under);
      if (path && !workspaceReadAdmitted(path)) refuse("NOT_FOUND");
      const access = await this.access(binding, path), parent = await access.locate(path);
      if (!parent.stat.isDirectory()) refuse("NOT_A_FOLDER");
      const stamp = JSON.stringify([binding.ref, process.platform === 'win32' ? parent.stat.dev.toString() : parent.stat.dev, process.platform === 'win32' ? parent.stat.ino.toString() : parent.stat.ino, scope, under ?? null, depth, limit,
        ...(pinned ? [pinned.generation] : [])]);
      let after: Pick<Entry, "path" | "kind"> | undefined;
      let withheld = 0, courseWithheld = false;
      if (cursor) {
        const previous = this.previous(cursor);
        if (previous.stamp !== stamp || typeof previous.path !== "string" || !workspaceReadAdmitted(previous.path) || !["file", "folder"].includes(String(previous.kind)) ||
          !Number.isSafeInteger(previous.withheld) || (previous.withheld as number) < 0 ||
          previous.courseWithheld !== undefined && typeof previous.courseWithheld !== 'boolean') refuse("BAD_CURSOR");
        after = { path: previous.path as string, kind: previous.kind as Entry["kind"] };
        withheld = previous.withheld as number;
        courseWithheld = previous.courseWithheld === true;
      }
      const { markings, warning } = await this.importEvidence(access, binding);
      const entries: Entry[] = [];
      let keptCounters = { withheld, courseWithheld };
      const page = (more: boolean) => {
        const last = entries.at(-1);
        const withheldReason = !more && courseWithheld ? this.failure(new ReadRefusal('COURSE_RENAMED'), binding) : undefined;
        return { ...this.envelope(binding!), ok: true as const, ...(warning ? { warning } : {}), scope, under: under ?? null, entries,
          ...(withheldReason ? { withheldReason, personView: firstSentenceView('/withheldReason/personTexts') } : {}),
          ...(!cursor && !more && entries.length === 0 && withheld === 0 ? { emptyText: workspaceFolderEmpty } : {}),
          nextCursor: more && last ? this.cursor({ stamp, path: last.path, kind: last.kind, withheld, courseWithheld }) : null, withheld: more ? 0 : withheld };
      };
      const walk = async (directory: Located, remaining: number, cachedEntries?: Dirent[]): Promise<boolean> => {
        const children = cachedEntries ?? await access.entries(directory);
        const frequencies = new Map<string, number>();
        for (const { name } of children) frequencies.set(name.normalize("NFC"), (frequencies.get(name.normalize("NFC")) ?? 0) + 1);
        children.sort((a, b) => a.isDirectory() === b.isDirectory() ? codePointCompare(a.name.normalize("NFC"), b.name.normalize("NFC")) : a.isDirectory() ? -1 : 1);
        for (const child of children) {
          const actualName = child.name;
          const name = actualName.normalize("NFC"), childPath = directory.path ? `${directory.path}/${name}` : name;
          const kind = child.isDirectory() ? "folder" : "file";
          const before = after !== undefined && entryCompare({ path: childPath, kind }, after) <= 0;
          // Resume only through ancestors of the last returned key; earlier subtrees need no inspection.
          if (before && !(kind === "folder" && remaining > 1 && (after!.path === childPath || after!.path.startsWith(childPath + "/")))) continue;
          if (entries.length === limit) return true;
          if (!workspaceReadAdmitted(childPath) || frequencies.get(name) !== 1) { withheld++; continue; }
          if (!child.isDirectory() && !child.isFile()) { withheld++; continue; }
          try {
            const located = await access.child(directory, actualName, childPath);
            if (located.stat.isDirectory() !== child.isDirectory()) { withheld++; continue; }
            // A listed folder must support tree.list by ref, even at the depth boundary.
            if (kind === 'folder') await this.prepareAccess(binding!, access, childPath);
            const childEntries = kind === "folder" ? await access.entries(located) : undefined;
            if (!before) {
              const sha256 = kind === "file" ? await access.file(located, (handle, stat) =>
                stat.size > this.hashLimit ? Promise.resolve(null) : hashFile(handle, Number(stat.size))) : undefined;
              entries.push({ ref: workspaceReadRef(located.path), kind, name, path: located.path, revision: null, modifiedAt: process.platform === 'win32' ? modifiedAt(located.stat as BigIntStats) : located.stat.mtime.toISOString(),
                ...(kind === "file" ? { size: Number(located.stat.size), sha256: sha256!, ...(markings.has(workspaceReadRef(located.path)) ? { scan: "unscanned" as const } : {}) } : {}) });
              // Include the consumer's entry actions and continuation in the actual text budget.
              // One oversized entry still makes progress instead of returning an empty continuation.
              if (entries.length > 1 && pageSize(page(true)) > treePageBudget) {
                entries.pop();
                ({ withheld, courseWithheld } = keptCounters);
                return true;
              }
              keptCounters = { withheld, courseWithheld };
            }
            if (childEntries?.length && remaining > 1) {
              if (entries.length === limit || await walk(located, remaining - 1, childEntries)) return true;
            }
          } catch (error) {
            if (unsupportedDrive(error)) throw error;
            if (error instanceof ReadRefusal && error.code === 'COURSE_RENAMED') courseWithheld = true;
            withheld++;
          }
        }
        return false;
      };
      const more = await walk(parent, depth);
      await access.verify();
      return resolvedRead(page(more), parent.path);
    } catch (error) { return this.failure(error, binding); }
  }
  async read(input: unknown) {
    let binding: Binding | undefined;
    try {
      binding = await this.binding();
      // A range outside its schema has its own family refusal code.
      if (input && typeof input === "object" && "range" in input && !workspaceFileInput.shape.range.safeParse((input as { range: unknown }).range).success) refuse("BAD_RANGE");
      const parsed = workspaceFileInput.safeParse(input);
      if (!parsed.success) refuse("INVALID_INPUT");
      const { ref, range } = parsed.data;
      if (!binding) return { ...this.failure(new ReadRefusal("NOT_FOUND")), message: noStudyFolder.sv, personTexts: noStudyFolder };
      if (ref === workspaceReadScope) refuse("NOT_A_FILE");
      const path = workspaceReadPath(ref);
      if (!workspaceReadAdmitted(path)) refuse("NOT_FOUND");
      const access = await this.access(binding, path.split('/').slice(0, -1).join('/')), located = await access.locate(path);
      if (!located.stat.isFile()) { await access.names(located); refuse("NOT_A_FILE"); }
      const { markings, warning } = await this.importEvidence(access, binding);
      const reply = await access.file(located, async (handle, stat) => {
        if (!range && stat.size > workspaceReadLimit) refuse("TOO_LARGE", Number(stat.size));
        const offset = range?.offset ?? 0, length = range?.length ?? Number(stat.size);
        if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset > stat.size || length > Number(stat.size) - offset) refuse("BAD_RANGE");
        const bytes = Buffer.alloc(length);
        let used = 0;
        while (used < length) {
          const { bytesRead } = await handle.read(bytes, used, length - used, offset + used);
          if (!bytesRead) refuse("NOT_FOUND");
          used += bytesRead;
        }
        const sha256 = stat.size > this.hashLimit ? null : await hashFile(handle, Number(stat.size));
        const partial = range !== undefined && (offset !== 0 || length !== Number(stat.size));
        const extension = extname(path).toLowerCase();
        const marking = markings.get(ref), declaredType = marking?.mediaType;
        // Compatible text declarations remain text; opaque and inert mismatches stay attachments.
        const type = warning && !marking ? 'application/octet-stream' : importedMediaType(path, declaredType);
        let content = bytes.toString("base64"), encoding: "utf-8" | "base64" = "base64", bom: boolean | undefined;
        if (textMedia(type)) {
          try {
            content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
            bom = content.startsWith("\ufeff");
            if (bom) content = content.slice(1);
            encoding = "utf-8";
          } catch { /* Invalid UTF-8 is returned byte-for-byte as base64. */ }
        }
        return { ...this.envelope(binding), ok: true as const, ...(warning ? { warning } : {}), ref, path, revision: sha256, sha256, size: Number(stat.size),
          ...(partial ? { rangeNotice: partialFileRead, personView: firstSentenceView('/rangeNotice') } : {}),
          ...(sha256 === null ? { revisionUnavailable: { reason: 'HASH_LIMIT', limitBytes: this.hashLimit, personTexts: fileRevisionUnavailable },
            personView: firstSentenceView('/revisionUnavailable/personTexts') } : {}),
          mediaType: type, encoding, content, range: range ?? null, ...(marking ? { scan: marking.scan } : {}),
          ...(type === "application/octet-stream" || Object.hasOwn(inertSourceTypes, extension) ? { disposition: "attachment", inert: true } : {}), ...(bom !== undefined ? { bom } : {}) };
      });
      return resolvedRead(reply, located.path);
    } catch (error) { return this.failure(error, binding); }
  }
}
