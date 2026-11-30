import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { stringify } from "yaml";

// The tree determines the default mode; an explicit mode overrides it.
// The permissive mode reports unfinished metadata without changing a delivery declaration.
const validate = async (...args) =>
  (await import("../tools/validate-public-metadata.mjs")).validatePublicMetadata(...args);
const valid = {
  id: "sample", title: "Sample method", kind: "component", version: "0.1.0",
  status: "draft", language: "en-GB", updated: "2024-02-29",
  author: "Example Author", summary: "A fabricated method for validation.",
};

function environmentMode(t, mode) {
  const previous = process.env.PUBLIC_METADATA_MODE;
  const set = value => {
    if (value === undefined) delete process.env.PUBLIC_METADATA_MODE;
    else process.env.PUBLIC_METADATA_MODE = value;
  };
  t.after(() => set(previous));
  set(mode);
}

async function candidate(t, metadata = valid, raw) {
  const root = await mkdtemp(join(tmpdir(), "public-metadata-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await text(root, "methodology/sample.md", metadata, raw);
  return root;
}

async function text(root, path, metadata, raw) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), `---\n${raw ?? stringify(metadata)}---\n\n# Fabricated method\n`);
}

test("strict: one valid stripped text passes without a release file", async t => {
  const result = await validate(await candidate(t), { mode: "strict" });
  assert.equal(result.fileCount, 1);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.diagnostics, []);
});

for (const [name, change, expected] of [
  ["missing required key", value => { delete value.title; }, "$.title required"],
  ["phrase status", value => { value.status = "first draft"; }, "$.status pattern"],
  ["status with reading notes", value => { value.status = "draft, read by the owner 30 September"; }, "$.status pattern"],
  ["version with reading notes", value => { value.version = "0.1.0 read for release"; }, "$.version catalogue pattern"],
  ["multi-line summary", value => { value.summary = "First line\nSecond line"; }, "$.summary pattern"],
  ["impossible date", value => { value.updated = "2025-02-29"; }, "$.updated format"],
  ["unknown key", value => { value.internal = "private notes"; }, "$.internal additionalProperties"],
  ["unknown parent", value => { value.parent = "absent"; }, "$.parent membership"],
  ["unknown exit", value => { value.exits = ["sample", "absent"]; }, "$.exits[1] membership"],
  ["invalid language", value => { value.language = "English UK"; }, "$.language pattern"],
  ["empty title", value => { value.title = ""; }, "$.title minLength"],
  ["non-string exits", value => { value.exits = [7]; }, "$.exits[0] type"],
  ["non-array references", value => { value.references = "Published work"; }, "$.references type"],
]) {
  test(`strict refuses ${name}`, async t => {
    const metadata = structuredClone(valid);
    change(metadata);
    const result = await validate(await candidate(t, metadata), { mode: "strict" });
    assert(result.errors.some(error => error.includes(expected)), JSON.stringify(result));
  });
}

test("strict refuses duplicate YAML keys before schema validation", async t => {
  const root = await candidate(t, valid, stringify(valid) + "title: Repeated\n");
  const result = await validate(root, { mode: "strict" });
  assert(result.errors.some(error => error.includes("frontmatter YAML")));
});

for (const raw of [null, "---\ntitle: unfinished\n", "---\n- sequence\n---\n"]) {
  test(`strict refuses ${raw === null ? "absent" : raw.includes("sequence") ? "non-mapping" : "unclosed"} frontmatter`, async t => {
    const root = await candidate(t);
    await writeFile(join(root, "methodology/sample.md"), raw ?? "# No frontmatter\n");
    const result = await validate(root, { mode: "strict" });
    assert(result.errors.some(error => error.includes("frontmatter")));
  });
}

test("strict membership uses ids across the selected set, including optional arrays", async t => {
  const root = await candidate(t, { ...valid, parent: "other", exits: ["other", "sample", "other"], references: ["Published source"] });
  await text(root, "methodology/nested/other.md", { ...valid, id: "other", exits: [] });
  const result = await validate(root, { mode: "strict" });
  assert.equal(result.fileCount, 2);
  assert.deepEqual(result.errors, []);
});

test("the release strip glob selects the whole set and deduplicates overlapping globs", async t => {
  const root = await candidate(t);
  await text(root, "extra/other.md", { ...valid, id: "other", parent: "sample" });
  await text(root, "excluded/invalid.md", {});
  await writeFile(join(root, "sample-release.json"), JSON.stringify({ schemaVersion: 1, strip: { glob: ["methodology/**/*.md", "extra/*.md", "extra/**/*.md"] } }));
  const result = await validate(root, { mode: "strict" });
  assert.equal(result.fileCount, 2);
  assert.deepEqual(result.errors, []);
});

test("strict fails when the shipped set is empty", async t => {
  const root = await candidate(t);
  await rm(join(root, "methodology"), { recursive: true });
  await assert.rejects(validate(root, { mode: "strict" }), /No method texts/);
});

test("invalid mode fails closed", async t => {
  await assert.rejects(validate(await candidate(t), { mode: "strcit" }), /PUBLIC_METADATA_MODE/);
});

test("a candidate without a release file defaults to strict and refuses phrase status", async t => {
  environmentMode(t, undefined);
  const result = await validate(await candidate(t, { ...valid, status: "first draft" }));
  assert.equal(result.mode, "strict");
  assert(result.errors.some(error => error.includes("$.status pattern")));
});

