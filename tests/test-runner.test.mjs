import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { selectShard } from '../tools/run-tests.mjs';
import { rows as readRows, temporaryDirectory, cleanupAfterTest } from './helpers.mjs';

const deadline = testTime(process.platform === 'win32' ? 5000 : 1500);
const runner = pathToFileURL(resolve('tools/run-tests.mjs')).href;
function environment() { const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; delete env.SEK_TEST_FILE; delete env.SEK_TEST_RESULTS_FILE; delete env.SEK_TEST_SHARD; return env; }

async function waitUntil(check,milliseconds,message){
  const until=Date.now()+testTime(milliseconds);
  while(!await check()){assert.ok(Date.now()<until,message);await new Promise(resolve=>setTimeout(resolve,20));}
}
const absent=pid=>{try{process.kill(pid,0);return false;}catch(error){return error.code==='ESRCH';}};

async function confirmRecordedExit(t, paths) {
  for (const path of paths) {
    const pid = Number(await readFile(path, 'utf8').catch(error => { if (error.code === 'ENOENT') return '0'; throw error; }));
    if (!Number.isSafeInteger(pid) || pid <= 0) continue;
    let gone = absent(pid);
    for (let attempt = 0; !gone && attempt < testTime(50); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 20)); gone = absent(pid);
    }
    if (!gone) {
      const message = `Recorded PID ${pid} identity unconfirmed; not signalled`;
      t.diagnostic(message); throw Error(message);
    }
  }
}

