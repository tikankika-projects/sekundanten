import { loadContextDeclaration } from './init-context.js';
import { inboxComponent } from './workspace-components.js';
import { withHostConfirmationFallback } from './confirmation.js';
import { refusalTexts, courseConfirmationTexts, courseOutcomeUnknown, courseTemplateMissing, courseReadyTexts, personLanguage } from './person-texts.js';
import { validCourseName } from './course-name.js';
import { publishFile, publishGuardedFile } from './publication.js';
import { publishedUsageEdit } from './usage-observation.js';
import { confirmedRegisterWrite } from './register-observation.js';
import { metadataBlock, methodManifest, methodMetadataVersion } from './ps-metadata.js';
import { supportedLocation, unsupportedDrive } from './platform.js';
import { loadCourseLayout, type CourseLayout } from './course-layout.js';
import { loadCourseKinds } from './course-kinds.js';
import { mkdir } from "node:fs/promises";
import { randomUUID } from 'node:crypto';
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { workspaceContractVersion, workspaceExtension } from "./workspace-contract.js";
import { fail } from "./errors.js";
import { inputErrorsSchema, setupInputRefusal } from "./setup-input.js";
import type { InitConfig } from "./init-workspace.js";

/** Supplied by the service only when the connected host declares elicitation support. */
export type AskCourse = (question: { workspaceRef: string; name: string }) => Promise<"accept" | "decline" | "cancel">;
export const courseReplySchema = z.object({
  metadataWarning: z.literal('METHOD_MANIFEST_UNAVAILABLE').optional(),
  personTexts: z.object({ sv: z.string(), en: z.string() }).optional(),
  loggingNotice: z.object({ sv: z.string(), en: z.string() }).optional(),
  ok: z.boolean(), service: z.string(), version: z.string(), extension: z.string(), contractVersion: z.string(),
  instance: z.string().optional(), workspace: z.object({ ref: z.string().nullable() }),
  course: z.object({ name: z.string(), folder: z.string(), state: z.enum(["created", "existing"]) }).optional(),
  created: z.array(z.string()),
  confirmedBy: z.enum(["host", "token"]).optional(), confirmation: z.object({ token: z.string() }).optional(),
  code: z.string().optional(), step: z.string().optional(), message: z.string().optional(), effect: z.enum(["none", "unknown"]).optional(),
  inputErrors: inputErrorsSchema.optional(),
});
export type CourseReply = z.infer<typeof courseReplySchema>;
const recordSchema = z.object({ format: z.literal("sek-course-1"), name: z.string(), workspace: z.string() });
const REQUEST = new Set(["workspaceRef", "name", "operationId", "confirm"]);
const reservedCourseNameKey = (name: string) => name.normalize('NFC').normalize('NFKC').toUpperCase().toLowerCase();
/** Pinned service content installed as part of the already authorised workspace creation. Never accepted from a tool. */
interface InitialCourseContent {
  label: { sv: string; en: string };
  files: { path: string; bytes: Buffer }[];
}
interface Basis {
  RESERVATION: string;
  safePath(path: unknown): boolean;
  windowsName(name: string): boolean;
  ancestors(path: string): string[];
  newToken(): string;
  sameToken(a: string, b: string): boolean;
  digest(bytes: Buffer): string;
  stat(path: string): Promise<{ isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean } | null>;
  directory(path: string): Promise<{ path: string; dev: bigint; ino: bigint }>;
  still(guards: { path: string; dev: bigint; ino: bigint }[]): Promise<void>;
  exclusive(path: string, bytes: Buffer | string): Promise<void>;
  regular(path: string): Promise<Buffer>;
  readRecord(path: string): Promise<unknown>;
  validRecord(record: unknown, config: object, complete: boolean): { workspace: string; version: string; extension: string; mode: string;
    layout: { folders: string[]; files: { path: string }[] } };
  syncDirectory(path: string): Promise<void>;
}
/**
 * init_course: one course folder under the courses component, made from the copies of the method files in the templates
 * folder as they read now (the teacher's edits govern), with the places the course's later tools write to and its own log
 * folder. The course keeps its copies; nothing outside its folder is written, and her own material is never touched.
 */
