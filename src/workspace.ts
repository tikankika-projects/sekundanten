import { driveUnsupported } from './person-texts.js';
import { sameIdentity, samePath, nativePath, supportedIdentity, unsupportedDrive } from './platform.js';
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { readBounded, sha256 } from "./catalogue.js";
import { fail } from "./errors.js";
import type { DescribeReply } from "./init-workspace.js";
import { inspectStudyFolder, type SaveRecordAge } from './older-study-folder.js';

// The completion marker written last by the vendored init basis. Only its own record format is bound;
// a legacy `.sekundanten.json` is recognised by the basis read-only and never bound here.
const recordSchema = z.object({
  format: z.literal("init-workspace-basis-1"), service: z.literal("sek"),
  workspace: z.string().min(1).max(256), mode: z.enum(["local", "box"]),
  layout: z.object({
    folders: z.array(z.string().max(256)).max(256),
    files: z.array(z.object({ path: z.string().max(256), sha256: z.string() })).max(256),
    scopes: z.array(z.unknown()).max(64), components: z.array(z.unknown()).max(64),
  }),
});
type DeclaredLayout = { inbox?: string | undefined; folders: string[]; scopes: unknown[]; components: unknown[] };
type Describe = (location: string) => Promise<DescribeReply>;
export const workspaceCheckSchema = z.strictObject({
  binding: z.enum(["unbound", "bound", "bound-degraded"]),
  ref: z.string().optional(),
  root: z.enum(["same", "replaced", "missing", "unavailable"]).optional(),
  marker: z.enum(["valid", "changed", "incompatible", "missing", "unavailable"]).optional(),
  folders: z.array(z.strictObject({ path: z.string(), status: z.enum(["present", "missing", "unsupported", "unavailable"]) })).optional(),
  layout: z.enum(["current", "differs"]).optional(),
  saveRecords: z.enum(['current', 'older', 'unknown']).optional(),
  completion: z.strictObject({
    status: z.enum(["complete", "not-established", "unavailable"]),
    code: z.string().max(64).optional(), step: z.string().max(64).optional(),
  }).optional(),
  code: z.literal("DRIVE_UNSUPPORTED").optional(),
  message: z.string(),
});
export type WorkspaceCheck = z.infer<typeof workspaceCheckSchema>;

/** Discovery and writers use the same checked destination without opening or creating a store. */
export function ownWorkDestination(check: WorkspaceCheck, declaredOwn: string):
  { ok: true; folder: string } | { ok: false; code: string } {
  if (check.code === "DRIVE_UNSUPPORTED") return { ok: false, code: check.code };
  if (check.binding === "unbound") return { ok: false, code: "WORKSPACE_NOT_PROVISIONED" };
  if (check.binding !== "bound") return { ok: false, code: "WORKSPACE_BINDING_CHANGED" };
  if (check.layout !== "current") return { ok: false, code: "WORKSPACE_LAYOUT_MISMATCH" };
  // The checked layout establishes the component's role; use its recorded folder path.
  const folder = check.folders?.find(folder => folder.path === declaredOwn)?.path;
  return folder === undefined ? { ok: false, code: "WORKSPACE_LAYOUT_MISMATCH" } : { ok: true, folder };
}

type DirectoryIdentity = { path: string; dev: bigint; ino: bigint };
const absent = (error: unknown) => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");

async function directory(path: string): Promise<DirectoryIdentity> {
  if (process.platform === 'win32') nativePath(path);
  let stat;
  try { stat = await lstat(path, { bigint: true }); } catch (error) {
    if (absent(error)) fail("WORKSPACE_INVALID", "Choose an existing canonical directory.");
    throw error;
  }
  supportedIdentity(stat);
  const onDisk = await realpath(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (process.platform === 'win32' ? !samePath(onDisk, path) : onDisk.normalize('NFC') !== path.normalize('NFC')))
    fail("WORKSPACE_INVALID", "Choose an existing canonical directory without links.");
  return { path: onDisk, dev: stat.dev, ino: stat.ino };
}

