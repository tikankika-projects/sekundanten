import { glob, readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMap, parseDocument } from "yaml";
import { checkMetadata } from "../vendor/public-metadata/checker.mjs";

// The release file is for release preparation only. Retain its selection for stripped
// candidates; the library test checks this fallback against the release file.
export const candidateGlobs = ["methodology/**/*.md"];
const schema = JSON.parse(await readFile(new URL("../vendor/public-metadata/public-metadata.schema.json", import.meta.url), "utf8"));

async function releaseGlobs(root) {
  let globs;
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith("-release.json")) continue;
    const release = JSON.parse(await readFile(resolve(root, entry.name), "utf8"));
    if (release?.schemaVersion !== 1 || !Array.isArray(release.strip?.glob)) continue;
    if (globs !== undefined) throw new Error("Multiple release files");
    globs = release.strip.glob;
  }
  if (globs !== undefined && (!globs.length || globs.some(value => typeof value !== "string" || !value)))
    throw new Error("Invalid release strip.glob");
  return globs;
}

export async function validatePublicMetadata(root = process.cwd(), { mode = process.env.PUBLIC_METADATA_MODE } = {}) {
  const globs = await releaseGlobs(root);
  if (mode === undefined) mode = globs ? "workshop" : "strict";
  if (!["strict", "workshop"].includes(mode))
    throw new Error("PUBLIC_METADATA_MODE must be strict or workshop");
  const paths = new Set();
  for await (const path of glob(globs ?? candidateGlobs, { cwd: root })) paths.add(path);
  if (!paths.size) throw new Error("No method texts match the release strip.glob");
  const errors = [];
  const diagnostics = [];
  const texts = [];
  const publicKeys = new Set(Object.keys(schema.properties));
  const activeSchema = mode === "strict" ? schema : { ...schema, required: [] };
  for (const path of [...paths].sort()) {
    const source = await readFile(resolve(root, path), "utf8");
    const match = /^---\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(source);
    if (!match || match.index !== 0) {
      errors.push(`${path}: missing or unclosed frontmatter`);
      continue;
    }
    const document = parseDocument(match[1], { uniqueKeys: true });
    if (document.errors.length || !isMap(document.contents)) {
      // Report no authored values, which may contain private author notes.
      errors.push(`${path}: invalid frontmatter YAML (mapping and unique keys required)`);
      continue;
    }
    const metadata = document.toJS({ maxAliasCount: 100 });
    const notes = [];
    if (mode === "workshop") {
      const missing = schema.required.filter(key => !Object.hasOwn(metadata, key));
      const ignored = Object.keys(metadata).filter(key => !publicKeys.has(key));
      if (missing.length) notes.push(`missing: ${missing.join(", ")}`);
      if (ignored.length) notes.push(`ignored: ${ignored.join(", ")}`);
    }
    const value = mode === "strict" ? metadata
      : Object.fromEntries(Object.entries(metadata).filter(([key]) => publicKeys.has(key)));
    for (const { path: key, keyword } of checkMetadata(activeSchema, value).errors)
      notes.push(`${key} ${keyword}`);
    // Mirror the manifest version grammar in src/catalogue.ts:31. Public
    // releases must not carry reading notes in this otherwise free schema field.
    if (typeof metadata.version === "string"
        && !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(metadata.version))
      notes.push("$.version catalogue pattern");
    texts.push({ path, metadata, notes });
  }
  const ids = new Set(texts.map(({ metadata }) => metadata.id).filter(id => typeof id === "string" && id));
  for (const { path, metadata, notes } of texts) {
    if (typeof metadata.parent === "string" && !ids.has(metadata.parent)) notes.push("$.parent membership");
    if (Array.isArray(metadata.exits)) metadata.exits.forEach((id, index) => {
      if (typeof id === "string" && !ids.has(id)) notes.push(`$.exits[${index}] membership`);
    });
    if (notes.length) (mode === "strict" ? errors : diagnostics).push(`${path}: ${notes.join("; ")}`);
  }
  return { mode, fileCount: paths.size, errors, diagnostics };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await validatePublicMetadata();
    console.log(`public metadata: mode=${result.mode}; files=${result.fileCount}; errors=${result.errors.length}; reports=${result.diagnostics.length}`);
    for (const line of result.diagnostics) console.log(line);
    for (const line of result.errors) console.error(line);
    if (result.errors.length) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
