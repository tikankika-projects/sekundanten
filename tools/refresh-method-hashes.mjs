import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isMap, isScalar, parseDocument } from "yaml";
import { loadCatalogue } from "../dist/catalogue.js";
import { loadLibrary, regularBytes } from "../dist/library.js";

const manifestNames = [
  "method-manifest.json",
  "experiment-manifest.json",
  "reviewing-text-experiment-manifest.json",
  "workspace-init-experiment-manifest.json",
];
const manifestProfiles = [
  "production",
  "making-content-intelligible",
  "reviewing-and-reworking-text",
  "reviewing-and-reworking-text",
];

async function validateDeclarations(root, outputs, sources) {
  const created = await mkdtemp(resolve(tmpdir(), "method-hashes-"));
  try {
    // Resolve the tool's own scratch directory before the Windows no-alias checks.
    const temporary = await realpath(created);
    // The loaders read from disk. Give them the computed declarations and a
    // separate source tree, never the repository's still-stale declarations.
    await cp(resolve(root, "methodology"), resolve(temporary, "methodology"), { recursive: true });
    for (const path of sources.keys()) {
      const source = resolve(root, path);
      const name = relative(root, source);
      if (name === ".." || name.startsWith(".." + sep) || isAbsolute(name))
        throw new Error("Source outside the library");
      if (name.startsWith("methodology" + sep)) continue;
      const target = resolve(temporary, name);
      await mkdir(dirname(target), { recursive: true });
      await cp(source, target);
    }
    for (const { path, result } of outputs)
      await writeFile(resolve(temporary, relative(root, path)), result);
    await loadLibrary(temporary);
    for (const [index, name] of manifestNames.entries())
      await loadCatalogue(resolve(temporary, name), manifestProfiles[index]);
  } finally {
    await rm(created, { recursive: true, force: true });
  }
}

function sourceMetadata(bytes) {
  const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const match = /^---\r?\n([\s\S]*?)^---(?:\r?\n|$)/m.exec(source);
  if (!match || match.index !== 0) throw new Error("Missing frontmatter");
  const raw = match[1];
  const document = parseDocument(raw);
  if (document.errors.length || !isMap(document.contents)) throw new Error("Invalid frontmatter");
  const values = document.contents.items.map(pair => {
    if (!isScalar(pair.key) || typeof pair.key.value !== "string") throw new Error("Invalid frontmatter key");
    // The inventory mirrors the first value line verbatim, trimmed, rather than
    // decoded YAML: quotes and flow collections remain; block collections are empty.
    const value = /^:[ \t]*([^\r\n]*)/.exec(raw.slice(pair.key.range[1]));
    if (!value) throw new Error("Invalid frontmatter value");
    return [pair.key.value, value[1].trim()];
  });
  const version = document.get("version");
  if (typeof version !== "string" || !version) throw new Error("Missing version");
  return {
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    frontmatter: Object.fromEntries(values),
    frontmatterSource: raw,
    version,
  };
}

