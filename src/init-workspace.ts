import { publishedUsageEdit } from './usage-observation.js';
import { withHostConfirmationFallback } from './confirmation.js';
import { methodManifest, methodMetadataVersion } from './ps-metadata.js';
import { publishGuardedFile } from './publication.js';
import { confirmedRegisterWrite } from './register-observation.js';
import { actionDeclarationSchema } from './tool-inputs.js';
import { loadCourseLayout } from './course-layout.js';
import { coursePath } from './course-location.js';
import { OwnWorkError } from './own-work-document.js';
import { needsConfirmation, driveUnsupported, stateDirectoryAppData, stateDirectorySettingsInvalid, setupDeclinedTexts, incompleteWorkspaceSetup, workspaceResumeQuestion, personLanguage, refusalTexts } from './person-texts.js';
import { constants } from 'node:fs';
import { readBounded } from './catalogue.js';
import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, open, opendir, readFile, readdir, realpath } from 'node:fs/promises';
import { nativePath, openRegular, sameIdentity, supportedIdentity, supportedLocation, unsupportedDrive, verifyRegular, withinPath } from './platform.js';
import { osMetadata } from './os-metadata.js';
import { basisPlatform } from './basis-platform.js';
import { homedir } from "node:os";
import { win32, basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { fail, failTexts } from "./errors.js";
import { workspaceContractVersion, workspaceExtension } from "./workspace-contract.js";
import { inspectStudyFolder } from './older-study-folder.js';
import { olderStudyFolder, olderStudyFolderProposal } from './person-texts.js';
import { addPracticeCourse, practiceCourseSchema } from './practice-course.js';
import { missingRecordedFolder, missingRecordedFolderAt, studyFolderLocationInvalid, repointQuestion, repointConfirmed } from './notes-texts.js';

/** The init basis's common minimal reply, with the running SEK extension. */
export const initReplySchema = z.object({
  practiceCourse: practiceCourseSchema.optional(),
  metadataWarning: z.literal('METHOD_MANIFEST_UNAVAILABLE').optional(),
  personTexts: z.object({ sv: z.string(), en: z.string() }).optional(),
  loggingNotice: z.object({ sv: z.string(), en: z.string() }).optional(),
  instructions: z.string().optional(),
  ok: z.boolean(), service: z.string(), version: z.string(), extension: z.string(), contractVersion: z.string(),
  instance: z.string().optional(),
  mode: z.enum(["local", "box"]).nullable(),
  recordedMode: z.enum(["local", "box"]).nullable().optional(),
  workspace: z.object({ ref: z.string().nullable(), path: z.string().optional() }),
  missingParts: z.array(z.object({ kind: z.enum(["folder", "template"]), path: z.string() })).optional(),
  created: z.array(z.string()), alreadyInitialised: z.boolean(), legacy: z.boolean(),
  scopes: z.array(z.object({ ref: z.string(), kind: z.string(),
    operations: z.array(actionDeclarationSchema).optional() })),
  allowedRoot: z.string().nullable().optional(),
  proposal: z.object({ root: z.string().optional(), path: z.string().optional() }).optional(),
  rootChosen: z.boolean().optional(),
  pointer: z.enum(["written", "kept", "not-written"]).optional(),
  confirmedBy: z.enum(["host", "token"]).optional(),
  confirmation: z.object({ token: z.string() }).optional(),
  effect: z.enum(["none", "unknown"]).optional(),
  personLanguage: z.string().nullable().optional(), language: z.string().optional(),
  code: z.string().optional(), step: z.string().optional(), message: z.string().optional(),
});
export type InitReply = z.infer<typeof initReplySchema>;
export const upgradeReplySchema = z.strictObject({
  metadataWarning: z.literal('METHOD_MANIFEST_UNAVAILABLE').optional(),
  personTexts: z.object({ sv: z.string(), en: z.string() }).optional(),
  loggingNotice: z.object({ sv: z.string(), en: z.string() }).optional(),
  ok: z.boolean(), service: z.literal("sek"), version: z.string(), extension: z.string(), contractVersion: z.string(),
  instance: z.string(), upgrade: z.strictObject({ folder: z.literal("Osorterat") }),
  workspace: z.strictObject({ ref: z.string().nullable() }).optional(),
  alreadyUpgraded: z.boolean(), created: z.array(z.literal("Osorterat")), code: z.string().optional(),
  message: z.string().optional(), language: z.string().optional(),
  reason: z.string().optional(), step: z.string().optional(), effect: z.enum(["none", "unknown"]).optional(),
  confirmedBy: z.enum(["host", "token"]).optional(), confirmation: z.strictObject({ token: z.string() }).optional(),
});
export interface InitRequest { location?: string; root?: string; confirm?: boolean | string }
/** Supplied by the service only when the connected host declares elicitation support. */
export type AskHost = (question: { path: string; selectedText?: string; purpose?: "root" | "remember" | "resume" }) => Promise<"accept" | "decline" | "cancel">;
export interface InitOptions {
  mode?: "local" | "box";
  boxRoot?: string;
  stateDir?: string;
  askHost?: AskHost;
}
/** The fields of the basis's read-only completion judgement used by the service. */
export interface DescribeReply {
  ok: boolean; workspace: string | null; legacy: boolean; code?: string; step?: string; message?: string;
  scopes: { ref: string; kind: string }[]; components: unknown[]; effect?: "none";
  mode?: "local" | "box" | null;
  recordedMode?: "local" | "box" | null;
}
type NativePointerReply = { ok: true; relative: string } | { ok: false; code: "POINTER_MISSING" | "POINTER_INVALID" | "POINTER_TARGET_MISSING" | "DRIVE_UNSUPPORTED"; message?: string };
/** Absolute locations stay inside this host API and are never added to describe or read replies. */
export type PointerReply = (NativePointerReply & { ok: false }) | { ok: true; relative: string; location: string; allowedRoot: string };
const declarationSchema = z.strictObject({
  service: z.literal("sek"), marker: z.literal(".sekundanten.json"),
  layout: z.object({ inbox: z.string().optional(), folders: z.array(z.string()), files: z.array(z.object({ path: z.string(), source: z.string() }).passthrough()),
    scopes: z.array(z.unknown()), components: z.array(z.unknown()) }),
  legacy: z.array(z.unknown()),
});
interface Basis {
  isOsNoise(name: string): boolean;
  entryKey(path: string): string;
  upgradeWorkspace(config: object, request: object): Promise<{ ok: boolean; code?: string; reason?: string; step?: string; effect?: "none" | "unknown"; alreadyUpgraded: boolean; created: string[] }>;
  initWorkspace(config: object, request: object, host?: { askHost: AskHost }): Promise<InitReply>;
  describeWorkspace(config: object, request: object): Promise<DescribeReply>;
  validateConfig(config: object): void;
  directory(path: string): Promise<{ path: string; dev: bigint; ino: bigint }>;
  still(guards: { path: string; dev: bigint; ino: bigint }[]): Promise<void>;
  regular(path: string): Promise<Buffer>;
  /** null when the name is absent; never follows a link. */
  stat(path: string): Promise<object | null>;
  exclusive(path: string, bytes: Buffer): Promise<void>;
  syncDirectory(path: string): Promise<void>;
  readRecord(path: string): Promise<unknown>;
  validRecord(record: unknown, config: object, complete: boolean): { workspace: string; mode: string; layout: { folders: string[]; files: { path: string }[]; components: unknown[] } };
  readPointer(stateDir: string, allowedRoot: string, marker: string, textConfig?: object): Promise<NativePointerReply>;
}

/** A test harness may supply this variable so all remembered roots and pointers stay in its fixture. */
export const stateDirectoryVariable = "SEKUNDANTEN_STATE_DIR";
export function stateDirectory(value = process.env[stateDirectoryVariable], platform: NodeJS.Platform = process.platform,
  environment: NodeJS.ProcessEnv = process.env, home = homedir()) {
  if (platform !== 'win32') {
    const base = environment.XDG_CONFIG_HOME || join(home, '.config');
    if (!value && !isAbsolute(base)) fail('STATE_LOCATION_INVALID', 'XDG_CONFIG_HOME måste vara en absolut sökväg.\nXDG_CONFIG_HOME must be an absolute path.');
    return resolve(value || join(base, 'sekundanten'));
  }
  const absoluteFolder = (folder: string | undefined): folder is string =>
    folder !== undefined && /^[a-z]:[\\/]/i.test(folder) && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(folder);
  const selected = value || (absoluteFolder(environment.USERPROFILE)
    ? win32.join(environment.USERPROFILE, '.local', 'state', 'sekundanten') : undefined);
  if (!absoluteFolder(selected)) stateRefusal('STATE_LOCATION_INVALID');
  const directory = win32.resolve(selected);
  nativePath(directory, platform);
  return directory;
}
function stateRefusal(code: string): never {
  const texts = code === 'STATE_UNDER_APPDATA' ? stateDirectoryAppData : stateDirectorySettingsInvalid;
  failTexts(code, texts);
}
/** Resolve absent state folders from the nearest existing ancestor without creating anything. */
async function canonicalStateLocation(location: string) {
  const paths = /^[a-z]:[\\/]/i.test(location) ? win32 : { dirname, resolve };
  const tail: string[] = [];
  for (let current = location; ; current = paths.dirname(current)) {
    try { return paths.resolve(await realpath(current), ...tail); }
    catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '') || paths.dirname(current) === current) throw error;
      tail.unshift(current.slice(paths.dirname(current).length).replace(/^[\\/]/, ''));
    }
  }
}
/** Canonical Windows placement shared by state folders and credentials; never creates a path. */
export async function validateWindowsLocationOutsideAppData(directory: string, environment: NodeJS.ProcessEnv = process.env, home = homedir()) {
  const absolute = (path: string) => {
    const paths = /^[a-z]:[\\/]/i.test(path) ? win32 : { isAbsolute };
    if (!paths.isAbsolute(path) || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(path)) stateRefusal('STATE_LOCATION_INVALID');
  };
  absolute(directory); absolute(home);
  const profile = await realpath(home);
  const location = await canonicalStateLocation(directory);
  for (const supplied of new Set([home, ...(environment.USERPROFILE === undefined ? [] : [environment.USERPROFILE])])) {
    absolute(supplied);
    const canonicalProfile = await realpath(supplied);
    if (!supportedIdentity(await lstat(canonicalProfile, { bigint: true })).isDirectory()) stateRefusal('STATE_LOCATION_INVALID');
    const paths = /^[a-z]:[\\/]/i.test(canonicalProfile) ? win32 : { join };
    const appData = await canonicalStateLocation(paths.join(canonicalProfile, 'AppData'));
    if (withinPath(appData, location, 'win32')) stateRefusal('STATE_UNDER_APPDATA');
  }
  for (const name of ['LOCALAPPDATA', 'APPDATA']) {
    const supplied = environment[name];
    if (supplied === undefined) continue;
    absolute(supplied);
    const canonical = await realpath(supplied);
    if (!supportedIdentity(await lstat(canonical, { bigint: true })).isDirectory()) stateRefusal('STATE_LOCATION_INVALID');
    if (withinPath(canonical, location, 'win32')) stateRefusal('STATE_UNDER_APPDATA');
  }
  return { location, profile };
}
/** Protect configured state roots and aliases before asking the basis to inspect the pointer. */
export async function validateStateDirectory(directory: string, platform: NodeJS.Platform = process.platform,
  reader?: Basis['readPointer'], environment: NodeJS.ProcessEnv = process.env, home = homedir()) {
  if (platform !== 'win32') return;
  try { await validateWindowsLocationOutsideAppData(directory, environment, home); }
  catch (error) {
    if (unsupportedDrive(error) || (error as { code?: string }).code === 'STATE_UNDER_APPDATA') throw error;
    stateRefusal('STATE_LOCATION_INVALID');
  }
  const read = reader ?? basisPlatform().readPointer;
  const checked = await read(directory, directory, '.sekundanten.json');
  if (!checked.ok && !['POINTER_MISSING', 'POINTER_INVALID', 'POINTER_TARGET_MISSING'].includes(checked.code)) {
    if (checked.code === 'DRIVE_UNSUPPORTED') fail(checked.code, driveUnsupported.sv);
    else stateRefusal(checked.code === 'LOCATION_INVALID' ? 'STATE_LOCATION_INVALID' : checked.code);
  }
}

