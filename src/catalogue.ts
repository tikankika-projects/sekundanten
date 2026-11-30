import { constants } from 'node:fs';
import { withCleanup } from './cleanup.js';
import { open } from 'node:fs/promises';
import { supportedIdentity, openRegular, samePath, verifyRegular } from './platform.js';
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { parseDocument } from 'yaml';
import { DeliveryError, fail } from "./errors.js";
import { componentDeclarationIds } from './component-declarations.js';

const identifier = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const manifestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  release: z.string().min(1).max(128),
  purpose: z.enum(["test-fixture", "learner-support", "experiment"]),
  source: z.string().min(1).max(2048),
  deliveryPolicy: z.literal('all-declared').optional(),
  foundation: identifier,
  entry: identifier.optional(),
  initial: identifier.optional(),
  capabilityDeclaration: z.string().min(1).max(4096).optional(),
  experimentProfile: z.enum(["making-content-intelligible", "reviewing-and-reworking-text"]).optional(),
  workspaceInitialisation: z.literal(true).optional(),
  surfaces: z.strictObject({
    instructions: z.string().min(1).max(4096),
    discoverDescription: z.string().min(1).max(2048),
    prepareDescription: z.string().min(1).max(2048),
  }),
  texts: z
    .array(
      z.strictObject({
        id: identifier,
        path: z.string().regex(/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.md$/),
        version: z.string().regex(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/),
        sourceSha256: hashSchema,
        role: z.enum(["entry", "foundation", "parent", "part", "component", "technical"]),
        delivery: z.enum(["ready", "blocked"]).nullable(),
        reason: z.string().min(1).max(512).optional(),
        situation: z.string().min(1).max(2048).optional(),
        dependencies: z.array(identifier).max(64),
        requires: z.array(z.string().min(1).max(128)).max(32),
        optionalCapabilities: z.array(z.string().min(1).max(128)).max(32),
        stripSections: z.array(z.enum(["State", "Working Log"])).max(2),
      }),
    )
    .min(2)
    .max(64),
});

export type ExperimentProfile = "making-content-intelligible" | "reviewing-and-reworking-text";

type Declaration = z.infer<typeof manifestSchema>["texts"][number];
export interface PreparedText {
  id: string;
  version: string;
  sourceSha256: string;
  sha256: string;
  bytes: number;
  body: string;
  authored?: Record<string, unknown>;
}

/** Authored catalogue observations are data, not tool offers or eligibility conditions. */
export const catalogueMetadataShape = {
  kind: z.string().nullable().optional(), summary: z.string().nullable().optional(),
  status: z.string().nullable().optional(), delivery: z.string().nullable().optional(),
  delivery_reason: z.string().nullable().optional(), situation: z.string().optional(),
  not_when: z.string().optional(), method: z.string().optional(), method_version: z.string().optional(),
  method_status: z.string().optional(), method_texts: z.array(z.string()).optional(),
  related_support: z.array(z.string()).optional(), tools: z.array(z.string()).optional(), exits: z.array(z.string()).optional(),
};

function catalogueMetadata(authored: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!authored) return {};
  const result: Record<string, unknown> = {};
  // Lists omit delivery observations; full reads keep valid present fields from the public shape.
  for (const [key, schema] of Object.entries(catalogueMetadataShape)) {
    if (key === 'delivery' || key === 'delivery_reason' || !Object.hasOwn(authored, key)) continue;
    const value = schema.safeParse(authored[key]);
    if (value.success) result[key] = value.data;
  }
  for (const key of ['kind', 'summary', 'status']) result[key] ??= null;
  return result;
}

export interface MethodItem extends z.infer<z.ZodObject<typeof catalogueMetadataShape>> {
  id: string;
  label: string;
  version: string;
  group?: string;
}

const plainLine = (line: string): string => line.replace(/\r?\n$/, "");

/** Track fenced lines, including opening and closing markers. */
function fenceScanner() {
  let fence: { character: string; length: number } | undefined;
  return (line: string): boolean => {
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (mark && mark[1]![0] === fence.character && mark[1]!.length >= fence.length && !mark[2]!.trim())
        fence = undefined;
      return true;
    }
    if (mark) {
      fence = { character: mark[1]![0]!, length: mark[1]!.length };
      return true;
    }
    return false;
  };
}

/** Use the first authored level-one heading in the delivered body, ignoring fenced examples. */
function methodLabel(text: PreparedText): string {
  const fenced = fenceScanner();
  for (const rawLine of text.body.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const line = plainLine(rawLine);
    if (fenced(line)) continue;
    const heading = /^ {0,3}#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
    if (heading) return heading[1]!;
  }
  return text.id;
}

