import { testTime } from './time.mjs';
import { cleanupAfterTest } from './helpers.mjs';
import { rows as readRows, diagnosticFile, credentialEnvironment, methodReply, methodTools, checkoutDiagnostics, chosenRootFixture, serviceEnvironment, snapshotWithoutCallLog } from './helpers.mjs';
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { FolderLog, folderLogLimit } from "../dist/diagnostics.js";
import { initConfig, WorkspaceInit } from "../dist/init-workspace.js";
import { workspaceReadRef } from "../dist/workspace-read.js";
import { initWorkspace } from "../vendor/init-basis/basis.mjs";

const bundle = resolve("method-manifest.json");
const manifestBytes = await readFile(bundle);
const releaseIdentity = createHash('sha256').update(manifestBytes).digest('hex');
const run = promisify(execFile);

const clients = new WeakMap();
async function local(t) {
  const connected = [];
  clients.set(t, connected);
  cleanupAfterTest(t, () => Promise.all(connected.map(sdk => sdk.close())), 'close');
  const path = await chosenRootFixture(t, 'trial');
  const permitted = join(path, "permitted");
  await mkdir(permitted, { mode: 0o700 });
  return { path, permitted, location: join(permitted, "Sekundanten"), logs: join(await checkoutDiagnostics(t, 'trial'), "logs") };
}
async function client(t, args) {
  const value = new Client({ name: "production-trial-proof", version: "1" });
  clients.get(t).push(value);
  const logs = args[args.indexOf('--log-dir') + 1];
  const state = join(resolve(logs, '..'), 'state');
  await value.connect(new StdioClientTransport({ command: process.execPath, args: [resolve("dist/index.js"), ...args],
    env: { ...process.env, ...await credentialEnvironment(t), SEKUNDANTEN_STATE_DIR: state }, cwd: process.cwd(), stderr: "pipe" }));
  value.describe = async () => {
    if (args[args.indexOf('--mode') + 1] === 'box') return call(value, 'describe_workspace_sek');
    const shellArgs = args.filter((arg, index) => !['--route', '--client-label'].includes(arg) && !['--route', '--client-label'].includes(args[index - 1]));
    const observer = await client(t, [...shellArgs, '--route', 'shell', '--client-label', 'fixture-trial-shell']);
    return call(observer, 'describe_workspace_sek');
  };
  return value;
}
// This fixture helper represents her explicit yes by round-tripping the session's issued token.
const call = async (sdk, name, args = {}) => {
  if (name === 'init_workspace_sek' && args.confirm === true) {
    const { confirm, ...proposal } = args;
    const asked = (await sdk.callTool({ name, arguments: proposal })).structuredContent;
    if (!asked.confirmation) return asked;
    args = { ...proposal, confirm: asked.confirmation.token };
  }
  const reply = await sdk.callTool({ name, arguments: args });
  return methodTools.includes(name) ? methodReply(reply) : reply.structuredContent;
};
async function refused(t, args, code) {
  await assert.rejects(run(process.execPath, [resolve("dist/index.js"), ...args], { timeout: testTime(15000), env: await serviceEnvironment(t) }), (error) => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, "");
    assert.match(error.stderr, new RegExp(code));
    return true;
  });
}

test("production with --workspace-parent registers init beside method delivery and binds her folder on her yes", async (t) => {
  const { permitted, location, logs } = await local(t);
  const sdk = await client(t, ["--bundle", bundle, "--workspace-parent", permitted, "--log-dir", logs]);
  const tools = (await sdk.listTools()).tools.map(tool => tool.name);
  assert.deepEqual(tools.slice(0, 16), ["support_discover", "support_prepare", "method_read_sek", "init_workspace_sek", "memo_add_sek", "ai_request_done_sek", "ai_request_drop_sek", "memos_read_sek", "ai_requests_read_sek", "next_step_sek", "material_add_sek", "operation_lookup_sek", "workspace_tree_sek", "file_read_sek", "workspace_file_sek", "upgrade_workspace_sek"]);
  assert.match(sdk.getInstructions(), /init_workspace_sek/);
  assert.match(sdk.getInstructions(), /session-bound confirmation token/);
  const before = await call(sdk, "support_discover");
  assert.equal(before.ok, false);
  assert.equal(before.code, "NOT_INITIALISED");
  assert.equal(before.releaseIdentity, releaseIdentity);
  assert.equal(before.workspace.binding, "unbound");
  assert.equal((await call(sdk, "init_workspace_sek", { location })).code, "NEEDS_CONFIRMATION");
  assert.deepEqual(await readdir(permitted), []);
  const created = await call(sdk, "init_workspace_sek", { location, confirm: true });
  assert.equal(created.ok, true);
  assert.deepEqual((await readdir(location)).sort(), [".init-workspace-reservation.json", ".sekundanten.json", "Eget material", "Osorterat", "_system", "kurser", "mallar", "min-riktning", "portfolio"]);
  const delivered = await call(sdk, "support_discover");
  for (const previousRelease of ['17d54b96c29c9ab3ef888ce0c2ac2b92cdfa9009524f30b4f17751a6b00901ca', 'ed0e776195011152955143697f139944be0a3643942f513c5edf7062561d3484'])
    assert.equal((await call(sdk, 'support_prepare', { id: 'making-sense', releaseIdentity: previousRelease })).code, 'RELEASE_MISMATCH');
  assert.equal(delivered.purpose, "learner-support");
  assert.deepEqual(delivered.texts.map(text => text.id), ["foundation", "entry"]);
  const after = await call(sdk, "support_prepare", { id: "making-sense", releaseIdentity: before.releaseIdentity });
  assert.equal(after.workspace.binding, "bound");
  assert.equal(after.workspace.ref, created.workspace.ref);
});

test("production without an operator preset offers the person's root choice", async (t) => {
  const { logs } = await local(t);
  const sdk = await client(t, ["--bundle", bundle, "--log-dir", logs]);
  assert.match(sdk.getInstructions(), /session-bound confirmation token/);
  assert.ok((await sdk.listTools()).tools.some(tool => tool.name === "init_workspace_sek"));
  const discovered = await call(sdk, "support_discover");
  assert.equal(discovered.ok, false);
  assert.equal(discovered.code, "NOT_INITIALISED");
  assert.equal(discovered.releaseIdentity, releaseIdentity);
  assert.equal(discovered.workspace.binding, 'unbound');
  const asked = await call(sdk, 'init_workspace_sek');
  assert.equal(asked.code, 'ROOT_REQUIRED');
  assert.equal(asked.effect, 'none');
});