/** Layout and legacy forms remain service-owned data in workspace-layout.json. */
export async function initConfig(packageRoot: string, allowedRoot: string | undefined, version: string, options: InitOptions = {}) {
  if (process.platform === 'win32') for (const root of [allowedRoot, options.boxRoot]) if (root !== undefined) nativePath(root);
  const declaration = declarationSchema.parse(JSON.parse(await readFile(join(packageRoot, "workspace-layout.json"), "utf8")));
  const markers = z.array(z.strictObject({ service: z.string(), path: z.string() }))
    .parse(JSON.parse(await readFile(join(packageRoot, "vendor/init-basis/examples/markers.json"), "utf8")));
  const files = declaration.layout.files.map(file => {
    const source = resolve(packageRoot, file.source), path = relative(packageRoot, source);
    if (!path || path === ".." || path.startsWith(".." + sep) || isAbsolute(path))
      fail("LAYOUT_INVALID", "An installed source must be inside the service package.");
    return { ...file, source };
  });
  const common = basisPlatform().COMMON_PERSON_TEXTS;
  return { service: declaration.service, version, extension: workspaceExtension, language: "sv", personLanguage: null as string | null,
    personTexts: { codes: { ...common.codes, NEEDS_CONFIRMATION: needsConfirmation, DECLINED: setupDeclinedTexts.workspace,
      LOCATION_INVALID: studyFolderLocationInvalid } as Record<string, { sv: string; en: string }>,
      contextCodes: { ...common.contextCodes, DECLINED: setupDeclinedTexts.context } as Record<string, { sv: string; en: string }>, initDetails: common.initDetails,
      questions: { ...common.questions, resume: workspaceResumeQuestion } },
    questionText: { sv: 'Skapa de dokument som saknas i Min riktning?', en: 'Create the missing documents in My direction?' },
    mode: options.mode ?? "local",
    ...(allowedRoot === undefined ? {} : { allowedRoot }),
    ...(options.boxRoot === undefined ? {} : { boxRoot: options.boxRoot }),
    stateDir: stateDirectory(options.stateDir), rootName: "Sekundanten",
    marker: declaration.marker, markers, layout: { ...declaration.layout, files }, legacy: declaration.legacy };
}
export type InitConfig = Awaited<ReturnType<typeof initConfig>>;

