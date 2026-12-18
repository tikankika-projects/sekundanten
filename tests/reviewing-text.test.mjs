import { testTime } from './time.mjs';
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile, symlink, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { loadCatalogue } from "../dist/catalogue.js";
import { createServer } from "../dist/server.js";
import { Diagnostics } from "../dist/diagnostics.js";
import { diagnosticFile, cleanupAfterTest, methodReply, checkoutDiagnostics, expectedBody, hash, serviceEnvironment } from "./helpers.mjs";
import { verifyMethodLibrary } from "../tools/verify-method-library.mjs";

const profile = "reviewing-and-reworking-text";
const manifestPath = "reviewing-text-experiment-manifest.json";
const run = promisify(execFile);
const localDirectory = t => checkoutDiagnostics(t, "reviewing-test");
async function refused(t, args, code = "INVALID_EXPERIMENT") {
  await assert.rejects(run(process.execPath, [resolve("dist/index.js"), ...args], { timeout: testTime(15000), env: await serviceEnvironment(t) }), (error) => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, "");
    assert.match(error.stderr, new RegExp(code));
    return true;
  });
}
test("both explicit profiles refuse invalid, incomplete and mixed launch arguments", { skip: process.platform === 'win32' }, async (t) => {
  const logDir = await localDirectory(t);
  const source = join(logDir, "fabricated.md");
  await writeFile(source, "Fabricated observation.");
  for (const args of [
    ["--workspace-parent", logDir],
    ["--experiment", "making-content-intelligible", "--source", source, "--source-origin", "Fabricated", "--log-dir", logDir, "--workspace-parent", logDir],
    ["--experiment", profile, "--log-dir", logDir, "--workspace-parent", ""],
    ["--experiment", ""],
    ["--experiment", "unknown", "--log-dir", logDir],
    ["--experiment", profile],
    ["--experiment", profile, "--log-dir", logDir, "--source", source],
    ["--experiment", profile, "--log-dir", logDir, "--source-origin", ""],
    ["--experiment", profile, "--log-dir", logDir, "--bundle", "method-manifest.json"],
    ["--experiment", profile, "--log-dir", logDir, "--bundle", ""],
    ["--experiment", profile, "--log-dir", process.cwd()],
    ["--experiment", "making-content-intelligible"],
    ["--experiment", "making-content-intelligible", "--log-dir", logDir, "--source", source],
    ["--experiment", "making-content-intelligible", "--log-dir", logDir, "--source-origin", "Fabricated"],
    ["--experiment", "making-content-intelligible", "--source", source, "--source-origin", "Fabricated"],
    ["--experiment", "making-content-intelligible", "--source", source, "--source-origin", "Fabricated", "--log-dir", logDir, "--bundle", "method-manifest.json"],
  ]) await refused(t, args, args.some((arg, index) => ["--bundle", "--workspace-parent"].includes(arg) && args[index + 1] === "") ? "INCOMPATIBLE_OPTIONS" : args.includes(process.cwd()) ? "DIAGNOSTICS_LOCATION_INVALID" : "INVALID_EXPERIMENT");
  await refused(t, ["--source", source], "EXPERIMENT_REQUIRED");
  await refused(t, ["--source-origin", ""], "EXPERIMENT_REQUIRED");
  await refused(t, ["--experiment", "making-content-intelligible", "--source", join(logDir, "missing.md"), "--source-origin", "Fabricated", "--log-dir", logDir], "SOURCE_MISSING");
  const alias = join(logDir, "alias");
  await symlink(logDir, alias);
  await refused(t, ["--experiment", profile, "--log-dir", join(alias, "new-log")], "DIAGNOSTICS_LOCATION_INVALID");
});

test("explicit catalogue and server contracts separate sourceless delivery from selected content", async (t) => {
  const catalogue = await loadCatalogue(manifestPath, profile);
  const old = await loadCatalogue("experiment-manifest.json", "making-content-intelligible");
  await assert.rejects(loadCatalogue(manifestPath), { code: "PROFILE_MISMATCH" });
  await assert.rejects(loadCatalogue(manifestPath, "experiment"), { code: "PROFILE_MISMATCH" });
  await assert.rejects(loadCatalogue("experiment-manifest.json", profile), { code: "PROFILE_MISMATCH" });
  assert.deepEqual(catalogue.discover().capabilities, ["method.discover", "method.prepare"]);
  assert.deepEqual(old.discover().capabilities, ["method.discover", "method.prepare", "content.read"]);
  const diagnostics = new Diagnostics(await localDirectory(t));
  const identity = { name: "sekundanten", version: "test", build: "a".repeat(64) };
  assert.throws(() => createServer(catalogue, diagnostics, identity), /exact source contract/);
  assert.throws(() => createServer(catalogue, diagnostics, identity, { profile, selectedSource: {} }), /exact source contract/);
  assert.throws(() => createServer(old, diagnostics, identity, { profile: "making-content-intelligible" }), /exact source contract/);
  assert.throws(() => createServer(catalogue, diagnostics, identity, { profile: "making-content-intelligible", selectedSource: {} }), /exact source contract/);
});