test('first workspace proposals are short non-error replies over real stdio, while refusals and successful scopes stay intact', async t => {
  const { permitted, location, logs } = await local(t);
  const sdk = await client(t, ['--bundle', bundle, '--log-dir', logs]);
  const invoke = arguments_ => sdk.callTool({ name: 'init_workspace_sek', arguments: arguments_ });
  const first = await invoke({});
  const characters = first.content[0].text.length;
  t.diagnostic(`First workspace answer: ${characters} text characters; ${first.structuredContent.scopes.length} scopes.`);
  assert.deepEqual({ error: first.isError === true, code: first.structuredContent.code,
    proposal: !!first.structuredContent.proposal, short: characters < 3000, scopes: first.structuredContent.scopes.length },
  { error: false, code: 'ROOT_REQUIRED', proposal: true, short: true, scopes: 0 });
  assert.deepEqual(JSON.parse(first.content[0].text), first.structuredContent);
  const declined = await invoke({ confirm: false });
  assert.equal(declined.structuredContent.code, 'DECLINED'); assert.equal(declined.isError, true);
  assert.deepEqual(declined.structuredContent.proposal, first.structuredContent.proposal);
  assert.equal(declined.structuredContent.confirmation, undefined);
  const refused = await invoke({ root: permitted, confirm: 'fabricated-invalid-token' });
  assert.equal(refused.isError, true); assert.equal(refused.structuredContent.code, 'CONFIRMATION_INVALID');
  assert.equal(refused.structuredContent.proposal, undefined); assert.deepEqual(refused.structuredContent.scopes, []);
  const root = await invoke({ root: permitted });
  assert.equal(root.structuredContent.code, 'NEEDS_CONFIRMATION'); assert.notEqual(root.isError, true);
  assert.ok(root.structuredContent.confirmation.token); assert.deepEqual(root.structuredContent.scopes, []);
  const chosen = await invoke({ root: permitted, confirm: root.structuredContent.confirmation.token });
  assert.equal(chosen.structuredContent.ok, true);
  const proposed = await invoke({});
  assert.equal(proposed.structuredContent.code, 'LOCATION_REQUIRED'); assert.notEqual(proposed.isError, true);
  assert.equal(proposed.structuredContent.proposal.path, location); assert.deepEqual(proposed.structuredContent.scopes, []);
  const made = await invoke({ location, confirm: proposed.structuredContent.confirmation.token });
  assert.equal(made.structuredContent.ok, true); assert.notEqual(made.isError, true);
  const layout = JSON.parse(await readFile('workspace-layout.json', 'utf8'));
  assert.deepEqual(made.structuredContent.scopes.map(scope => scope.ref), layout.layout.scopes.map(scope => scope.ref));
  assert.ok(made.structuredContent.scopes.some(scope => scope.operations.length > 0));
});

test("workspace authority stays refused without --bundle or with any experiment but reviewing", async (t) => {
  const { permitted, logs } = await local(t);
  await refused(t, ["--workspace-parent", permitted], "INVALID_EXPERIMENT");
  await refused(t, ["--workspace-parent", permitted, "--log-dir", logs], "INVALID_EXPERIMENT");
  await refused(t, ["--bundle", bundle, "--experiment", "making-content-intelligible", "--log-dir", logs, "--workspace-parent", permitted], "INVALID_EXPERIMENT");
  await refused(t, ["--bundle", bundle, "--experiment", "reviewing-and-reworking-text", "--log-dir", logs, "--workspace-parent", permitted], "INVALID_EXPERIMENT");
  await refused(t, ["--bundle", bundle, "--workspace-parent", ""], "INCOMPATIBLE_OPTIONS");
  await refused(t, ["--bundle", bundle, "--workspace-parent", join(permitted, "missing")], "WORKSPACE_INVALID");
  await refused(t, ["--bundle", bundle, "--workspace", permitted], "INCOMPATIBLE_OPTIONS");
});

test("each delivery after binding is logged in her folder with identities and hashes only; none before", async (t) => {
  const { permitted, location, logs } = await local(t);
  const sdk = await client(t, ["--bundle", bundle, "--workspace-parent", permitted, "--log-dir", logs]);
  const discovered = await call(sdk, "support_discover");
  assert.equal(Object.hasOwn(discovered, "folderLog"), false);
  assert.equal(discovered.code, "NOT_INITIALISED");
  assert.equal(discovered.texts, undefined);
  await call(sdk, "support_prepare", { id: "making-sense", releaseIdentity: discovered.releaseIdentity });
  await call(sdk, "init_workspace_sek", { location, confirm: true });
  assert.deepEqual((await readdir(join(location, "_system/logs"))).filter(name => !/^calls(?:\.1)?\.jsonl$/.test(name)), ["events.jsonl"]);
  const again = await call(sdk, "support_discover");
  assert.equal(again.folderLog, "recorded");
  const prepared = await call(sdk, "support_prepare", { id: "making-sense", releaseIdentity: again.releaseIdentity });
  assert.equal(prepared.folderLog, "recorded");
  const refusedPrepare = await call(sdk, "support_prepare", { id: "unknown", releaseIdentity: again.releaseIdentity });
  assert.equal(Object.hasOwn(refusedPrepare, "folderLog"), false);
  const directory = join(location, "_system/logs");
  if (process.platform !== 'win32') assert.equal((await lstat(join(location, "_system"))).mode & 0o777, 0o700);
  if (process.platform !== 'win32') assert.equal((await lstat(directory)).mode & 0o777, 0o700);
  assert.deepEqual((await readdir(directory)).filter(name => !/^calls(?:\.1)?\.jsonl$/.test(name)).sort(), ["delivery.jsonl", "events.jsonl"]);
  const raw = await readFile(join(directory, "delivery.jsonl"), "utf8");
  const rows = raw.trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(rows.map(row => [row.operation, row.texts.map(text => text.id)]), [
    ["support_discover", ["foundation", "entry"]],
    ["support_prepare", prepared.texts.map(text => text.id)],
  ]);
  for (const row of rows) {
    assert.deepEqual(Object.keys(row), ["timestamp", "requestId", "operation", "releaseIdentity", "texts"]);
    assert.equal(row.releaseIdentity, again.releaseIdentity);
    for (const text of row.texts) assert.deepEqual(Object.keys(text), ["id", "version", "sha256"]);
  }
  assert.deepEqual(rows[1].texts, prepared.texts.map(({ id, version, sha256 }) => ({ id, version, sha256 })));
  assert.equal(rows[1].requestId, prepared.requestId);
  assert.doesNotMatch(raw, /\/|Sekundanten|workspace:|permitted/);
  for (const text of prepared.texts) assert.equal(raw.includes(text.body.slice(0, 40)), false);
  // Diagnostics under --log-dir continue unchanged, including method refusals before binding.
  const diagnostic = await readRows(await diagnosticFile(logs));
  assert.deepEqual(diagnostic.map(row => row.operation), ["support_discover", "support_prepare", "init_workspace_sek", "init_workspace_sek", "support_discover", "support_prepare", "support_prepare"]);
});