export class CourseInit {
  private pending: Promise<unknown> = Promise.resolve();
  /** Confirmation tokens this process issued: one per real root, bound to the workspace ref and the course name, single use. */
  private readonly tokens = new Map<string, { token: string; ref: string; name: string }>();
  private constructor(private readonly basis: Basis, private readonly config: InitConfig, private readonly layout: CourseLayout,
    private readonly courses: string, private readonly packageRoot: string, private readonly reservedNames: ReadonlySet<string>) {}

  static async configure(packageRoot: string, config: InitConfig) {
    const basis = await import(pathToFileURL(join(packageRoot, "vendor/init-basis/basis.mjs")).href) as Basis;
    let layout: CourseLayout;
    try {
      layout = await loadCourseLayout(packageRoot);
      await loadCourseKinds(packageRoot);
    } catch { fail('LAYOUT_INVALID', 'The course layout or kinds declaration is invalid.'); }
    const components = config.layout.components as { kind?: unknown; folder?: unknown }[];
    const folder = (kind: string) => components.find(component => component.kind === kind)?.folder;
    const courses = folder("courses"), templates = folder("templates"), own = folder("own");
    const installed = new Set(config.layout.files.map(file => file.path)), folders = new Set(layout.folders);
    const inside = (path: string) => basis.safePath(path) && basis.ancestors(path).every(a => folders.has(a));
    const valid = typeof courses === "string" && typeof templates === "string" && typeof own === "string" &&
      config.layout.folders.includes(courses) && courses !== own && !courses.startsWith(own + "/") &&
      folders.size === layout.folders.length && layout.folders.every(inside) &&
      layout.copies.every(copy => installed.has(copy.template) && copy.template.startsWith(templates + "/") && inside(copy.path) && !folders.has(copy.path)) &&
      new Set(layout.copies.map(copy => copy.path)).size === layout.copies.length &&
      inside(layout.record) && !folders.has(layout.record) && !layout.copies.some(copy => copy.path === layout.record);
    if (!valid) fail("LAYOUT_INVALID", "The course layout does not fit the workspace layout.");
    const context = (await loadContextDeclaration(packageRoot)).component;
    const declaredComponents = [...components, context, ...(config.layout.inbox ? [inboxComponent(config.layout.inbox)] : [])];
    const reservedNames = new Set([
      ...config.layout.folders.filter(path => !path.includes('/')),
      ...declaredComponents.flatMap(component => {
        const declared = component as { folder?: unknown; label?: unknown; id?: unknown; kind?: unknown };
        return [declared.folder, declared.label, declared.id, declared.kind].filter((value): value is string => typeof value === 'string');
      }),
    ].map(reservedCourseNameKey));
    return new CourseInit(basis, config, layout, courses as string, packageRoot, reservedNames);
  }

  private creatableCourseName(name: string) {
    return validCourseName(name) && this.basis.windowsName(name) && Buffer.byteLength(name, 'utf8') <= 255 &&
      !this.reservedNames.has(reservedCourseNameKey(name));
  }

  /** Calls within one instance run one at a time; a doubled call across processes keeps the winner's folder. */
  run(root: string | undefined, request: unknown, askHost?: AskCourse): Promise<CourseReply> {
    const reply = this.pending.then(() => withHostConfirmationFallback(host => this.runOnce(root, request, host), askHost, (request as { confirm?: unknown } | null)?.confirm));
    this.pending = reply.catch(() => undefined);
    return reply;
  }

  /** Workspace provisioning uses the same validation, exclusive publication and final course record as ordinary courses. */
  createForSetup(root: string, workspaceRef: string, name: string, content: InitialCourseContent): Promise<CourseReply> {
    const reply = this.pending.then(() => this.runOnce(root, { workspaceRef, name, operationId: randomUUID() }, undefined, content));
    this.pending = reply.catch(() => undefined);
    return reply;
  }

