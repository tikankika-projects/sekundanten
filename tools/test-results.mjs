import { closeSync, fsyncSync, openSync, writeSync } from 'node:fs';

const durable = new Set(['test:fail', 'test:summary', 'test:diagnostic']);

/** Persist native test events before requesting the next event from the runner. */
export default async function* report(source) {
  const destination = process.env.SEK_TEST_RESULTS_FILE;
  if (!destination) throw new Error('Supply the durable test results destination in SEK_TEST_RESULTS_FILE.');
  // Node's reporter destination is a buffered stream. Keep this sink separate so
  // an uncaught runner error cannot discard events waiting in that stream: every
  // event reaches the operating system before the next is requested, and the
  // events that decide a run are also flushed to disk.
  const fd = openSync(destination, process.env.SEK_TEST_FILE ? 'a' : 'w');
  try {
    for await (const event of source) {
      if (process.env.SEK_TEST_FILE && event.type === 'test:summary' && event.data.file === undefined) {
        event.data = { ...event.data, file: process.env.SEK_TEST_FILE, fileSummary: true };
      }
      const line = JSON.stringify(event, (_key, value) => value instanceof Error
        ? { ...value, name: value.name, message: value.message, stack: value.stack } : value) + '\n';
      const bytes = Buffer.from(line);
      for (let offset = 0; offset < bytes.length;) {
        offset += writeSync(fd, bytes, offset, bytes.length - offset);
      }
      if (durable.has(event.type)) fsyncSync(fd);
    }
  } finally {
    fsyncSync(fd);
    closeSync(fd);
  }
}