test("the folder log starts a new file rather than pass 1 MiB and keeps the full one", { skip: process.platform === 'win32' }, async (t) => {
  const { location } = await local(t);
  await mkdir(join(location, "_system/logs"), { recursive: true });
  const log = new FolderLog();
  const row = { timestamp: new Date().toISOString(), requestId: randomUUID(), operation: "support_prepare", releaseIdentity: "a".repeat(64),
    texts: [{ id: "making-sense", version: "0.2.0", sha256: "b".repeat(64) }] };
  const line = Buffer.byteLength(JSON.stringify(row) + "\n");
  const path = join(location, "_system/logs/delivery.jsonl");
  await writeFile(path, "x".repeat(folderLogLimit - line + 1));
  assert.equal(await log.append({ path: location, identity: await lstat(location, { bigint: true }) }, row), "recorded");
  const names = (await readdir(join(location, "_system/logs"))).sort();
  assert.equal(names.length, 2);
  assert.match(names[0], /^delivery-.+\.jsonl$/);
  assert.equal((await stat(join(location, "_system/logs", names[0]))).size, folderLogLimit - line + 1);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), row);
  assert.equal(await log.append({ path: location, identity: await lstat(location, { bigint: true }) }, row), "recorded");
  assert.equal((await readdir(join(location, "_system/logs"))).length, 2);
  await rm(path); await symlink(join(location, "elsewhere"), path);
  assert.equal(await log.append({ path: location, identity: await lstat(location, { bigint: true }) }, row), "unavailable");
  assert.equal(await log.append({ path: location, identity: await lstat(location, { bigint: true }) }, { ...row, texts: [] }), "unavailable");
});

test("the start tool reports her folder, the release, the methods and the tools, before and after binding", async (t) => {
  const { permitted, location, logs } = await local(t);
  const sdk = await client(t, ["--bundle", bundle, "--workspace-parent", permitted, "--log-dir", logs]);
  const tool = (await sdk.listTools()).tools.find(item => item.name === "sekundanten_start");
  assert.deepEqual(tool.inputSchema.properties, {});
  assert.equal(tool.inputSchema.additionalProperties, false);
  const before = await call(sdk, "sekundanten_start");
  const discovered = await call(sdk, "support_discover");
  assert.equal(before.ok, true);
  assert.equal(before.folder.binding, "unbound");
  assert.equal(before.release, JSON.parse(manifestBytes).release);
  assert.equal(before.releaseIdentity, discovered.releaseIdentity);
  assert.equal(discovered.code, "NOT_INITIALISED");
  assert.deepEqual(before.methods, (await (await import("../dist/catalogue.js")).loadCatalogue(bundle)).discover().available);
  assert.ok(before.methods.every(method => method.situation.length > 0));
  assert.equal(before.tools.init_workspace_sek, "available");
  assert.match(before.say[2], /ingen mapp ansluten/);
  assert.equal(Object.hasOwn(before, "texts"), false);
  const setup = await call(sdk, "init_workspace_sek", { location, confirm: true });
  const after = await call(sdk, "sekundanten_start");
  assert.equal(after.folder.binding, "bound");
  assert.equal(after.tools.init_workspace_sek, "done");
  assert.match(after.say[2], /mapp finns/);
  const { workspaceRef, ...privateReply } = after;
  assert.equal(workspaceRef, setup.workspace.ref);
  assert.doesNotMatch(JSON.stringify(privateReply), /permitted|workspace:/);
});

test("the start tool belongs to the production folder launch only", async (t) => {
  const { permitted, logs } = await local(t);
  const plain = await client(t, ["--bundle", bundle, "--log-dir", logs]);
  assert.equal((await plain.listTools()).tools.some(tool => tool.name === "sekundanten_start"), true);
  const checkoutLogs = await checkoutDiagnostics(t, "trial");
  const experiment = await client(t, ["--experiment", "reviewing-and-reworking-text", "--log-dir", checkoutLogs, "--workspace-parent", permitted]);
  assert.deepEqual((await experiment.listTools()).tools.map(tool => tool.name), ["support_discover", "support_prepare", "method_read_sek", "init_workspace_sek", "workspace_tree_sek", "file_read_sek", "workspace_file_sek", "upgrade_workspace_sek"]);
});