/** A launch preset must name the existing directory itself, without aliases. */
export async function canonicalWorkspaceDirectory(path: string): Promise<string> {
  if (!isAbsolute(path) || resolve(path) !== path)
    fail('WORKSPACE_INVALID', 'Choose an absolute canonical existing workspace directory.');
  return (await directory(path)).path;
}
async function regularBytes(path: string) {
  const stat = await lstat(path, { bigint: true });
  supportedIdentity(stat);
  if (!stat.isFile() || stat.nlink !== 1n) fail("WORKSPACE_INVALID", "The marker is not an independent regular file.");
  return readBounded(path);
}
const sameLayout = (recorded: DeclaredLayout, declared: DeclaredLayout) => {
  const templates = declared.components.flatMap(component => {
    const value = component as { kind?: unknown; folder?: unknown } | null;
    return value?.kind === 'templates' && typeof value.folder === 'string' ? [value.folder] : [];
  });
  // Existing workspaces may omit declared template subfolders without changing their saving destinations.
  // Recorded folders still have to exist; unrecognised paths and component changes still differ.
  const additions = new Set(declared.folders.filter(path => templates.some(folder => path.startsWith(folder + '/'))));
  const folders = (layout: DeclaredLayout) => layout.folders.filter(path => !additions.has(path));
  return JSON.stringify([folders(recorded), recorded.scopes, recorded.components]) ===
    JSON.stringify([folders(declared), declared.scopes, declared.components]);
};

/**
 * Runtime check of a workspace that the init basis has completed. It binds the running instance to the
 * workspace root's device and inode once its marker exists, and reports divergence afterwards, including
 * the basis's own read-only completion judgement of the marker and reservation pair.
 * It never creates, repairs or completes structure; every operation here is a read.
 */
export class Workspace {
  private bound: (DirectoryIdentity & { ref: string; markerSha256: string; markerBytes: Buffer; layout: DeclaredLayout }) | undefined;
  private bindingGeneration = 0;
  private observedGeneration = 0;
  private pending: Promise<unknown> = Promise.resolve();
  private driveUnavailable = false;
  private saveRecords: SaveRecordAge = 'unknown';
  private constructor(readonly permitted: DirectoryIdentity | undefined, private readonly declared: DeclaredLayout,
    private readonly describe: Describe, private readonly readOptions: { readOnly?: boolean }) {}

  static async configure(root: string | undefined, declared: DeclaredLayout, describe: Describe, readOptions: { readOnly?: boolean } = {}) {
    if (root !== undefined && (!isAbsolute(root) || resolve(root) !== root))
      fail("WORKSPACE_INVALID", "The operator must select an absolute canonical existing workspace root.");
    return new Workspace(root === undefined ? undefined : await directory(root), declared, describe, readOptions);
  }

  /**
   * Bind after the basis reported a completed workspace. A confirmed current-workspace choice may
   * replace the binding; ordinary inspection keeps it. Calls run one at a time.
   */
  bind(path: string, ref: string, replace = false): Promise<void> {
    const generation = this.bindingGeneration;
    const work = this.pending.then(() => this.bindOnce(path, ref, replace, generation));
    this.pending = work.catch(() => undefined);
    return work;
  }