test('file guard reports the live stdio server when a timed-out test hangs in client close', { timeout: testTime(20_000) }, async t => {
  const root = await temporaryDirectory(t, 'sek-test-stalled-close-');
  await mkdir(join(root, 'tests'));
  const workerPid = join(root, 'worker.pid'), serverPid = join(root, 'server.pid'), closing = join(root, 'closing'), ignoredEof = join(root, 'ignored-eof');
  const server = join(root, 'server.mjs');
  await writeFile(server, `
    import { writeFileSync } from 'node:fs';
    process.on('SIGTERM', () => {});
    process.stdin.on('end', () => writeFileSync(${JSON.stringify(ignoredEof)}, 'ignored'));
    let pending = '';
    process.stdin.on('data', bytes => {
      pending += bytes; let end;
      while ((end = pending.indexOf('\\n')) !== -1) {
        const message = JSON.parse(pending.slice(0, end)); pending = pending.slice(end + 1);
        if (message.method === 'initialize') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id,
          result: { protocolVersion: message.params.protocolVersion, capabilities: {}, serverInfo: { name: 'fabricated', version: '1' } } }) + '\\n');
      }
    });
    setInterval(() => {}, 1000);
  `);
  await writeFile(join(root, 'tests', 'stalled-close.test.mjs'), `
    import { test } from 'node:test'; import { writeFileSync } from 'node:fs';
    import { Client } from ${JSON.stringify(pathToFileURL(resolve('node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js')).href)};
    import { StdioClientTransport } from ${JSON.stringify(pathToFileURL(resolve('node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js')).href)};
    test('Fabricated stdio setup before the timed-out close', async t => {
      writeFileSync(${JSON.stringify(workerPid)}, String(process.pid));
      const client = new Client({ name: 'fabricated', version: '1' });
      const transport = new StdioClientTransport({ command: process.execPath, args: [${JSON.stringify(server)}], stderr: 'ignore' });
      await client.connect(transport); writeFileSync(${JSON.stringify(serverPid)}, String(transport.pid));
      // Inject an unresolved transport close into the real SDK client. Its pinned
      // child handle sends EOF, which the fabricated server records and ignores.
      transport.close = () => {
        transport._process.stdin.end();
        writeFileSync(${JSON.stringify(closing)}, 'entered'); return new Promise(() => {});
      };
      await t.test('Fabricated timed-out client close', { timeout: ${testTime(200)} }, async stuck => {
        stuck.after(() => client.close());
        await new Promise(() => {});
      });
    });
  `);
  const passed = join(root, 'continued');
  for (const name of ['z', 'filesystem-integrity', 'folder-own-work', 'platform-io', 'windows-guards', 'filesystem-destination'])
    await writeFile(join(root, 'tests', name + '.test.mjs'), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(passed)}, 'continued');`);
  await writeFile(join(root, 'tests', 'linux-order.mjs'), '');
  const driver = join(root, 'driver.mjs');
  await writeFile(driver, `import { runTests } from ${JSON.stringify(runner)}; await runTests(['--test-concurrency=1', '--test-isolation=none'], { fileTimeout: ${deadline} });`);
  cleanupAfterTest(t, async () => {
    await confirmRecordedExit(t, [workerPid, serverPid]);
  }, 'close');
  const result = spawnSync(process.execPath, [driver], { cwd: root,
    env: { ...environment(), TMPDIR: root, TMP: root, TEMP: root }, encoding: 'utf8', timeout: testTime(12_000) });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(await readFile(closing, 'utf8'), 'entered', 'The test timeout must actually reach the unresolved close hook');
  assert.equal(await readFile(ignoredEof, 'utf8'), 'ignored', 'The live server must actually ignore EOF');
  assert.equal(await readFile(passed, 'utf8'), 'continued', 'The real runner must continue after the stuck file');
  const pid = Number(await readFile(serverPid, 'utf8'));
  assert.match(result.stderr, /stalled-close\.test\.mjs.*live observed children/);
  assert.ok(result.stderr.includes(String(pid)), 'Name the surviving server PID under its test file');
  assert.ok(!result.stderr.includes(root), 'Runner cleanup diagnostics contain no fixture paths');
  await waitUntil(() => absent(pid), 3000, 'The fabricated stdio server must be killed');
});

for(const signal of ['SIGINT','SIGTERM',undefined])test(`runner ${signal??'reporter failure'} ends every active descendant and starts no queued file`,{timeout: testTime(30_000),
  skip:process.platform==='win32'?'POSIX signal/group fixture; Windows taskkill is exercised by the file deadline tests':false},async t=>{
  const root=await temporaryDirectory(t,'sek-test-interruption-'),signalLog=join(root,'signals.jsonl'),queued=join(root,'queued'),results=join(root,'results.jsonl');
  await mkdir(join(root,'tests'));
  const preload=join(root,'observe-signals.mjs');
  await writeFile(preload,`
    import { appendFileSync } from 'node:fs';
    import fs from 'node:fs/promises';import { syncBuiltinESMExports } from 'node:module';
    const kill=process.kill;
    process.kill=function(pid,signal){
      if(pid<0)appendFileSync(${JSON.stringify(signalLog)},JSON.stringify({pid,signal})+'\\n');
      return kill.call(this,pid,signal);
    };
    if(process.argv[1]!==${JSON.stringify(resolve('tools/run-tests.mjs'))}){
      process.on('SIGINT',()=>{});process.on('SIGTERM',()=>{});
    }
    if(${signal===undefined}){
      const append=fs.appendFile;fs.appendFile=async function(path,...args){
        if(String(path)===${JSON.stringify(results)})throw Error('Fabricated reporter merge fault');
        return append.call(this,path,...args);
      };syncBuiltinESMExports();
    }
  `);
  const pidPaths=[];
  for(const name of ['a','b']){
    const prefix=join(root,name),paths=Object.fromEntries((signal===undefined&&name==='a'?['test','group']:['test','group','child','grand']).map(kind=>[kind,prefix+'.'+kind+'.pid']));pidPaths.push(paths);
    const grand=`import { writeFileSync } from 'node:fs';writeFileSync(${JSON.stringify(paths.grand)},String(process.pid));setInterval(()=>{},1000);`;
    const child=`import { spawn } from 'node:child_process';import { writeFileSync } from 'node:fs';writeFileSync(${JSON.stringify(paths.child)},String(process.pid));spawn(process.execPath,['--input-type=module','--eval',${JSON.stringify(grand)}],{stdio:'inherit'});setInterval(()=>{},1000);`;
    await writeFile(join(root,'tests',name+'.test.mjs'),`
      import { spawn } from 'node:child_process';import { writeFileSync,existsSync } from 'node:fs';import { test } from 'node:test';
      test('Fabricated interrupted tree',async()=>{
        writeFileSync(${JSON.stringify(paths.test)},String(process.pid));writeFileSync(${JSON.stringify(paths.group)},String(process.pid));
        ${signal===undefined&&name==='a'?`while(!existsSync(${JSON.stringify(join(root,'b.grand.pid'))}))await new Promise(resolve=>setTimeout(resolve,20));`
          :`spawn(process.execPath,['--input-type=module','--eval',${JSON.stringify(child)}],{stdio:'inherit'});while(true){}`}
      });
    `);
  }
  for(const name of ['z','filesystem-integrity','folder-own-work','platform-io','windows-guards','filesystem-destination'])
    await writeFile(join(root,'tests',name+'.test.mjs'),`import { appendFileSync } from 'node:fs';appendFileSync(${JSON.stringify(queued)},'Unexpected queued file\\n');`);
  await writeFile(join(root,'tests','linux-order.mjs'),'');
  const env={...environment(),SEK_TEST_RESULTS_FILE:results};
  env.NODE_OPTIONS=[env.NODE_OPTIONS,'--import='+pathToFileURL(preload).href].filter(Boolean).join(' ');
  const child=spawn(process.execPath,[resolve('tools/run-tests.mjs'),'--test-concurrency=2','--test-isolation=none','--test-reporter='+pathToFileURL(resolve('tools/test-results.mjs')).href],{cwd:root,env,stdio:['ignore','pipe','pipe']});
  let output='',outcome;child.stdout.on('data',bytes=>{output+=bytes;});child.stderr.on('data',bytes=>{output+=bytes;});
  const closed=new Promise(resolve=>child.once('close',(code,signal)=>{outcome={code,signal};resolve();}));
  const readPid=async path=>{try{return Number(await readFile(path,'utf8'));}catch(error){if(error.code==='ENOENT')return undefined;throw error;}};
  cleanupAfterTest(t,async()=>{
    if(child.exitCode===null&&child.signalCode===null){
      child.kill('SIGTERM');
      await Promise.race([closed,new Promise(resolve=>setTimeout(resolve,1000))]);
      if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
    }
    await closed;
    await confirmRecordedExit(t,pidPaths.flatMap(paths=>Object.values(paths)));
  },'close');
  await waitUntil(async()=>{for(const paths of pidPaths)for(const path of Object.values(paths))if(!await readPid(path))return false;return true;},10_000,'Both complete process trees must start');
  if(signal)child.kill(signal);
  await waitUntil(()=>outcome!==undefined,8_000,'The interrupted runner must close without leaving inherited pipes alive');
  assert.deepEqual(outcome,{code:signal==='SIGINT'?130:signal==='SIGTERM'?143:1,signal:null},output);
  if(!signal)assert.match(output,/Fabricated reporter merge fault/);
  const groups=new Set();
  const events=(await readFile(signalLog,'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
  for(const paths of pidPaths){
    const group=await readPid(paths.group);groups.add(group);
    if(signal||paths.grand)assert.ok(events.some(event=>event.pid===-group&&event.signal===(signal??'SIGTERM')),'Forward interruption to each active group');
    for(const path of Object.values(paths)){const pid=await readPid(path);await waitUntil(()=>absent(pid),5_000,'Every child and grandchild must end');}
  }
  assert.equal(groups.size,2);
  await assert.rejects(readFile(queued),{code:'ENOENT'});
  const reported=(await readFile(results,'utf8')).split('\n').filter(Boolean).flatMap(line=>{try{return[JSON.parse(line)];}catch{return[];}});
  assert.equal(reported.some(event=>event.type==='test:summary'&&event.data.file===undefined),false,'An interrupted run has no complete root summary');
});

test('importing the file runner installs no process signal handlers',async()=>{
  const result=spawnSync(process.execPath,['--input-type=module','--eval',`
    import assert from 'node:assert/strict';
    const before=['SIGINT','SIGTERM'].map(signal=>process.rawListeners(signal));
    await import(${JSON.stringify(runner)});
    assert.deepEqual(['SIGINT','SIGTERM'].map(signal=>process.rawListeners(signal)),before);
  `],{env:environment(),encoding:'utf8',timeout: testTime(5_000)});
  assert.equal(result.status,0,result.stdout+result.stderr);
});

test('an already-cancelled imported run starts no file and removes its abort listener',async t=>{
  const root=await temporaryDirectory(t,'sek-test-pre-cancelled-'),marker=join(root,'unexpected');await mkdir(join(root,'tests'));
  await writeFile(join(root,'tests','queued.test.mjs'),`import { writeFileSync } from 'node:fs';writeFileSync(${JSON.stringify(marker)},'Must not start');`);
  const result=spawnSync(process.execPath,['--input-type=module','--eval',`
    import assert from 'node:assert/strict';import { getEventListeners } from 'node:events';
    import { runTests } from ${JSON.stringify(runner)};
    const controller=new AbortController();controller.abort('SIGTERM');
    const before=getEventListeners(controller.signal,'abort');
    await runTests([],{signal:controller.signal});
    assert.equal(process.exitCode,143);assert.deepEqual(getEventListeners(controller.signal,'abort'),before);process.exitCode=0;
  `],{cwd:root,env:environment(),encoding:'utf8',timeout: testTime(5_000)});
  assert.equal(result.status,0,result.stdout+result.stderr);await assert.rejects(readFile(marker),{code:'ENOENT'});
});

for (const blocked of [false, true]) test(`file deadline fails a hanging file and ends its child (blocked main thread: ${blocked})`, async t => {
  const root = await temporaryDirectory(t, 'sek-test-deadline-');
  const file = join(root, 'hanging.test.mjs'), pidFile = join(root, 'child.pid'), driver = join(root, 'driver.mjs');
  const fixturePath = join(root, 'fixture-path');
  await writeFile(file, `import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { test } from 'node:test';
test('Fabricated never-ending test', async () => {
  if (process.env.SEK_TEST_FIXTURE_DIR) {
    writeFileSync(process.env.SEK_TEST_FIXTURE_DIR + '/Fabricated.txt', 'Fabricated abandoned fixture');
    writeFileSync(${JSON.stringify(fixturePath)}, process.env.SEK_TEST_FIXTURE_DIR);
  }
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
  writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
  ${blocked ? 'while (true) {}' : 'await new Promise(() => {});'}
});\n`);
  await writeFile(driver, `import { runTestFile } from ${JSON.stringify(runner)};
process.exitCode = await runTestFile(${JSON.stringify(file)}, [], ${deadline});\n`);
  const result = spawnSync(process.execPath, [driver], { env: environment(), encoding: 'utf8', timeout: testTime(12000) });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.ok(result.stderr.includes('hanging.test.mjs'), result.stdout + result.stderr);
  assert.ok(!result.stderr.includes(root), 'Runner cleanup diagnostics contain no fixture paths');
  assert.match(result.stderr, new RegExp(`exceeded ${deadline} ms`));
  if (process.platform === 'win32') await assert.rejects(lstat(await readFile(fixturePath, 'utf8')), { code: 'ENOENT' });
  const pid = Number(await readFile(pidFile, 'utf8'));
  // A terminated POSIX child can briefly remain a zombie awaiting reaping.
  for (let attempt = 0; attempt < testTime(100); attempt++) {
    try { process.kill(pid, 0); } catch (error) { if (error.code === 'ESRCH') return; throw error; }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail(`Fabricated child ${pid} survived the file deadline`);
});


test('the command continues after a timed-out file and retains a failing exit', async t => {
  const root = await temporaryDirectory(t, 'sek-test-command-');
  await mkdir(join(root, 'tests'));
  const hanging = join(root, 'tests', 'a.test.mjs'), passed = join(root, 'passed');
  await writeFile(hanging, "setInterval(() => {}, 1000);\n");
  // These names also cover the macOS fault pass, without any real service.
  for (const file of ['z', 'filesystem-integrity', 'folder-own-work', 'platform-io', 'windows-guards', 'filesystem-destination'])
    await writeFile(join(root, 'tests', file + '.test.mjs'), `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(passed)}, 'Fabricated continuation');\n`);
  await writeFile(join(root, 'tests', 'linux-order.mjs'), '');
  const driver = join(root, 'short-file-guard.mjs');
  await writeFile(driver, `import { runTests } from ${JSON.stringify(runner)};\nawait runTests([], { fileTimeout: ${deadline} });\n`);
  const result = spawnSync(process.execPath, [driver],
    { cwd: root, env: environment(), encoding: 'utf8', timeout: testTime(20000) });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /a\.test\.mjs exceeded/);
  assert.equal(await readFile(passed, 'utf8'), 'Fabricated continuation');
});

test('separate file reporters retain all tests and one complete combined summary', async t => {
  const root = await temporaryDirectory(t, 'sek-test-combined-');
  await mkdir(join(root, 'tests'));
  for (const file of ['first', 'second', 'filesystem-integrity', 'folder-own-work', 'platform-io', 'windows-guards', 'filesystem-destination'])
    await writeFile(join(root, 'tests', file + '.test.mjs'), `import { test } from 'node:test';\ntest('Fabricated pass', () => {});\ntest('Fabricated skip', { skip: true }, () => {});\n`);
  await writeFile(join(root, 'tests', 'linux-order.mjs'), '');
  const results = join(root, 'results.jsonl');
  const result = spawnSync(process.execPath, [resolve('tools/run-tests.mjs'),
    '--test-reporter=' + pathToFileURL(resolve('tools/test-results.mjs')).href],
    { cwd: root, env: { ...environment(), SEK_TEST_RESULTS_FILE: results }, encoding: 'utf8', timeout: testTime(20000) });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const summary = spawnSync(process.execPath, ['tools/summarise-tests.mjs', results, join(root, 'summary.md')],
    { env: environment(), encoding: 'utf8', timeout: testTime(5000) });
  assert.equal(summary.status, 0, summary.stdout + summary.stderr);
  const events = await readRows(results);
  const roots = events.filter(event => event.type === 'test:summary' && event.data.file === undefined);
  assert.equal(roots.length, 1);
  const passes = events.filter(event => event.type === 'test:pass' && !event.data.skip).length;
  assert.equal(roots[0].data.counts.passed, passes);
  assert.equal(passes, process.platform === 'darwin' ? 12 : 7); // Empty filtered files have native file-level passes.
  assert.equal(roots[0].data.counts.skipped, 7);
});

test('the CLI forwards per-test timeout without shortening the independent file guard', async t => {
  const root = await temporaryDirectory(t, 'sek-test-long-allowed-');
  await mkdir(join(root, 'tests'));
  // This admitted allowance is longer than the former CLI-derived file deadline.
  await writeFile(join(root, 'tests', 'allowed.test.mjs'), `import { test } from 'node:test';
    test('Fabricated explicitly longer test', { timeout: ${deadline * 4} }, async () => {
      await new Promise(resolve => setTimeout(resolve, ${deadline * 2}));
    });`);
  for (const file of ['filesystem-integrity', 'folder-own-work', 'platform-io', 'windows-guards', 'filesystem-destination'])
    await writeFile(join(root, 'tests', file + '.test.mjs'), '');
  await writeFile(join(root, 'tests', 'linux-order.mjs'), '');
  const result = spawnSync(process.execPath, [resolve('tools/run-tests.mjs'), '--test-concurrency=2', `--test-timeout=${deadline}`],
    { cwd: root, env: environment(), encoding: 'utf8', timeout: deadline * 6 + testTime(10000) });
  assert.equal(result.error, undefined); assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stderr, /exceeded.*ending its root/);
});

test('the default file guard exceeds CI allowances and leaves time before shell and job cancellation', async () => {
  const { defaultFileTimeout } = await import('../tools/run-tests.mjs');
  assert.equal(defaultFileTimeout, process.platform === 'win32' ? Math.min(testTime(2_400_000), 4_200_000) : testTime(1_020_000));
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  const originalFactor = process.env.SEK_TEST_TIME_FACTOR;
  const { readdir } = await import('node:fs/promises');
  const sources = await Promise.all((await readdir('tests')).filter(name => name.endsWith('.test.mjs'))
    .map(name => readFile(join('tests', name), 'utf8')));
  try {
    for (const factor of ['1', '3', '10']) for (const platform of ['win32', 'darwin', 'linux']) {
      process.env.SEK_TEST_TIME_FACTOR = factor;
      Object.defineProperty(process, 'platform', { ...descriptor, value: platform });
      const guard = await import(`../tools/run-tests.mjs?guard=${platform}-${factor}`);
      assert.equal(guard.defaultFileTimeout, platform === 'win32' ? Math.min(testTime(2_400_000), 4_200_000) : testTime(1_020_000));
      if (platform === 'win32') assert.ok(guard.defaultFileTimeout + 60_000 < 120 * 60_000);
      let longest = 0;
      for (const source of sources) for (const match of source.matchAll(/timeout:\s*testTime\((process\.platform === 'win32' \? [\d_]+ : [\d_]+|[\d_]+)\)/g)) {
        const numbers = match[1].replace("process.platform === 'win32' ? ", '').match(/[\d_]+/g).map(number => Number(number.replaceAll('_', '')));
        const allowance = testTime(numbers.length === 1 ? numbers[0] : numbers[platform === 'win32' ? 0 : 1]);
        if (platform !== 'win32' || Number(factor) <= 3) assert.ok(guard.defaultFileTimeout > allowance, match[0]); longest = Math.max(longest, allowance);
      }
      assert.equal(longest, testTime(platform === 'win32' ? 1_200_000 : 840_000),
        'Update the guard review when the longest declared test allowance changes.');
      if (platform !== 'win32' && Number(factor) <= 3) {
        assert.ok(guard.defaultFileTimeout - longest >= testTime(180_000));
        assert.ok(guard.defaultFileTimeout + 60_000 < 70 * 60_000);
      }
    }
  } finally {
    Object.defineProperty(process, 'platform', descriptor);
    if (originalFactor === undefined) delete process.env.SEK_TEST_TIME_FACTOR;
    else process.env.SEK_TEST_TIME_FACTOR = originalFactor;
  }
});


test('the CLI applies its per-test timeout when a test supplies no override', async t => {
  const root = await temporaryDirectory(t, 'sek-test-default-bound-'); await mkdir(join(root, 'tests'));
  await writeFile(join(root, 'tests', 'too-long.test.mjs'), `import { test } from 'node:test';
    test('Fabricated default timeout', async () => { await new Promise(resolve => setTimeout(resolve, ${deadline * 2})); });`);
  for (const file of ['filesystem-integrity', 'folder-own-work', 'platform-io', 'windows-guards', 'filesystem-destination'])
    await writeFile(join(root, 'tests', file + '.test.mjs'), '');
  await writeFile(join(root, 'tests', 'linux-order.mjs'), '');
  const result = spawnSync(process.execPath, [resolve('tools/run-tests.mjs'), '--test-timeout', String(deadline)],
    { cwd: root, env: environment(), encoding: 'utf8', timeout: deadline * 6 + testTime(10000) });
  assert.equal(result.error, undefined); assert.equal(result.status, 1);
  assert.match(result.stdout + result.stderr, /timed out|testTimeoutFailure/);
  assert.doesNotMatch(result.stderr, /ending its root/);
});

const files = ['ci/linux/a.test.mjs', ...Array.from({ length: 10 }, (_, i) => `tests/${i}.test.mjs`)];
const invalid = ['0/3', '4/3', '3', '1/17', 'a/b', ' 1/3', '1/3 ', '01/3', '1/03', '1/3\n'];
const message = 'SEK_TEST_SHARD must be k/n with 1 <= k <= n <= 16.';

test('an absent or empty shard keeps every file', () => {
  const unsorted = [...files].reverse();
  for (const value of [undefined, '']) assert.deepEqual(selectShard(unsorted, value), unsorted);
});

for (const n of [1, 2, 3]) test(`${n} shards partition the sorted file list without overlap`, () => {
  const parts = Array.from({ length: n }, (_, i) => selectShard([...files].reverse(), `${i + 1}/${n}`));
  assert.deepEqual(parts.flat().sort(), [...files].sort());
  assert.equal(new Set(parts.flat()).size, files.length);
  for (let k = 1; k <= n; k++) assert.deepEqual(parts[k - 1], files.filter((_, i) => i % n === k - 1));
  assert.deepEqual(files, ['ci/linux/a.test.mjs', ...Array.from({ length: 10 }, (_, i) => `tests/${i}.test.mjs`)]);
});

test('shard selection accepts the upper bound and refuses malformed or out-of-range values', () => {
  assert.deepEqual(selectShard(files, '16/16'), []);
  for (const value of invalid) assert.throws(() => selectShard(files, value), { message });
});

test('invalid shards refuse before the runner starts any fabricated file', async t => {
  const root = await temporaryDirectory(t, 'sek-test-shard-'), marker = join(root, 'ran');
  await mkdir(join(root, 'tests'));
  await writeFile(join(root, 'tests', 'fabricated.test.mjs'), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'Unexpected run');`);
  for (const value of invalid) {
    const env = { ...process.env, SEK_TEST_SHARD: value };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, [resolve('tools/run-tests.mjs')], { cwd: root, env, encoding: 'utf8', timeout: testTime(5000) });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.ok(result.stderr.includes(message), result.stderr);
    await assert.rejects(readFile(marker), { code: 'ENOENT' });
  }
});
