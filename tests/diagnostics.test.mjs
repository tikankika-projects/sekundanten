import { rows as readRows } from './helpers.mjs';
import assert from "node:assert/strict";
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  chmod,
  mkdtemp,
  mkdir,
  rm,
  readFile,
  writeFile,
  stat,
  symlink,
  lstat,
  utimes,
  realpath,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Diagnostics, diagnosticLimits } from "../dist/diagnostics.js";
import * as diagnostics from '../dist/diagnostics.js';

test('startup ageing uses one rule for supplied files and fallback restart folders', async t => {
  // Whole seconds survive filesystem timestamp conversion exactly at the retention boundary.
  const now = Math.floor(Date.now() / 1000) * 1000, cutoff = now - 7 * 86400_000;
  const old = new Date(cutoff - 60_000), recent = new Date(now);
  for (const fallback of [false, true]) await t.test(fallback ? 'fallback' : 'supplied', async t => {
    const f = await setup(t), processDirectory = fallback ? join(f.dir, randomUUID()) : f.dir;
    if (fallback) await mkdir(processDirectory);
    const ownFile = new Diagnostics(processDirectory).path;
    const table = [];
    async function file(path, age = old, keep = false) {
      await writeFile(path, 'Fabricated diagnostics');
      await utimes(path, age, age);
      table.push({ path, keep });
    }
    // Thirty restarts, then another start with its own file: only the latter remains.
    const restarted = [];
    for (let index = 0; index < 30; index++) {
      const directory = fallback ? join(f.dir, randomUUID()) : f.dir;
      if (fallback) await mkdir(directory);
      const path = join(directory, `delivery-${randomUUID()}.jsonl`);
      await file(path);
      if (fallback) { await utimes(directory, old, old); restarted.push(directory); }
      else restarted.push(path);
    }
    await file(ownFile, old, true);
    if (fallback) await utimes(processDirectory, old, old);
    await file(join(f.dir, 'delivery.jsonl'));
    await file(join(f.dir, `delivery-${randomUUID()}.jsonl`), recent, true);
    await file(join(f.dir, `delivery-${randomUUID()}.jsonl`), new Date(cutoff), true);
    await file(join(f.dir, 'delivery-not-a-uuid.jsonl'), old, true);
    await file(join(f.dir, `.pending-${randomUUID()}`));
    await file(join(f.dir, `.pending-${randomUUID()}`), recent, true);
    await file(join(f.dir, '.pending-not-a-uuid'), old, true);
    await file(join(f.dir, randomUUID()), old, true);
    const nonUuid = join(f.dir, 'operator-notes');
    await mkdir(nonUuid); await file(join(nonUuid, 'delivery.jsonl'), old, true);
    const nested = join(f.dir, randomUUID());
    await mkdir(join(nested, 'nested'), { recursive: true });
    await file(join(nested, 'delivery.jsonl'), old, true);
    const unexpected = join(f.dir, randomUUID());
    await mkdir(unexpected); await file(join(unexpected, 'notes.txt'), old, true);
    const recentFolder = join(f.dir, randomUUID());
    await mkdir(recentFolder);
    await file(join(recentFolder, 'delivery.jsonl'), old, true);
    await file(join(recentFolder, '.write-lock-file'), recent, true);
    const flatFolder = join(f.dir, randomUUID());
    await mkdir(flatFolder); await file(join(flatFolder, 'delivery.jsonl'), old, !fallback);
    await file(join(flatFolder, '.write-lock-file'), old, !fallback);
    await file(join(flatFolder, `.pending-${randomUUID()}`), old, !fallback);
    await utimes(flatFolder, old, old);
    const pendingFolder = join(f.dir, randomUUID());
    await mkdir(pendingFolder);
    await file(join(pendingFolder, `.pending-${randomUUID()}`), old, !fallback);
    const recentPendingFolder = join(f.dir, randomUUID());
    await mkdir(recentPendingFolder);
    await file(join(recentPendingFolder, 'delivery.jsonl'), old, true);
    await file(join(recentPendingFolder, `.pending-${randomUUID()}`), recent, true);
    const empty = join(f.dir, randomUUID()); await mkdir(empty);
    await diagnostics.pruneExpiredDiagnostics(await realpath(f.dir), ownFile, fallback, now);
    for (const { path, keep } of table) {
      if (keep) assert.ok(await lstat(path), path);
      else await assert.rejects(lstat(path), { code: 'ENOENT' }, path);
    }
    for (const path of restarted) await assert.rejects(lstat(path), { code: 'ENOENT' });
    for (const path of [nonUuid, nested, unexpected, recentFolder, recentPendingFolder, empty]) assert.ok(await lstat(path), path);
    if (fallback) await assert.rejects(lstat(pendingFolder), { code: 'ENOENT' });
    // A still-running idle copy safely recreates a pruned file on its next append.
    const idle = new Diagnostics(f.dir);
    await file(idle.path);
    await diagnostics.pruneExpiredDiagnostics(await realpath(f.dir), ownFile, fallback, now);
    await assert.rejects(lstat(idle.path), { code: 'ENOENT' });
    const row = event();
    assert.equal(await idle.append(row), 'recorded');
    assert.deepEqual(JSON.parse(await readFile(idle.path, 'utf8')), row);
  });
});

