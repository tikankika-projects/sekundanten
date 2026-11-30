import { testTime } from './time.mjs';
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { performance } from "node:perf_hooks";
import { parseDocument } from "yaml";
import { loadCatalogue } from "../dist/catalogue.js";
import { hash } from "./helpers.mjs";

// Retain the original error fields used by the refusal assertions, while making
// an unexpected exit distinguishable from the command's own deadline.
function run(t, label, args, { timeout, ...options }) {
  const started = performance.now();
  return new Promise((resolve, reject) => {
    let limitFired = false, settled = false, timer, exitTimer;
    let stderrSample = Buffer.alloc(0), stderrBytes = 0;
    const finish = (error, stdout = '', stderr = '') => {
      if (settled) return;
      settled = true; clearTimeout(timer); clearTimeout(exitTimer);
      const evidence = { command: label, durationMs: Math.round(performance.now() - started), limitMs: timeout,
        exitCode: typeof error?.code === 'number' ? error.code : child.exitCode,
        errorCode: typeof error?.code === 'string' ? error.code : null,
        signal: error?.signal ?? child.signalCode, limitFired,
        stderr: stderrSample.toString('utf8'), stderrTruncated: stderrBytes > stderrSample.length };
      t.diagnostic(JSON.stringify(evidence));
      if (error) {
        error.stdout = stdout; error.stderr = stderr; error.evidence = evidence;
        error.message = `${label} failed: ${JSON.stringify(evidence)}`;
        reject(error);
      } else resolve({ stdout, stderr });
    };
    const child = execFile(process.execPath, args, { ...options, timeout: 0, killSignal: 'SIGKILL' }, finish);
    child.stderr.on('data', bytes => {
      const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
      stderrBytes += buffer.length;
      const remaining = 4096 - stderrSample.length;
      if (remaining > 0) stderrSample = Buffer.concat([stderrSample, buffer.subarray(0, remaining)]);
    });
    timer = setTimeout(() => {
      limitFired = true; child.kill('SIGKILL');
      // Even an unconfirmed exit must not leave this command promise pending.
      exitTimer = setTimeout(() => {
        child.stdout.destroy(); child.stderr.destroy(); child.unref();
        finish(Object.assign(new Error(), { code: 'COMMAND_EXIT_UNCONFIRMED' }));
      }, testTime(1000));
    }, timeout);
  });
}
const script = resolve("tools/refresh-method-hashes.mjs");
const verifier = resolve("tools/verify-method-library.mjs");
const inventoryName = "method-library-inventory.json";
const manifests = [
  ["method-manifest.json", "production"],
  ["experiment-manifest.json", "making-content-intelligible"],
  ["reviewing-text-experiment-manifest.json", "reviewing-and-reworking-text"],
  ["workspace-init-experiment-manifest.json", "reviewing-and-reworking-text"],
];
const names = [inventoryName, ...manifests.map(([name]) => name)];
const publicKeys = new Set(Object.keys(JSON.parse(await readFile(
  'vendor/public-metadata/public-metadata.schema.json', 'utf8')).properties));
const refresh = (t, root) => run(t, 'refresh', [script], { cwd: root, timeout: testTime(15_000) });
const readJson = async (root, name) => JSON.parse(await readFile(join(root, name), "utf8"));
const snapshot = root => Promise.all(names.map(name => readFile(join(root, name))));

test('refresh command evidence distinguishes a non-zero exit from a fired limit and bounds stderr', async t => {
  await assert.rejects(run(t, 'fabricated-exit', ['-e', 'process.stderr.write("x".repeat(5000)); process.exitCode = 7'], { timeout: testTime(1000) }), error => {
    assert.equal(error.code, 7); assert.equal(error.evidence.exitCode, 7); assert.equal(error.evidence.signal, null);
    assert.equal(error.evidence.limitFired, false); assert.equal(error.evidence.stderr.length, 4096);
    assert.equal(error.evidence.stderrTruncated, true); assert.ok(error.message.length < 5000);
    return true;
  });
  await assert.rejects(run(t, 'fabricated-timeout', ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'], { timeout: testTime(200) }), error => {
    assert.equal(error.evidence.limitFired, true); assert.equal(error.evidence.signal, 'SIGKILL');
    assert.equal(error.evidence.stderr, ''); return true;
  });
});