async function jsonFile(root, name) {
  const path = resolve(root, name);
  const source = await readFile(path, "utf8");
  const value = JSON.parse(source);
  // YAML supplies source ranges for JSON values, allowing unrelated formatting
  // and the final newline to remain byte-identical.
  const document = parseDocument(source);
  if (document.errors.length) throw new Error("Invalid JSON");
  const edits = [];
  const indent = /^([ \t]+)"/m.exec(source)?.[1] ?? "";
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  return {
    value,
    replace(keys, replacement) {
      const node = document.getIn(keys, true);
      if (!node?.range) throw new Error("Missing declaration field");
      // Comparing serialised values also checks the frontmatter key order.
      if (JSON.stringify(node.toJSON()) === JSON.stringify(replacement)) return;
      const [start, end] = node.range;
      const prefix = /^[ \t]*/.exec(source.slice(source.lastIndexOf("\n", start - 1) + 1, start))[0];
      const text = JSON.stringify(replacement, null, indent).replaceAll("\n", newline + prefix);
      edits.push({ start, end, text });
    },
    remove(keys) {
      const parent = document.getIn(keys.slice(0, -1), true);
      if (!isMap(parent)) throw new Error("Missing declaration object");
      const index = parent.items.findIndex(pair => isScalar(pair.key) && pair.key.value === keys.at(-1));
      if (index < 0) return;
      const pair = parent.items[index], next = parent.items[index + 1], previous = parent.items[index - 1];
      let start = pair.key.range[0], end = pair.value.range[1];
      if (next) {
        const line = source.lastIndexOf("\n", start - 1) + 1;
        const followingLine = source.lastIndexOf("\n", next.key.range[0] - 1) + 1;
        if (followingLine > line && /^[ \t]*$/.test(source.slice(line, start))) {
          start = line; end = followingLine;
        } else end = next.key.range[0];
      } else if (previous) start = previous.value.range[1];
      edits.push({ start, end, text: "" });
    },
    output() {
      let result = source;
      for (const { start, end, text } of edits.sort((a, b) => b.start - a.start))
        result = result.slice(0, start) + text + result.slice(end);
      return { path, source, result };
    },
  };
}

export async function refreshMethodHashes(root = process.cwd()) {
  root = await realpath(root);
  const inventory = await jsonFile(root, "method-library-inventory.json");
  const manifests = [];
  for (const name of manifestNames) manifests.push(await jsonFile(root, name));
  const sources = new Map();
  async function metadata(path) {
    if (!sources.has(path)) sources.set(path, sourceMetadata(await regularBytes(resolve(root, path))));
    return sources.get(path);
  }
  for (const [index, entry] of inventory.value.files.entries()) {
    const source = await metadata(entry.path);
    // Mirror loadLibrary's required authored fields and raw-line comparison
    // in src/library.ts, rather than accepting YAML-only key spellings.
    for (const key of ["version", "status"]) {
      const actual = source.frontmatterSource.split("\n").find(line => line.startsWith(key + ":"))?.slice(key.length + 1).trim();
      if (!source.frontmatter[key] || actual !== source.frontmatter[key])
        throw new Error("Missing or incompatible authored metadata");
    }
    for (const key of ["bytes", "sha256", "frontmatter"])
      inventory.replace(["files", index, key], source[key]);
  }
  for (const manifest of manifests) {
    for (const [index, text] of manifest.value.texts.entries()) {
      const source = await metadata(text.path);
      // Mirror deliveredBody's raw-line reader and manifestSchema's version
      // regex in src/catalogue.ts; the written value must satisfy both.
      const versions = source.frontmatterSource.split(/\r?\n/).filter(line => /^version:/.test(line));
      const version = versions[0]?.replace(/^version:\s*/, "").replace(/^(["'])(.*)\1$/, "$2");
      if (versions.length !== 1 || version !== source.version || !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(version))
        throw new Error("Incompatible manifest version");
      manifest.replace(["texts", index, "sourceSha256"], source.sha256);
      manifest.replace(["texts", index, "version"], version);
      if (manifest.value.deliveryPolicy === 'all-declared') {
        // Stripped authored observations must not survive in the public declaration.
        // Experimental readiness decisions remain untouched.
        if (!Object.hasOwn(source.frontmatter, 'delivery'))
          manifest.replace(["texts", index, "delivery"], null);
        if (!Object.hasOwn(source.frontmatter, 'delivery_reason'))
          manifest.remove(["texts", index, "reason"]);
      }
    }
  }
  // Read and validate every listed source before writing any declaration.
  const outputs = [inventory, ...manifests].map(file => file.output());
  await validateDeclarations(root, outputs, sources);
  for (const { path, source, result } of outputs)
    if (result !== source) await writeFile(path, result);
}

const invoked = process.argv[1] && await realpath(resolve(process.argv[1])).catch(() => undefined);
if (invoked === await realpath(fileURLToPath(import.meta.url))) {
  try { await refreshMethodHashes(); }
  catch {
    console.error("The method hashes could not be refreshed. Check the declarations and source frontmatter.");
    process.exitCode = 1;
  }
}
