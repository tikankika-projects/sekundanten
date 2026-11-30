// Test-runner preload: record spawns and image basenames, never arguments, environment or paths.
// Node test workers and detached grandchildren are not a complete observed process tree.
import { channel } from 'node:diagnostics_channel';
import { appendFileSync } from 'node:fs';
import { basename } from 'node:path';

const destination = process.env.SEK_TEST_PROCESS_LOG;
let sequence = 0;
if (destination) channel('child_process').subscribe(({ process: child }) => {
  const id = `${process.pid}:${++sequence}`;
  const record = event => {
    try { appendFileSync(destination, JSON.stringify({ id, pid: child.pid, parent: process.pid, image: basename(child.spawnfile), event }) + '\n'); }
    catch (error) {
      process.stderr.write(`Test child observation failed (${error.code ?? 'UNKNOWN'}).\n`);
      process.exitCode = 1;
    }
  };
  child.once('spawn', () => record('spawn'));
  child.once('exit', () => record('exit'));
});
