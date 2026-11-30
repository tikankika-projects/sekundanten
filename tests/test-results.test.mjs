import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { rows as readRows, temporaryDirectory } from './helpers.mjs';

const reporter = pathToFileURL(resolve('tools/test-results.mjs')).href;

function environment() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.SEK_TEST_FILE;
  delete env.SEK_TEST_RESULTS_FILE;
  delete env.GITHUB_STEP_SUMMARY;
  return env;
}

test('short writes retain complete UTF-8 events before advancing and preserve durable sync points', async t => {
  const root = await temporaryDirectory(t, 'sek-results-short-');
  const results = join(root, 'events.jsonl'), driver = join(root, 'driver.mjs');
  const events = [
    { type: 'test:pass', data: { name: 'Fabricated passing test' } },
    { type: 'test:stderr', data: { message: 'Fabricated UTF-8: åäö 😀\n' } },
    { type: 'test:fail', data: { name: 'Fabricated failed test' } },
    { type: 'test:summary', data: { counts: { tests: 2, passed: 1, failed: 1 } } },
    { type: 'test:diagnostic', data: { message: 'Fabricated diagnostic' } },
  ];
  const lines = events.map(event => JSON.stringify(event) + '\n');
  await writeFile(driver, `import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import report from ${JSON.stringify(reporter)};
const events = ${JSON.stringify(events)}, lines = ${JSON.stringify(lines)};
const destination = process.env.SEK_TEST_RESULTS_FILE;
const originalWrite = fs.writeSync, originalSync = fs.fsyncSync, syncs = [];
let writes = 0;
fs.writeSync = (fd, data, offset, length) => {
  const bytes = typeof data === 'string' ? Buffer.from(data) : data.subarray(offset, offset + length);
  writes++;
  return originalWrite(fd, bytes, 0, Math.min(3, bytes.length));
};
fs.fsyncSync = fd => { syncs.push(fs.readFileSync(destination, 'utf8')); return originalSync(fd); };
syncBuiltinESMExports();
async function* source() {
  for (let index = 0; index < events.length; index++) {
    assert.equal(fs.readFileSync(destination, 'utf8'), lines.slice(0, index).join(''));
    yield events[index];
  }
  assert.equal(fs.readFileSync(destination, 'utf8'), lines.join(''));
}
try { for await (const line of report(source())) process.stdout.write(line); }
finally { fs.writeSync = originalWrite; fs.fsyncSync = originalSync; syncBuiltinESMExports(); }
process.stdout.write(JSON.stringify({ writes, syncs }));
`);
  const reported = spawnSync(process.execPath, [driver], { encoding: 'utf8',
    env: { ...environment(), SEK_TEST_RESULTS_FILE: results } });
  assert.equal(reported.status, 0, reported.stdout + reported.stderr);
  assert.equal(await readFile(results, 'utf8'), lines.join(''));
  const { writes, syncs } = JSON.parse(reported.stdout);
  assert.ok(writes > events.length);
  assert.deepEqual(syncs, [3, 4, 5, 5].map(count => lines.slice(0, count).join('')));
});

test('test results retain every observed event when the reporter process exits abruptly', async t => {
  const root = await temporaryDirectory(t, 'sek-results-crash-');
  const results = join(root, 'events.jsonl'), driver = join(root, 'driver.mjs'), summary = join(root, 'summary.md');
  await writeFile(results, 'Fabricated stale results\n');
  await writeFile(driver, `import report from ${JSON.stringify(reporter)};
async function* source() {
  yield { type: 'test:pass', data: { name: 'Fabricated retained test', details: { type: 'test' } } };
  yield { type: 'test:stderr', data: { message: 'Fabricated retained stderr\\n' } };
  process.exit(23);
}
for await (const line of report(source())) process.stdout.write(line);
`);
  const crashed = spawnSync(process.execPath, [driver], { encoding: 'utf8',
    env: { ...environment(), SEK_TEST_RESULTS_FILE: results } });
  assert.equal(crashed.status, 23, crashed.stderr);
  const events = await readRows(results);
  assert.equal(events.length, 2);
  assert.equal(events[0].data.name, 'Fabricated retained test');
  assert.equal(events[1].type, 'test:stderr');
  const summarised = spawnSync(process.execPath, ['tools/summarise-tests.mjs', results, summary],
    { encoding: 'utf8', env: environment() });
  assert.equal(summarised.status, 1, summarised.stdout + summarised.stderr);
  const text = await readFile(summary, 'utf8');
  assert.match(text, /Test results are incomplete/);
  assert.match(text, /Observed tests: 1; passed: 1; failed: 0; skipped: 0; cancelled: 0/);
});

