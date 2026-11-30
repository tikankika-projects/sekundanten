import { appendLog, type LogDestination } from './workspace-logs.js';
import { constants, fstatSync } from 'node:fs';
import { withCleanup } from './cleanup.js';
import { supportedIdentity, samePath, openRegular, removeTemporary, replaceFile, verifyRegular, type Identity } from './platform.js';
import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, realpath, rename, rmdir, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";

const textMetadata = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  version: z.string().max(128),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().nonnegative(),
});
/** Init basis reply codes; no path, location or workspace identity is recorded. */
export const initOutcomes = [
  "ROOT_REQUIRED", "ROOT_INVALID", "INVALID_INPUT", "CONFIRMATION_TOKEN_REQUIRED", "CONFIRMATION_INVALID", "DECLINED", "CONFIRMATION_TIMEOUT", "CONFIRMATION_CANCELLED", "BUSY",
  "POINTER_MISSING", "POINTER_INVALID", "POINTER_TARGET_MISSING",
  "READ_ONLY",
  "NEEDS_CONFIRMATION", "LOCATION_REQUIRED", "LOCATION_INVALID", "LOCATION_NOT_ALLOWED_IN_BOX",
  "FOREIGN_FOLDER", "SERVICE_OVERLAP", "WORKSPACE_OVERLAP", "LAYOUT_INVALID",
  "DRIVE_UNSUPPORTED", "PARTIAL", "UNKNOWN", "NOT_INITIALISED", "MODE_MISMATCH", "WORKSPACE_ALREADY_BOUND",
  "WORKSPACE_MISMATCH", "WORKSPACE_BINDING_CHANGED", "TEMPLATE_MISSING", "COURSE_NAME_INVALID", "COURSE_FOLDER_TAKEN",
] as const;
/** Outcomes written by earlier builds; still read from existing logs, never emitted. */
const historicalOutcomes = ["new", "existing", "local-divergence", "incomplete", "conflict", "partial", "unknown"] as const;
const outcomes = [
  "prepared",
  "created", "already-initialised", "legacy-recognised", ...initOutcomes,
  "RELEASE_MISMATCH",
  "UNKNOWN_METHOD",
  "METHOD_UNAVAILABLE",
  "INTERNAL_ERROR",
  "SOURCE_MISSING",
  "SOURCE_CHANGED",
  "SOURCE_UNAVAILABLE",
  "SOURCE_INVALID",
] as const;
const eventSchema = z.strictObject({
  timestamp: z.string().datetime(),
  requestId: z.string().uuid(),
  instanceId: z.string().uuid(),
  operation: z.enum(["support_discover", "support_prepare", "method_read_sek", "content_read", "init_workspace_sek", "init_context_sek", "init_course"]),
  outcome: z.enum(outcomes),
  build: z.string().regex(/^[a-f0-9]{64}$/),
  releaseIdentity: z.string().regex(/^[a-f0-9]{64}$/),
  prepared: z.array(textMetadata).max(64),
});
export type DiagnosticEvent = z.infer<typeof eventSchema>;
const rowSchema = eventSchema.extend({ outcome: z.enum([...outcomes, ...historicalOutcomes]) });

export const diagnosticLimits = {
  maxBytes: 512 * 1024,
  maxRecords: 1000,
  maxAgeDays: 7,
} as const;