test("own-work tools are refused before her folder exists and save and read back in Eget material after init", async (t) => {
  const { permitted, location, logs } = await local(t);
  const sdk = await client(t, ["--bundle", bundle, "--workspace-parent", permitted, "--log-dir", logs]);
  const names = (await sdk.listTools()).tools.map(tool => tool.name);
  assert.deepEqual(names, ["support_discover", "support_prepare", "method_read_sek", "init_workspace_sek", "memo_add_sek", "ai_request_done_sek", "ai_request_drop_sek", "memos_read_sek", "ai_requests_read_sek", "next_step_sek", "material_add_sek", "operation_lookup_sek", "workspace_tree_sek", "file_read_sek", "workspace_file_sek", "upgrade_workspace_sek", "init_context_sek", "init_course", "sekundanten_start", "usage_export_sek", "usage_log_status_sek", "own_work_describe", "own_work_list", "course_overview", "own_work_read",
    "own_work_create", "course_folder_create", "own_work_commit", "own_work_operation_read", "own_work_operation_recover"]);
  const early = await sdk.callTool({ name: "own_work_describe", arguments: {} });
  assert.equal(early.isError, true);
  assert.equal(early.structuredContent.code, "WORKSPACE_NOT_PROVISIONED");
  assert.equal(Object.hasOwn(early.structuredContent, "runtimeId"), false);
  const operationId = randomUUID();
  const request = { operationId, title: "Mitt första utkast", text: "Det här skrev jag själv." };
  assert.equal((await call(sdk, "own_work_create", request)).code, "WORKSPACE_NOT_PROVISIONED");
  assert.equal((await call(sdk, "sekundanten_start")).tools.own_work, "after-folder");
  assert.deepEqual(await readdir(permitted), []);

  const created = await call(sdk, "init_workspace_sek", { location, confirm: true });
  const described = await call(sdk, "own_work_describe");
  assert.equal(described.ok, true);
  assert.equal(described.purpose, "learner-folder");
  assert.equal(described.folder, "Eget material");
  assert.equal(described.actor, "learner");
  assert.equal(described.capabilities.create, true);
  assert.equal(`workspace:${described.workspaceId}`, created.workspace.ref);
  assert.deepEqual((await call(sdk, "own_work_list", { workspaceId: described.workspaceId })).documents, []);
  const saved = await call(sdk, "own_work_create", request);
  assert.equal(saved.ok, true);
  assert.equal(saved.state, "confirmed");
  assert.equal(saved.name, "Mitt första utkast.md");
  assert.deepEqual(await readdir(join(location, "Eget material")), ["Mitt första utkast.md"]);
  const record = JSON.parse(await readFile(join(location, "_system/own-work/created", `${operationId}.json`), "utf8"));
  assert.deepEqual(Object.keys(record).sort(), ["actor", "at", "caller", "format", "instance", "name", "operationId", "ref", "requestDigest", "revision", "state", "target"]);
  assert.equal(record.state, "confirmed");
  assert.equal(record.actor, "learner");
  assert.deepEqual(record.target, saved.target);
  assert.equal(record.format, 2);
  assert.equal(saved.receipt.outcome, 'confirmed');
  assert.equal(saved.receipt.at, record.at); assert.equal(saved.receipt.instance, record.instance);
  assert.equal(record.instance, saved.instance); assert.equal(saved.receipt.revision, saved.revision);
  assert.equal(record.name, saved.name); assert.equal(record.ref, saved.receipt.ref);
  assert.equal(saved.receipt.name, saved.name);
  const privateRecord = JSON.stringify(record);
  for (const text of [request.text, Buffer.from(request.text).toString("base64")]) assert.equal(privateRecord.includes(text), false);
  assert.equal((await call(sdk, 'file_read_sek', { ref: saved.receipt.ref })).ok, true);
  const read = (await call(sdk, "own_work_read", { target: saved.target })).document;
  assert.equal(read.revision, saved.revision);
  assert.equal(read.properties.title, "Mitt första utkast");
  assert.equal(read.blocks.length, 1);
  assert.equal(read.blocks[0].text, "Det här skrev jag själv.\n");
  assert.equal(read.blocks[0].origin, "unknown");
  assert.equal(read.blocks[0].basis, "own_work_create");
  assert.equal(read.editable, true);
  // A replay returns the same document; the same id with a different request is a conflict; neither writes a second file.
  assert.deepEqual(await call(sdk, "own_work_create", request), saved);
  assert.equal((await call(sdk, "own_work_create", { ...request, text: "Något annat." })).code, "OPERATION_CONFLICT");
  const second = await call(sdk, "own_work_create", { ...request, operationId: randomUUID() });
  assert.equal(second.name, "Mitt första utkast 2.md");
  const folded = await call(sdk, "own_work_create", { operationId: randomUUID(), title: "../Svar: 1/2 – Ån's \"bästa\"", text: "" });
  assert.equal(folded.name, "Svar  1 2 – Ån's  bästa.md");
  assert.equal((await call(sdk, "own_work_create", { operationId: randomUUID(), title: "åäö?", text: "x" })).name, "åäö.md");
  assert.equal((await call(sdk, "own_work_create", { operationId: randomUUID(), title: "???", text: "x" })).name, "Utan titel.md");
  assert.equal((await call(sdk, "own_work_list", { workspaceId: described.workspaceId })).documents.length, 5);
  const changed = await call(sdk, "own_work_commit", { target: saved.target, operationId: randomUUID(), expectedRevision: read.revision,
    changes: { blocks: [{ id: read.blocks[0].id, text: "Det här skrev jag om.\n" }] } });
  assert.equal(changed.state, "confirmed");
  assert.equal((await call(sdk, "own_work_read", { target: saved.target })).document.blocks[0].text, "Det här skrev jag om.\n");
  // Saving keeps her folder intact for the runtime check and for a repeat of init.
  assert.equal((await call(sdk, "support_discover")).workspace.binding, "bound");
  assert.equal((await call(sdk, "init_workspace_sek", { location, confirm: true })).alreadyInitialised, true);
  const start = await call(sdk, "sekundanten_start");
  assert.equal(start.tools.own_work, "available");
  assert.match(start.say[2], /Eget material/);
  assert.deepEqual((await readdir(join(location, "_system/own-work"))).sort(), ["created", "journal"]);
});

test("a file she copies in her folder selects neither copy, and a hand-written file is not a managed document", async (t) => {
  const { permitted, location, logs } = await local(t);
  const sdk = await client(t, ["--bundle", bundle, "--workspace-parent", permitted, "--log-dir", logs]);
  await call(sdk, "init_workspace_sek", { location, confirm: true });
  const { workspaceId } = await call(sdk, "own_work_describe");
  const saved = await call(sdk, "own_work_create", { operationId: randomUUID(), title: "Anteckning", text: "Kort.\n" });
  await writeFile(join(location, "Eget material/Egen fil.md"), "# Skrivet för hand\n");
  assert.equal((await call(sdk, "own_work_list", { workspaceId })).documents.length, 1);
  await writeFile(join(location, "Eget material/Kopia.md"), await readFile(join(location, "Eget material/Anteckning.md")));
  assert.equal((await call(sdk, "own_work_read", { target: saved.target })).code, "DUPLICATE_IDENTITY");
  const listed = await call(sdk, 'own_work_list', { workspaceId });
  assert.deepEqual(listed.documents.map(document => document.name).sort(), ['Anteckning.md', 'Kopia.md']);
  assert.ok(listed.documents.every(document => document.editable === false));
  assert.match(listed.personTexts.en, /same identity.*Nothing is lost/s);
  assert.match(listed.personTexts.sv, /samma identitet.*förlorat/s);
});

test('a later confirmed folder choice changes the current destination and the pointer', async t => {
  const { permitted, location, logs } = await local(t), other = join(permitted, 'Other');
  const sdk = await client(t, ['--bundle', bundle, '--workspace-parent', permitted, '--log-dir', logs]);
  const a = await call(sdk, 'init_workspace_sek', { location, confirm: true });
  const b = await call(sdk, 'init_workspace_sek', { location: other, confirm: true });
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(b.pointer, 'written');
  assert.notEqual(a.workspace.ref, b.workspace.ref);
  const saved = await call(sdk, 'own_work_create', { operationId: randomUUID(), title: 'Destination', text: 'Constructed.' });
  assert.equal(`workspace:${saved.target.workspaceId}`, b.workspace.ref);
  assert.deepEqual(await readdir(join(location, 'Eget material')), []);
  assert.deepEqual(await readdir(join(other, 'Eget material')), ['Destination.md']);
  // Merely inspecting a different workspace does not change the current destination.
  assert.equal((await call(sdk, 'init_workspace_sek', { location })).pointer, 'not-written');
  assert.equal((await call(sdk, 'sekundanten_start')).workspaceRef, b.workspace.ref);
});