test('partial test summaries retain complete events before a truncated final event', async t => {
  const root = await temporaryDirectory(t, 'sek-results-partial-');
  const results = join(root, 'events.jsonl'), summary = join(root, 'summary.md');
  const event = { type: 'test:pass', data: { name: 'Fabricated retained skip', skip: 'Fabricated reason', details: { type: 'test' } } };
  await writeFile(results, JSON.stringify(event) + '\n{"type":"test:fail"');
  const summarised = spawnSync(process.execPath, ['tools/summarise-tests.mjs', results, summary],
    { encoding: 'utf8', env: environment() });
  assert.equal(summarised.status, 1);
  const text = await readFile(summary, 'utf8');
  assert.match(text, /Test results are incomplete/);
  assert.match(text, /Observed tests: 1; passed: 0; failed: 0; skipped: 1; cancelled: 0/);
  assert.ok(text.includes('Fabricated retained skip'));
  assert.ok(text.includes('Fabricated reason'));
});

test('native test reporter requires its durable destination and writes no buffered event output', async t => {
  const root = await temporaryDirectory(t, 'sek-results-native-');
  const results = join(root, 'events.jsonl'), probe = join(root, 'probe.mjs');
  await writeFile(probe, "import { test } from 'node:test';\ntest('Fabricated passing test', () => {});\n");
  const args = ['--test', '--test-reporter=' + reporter, '--test-reporter-destination=stdout', probe];
  const reported = spawnSync(process.execPath, args, { encoding: 'utf8',
    env: { ...environment(), SEK_TEST_RESULTS_FILE: results } });
  assert.equal(reported.status, 0, reported.stdout + reported.stderr);
  assert.equal(reported.stdout, '');
  const events = await readRows(results);
  assert.ok(events.some(event => event.type === 'test:pass' && event.data.name === 'Fabricated passing test'));
  assert.ok(events.some(event => event.type === 'test:summary' && event.data.file === undefined));
  const absent = spawnSync(process.execPath, args, { encoding: 'utf8', env: environment() });
  assert.notEqual(absent.status, 0);
  assert.match(absent.stderr, /Supply the durable test results destination/);
});

test('a skipped suite container is excluded from the skipped-test list', async t => {
  const root = await temporaryDirectory(t, 'sek-results-suite-');
  const results = join(root, 'events.jsonl'), summary = join(root, 'summary.md');
  const events = [
    { type: 'test:pass', data: { name: 'Fabricated skipped suite', skip: true, details: { type: 'suite' } } },
    { type: 'test:pass', data: { name: 'Fabricated skipped test', skip: true, details: { type: 'test' } } },
    { type: 'test:summary', data: { counts: { tests: 1, passed: 0, failed: 0, skipped: 1, cancelled: 0, todo: 0 } } },
  ];
  await writeFile(results, events.map(event => JSON.stringify(event)).join('\n') + '\n');
  const summarised = spawnSync(process.execPath, ['tools/summarise-tests.mjs', results, summary],
    { encoding: 'utf8', env: environment() });
  assert.equal(summarised.status, 0, summarised.stdout + summarised.stderr);
  const text = await readFile(summary, 'utf8');
  assert.match(text, /Tests: 1; passed: 0; failed: 0; skipped: 1; cancelled: 0/);
  assert.ok(text.includes('Fabricated skipped test'));
  assert.ok(!text.includes('Fabricated skipped suite'));
});