test('startup ageing preserves linked entries without weakening ordinary ageing checks', async t => {
  const now = Date.now(), old = new Date(now - 8 * 86400_000);
  for (const fallback of [false, true]) await t.test(fallback ? 'fallback symlinks' : 'supplied symlinks', async t => {
    const f = await setup(t), ownFile = new Diagnostics(f.dir).path;
    const outside = join(f.root, 'outside'); await mkdir(outside);
    await writeFile(join(outside, 'delivery.jsonl'), 'Fabricated diagnostics');
    await utimes(join(outside, 'delivery.jsonl'), old, old);
    const linked = join(f.dir, randomUUID());
    const linkedFile = join(f.dir, `delivery-${randomUUID()}.jsonl`);
    const containsLink = join(f.dir, randomUUID());
    try {
      await symlink(outside, linked, process.platform === 'win32' ? 'junction' : 'dir');
      await symlink(join(outside, 'delivery.jsonl'), linkedFile);
      await mkdir(containsLink);
      await symlink(outside, join(containsLink, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
    }
    catch (error) {
      if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
      t.skip('Windows symlink privilege is unavailable (EPERM); enable Developer Mode or the required privilege');
      return;
    }
    await writeFile(join(containsLink, 'delivery.jsonl'), 'Fabricated diagnostics');
    await utimes(join(containsLink, 'delivery.jsonl'), old, old);
    await diagnostics.pruneExpiredDiagnostics(await realpath(f.dir), ownFile, fallback, now);
    for (const path of [linked, linkedFile, containsLink]) assert.ok(await lstat(path));
    assert.equal(await readFile(join(outside, 'delivery.jsonl'), 'utf8'), 'Fabricated diagnostics');
    assert.equal(await readFile(join(containsLink, 'delivery.jsonl'), 'utf8'), 'Fabricated diagnostics');
  });
});

test('startup ageing ignores unavailable and linked parents', async t => {
  const f = await setup(t), old = new Date(Date.now() - 8 * 86400_000);
  const path = join(f.dir, 'delivery.jsonl');
  await writeFile(path, 'Fabricated diagnostics'); await utimes(path, old, old);
  await diagnostics.pruneExpiredDiagnostics(join(f.root, 'absent'), f.path, true);
  assert.ok(await lstat(path));
  await t.test('linked parent', async t => {
    const alias = join(f.root, 'alias');
    try { await symlink(f.dir, alias, process.platform === 'win32' ? 'junction' : 'dir'); }
    catch (error) {
      if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
      t.skip('Windows symlink privilege is unavailable (EPERM); enable Developer Mode or the required privilege');
      return;
    }
    await diagnostics.pruneExpiredDiagnostics(alias, f.path, true);
    assert.ok(await lstat(path));
  });
});

function event(overrides = {}) {
  return {
    timestamp: new Date().toISOString(),
    requestId: randomUUID(),
    instanceId: randomUUID(),
    operation: "support_prepare",
    outcome: "prepared",
    build: "a".repeat(64),
    releaseIdentity: "b".repeat(64),
    prepared: [
      { id: "part", version: "1.0.0", sha256: "c".repeat(64), bytes: 5 },
    ],
    ...overrides,
  };
}
async function setup(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "sekundanten-log-test-")));
  t.after(() => rm(root, { recursive: true, force: true,
    ...(process.platform === 'win32' ? { maxRetries: 5, retryDelay: 100 } : {}) }));
  const dir = join(root, "diagnostics");
  await mkdir(dir, { mode: 0o700 });
  const log = new Diagnostics(dir);
  return { root, dir, path: log.path, log };
}

test("documented trial diagnostics preparation repairs an existing directory and permits an append", { skip: process.platform === 'win32' }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "sekundanten-trial-preparation-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const state = join(root, "state"), dir = join(state, "logs");
  await mkdir(dir, { recursive: true });
  await chmod(dir, 0o755);
  const trial = await readFile("docs/TRIAL.md", "utf8");
  const buildCommands = trial.match(/```sh\n([\s\S]*?)\n```/)[1];
  const preparation = buildCommands.split("\n").filter(line => line.startsWith('sekundanten_logs=') || line.includes('"$sekundanten_logs"')).join("\n");
  assert.ok(preparation, "the trial must document diagnostics preparation");
  await promisify(execFile)("/bin/sh", ["-eu", "-c", preparation], { cwd: root, env: { ...process.env, SEKUNDANTEN_STATE_DIR: state } });
  const row = event();
  const log = new Diagnostics(dir);
  assert.equal(await log.append(row), "recorded");
  if (process.platform !== 'win32') assert.equal((await stat(dir)).mode & 0o777, 0o700);
  assert.deepEqual(JSON.parse(await readFile(log.path, "utf8")), row);
});

