import { testTime } from './time.mjs';
import assert from "node:assert/strict";
import { test } from "node:test";
import { copyFile, cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { loadLibrary } from "../dist/library.js";
import { hash } from "./helpers.mjs";

async function synthetic(t, count, prefix = "library-") {
  await mkdir(".dev-local/workspaces", { recursive: true, mode: 0o700 });
  const packageRoot = await mkdtemp(resolve(".dev-local/workspaces/" + prefix));
  t.after(() => rm(packageRoot, { recursive: true, force: true }));
  await mkdir(join(packageRoot, "methodology"));
  const files = [];
  for (let n = 0; n < count; n++) {
    const bytes = Buffer.from('---\nversion: "1.0.0"\nstatus: "synthetic draft"\n---\n\nFabricated resource ' + n + '.\n');
    const path = "methodology/resource-" + n + ".md";
    await writeFile(join(packageRoot, path), bytes);
    files.push({ path, sha256: hash(bytes), bytes: bytes.length,
      frontmatter: { version: '"1.0.0"', status: '"synthetic draft"' }, origin: "new-authored-component" });
  }
  const inventory = { schemaVersion: 1, status: "Fabricated software fixture.", fileCount: count,
    activation: "No delivery activation.", knownUnwrittenParts: [], files, originCounts: { "new-authored-component": count } };
  await writeFile(join(packageRoot, "method-library-inventory.json"), JSON.stringify(inventory));
  return { packageRoot, inventory };
}

test("documented verifier CLI rejects a mismatched inventory from a checkout path with spaces and non-ASCII characters", async (t) => {
  const fixture = await synthetic(t, 1, "library checkout å-");
  await mkdir(join(fixture.packageRoot, "tools"));
  await copyFile("tools/verify-method-library.mjs", join(fixture.packageRoot, "tools/verify-method-library.mjs"));
  await cp("dist", join(fixture.packageRoot, "dist"), { recursive: true });
  const verify = () => promisify(execFile)(process.execPath, ["tools/verify-method-library.mjs"], { cwd: fixture.packageRoot, timeout: testTime(15_000) });
  const original = JSON.stringify(fixture.inventory);
  fixture.inventory.files[0].sha256 = "0".repeat(64);
  await writeFile(join(fixture.packageRoot, "method-library-inventory.json"), JSON.stringify(fixture.inventory));
  await assert.rejects(verify(), error => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, "");
    assert.match(error.stderr, /failed verification/);
    return true;
  });
  await writeFile(join(fixture.packageRoot, "method-library-inventory.json"), original);
  assert.equal(JSON.parse((await verify()).stdout).ok, true);
});

test("extensible inventories validate traversal duplicates counts missing sources and unsupported entries", async (t) => {
  const fixture = await synthetic(t, 3);
  assert.equal((await loadLibrary(fixture.packageRoot)).inventory.fileCount, 3);
  const original = JSON.stringify(fixture.inventory);
  for (const mutate of [
    inventory => inventory.files[0].path = "../escape.md",
    inventory => inventory.files[1].path = inventory.files[0].path,
    inventory => inventory.fileCount = 7,
    inventory => inventory.files[0].sha256 = "b".repeat(64),
    inventory => inventory.knownUnwrittenParts = [{ path: inventory.files[0].path, basis: "Duplicate." }],
  ]) {
    const inventory = JSON.parse(original); mutate(inventory);
    await writeFile(join(fixture.packageRoot, "method-library-inventory.json"), JSON.stringify(inventory));
    await assert.rejects(loadLibrary(fixture.packageRoot));
  }
  await writeFile(join(fixture.packageRoot, "method-library-inventory.json"), original);
  await writeFile(join(fixture.packageRoot, "methodology", "unsupported.txt"), "Synthetic extra.");
  await assert.rejects(loadLibrary(fixture.packageRoot));
  await rm(join(fixture.packageRoot, "methodology", "unsupported.txt"));
  await rm(join(fixture.packageRoot, fixture.inventory.files[0].path));
  await assert.rejects(loadLibrary(fixture.packageRoot));
});