/** One in-process basis and a stable writer configuration serve the whole MCP session. */
export class WorkspaceInit {
  private pending: Promise<unknown> = Promise.resolve();
  private readonly upgradeTokens = new Map<string, string>();
  private readonly inspectionConfig: InitConfig;
  private readonly writerConfig: InitConfig;
  private get hasBoxRoot(): boolean { return this.config.mode === 'box' && this.config.boxRoot !== undefined; }
  /** Classification comes from the package's installation declaration, never file contents. */
  isMethodTemplate(path: string): boolean {
    return this.config.layout.files.some(file => file.path === path &&
      relative(this.packageRoot, file.source).split(sep)[0] === 'methodology');
  }
  /** Read-only installation evidence, also available when box course creation is absent. */
  async isInstalledMethod(binding: { path: string; ref: string }, path: string): Promise<boolean> {
    if (this.isMethodTemplate(path)) return true;
    const segments = path.split('/'), folder = segments.slice(0, 2).join('/'), local = segments.slice(2).join('/');
    if (!coursePath(folder)) return false;
    const layout = await loadCourseLayout(this.packageRoot);
    if (!layout.copies.some(copy => this.isMethodTemplate(copy.template) &&
      (copy.path === local || copy.path.replace(/^method\//, 'metod/') === local))) return false;
    try {
      const b = this.basis, guards = [await b.directory(binding.path), await b.directory(join(binding.path, folder))];
      const record = z.object({ format: z.literal('sek-course-1'), workspace: z.string() })
        .parse(await b.readRecord(join(binding.path, folder, layout.record)));
      await b.still(guards);
      if (record.workspace !== binding.ref) throw new OwnWorkError('TARGET_UNAVAILABLE');
      return true;
    } catch (error) {
      if (unsupportedDrive(error)) throw error;
      // This declared course-method location cannot be treated as an ordinary
      // file merely because its installation record is missing or unreadable.
      throw new OwnWorkError('TARGET_UNAVAILABLE');
    }
  }
  /** The explicit host choice also binds the basis's confirmation tokens. */
  setPersonLanguage(language: string | null) {
    this.config.personLanguage = language;
    this.writerConfig.personLanguage = language;
  }
  private constructor(private readonly basis: Basis, readonly config: InitConfig, private readonly askHost: AskHost | undefined,
    private readonly packageRoot: string) {
    this.inspectionConfig = config;
    // Confirmation tokens belong to this stable object, even when the remembered root changes.
    this.writerConfig = { ...config };
  }

  static async configure(packageRoot: string, allowedRoot: string | undefined, version: string, options: InitOptions = {}) {
    const basis = await import(pathToFileURL(join(packageRoot, "vendor/init-basis/basis.mjs")).href) as Basis;
    const config = await initConfig(packageRoot, allowedRoot, version, options);
    const instance = new WorkspaceInit(basis, config, options.askHost, packageRoot);
    if (!instance.hasBoxRoot)
      await validateStateDirectory(config.stateDir, process.platform, basis.readPointer);
    try { basis.validateConfig(config); }
    catch { fail("LAYOUT_INVALID", "The workspace layout or host configuration is invalid."); }
    return instance;
  }

  /** Calls within one instance run one at a time; the basis reservation separates processes. */
  run(request: InitRequest = {}, host?: { askHost?: AskHost }): Promise<InitReply> {
    if (this.config.mode === "box") return this.boxRefusal();
    const askHost = host?.askHost ?? this.askHost;
    let effect: "none" | "unknown" = "none";
    const reply = this.pending.then(async () => {
      await validateStateDirectory(this.config.stateDir, process.platform, this.basis.readPointer);
      const missing = await this.missingRecordedWorkspace();
      // Exclude Unicode equivalents and macOS case aliases of the missing path.
      const missingPathKey = (path: string) => {
        const normal = path.normalize('NFC');
        return process.platform === 'darwin' ? normal.toLowerCase() : normal;
      };
      const missingPath = this.missingChoice && missingPathKey(this.missingChoice.missing);
      if (missing && (request.location !== undefined || request.root !== undefined)) {
        const selected = await this.diskLocation(request.location ?? request.root!);
        const exists = await lstat(selected).then(() => true, error => {
          if (error.code === 'ENOENT') return false;
          throw error;
        });
        // Only completed workspaces use pointer-only recovery. Empty folders and
        // eligible interrupted installations need the ordinary installer's checks.
        const completed = request.root === undefined && exists ? await this.describe(selected) : undefined;
        // New setup must never recreate the missing target or any absent ancestor.
        if (withinPath(missingPath!, missingPathKey(selected)) || completed?.ok && !completed.legacy && completed.workspace) {
          const result = await this.repoint(request, askHost);
          this.repointReplies.add(result);
          return result;
        }
      }
      const allowedRoot = await this.allowedRoot();
      if (allowedRoot === undefined) delete this.writerConfig.allowedRoot;
      else this.writerConfig.allowedRoot = allowedRoot;
      let location = request.location === undefined ? undefined : await this.diskLocation(request.location);
      if (missing && location === undefined && request.root === undefined && allowedRoot !== undefined) {
        const name = this.config.rootName;
        for (let number = 1; number <= 100; number++) {
          const candidate = join(allowedRoot, number === 1 ? name : `${name} ${number}`);
          if (withinPath(missingPath!, missingPathKey(candidate))) continue;
          const exists = await lstat(candidate).then(() => true, error => {
            if (error.code === 'ENOENT') return false;
            throw error;
          });
          if (!exists) { location = candidate; break; }
        }
        if (location === undefined) {
          const result = await this.repoint(request, askHost);
          this.repointReplies.add(result);
          return result;
        }
      }
      const olderRefusal = (): InitReply => ({ ok: false, service: this.config.service, version: this.config.version,
        extension: workspaceExtension, contractVersion: workspaceContractVersion, mode: this.config.mode,
        workspace: { ref: null }, created: [], alreadyInitialised: false, legacy: false, scopes: [],
        code: 'UNREADABLE_OPERATION', effect: 'none', personTexts: olderStudyFolder,
        message: olderStudyFolder[personLanguage(this.config.personLanguage)] });
      const recordAge = async (path: string) => {
        try {
          // Read-only completion inspection is independent of the current writer's permitted parent.
          const judged = await this.basis.describeWorkspace({ ...this.inspectionConfig, allowedRoot: dirname(path) }, { location: path });
          return judged.ok && !judged.legacy && judged.workspace ? await inspectStudyFolder(path, judged.workspace) : 'unknown';
        } catch { return 'unknown'; } // The basis still owns every ordinary path refusal.
      };
      if (location && await recordAge(location) === 'older') return olderRefusal();
      let proposedFromOlder = false;
      if (location === undefined && request.root === undefined) {
        const pointer = await this.readPointer();
        if (pointer.ok && await recordAge(pointer.location) === 'older') {
          proposedFromOlder = true;
          for (let number = 2; number <= 100; number++) {
            const candidate = join(dirname(pointer.location), `${basename(pointer.location)} ${number}`);
            const exists = await lstat(candidate).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
            if (!exists) { location = candidate; break; }
          }
          if (location === undefined) return olderRefusal();
        }
      }
      const result = await withHostConfirmationFallback(host => this.basis.initWorkspace(this.writerConfig,
        location === undefined ? request : { ...request, location }, host ? { askHost: host } : undefined), askHost, request.confirm);
      if (result.ok && result.pointer === 'written') {
        this.missingChoice = undefined;
        this.repointTokens.clear();
      }
      for (const file of this.config.layout.files)
        if (result.created?.includes(file.path)) publishedUsageEdit('added', 'template');
      if (request.confirm === false && (result.ok || ['DECLINED', 'NEEDS_CONFIRMATION', 'ROOT_REQUIRED', 'LOCATION_REQUIRED'].includes(result.code ?? ''))) {
        const declined = { ...result, ok: false, code: 'DECLINED', effect: 'none' as const, message: result.language === 'en' ? setupDeclinedTexts.workspace.en : setupDeclinedTexts.workspace.sv, personTexts: setupDeclinedTexts.workspace };
        delete declined.confirmation;
        return declined;
      }
      if (result.code && ['STATE_UNDER_APPDATA', 'STATE_LOCATION_INVALID'].includes(result.code)) stateRefusal(result.code);
      if (result.code === "DRIVE_UNSUPPORTED") return { ...result, message: driveUnsupported.sv, language: 'sv' };
      const restoreRecord = result.ok && result.alreadyInitialised && !result.legacy && result.workspace.path && await this.manifestAbsent(result.workspace.path)
        ? await this.inspectionRecord(result.workspace.path) : undefined;
      const restoreManifest = restoreRecord !== undefined;
      if (result.created?.length || result.pointer === "written" || restoreManifest) effect = "unknown";
      const metadata = result.ok && (result.created?.length > 0 || restoreManifest) && !result.legacy && result.workspace.path
        ? await this.installManifest(result.workspace.path, restoreRecord?.layout.files) : undefined;
      if (metadata === 'written') result.created.push('_system/ps-manifest.json');
      const missingParts = result.ok && !result.legacy && result.workspace.path
        ? (await this.inspectLayout(result.workspace.path)).filter(part => part.status === "missing").map(({ kind, path }) => ({ kind, path })) : [];
      const practiceCourse = await addPracticeCourse(this.packageRoot, this.writerConfig, result);
      const notice = practiceCourse?.personTexts;
      const setupTexts = notice ? {
        sv: [result.personTexts?.sv, notice.sv].filter(Boolean).join(' '),
        en: [result.personTexts?.en, notice.en].filter(Boolean).join(' '),
      } : undefined;
      const confirmationTexts = proposedFromOlder ? olderStudyFolderProposal(result.personTexts ?? needsConfirmation) : result.personTexts ?? needsConfirmation;
      const partialTexts = result.confirmation?.token ? workspaceResumeQuestion : incompleteWorkspaceSetup;
      return { ...result, extension: workspaceExtension,
        ...(practiceCourse ? { practiceCourse } : {}),
        ...(setupTexts ? { personTexts: setupTexts, message: setupTexts[personLanguage(this.config.personLanguage)] } : {}),
        ...(metadata === 'unavailable' ? { metadataWarning: 'METHOD_MANIFEST_UNAVAILABLE' as const } : {}),
        ...(result.code === 'PARTIAL' ? { personTexts: partialTexts,
          message: partialTexts[personLanguage(this.config.personLanguage)] } : {}),
        // The basis selects a single message; attach our pair only when its
        // generic code text was selected, preserving specific platform details.
        ...(result.code === 'LOCATION_INVALID' && result.message === studyFolderLocationInvalid[personLanguage(result.language)]
          ? { personTexts: studyFolderLocationInvalid } : {}),
        ...(result.code === 'NEEDS_CONFIRMATION' && location !== undefined && result.proposal === undefined
          ? { proposal: { path: location } } : {}),
        ...(result.code === 'DECLINED' ? { personTexts: setupDeclinedTexts.workspace } : {}),
        ...(result.code === "NEEDS_CONFIRMATION" ? { personTexts: confirmationTexts,
          ...(proposedFromOlder ? { message: confirmationTexts[personLanguage(this.config.personLanguage)] } : {}) } : {}), ...(missingParts.length ? { missingParts,
        message: `Delar saknas i din anslutna mapp: ${missingParts.map(part => part.path).join(", ")}.`, language: 'sv' } : {}) };
    }).catch(error => {
      if (!unsupportedDrive(error)) throw error;
      return this.driveRefusal(effect);
    });
    this.pending = reply.catch(() => undefined);
    return reply;
  }

  /** Only the current, checked binding reaches this adapter. Never selects a root or writes a pointer. */
  upgrade(location: string, request: { confirm?: boolean | string | undefined }, askHost?: () => Promise<"accept" | "decline" | "cancel">) {
    let writing = false;
    const work = this.pending.then(() => withHostConfirmationFallback(async (askHost) => {
      const refusal = (code: string) => ({ ok: false, code, effect: "none" as const, alreadyUpgraded: false, created: [] as string[],
        ...(code === 'DECLINED' ? { message: setupDeclinedTexts.upgrade.sv, personTexts: setupDeclinedTexts.upgrade } : {}) });
      if (this.config.mode === "box") return refusal("READ_ONLY");
      if (request.confirm === true) return refusal("CONFIRMATION_TOKEN_REQUIRED");
      const allowedRoot = await this.allowedRoot();
      if (allowedRoot === undefined) return refusal("NOT_INITIALISED");
      const described = await this.describe(location);
      if (!described.ok || described.legacy) return refusal(described.code ?? "NOT_INITIALISED");
      const rootIdentity = supportedIdentity(await lstat(location, { bigint: true }));
      const marker = await readBounded(join(location, this.config.marker));
      const record = this.basis.validRecord(JSON.parse(marker.toString('utf8')), this.config, true);
      const inbox = this.config.layout.inbox!;
      const recorded = record.layout.folders.some(folder => this.basis.entryKey(folder) === this.basis.entryKey(inbox));
      const key = JSON.stringify([location, allowedRoot, this.config, createHash('sha256').update(marker).digest('hex')]);
      if (typeof request.confirm === "string") {
        const expected = this.upgradeTokens.get(request.confirm);
        this.upgradeTokens.delete(request.confirm);
        if (expected !== key) return refusal("CONFIRMATION_INVALID");
      }
      if (recorded) return { ok: true, alreadyUpgraded: true, created: [] as string[] };
      let incomplete = false;
      try {
        const entry = await lstat(join(location, inbox));
        if (!entry.isDirectory() || entry.isSymbolicLink())
          return { ...refusal("PARTIAL"), reason: "inbox-invalid" };
        const entries = await readdir(join(location, inbox), { withFileTypes: true });
        if (entries.some(entry => !this.basis.isOsNoise(entry.name) || !entry.isFile()))
          return { ...refusal("PARTIAL"), reason: "inbox-invalid" };
        incomplete = true;
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      let confirmedBy: "host" | "token";
      if (typeof request.confirm === "string") {
        confirmedBy = "token";
      } else if (askHost) {
        if (request.confirm === false) return refusal("DECLINED");
        if (await askHost() !== "accept") return refusal("DECLINED");
        confirmedBy = "host";
      } else {
        if (request.confirm === false) return refusal("DECLINED");
        const token = randomBytes(16).toString('base64url');
        // Bound session memory while keeping each issued token single-use.
        if (this.upgradeTokens.size >= 64) this.upgradeTokens.delete(this.upgradeTokens.keys().next().value!);
        this.upgradeTokens.set(token, key);
        return { ...refusal(incomplete ? "PARTIAL" : "NEEDS_CONFIRMATION"),
          ...(incomplete ? { reason: "inbox-upgrade-incomplete" } : {}), confirmation: { token } };
      }
      // The question can outlive the original inspection. Recheck the exact root and record before the writer.
      await this.basis.directory(location);
      const unchanged = marker.equals(await readBounded(join(location, this.config.marker)));
      if (!unchanged || !sameIdentity(rootIdentity, supportedIdentity(await lstat(location, { bigint: true }))))
        return refusal("WORKSPACE_BINDING_CHANGED");
      writing = true;
      const result = await this.basis.upgradeWorkspace({ ...this.config, allowedRoot }, { location });
      const metadata = result.ok ? await this.installManifest(location) : undefined;
      // Project only operation fields: basis local replies include host-only filesystem locations.
      return { ok: result.ok, alreadyUpgraded: result.alreadyUpgraded, created: result.created,
        ...(metadata === 'unavailable' ? { metadataWarning: 'METHOD_MANIFEST_UNAVAILABLE' as const } : {}),
        ...(result.code ? { code: result.code } : {}), ...(result.reason ? { reason: result.reason } : {}),
        ...(result.step ? { step: result.step } : {}), ...(result.effect ? { effect: result.effect } : {}), confirmedBy };
    }, askHost, request.confirm)).catch(error => ({ ok: false, code: unsupportedDrive(error) ? "DRIVE_UNSUPPORTED" : "UNKNOWN",
      effect: writing ? "unknown" as const : "none" as const, alreadyUpgraded: false, created: [] as string[] }));
    this.pending = work.catch(() => undefined);
    return work;
  }

  private async manifestAbsent(root: string) {
    try { return await this.basis.stat(join(root, '_system/ps-manifest.json')) === null; }
    catch { return false; } // Existing or unreadable metadata leaves completed-workspace recognition unchanged.
  }

  /** The vendored installer owns the copies. Never replace a manifest or turn this optional record into a setup gate. */
  private async installManifest(root: string, files: readonly { path: string }[] = this.config.layout.files): Promise<'written' | 'kept' | 'unavailable'> {
    try {
      const b = this.basis, guards = [await b.directory(root)], system = join(root, '_system');
      await mkdir(system, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
      guards.push(await b.directory(system));
      const target = join(system, 'ps-manifest.json');
      // The basis reports a missing name on Windows as invalid, not ENOENT: ask whether it exists first.
      if (await b.stat(target)) { await b.regular(target); return 'kept'; }
      const copies = [];
      for (const file of files) {
        const parts = file.path.split('/');
        for (let length = 1; length < parts.length; length++) guards.push(await b.directory(join(root, ...parts.slice(0, length))));
        const bytes = await b.regular(join(root, file.path));
        copies.push({ path: file.path, sha256: createHash('sha256').update(bytes).digest('hex') });
      }
      const bytes = Buffer.from(JSON.stringify(methodManifest(await methodMetadataVersion(this.packageRoot), copies), null, 2) + '\n');
      await b.still(guards);
      await publishGuardedFile(target, bytes, { verify: () => b.still(guards), synchronise: () => b.syncDirectory(system) });
      confirmedRegisterWrite(root, '_system/ps-manifest.json');
      return 'written';
    } catch { return 'unavailable'; }
  }

  private driveRefusal(effect: "none" | "unknown" = "none"): InitReply {
    return { ok: false, service: this.config.service, version: this.config.version, extension: this.config.extension,
      contractVersion: workspaceContractVersion, mode: this.config.mode, workspace: { ref: null }, created: [],
      alreadyInitialised: false, legacy: false, scopes: this.config.layout.scopes as InitReply["scopes"],
      code: "DRIVE_UNSUPPORTED", message: driveUnsupported.sv, effect };
  }

  /** The basis checks the marker, reservation and mode, even when a recorded folder is missing. */
  private async inspectionRecord(root: string) {
    const described = await this.describe(root);
    if (described.code === "DRIVE_UNSUPPORTED") fail("DRIVE_UNSUPPORTED", driveUnsupported.sv);
    if (!described.legacy && (described.ok || described.code === "PARTIAL" && described.step === "installed")) {
      // Validate the reread marker too: only safe recorded paths may reach read-only inspection.
      try {
        await this.basis.directory(root);
        const record = this.basis.validRecord(await this.basis.readRecord(join(root, this.config.marker)), this.inspectionConfig, true);
        // Match the basis's serving/recorded-mode rule: box also admits local provenance.
        if (record.workspace === described.workspace && !(this.inspectionConfig.mode === "local" && record.mode === "box"))
          return record;
      } catch (error) { if (unsupportedDrive(error)) throw error; /* An unverifiable marker supplies no inspection destination. */ }
    }
    return undefined;
  }

  private componentsForInspection(components: unknown[] = []) {
    const recordedOwn = (components as { kind?: unknown; folder?: unknown }[]).find(component => component.kind === "own");
    return this.config.layout.components.map(component =>
      (component as { kind?: unknown }).kind === "own" && recordedOwn ? recordedOwn : component);
  }

  /** Keep the verified own component while retaining current declarations for other installation gaps. */
  async inspectionComponents(root: string) {
    return this.componentsForInspection((await this.inspectionRecord(root))?.layout.components);
  }

  /** Inspect declared installation paths, omitting only unrecorded optional additions. Never repairs. */
  async inspectLayout(root: string) {
    const record = await this.inspectionRecord(root);
    const recorded = new Set(record?.layout.files.map(file => file.path));
    const optionalTemplates = new Set<string>();
    if (record) {
      const { copies } = await loadCourseLayout(this.packageRoot);
      for (const copy of copies) if (copy.optional && !copies.some(other => other.template === copy.template && !other.optional))
        optionalTemplates.add(copy.template);
    }
    // Older workspaces retain the own component's recorded destination; other installation gaps stay visible.
    const declaredOwn = (this.config.layout.components as { kind?: unknown; folder?: unknown }[]).find(component => component.kind === "own")?.folder;
    const recordedOwn = (this.componentsForInspection(record?.layout.components) as { kind?: unknown; folder?: unknown }[])
      .find(component => component.kind === "own")?.folder;
    const folders = this.config.layout.folders.filter(path => {
      if (!record || record.layout.folders.includes(path)) return true;
      const descendants = this.config.layout.files.filter(file => file.path.startsWith(path + '/'));
      // A new optional branch belongs only to workspaces that recorded one of its templates.
      return !descendants.length || descendants.some(file => !optionalTemplates.has(file.path) || recorded.has(file.path));
    }).map(path => path === declaredOwn && typeof recordedOwn === "string" ? recordedOwn : path);
    const paths = [...folders.map(path => ({ kind: "folder" as const, path })),
      ...this.config.layout.files.filter(file => !optionalTemplates.has(file.path) || recorded.has(file.path))
        .map(file => ({ kind: "template" as const, path: file.path }))];
    return Promise.all(paths.map(async part => {
      let status: "present" | "missing" | "unavailable" = "unavailable";
      try {
        await this.basis.directory(root);
        const segments = part.path.split("/");
        let path = root;
        for (const [index, segment] of segments.entries()) {
          path = join(path, segment);
          const entry = supportedIdentity(await lstat(path));
          if (index < segments.length - 1 || part.kind === "folder") await this.basis.directory(path);
          else if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1) throw new Error("Not a regular template");
        }
        status = "present";
      } catch (error) {
        if (unsupportedDrive(error)) throw error;
        if ((error as NodeJS.ErrnoException).code === "ENOENT") status = "missing";
      }
      return { ...part, status };
    }));
  }

  /** Box inspection never invokes a writer; an explicit box root needs no pointer. */
  private async boxRefusal(): Promise<InitReply> {
    const pointer = this.config.boxRoot === undefined ? await this.readPointer() : undefined;
    const location = this.config.boxRoot ?? (pointer?.ok ? pointer.location : undefined);
    const judgement = location === undefined ? undefined : await this.describe(location);
    if (pointer && !pointer.ok && pointer.code === "DRIVE_UNSUPPORTED") return this.driveRefusal();
    if (judgement?.code === "DRIVE_UNSUPPORTED") return this.driveRefusal();
    return { ok: false, service: this.config.service, version: this.config.version, extension: this.config.extension,
      contractVersion: workspaceContractVersion, mode: "box", workspace: { ref: judgement?.workspace ?? null },
      created: [], alreadyInitialised: false, legacy: judgement?.legacy ?? false,
      scopes: judgement?.scopes ?? [], code: "READ_ONLY", effect: "none",
      message: "Boxläget visar den valda arbetsytan utan att ändra den." };
  }

  /** Reads the launch preset or the basis's bounded, no-follow remembered-root file; never writes. */
  async allowedRoot(): Promise<string | undefined> {
    if (this.hasBoxRoot) return undefined;
    await supportedLocation(this.config.stateDir);
    if (this.config.allowedRoot !== undefined) { if (process.platform === 'win32') nativePath(this.config.allowedRoot); return this.config.allowedRoot; }
    return this.rememberedRoot();
  }

  /** Credential boundaries include the saved choice even when this launch presets another root. */
  async rememberedRoot(allowMissing = false): Promise<string | undefined> {
    await supportedLocation(this.config.stateDir);
    try {
      await this.basis.directory(this.config.stateDir);
      const path = join(this.config.stateDir, "allowed-root"), entry = supportedIdentity(await lstat(path));
      if (!entry.isFile() || entry.size > 4096) return undefined;
      const input = process.platform === 'win32' ? await openRegular(path) : await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      let root;
      try {
        const stat = supportedIdentity(await input.stat());
        if (!stat.isFile() || stat.size > 4096) return undefined;
        const bytes = Buffer.alloc(4097), read = await input.read(bytes, 0, bytes.length, 0);
        if (read.bytesRead > 4096) return undefined;
        if (process.platform === 'win32') await verifyRegular(path, input);
        root = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, read.bytesRead));
      } finally { await input.close(); }
      if (root && process.platform === 'win32') nativePath(root);
      if (!root || !isAbsolute(root) || resolve(root) !== root || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(root)) return undefined;
      if (allowMissing) {
        const entry = await lstat(root).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
        if (!entry) return root;
        supportedIdentity(entry);
      }
      await this.basis.directory(root);
      return await realpath(root);
    } catch (error) { if (unsupportedDrive(error)) throw error; return undefined; }
  }

  private recordedChoice = false;
  private missingChoice: { root: string; path: string; bytes: Buffer; missing: string } | undefined;
  private readonly repointTokens = new Map<string, string>();
  private readonly repointReplies = new WeakSet<object>();
  isRepointReply(reply: object): boolean { return this.repointReplies.has(reply); }

  /** Logging controls may use private storage, but must not recreate a missing choice's ancestor. */
  async missingWorkspaceAncestor(): Promise<string | undefined> {
    return await this.missingRecordedWorkspace() ? this.missingChoice?.missing : undefined;
  }

  /** A local client may show the retained target; shell replies keep paths private. */
  missingWorkspaceTexts(includeLocation = false): { sv: string; en: string } {
    if (!includeLocation || !this.missingChoice) return missingRecordedFolder;
    const location = join(this.missingChoice.root, ...this.missingChoice.bytes.toString('utf8').split('/'));
    return { sv: missingRecordedFolderAt.sv.replace('{location}', () => location),
      en: missingRecordedFolderAt.en.replace('{location}', () => location) };
  }

  /** C44 §2 per the PS ruling of 2026-12-09: observation is the service's
   * recorded choice, validated afresh; a proposed location supplies none. */
  async observedWorkspaceRoots(expected?: { path: string; ref: string }): Promise<string[] | undefined> {
    if (this.config.mode !== 'local' || await this.missingRecordedWorkspace(false)) return undefined;
    const pointer = await this.readPointer();
    if (!pointer.ok || !isAbsolute(pointer.allowedRoot) || !isAbsolute(pointer.location)) return undefined;
    // A background call keeps the destination captured while its operation was
    // admitted, even if a later confirmed choice changes the current pointer.
    const location = expected?.path ?? pointer.location;
    if (!withinPath(pointer.allowedRoot, location) || location === pointer.allowedRoot) return undefined;
    const guards = [await this.basis.directory(pointer.allowedRoot), await this.basis.directory(location)];
    // Logging needs the marker/reservation pair, not a scan of installed content
    // or the optional method manifest. This inspection never repairs either.
    const b = this.basis;
    try {
      const record = b.validRecord(await b.readRecord(join(location, this.config.marker)), this.inspectionConfig, true);
      const reservation = b.validRecord(await b.readRecord(join(location, '.init-workspace-reservation.json')), this.inspectionConfig, false);
      if (record.mode !== 'local' || reservation.mode !== record.mode || reservation.workspace !== record.workspace ||
          expected && expected.ref !== record.workspace) return undefined;
    } catch { return undefined; }
    await this.basis.still(guards);
    const current = await this.readPointer();
    if (!current.ok || current.allowedRoot !== pointer.allowedRoot || current.location !== pointer.location) return undefined;
    return [pointer.allowedRoot, location];
  }

  /** A missing folder is a retained choice, not permission to create or repair one.
   * Inspect the folder itself: a missing marker in an existing folder keeps the old refusal. */
  async missingRecordedWorkspace(remember = true): Promise<boolean> {
    if (this.config.mode !== 'local') return false;
    if (this.missingChoice) {
      const current = await readBounded(this.missingChoice.path).catch(() => undefined);
      const pointer = await this.readPointer();
      if (pointer.ok && (pointer.allowedRoot !== this.missingChoice.root || current && !current.equals(this.missingChoice.bytes))) this.missingChoice = undefined;
      else return true;
    }
    // Inspect the retained pointer bytes and folder names directly. A full pointer
    // read here would bypass the binding refresh's shared read, including during maintenance.
    // The remembered root is admission context, so setup retains its identity
    // refusal. The old target below is only a missing-folder observation: a
    // supplied replacement location still receives the installer's own checks.
    const root = this.config.allowedRoot ?? await this.rememberedRoot(true).catch(error => {
      if (remember && unsupportedDrive(error)) throw error;
      return undefined;
    });
    if (!root) return false;
    try {
      await this.basis.directory(this.config.stateDir);
      const canonicalRoot = await realpath(root).catch(error => { if (error.code === 'ENOENT') return root; throw error; });
      const path = join(this.config.stateDir, createHash('sha256').update(canonicalRoot).digest('hex'));
      const stat = supportedIdentity(await lstat(path));
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 4096) return false;
      const bytes = await readBounded(path);
      if (bytes.length > 4096) return false;
      const line = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (!line || line.startsWith('/') || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(line) ||
          !line.split('/').every(part => !!part && part !== '..' && !part.startsWith('.') && !part.includes('\\') && !part.includes(':'))) return false;
      let location = root;
      for (const part of [undefined, ...line.split('/')]) {
        if (part !== undefined) {
          const key = (name: string) => process.platform === 'win32' ? name.normalize('NFC').toLowerCase() : name.normalize('NFC');
          const matches = (await readdir(location)).filter(name => key(name) === key(part));
          if (matches.length > 1) return false;
          location = join(location, matches[0] ?? part);
        }
        const entry = await lstat(location).catch(error => {
          if (['ENOENT', 'ENOTDIR'].includes(error.code)) return undefined;
          throw error;
        });
        if (!entry) {
          // The remembered root may itself sit below a moved ancestor. Protect
          // the first absent component, rather than only the root's last name.
          let missing = location;
          if (location === root) {
            while (dirname(missing) !== missing) {
              const parent = dirname(missing);
              const ancestor = await lstat(parent).catch(error => {
                if (error.code === 'ENOENT') return undefined;
                throw error;
              });
              if (ancestor) {
                supportedIdentity(ancestor);
                await this.basis.directory(parent);
                break;
              }
              missing = parent;
            }
          }
          // Background logging must observe absence without changing the next
          // request's recovery state during a rename or replacement.
          if (remember) {
            this.recordedChoice = true;
            this.missingChoice = { root, path, bytes, missing };
          }
          return true;
        }
        supportedIdentity(entry);
        if (!entry.isDirectory() || entry.isSymbolicLink()) return false;
        await this.basis.directory(location);
      }
    } catch { /* The regular handler validates its own target and owns other refusals. */ }
    return false;
  }

  /** Recovery deliberately never calls the installer, even after the yes. */
  private async repoint(request: InitRequest, askHost?: AskHost): Promise<InitReply> {
    const choice = this.missingChoice!;
    const language = personLanguage(this.config.personLanguage);
    const reply = (code: string, personTexts = code === 'NOT_INITIALISED' ? this.missingWorkspaceTexts(true)
      : code === 'LOCATION_INVALID' ? studyFolderLocationInvalid : refusalTexts[code] ?? needsConfirmation): InitReply => ({ ok: false,
      service: this.config.service, version: this.config.version, extension: workspaceExtension,
      contractVersion: workspaceContractVersion, mode: 'local', workspace: { ref: null },
      alreadyInitialised: false, legacy: false, scopes: [], created: [], code, effect: 'none',
      personTexts, message: personTexts[language] });
    if (!request.location || request.root !== undefined) return reply('NOT_INITIALISED');
    const location = await this.diskLocation(request.location);
    if (!isAbsolute(location) || resolve(location) !== location || !withinPath(choice.root, location) || location === choice.root)
      return reply('LOCATION_INVALID');
    const described = await this.describe(location);
    if (!described.ok || described.legacy || !described.workspace) return reply(described.code ?? 'NOT_INITIALISED');
    const b = this.basis, guards = [await b.directory(choice.root), await b.directory(this.config.stateDir), await b.directory(location)];
    const markerPath = join(location, this.config.marker), reservationPath = join(location, '.init-workspace-reservation.json');
    const marker = await b.regular(markerPath), reservation = await b.regular(reservationPath);
    const key = JSON.stringify([location, guards.map(g => [g.path, String(g.dev), String(g.ino)]),
      marker.toString('base64'), reservation.toString('base64'), choice.bytes.toString('base64'), this.config.personLanguage]);
    if (request.confirm === false) return reply('DECLINED', setupDeclinedTexts.workspace);
    if (request.confirm === true) return reply('CONFIRMATION_TOKEN_REQUIRED');
    let confirmedBy: 'token' | 'host' | undefined;
    if (typeof request.confirm === 'string') {
      const expected = this.repointTokens.get(request.confirm); this.repointTokens.delete(request.confirm);
      if (expected !== key) return reply('CONFIRMATION_INVALID');
      confirmedBy = 'token';
    }
    const personTexts = { sv: repointQuestion.sv.replace('{location}', location), en: repointQuestion.en.replace('{location}', location) };
    if (!confirmedBy && askHost) {
      const answer = await askHost({ path: location, purpose: 'remember', selectedText: personTexts[language] }).catch(() => 'cancel');
      if (answer === 'accept') confirmedBy = 'host';
    }
    if (!confirmedBy) {
      const token = randomBytes(16).toString('base64url');
      if (this.repointTokens.size >= 64) this.repointTokens.delete(this.repointTokens.keys().next().value!);
      this.repointTokens.set(token, key);
      return { ...reply('NEEDS_CONFIRMATION', personTexts), proposal: { path: location }, confirmation: { token } };
    }
    const verify = async () => {
      await b.still(guards);
      if (!(await b.regular(markerPath)).equals(marker) || !(await b.regular(reservationPath)).equals(reservation) ||
          !(await b.regular(choice.path)).equals(published ? Buffer.from(line) : choice.bytes)) throw new Error('Recovery binding changed');
    };
    const line = relative(choice.root, location).split(sep).join('/').normalize('NFC');
    if (Buffer.byteLength(line) > 4096) return reply('LOCATION_INVALID');
    let published = false;
    try {
      await publishGuardedFile(choice.path, Buffer.from(line), { replace: true, verify,
        renamed: () => { published = true; }, synchronise: () => b.syncDirectory(this.config.stateDir) });
    } catch (error) {
      if (unsupportedDrive(error)) return this.driveRefusal(published ? 'unknown' : 'none');
      return { ...reply('UNKNOWN'), effect: published ? 'unknown' : 'none' };
    }
    this.missingChoice = undefined;
    this.repointTokens.clear();
    return { ...reply(''), ok: true, code: undefined, effect: undefined, alreadyInitialised: true,
      workspace: { ref: described.workspace, path: location }, scopes: described.scopes, pointer: 'written', confirmedBy,
      personTexts: repointConfirmed, message: repointConfirmed[language] } satisfies InitReply;
  }
  /** A prior pointer remains evidence of choice even when its selected folder is gone. */
  async hasRecordedWorkspaceChoice(): Promise<boolean> {
    if (this.recordedChoice) return true;
    const pointer = await this.readPointer();
    if (pointer.ok || pointer.code === 'POINTER_TARGET_MISSING') return this.recordedChoice = true;
    try {
      await this.basis.directory(this.config.stateDir);
      let inspected = 0;
      for await (const entry of await opendir(this.config.stateDir)) {
        if (++inspected > 1024) break;
        if (!/^[a-f0-9]{64}$/.test(entry.name) || !entry.isFile()) continue;
        const path = join(this.config.stateDir, entry.name), stat = await this.basis.stat(path) as { size?: number | bigint } | null;
        if (!stat || stat.size === undefined || BigInt(stat.size) > 4096n) continue;
        const relativePath = new TextDecoder('utf-8', { fatal: true }).decode(await this.basis.regular(path));
        if (relativePath && !relativePath.startsWith('/') && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(relativePath) &&
            relativePath.split('/').every(part => !!part && part !== '..' && !part.startsWith('.')))
          return this.recordedChoice = true;
      }
    } catch { /* Unreadable state supplies no new evidence. A known choice is never reset. */ }
    return false;
  }

  /** Re-read on every call so a workspace selected by another process becomes available. */
  async readPointer(): Promise<PointerReply> {
    if (this.hasBoxRoot) return { ok: false, code: 'POINTER_MISSING' };
    let allowedRoot;
    try { allowedRoot = await this.allowedRoot(); }
    catch (error) { if (unsupportedDrive(error)) return { ok: false, code: "DRIVE_UNSUPPORTED", message: driveUnsupported.sv }; throw error; }
    if (allowedRoot === undefined) return { ok: false, code: "POINTER_MISSING" };
    const pointer = await this.basis.readPointer(this.config.stateDir, allowedRoot, this.config.marker, this.config);
    if (!pointer.ok) return pointer.code === "DRIVE_UNSUPPORTED" ? { ...pointer, message: driveUnsupported.sv } : pointer;
    try {
      // The basis remembers NFC; binding and reads use the verified spelling on disk.
      let location = await realpath(allowedRoot);
      if (location.normalize("NFC") !== allowedRoot.normalize("NFC")) return { ok: false, code: "POINTER_TARGET_MISSING" };
      for (const part of pointer.relative.split("/")) {
        const matches = (await readdir(location, { withFileTypes: true })).filter(entry => !osMetadata(entry.name) && entry.name.normalize("NFC") === part);
        if (matches.length !== 1 || !matches[0]!.isDirectory()) return { ok: false, code: "POINTER_TARGET_MISSING" };
        location = join(location, matches[0]!.name);
        await this.basis.directory(location);
      }
      return { ...pointer, location, allowedRoot };
    } catch (error) { return unsupportedDrive(error) ? { ok: false, code: "DRIVE_UNSUPPORTED", message: driveUnsupported.sv } : { ok: false, code: "POINTER_TARGET_MISSING" }; }
  }

  /** Host-facing alias used by launch binding; it never writes or substitutes a location. */
  pointer(): Promise<PointerReply> { return this.readPointer(); }

  /** Resolve existing spellings only after the basis's no-link directory check; leave refusals to the basis. */
  private async diskLocation(location: string): Promise<string> {
    if (!isAbsolute(location) || resolve(location) !== location) return location;
    try {
      await this.basis.directory(dirname(location));
      const path = join(await realpath(dirname(location)), basename(location));
      if (await lstat(path).catch(error => { if (unsupportedDrive(error)) throw error; return undefined; })) {
        await this.basis.directory(path);
        return await realpath(path);
      }
      return path;
    } catch (error) { if (unsupportedDrive(error)) throw error; return location; }
  }

  /** Box inspection recognises the selected local marker without changing its recorded mode. */
  async describe(location?: string): Promise<DescribeReply> {
    let allowedRoot;
    try { allowedRoot = this.hasBoxRoot ? undefined : await this.allowedRoot(); }
    catch (error) {
      if (!unsupportedDrive(error)) throw error;
      return { ok: false, workspace: null, legacy: false, scopes: [], components: [], code: "DRIVE_UNSUPPORTED", message: driveUnsupported.sv, effect: "none" };
    }
    const config = allowedRoot === undefined ? this.inspectionConfig : { ...this.inspectionConfig, allowedRoot };
    const reply = await this.basis.describeWorkspace(this.config.mode === "box" && location !== undefined && this.config.boxRoot === undefined ? { ...config, boxRoot: location } : config,
      this.config.mode === "box" || location === undefined ? {} : { location });
    return { ...reply, ...(reply.code === "DRIVE_UNSUPPORTED" ? { message: driveUnsupported.sv, language: 'sv' } : {}), ...(this.config.mode === "box" ? { mode: "box" as const } : {}) };
  }
}