test("retains only recent entries within byte and record limits", async (t) => {
  const f = await setup(t);
  const expired = event({ timestamp: "2000-01-01T00:00:00.000Z" });
  const rows = [
    expired,
    ...Array.from({ length: 1000 }, () => event({ prepared: [] })),
  ];
  await writeFile(
    f.path,
    rows.map((row) => JSON.stringify(row)).join("\n") + "\n",
    { mode: 0o600 },
  );
  assert.equal(await f.log.append(event()), "recorded");
  const result = (await readFile(f.path, "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.ok(result.length <= diagnosticLimits.maxRecords);
  assert.ok((await stat(f.path)).size <= diagnosticLimits.maxBytes);
  assert.ok(result.every((row) => row.timestamp !== expired.timestamp));
  if (process.platform !== 'win32') assert.equal((await stat(f.path)).mode & 0o777, 0o600);
});

test("serialises concurrent calls and refuses additional content fields", async (t) => {
  const f = await setup(t);
  assert.deepEqual(
    await Promise.all(Array.from({ length: 12 }, () => f.log.append(event()))),
    Array(12).fill("recorded"),
  );
  assert.equal(
    await f.log.append(event({ answer: "PRIVATE CONTENT" })),
    "unavailable",
  );
  const text = await readFile(f.path, "utf8");
  assert.equal(text.trim().split("\n").length, 12);
  assert.doesNotMatch(text, /PRIVATE CONTENT/);
});

test('private Windows diagnostics do not start a lock helper', async t => {
  const f = await setup(t), processes = createRequire(import.meta.url)('node:child_process');
  const spawn = processes.spawn, execFile = processes.execFile;
  let helpers = 0;
  processes.spawn = processes.execFile = () => { helpers++; throw Error('Fabricated forbidden helper'); };
  syncBuiltinESMExports();
  try {
    const log = new Diagnostics(f.dir, 'win32');
    assert.equal(await log.append(event()), 'recorded');
    assert.equal(helpers, 0);
    assert.equal((await readFile(log.path, 'utf8')).trim().split('\n').length, 1);
    await assert.rejects(lstat(join(f.dir, '.write-lock-file')), { code: 'ENOENT' });
  } finally { processes.spawn = spawn; processes.execFile = execFile; syncBuiltinESMExports(); }
});

test('a historical Windows lock file cannot disable private diagnostics', async t => {
  const f = await setup(t), lock = join(f.dir, '.write-lock-file');
  await writeFile(lock, 'Fabricated historical lock');
  const log = new Diagnostics(f.dir, 'win32');
  assert.equal(await log.append(event()), 'recorded');
  assert.equal((await readFile(log.path, 'utf8')).trim().split('\n').length, 1);
  assert.equal(await readFile(lock, 'utf8'), 'Fabricated historical lock');
});

test("rows with outcomes from earlier builds are still read and later appends succeed", async (t) => {
  const f = await setup(t);
  const historical = ["new", "existing", "local-divergence", "incomplete", "conflict", "partial", "unknown"]
    .map((outcome) => event({ operation: "init_workspace_sek", outcome, prepared: [] }));
  await writeFile(
    f.path,
    historical.map((row) => JSON.stringify(row)).join("\n") + "\n",
    { mode: 0o600 },
  );
  assert.equal(await f.log.append(event()), "recorded");
  const rows = await readRows(f.path);
  assert.deepEqual(rows.slice(0, historical.length), historical);
  assert.equal(rows.length, historical.length + 1);
  assert.equal(
    await f.log.append(event({ operation: "init_workspace_sek", outcome: "new" })),
    "unavailable",
  );
});

test("corrupt logs and symlinks are not overwritten", { skip: process.platform === 'win32' }, async (t) => {
  const f = await setup(t);
  await writeFile(f.path, "broken log");
  assert.equal(await f.log.append(event()), "unavailable");
  assert.equal(await readFile(f.path, "utf8"), "broken log");
  await rm(f.path);
  const other = join(f.root, "other");
  await writeFile(other, "keep");
  await symlink(other, f.path);
  assert.equal(await f.log.append(event()), "unavailable");
  assert.equal(await readFile(other, "utf8"), "keep");
});

test('an abandoned POSIX directory lock cannot disable a private diagnostics copy', { skip: process.platform === 'win32' }, async t => {
  const f = await setup(t);
  await mkdir(join(f.dir, '.write-lock'));
  assert.equal(await f.log.append(event()), 'recorded');
  assert.equal((await readFile(f.path, 'utf8')).trim().split('\n').length, 1);
});