test("authored text review over real SDK stdio delivers exact complete companions and changed-question methods without learner inputs", async (t) => {
  const logDir = await localDirectory(t);
  const client = new Client({ name: "sekundanten-reviewing-transport-test", version: "1" });
  cleanupAfterTest(t, () => client.close(), 'close');
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [resolve("dist/index.js"), "--experiment", profile, "--log-dir", join(logDir, "new-log")],
    cwd: process.cwd(), stderr: "pipe", env: { ...process.env, SEKUNDANTEN_STATE_DIR: join(logDir, "state") },
  }));
  const tools = (await client.listTools()).tools;
  assert.deepEqual(tools.map((tool) => tool.name), ["support_discover", "support_prepare", "method_read_sek"]);
  for (const name of ['next_step_sek', 'ai_requests_read_sek', 'memos_read_sek', 'memo_add_sek', 'ai_request_done_sek', 'ai_request_drop_sek'])
    assert.equal((await client.callTool({ name, arguments: {} })).isError, true);
  assert.deepEqual(tools[0].inputSchema.properties, {});
  assert.deepEqual(Object.keys(tools[1].inputSchema.properties), ["id", "releaseIdentity", "course"]);
  assert.deepEqual(tools[1].inputSchema.required, ["id", "releaseIdentity"]);
  assert.deepEqual(tools[2].inputSchema, tools[1].inputSchema);
  for (const tool of tools) assert.equal(tool.inputSchema.additionalProperties, false);
  const discoveryResult = await client.callTool({ name: "support_discover", arguments: {} });
  const discovery = methodReply(discoveryResult);
  assert.equal(discovery.ok, true);
  assert.equal(discovery.diagnostics.status, "recorded");
  const build = JSON.parse(await readFile("dist/build.json", "utf8"));
  assert.deepEqual(discovery.server, build);
  assert.equal(discovery.purpose, "experiment");
  assert.equal(discovery.releaseIdentity, hash(await readFile(manifestPath)));
  assert.deepEqual(discovery.texts.map((text) => text.id), ["foundation", "omdome", "appropriation", "evaluative-judgement", "reviewing-and-reworking-text"]);
  assert.equal(discovery.selectedSource, undefined);
  assert.equal(discovery.selectedContent, undefined);
  assert.match(discovery.capabilityDeclaration, /Host\/provider conversation/);
  assert.match(discovery.capabilityDeclaration, /proposed edit is not accepted or saved/);
  const expectedBundles = {
    "reviewing-and-reworking-text": ["foundation", "omdome", "appropriation", "evaluative-judgement", "reviewing-and-reworking-text"],
    "evaluative-judgement": ["foundation", "omdome", "appropriation", "evaluative-judgement"],
    "making-sense": ["foundation", "appropriation", "making-sense"],
    "judging-claims": ["foundation", "omdome", "judging-claims"],
  };
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const results = [discoveryResult];
  for (const [id, ids] of Object.entries(expectedBundles)) {
    assert.ok(discovery.available.some((entry) => entry.id === id));
    const result = await client.callTool({ name: "support_prepare", arguments: { id, releaseIdentity: discovery.releaseIdentity } });
    assert.equal(methodReply(result).ok, true);
    assert.deepEqual(methodReply(result).texts.map((text) => text.id), ids);
    results.push(result);
  }
  for (const result of results) {
    const value = methodReply(result);
    assert.deepEqual(result.content, [{ type: "text", text: JSON.stringify(value) }]);
    assert.equal(value.releaseIdentity, discovery.releaseIdentity);
    assert.equal(value.capabilityDeclaration, discovery.capabilityDeclaration);
    assert.deepEqual(value.server, build);
    assert.equal(value.totalBytes, value.texts.reduce((sum, text) => sum + text.bytes, 0));
    for (const text of value.texts) {
      const declaration = manifest.texts.find((entry) => entry.id === text.id);
      const source = await readFile(declaration.path);
      const raw = source.toString("utf8");
      const expected = expectedBody(raw);
      assert.equal(text.body, expected);
      assert.equal(text.sourceSha256, hash(source));
      assert.equal(text.sourceSha256, declaration.sourceSha256);
      assert.equal(text.sha256, hash(text.body));
      assert.equal(text.bytes, Buffer.byteLength(text.body));
      assert.equal(text.version, declaration.version);
      if (text.id === "reviewing-and-reworking-text") {
        const expectedH1 = expected.slice(expected.indexOf("\n# ") + 1);
        assert.equal(text.body, "\n" + expectedH1);
        assert.equal(Buffer.byteLength(expectedH1), 5080);
        assert.equal(hash(expectedH1), "d656aa747356d356ac4496d289ecb2dd4153c74ea090709059186674d343c9cf");
        assert.equal(text.bytes, 5081);
        assert.equal(text.sha256, "3ba89a3e7f9854809b60856be49c8f60245595e32e398992eba87a67ebeea9a3");
        assert.doesNotMatch(text.body, /## State|Not part of the pedagogical delivery body|Untested for this source/);
      }
    }
  }
  for (const id of ["connecting", "returning", "using", "articulating"]) {
    const unavailable = methodReply(await client.callTool({ name: "support_prepare", arguments: {
      id, releaseIdentity: discovery.releaseIdentity,
    } }));
    assert.equal(unavailable.code, "UNKNOWN_METHOD");
    assert.equal(unavailable.texts, undefined);
  }
  const stale = methodReply(await client.callTool({ name: "support_prepare", arguments: { id: "making-sense", releaseIdentity: "stale" } }));
  assert.equal(stale.code, "RELEASE_MISMATCH");
  assert.equal(stale.texts, undefined);
  assert.equal(stale.capabilityDeclaration, discovery.capabilityDeclaration);
  for (const name of ["content_read", "review_text", "save", "init_workspace_sek"]) {
    assert.equal((await client.callTool({ name, arguments: {} })).isError, true);
  }
  for (const name of ["support_discover", "support_prepare"]) {
    assert.equal((await client.callTool({ name, arguments: {
      ...(name === "support_prepare" ? { id: "making-sense", releaseIdentity: discovery.releaseIdentity } : {}),
      learnerText: "FABRICATED PRIVATE LEARNER TEXT",
    } })).isError, true);
  }
  const logs = await readFile(await diagnosticFile(join(logDir, "new-log")), "utf8");
  assert.doesNotMatch(logs, /FABRICATED PRIVATE|learnerText|body|purpose|criteria|feedback/);
  assert.equal(logs.trim().split("\n").length, 10);
  assert.deepEqual((await loadCatalogue("method-manifest.json")).discover().available.map((entry) => entry.id),
    JSON.parse(await readFile("method-manifest.json", "utf8")).texts.filter(text => !["foundation", "entry"].includes(text.id)).map(text => text.id));
  if (process.env.SEK_REVIEWING_EVIDENCE) {
    await writeFile(resolve(".dev-local/build/transport-evidence.json"), JSON.stringify({
      protocol: "Official MCP SDK client and StdioClientTransport", server: build,
      release: discovery.release, releaseIdentity: discovery.releaseIdentity,
      tools: tools.map((tool) => tool.name),
      initialBodies: discovery.texts.map(({ body, ...metadata }) => metadata),
      bundles: results.slice(1).map((result) => methodReply(result).texts.map(({ body, ...metadata }) => metadata)),
      diagnostics: discovery.diagnostics, actualModelConversation: false,
    }, null, 2) + "\n");
  }
});

