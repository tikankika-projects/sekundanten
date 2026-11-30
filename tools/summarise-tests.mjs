import { appendFile, readFile, writeFile } from 'node:fs/promises';

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('Supply the test event file and summary destination.');
const events = [], incomplete = [];
try {
  const lines = (await readFile(input, 'utf8')).split('\n');
  for (const line of lines.filter(Boolean)) {
    try { events.push(JSON.parse(line)); }
    catch { incomplete.push('An event record is incomplete or invalid.'); break; }
  }
} catch (error) {
  incomplete.push(error.message);
}
const skipped = events.filter(event => event.type === 'test:pass' && event.data.skip && event.data.details?.type !== 'suite');
// The root summary excludes suite containers and includes every individual test.
const totals = events.findLast(event => event.type === 'test:summary' && event.data.file === undefined)?.data;
if (!totals) incomplete.push('The test runner did not finish with a root summary.');
else if (skipped.length !== totals.counts.skipped) incomplete.push('The skipped-test list does not match the runner count.');
// Without a root summary, the observed test results are tallied as the runner would have.
function tally(events) {
  const counts = { tests: 0, passed: 0, failed: 0, skipped: 0, cancelled: 0, todo: 0 };
  for (const { type, data } of events.filter(event => ['test:pass', 'test:fail'].includes(event.type))) {
    if (data.details?.type === 'suite') continue;
    counts.tests++;
    if (data.skip) counts.skipped++;
    else if (data.todo) counts.todo++;
    else if (['cancelledByParent', 'testAborted', 'testTimeoutFailure'].includes(data.details?.error?.failureType)) counts.cancelled++;
    else if (type === 'test:fail') counts.failed++;
    else counts.passed++;
  }
  return counts;
}
const counts = totals ? totals.counts : tally(events);
let summary = incomplete.length ? `Test results are incomplete: ${incomplete.join(' ')}\n\n` : '';
summary += `Node ${process.version}\n\n${totals ? 'Tests' : 'Observed tests'}: ${counts.tests}; passed: ${counts.passed}; failed: ${counts.failed}; skipped: ${counts.skipped}; cancelled: ${counts.cancelled}.\n\n`;
summary += skipped.length ? 'Skipped tests:\n\n' + skipped.map(({ data }) =>
  `- ${data.file ?? '(unknown file)'}:${data.line ?? '?'} — ${data.name}${typeof data.skip === 'string' ? ` (${data.skip})` : ''}`).join('\n') + '\n' : 'No skipped tests.\n';
if (incomplete.length) process.exitCode = 1;
await writeFile(output, summary);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
process.stdout.write(summary);
