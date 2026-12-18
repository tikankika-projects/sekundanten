import { diagnosticFile, cleanupAfterTest, methodReply, checkoutDiagnostics, chosenRootFixture, snapshot } from './helpers.mjs';
import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { mkdir, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Workspace } from "../dist/workspace.js";
import { initConfig, WorkspaceInit } from "../dist/init-workspace.js";

const profile = "reviewing-and-reworking-text";
const layout = JSON.parse(await readFile("workspace-layout.json", "utf8"));
const { version } = JSON.parse(await readFile("dist/build.json", "utf8"));
const replyKeys = ["ok", "service", "version", "extension", "contractVersion", "mode", "workspace", "created", "alreadyInitialised", "legacy", "scopes", "recordedMode", "allowedRoot", "pointer", "confirmedBy", "instance", "personLanguage", "language", "loggingNotice"];
const legacyMarker = { format: "sekundanten-workspace-1", workspaceId: "12345678-1234-4234-8234-123456789012",
  setupId: "87654321-4321-4321-8321-210987654321", language: "sv", created: "2026-10-15T12:00:00.000Z",
  libraryIdentity: "a".repeat(64), installedInventorySha256: "b".repeat(64) };

async function local(t) {
  const path = await chosenRootFixture(t, 'workspace');
  const diagnostics = await checkoutDiagnostics(t, "workspace-test");
  const permitted = join(path, "permitted");
  await mkdir(permitted, { mode: 0o700 });
  return { path, permitted, diagnostics, location: join(permitted, "Sekundanten") };
}
async function client(t, permitted, logs) {
  const value = new Client({ name: "workspace-proof", version: "1" });
  cleanupAfterTest(t, () => value.close(), 'close');
  await value.connect(new StdioClientTransport({
    command: process.execPath,
    args: [resolve("dist/index.js"), "--experiment", profile, "--log-dir", logs, "--workspace-parent", permitted],
    cwd: process.cwd(), stderr: "pipe", env: { ...process.env, SEKUNDANTEN_STATE_DIR: join(logs, "../state") },
  }));
  return value;
}
const init = async (sdk, args) => (await sdk.callTool({ name: "init_workspace_sek", arguments: args })).structuredContent;
const choose = async (sdk, location) => {
  const asked = await init(sdk, { location });
  return asked.code === "NEEDS_CONFIRMATION" ? init(sdk, { location, confirm: asked.confirmation.token }) : asked;
};
const discover = async (sdk) => methodReply(await sdk.callTool({ name: "support_discover", arguments: {} }));
/** The runtime check wired as index.ts wires it: Sekundanten's layout and the basis's read-only judgement. */
async function runtimeCheck(permitted, declared = layout.layout) {
  const basis = await WorkspaceInit.configure(process.cwd(), permitted, version, { stateDir: join(permitted, "../runtime-state") });
  return Workspace.configure(permitted, declared, location => basis.describe(location));
}
/** Runs the vendored basis driver with Sekundanten's own configuration, as test instrumentation only. */
async function driver(permitted, location, step = {}) {
  const config = await initConfig(process.cwd(), permitted, version, { stateDir: join(permitted, "../driver-state") });
  return spawnSync(process.execPath, ["vendor/init-basis/driver.mjs"], {
    input: JSON.stringify({ config, request: { location }, operation: "init", askHost: "accept", ...step }), encoding: "utf8" });
}

