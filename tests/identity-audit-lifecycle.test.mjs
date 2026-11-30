import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { temporaryDirectory } from './helpers.mjs';

test('cancelled identity audits settle in-flight fixture work before cleanup', async t => {
  const directory = await temporaryDirectory(t, 'sek-audit-lifecycle-'), probe = join(directory, 'probe.mjs');
  await writeFile(probe, `import { test } from 'node:test';
import { lstat, rm, writeFile } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import { settledAuditTest } from ${JSON.stringify(pathToFileURL(resolve('tests/audit-lifecycle.mjs')).href)};
const marker = ${JSON.stringify(join(directory, 'marker'))};
await writeFile(marker, 'Fabricated fixture');
const controller = new AbortController();
test('Fabricated cancelled audit', { signal: controller.signal, timeout: ${testTime(5000)} }, async t => {
  try {
    await settledAuditTest(t, 'Fabricated in-flight work', {}, async () => {
      globalThis.setTimeout(() => controller.abort(), 50);
      await setTimeout(150);
      await lstat(marker);
      console.log('Fabricated work settled');
    });
  } finally {
    await rm(marker);
    console.log('Fabricated fixture removed');
  }
});
`);
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['--test', probe], { env, encoding: 'utf8', timeout: testTime(10000) });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.ok(result.stdout.includes('Fabricated work settled'), result.stdout + result.stderr);
  assert.ok(result.stdout.indexOf('Fabricated work settled') < result.stdout.indexOf('Fabricated fixture removed'), result.stdout);
  assert.doesNotMatch(result.stdout + result.stderr, /ENOENT|uncaughtException|unhandledRejection/);
});