test('the client entry uses the built checkout and init requires a folder location strictly below its root', async t => {
  const { permitted, logs } = await local(t);
  const entries = JSON.parse((await run(process.execPath, ['tools/trial-client-entry.mjs', '--workspace-parent', permitted])).stdout).mcpServers;
  assert.deepEqual(Object.keys(entries), ['Sekundanten']);
  const generated = entries.Sekundanten;
  assert.equal(generated.command, process.execPath);
  assert.deepEqual(generated.args, [resolve('dist/index.js'), '--bundle', bundle, '--developer-mode', 'true', '--workspace-parent', permitted]);
  assert.equal(JSON.stringify(generated).includes('~'), false);
  const sdk = await client(t, ['--bundle', bundle, '--workspace-parent', permitted, '--log-dir', logs]);
  assert.equal((await call(sdk, 'init_workspace_sek')).code, 'LOCATION_REQUIRED');
  assert.equal((await call(sdk, 'init_workspace_sek', { location: permitted, confirm: true })).code, 'LOCATION_INVALID');
  assert.deepEqual(await readdir(permitted), []);
});

for (const choice of ['true', 'false']) test(`the client entry records the explicit developer choice ${choice}`, async () => {
  const result = await run(process.execPath, ['tools/trial-client-entry.mjs', '--developer-mode', choice]);
  const generated = JSON.parse(result.stdout).mcpServers.Sekundanten;
  assert.deepEqual(generated.args, [resolve('dist/index.js'), '--bundle', bundle, '--developer-mode', choice]);
  if (choice === 'true') {
    assert.match(result.stderr, /Sekundanten keeps a usage log on this computer:/);
    assert.match(result.stderr, /Sekundanten för en användningslogg på den här datorn:/);
    assert.match(result.stderr, /Choose --developer-mode false to turn it off\./);
    assert.match(result.stderr, /Välj --developer-mode false för att stänga av\./);
  } else assert.equal(result.stderr, '', 'an off entry does not announce a running usage log');
});

for (const platform of ['darwin', 'win32', 'linux']) for (const choice of [undefined, 'true', 'false'])
test(`the generator records ${choice ?? 'the developer default'} with its warning on ${platform}`, async () => {
  const preload = 'data:text/javascript,' + encodeURIComponent(`Object.defineProperty(process, 'platform', { value: ${JSON.stringify(platform)} });`);
  const result = await run(process.execPath, ['--import', new URL(preload).href, 'tools/trial-client-entry.mjs',
    ...(choice === undefined ? [] : ['--developer-mode', choice])]);
  const generated = JSON.parse(result.stdout).mcpServers.Sekundanten;
  assert.equal(generated.args.at(-1), choice ?? 'true');
  if (choice === 'false') assert.equal(result.stderr, '', 'an off entry does not announce a running usage log');
  else {
    assert.match(result.stderr, /^Developer mode \(on by default in this test version\)\./);
    assert.match(result.stderr, /\nUtvecklarläge \(på som standard i den här testversionen\)\./);
    assert.match(result.stderr, /Sekundanten keeps a usage log on this computer:/);
    assert.match(result.stderr, /Sekundanten för en användningslogg på den här datorn:/);
    assert.match(result.stderr, /Choose --developer-mode false to turn it off\./);
    assert.match(result.stderr, /Välj --developer-mode false för att stänga av\./);
  }
});

for (const choice of ['', 'TRUE', '0', '${user_config.developer_mode}']) test(`the client entry refuses invalid developer choice ${choice}`, async () => {
  await assert.rejects(run(process.execPath, ['tools/trial-client-entry.mjs', '--developer-mode', choice]));
});

test('start after restart offers reconnection of her existing folder', async t => {
  const { permitted, location, logs } = await local(t);
  const args = ['--bundle', bundle, '--workspace-parent', permitted, '--log-dir', logs];
  const first = await client(t, args);
  await call(first, 'init_workspace_sek', { location, confirm: true });
  const saved = await call(first, 'own_work_create', { operationId: randomUUID(), title: 'Existing', text: 'Constructed.' });
  await first.close();
  const restarted = await client(t, args), start = await call(restarted, 'sekundanten_start');
  assert.equal(start.folder.binding, 'bound');
  assert.match(start.say[2], /Din mapp finns/);
  assert.doesNotMatch(start.say[2], /Du har ingen mapp/);
  assert.equal((await readFile(join(location, 'Eget material', saved.name), 'utf8')).includes('Constructed.'), true);
  assert.equal((await call(restarted, 'init_workspace_sek', { location })).alreadyInitialised, true);
  assert.equal((await call(restarted, 'sekundanten_start')).tools.own_work, 'available');
});

