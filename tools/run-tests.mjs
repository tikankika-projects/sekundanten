import { testTime } from '../tests/time.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { appendFile, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureTemporaryParent } from './fixture-directory.mjs';

// Leave three minutes after the 840-second non-Windows allowance (nine at factor three).
// At factor three it stays below Linux's 70-minute shell bound; Windows keeps its job margin.
export const defaultFileTimeout = process.platform === 'win32'
  ? Math.min(testTime(2_400_000), 4_200_000) : testTime(1_020_000);

function runControl(signal) {
  const active=new Set();let interrupted;
  const stop=()=>{
    if(interrupted)return;
    interrupted=signal?.reason==='SIGINT'?'SIGINT':'SIGTERM';
    for(const end of active)end(interrupted);
  };
  signal?.addEventListener('abort',stop,{once:true});
  if(signal?.aborted)stop();
  return {
    get signal(){return interrupted;},
    register(end){active.add(end);if(interrupted)end(interrupted);return()=>active.delete(end);},
    cancel:stop,
    dispose(){signal?.removeEventListener('abort',stop);},
  };
}

/** The external watchdog bounds this runner's wait for a file and its cleanup.
 * It attempts to stop the root and reachable processes; exit can remain unconfirmed.
 * The test worker is not logged; a detached grandchild can survive unreported.
 * Observations are evidence of child spawns, never proof of a whole process tree.
 */
