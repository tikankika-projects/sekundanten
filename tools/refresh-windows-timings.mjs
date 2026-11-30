import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Whole-file summaries include setup and nested tests without double-counting them. */
export function timingsFromResults(sources) {
  const samples = new Map();
  const refuse = () => { throw new Error('Windows test results must contain complete, successful file summaries and a root summary.'); };
  for (const source of sources) {
    let events;
    try { events = source.split('\n').filter(line => line.trim()).map(line => JSON.parse(line)); }
    catch { refuse(); }
    const roots = events.filter(event => event?.type === 'test:summary' && event.data?.file === undefined);
    if (!roots.length || roots.some(({ data }) => data?.success === false ||
        (data?.counts?.failed ?? 0) !== 0 || (data?.counts?.cancelled ?? 0) !== 0)) refuse();
    // Native events may name an absolute file, while our file summaries are checkout-relative.
    const fileKey = file => {
      const path = file.replaceAll('\\', '/');
      return /(?:^|\/)((?:tests|ci\/linux)\/[A-Za-z0-9][A-Za-z0-9._-]*\.test\.mjs)$/.exec(path)?.[1] ?? path;
    };
    const observed = new Set(events.filter(event => event?.type?.startsWith('test:') && typeof event.data?.file === 'string')
      .map(event => fileKey(event.data.file)));
    const completed = new Set();
    for (const event of events) {
      if (event?.type !== 'test:summary' || event.data?.fileSummary !== true) continue;
      const { file, duration_ms, success } = event.data;
      const path = typeof file === 'string' ? file.replaceAll('\\', '/') : '';
      if (!/^(?:tests|ci\/linux)\/[A-Za-z0-9][A-Za-z0-9._-]*\.test\.mjs$/.test(path) || success !== true ||
        !Number.isFinite(duration_ms) || duration_ms <= 0) refuse();
      const values = samples.get(path) ?? [];
      values.push(duration_ms / 1000); samples.set(path, values); completed.add(path);
    }
    if (!completed.size || [...observed].some(file => !completed.has(file))) refuse();
  }
  if (!samples.size) refuse();
  return Object.fromEntries([...samples].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([file, values]) => {
    values.sort((a, b) => a - b);
    const middle = Math.floor(values.length / 2);
    return [file, values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2];
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [output, ...inputs] = process.argv.slice(2);
  if (!output || !inputs.length) throw new Error('Supply the output table followed by one or more windows-tests.jsonl files.');
  const timings = timingsFromResults(await Promise.all(inputs.map(input => readFile(input, 'utf8'))));
  await writeFile(output, JSON.stringify(timings, null, 2) + '\n');
  process.stdout.write(`Updated Windows timings for ${Object.keys(timings).length} test files.\n`);
}