/** One startup ageing rule for the directory in use; best effort and never awaited on a reply. */
export async function pruneExpiredDiagnostics(directory: string, ownFile: string, fallback: boolean, now = Date.now()): Promise<void> {
  try {
    const parent = await lstat(directory);
    if (!parent.isDirectory() || parent.isSymbolicLink() || !samePath(await realpath(directory), directory)) return;
    const cutoff = now - diagnosticLimits.maxAgeDays * 86400_000;
    const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
    const folderName = new RegExp(`^${uuid}$`, 'i');
    const fileName = new RegExp(`^(?:delivery(?:-${uuid})?\\.jsonl|\\.pending-${uuid})$`, 'i');
    for (const name of await readdir(directory)) {
      try {
        const path = join(directory, name), entry = await lstat(path);
        if (entry.isSymbolicLink() || path === ownFile) continue;
        const folder = fallback && folderName.test(name) && entry.isDirectory();
        if (!folder && !(fileName.test(name) && entry.isFile())) continue;
        const files = folder ? await readdir(path) : [name];
        // Diagnostics are flat. Unknown names, links, nested and empty folders stay.
        if (!files.length || files.some(file => !fileName.test(file) && !(folder && file === '.write-lock-file'))) continue;
        const snapshots = await Promise.all(files.map(async file => {
          const filePath = folder ? join(path, file) : path;
          return { path: filePath, stat: await lstat(filePath) };
        }));
        if (snapshots.some(({ path, stat }) => path === ownFile ||
            !stat.isFile() || stat.isSymbolicLink() || stat.mtimeMs >= cutoff)) continue;
        // Recheck identities, ages and canonical parents immediately before removal.
        const current = await lstat(path), currentParent = await lstat(directory);
        if (current.dev !== entry.dev || current.ino !== entry.ino || current.mtimeMs !== entry.mtimeMs ||
            currentParent.dev !== parent.dev || currentParent.ino !== parent.ino ||
            !samePath(await realpath(folder ? path : directory), folder ? path : directory)) continue;
        const unchanged = await Promise.all(snapshots.map(async ({ path, stat }) => {
          const current = await lstat(path);
          return current.isFile() && !current.isSymbolicLink() && current.dev === stat.dev && current.ino === stat.ino &&
            current.mtimeMs === stat.mtimeMs && current.size === stat.size;
        }));
        if (unchanged.some(same => !same)) continue;
        for (const file of snapshots) await unlink(file.path);
        if (folder) await rmdir(path);
      } catch { /* A busy, changed or unreadable entry stays for a later start. */ }
    }
  } catch { /* Maintenance cannot affect diagnostics or method delivery. */ }
}

const folderRowBase = z.strictObject({
  timestamp: z.string().datetime(),
  requestId: z.string().uuid(),
  operation: z.enum(["support_discover", "support_prepare", "method_read_sek"]),
  releaseIdentity: z.string().regex(/^[a-f0-9]{64}$/),
  texts: z.array(textMetadata.omit({ bytes: true })).min(1).max(64),
});
const folderRowSchema = z.discriminatedUnion("operation", [
  folderRowBase.extend({ operation: z.enum(["support_discover", "support_prepare"]) }),
  folderRowBase.extend({ operation: z.literal("method_read_sek"), use: z.literal("shown") }),
]);
export type FolderLogRow = z.infer<typeof folderRowSchema>;
/** A new file is started before a row would take the current one past this size. */
export const folderLogLimit = 1024 * 1024;

/**
 * The log in her folder of which texts were delivered or shown: one row per call at `_system/logs/delivery.jsonl`,
 * with identities and hashes only. A full file is kept under a dated name, never pruned; the folder is hers.
 */
export class FolderLog {
  private pending: Promise<unknown> = Promise.resolve();

  append(root: LogDestination, row: FolderLogRow, beforeWrite?: () => Promise<void>): Promise<"recorded" | "unavailable"> {
    const work = this.pending.then(() => this.write(root, row, beforeWrite));
    this.pending = work.catch(() => undefined);
    return work;
  }

  private async write(root: LogDestination, input: FolderLogRow, beforeWrite?: () => Promise<void>): Promise<"recorded" | "unavailable"> {
    try {
      const row = folderRowSchema.parse(input);
      await beforeWrite?.();
      return await appendLog(root, 'delivery.jsonl', row, { sync: true, ...(beforeWrite ? { beforeWrite } : {}),
        archive: `delivery-${row.timestamp.replace(/[:.]/g, '-')}-${row.requestId.slice(0, 8)}.jsonl` });
    } catch { return 'unavailable'; }
  }
}

