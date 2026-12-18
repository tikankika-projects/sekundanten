import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

// Notes locking, including its native probe, starts no subprocess.
childProcess.ChildProcess.prototype.spawn = () => assert.fail('Notes locking must start no child process.');
for (const name of ['spawn', 'fork', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync'])
  childProcess[name] = () => assert.fail('Notes locking must start no child process.');
syncBuiltinESMExports();
const { acquireNotesLock } = await import('../dist/notes-lock.js');
const release = await acquireNotesLock(process.argv[2], 5000);
await release.verify();
process.send('held');
process.on('message', async () => { await release(); process.disconnect(); });
