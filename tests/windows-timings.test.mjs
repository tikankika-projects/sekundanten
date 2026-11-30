import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { temporaryDirectory } from './helpers.mjs';
import { testTime } from './time.mjs';
import { timingsFromResults } from '../tools/refresh-windows-timings.mjs';

const summary = (file, duration_ms) => ({ type: 'test:summary',
  data: { file, fileSummary: true, duration_ms, success: true } });
const events = (...rows) => [...rows, { type: 'test:summary', data: { counts: {} } }].map(JSON.stringify).join('\n') + '\n';

test('refresh uses whole-file elapsed time, ignores nested events and takes medians across samples', () => {
  const first = events(summary('tests/b.test.mjs', 9000), summary('tests/a.test.mjs', 2000),
    summary('ci/linux/report.test.mjs', 500),
    { type: 'test:pass', data: { file: 'tests/a.test.mjs', details: { duration_ms: 999999 } } });
  const second = events(summary('tests\\a.test.mjs', 4000));
  assert.deepEqual(timingsFromResults([first, second]), { 'ci/linux/report.test.mjs': 0.5, 'tests/a.test.mjs': 3, 'tests/b.test.mjs': 9 });
  assert.deepEqual(timingsFromResults([second, first]), timingsFromResults([first, second]));
});

test('refresh refuses partial, unsuccessful, malformed or unusable results', () => {
  for (const source of ['', JSON.stringify(summary('tests/a.test.mjs', 1000)), '{invalid}\n', events(),
    events(summary('tests/a.test.mjs', 0)), events(summary('tests/a.test.mjs', -1)),
    events(summary('tests/a.test.mjs', '1000')), events(summary('/private/fabricated/a.test.mjs', 1000)),
    events({ ...summary('tests/a.test.mjs', 1000), data: { ...summary('tests/a.test.mjs', 1000).data, success: false } })])
    assert.throws(() => timingsFromResults([source]), /Windows test results/);
});

for (const count of ['failed', 'cancelled']) test(`refresh refuses a root summary reporting ${count} tests`, () => {
  const source = [summary('tests/a.test.mjs', 1000),
    { type: 'test:summary', data: { counts: { [count]: 1 } } }].map(JSON.stringify).join('\n');
  assert.throws(() => timingsFromResults([source]), /Windows test results/);
});

for (const type of ['test:enqueue', 'test:pass', 'test:fail']) test(`refresh refuses a file with ${type} events but no successful file summary`, () => {
  const complete = summary('tests/a.test.mjs', 1000);
  const incomplete = { type, data: { file: 'tests/b.test.mjs' } };
  assert.throws(() => timingsFromResults([events(complete, incomplete)]), /Windows test results/);
  // Another result source cannot complete this source's missing file summary.
  assert.throws(() => timingsFromResults([events(complete, incomplete), events(summary('tests/b.test.mjs', 2000))]), /Windows test results/);
});

test('absolute native event paths match relative file summaries on either platform', () => {
  for (const file of ['/fabricated/repository/tests/a.test.mjs', 'C:\\fabricated\\repository\\tests\\a.test.mjs']) {
    assert.deepEqual(timingsFromResults([events(summary('tests/a.test.mjs', 1000),
      { type: 'test:pass', data: { file } })]), { 'tests/a.test.mjs': 1 });
  }
});

test('CLI combines fabricated artefacts into a sorted table and leaves it intact on refusal', async t => {
  const root = await temporaryDirectory(t, 'sek-refresh-timings-');
  const input = join(root, 'windows-tests.jsonl'), output = join(root, 'timings.json');
  await writeFile(input, events(summary('tests/b.test.mjs', 2000), summary('tests/a.test.mjs', 1500)));
  const run = () => spawnSync(process.execPath, ['tools/refresh-windows-timings.mjs', output, input],
    { encoding: 'utf8', timeout: testTime(5000) });
  const result = run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const expected = '{\n  "tests/a.test.mjs": 1.5,\n  "tests/b.test.mjs": 2\n}\n';
  assert.equal(await readFile(output, 'utf8'), expected);
  for (const invalid of ['{incomplete',
    [summary('tests/a.test.mjs', 1000), { type: 'test:summary', data: { counts: { failed: 1 } } }].map(JSON.stringify).join('\n'),
    [summary('tests/a.test.mjs', 1000), { type: 'test:summary', data: { counts: { cancelled: 1 } } }].map(JSON.stringify).join('\n'),
    events(summary('tests/a.test.mjs', 1000), { type: 'test:pass', data: { file: 'tests/b.test.mjs' } })]) {
    await writeFile(input, invalid);
    assert.equal(run().status, 1);
    assert.equal(await readFile(output, 'utf8'), expected);
  }
});