export async function runTestFile(file, args = [], limit = defaultFileTimeout, resultsFile, control) {
  if(control?.signal)return Promise.resolve(1);
  const observationRoot = await mkdtemp(join(tmpdir(), 'sek-test-process-'));
  const observation = join(observationRoot, 'children.jsonl'), label = basename(file);
  let fixtureRoot;
  let result = 1;
  try {
  await writeFile(observation, '', { mode: 0o600 });
  if (process.platform === 'win32') fixtureRoot = await mkdtemp(join(await fixtureTemporaryParent(), 'file-'));
  result = await new Promise(finish => {
    const env = { ...process.env, ...(fixtureRoot ? { SEK_TEST_FIXTURE_DIR: fixtureRoot } : {}), SEK_TEST_FILE: file, SEK_TEST_PROCESS_LOG: observation, ...(resultsFile ? { SEK_TEST_RESULTS_FILE: resultsFile } : {}) };
    const output = [];
    const flush = () => { for (const [stream, chunk] of output) stream.write(chunk); };
    delete env.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, ['--import', new URL('./test-child-observer.mjs', import.meta.url).href, '--test', ...args, file], {
      stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', env,
    });
    child.stdout.on('data', chunk => output.push([process.stdout, chunk]));
    child.stderr.on('data', chunk => output.push([process.stderr, chunk]));
    let expired = false, startFailed = false, interrupted=false, cleanupFailed=false;
    const liveChildren = () => {
      try {
        const source = readFileSync(observation);
        if (source.length > 8 * 1024 * 1024) throw Object.assign(new Error(), { code: 'PROCESS_LOG_LIMIT' });
        const active = new Map();
        for (const line of source.toString('utf8').split('\n').filter(Boolean)) {
          let row;
          try { row = JSON.parse(line); } catch { continue; } // An append may still be in progress.
          if (row.event === 'spawn' && Number.isSafeInteger(row.pid) && row.pid > 0) active.set(row.id, row);
          else if (row.event === 'exit') active.delete(row.id);
        }
        return [...active.values()].filter(row => {
          try { process.kill(row.pid, 0); return true; }
          catch (error) { if (error.code === 'ESRCH' || process.platform !== 'win32' && error.code === 'EPERM') return false; return true; }
        });
      } catch (error) {
        cleanupFailed = true;
        output.push([process.stderr, `Test file ${label} child observation unavailable (${error.code ?? 'UNKNOWN'}).\n`]);
        return [];
      }
    };
    const describe = rows => rows.slice(0, 100).map(row => row.pid).join(', ') + (rows.length > 100 ? `; ${rows.length - 100} more` : '');
    const endReachable = (signal='SIGKILL') => {
      if (!child.pid) return;
      const rootLives = child.exitCode === null && child.signalCode === null;
      if (!rootLives) {
        for (const row of liveChildren()) {
          cleanupFailed = true;
          output.push([process.stderr, `Test file ${label} observed PID ${row.pid} identity unconfirmed; not signalled.\n`]);
        }
        return;
      }
      if (process.platform === 'win32') {
        const killed = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          stdio: 'ignore', timeout: 5000, windowsHide: true,
        });
        if (killed.error || killed.status !== 0) { cleanupFailed = true; child.kill('SIGKILL'); }
      } else {
        // detached creates this root's process group; its live owned root prevents group-id reuse.
        try { process.kill(-child.pid, signal); }
        catch (error) {
          if (error.code === 'ESRCH') return;
          if (error.code === 'EPERM') {
            // A disappearing POSIX group can deny its final signal. Require
            // independent absence; a live or uninspectable group still fails.
            const group = spawnSync('/bin/ps', ['-o', 'pid=', '-g', String(child.pid)],
              { encoding: 'utf8', timeout: 1000, env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } });
            if (!group.error && group.signal === null && group.status === 1 && group.stdout === '' && group.stderr === '') return;
          }
          throw error;
        }
      }
    };
    const terminate=signal=>{
      try{endReachable(signal);}
      catch(error){
        cleanupFailed=true;output.push([process.stderr,`Test file ${label} reachable processes could not be ended (${error.code ?? 'UNKNOWN'}).\n`]);
        try{child.kill('SIGKILL');}catch{/* Preserve the failed reachable-process cleanup outcome. */}
      }
    };
    let forceTimer, settlementTimer;
    const boundSettlement = () => {
      settlementTimer ??= setTimeout(() => {
        cleanupFailed = true;
        output.push([process.stderr, `Test file ${label} process exit remains unconfirmed; live observed children: ${describe(liveChildren()) || 'none observed'}; worker and detached grandchildren are not logged.\n`]);
        child.stdout.destroy(); child.stderr.destroy(); child.unref();
        void complete(1);
      }, 5000);
    };
    const cancel=signal=>{
      if(interrupted)return;
      interrupted=true;
      terminate(signal);
      forceTimer=setTimeout(()=>terminate('SIGKILL'),500);
      boundSettlement();
    };
    const timer = setTimeout(() => {
      expired = true;
      output.push([process.stderr, `Test file ${label} exceeded ${limit} ms; live observed children: ${describe(liveChildren()) || 'none observed'}; ending its root and reachable processes; worker and detached grandchildren are not logged.\n`]);
      terminate('SIGKILL');
      boundSettlement();
    }, limit);
    child.once('error', error => {
      startFailed = true;
      clearTimeout(timer);
      output.push([process.stderr, `Test file ${label} could not start (${error.code ?? 'UNKNOWN'}).\n`]);
    });
    // Let normal pipes drain; inherited descriptors cannot hold completion open.
    let drainTimer;
    child.once('exit', () => {
      clearTimeout(timer);
      const live = liveChildren();
      if (live.length && !expired && !interrupted) {
        cleanupFailed = true;
        output.push([process.stderr, `Test file ${label} left live observed children: ${describe(live)}; ending its root and reachable processes; worker and detached grandchildren are not logged.\n`]);
      }
      if (process.platform !== 'win32' || live.length) terminate('SIGKILL');
      drainTimer = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); }, 100);
      boundSettlement();
    });
    let completing = false;
    async function complete(code) {
      if (completing) return;
      completing = true;
      clearTimeout(timer);
      clearTimeout(drainTimer);
      clearTimeout(forceTimer);
      clearTimeout(settlementTimer);
      unregister?.();
      const end = Date.now() + 1000;
      let live = liveChildren();
      while (live.length && Date.now() < end) { await new Promise(resolve => setTimeout(resolve, 20)); live = liveChildren(); }
      if (live.length) {
        cleanupFailed = true;
        output.push([process.stderr, `Test file ${label} still has live observed children after termination: ${describe(live)}.\n`]);
      }
      flush();
      finish(expired || startFailed || interrupted || cleanupFailed ? 1 : code ?? 1);
    }
    child.once('close', code => { void complete(code); });
    const unregister=control?.register(cancel);
  }); } finally {
    if (fixtureRoot) try { await rm(fixtureRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
    catch (error) {
      process.stderr.write(`Test file ${label} fixture removal failed (${error.code ?? 'UNKNOWN'}).\n`);
      result = 1;
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      try { await rm(observationRoot, { recursive: true, force: true }); break; }
      catch (error) {
        if (attempt < 2) { await new Promise(resolve => setTimeout(resolve, 20 * (attempt + 1))); continue; }
        process.stderr.write(`Test file ${label} observation removal failed (${error.code ?? 'UNKNOWN'}).\n`);
        result = 1;
      }
    }
  }
  return result;
}

export function selectShard(files, value, timings) {
  if (value === undefined || value === '') return files;
  const match = /^([1-9][0-9]*)\/([1-9][0-9]*)$/.exec(value);
  const k = Number(match?.[1]), n = Number(match?.[2]);
  if (!match || match[0] !== value || k > n || n > 16)
    throw new Error('SEK_TEST_SHARD must be k/n with 1 <= k <= n <= 16.');
  if (!timings || files.length <= 1) return [...files].sort().filter((_, index) => index % n === k - 1);
  const measured = Object.values(timings).sort((a, b) => a - b);
  if (!measured.length || measured.some(seconds => !Number.isFinite(seconds) || seconds <= 0))
    throw new Error('Windows test timings must contain positive finite seconds.');
  const middle = Math.floor(measured.length / 2);
  const median = measured.length % 2 ? measured[middle] : (measured[middle - 1] + measured[middle]) / 2;
  const path = file => file.replaceAll('\\', '/');
  const weight = file => timings[path(file)] ?? median;
  const comparePath = (a, b) => path(a) < path(b) ? -1 : path(a) > path(b) ? 1 : 0;
  const parts = Array.from({ length: n }, () => ({ files: [], seconds: 0 }));
  for (const file of [...files].sort((a, b) => weight(b) - weight(a) || comparePath(a, b))) {
    // Equal loads choose the first part, making every tie reproducible.
    const part = parts.reduce((least, next) => next.seconds < least.seconds ? next : least);
    part.files.push(file); part.seconds += weight(file);
  }
  return parts[k - 1].files.sort(comparePath);
}

export async function runTests(suppliedArgs = process.argv.slice(2), { fileTimeout = defaultFileTimeout, signal } = {}) {
  let files = (await readdir('tests')).filter(name => name.endsWith('.test.mjs')).sort().map(name => join('tests', name));
  // The Linux recipe belongs to the workshop and is absent from release trees.
  const recipeFiles = await readdir('ci/linux').catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  files.push(...recipeFiles.filter(name => name.endsWith('.test.mjs')).sort().map(name => join('ci/linux', name)));
  const timings = await readFile('tests/windows-timings.json', 'utf8').then(JSON.parse)
    .catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
  files = selectShard(files, process.env.SEK_TEST_SHARD, timings);
  if (!Number.isSafeInteger(fileTimeout) || fileTimeout <= 0) throw new Error('The file watchdog must be a positive number of milliseconds.');
  let limit = fileTimeout, concurrency = Math.max(1, availableParallelism() - 1);
  const args = [];
  for (let index = 0; index < suppliedArgs.length; index++) {
    const arg = suppliedArgs[index];
    if (arg === '--test-concurrency' || arg.startsWith('--test-concurrency=')) {
      concurrency = Number(arg === '--test-concurrency' ? suppliedArgs[++index] : arg.split('=')[1]);
      if (!Number.isSafeInteger(concurrency) || concurrency <= 0) throw new Error('Test concurrency must be a positive integer.');
      continue;
    }
    if (arg !== '--test-timeout' && !arg.startsWith('--test-timeout=')) { args.push(arg); continue; }
    const supplied = Number(arg === '--test-timeout' ? suppliedArgs[++index] : arg.split('=')[1]);
    if (!Number.isSafeInteger(supplied) || supplied <= 0) throw new Error('The per-test timeout must be a positive number of milliseconds.');
    args.push(`--test-timeout=${supplied}`);
    limit = Math.max(limit, supplied);
  }
  const results = process.env.SEK_TEST_RESULTS_FILE;
  if (results) await writeFile(results, '');
  let code = 0;
  const resultDirectory = results ? await mkdtemp(join(tmpdir(), 'sek-test-results-')) : undefined;
  let merging = Promise.resolve();
  const control=runControl(signal);
  const run = async (selected, options = args, offset = 0) => {
    let next = 0;
    const workers=await Promise.allSettled(Array.from({ length: Math.min(concurrency, selected.length) }, async () => {
      try {
      for (let index; !control.signal && (index = next++) < selected.length;) {
        const resultFile = resultDirectory ? join(resultDirectory, `${offset + index}.jsonl`) : undefined;
        const result = await runTestFile(selected[index], options, limit, resultFile, control);
        code ||= result;
        if (resultFile) {
          // Reporters have separate append sinks, including partial writes. Only
          // this parent appends to the shared destination, one file at a time.
          merging = merging.then(async () => {
            const bytes = await readFile(resultFile).catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
            await appendFile(results, bytes);
          });
          await merging;
        }
      }
      } catch(error) { control.cancel();throw error; }
    }));
    const failed=workers.find(worker=>worker.status==='rejected');
    if(failed)throw failed.reason;
    return selected.length;
  };
  try {
    const primaryCount = await run(files);
    let faultCount = 0;
    if (!control.signal && process.platform === 'darwin') {
      // Exercise the fault hooks with held paths too; procfs itself still needs native Linux.
      const faults = 'writer ownership is lost|confirmed commit stays confirmed|prepared create retries|prepared create after interruption|creation scan preserves a long-path|POSIX O_EXCL|post-prepared I/O|refusal records distinguish|native Python ownership loss|native material .*ancestor replacement|fault destinations';
      faultCount = await run(['filesystem-integrity', 'folder-own-work', 'platform-io', 'windows-guards', 'filesystem-destination'].map(name => `tests/${name}.test.mjs`),
        ['--import', pathToFileURL(resolve('tests/linux-order.mjs')).href, ...args, '--test-name-pattern=' + faults], primaryCount);
    }
    if (results && !control.signal) {
      const summaries = (await readFile(results, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse)
        .filter(event => event.type === 'test:summary' && event.data.fileSummary);
      // No root summary if any file did not finish: the existing summary tool
      // then reports incomplete results rather than calling a partial run complete.
      if (!control.signal && summaries.length === primaryCount + faultCount) {
        const counts = {};
        for (const { data } of summaries) for (const [key, count] of Object.entries(data.counts)) counts[key] = (counts[key] ?? 0) + count;
        await appendFile(results, JSON.stringify({ type: 'test:summary', data: { counts } }) + '\n');
      }
    }
    process.exitCode = control.signal==='SIGINT'?130:control.signal?143:code;
  } finally { control.dispose();if (resultDirectory) await rm(resultDirectory, { recursive: true, force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const controller=new AbortController(),interrupt=()=>controller.abort('SIGINT'),terminate=()=>controller.abort('SIGTERM');
  process.on('SIGINT',interrupt);process.on('SIGTERM',terminate);
  try{await runTests(process.argv.slice(2),{signal:controller.signal});}
  finally{process.off('SIGINT',interrupt);process.off('SIGTERM',terminate);}
}