const capabilities = ["method.discover", "method.prepare"];
const maxFileBytes = 1024 * 1024;
const maxBundleBytes = 8 * 1024 * 1024;
export const sha256 = (value: string | Buffer): string =>
  createHash("sha256").update(value).digest("hex");

export async function readBounded(path: string): Promise<Buffer> {
  const file = process.platform !== 'win32' ? await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK) : await openRegular(path).catch(error => {
    if (error.code === 'UNSAFE_FILE') fail("INVALID_FILE", "A file is not a supported regular file.");
    throw error;
  });
  const read = async () => {
    const stat = supportedIdentity(await file.stat());
    if (!stat.isFile() || stat.size > maxFileBytes)
      fail("INVALID_FILE", "A file is not a supported regular file.");
    const buffer = Buffer.alloc(maxFileBytes + 1);
    let used = 0;
    while (used < buffer.length) {
      const { bytesRead } = await file.read(
        buffer,
        used,
        buffer.length - used,
        null,
      );
      if (bytesRead === 0) break;
      used += bytesRead;
    }
    if (used > maxFileBytes)
      fail("INVALID_FILE", "A file exceeds the byte limit.");
    if (process.platform === 'win32') await verifyRegular(path, file);
    return buffer.subarray(0, used);
  };
  if (process.platform === 'win32') return withCleanup(read, () => file.close());
  try { return await read(); } finally { await file.close(); }
}