for (const currentFolderPresent of [false, true]) test(`reconnection refuses a recorded own-folder layout mismatch (current folder present: ${currentFolderPresent})`, async t => {
  const { permitted, location, logs } = await local(t);
  const config = await initConfig(process.cwd(), permitted, 'test', { stateDir: join(logs, '..', 'state') });
  const recordedOwn = 'Earlier own material', currentOwn = 'Eget material';
  config.layout.folders = config.layout.folders.map(folder => folder === currentOwn ? recordedOwn : folder);
  config.layout.components = config.layout.components.map(component => component.kind === 'own' ? { ...component, folder: recordedOwn } : component);
  const proposal = await initWorkspace(config, { location });
  const initial = await initWorkspace(config, { location, confirm: proposal.confirmation.token });
  assert.equal(initial.ok, true);
  if (currentFolderPresent) await mkdir(join(location, currentOwn));
  const marker = await readFile(join(location, '.sekundanten.json'));
  const reservation = await readFile(join(location, '.init-workspace-reservation.json'));
  const sdk = await client(t, ['--bundle', bundle, '--workspace-parent', permitted, '--log-dir', logs]);
  const reconnected = await call(sdk, 'init_workspace_sek', { location });
  assert.equal(reconnected.alreadyInitialised, true);
  assert.equal(reconnected.missingParts?.some(part => part.path === currentOwn) ?? false, false);
  const described = await sdk.describe();
  const own = described.components.find(component => component.kind === 'own');
  assert.equal(own.folder, recordedOwn);
  assert.equal(own.state, 'present');
  for (const field of ['addTarget', 'accepts', 'addLimit', 'createNames', 'addedFiles'])
    assert.equal(Object.hasOwn(own, field), false, field);
  assert.equal(own.operations?.some(operation => operation.name === 'material.add') ?? false, false);
  assert.equal(described.capabilities.includes('material.add'), false);
  assert.equal(described.capabilities.includes('lookup'), false);
  assert.deepEqual(described.scopes[0].actions, []);
  const delivery = await call(sdk, 'support_discover');
  assert.equal(delivery.ok, true);
  assert.equal(delivery.workspace.binding, 'bound');
  assert.equal(delivery.workspace.layout, 'differs');
  const start = await call(sdk, 'sekundanten_start');
  assert.equal(start.folder.binding, 'bound');
  assert.equal(start.tools.own_work, 'unavailable');
  assert.match(start.say[2], /sparade struktur skiljer sig/);
  const target = { serviceId: 'sekundanten', workspaceId: initial.workspace.ref.slice('workspace:'.length), objectId: randomUUID() };
  const operationId = randomUUID();
  const requests = [
    ['own_work_describe', {}], ['own_work_list', { workspaceId: target.workspaceId }], ['own_work_read', { target }],
    ['own_work_create', { operationId, title: 'Destination', text: 'Constructed.' }],
    ['own_work_commit', { target, operationId, expectedRevision: 'a'.repeat(64), changes: { properties: { set: { title: 'Constructed' } } } }],
    ['own_work_operation_read', { target, operationId }], ['own_work_operation_recover', { target, operationId }],
  ];
  for (const [name, args] of requests) {
    const response = await call(sdk, name, args);
    assert.equal(response.code, 'WORKSPACE_LAYOUT_MISMATCH');
    assert.equal(response.effect, 'none');
    assert.equal(Object.hasOwn(response, 'runtimeId'), false);
  }
  assert.equal((await call(sdk, 'operation_lookup_sek', { operationId })).code, 'NOT_FOUND');
  const importRequests = [
    ['material_add_sek', { operationId, under: workspaceReadRef(recordedOwn), name: 'Fabricated.txt', mediaType: 'text/plain', content: Buffer.from('Fabricated import.').toString('base64') }],
  ];
  for (const [name, args] of importRequests) {
    const response = await call(sdk, name, args);
    assert.equal(response.code, 'UNAVAILABLE');
    assert.equal(response.reason.code, 'WORKSPACE_LAYOUT_MISMATCH');
    assert.equal(response.reason.message, 'Den anslutna arbetsytans struktur skiljer sig från den aktuella strukturen för eget material.');
    assert.equal(response.effect, 'none');
    assert.equal(Object.hasOwn(response, 'receipt'), false);
  }
  assert.deepEqual(await readdir(join(location, recordedOwn)), []);
  if (currentFolderPresent) assert.deepEqual(await readdir(join(location, currentOwn)), []);
  else await assert.rejects(lstat(join(location, currentOwn)), { code: 'ENOENT' });
  await assert.rejects(lstat(join(location, '_system/own-work')), { code: 'ENOENT' });
  assert.deepEqual(await readFile(join(location, '.sekundanten.json')), marker);
  assert.deepEqual(await readFile(join(location, '.init-workspace-reservation.json')), reservation);
});

for (const [binding, layout, expectedCode] of [
  ['unbound', undefined, 'PS_NOT_READY'],
  ['bound', 'current', undefined],
  ['bound', 'differs', 'WORKSPACE_LAYOUT_MISMATCH'],
  ['bound-degraded', 'current', 'WORKSPACE_BINDING_CHANGED'],
  ['bound-degraded', 'differs', 'WORKSPACE_BINDING_CHANGED'],
]) test(`add discovery agrees with publication for ${binding}, layout ${layout ?? 'unset'}`, async t => {
  const { permitted, location, logs } = await local(t);
  const currentOwn = 'Eget material', recordedOwn = layout === 'differs' ? 'Earlier own material' : currentOwn;
  if (binding !== 'unbound') {
    const config = await initConfig(process.cwd(), permitted, 'test', { stateDir: join(logs, '..', 'state') });
    config.layout.folders = config.layout.folders.map(folder => folder === currentOwn ? recordedOwn : folder);
    config.layout.components = config.layout.components.map(component => component.kind === 'own' ? { ...component, folder: recordedOwn } : component);
    const proposal = await initWorkspace(config, { location });
    assert.equal((await initWorkspace(config, { location, confirm: proposal.confirmation.token })).ok, true);
    await writeFile(join(location, recordedOwn, 'Existing.txt'), 'Fabricated existing material.');
    if (binding === 'bound-degraded') await rm(join(location, 'kurser'), { recursive: true });
  }
  const sdk = await client(t, ['--bundle', bundle, '--workspace-parent', permitted, '--log-dir', logs]);
  const checked = (await call(sdk, 'support_discover')).workspace;
  assert.equal(checked.binding, binding);
  assert.equal(checked.layout, layout);
  const described = await sdk.describe();
  const own = described.components.find(component => component.kind === 'own');
  assert.equal(own.folder, recordedOwn);
  assert.equal(described.ok, binding !== 'bound-degraded');
  const lookupAvailable = binding === 'bound' && layout === 'current';
  assert.equal(described.capabilities.includes('lookup'), lookupAvailable);
  assert.ok(described.capabilities.includes('tree.list'));
  assert.ok(described.capabilities.includes('file.read'));
  assert.equal(described.scopes[0].operations.some(operation => operation.name === 'lookup'), lookupAvailable);
  assert.equal(described.scopes[0].actions.some(action => action.name === 'lookup'), false);
  assert.equal([...described.scopes[0].actions, ...described.scopes[0].operations].filter(action => action.name === 'lookup').length, lookupAvailable ? 1 : 0);
  if (binding !== 'unbound')
    assert.equal((await call(sdk, 'file_read_sek', { ref: workspaceReadRef(`${recordedOwn}/Existing.txt`) })).content, 'Fabricated existing material.');
  const inbox = described.components.find(component => component.kind === 'inbox');
  const operationId = randomUUID();
  const added = await call(sdk, 'material_add_sek', { operationId, under: inbox.addTarget,
    name: 'Åäö, fabricated!', mediaType: 'text/plain', content: Buffer.from('Fabricated import.').toString('base64') });
  assert.equal(added.ok, expectedCode === undefined);
  assert.equal(described.capabilities.includes('material.add'), added.ok);
  assert.equal(Object.hasOwn(own, 'addTarget'), false);
  assert.equal(inbox.operations?.some(operation => operation.name === 'material.add') ?? false, added.ok);
  if (added.ok) {
    assert.equal(inbox.addTarget, workspaceReadRef('Osorterat'));
    assert.equal(added.receipt.name, 'Åäö, fabricated!');
    assert.equal(await readFile(join(location, 'Osorterat', added.receipt.name), 'utf8'), 'Fabricated import.');
    assert.equal((await call(sdk, 'operation_lookup_sek', { operationId })).receipt.outcome, 'confirmed');
  } else {
    assert.equal(added.reason.code, expectedCode);
    assert.equal(added.effect, 'none');
    for (const field of ['accepts', 'addLimit', 'createNames', 'addedFiles'])
      assert.equal(Object.hasOwn(inbox, field), false, field);
    if (binding !== 'unbound') assert.deepEqual(await readdir(join(location, recordedOwn)), ['Existing.txt']);
  }
});