test("actual SDK init installs declared folders, 36 method files and two templates after token confirmation, then binds", async (t) => {
  const { path, permitted, diagnostics, location } = await local(t);
  const sdk = await client(t, permitted, join(diagnostics, "logs"));
  const tools = (await sdk.listTools()).tools;
  assert.deepEqual(tools.map(tool => tool.name), ["support_discover", "support_prepare", "method_read_sek", "init_workspace_sek", "workspace_tree_sek", "file_read_sek", "workspace_file_sek", "upgrade_workspace_sek"]);
  for (const name of ['next_step_sek', 'ai_requests_read_sek', 'memos_read_sek', 'memo_add_sek', 'ai_request_done_sek', 'ai_request_drop_sek'])
    assert.equal((await sdk.callTool({ name, arguments: {} })).isError, true);
  assert.doesNotMatch(sdk.getInstructions(), /sekundanten_start/);
  const notice = 'Det här är en testversion av Sekundanten. Den kan ändras och innehålla fel. Om AI:n inte har hela filen oförändrad lägger du den själv i Osorterat.';
  assert.ok(sdk.getInstructions().includes(`Mention this notice to the person once at the start: ${notice}`));
  assert.deepEqual(Object.keys(tools[3].inputSchema.properties), ["root", "location", "confirm"]);
  assert.equal(tools[3].inputSchema.required, undefined);
  for (const tool of tools.slice(0, 4)) assert.equal(tool.inputSchema.additionalProperties, false);
  const before = await discover(sdk);
  assert.equal(before.ok, true);
  assert.equal(before.workspace.binding, "unbound");
  assert.equal(Object.hasOwn(before.workspace, "ref"), false);
  const requiredResult = await sdk.callTool({ name: "init_workspace_sek", arguments: {} });
  const required = requiredResult.structuredContent;
  assert.equal(required.code, "LOCATION_REQUIRED");
  // The first answer carries a confirmation to act on, so it is an expected question and not an MCP error; its scopes are withheld until set-up succeeds.
  assert.equal(typeof required.confirmation.token, "string");
  assert.deepEqual(required.scopes, []);
  assert.deepEqual(requiredResult, { structuredContent: required, content: [{ type: "text", text: JSON.stringify(required) }] });
  const askedResult = await sdk.callTool({ name: "init_workspace_sek", arguments: { location } });
  const asked = askedResult.structuredContent;
  // The expected confirmation request is not an MCP error; the basis reply is returned unchanged.
  assert.deepEqual(askedResult, { structuredContent: asked, content: [{ type: "text", text: JSON.stringify(asked) }] });
  assert.equal(asked.ok, false);
  assert.equal(asked.code, "NEEDS_CONFIRMATION");
  assert.deepEqual(asked.workspace, { ref: null, path: location });
  assert.deepEqual(await readdir(permitted), []);
  const createdResult = await sdk.callTool({ name: "init_workspace_sek", arguments: { location, confirm: asked.confirmation.token } });
  const created = createdResult.structuredContent;
  assert.deepEqual(createdResult, { structuredContent: created, content: [{ type: "text", text: JSON.stringify(created) }] });
  assert.deepEqual(Object.keys(created).sort(), [...replyKeys, 'personView', 'practiceCourse', 'personTexts', 'message'].sort());
  assert.deepEqual(created.personView, { textFields: ['/personTexts'], firstSentence: '/personTexts', initialView: 'generic' });
  assert.equal(created.practiceCourse.state, 'added');
  assert.deepEqual(created.personTexts, created.practiceCourse.personTexts);
  assert.equal(created.ok, true);
  assert.equal(created.service, "sek");
  assert.equal(created.version, version);
  assert.equal(created.mode, "local");
  assert.equal(created.contractVersion, "0.0.4");
  assert.equal(created.alreadyInitialised, false);
  assert.equal(created.legacy, false);
  assert.match(created.workspace.ref, /^workspace:/);
  assert.equal(created.workspace.path, location);
  assert.deepEqual(created.scopes, [{ ref: "scope:workspace", kind: "workspace" }]);
  const folders = [...layout.layout.folders].sort((a, b) => a.split('/').length - b.split('/').length || Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const courseLayout = JSON.parse(await readFile('course-layout.json', 'utf8'));
  const practiceManifest = JSON.parse(await readFile('assets/practice-course/manifest.json', 'utf8'));
  const practice = 'kurser/Övningskurs (påhittad)';
  const coursePaths = [practice,
    ...[...courseLayout.folders, 'anteckningar', 'texter', 'sparat'].sort((a, b) => a.split('/').length - b.split('/').length).map(path => `${practice}/${path}`),
    ...courseLayout.copies.map(copy => `${practice}/${copy.path}`),
    ...practiceManifest.courses.sv.files.map(path => `${practice}/${path}`),
    `${practice}/_system/ps-manifest.json`, `${practice}/${courseLayout.record}`];
  assert.deepEqual(created.created, [".init-workspace-reservation.json", ...folders, ...layout.layout.files.map(file => file.path), ".sekundanten.json", "_system/ps-manifest.json", ...coursePaths]);
  assert.deepEqual((await snapshot(location)).map(([path]) => path),
    [".init-workspace-reservation.json", ".sekundanten.json", "_system", "_system/ps-manifest.json", ...layout.layout.folders, ...layout.layout.files.map(file => file.path), ...coursePaths].sort());
  const marker = JSON.parse(await readFile(join(location, ".sekundanten.json"), "utf8"));
  assert.equal(marker.workspace, created.workspace.ref);
  assert.deepEqual(marker.layout.folders, layout.layout.folders);
  assert.deepEqual(marker.layout.files, await Promise.all(layout.layout.files.map(async file => {
    const source = await readFile(file.source);
    assert.deepEqual(await readFile(join(location, file.path)), source);
    return { path: file.path, sha256: createHash("sha256").update(source).digest("hex") };
  })));
  assert.deepEqual(marker.layout.components, layout.layout.components);
  assert.deepEqual(marker.layout.components.map(component => [component.id, component.scope.ref, component.presentation]), [
    ["courses", "scope:workspace", ["tree"]], ["templates", "scope:workspace", ["tree"]],
    ["portfolio", "scope:workspace", ["tree"]], ["own", "scope:workspace", ["tree"]]]);
  const after = await discover(sdk);
  assert.deepEqual(after.texts, before.texts);
  assert.deepEqual(after.workspace, { binding: "bound", ref: created.workspace.ref, layout: "current", root: "same", marker: "valid",
    folders: layout.layout.folders.map(folder => ({ path: folder, status: "present" })), completion: { status: "complete" }, saveRecords: 'current',
    message: after.workspace.message });
  const empty = join(permitted, "empty");
  await mkdir(empty);
  const second = await choose(sdk, empty);
  assert.equal(second.ok, true);
  assert.equal((await discover(sdk)).workspace.ref, second.workspace.ref);
  const logs = await readFile(await diagnosticFile(join(diagnostics, "logs")), "utf8");
  assert.doesNotMatch(logs, /Sekundanten|permitted|workspace:|kurser|location/);
  for (const outcome of ["LOCATION_REQUIRED", "NEEDS_CONFIRMATION", "created"]) assert.ok(logs.includes(`"outcome":"${outcome}"`));
});

test("a repeat reports alreadyInitialised and changes nothing, and a new instance binds the same workspace", async (t) => {
  const { path, permitted, diagnostics, location } = await local(t);
  const sdk = await client(t, permitted, join(diagnostics, "logs"));
  const first = await choose(sdk, location);
  await writeFile(join(location, "Eget material", "anteckning.md"), "Fabricated own material.");
  const before = await snapshot(permitted);
  for (const args of [{ location }, { location, confirm: true }]) {
    const repeat = await init(sdk, args);
    assert.equal(repeat.ok, true);
    assert.equal(repeat.alreadyInitialised, true);
    assert.equal(repeat.legacy, false);
    assert.deepEqual(repeat.created, []);
    assert.equal(repeat.workspace.ref, first.workspace.ref);
    assert.deepEqual(await snapshot(permitted), before);
  }
  const restarted = await client(t, permitted, join(diagnostics, "logs-restart"));
  assert.equal((await discover(restarted)).workspace.binding, "bound");
  assert.equal((await init(restarted, { location })).alreadyInitialised, true);
  assert.equal((await discover(restarted)).workspace.ref, first.workspace.ref);
  assert.deepEqual(await snapshot(permitted), before);
});

test("separate SDK processes initialising one location produce exactly one creator", async (t) => {
  const { path, permitted, diagnostics, location } = await local(t);
  const one = await client(t, permitted, join(diagnostics, "one"));
  const two = await client(t, permitted, join(diagnostics, "two"));
  const results = await Promise.all([choose(one, location), choose(two, location)]);
  assert.equal(results.filter(result => result.ok && !result.alreadyInitialised).length, 1);
  const repeat = await init(two, { location });
  assert.equal(repeat.alreadyInitialised, true);
  assert.equal(repeat.workspace.ref, results.find(result => result.ok && !result.alreadyInitialised).workspace.ref);
});

test("foreign, overlapping and out-of-bounds locations are refused without any change", async (t) => {
  const { path, permitted, diagnostics, location } = await local(t);
  const sdk = await client(t, permitted, join(diagnostics, "logs"));
  const cases = [
    ["learner file", async folder => writeFile(join(folder, "learner.txt"), "Fabricated private work."), "FOREIGN_FOLDER"],
    ["nested folder", async folder => mkdir(join(folder, "own-work")), "FOREIGN_FOLDER"],
    ["noise-named folder", async folder => mkdir(join(folder, ".DS_Store")), "FOREIGN_FOLDER"],
    ["development seed", async folder => writeFile(join(folder, ".sekundanten-workspace.json"), "{}"), "WORKSPACE_OVERLAP"],
    ["other service", async folder => { await mkdir(join(folder, "Teaching_Suite/_meta"), { recursive: true }); await writeFile(join(folder, "Teaching_Suite/_meta/profession.json"), "{}"); }, "SERVICE_OVERLAP"],
  ];
  for (const [name, prepare, code] of cases) {
    const folder = join(permitted, name.replace(/ /g, "-"));
    await mkdir(folder);
    await prepare(folder);
    const before = await snapshot(permitted);
    const refused = await init(sdk, { location: folder, confirm: true });
    assert.equal(refused.ok, false, name);
    assert.equal(refused.code, code, name);
    assert.equal(refused.alreadyInitialised, false);
    assert.deepEqual(refused.created, []);
    assert.deepEqual(await snapshot(permitted), before, name);
  }
  assert.equal((await choose(sdk, location)).ok, true);
  const before = await snapshot(permitted);
  assert.equal((await init(sdk, { location: join(location, "kurser", "inner"), confirm: true })).code, "WORKSPACE_OVERLAP");
  for (const outside of [permitted, path, join(permitted, "missing", "deeper"), "relative/location", permitted + "/./x"])
    assert.equal((await init(sdk, { location: outside, confirm: true })).code, "LOCATION_INVALID", outside);
  assert.deepEqual(await snapshot(permitted), before);
});

test("operating-system noise does not make a folder foreign and is left untouched", async (t) => {
  const { path, permitted, diagnostics, location } = await local(t);
  const sdk = await client(t, permitted, join(diagnostics, "logs"));
  await mkdir(location);
  const noise = Buffer.from([0, 0, 0, 1, 66, 117, 100, 49]);
  await writeFile(join(location, ".DS_Store"), noise);
  assert.equal((await init(sdk, { location })).code, "NEEDS_CONFIRMATION");
  const created = await choose(sdk, location);
  assert.equal(created.ok, true);
  assert.equal(created.created.includes(".DS_Store"), false);
  assert.deepEqual(await readFile(join(location, ".DS_Store")), noise);
});

test("a legacy .sekundanten.json is recognised read-only and never bound", async (t) => {
  const { path, permitted, diagnostics, location } = await local(t);
  const sdk = await client(t, permitted, join(diagnostics, "logs"));
  await mkdir(join(location, "methodology"), { recursive: true });
  await writeFile(join(location, ".sekundanten.json"), JSON.stringify(legacyMarker) + "\n");
  await writeFile(join(location, "library-inventory.json"), "{}\n");
  await writeFile(join(location, "methodology", "foundation.md"), "Fabricated legacy copy.\n");
  const before = await snapshot(permitted);
  for (const args of [{ location }, { location, confirm: true }]) {
    const legacy = await init(sdk, args);
    assert.equal(legacy.ok, true);
    assert.equal(legacy.alreadyInitialised, true);
    assert.equal(legacy.legacy, true);
    assert.deepEqual(legacy.workspace, { ref: "legacy:sek-workspace-1", path: location });
    assert.deepEqual(legacy.created, []);
    assert.deepEqual(legacy.scopes, [{ ref: "scope:workspace", kind: "workspace" }]);
    assert.deepEqual(await snapshot(permitted), before);
  }
  assert.equal((await discover(sdk)).workspace.binding, "unbound");
  const { language, ...incomplete } = legacyMarker;
  assert.equal(language, "sv");
  await writeFile(join(location, ".sekundanten.json"), JSON.stringify(incomplete) + "\n");
  const malformed = await snapshot(permitted);
  const unknown = await init(sdk, { location, confirm: true });
  assert.equal(unknown.code, "UNKNOWN");
  assert.equal(unknown.step, "marker");
  assert.deepEqual(await snapshot(permitted), malformed);
});

test("interrupted runs are reported partial or unknown, never resumed, and publish no binding", async (t) => {
  for (const [crashAfter, step] of [["reserved", "reserved"], ["folder:mallar", "reserved"], ["verified", "files:" + layout.layout.files.length]]) {
    const { path, permitted, diagnostics, location } = await local(t);
    const crashed = await driver(permitted, location, { crashAfter });
    assert.equal(crashed.status, 73, crashed.stderr);
    await assert.rejects(readFile(join(location, ".sekundanten.json")), { code: "ENOENT" });
    const sdk = await client(t, permitted, join(diagnostics, "logs"));
    const before = await snapshot(permitted);
    const partial = await init(sdk, { location, confirm: true });
    assert.equal(partial.ok, false);
    assert.equal(partial.code, "PARTIAL", crashAfter);
    assert.equal(partial.step, step, crashAfter);
    assert.deepEqual(partial.created, []);
    assert.deepEqual(await snapshot(permitted), before);
    assert.equal((await discover(sdk)).workspace.binding, "unbound");
    if (crashAfter === "verified") {
      await writeFile(join(location, ".init-workspace-reservation.json"), "not json");
      const unreadable = await snapshot(permitted);
      const unknown = await init(sdk, { location, confirm: true });
      assert.equal(unknown.code, "UNKNOWN");
      assert.equal(unknown.step, "reservation");
      assert.deepEqual(await snapshot(permitted), unreadable);
    }
  }
  const { permitted, location } = await local(t);
  const failed = JSON.parse((await driver(permitted, location, { failAfter: "verified" })).stdout).reply;
  assert.equal(failed.code, "PARTIAL");
  assert.equal(failed.step, "before-marker");
});

test("workspace.ts binds only a completed workspace, reports divergence and never writes", { skip: process.platform === 'win32' }, async (t) => {
  const compiled = await readFile("dist/workspace.js", "utf8");
  assert.match(compiled, /import \{ lstat, realpath \} from "node:fs\/promises";/);
  assert.doesNotMatch(compiled, /writeFile|mkdir|rename|unlink|rmdir|\brm\(|copyFile|symlink|appendFile|truncate|\bopen\(|O_CREAT|O_WRONLY/);
  const { path, permitted, diagnostics, location } = await local(t);
  const crashed = join(permitted, "crashed");
  assert.equal((await driver(permitted, crashed, { crashAfter: "verified" })).status, 73);
  const reply = JSON.parse((await driver(permitted, location)).stdout).reply;
  assert.equal(reply.ok, true);
  const watched = async (action) => {
    const before = await snapshot(path);
    const result = await action();
    assert.deepEqual(await snapshot(path), before);
    return result;
  };
  const workspace = await runtimeCheck(permitted);
  for (const [where, ref] of [[crashed, reply.workspace.ref], [location, "workspace:other"], [path, reply.workspace.ref]]) {
    await watched(() => workspace.bind(where, ref));
    assert.equal((await watched(() => workspace.check())).binding, "unbound");
  }
  await watched(() => workspace.bind(location, reply.workspace.ref));
  assert.equal((await watched(() => workspace.check())).binding, "bound");
  const differing = await runtimeCheck(permitted, { ...layout.layout, folders: [...layout.layout.folders, "extra"] });
  await differing.bind(location, reply.workspace.ref);
  assert.equal((await differing.check()).layout, "differs");
  const markerPath = join(location, ".sekundanten.json");
  const marker = await readFile(markerPath);
  const check = () => watched(() => workspace.check());
  await rm(join(location, "mallar"), { recursive: true });
  let result = await check();
  assert.equal(result.binding, "bound-degraded");
  assert.deepEqual(result.folders.find(folder => folder.path === "mallar"), { path: "mallar", status: "missing" });
  await writeFile(join(location, "mallar"), "Fabricated file in place of a folder.");
  assert.equal((await check()).folders.find(folder => folder.path === "mallar").status, "unsupported");
  await rm(join(location, "mallar")); await mkdir(join(location, "mallar"));
  for (const folder of layout.layout.folders.filter(path => path.startsWith('mallar/')))
    await mkdir(join(location, folder), { recursive: true });
  assert.equal((await check()).binding, "bound");
  await writeFile(markerPath, JSON.stringify(JSON.parse(marker), null, 1));
  assert.equal((await check()).marker, "changed");
  await writeFile(markerPath, "{}");
  assert.equal((await check()).marker, "incompatible");
  await rm(markerPath);
  result = await check();
  assert.equal(result.marker, "missing");
  assert.equal(result.binding, "bound-degraded");
  await writeFile(markerPath, marker);
  assert.equal((await check()).binding, "bound");
  await rename(location, join(permitted, "moved"));
  assert.equal((await check()).root, "missing");
  await symlink(join(permitted, "moved"), location);
  result = await check();
  assert.equal(result.root, "replaced");
  assert.equal(result.binding, "bound-degraded");
  assert.equal(result.ref, reply.workspace.ref);
  await assert.rejects(Workspace.configure("", layout.layout, async () => { throw new Error("unused"); }), { code: "WORKSPACE_INVALID" });
});

test("a second bind held until the first completes never reassigns the first binding", async (t) => {
  const { permitted } = await local(t);
  const first = join(permitted, "first"), second = join(permitted, "second");
  const a = JSON.parse((await driver(permitted, first)).stdout).reply, b = JSON.parse((await driver(permitted, second)).stdout).reply;
  assert.equal(a.ok && b.ok, true);
  // Hold the second bind's marker lstat behind a gate. workspace.js imports lstat from node:fs/promises, whose
  // named exports follow the patched built-in after syncBuiltinESMExports; no production code changes.
  const promises = createRequire(import.meta.url)("node:fs/promises"), original = promises.lstat;
  t.after(() => { promises.lstat = original; syncBuiltinESMExports(); });
  for (const [winner, loser] of [[[first, a.workspace.ref], [second, b.workspace.ref]], [[second, b.workspace.ref], [first, a.workspace.ref]]]) {
    const workspace = await runtimeCheck(permitted);
    const held = join(loser[0], ".sekundanten.json");
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    promises.lstat = async (path, ...rest) => { if (path === held) await gate; return original(path, ...rest); };
    syncBuiltinESMExports();
    const firstBind = workspace.bind(...winner);
    const secondBind = workspace.bind(...loser);
    await firstBind;
    assert.equal((await workspace.check()).ref, winner[1]);
    release();
    await secondBind;
    promises.lstat = original; syncBuiltinESMExports();
    const result = await workspace.check();
    assert.equal(result.ref, winner[1]);
    assert.equal(result.binding, "bound");
  }
});

test("a missing, malformed or mismatched reservation after completion is reported as not intact", async (t) => {
  const { path, permitted, diagnostics, location } = await local(t);
  const reply = JSON.parse((await driver(permitted, location)).stdout).reply;
  assert.equal(reply.ok, true);
  const workspace = await runtimeCheck(permitted);
  await workspace.bind(location, reply.workspace.ref);
  const intact = await workspace.check();
  assert.equal(intact.binding, "bound");
  assert.deepEqual(intact.completion, { status: "complete" });
  const reservationPath = join(location, ".init-workspace-reservation.json");
  const reservation = await readFile(reservationPath);
  const other = JSON.stringify({ ...JSON.parse(reservation), workspace: "workspace:other" }) + "\n";
  for (const change of [() => rm(reservationPath), () => writeFile(reservationPath, "{"), () => writeFile(reservationPath, other)]) {
    await rm(reservationPath, { force: true });
    await writeFile(reservationPath, reservation);
    await change();
    const before = await snapshot(path);
    const result = await workspace.check();
    assert.deepEqual(await snapshot(path), before);
    assert.equal(result.binding, "bound-degraded");
    assert.equal(result.root, "same");
    assert.equal(result.marker, "valid");
    assert.deepEqual(result.completion, { status: "not-established", code: "UNKNOWN", step: "reservation" });
  }
  await rm(reservationPath, { force: true });
  await writeFile(reservationPath, reservation);
  assert.equal((await workspace.check()).binding, "bound");
});