function deliveredBody(source: string, declaration: Declaration): string {
  const lines = source.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  if (plainLine(lines[0] ?? "") !== "---")
    fail("INVALID_TEXT", "A method text has no frontmatter.");
  const end = lines.findIndex(
    (line, index) => index > 0 && plainLine(line) === "---",
  );
  if (end < 0)
    fail("INVALID_TEXT", "A method text has incomplete frontmatter.");
  const versions = lines
    .slice(1, end)
    .map(plainLine)
    .filter((line) => /^version:/.test(line));
  const version = versions[0]
    ?.replace(/^version:\s*/, "")
    .replace(/^(["'])(.*)\1$/, "$2");
  if (versions.length !== 1 || version !== declaration.version)
    fail("CONTENT_MISMATCH", "A text version differs from its declaration.");
  const bodyLines = lines.slice(end + 1);
  const fenced = fenceScanner();
  let cut = bodyLines.length;
  for (let i = 0; i < bodyLines.length; i++) {
    const line = plainLine(bodyLines[i]!);
    if (fenced(line)) continue;
    const heading = /^ {0,3}##[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
    if (
      heading &&
      declaration.stripSections.some(
        (title) => heading[1]!.toLowerCase() === title.toLowerCase(),
      )
    ) {
      cut = i;
      break;
    }
  }
  const body = bodyLines.slice(0, cut).join("");
  if (!body.trim())
    fail("INVALID_TEXT", "A method text has no deliverable body.");
  return body;
}

/** Select public header observations without changing source bytes or reclassifying authored status. */
function authoredMetadata(source: string): Record<string, unknown> {
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source);
  if (!header) fail('INVALID_TEXT', 'A method text has no complete frontmatter.');
  const document = parseDocument(header[1]!);
  if (document.errors.length) fail('INVALID_TEXT', 'A method text has invalid frontmatter.');
  const value: unknown = document.toJS();
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('INVALID_TEXT', 'A method header must be a mapping.');
  const headerValues = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(catalogueMetadataShape)) {
    if (!Object.hasOwn(headerValues, key)) continue;
    const parsed = schema.safeParse(headerValues[key]);
    if (parsed.success) result[key] = parsed.data;
  }
  return result;
}

const selectable = (entry: Declaration) => ['parent', 'part', 'component', 'technical'].includes(entry.role);

export async function loadCatalogue(
  manifestPath: string,
  profile: "production" | "experiment" | ExperimentProfile = "production",
) {
  try {
    return await readCatalogue(manifestPath, profile);
  } catch (error) {
    if (error instanceof DeliveryError) throw error;
    fail(
      "BUNDLE_READ_FAILED",
      "The method bundle could not be read. Check its manifest and files.",
    );
  }
}

async function readCatalogue(
  manifestPath: string,
  profile: "production" | "experiment" | ExperimentProfile,
) {
  const rawManifest = await readBounded(resolve(manifestPath));
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawManifest.toString("utf8"));
  } catch {
    fail("INVALID_MANIFEST", "The method manifest is not valid JSON.");
  }
  const checked = manifestSchema.safeParse(parsed);
  if (!checked.success)
    fail(
      "INVALID_MANIFEST",
      "The method manifest has missing or invalid declarations.",
    );
  const manifest = checked.data;
  const allDeclared = manifest.deliveryPolicy === 'all-declared';
  const experimental = manifest.purpose === "experiment";
  const experimentProfile = experimental
    ? manifest.experimentProfile ?? "making-content-intelligible"
    : undefined;
  if (manifest.workspaceInitialisation && experimentProfile !== "reviewing-and-reworking-text")
    fail("PROFILE_MISMATCH", "Workspace initialisation belongs only to the selected text review experiment.");
  const expectedProfile = profile === "experiment" ? "making-content-intelligible" : profile;
  if (experimental !== (profile !== "production") ||
      (experimental && experimentProfile !== expectedProfile) ||
      (!experimental && manifest.experimentProfile !== undefined))
    fail(
      "PROFILE_MISMATCH",
      "The manifest does not belong to the selected delivery profile.",
    );
  if (
    experimental
      ? (!manifest.initial || !manifest.capabilityDeclaration || manifest.entry !== undefined)
      : (!manifest.entry || manifest.initial !== undefined || manifest.capabilityDeclaration !== undefined)
  )
    fail(
      "INVALID_MANIFEST",
      "The delivery profile needs its own valid entry declaration.",
    );
  const initial = experimental ? manifest.initial! : manifest.entry!;
  const root = await realpath(dirname(resolve(manifestPath)));
  const entries = new Map<string, Declaration>();
  for (const entry of manifest.texts) {
    if (!allDeclared && entry.delivery === null)
      fail('INVALID_MANIFEST', 'An absent authored delivery status requires the explicit delivery policy.');
    if (entries.has(entry.id))
      fail("INVALID_MANIFEST", "The manifest contains a duplicate identifier.");
    if (!allDeclared && entry.delivery === "blocked" && !entry.reason)
      fail("INVALID_MANIFEST", "A blocked text needs a reason.");
    if (selectable(entry) && !entry.situation)
      fail(
        "INVALID_MANIFEST",
        "A selectable text needs a situation description.",
      );
    entries.set(entry.id, entry);
  }
  const declarations = new Set(experimental ? [] : componentDeclarationIds);
  if (manifest.purpose === 'learner-support') {
    for (const id of declarations) {
      if (entries.get(id)?.role !== 'component')
        fail('INVALID_MANIFEST', `The listed component declaration ${id} is missing or does not have the component role.`);
    }
  }
  if (
    entries.get(manifest.foundation)?.role !== "foundation" ||
    (experimental
      ? entries.get(initial)?.role !== "part"
      : entries.get(initial)?.role !== "entry")
  ) {
    fail("INVALID_MANIFEST", "The foundation or entry declaration is invalid.");
  }

  function closure(
    id: string,
    visiting = new Set<string>(),
    result = new Set<string>(),
  ): Set<string> {
    const entry = entries.get(id);
    if (!entry || visiting.has(id))
      fail(
        "INVALID_DEPENDENCY",
        "The method dependencies are missing or circular.",
      );
    if (result.has(id)) return result;
    visiting.add(id);
    for (const dependency of entry.dependencies)
      closure(dependency, visiting, result);
    visiting.delete(id);
    result.add(id);
    return result;
  }
  const bundles = new Map<string, string[]>();
  for (const entry of entries.values()) {
    if (
      (entry.role === "foundation" || entry.role === "entry") &&
      entry.dependencies.length > 0
    ) {
      fail(
        "INVALID_DEPENDENCY",
        "The foundation and entry must not have prerequisites.",
      );
    }
    const ids = [...closure(entry.id)];
    if (selectable(entry)) {
      if (!ids.includes(manifest.foundation))
        fail(
          "INVALID_DEPENDENCY",
          "A method bundle must include the foundation.",
        );
      if (
        entry.role === "part" &&
        !ids.some((id) => entries.get(id)!.role === "parent")
      )
        fail("INVALID_DEPENDENCY", "A part must include a parent.");
    }
    bundles.set(entry.id, ids);
  }
  const operations = [
    ...capabilities,
    ...(experimentProfile === "making-content-intelligible" ? ["content.read"] : []),
    ...(manifest.workspaceInitialisation ? ["workspace.initialise"] : []),
  ];
  const available = (id: string): boolean =>
    bundles.get(id)!.every((key) => {
      const entry = entries.get(key)!;
      // This explicit operator declaration includes drafts and authored blocks without granting tools.
      if (allDeclared) return true;
      return (
        entry.delivery === "ready" &&
        entry.requires.every((operation) => operations.includes(operation))
      );
    });
  if (!available(manifest.foundation) || !available(initial))
    fail(
      "BUNDLE_NOT_READY",
      experimental
        ? "The experimental foundation or initial bundle is not ready for this server."
        : "The foundation or entry is not ready for this server.",
    );

  const texts = new Map<string, PreparedText>();
  let totalSourceBytes = 0;
  for (const entry of entries.values()) {
    if (!available(entry.id)) continue;
    const path = resolve(root, entry.path);
    const target = await realpath(path);
    const rel = relative(root, target);
    if (
      rel === ".." ||
      rel.startsWith(".." + sep) ||
      isAbsolute(rel) ||
      (process.platform === 'win32' ? !samePath(target, path) : target !== path)
    ) {
      fail(
        "UNSAFE_PATH",
        "Method files must be regular files within the bundle without symbolic links.",
      );
    }
    const source = await readBounded(path);
    totalSourceBytes += source.length;
    if (totalSourceBytes > maxBundleBytes)
      fail("INVALID_FILE", "The method bundle exceeds the byte limit.");
    if (sha256(source) !== entry.sourceSha256)
      fail("CONTENT_MISMATCH", "A method file differs from its declared hash.");
    let decoded: string;
    try {
      decoded = new TextDecoder("utf-8", { fatal: true }).decode(source);
    } catch {
      fail("INVALID_TEXT", "A method text is not valid UTF-8.");
    }
    const body = deliveredBody(decoded, entry);
    texts.set(entry.id, {
      id: entry.id,
      version: entry.version,
      sourceSha256: entry.sourceSha256,
      sha256: sha256(body),
      bytes: Buffer.byteLength(body),
      body,
      ...(allDeclared ? { authored: authoredMetadata(decoded) } : {}),
    });
  }
  const releaseIdentity = sha256(rawManifest);
  const base = () => ({
    release: manifest.release,
    releaseIdentity,
    purpose: manifest.purpose,
    source: manifest.source,
    capabilities: [...operations],
    ...(allDeclared ? { deliveryPolicy: manifest.deliveryPolicy } : {}),
    ...(experimental
      ? { capabilityDeclaration: manifest.capabilityDeclaration! }
      : {}),
  });
  const assemble = (ids: string[]) => {
    const prepared = ids.filter(id => !declarations.has(id)).map((id) => ({ ...texts.get(id)! }));
    return {
      ...base(),
      texts: prepared,
      totalBytes: prepared.reduce((n, text) => n + text.bytes, 0),
    };
  };
  const requested = (id: string, expectedRelease: string): Declaration => {
    if (expectedRelease !== releaseIdentity)
      fail('RELEASE_MISMATCH', 'Rediscover support before requesting this release.');
    const entry = entries.get(id);
    if (!entry) fail('UNKNOWN_METHOD', 'The method identifier is not in this release.');
    if (!available(id)) fail('METHOD_UNAVAILABLE', 'This method is unavailable in the running release.');
    return entry;
  };
  return {
    releaseIdentity,
    experimental,
    experimentProfile,
    workspaceInitialisation: manifest.workspaceInitialisation === true,
    surfaces: { ...manifest.surfaces },
    methodItems(): MethodItem[] {
      const ids = [...new Set([manifest.foundation, initial, ...[...entries.values()]
        .filter(entry => selectable(entry) && available(entry.id))
        .map(entry => entry.id)])];
      return ids.map(id => {
        const entry = entries.get(id)!;
        const text = texts.get(id)!;
        // A part's group is the first parent-role text in its dependency closure.
        const parent = entry.role === "part"
          ? bundles.get(id)!.find(dependency => entries.get(dependency)!.role === "parent") : undefined;
        return { id, label: methodLabel(text), version: text.version,
          ...catalogueMetadata(text.authored),
          ...(parent ? { group: methodLabel(texts.get(parent)!) } : {}) };
      });
    },
    discover() {
      const ids = [
        ...new Set([
          ...bundles.get(manifest.foundation)!,
          ...bundles.get(initial)!,
        ]),
      ];
      return {
        ...assemble(ids),
        available: [...entries.values()]
          .filter(
            (entry) =>
              selectable(entry) && available(entry.id),
          )
          .map((entry) => ({
            id: entry.id,
            situation: entry.situation!,
            version: entry.version,
            ...catalogueMetadata(texts.get(entry.id)?.authored),
          })),
      };
    },
    prepare(id: string, expectedRelease: string) {
      requested(id, expectedRelease);
      return assemble(bundles.get(id)!);
    },
    read(id: string, expectedRelease: string) {
      const entry = requested(id, expectedRelease);
      const exits = texts.get(id)!.authored?.exits;
      return { ...assemble(declarations.has(id) ? bundles.get(id)! : [id]), relatedIds: [...new Set([...entry.dependencies,
        ...(Array.isArray(exits) ? exits.filter((exit): exit is string => typeof exit === 'string') : [])])] };
    },
  };
}

export type Catalogue = Awaited<ReturnType<typeof loadCatalogue>>;
