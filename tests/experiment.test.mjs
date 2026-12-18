import { testTime } from './time.mjs';
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { fixtureTemporaryParent } from "../tools/fixture-directory.mjs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { loadCatalogue } from "../dist/catalogue.js";
import { pinSelectedSource } from "../dist/selected-source.js";
import { diagnosticFile, cleanupAfterTest, checkoutDiagnostics, methodReply, expectedBody, fixture, hash } from "./helpers.mjs";

async function sourceFixture(t, bytes = "Constructed course text.\r\nObservation is separate from inference.\r\n") {
  const root = await realpath(await mkdtemp(join(await fixtureTemporaryParent(), "sekundanten-source-test-")));
  cleanupAfterTest(t, () => rm(root, { recursive: true, force: true }));
  const source = join(root, "content.md");
  await writeFile(source, bytes);
  return { root, source, bytes };
}

test("selected source preserves exact UTF-8 wording, BOM, scope and stable identity", async (t) => {
  const f = await sourceFixture(t, "\ufeff# Källa\r\n\r\nActual wording.\n");
  const selected = await pinSelectedSource(f.source, "Constructed source, revision A");
  const delivered = await selected.read();
  assert.equal(delivered.body, f.bytes);
  assert.equal(delivered.sha256, hash(f.bytes));
  assert.equal(delivered.bytes, Buffer.byteLength(f.bytes));
  assert.equal(delivered.selection, "whole-file");
  assert.equal(delivered.status, "available");
  assert.deepEqual(selected.metadata, (await pinSelectedSource(f.source, delivered.origin)).metadata);
  assert.notEqual((await pinSelectedSource(f.source, "Different origin")).metadata.identity, delivered.identity);
});

test("empty, missing and changed source remain distinct and stale wording is never returned", async (t) => {
  const f = await sourceFixture(t, "");
  const selected = await pinSelectedSource(f.source, "Empty constructed source");
  assert.deepEqual(await selected.read(), { ...selected.metadata, status: "empty", body: "" });
  await writeFile(f.source, "Changed");
  await assert.rejects(selected.read(), { code: "SOURCE_CHANGED" });
  await rm(f.source);
  await assert.rejects(selected.read(), { code: "SOURCE_MISSING" });
  await assert.rejects(pinSelectedSource(f.source, "Missing"), { code: "SOURCE_MISSING" });
});

test("source reader refuses invalid UTF-8, oversized files, unsupported formats and links", { skip: process.platform === 'win32' }, async (t) => {
  const f = await sourceFixture(t, Buffer.from([0xff]));
  await assert.rejects(pinSelectedSource(f.source, "Constructed"), { code: "SOURCE_INVALID" });
  await writeFile(f.source, Buffer.alloc(1024 * 1024 + 1));
  await assert.rejects(pinSelectedSource(f.source, "Constructed"), { code: "SOURCE_INVALID" });
  const link = join(f.root, "linked.md");
  await symlink(f.source, link);
  await assert.rejects(pinSelectedSource(link, "Constructed"), { code: "SOURCE_INVALID" });
  await assert.rejects(pinSelectedSource(join(f.root, "unsupported.pdf"), "Constructed"), { code: "SOURCE_INVALID" });
});

test("experiment uses a separate initial declaration without weakening product readiness or identity checks", async (t) => {
  const f = await fixture();
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  f.manifest.purpose = "experiment";
  delete f.manifest.entry;
  f.manifest.initial = "part";
  f.manifest.capabilityDeclaration = "EXPERIMENT. No saving or assessment.";
  f.manifest.texts = f.manifest.texts.filter((x) => x.id !== "entry");
  await f.save();
  await assert.rejects(loadCatalogue(f.path), { code: "PROFILE_MISMATCH" });
  const catalogue = await loadCatalogue(f.path, "experiment");
  assert.deepEqual(catalogue.discover().texts.map((x) => x.id), ["foundation", "parent", "part"]);
  assert.equal(catalogue.discover().purpose, "experiment");
  assert.equal(catalogue.prepare("part", catalogue.releaseIdentity).capabilityDeclaration, f.manifest.capabilityDeclaration);
  assert.throws(() => catalogue.prepare("part", "stale"), { code: "RELEASE_MISMATCH" });
  await writeFile(join(f.bundle, "part.md"), "Different source");
  await assert.rejects(loadCatalogue(f.path, "experiment"), { code: "CONTENT_MISMATCH" });
  f.manifest.texts[0].delivery = "blocked";
  f.manifest.texts[0].reason = "Not ready";
  await f.save();
  await assert.rejects(loadCatalogue(f.path, "experiment"), { code: "BUNDLE_NOT_READY" });
});