test("component file 0.0.6 leaves the delivered reviewing body of both experiment profiles byte-identical to the 0.1.0 source", async () => {
  // The 0.1.0 source (7cb5d0ec…) delivered this body; the component file changes only its frontmatter and State.
  for (const path of [manifestPath, "workspace-init-experiment-manifest.json"]) {
    const catalogue = await loadCatalogue(path, profile);
    const text = catalogue.prepare(profile, catalogue.releaseIdentity).texts.find((entry) => entry.id === profile);
    assert.equal(text.sourceSha256, hash(await readFile("methodology/components/reviewing-and-reworking-text.md")));
    assert.equal(text.version, "0.0.6");
    assert.equal(text.bytes, 5081);
    assert.equal(text.sha256, "3ba89a3e7f9854809b60856be49c8f60245595e32e398992eba87a67ebeea9a3");
  }
});

test("whole local library distinguishes 23 existing sources and 13 separately authored component files, with versions and draft status", async () => {
  const evidence = await verifyMethodLibrary();
  assert.equal(evidence.fileCount, 36);
  assert.deepEqual(evidence.originCounts, { "preserved-existing-method": 23, "new-authored-component": 13 });
  const added = evidence.files.filter((entry) => entry.origin === "new-authored-component");
  assert.equal(added.length, 13);
  assert.ok(added.every((entry) => entry.path.startsWith("methodology/components/")));
  assert.ok(added.some((entry) => entry.path === "methodology/components/reviewing-and-reworking-text.md"));
  assert.equal(evidence.knownUnwrittenParts.length, 2);
  const catalogue = await loadCatalogue(manifestPath, profile);
  assert.equal(catalogue.discover().available.some((entry) => entry.id === "connecting"), false);
});