async function libraryCopy(t, complete = false) {
  const started = performance.now();
  const root = await mkdtemp(join(tmpdir(), "method hashes å-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const entries = ["methodology", ...names];
  if (complete) entries.push("dist", "tests", "tools", "vendor", "package.json", "templates",
    "workspace-layout.json", "context-declaration.json", "course-layout.json", "course-kinds.json");
  for (const name of entries) await cp(name, join(root, name), { recursive: true });
  if (complete) await symlink(resolve("node_modules"), join(root, "node_modules"), process.platform === "win32" ? "junction" : "dir");
  t.diagnostic(JSON.stringify({ phase: 'fixture-copy', complete, durationMs: Math.round(performance.now() - started) }));
  return root;
}

test('the refresh command executes through a directory alias instead of silently doing nothing', async t => {
  const root = await libraryCopy(t);
  const original = await readJson(root, inventoryName), stale = structuredClone(original);
  stale.files[0].sha256 = '0'.repeat(64);
  await writeFile(join(root, inventoryName), JSON.stringify(stale));
  const alias = join(root, 'tool-alias');
  await symlink(resolve('tools'), alias, process.platform === 'win32' ? 'junction' : 'dir');
  await run(t, 'refresh-via-alias', [join(alias, 'refresh-method-hashes.mjs')], { cwd: root, timeout: testTime(15_000) });
  assert.equal((await readJson(root, inventoryName)).files[0].sha256, original.files[0].sha256);
});

test("refreshes a stripped library and its declarations so verification and all catalogues pass", { timeout: testTime(300_000) }, async t => {
  const root = await libraryCopy(t, true);
  const candidate = await readJson(root, inventoryName);
  // Property order is not part of the declaration: also exercise a final reason.
  const production = await readJson(root, 'method-manifest.json');
  const blockedIndex = production.texts.findIndex(text => Object.hasOwn(text, 'reason'));
  if (blockedIndex >= 0) {
    const { reason, ...rest } = production.texts[blockedIndex];
    production.texts[blockedIndex] = { ...rest, reason };
    await writeFile(join(root, 'method-manifest.json'), JSON.stringify(production, null, 2) + '\n');
  }
  const beforeStripManifests = await Promise.all(manifests.map(([name]) => readJson(root, name)));
  for (const entry of candidate.files) {
    const path = join(root, entry.path);
    const original = await readFile(path, "utf8");
    const frontmatter = /^---\r?\n([\s\S]*?)^---(?:\r?\n|$)/m.exec(original);
    const raw = frontmatter[1];
    const pairs = parseDocument(raw).contents.items;
    let kept = raw.slice(0, pairs[0].key.range[0]);
    for (const [index, pair] of pairs.entries()) {
      if (publicKeys.has(pair.key.value))
        kept += raw.slice(pair.key.range[0], pairs[index + 1]?.key.range[0] ?? raw.length);
    }
    const body = original.slice(frontmatter[0].length);
    const state = body.indexOf("## State");
    const stripped = frontmatter[0].replace(raw, kept) + (state < 0 ? body : body.slice(0, state));
    assert.doesNotMatch(stripped, /^## State/m);
    await writeFile(path, stripped);
  }
  await refresh(t, root);
  const strippedDeclaration = await readJson(root, 'method-manifest.json');
  for (const text of strippedDeclaration.texts) {
    assert.equal(text.delivery, null, text.id);
    assert.equal(Object.hasOwn(text, 'reason'), false, text.id);
  }
  for (const [index, [name]] of manifests.entries()) {
    const refreshed = await readJson(root, name);
    for (const text of refreshed.texts) {
      const expected = { ...beforeStripManifests[index].texts.find(entry => entry.id === text.id),
        sourceSha256: hash(await readFile(join(root, text.path))) };
      if (refreshed.deliveryPolicy === 'all-declared') { expected.delivery = null; delete expected.reason; }
      assert.deepEqual(text, expected, `${name}/${text.id}: preserve companions and other declarations`);
    }
  }
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  let tests;
  try {
    tests = await run(t, 'consumer-tests', ["--test", "--test-reporter=tap", "tests/catalogue.test.mjs", "tests/library-delivery.test.mjs", "tests/experiment.test.mjs", "tests/reviewing-text.test.mjs"],
      { cwd: root, timeout: testTime(300_000), env });
  } catch (error) {
    const summary = error.stdout?.split("\n").filter(line => /^not ok|^# (tests|pass|fail|skipped)/.test(line)).join("\n");
    assert.fail(error.message + (summary ? '\n' + summary : ''));
  }
  assert.match(tests.stdout, /^# fail 0$/m);
  if (process.platform !== 'win32') assert.match(tests.stdout, /^# skipped 0$/m);
  t.diagnostic(tests.stdout.split("\n").filter(line => /^# (tests|pass|fail|skipped)/.test(line)).join("; "));
  const path = "methodology/foundation.md";
  const original = await readFile(join(root, path), "utf8");
  const source = original.replace(/^author:.*\n/m, "")
    .replace(/^version:.*$/m, 'version: "0.2.2"')
    .replace(/^status:.*$/m, "status: draft")
    .replace(/^language:.*$/m, 'references: ["Published work"]\nlanguage: "en-GB"');
  assert.notEqual(source, original);
  assert.doesNotMatch(source, /^author:|^## State/m);
  await writeFile(join(root, path), source);
  const before = await readJson(root, inventoryName);
  const beforeManifests = await Promise.all(manifests.map(([name]) => readJson(root, name)));
  await refresh(t, root);
  const inventory = await readJson(root, inventoryName);
  const entry = inventory.files.find(entry => entry.path === path);
  assert.equal(entry.frontmatter.author, undefined);
  assert.equal(entry.frontmatter.version, '"0.2.2"');
  assert.equal(entry.frontmatter.status, "draft");
  assert.equal(entry.frontmatter.references, '["Published work"]');
  const frontmatter = parseDocument(source.split("---")[1]);
  assert.deepEqual(Object.keys(entry.frontmatter), frontmatter.contents.items.map(pair => pair.key.value));
  for (const entry of inventory.files) {
    const bytes = await readFile(join(root, entry.path));
    assert.equal(entry.bytes, bytes.length);
    assert.equal(entry.sha256, hash(bytes));
  }
  const unchanged = structuredClone(inventory);
  unchanged.files.find(entry => entry.path === path).frontmatter = before.files.find(entry => entry.path === path).frontmatter;
  unchanged.files.find(entry => entry.path === path).sha256 = before.files.find(entry => entry.path === path).sha256;
  unchanged.files.find(entry => entry.path === path).bytes = before.files.find(entry => entry.path === path).bytes;
  assert.deepEqual(unchanged, before);
  for (const [index, [name, profile]] of manifests.entries()) {
    const manifest = await readJson(root, name);
    for (const text of manifest.texts) {
      assert.equal(text.sourceSha256, hash(await readFile(join(root, text.path))));
      if (text.path === path) {
        assert.equal(text.version, "0.2.2");
        const previous = beforeManifests[index].texts.find(entry => entry.id === text.id);
        assert.deepEqual({ ...text, version: previous.version, sourceSha256: previous.sourceSha256 }, previous);
      }
    }
    const catalogue = await loadCatalogue(join(root, name), profile);
    assert.equal(catalogue.discover().texts.find(text => text.id === "foundation").version, "0.2.2");
  }
  const verified = await run(t, 'verify-library', [verifier], { cwd: root, timeout: testTime(15_000) });
  assert.equal(JSON.parse(verified.stdout).fileCount, inventory.fileCount);
  const first = await snapshot(root);
  await refresh(t, root);
  assert.deepEqual(await snapshot(root), first);
});

test("refresh makes no byte changes to the real inventory and four manifests on either run", async t => {
  const before = await snapshot(process.cwd());
  await refresh(t, process.cwd());
  assert.deepEqual(await snapshot(process.cwd()), before);
  await refresh(t, process.cwd());
  assert.deepEqual(await snapshot(process.cwd()), before);
});

for (const observations of [true, false]) test(`refresh reads texts named only in a manifest (${observations ? 'authored' : 'stripped'} observations)`, async t => {
  const root = await libraryCopy(t);
  const name = manifests[0][0];
  const manifest = await readJson(root, name);
  const text = manifest.texts.at(-1);
  text.path = "manifest-only.md";
  text.delivery = "blocked";
  text.reason = "Fabricated test declaration.";
  const source = '---\nversion: "1.2.3"\nstatus: draft\n' +
    (observations ? 'delivery: blocked\ndelivery_reason: Fabricated test declaration.\n' : '') +
    '---\n\nFabricated test body.\n';
  await writeFile(join(root, text.path), source);
  await writeFile(join(root, name), JSON.stringify(manifest, null, 2) + "\n");
  await refresh(t, root);
  const actual = (await readJson(root, name)).texts.at(-1);
  const expected = { ...text, version: "1.2.3", sourceSha256: hash(source) };
  if (!observations) { expected.delivery = null; delete expected.reason; }
  assert.deepEqual(actual, expected);
});

for (const fault of ["missing inventory source", "missing manifest source", "absent frontmatter", "incomplete frontmatter"]) {
  test(`refresh fails closed without any JSON writes on ${fault}`, async t => {
    const root = await libraryCopy(t);
    const inventory = await readJson(root, inventoryName);
    // A stale early entry must not be written before a later failure.
    await writeFile(join(root, inventory.files[0].path), (await readFile(join(root, inventory.files[0].path), "utf8")) + "\n");
    const path = join(root, inventory.files.at(-1).path);
    if (fault === "missing inventory source") await rm(path);
    else if (fault === "missing manifest source") {
      const name = manifests.at(-1)[0];
      const manifest = await readJson(root, name);
      manifest.texts.at(-1).path = "missing.md";
      await writeFile(join(root, name), JSON.stringify(manifest, null, 2) + "\n");
    } else await writeFile(path, fault === "absent frontmatter" ? "Fabricated body.\n" : "---\nversion: 1.0.0\n");
    const before = await snapshot(root);
    await assert.rejects(refresh(t, root), error => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, "");
      assert.equal(error.stderr, "The method hashes could not be refreshed. Check the declarations and source frontmatter.\n");
      return true;
    });
    assert.deepEqual(await snapshot(root), before);
  });
}

for (const [fault, pattern, replacement] of [
  ["missing status", /^status:.*\n/m, ""],
  ["empty status", /^status:.*$/m, "status:"],
  ["invalid version syntax", /^version:.*$/m, 'version: "next"'],
  ["commented version", /^version:.*$/m, 'version: "0.2.1" # reviewed'],
]) {
  test(`refresh fails closed without any JSON writes on ${fault}`, async t => {
    const root = await libraryCopy(t);
    const inventory = await readJson(root, inventoryName);
    // Queue an earlier inventory edit to prove validation precedes every write.
    const early = join(root, inventory.files[0].path);
    await writeFile(early, (await readFile(early, "utf8")) + "\n");
    const path = join(root, "methodology/foundation.md");
    const original = await readFile(path, "utf8");
    const source = original.replace(pattern, replacement);
    assert.notEqual(source, original);
    await writeFile(path, source);
    const before = await snapshot(root);
    await assert.rejects(refresh(t, root), error => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, "");
      assert.equal(error.stderr, "The method hashes could not be refreshed. Check the declarations and source frontmatter.\n");
      return true;
    });
    assert.deepEqual(await snapshot(root), before);
  });
}

test("refresh preserves JSON indentation, key order, line endings and trailing newline choices", async t => {
  const root = await libraryCopy(t);
  const expected = [];
  for (const [index, name] of names.entries()) {
    const json = await readJson(root, name);
    const indent = index === 0 ? "\t" : index;
    const newline = index % 2 ? "\r\n" : "\n";
    const final = index % 2 ? "" : newline;
    const serialise = value => JSON.stringify(value, null, indent).replaceAll("\n", newline) + final;
    expected.push(Buffer.from(serialise(json)));
    if (index === 0) {
      json.files[0].sha256 = "0".repeat(64);
      json.files[0].frontmatter.obsolete = "removed";
    } else json.texts[0].sourceSha256 = "0".repeat(64);
    await writeFile(join(root, name), serialise(json));
  }
  await refresh(t, root);
  assert.deepEqual(await snapshot(root), expected);
});

for (const fault of ["4097-character status", "129-character frontmatter key", "source over 1048576 bytes"]) {
  test(`refresh fails closed without any JSON writes on ${fault} after an earlier queued change`, async t => {
    const root = await libraryCopy(t);
    const inventory = await readJson(root, inventoryName);
    const early = join(root, inventory.files[0].path);
    await writeFile(early, (await readFile(early, "utf8")) + "\n");
    const path = join(root, "methodology/foundation.md");
    const original = await readFile(path, "utf8");
    let source;
    if (fault === "4097-character status")
      source = original.replace(/^status:.*$/m, "status: " + "x".repeat(4097));
    else if (fault === "129-character frontmatter key")
      source = original.replace(/^status:/m, "x".repeat(129) + ": draft\nstatus:");
    else source = original + "x".repeat(1048577 - Buffer.byteLength(original));
    await writeFile(path, source);
    const before = await snapshot(root);
    await assert.rejects(refresh(t, root), error => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, "");
      assert.equal(error.stderr, "The method hashes could not be refreshed. Check the declarations and source frontmatter.\n");
      return true;
    });
    assert.deepEqual(await snapshot(root), before);
  });
}

for (const fault of ["inconsistent inventory count", "empty delivered body", "invalid final manifest"]) {
  test(`refresh writes nothing when the consumers reject ${fault}`, async t => {
    const root = await libraryCopy(t);
    const inventory = await readJson(root, inventoryName);
    const early = join(root, inventory.files[0].path);
    await writeFile(early, (await readFile(early, "utf8")) + "\n");
    if (fault === "inconsistent inventory count") {
      inventory.fileCount++;
      await writeFile(join(root, inventoryName), JSON.stringify(inventory));
    } else if (fault === "empty delivered body") {
      const path = join(root, "methodology/foundation.md");
      const source = await readFile(path, "utf8");
      await writeFile(path, /^---\r?\n[\s\S]*?^---(?:\r?\n|$)/m.exec(source)[0]);
    } else {
      const name = manifests.at(-1)[0];
      const manifest = await readJson(root, name);
      manifest.surfaces.instructions = "";
      await writeFile(join(root, name), JSON.stringify(manifest));
    }
    const before = await snapshot(root);
    await assert.rejects(refresh(t, root), error => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, "");
      assert.equal(error.stderr, "The method hashes could not be refreshed. Check the declarations and source frontmatter.\n");
      return true;
    });
    assert.deepEqual(await snapshot(root), before);
  });
}