for (const mode of ['local', 'box']) for (const gap of ['own missing', 'ordinary missing', 'own unsupported']) test(`${mode} read-only diagnosis retains the recorded own destination when ${gap}`, async t => {
  const { permitted, location, logs } = await local(t);
  const stateDir = join(logs, '..', 'state');
  const config = await initConfig(process.cwd(), permitted, 'test', { stateDir });
  const recordedOwn = 'Earlier own material', currentOwn = 'Eget material';
  config.layout.folders = config.layout.folders.map(folder => folder === currentOwn ? recordedOwn : folder);
  config.layout.components = config.layout.components.map(component => component.kind === 'own' ? { ...component, folder: recordedOwn } : component);
  const proposal = await initWorkspace(config, { location });
  const initial = await initWorkspace(config, { location, confirm: proposal.confirmation.token });
  assert.equal(initial.ok, true);
  const sdk = await client(t, ['--bundle', bundle, '--workspace-parent', permitted, '--log-dir', logs, '--mode', mode, '--client-label', 'fixture-trial']);
  assert.equal((await sdk.describe()).workspace, initial.workspace.ref);
  const missing = gap === 'ordinary missing' ? 'kurser' : recordedOwn;
  await rm(join(location, missing), { recursive: true });
  if (gap === 'own unsupported') await writeFile(join(location, recordedOwn), 'Fabricated unsupported folder.');
  await mkdir(join(location, currentOwn));
  const marker = await readFile(join(location, '.sekundanten.json'));
  const reservation = await readFile(join(location, '.init-workspace-reservation.json'));
  const entries = await snapshotWithoutCallLog(location);
  const init = await WorkspaceInit.configure(process.cwd(), permitted, 'test', { stateDir, mode });
  const basis = await init.describe(location);
  assert.equal(basis.code, 'PARTIAL');
  assert.equal(basis.step, 'installed');
  assert.equal(basis.mode, mode);
  assert.equal(basis.recordedMode, 'local');
  assert.deepEqual(basis.components, []);
  const parts = await init.inspectLayout(location);
  assert.ok(parts.some(part => part.path === recordedOwn));
  assert.equal(parts.some(part => part.path === currentOwn), false);
  assert.equal(parts.find(part => part.path === missing).status, gap === 'own unsupported' ? 'unavailable' : 'missing');
  const described = await sdk.describe();
  assert.equal(described.code, 'PARTIAL');
  const own = described.components.find(component => component.kind === 'own');
  assert.equal(own.folder, recordedOwn);
  for (const field of ['addTarget', 'accepts', 'addLimit', 'createNames', 'addedFiles'])
    assert.equal(Object.hasOwn(own, field), false, field);
  assert.equal(own.operations?.some(operation => operation.name === 'material.add') ?? false, false);
  assert.equal(described.capabilities.includes('material.add'), false);
  assert.equal(described.capabilities.includes('lookup'), mode === 'box');
  assert.equal(described.scopes[0].actions?.some(action => action.name === 'lookup') ?? false, false);
  assert.equal(own.state, gap === 'ordinary missing' ? 'present' : gap === 'own missing' ? 'missing' : 'unknown');
  if (gap === 'ordinary missing') assert.equal(described.components.find(component => component.folder === missing).state, 'missing');
  assert.deepEqual(await snapshotWithoutCallLog(location), entries);
  assert.deepEqual(await readdir(join(location, currentOwn)), []);
  await assert.rejects(lstat(join(location, '_system/own-work')), { code: 'ENOENT' });
  assert.deepEqual(await readFile(join(location, '.sekundanten.json')), marker);
  assert.deepEqual(await readFile(join(location, '.init-workspace-reservation.json')), reservation);

  // A marker that fails basis validation must never supply an inspection destination.
  const invalid = JSON.parse(marker);
  invalid.layout.components.find(component => component.kind === 'own').folder = '../Unvalidated own material';
  await writeFile(join(location, '.sekundanten.json'), JSON.stringify(invalid));
  assert.equal((await init.describe(location)).code, 'UNKNOWN');
  assert.equal((await init.inspectionComponents(location)).some(component => component.folder === '../Unvalidated own material'), false);
  assert.equal((await init.inspectLayout(location)).some(part => part.path === recordedOwn || part.path.startsWith('../')), false);
});

test('start explains that checked files stay readable while saving and folder logging are unavailable', async t => {
  const { permitted, location, logs } = await local(t);
  const restarted = await client(t, ['--bundle', bundle, '--workspace-parent', permitted, '--log-dir', logs]);
  const setup = await call(restarted, 'init_workspace_sek', { location, confirm: true });
  await rm(join(location, '.init-workspace-reservation.json'));
  const degraded = await call(restarted, 'sekundanten_start');
  assert.equal(degraded.folder.binding, 'bound-degraded');
  assert.equal(degraded.tools.own_work, 'unavailable');
  assert.equal(degraded.tools.init_workspace_sek, 'available');
  assert.match(degraded.say[2], /går att läsa/);
  assert.match(degraded.say[2], /kan inte spara ditt material eller skriva listan/);
  assert.match(degraded.say[2], /förrän anslutningen fungerar igen/);
  const target = { serviceId: 'sekundanten', workspaceId: randomUUID(), objectId: randomUUID() };
  assert.equal((await call(restarted, 'own_work_read', { target })).code, 'WORKSPACE_BINDING_CHANGED');
  const delivery = await call(restarted, 'support_discover');
  assert.equal(delivery.ok, true);
  assert.equal(Object.hasOwn(delivery, 'folderLog'), false);
  const { workspaceRef, ...privateReply } = degraded;
  assert.equal(workspaceRef, setup.workspace.ref);
  assert.doesNotMatch(JSON.stringify(privateReply), /permitted|workspace:/);
});

