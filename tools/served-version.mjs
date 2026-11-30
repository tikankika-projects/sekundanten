import { fixtureTemporaryParent } from './fixture-directory.mjs';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

function initialise(child, timeoutMs, signal) {
  let timer;
  let interrupted;
  return new Promise((accept, reject) => {
    timer = setTimeout(() => reject(new Error('Server initialise timed out.')), timeoutMs);
    const fail = message => reject(new Error(message));
    interrupted = () => reject(signal.reason);
    signal.addEventListener('abort', interrupted, { once: true });
    if (signal.aborted) return interrupted();
    let pending = '';
    child.once('exit', () => fail('Server exited before initialise completed.'));
    child.stdin.on('error', () => fail('Server exited before initialise completed.'));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      pending += chunk;
      if (Buffer.byteLength(pending) > 65536) return fail('Server reply is too large.');
      let newline;
      while ((newline = pending.indexOf('\n')) !== -1) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        let reply;
        try { reply = JSON.parse(line); }
        catch { return fail('Server reply is invalid.'); }
        if (reply?.id !== 1) continue;
        const version = reply?.result?.serverInfo?.version;
        if (reply.jsonrpc !== '2.0' || reply.error !== undefined || typeof version !== 'string' ||
            !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(version))
          return fail('Server returned an invalid version.');
        accept(version);
      }
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
      protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'served-version', version: '1' },
    } }) + '\n');
  }).finally(() => {
    clearTimeout(timer);
    signal.removeEventListener('abort', interrupted);
  });
}

async function stop(child, exited) {
  let killTimer, deadline;
  try {
    child.kill('SIGTERM');
    killTimer = setTimeout(() => child.kill('SIGKILL'), 500);
    await Promise.race([
      exited,
      new Promise((_, reject) => {
        deadline = setTimeout(() => reject(new Error('Server shutdown timed out.')), 2500);
      }),
    ]);
  } finally {
    clearTimeout(killTimer);
    clearTimeout(deadline);
    // A helper can keep the pipes open after the server itself has exited.
    child.stdout.destroy();
    child.stdin.destroy();
    child.unref?.();
  }
}

/** The overrides let tests exercise failures without replacing the built server. */
export async function main({ serverPath = join(root, 'dist/index.js'), timeoutMs = 10000 } = {}) {
  let temporary, child, exited, version, failure;
  const controller = new AbortController();
  const interrupt = signal => controller.abort(new Error(`Interrupted by ${signal}.`));
  const signals = ['SIGINT', 'SIGTERM'].map(signal => {
    const listener = () => interrupt(signal);
    process.on(signal, listener);
    return [signal, listener];
  });
  try {
    temporary = await realpath(await mkdtemp(join(await fixtureTemporaryParent(), 'sek-served-version-')));
    const home = join(temporary, 'home'), state = join(temporary, 'state');
    const logs = join(temporary, 'diagnostics');
    await mkdir(home, { mode: 0o700 });
    await mkdir(state, { mode: 0o700 });
    await mkdir(logs, { recursive: true, mode: 0o700 });
    controller.signal.throwIfAborted();
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      (process.platform === 'win32' ? ['PATH', 'TMPDIR', 'TMP', 'TEMP', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'LANG', 'LC_ALL'].includes(key.toUpperCase()) : ['PATH', 'TMPDIR', 'LANG', 'LC_ALL'].includes(key)) || key.startsWith('NODE_')));
    // The fabricated bundle starts the production profile without learner data.
    child = spawn(process.execPath, [serverPath, '--mode', 'local', '--bundle',
      join(root, 'examples/delivery-fixture/manifest.json'), '--log-dir', logs], {
      cwd: root, env: { ...env, HOME: home, ...(process.platform === 'win32' ? { USERPROFILE: home } : {}), SEKUNDANTEN_STATE_DIR: state },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    exited = new Promise(accept => {
      child.once('exit', accept);
      child.on('error', () => {
        controller.abort(new Error('Server could not start.'));
        if (child.pid === undefined) accept();
      });
    });
    version = await initialise(child, timeoutMs, controller.signal);
  } catch (error) {
    failure = error;
  } finally {
    try { if (child) await stop(child, exited); }
    catch (error) { failure ??= error; }
    try { if (temporary) await rm(temporary, { recursive: true, force: true }); }
    catch (error) { failure ??= error; }
    for (const [signal, listener] of signals) process.removeListener(signal, listener);
  }
  failure ??= controller.signal.reason;
  if (failure) {
    const message = String(failure.message ?? failure).replace(/[\r\n\u2028\u2029]+/g, ' ');
    process.stderr.write('Served version failed: ' + message + '\n');
    process.exitCode = 1;
  } else {
    process.stdout.write(version + '\n');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