export class Diagnostics {
  readonly directory: string;
  readonly path: string;
  private pending: Promise<unknown> = Promise.resolve();

  constructor(directory: string, private readonly platform: NodeJS.Platform = process.platform,
    private readonly checkDirectory?: () => Promise<void>, private readonly canRecord?: () => Promise<boolean>) {
    this.directory = resolve(directory);
    this.path = join(this.directory, `delivery-${randomUUID()}.jsonl`);
  }

  describe() {
    return {
      location: "technical diagnostics",
      ...diagnosticLimits,
      retentionApplied: "on each successful append",
      contents: "operation and prepared-text metadata only",
    };
  }

  append(event: DiagnosticEvent): Promise<"recorded" | "unavailable"> {
    const work = this.pending.then(() => this.write(event));
    this.pending = work.catch(() => undefined);
    return work;
  }

  private async write(
    input: DiagnosticEvent,
  ): Promise<"recorded" | "unavailable"> {
    let temporary: string | undefined;
    let temporaryIdentity: Identity | undefined;
    try {
      if (this.canRecord && !await this.canRecord()) return 'unavailable';
      const event = eventSchema.parse(input);
      await this.checkDirectory?.();
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const dir = await lstat(this.directory);
      if (
        !dir.isDirectory() ||
        dir.isSymbolicLink() ||
        (this.platform !== "win32" && (dir.mode & 0o077) !== 0)
      )
        return "unavailable";
      // This UUID file belongs to one instance; pending serialises its writes.
      const path = this.path;
      let existing = "";
      try {
        const file = this.platform === 'win32' ? await openRegular(path) : await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        const read = async () => {
          const stat = await file.stat();
          if (!stat.isFile() || stat.size > diagnosticLimits.maxBytes)
            return false;
          existing = await file.readFile({ encoding: "utf8" });
          if (this.platform === 'win32') await verifyRegular(path, file);
          return true;
        };
        if (!await withCleanup(read, () => file.close())) return 'unavailable';
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      const cutoff = Date.now() - diagnosticLimits.maxAgeDays * 86400_000;
      const rows = existing
        .split("\n")
        .filter(Boolean)
        .map((line) => rowSchema.parse(JSON.parse(line)))
        .filter((row) => Date.parse(row.timestamp) >= cutoff)
        .slice(-(diagnosticLimits.maxRecords - 1));
      const lines = [...rows, event].map((row) => JSON.stringify(row) + "\n");
      let bytes = lines.reduce(
        (total, line) => total + Buffer.byteLength(line),
        0,
      );
      while (bytes > diagnosticLimits.maxBytes && lines.length > 1)
        bytes -= Buffer.byteLength(lines.shift()!);
      if (bytes > diagnosticLimits.maxBytes) return "unavailable";
      temporary = join(this.directory, `.pending-${randomUUID()}`);
      const output = await open(temporary, "wx", 0o600);
      if (this.platform === 'win32') {
        await withCleanup(async () => {
          // Capture the open file's identity before an asynchronous stat can fail and leave cleanup without it.
          temporaryIdentity = supportedIdentity(fstatSync(output.fd, { bigint: true }));
          await verifyRegular(temporary!, output);
          await output.writeFile(lines.join('')); await output.sync();
          await verifyRegular(temporary!, output);
        }, () => output.close());
        await replaceFile(temporary, path, this.platform);
      } else {
        try { await output.writeFile(lines.join("")); await output.sync(); } finally { await output.close(); }
        await rename(temporary, path);
      }
      temporary = undefined;
      return "recorded";
    } catch {
      return "unavailable";
    } finally {
      if (temporary) { if (this.platform === 'win32') await removeTemporary(temporary, temporaryIdentity, this.platform).catch(() => undefined); else await unlink(temporary).catch(() => undefined); }
    }
  }
}