test('describe and list change only call logs; first save makes private operation directories', async t => {
  const { permitted, location, logs } = await local(t);
  const sdk = await client(t, ['--bundle', bundle, '--workspace-parent', permitted, '--log-dir', logs]);
  const initial = await call(sdk, 'init_workspace_sek', { location, confirm: true });
  const before = (await readdir(location)).sort();
  const marker = await readFile(join(location, '.sekundanten.json'));
  const reservation = await readFile(join(location, '.init-workspace-reservation.json'));
  const described = await call(sdk, 'own_work_describe');
  assert.equal(described.ok, true);
  assert.deepEqual(await call(sdk, 'own_work_list', { workspaceId: described.workspaceId }).then(r => r.documents), []);
  const target = { serviceId: 'sekundanten', workspaceId: described.workspaceId, objectId: randomUUID() };
  assert.equal((await call(sdk, 'own_work_read', { target })).code, 'NOT_FOUND');
  assert.equal((await call(sdk, 'own_work_operation_read', { target, operationId: randomUUID() })).code, 'NOT_FOUND');
  assert.deepEqual((await readdir(location)).sort(), before);
  assert.deepEqual(await readFile(join(location, '.sekundanten.json')), marker);
  assert.deepEqual(await readFile(join(location, '.init-workspace-reservation.json')), reservation);
  assert.deepEqual(await readdir(join(location, 'kurser')), ['Övningskurs (påhittad)']);
  for (const folder of ['min-riktning', 'portfolio', 'Eget material']) assert.deepEqual(await readdir(join(location, folder)), []);
  assert.equal((await readdir(join(location, 'mallar'))).length, 17);
  assert.equal(initial.ok, true);
  const saved = await call(sdk, 'own_work_create', { operationId: randomUUID(), title: 'First save', text: 'Constructed.' });
  assert.equal(saved.state, 'confirmed');
  for (const folder of ['_system', '_system/own-work', '_system/own-work/journal', '_system/own-work/created'])
    if (process.platform !== 'win32') assert.equal((await lstat(join(location, folder))).mode & 0o777, 0o700);
  // A valid current target with no commit journal has no known save under that id; lookup and recovery write nothing.
  await rm(join(location, '_system/own-work/journal'), { recursive: true });
  for (const tool of ['own_work_operation_read', 'own_work_operation_recover']) {
    const reply = await call(sdk, tool, { target: saved.target, operationId: randomUUID() });
    assert.equal(reply.code, 'NOT_FOUND'); assert.equal(reply.effect, 'none');
  }
  await assert.rejects(lstat(join(location, '_system/own-work/journal')), { code: 'ENOENT' });
});

test('every own-work tool refuses before binding without a runtime identity or folder writes', async t => {
  const { permitted, logs } = await local(t);
  const sdk = await client(t, ['--bundle', bundle, '--workspace-parent', permitted, '--log-dir', logs]);
  const target = { serviceId: 'sekundanten', workspaceId: randomUUID(), objectId: randomUUID() }, operationId = randomUUID();
  const requests = [
    ['own_work_describe', {}], ['own_work_list', { workspaceId: target.workspaceId }], ['own_work_read', { target }],
    ['own_work_create', { operationId, title: 'Fabricated', text: 'Constructed.' }],
    ['own_work_commit', { target, operationId, expectedRevision: 'a'.repeat(64), changes: { properties: { set: { title: 'Constructed' } } } }],
    ['own_work_operation_read', { target, operationId }], ['own_work_operation_recover', { target, operationId }],
  ];
  for (const [name, args] of requests) {
    const result = await sdk.callTool({ name, arguments: args });
    assert.equal(result.isError, true, name);
    assert.equal(result.structuredContent.code, 'WORKSPACE_NOT_PROVISIONED', name);
    assert.equal(result.structuredContent.effect, 'none', name);
    assert.equal(Object.hasOwn(result.structuredContent, 'runtimeId'), false, name);
  }
  assert.deepEqual(await readdir(permitted), []);
});

test('a folder-log failure leaves both method deliveries successful and diagnostics recorded', async t => {
  const { permitted, location, logs } = await local(t);
  const sdk = await client(t, ['--bundle', bundle, '--workspace-parent', permitted, '--log-dir', logs]);
  await call(sdk, 'init_workspace_sek', { location, confirm: true });
  await sdk.close();
  await rm(join(location, '_system/logs'), { recursive: true });
  await writeFile(join(location, '_system/logs'), 'Fabricated obstruction');
  const previousFile = await diagnosticFile(logs), previousBytes = await readFile(previousFile, 'utf8');
  const previousRows = previousBytes.trim().split('\n').map(JSON.parse);
  const resumed = await client(t, ['--bundle', bundle, '--workspace-parent', permitted, '--log-dir', logs]);
  const discovered = await call(resumed, 'support_discover');
  const prepared = await call(resumed, 'support_prepare', { id: 'making-sense', releaseIdentity: discovered.releaseIdentity });
  for (const delivery of [discovered, prepared]) {
    assert.equal(delivery.ok, true);
    assert.equal(delivery.folderLog, 'unavailable');
    assert.equal(delivery.diagnostics.status, 'recorded');
    assert.ok(delivery.texts.length >= 2);
    assert.ok(delivery.texts.every(text => text.body.length > 0));
  }
  assert.equal(await readFile(join(location, '_system/logs'), 'utf8'), 'Fabricated obstruction');
  const files = (await readdir(logs)).filter(name => /^delivery-[a-f0-9-]{36}\.jsonl$/.test(name));
  assert.equal(files.length, 2);
  assert.equal(await readFile(previousFile, 'utf8'), previousBytes);
  const newFile = files.map(name => join(logs, name)).find(path => path !== previousFile);
  const rows = await readRows(newFile);
  assert.equal(previousRows.length + rows.length, previousRows.length + 2);
  assert.deepEqual(rows.map(row => row.outcome), ['prepared', 'prepared']);
});

test('create truncates the Unicode filename at 100 characters and keeps unique suffixes', async t => {
  const { permitted, location, logs } = await local(t);
  const sdk = await client(t, ['--bundle', bundle, '--workspace-parent', permitted, '--log-dir', logs]);
  await call(sdk, 'init_workspace_sek', { location, confirm: true });
  const request = { title: 'Å'.repeat(120), text: 'Constructed.' };
  const first = await call(sdk, 'own_work_create', { ...request, operationId: randomUUID() });
  const second = await call(sdk, 'own_work_create', { ...request, operationId: randomUUID() });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(first.name, 'Å'.repeat(100) + '.md');
  assert.equal(second.name, 'Å'.repeat(100) + ' 2.md');
  assert.deepEqual((await readdir(join(location, 'Eget material'))).sort(), [second.name, first.name]);
});