test("authored experiment launches over stdio and supplies actual source with complete verified methods", { skip: !existsSync("methodology/foundation.md") }, async (t) => {
  const f = await sourceFixture(t);
  const logDir = await checkoutDiagnostics(t, "experiment-test");
  const client = new Client({ name: "sekundanten-experiment-test", version: "1" });
  cleanupAfterTest(t, () => client.close(), 'close');
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [resolve("dist/index.js"), "--experiment", "making-content-intelligible", "--source", f.source,
      "--source-origin", "Constructed test source, revision A", "--log-dir", logDir],
    cwd: process.cwd(), stderr: "pipe", env: { ...process.env, SEKUNDANTEN_STATE_DIR: join(f.root, "state") },
  }));
  const tools = (await client.listTools()).tools;
  assert.deepEqual(tools.map((x) => x.name), ["support_discover", "support_prepare", "method_read_sek", "content_read"]);
  for (const name of ['next_step_sek', 'ai_requests_read_sek', 'memos_read_sek', 'memo_add_sek', 'ai_request_done_sek', 'ai_request_drop_sek'])
    assert.equal((await client.callTool({ name, arguments: {} })).isError, true);
  assert.deepEqual(tools[3].inputSchema.properties, {});
  assert.equal(tools[3].inputSchema.additionalProperties, false);
  const discovery = methodReply(await client.callTool({ name: "support_discover", arguments: {} }));
  assert.deepEqual(discovery.texts.map((x) => x.id), ["foundation", "appropriation", "making-sense"]);
  assert.equal(discovery.purpose, "experiment");
  assert.match(discovery.capabilityDeclaration, /cannot save learner work/);
  const result = await client.callTool({ name: "content_read", arguments: {} });
  assert.equal(result.structuredContent.ok, true);
  assert.equal(result.structuredContent.selectedContent.body, f.bytes);
  assert.equal(result.structuredContent.selectedContent.sha256, hash(f.bytes));
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  const manifest = JSON.parse(await readFile("experiment-manifest.json", "utf8"));
  const optional = methodReply(await client.callTool({ name: "support_prepare", arguments: {
    id: "judging-claims", releaseIdentity: discovery.releaseIdentity,
  } }));
  assert.deepEqual(optional.texts.map((x) => x.id), ["foundation", "omdome", "judging-claims"]);
  assert.deepEqual(optional.selectedSource, discovery.selectedSource);
  assert.equal(optional.capabilityDeclaration, discovery.capabilityDeclaration);
  for (const text of [...result.structuredContent.texts, ...optional.texts]) {
    const declaration = manifest.texts.find((x) => x.id === text.id);
    const bytes = await readFile(declaration.path);
    const source = bytes.toString("utf8");
    const expected = expectedBody(source);
    assert.equal(text.sourceSha256, hash(bytes));
    assert.equal(text.sourceSha256, declaration.sourceSha256);
    assert.equal(text.body, expected);
    assert.equal(text.sha256, hash(text.body));
    assert.equal(text.bytes, Buffer.byteLength(text.body));
  }
  const arbitrary = await client.callTool({ name: "content_read", arguments: { path: "/unselected.md" } });
  assert.equal(arbitrary.isError, true);
  await writeFile(f.source, "Different revision");
  const changed = (await client.callTool({ name: "content_read", arguments: {} })).structuredContent;
  assert.equal(changed.ok, false);
  assert.equal(changed.code, "SOURCE_CHANGED");
  assert.equal(changed.selectedContent, undefined);
  assert.equal(changed.texts, undefined);
  await rm(f.source);
  const missing = (await client.callTool({ name: "content_read", arguments: {} })).structuredContent;
  assert.equal(missing.code, "SOURCE_MISSING");
  const logs = await readFile(await diagnosticFile(logDir), "utf8");
  assert.doesNotMatch(logs, /Constructed|Observation|Different revision|origin|selectedSource|body|content.md/);
  assert.deepEqual((await loadCatalogue("method-manifest.json")).discover().available.map((x) => x.id),
    JSON.parse(await readFile("method-manifest.json", "utf8")).texts.filter(text => !["foundation", "entry"].includes(text.id)).map(text => text.id));
});


test("a named pipe is rejected promptly rather than waiting for a writer", { skip: process.platform === 'win32' }, async (t) => {
  const f = await sourceFixture(t);
  await rm(f.source);
  await promisify(execFile)("mkfifo", [f.source]);
  const moduleUrl = new URL("../dist/selected-source.js", import.meta.url).href;
  const code = `import { pinSelectedSource } from ${JSON.stringify(moduleUrl)}; try { await pinSelectedSource(process.argv[1], "Constructed pipe"); process.exitCode = 2; } catch (error) { console.log(error.code); }`;
  const result = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", code, f.source], { timeout: testTime(3000) });
  assert.equal(result.stdout.trim(), "SOURCE_INVALID");
});