test("a renamed release file selects the permissive default", async t => {
  environmentMode(t, undefined);
  const root = await candidate(t, { ...valid, status: "first draft" });
  await writeFile(join(root, "sample-release.json"), JSON.stringify({ schemaVersion: 1, strip: { glob: ["methodology/**/*.md"] } }));
  const result = await validate(root);
  assert.equal(result.mode, "workshop");
  assert.deepEqual(result.errors, []);
  assert(result.diagnostics.some(line => line.includes("$.status pattern")));
});

test("explicit strict overrides the tree and an explicit permissive mode overrides the environment", async t => {
  environmentMode(t, "strict");
  const root = await candidate(t, { ...valid, status: "first draft" });
  await writeFile(join(root, "sample-release.json"), JSON.stringify({ schemaVersion: 1, strip: { glob: ["methodology/**/*.md"] } }));
  const strict = await validate(root);
  assert.equal(strict.mode, "strict");
  assert(strict.errors.some(error => error.includes("$.status pattern")));
  const workshop = await validate(root, { mode: "workshop" });
  assert.equal(workshop.mode, "workshop");
  assert.deepEqual(workshop.errors, []);
});

for (const mode of ["", "strcit"]) {
  test(`invalid environment mode ${JSON.stringify(mode)} fails closed`, async t => {
    environmentMode(t, mode);
    await assert.rejects(validate(await candidate(t)), /PUBLIC_METADATA_MODE/);
  });
}

test("multiple matching release files fail closed even with an explicit mode", async t => {
  const root = await candidate(t);
  for (const name of ["first-release.json", "second-release.json"])
    await writeFile(join(root, name), JSON.stringify({ schemaVersion: 1, strip: { glob: ["methodology/**/*.md"] } }));
  await assert.rejects(validate(root, { mode: "strict" }), /Multiple release files/);
});

test("malformed release JSON fails closed", async t => {
  const root = await candidate(t);
  await writeFile(join(root, "sample-release.json"), "{");
  await assert.rejects(validate(root, { mode: "strict" }), SyntaxError);
});

test("release discovery ignores directories and declarations with a different shape", async t => {
  environmentMode(t, undefined);
  const root = await candidate(t);
  await mkdir(join(root, "directory-release.json"));
  await writeFile(join(root, "other-release.json"), JSON.stringify({ schemaVersion: 2, strip: { glob: [] } }));
  await writeFile(join(root, "unrelated-release.json"), JSON.stringify({ schemaVersion: 1 }));
  assert.equal((await validate(root)).mode, "strict");
});

test("the permissive mode reports versions outside the catalogue form", async t => {
  const result = await validate(await candidate(t, { ...valid, version: "0.1.0 reading notes" }), { mode: "workshop" });
  assert.deepEqual(result.errors, []);
  assert(result.diagnostics.some(line => line.includes("$.version catalogue pattern")));
});

test("the permissive mode reports missing keys and unfinished public values without failing", async t => {
  const root = await candidate(t, { kind: "component", internal: "private notes", status: "first draft", parent: "absent" });
  const result = await validate(root, { mode: "workshop" });
  assert.deepEqual(result.errors, []);
  const report = result.diagnostics.join("\n");
  assert.match(report, /missing: id, title/);
  assert.match(report, /ignored: internal/);
  assert.match(report, /\$\.status pattern/);
  assert.match(report, /\$\.parent membership/);
  assert.doesNotMatch(report, /additionalProperties|required/);
});

test("the current method library validates in the selected public metadata mode", async t => {
  let release;
  for (const entry of await readdir(process.cwd(), { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith("-release.json")) continue;
    const value = JSON.parse(await readFile(entry.name, "utf8"));
    if (value?.schemaVersion === 1 && Array.isArray(value.strip?.glob)) {
      assert.equal(release, undefined, "Multiple release files");
      release = value;
    }
  }
  if (release) {
    const { candidateGlobs } = await import("../tools/validate-public-metadata.mjs");
    assert.deepEqual(release.strip.glob, candidateGlobs, "Update the candidate selection when strip.glob changes");
  }
  const result = await validate(process.cwd());
  assert.equal(result.mode, process.env.PUBLIC_METADATA_MODE ?? (release ? "workshop" : "strict"));
  t.diagnostic(`public metadata: mode=${result.mode}; files=${result.fileCount}; errors=${result.errors.length}; reports=${result.diagnostics.length}`);
  for (const line of result.diagnostics) t.diagnostic(line);
  assert.deepEqual(result.errors, []);
});

test("shipped metadata code contains no private release terms", async t => {
  const releases = [];
  for (const entry of await readdir(process.cwd(), { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith("-release.json")) continue;
    const value = JSON.parse(await readFile(entry.name, "utf8"));
    if (value?.schemaVersion === 1 && Array.isArray(value.strip?.glob)) releases.push({ name: entry.name, value });
  }
  if (!releases.length) return t.skip("No private release declaration in this tree");
  assert.equal(releases.length, 1);
  const { name, value } = releases[0];
  for (const path of ["tools/validate-public-metadata.mjs", "tests/public-metadata.test.mjs"]) {
    const source = (await readFile(path, "utf8")).toLowerCase();
    for (const term of [name, ...value.gates.internal_terms])
      assert(!source.includes(term.toLowerCase()), `${path}: contains a private release term`);
  }
});