  private async bindOnce(path: string, ref: string, replace: boolean, generation: number) {
    if (generation !== this.bindingGeneration || this.bound && !replace) return;
    try {
      if (!isAbsolute(path) || resolve(path) !== path) return;
      const root = await directory(path);
      if (this.permitted) {
        const permitted = await directory(this.permitted.path);
        if (!sameIdentity(permitted, this.permitted)) return;
        const rel = relative(permitted.path, root.path);
        if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) return;
      }
      const described = await this.describe(root.path);
      if (described.code === "DRIVE_UNSUPPORTED") fail(described.code, driveUnsupported.sv);
      // The basis has validated the completion marker and reservation before checking installed folders.
      // Missing or unsupported ordinary folders degrade writes, but leave the completed read binding intact.
      const completed = described.ok || described.code === "PARTIAL" && described.step === "installed";
      if (!completed || described.legacy || described.workspace !== ref) return;
      const bytes = await regularBytes(join(root.path, ".sekundanten.json"));
      const record = recordSchema.parse(JSON.parse(bytes.toString("utf8")));
      if (record.workspace !== ref) return;
      if (generation !== this.bindingGeneration) return;
      const saveRecords = await inspectStudyFolder(root.path, ref, this.readOptions);
      if (generation !== this.bindingGeneration) return;
      this.bound = { ...root, ref, markerSha256: sha256(bytes), markerBytes: bytes, layout: record.layout };
      this.observedGeneration++;
      this.saveRecords = saveRecords;
      this.driveUnavailable = false;
    } catch (error) {
      if (unsupportedDrive(error)) { this.driveUnavailable = true; throw error; }
      /* An unverifiable workspace stays unbound. */
    }
  }

  /** The bound workspace root, for the service's own writes after a check reported it bound; never part of a reply. */
  get boundPath(): string | undefined { return this.bound?.path; }

  /** Capture the binding identity before a call; background logging must never follow a later choice. */
  logDestination() {
    const bound = this.bound;
    return bound && this.saveRecords !== 'older' ? { path: bound.path, ref: bound.ref, identity: { dev: bound.dev, ino: bound.ino } } : undefined;
  }

  /** Internal cache key: a verified inbox amendment also invalidates open writer stores. */
  get bindingRevision(): string | undefined { return this.bound?.markerSha256; }

  /** Read snapshots distinguish every bind, amendment and unbind, including A to B to A. */
  get readGeneration(): number { return this.observedGeneration; }

  /** Only the basis's single inbox-folder amendment may refresh a running binding.
   * Every other marker change retains the existing fail-closed divergence judgement.
   */
  refreshAmendment(): Promise<void> {
    const work = this.pending.then(async () => {
      const bound = this.bound, inbox = this.declared.inbox;
      if (!bound || !inbox || bound.layout.folders.includes(inbox)) return;
      try {
        if (!sameIdentity(await directory(bound.path), bound)) return;
        const bytes = await regularBytes(join(bound.path, ".sekundanten.json"));
        if (sha256(bytes) === bound.markerSha256) return;
        const expected = JSON.parse(bound.markerBytes.toString("utf8"));
        expected.layout.folders.push(inbox);
        const amended = JSON.parse(bytes.toString("utf8"));
        if (JSON.stringify(amended) !== JSON.stringify(expected)) return;
        // The basis inserts one entry immediately before the effective folders array's closing ].
        // Parsed equality locates the semantic change; the single insertion must preserve every other byte.
        const insertion = Buffer.from((bound.layout.folders.length ? "," : "") + JSON.stringify(inbox));
        if (bytes.length !== bound.markerBytes.length + insertion.length) return;
        let offset = 0;
        while (offset < bound.markerBytes.length && bound.markerBytes[offset] === bytes[offset]) offset++;
        if (bound.markerBytes[offset] !== 0x5d) return;
        const expectedBytes = Buffer.concat([bound.markerBytes.subarray(0, offset), insertion, bound.markerBytes.subarray(offset)]);
        if (!bytes.equals(expectedBytes)) return;
        const described = await this.describe(bound.path);
        if (described.code === "DRIVE_UNSUPPORTED") fail(described.code, driveUnsupported.sv);
        if (!described.ok || described.legacy || described.workspace !== bound.ref) return;
        // Describe must have judged these same bytes at the original root.
        if (!sameIdentity(await directory(bound.path), bound) ||
            !(await regularBytes(join(bound.path, ".sekundanten.json"))).equals(bytes)) return;
        const record = recordSchema.parse(amended);
        if (this.bound !== bound) return;
        this.bound = { ...bound, markerSha256: sha256(bytes), markerBytes: bytes, layout: record.layout };
        this.observedGeneration++;
      } catch (error) {
        if (unsupportedDrive(error)) { this.driveUnavailable = true; throw error; }
        /* Unknown amendments remain diverged; inspection never repairs them. */
      }
    });
    this.pending = work.catch(() => undefined);
    return work;
  }

  /** Reads need the original root and completion marker, without a full layout or descendant scan per page. */
  async readBinding(): Promise<{ path: string; ref: string } | undefined> {
    await this.refreshAmendment();
    if (this.driveUnavailable) fail("DRIVE_UNSUPPORTED", driveUnsupported.sv);
    const bound = this.bound;
    if (!bound) return undefined;
    try {
      const root = await directory(bound.path);
      if (!sameIdentity(root, bound)) return undefined;
      if (sha256(await regularBytes(join(bound.path, ".sekundanten.json"))) !== bound.markerSha256) return undefined;
      return { path: bound.path, ref: bound.ref };
    } catch (error) { if (unsupportedDrive(error)) throw error; return undefined; }
  }

  /** An instance with no valid current pointer exposes no stale workspace. */
  unbind(): void { this.bindingGeneration++; this.observedGeneration++; this.bound = undefined; }

  /** A pointer reader retains its unsupported-drive judgement until its next read. */
  setDriveUnsupported(value: boolean): void { this.driveUnavailable = value; }

  async check(): Promise<WorkspaceCheck> {
    try { await this.refreshAmendment(); } catch (error) { if (!unsupportedDrive(error)) throw error; }
    if (this.driveUnavailable)
      return { binding: "unbound", code: "DRIVE_UNSUPPORTED", message: driveUnsupported.sv };
    const bound = this.bound;
    if (!bound) return { binding: "unbound", message: "No completed workspace is connected. Connect or create your study folder first." };
    const result: WorkspaceCheck = { binding: "bound-degraded", ref: bound.ref,
      layout: sameLayout(bound.layout, this.declared) ? "current" : "differs", message: "" };
    try {
      const stat = await lstat(bound.path, { bigint: true });
      supportedIdentity(stat);
      result.root = stat.isDirectory() && !stat.isSymbolicLink() && sameIdentity(stat, bound) &&
        (process.platform === 'win32' ? samePath(await realpath(bound.path), bound.path) : await realpath(bound.path) === bound.path) ? "same" : "replaced";
    } catch (error) {
      if (unsupportedDrive(error)) return { ...result, code: "DRIVE_UNSUPPORTED", root: "unavailable", message: driveUnsupported.sv };
      result.root = absent(error) ? "missing" : "unavailable"; }
    if (result.root !== "same") {
      result.message = "The bound workspace root has moved, been replaced or cannot be read; nothing was created or repaired.";
      return result;
    }
    try {
      const bytes = await regularBytes(join(bound.path, ".sekundanten.json"));
      const record = recordSchema.safeParse(JSON.parse(bytes.toString("utf8")));
      result.marker = !record.success ? "incompatible" : sha256(bytes) === bound.markerSha256 ? "valid" : "changed";
    } catch (error) {
      if (unsupportedDrive(error)) return { ...result, code: "DRIVE_UNSUPPORTED", message: driveUnsupported.sv };
      result.marker = absent(error) ? "missing" : error instanceof SyntaxError ? "incompatible" : "unavailable";
    }
    result.folders = await Promise.all(bound.layout.folders.map(async folder => {
      try {
        const stat = await lstat(join(bound.path, folder));
        supportedIdentity(stat);
        return { path: folder, status: stat.isDirectory() && !stat.isSymbolicLink() ? "present" as const : "unsupported" as const };
      } catch (error) { if (unsupportedDrive(error)) result.code = "DRIVE_UNSUPPORTED"; return { path: folder, status: absent(error) ? "missing" as const : "unavailable" as const }; }
    }));
    if (result.code === "DRIVE_UNSUPPORTED") return { ...result, message: driveUnsupported.sv };
    try {
      const described = await this.describe(bound.path);
      if (described.code === "DRIVE_UNSUPPORTED") return { ...result, code: described.code, message: driveUnsupported.sv };
      result.completion = described.ok && !described.legacy && described.workspace === bound.ref ? { status: "complete" }
        : { status: "not-established", ...(described.code ? { code: described.code } : {}), ...(described.step ? { step: described.step } : {}) };
    } catch (error) {
      if (unsupportedDrive(error)) return { ...result, code: "DRIVE_UNSUPPORTED", message: driveUnsupported.sv };
      result.completion = { status: "unavailable" };
    }
    const intact = result.marker === "valid" && result.folders.every(folder => folder.status === "present") &&
      result.completion.status === "complete";
    result.binding = intact ? "bound" : "bound-degraded";
    if (intact) {
      result.saveRecords = await inspectStudyFolder(bound.path, bound.ref, this.readOptions);
      if (this.bound === bound) this.saveRecords = result.saveRecords;
    }
    result.message = intact
      ? "The bound workspace keeps its marker and recorded folders; their contents are the learner's own."
      : "The bound workspace has diverged from what init recorded; nothing was created, repaired or completed.";
    return result;
  }
}
