import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { rows as readRows, temporaryDirectory } from './helpers.mjs';

for (const option of ['--test-concurrency=2', '--test-concurrency']) test(`file pool bounds overlap, groups output and preserves large reporter lines (${option})`, async t => {
  const root = await temporaryDirectory(t, 'sek-test-pool-'), timeline = join(root, 'timeline');
  await mkdir(join(root, 'tests'));
  for (let index = 0; index < 3; index++) await writeFile(join(root, 'tests', `${index}.test.mjs`), `
import { appendFileSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
test('Fabricated pool ${index}', async t => {
  const timeline = ${JSON.stringify(timeline)};
  appendFileSync(timeline, '${index}:start\\n');
  const until = Date.now() + ${testTime(5000)};
  while (readFileSync(timeline, 'utf8').split(':start').length < 3) {
    if (Date.now() > until) throw new Error('The configured pool did not overlap');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  for (let line = 0; line < 10; line++) {
    console.log('Fabricated output ${index}:' + line);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  t.diagnostic('Fabricated large line ' + 'x'.repeat(128 * 1024));
  appendFileSync(timeline, '${index}:end\\n');
});
`);
  // The macOS held-path pass has no relevant cases in this fabricated suite.
  for (const name of ['filesystem-integrity', 'folder-own-work', 'platform-io', 'windows-guards', 'filesystem-destination', 'linux-order'])
    await writeFile(join(root, 'tests', name + (name === 'linux-order' ? '.mjs' : '.test.mjs')), '');
  const results = join(root, 'results.jsonl'), env = { ...process.env, SEK_TEST_RESULTS_FILE: results };
  delete env.NODE_TEST_CONTEXT; delete env.SEK_TEST_FILE; delete env.SEK_TEST_SHARD;
  const result = spawnSync(process.execPath, [resolve('tools/run-tests.mjs'), option, ...(option.includes('=') ? [] : ['2']),
    '--test-reporter=spec', '--test-reporter-destination=stdout',
    '--test-reporter=' + pathToFileURL(resolve('tools/test-results.mjs')).href, '--test-reporter-destination=stdout'],
    { cwd: root, env, encoding: 'utf8', timeout: testTime(20000), maxBuffer: 8 * 1024 * 1024 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  let active = 0, maximum = 0;
  for (const line of (await readFile(timeline, 'utf8')).trim().split('\n')) {
    active += line.endsWith(':start') ? 1 : -1;
    maximum = Math.max(maximum, active);
    assert.ok(active >= 0 && active <= 2);
  }
  assert.equal(active, 0); assert.equal(maximum, 2);
  const printed = [...result.stdout.matchAll(/Fabricated output (\d):\d+/g)].map(match => match[1]);
  assert.equal(printed.length, 30);
  assert.equal(printed.filter((id, index) => index === 0 || id !== printed[index - 1]).length, 3);
  const events = await readRows(results);
  assert.equal(events.filter(event => event.type === 'test:diagnostic' && event.data.message.startsWith('Fabricated large line ')).length, 3);
  const summary = events.filter(event => event.type === 'test:summary' && event.data.file === undefined);
  assert.equal(summary.length, 1);
  assert.equal(summary[0].data.counts.failed, 0);
});

for (const inspection of ['absent', 'diagnostic', 'live']) test(`a live owned root requires confirmed absence after a group signal is denied (${inspection})`, { skip: process.platform === 'win32' }, async t => {
  const root = await temporaryDirectory(t, 'sek-test-group-'), file = join(root, 'finished.test.mjs'), driver = join(root, 'driver.mjs');
  await writeFile(file, 'setInterval(() => {}, 1000);');
  await writeFile(driver, `
import assert from 'node:assert/strict';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { runTestFile } from ${JSON.stringify(pathToFileURL(resolve('tools/run-tests.mjs')).href)};
const children = createRequire(import.meta.url)('node:child_process'), kill = process.kill, spawn = children.spawn;
let inspected = 0, root;
children.spawn = (...args) => { root = spawn(...args); return root; };
process.kill = (pid, signal) => {
  if (pid < 0) {
    assert.equal(pid, -root.pid); assert.equal(root.exitCode, null); assert.equal(root.signalCode, null);
    kill(pid, signal);
    throw Object.assign(Error('Fabricated disappearing group'), { code: 'EPERM' });
  }
  return kill(pid, signal);
};
children.spawnSync = (program, args) => {
  inspected++;
  assert.equal(program, '/bin/ps'); assert.deepEqual(args.slice(0, 3), ['-o', 'pid=', '-g']);
  return { status: ${inspection === 'live' ? 0 : 1}, signal: null,
    stdout: ${JSON.stringify(inspection === 'live' ? '123\n' : '')}, stderr: ${JSON.stringify(inspection === 'diagnostic' ? 'Fabricated inspection denial' : '')} };
};
syncBuiltinESMExports();
process.exitCode = await runTestFile(${JSON.stringify(file)}, [], 200);
assert.equal(inspected, 1);
`);
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; delete env.SEK_TEST_FILE; delete env.SEK_TEST_RESULTS_FILE;
  const result = spawnSync(process.execPath, [driver], { env, encoding: 'utf8', timeout: testTime(10000) });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const expiry = 'Test file finished.test.mjs exceeded 200 ms; live observed children: none observed; ending its root and reachable processes; worker and detached grandchildren are not logged.\n';
  assert.equal(result.stderr, expiry + (inspection === 'absent' ? '' : 'Test file finished.test.mjs reachable processes could not be ended (EPERM).\n'));
  assert.ok(!result.stderr.includes(root), 'Cleanup evidence identifies the test and code without fixture paths');
});
