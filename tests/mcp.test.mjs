import { testTime } from './time.mjs';
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, rm, readFile, writeFile, readdir, stat } from "node:fs/promises";
import { resolve, join } from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { diagnosticFile, cleanupAfterTest, methodReply, fixture } from "./helpers.mjs";

async function connect(t, f, logDir = f.logs) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve("dist/index.js"), "--bundle", f.path, "--log-dir", logDir],
    stderr: "pipe", env: { ...process.env, SEKUNDANTEN_STATE_DIR: join(f.root, "state") },
  });
  const client = new Client({
    name: "sekundanten-software-test",
    version: "1",
  });
  cleanupAfterTest(t, () => client.close(), 'close');
  await client.connect(transport);
  return client;
}

test("built artefact starts over stdio, discovers support, delivers a complete bundle and logs metadata", async (t) => {
  const f = await fixture();
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const c = await connect(t, f);
  const tools = await c.listTools();
  assert.deepEqual(
    tools.tools.map((x) => x.name),
    ["support_discover", "support_prepare", "method_read_sek"],
  );
  assert.equal(tools.tools[1].inputSchema.additionalProperties, false);
  const d = await c.callTool({ name: "support_discover", arguments: {} });
  assert.equal(d.isError, undefined);
  assert.equal(methodReply(d).ok, true);
  assert.equal(methodReply(d).diagnostics.status, "recorded");
  assert.equal(methodReply(d).diagnostics.policy.location, "technical diagnostics");
  assert.equal(JSON.stringify(d).includes(f.logs), false);
  assert.match(methodReply(d).server.build, /^[a-f0-9]{64}$/);
  const p = await c.callTool({
    name: "support_prepare",
    arguments: {
      id: "part",
      releaseIdentity: methodReply(d).releaseIdentity,
    },
  });
  assert.deepEqual(
    methodReply(p).texts.map((x) => x.id),
    ["foundation", "parent", "part"],
  );
  assert.deepEqual(p.content, [{ type: "text", text: JSON.stringify(methodReply(p)) }]);
  assert.equal(methodReply(p).purpose, "test-fixture");
  assert.equal(methodReply(p).diagnostics.policy.location, "technical diagnostics");
  assert.equal(JSON.stringify(p).includes(f.logs), false);
  const failure = await c.callTool({
    name: "support_prepare",
    arguments: {
      id: "SECRET-LEARNER-CONTENT",
      releaseIdentity: methodReply(d).releaseIdentity,
    },
  });
  assert.equal(failure.isError, true);
  assert.equal(methodReply(failure).code, "UNKNOWN_METHOD");
  assert.equal(methodReply(failure).texts, undefined);
  assert.doesNotMatch(JSON.stringify(failure), /SECRET-LEARNER/);
  const logs = await readFile(await diagnosticFile(f.logs), "utf8");
  const rows = logs.trim().split("\n").map(JSON.parse);
  assert.equal(rows.length, 3);
  assert.deepEqual(
    rows[1].prepared.map((x) => x.id),
    ["foundation", "parent", "part"],
  );
  assert.equal(rows[2].outcome, "UNKNOWN_METHOD");
  assert.doesNotMatch(
    logs,
    /SECRET-LEARNER|Fabricated|Author-only|body|arguments/,
  );
  assert.deepEqual((await readdir(f.root)).sort(), ["bundle", "logs"]);
});

test("an unready bundle exits before advertising tools", async (t) => {
  const f = await fixture();
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  f.manifest.texts[0].delivery = "blocked";
  f.manifest.texts[0].reason = "Unsupported record claims";
  await f.save();
  await assert.rejects(
    promisify(execFile)(
      process.execPath,
      [resolve("dist/index.js"), "--bundle", f.path],
      { timeout: testTime(5000), env: { ...process.env, SEKUNDANTEN_STATE_DIR: join(f.root, "state") } },
    ),
    (error) => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, "");
      assert.match(error.stderr, /BUNDLE_NOT_READY/);
      return true;
    },
  );
});

test("undeclared arguments and save operations are rejected at the MCP boundary", async (t) => {
  const f = await fixture();
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const c = await connect(t, f);
  const invalid = await c.callTool({
    name: "support_discover",
    arguments: { learnerText: "PRIVATE" },
  });
  assert.equal(invalid.isError, true);
  const unsupported = await c.callTool({ name: "save", arguments: {} });
  assert.equal(unsupported.isError, true);
  await assert.rejects(readdir(f.logs), {
    code: "ENOENT",
  });
});

test("logging failure is visible without turning successful delivery into failure", async (t) => {
  const f = await fixture();
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const unavailable = join(f.root, "not-a-directory");
  const c = await connect(t, f, unavailable);
  await writeFile(unavailable, "fixture");
  const d = await c.callTool({ name: "support_discover", arguments: {} });
  assert.equal(methodReply(d).ok, true);
  assert.equal(methodReply(d).diagnostics.status, "unavailable");
  assert.equal(methodReply(d).texts.length, 2);
  assert.equal(await readFile(unavailable, "utf8"), "fixture");
});

test("a diagnostics FIFO leaves support_discover available without waiting for a writer", { skip: process.platform === 'win32' }, async (t) => {
  const f = await fixture();
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const c = await connect(t, f);
  await c.callTool({ name: "support_discover", arguments: {} });
  const path = await diagnosticFile(f.logs);
  await rm(path);
  await promisify(execFile)("mkfifo", [path]);
  const d = await c.callTool({ name: "support_discover", arguments: {} }, undefined, { timeout: testTime(10_000) });
  assert.equal(methodReply(d).ok, true);
  assert.equal(methodReply(d).diagnostics.status, "unavailable");
  assert.deepEqual(methodReply(d).texts.map(text => text.id), ["foundation", "entry"]);
  assert.ok((await stat(path)).isFIFO());
  assert.ok(!(await readdir(f.logs)).includes(".write-lock"));
});

test('a manifest with instructions above 4096 characters is refused before MCP starts', async t => {
  const f = await fixture();
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  f.manifest.surfaces.instructions = 'x'.repeat(4097);
  await f.save();
  await assert.rejects(promisify(execFile)(process.execPath,
    [resolve('dist/index.js'), '--bundle', f.path, '--log-dir', f.logs],
    { timeout: testTime(5000), env: { ...process.env, SEKUNDANTEN_STATE_DIR: join(f.root, 'state') } }), error => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, '');
      assert.match(error.stderr, /INVALID_MANIFEST/);
      return true;
    });
  await assert.rejects(readdir(f.logs), { code: 'ENOENT' });
});