  private async runOnce(root: string | undefined, request: unknown, askHost: AskCourse | undefined, initial?: InitialCourseContent): Promise<CourseReply> {
    const b = this.basis, c = this.config, created: string[] = [];
    const syncDirectory = b.syncDirectory;
    let ref: string | null = null, version = c.version, course: CourseReply["course"], writing = false;
    const reply = (ok: boolean, code?: string, extra: Partial<CourseReply> = {}): CourseReply => {
      const texts = extra.personTexts ?? (code === 'UNKNOWN' ? courseOutcomeUnknown : code ? courseConfirmationTexts[code] ?? refusalTexts[code] : ok && course ? courseReadyTexts(course.name, course.state) : undefined);
      return {
        ok, service: c.service, version, extension: workspaceExtension, contractVersion: workspaceContractVersion, workspace: { ref }, ...(course ? { course } : {}), created: [...created],
        ...(code ? { code } : {}), ...(ok ? {} : { effect: writing ? 'unknown' as const : 'none' as const }), ...extra,
        ...(texts ? { personTexts: texts, message: texts[personLanguage(c.personLanguage)] } : {}),
      };
    };
    const refusal = setupInputRefusal(request, REQUEST);
    if (refusal.inputErrors.length) return reply(false, 'INVALID_INPUT', { ...refusal, personTexts: { sv: refusal.message,
      en: setupInputRefusal(request, REQUEST, 'en').message } });
    // The field checks above establish the string types and UUID; retain them for the remaining operation.
    const validated = request as { workspaceRef: string; operationId: string; name: string; confirm?: unknown };
    const name = validated.name.normalize("NFC");
    if (!validCourseName(name) || Buffer.byteLength(name, 'utf8') > 255) return reply(false, "COURSE_NAME_INVALID");
    if (process.platform === 'win32') {
      try { for (const location of [c.stateDir, c.allowedRoot, root]) if (location) await supportedLocation(location); }
      catch (error) { if (unsupportedDrive(error)) return reply(false, "DRIVE_UNSUPPORTED"); throw error; }
    }
    if (root === undefined) return reply(false, "NOT_INITIALISED");
    // The basis's own judgement of a completed workspace, as the context runner applies it: the marker with its matching
    // reservation, the configured mode and every recorded folder a real folder.
    let record;
    try {
      await b.directory(root);
      record = b.validRecord(await b.readRecord(join(root, c.marker)), c, true);
      const reservation = b.validRecord(await b.readRecord(join(root, b.RESERVATION)), c, false);
      if (reservation.workspace !== record.workspace || reservation.mode !== record.mode || c.mode === "local" && record.mode === "box") throw new Error("not complete");
      for (const path of record.layout.folders) await b.directory(join(root, path));
    } catch (error) { return unsupportedDrive(error) ? reply(false, "DRIVE_UNSUPPORTED") : reply(false, "NOT_INITIALISED"); }
    ref = record.workspace; version = record.version;
    if (validated.workspaceRef !== ref) return reply(false, "WORKSPACE_MISMATCH");
    const folder = `${this.courses}/${name}`, target = join(root, this.courses, name);
    // Belt and braces after the name check: the course is one folder directly under the courses folder.
    if (relative(root, target) !== join(this.courses, name)) return reply(false, "COURSE_NAME_INVALID");
    let guards;
    try {
      guards = [await b.directory(root), await b.directory(join(root, this.courses))];
      const present = await b.stat(target);
      if (present) {
        // A repeat answers the existing course and asks for no yes; any other folder of that name is left as it is.
        const existing = await this.existing(target, ref);
        if (existing === undefined) return reply(false, "COURSE_FOLDER_TAKEN");
        course = { name: existing, folder, state: "existing" };
        return reply(true);
      }
    } catch (error) { return unsupportedDrive(error) ? reply(false, "DRIVE_UNSUPPORTED") : reply(false, "UNKNOWN", { step: "classify" }); }
    if (!this.creatableCourseName(name)) return reply(false, "COURSE_NAME_INVALID");
    // Leave unrecorded optional additions out of earlier study folders without repairing them.
    // Every selected template must be recorded as installed and a regular file before the first write.
    const recorded = new Set(record.layout.files.map(file => file.path)), sources = new Map<string, Buffer>();
    const copies = this.layout.copies.filter(copy => !copy.optional || recorded.has(copy.template));
    for (const copy of copies) {
      try {
        if (!recorded.has(copy.template)) throw new Error("not installed");
        for (const ancestor of b.ancestors(copy.template)) await b.directory(join(root, ancestor));
        sources.set(copy.path, await b.regular(join(root, copy.template)));
      } catch (error) { if (unsupportedDrive(error)) return reply(false, "DRIVE_UNSUPPORTED"); return reply(false, "TEMPLATE_MISSING", { step: "template:" + copy.template,
        personTexts: courseTemplateMissing(copy.template) }); }
    }
    if (initial && (new Set(initial.files.map(file => file.path)).size !== initial.files.length || initial.files.some(file =>
      !b.safePath(file.path) || !/^(?:notes|texts|saved|anteckningar|texter|sparat)\/[^/]+\.md$/.test(file.path) ||
      (!this.layout.folders.includes(dirname(file.path)) && !['anteckningar', 'texter', 'sparat'].includes(dirname(file.path))) ||
      copies.some(copy => copy.path === file.path))))
      return reply(false, 'LAYOUT_INVALID');
    // Provisioning content belongs to the authorised first set-up. Other courses require their own explicit yes.
    let confirmedBy: "host" | "token" | undefined;
    if (!initial) {
      if (validated.confirm === true) return reply(false, "CONFIRMATION_TOKEN_REQUIRED");
      if (typeof validated.confirm === "string") {
        const issued = this.tokens.get(root);
        if (!issued || issued.ref !== ref || issued.name !== name || !b.sameToken(issued.token, validated.confirm)) return reply(false, "CONFIRMATION_INVALID");
        this.tokens.delete(root); confirmedBy = "token";
      } else if (askHost) {
        let answer;
        try { answer = await askHost({ workspaceRef: ref, name }); } catch { return reply(false, "UNKNOWN", { step: "confirmation" }); }
        if (answer !== "accept") return reply(false, "DECLINED");
        confirmedBy = "host";
      } else {
        const token = b.newToken();
        this.tokens.set(root, { token, ref, name });
        return reply(false, "NEEDS_CONFIRMATION", { confirmation: { token } });
      }
    }
    // The course folder is created exclusively; its record is written last, so a folder without it is not a course.
    let step = "course", metadataUnavailable = false;
    try {
      await b.still(guards);
      try { await mkdir(target, { mode: 0o700 }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        // Another call made the folder since it was classified: its outcome is that call's to report.
        return reply(false, "COURSE_FOLDER_TAKEN");
      }
      writing = true; guards.push(await b.directory(target)); created.push(folder);
      await syncDirectory(join(root, this.courses));
      const depth = (path: string) => path.split("/").length;
      const folders = this.layout.folders.filter(path => {
        const descendants = this.layout.copies.filter(copy => copy.path.startsWith(path + '/'));
        return !descendants.length || descendants.some(copy => copies.includes(copy));
      });
      // Pinned localised content may use its own ordinary folders beside the standard course layout.
      for (const file of initial?.files ?? []) if (!folders.includes(dirname(file.path))) folders.push(dirname(file.path));
      for (const path of folders.sort((x, y) => depth(x) - depth(y))) {
        step = "folder:" + path;
        await b.still(guards); await mkdir(join(target, path), { mode: 0o700 }); created.push(`${folder}/${path}`);
        await syncDirectory(dirname(join(target, path)));
      }
      const files: { path: string; template: string; sha256: string }[] = [];
      for (const copy of copies) {
        step = "copy:" + copy.path;
        const bytes = sources.get(copy.path)!;
        await b.still(guards);
        if (process.platform === 'win32' || process.platform === 'linux') await publishFile(join(target, copy.path), bytes, { renamed: () => { created.push(`${folder}/${copy.path}`); publishedUsageEdit('added', 'method'); }, synchronise: () => syncDirectory(dirname(join(target, copy.path))) });
        else { await b.exclusive(join(target, copy.path), bytes); created.push(`${folder}/${copy.path}`); publishedUsageEdit('added', 'method'); await b.syncDirectory(dirname(join(target, copy.path))); }
        files.push({ path: copy.path, template: copy.template, sha256: b.digest(bytes) });
      }
      for (const file of initial?.files ?? []) {
        step = 'content:' + file.path;
        const contentGuards = [...guards, await b.directory(join(target, dirname(file.path)))];
        await publishGuardedFile(join(target, file.path), file.bytes, {
          verify: () => b.still(contentGuards), renamed: () => { created.push(`${folder}/${file.path}`); publishedUsageEdit('added', 'unknown'); },
          synchronise: () => b.syncDirectory(dirname(join(target, file.path))),
        });
      }
      step = "manifest";
      const manifestGuards = [...guards];
      try {
        const manifestPath = '_system/ps-manifest.json', manifestBytes = Buffer.from(JSON.stringify(methodManifest(await methodMetadataVersion(this.packageRoot), files), null, 2) + '\n');
        manifestGuards.push(await b.directory(join(target, '_system')));
        await b.still(manifestGuards);
        await publishGuardedFile(join(target, manifestPath), manifestBytes,
          { verify: () => b.still(manifestGuards), renamed: () => { created.push(`${folder}/${manifestPath}`); }, synchronise: () => syncDirectory(dirname(join(target, manifestPath))) });
      } catch (error) {
        await b.still(manifestGuards);
        if (unsupportedDrive(error) || (error as { code?: string }).code === 'WORKSPACE_BINDING_CHANGED') throw error;
        metadataUnavailable = true;
      }
      step = "record";
      const createdAt = new Date().toISOString();
      // Course setup, like the production save tools, acts for the learner; input cannot select an actor.
      const courseRecord = { ps: metadataBlock('system', 'learner', validated.operationId, createdAt),
        format: "sek-course-1", layout: this.layout.layout, name, workspace: ref, createdAt, copies: files,
        ...(initial ? { label: initial.label } : {}) };
      await b.still(guards);
      if (process.platform === 'win32' || process.platform === 'linux') await publishFile(join(target, this.layout.record), Buffer.from(JSON.stringify(courseRecord, null, 2) + "\n"),
        { renamed: () => { created.push(`${folder}/${this.layout.record}`); }, synchronise: () => syncDirectory(dirname(join(target, this.layout.record))) });
      else {
        await b.exclusive(join(target, this.layout.record), JSON.stringify(courseRecord, null, 2) + "\n");
        created.push(`${folder}/${this.layout.record}`);
        await b.syncDirectory(dirname(join(target, this.layout.record)));
      }
    } catch (error) { return unsupportedDrive(error) ? reply(false, "DRIVE_UNSUPPORTED") : reply(false, "UNKNOWN", { step }); }
    course = { name, folder, state: "created" };
    confirmedRegisterWrite(root, `${folder}/${this.layout.record}`);
    return reply(true, undefined, { ...(confirmedBy ? { confirmedBy } : {}),
      ...(metadataUnavailable ? { step: 'manifest', metadataWarning: 'METHOD_MANIFEST_UNAVAILABLE' as const } : {}) });
  }

  /** The course's own name when the folder holds a complete course of this workspace; anything else is not a course. */
  private async existing(target: string, ref: string) {
    try {
      await this.basis.directory(target);
      const record = recordSchema.parse(await this.basis.readRecord(join(target, this.layout.record)));
      return record.workspace === ref ? record.name : undefined;
    } catch (error) { if (unsupportedDrive(error)) throw error; return undefined; }
  }
}
