import { DeliveryError } from './errors.js';
import { driveUnsupported, heldFolderUnavailable, pythonNotFound, pythonStartingSlowly, savingUnavailable } from './person-texts.js';
import path from 'node:path';
import { constants } from 'node:fs';
import { access, lstat, mkdtemp, realpath, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { withCleanup } from './cleanup.js';
import { OwnWorkError } from './own-work-document.js';
import { heldDirectoryUnavailable, nativePath, retryFilesystem, type Platform } from './platform.js';

/** Only interpreter discovery may establish that no usable Python was found. */
export class PythonNotFoundError extends OwnWorkError {
  readonly personTexts = pythonNotFound;
  constructor() { super('WRITER_UNAVAILABLE'); this.message = pythonNotFound.sv; }
}
export class PythonStartingSlowlyError extends OwnWorkError {
  readonly personTexts = pythonStartingSlowly;
  constructor() { super('WRITER_UNAVAILABLE'); this.message = pythonStartingSlowly.sv; }
}

export function savingRefusalTexts(error: unknown) {
  if (!(error instanceof OwnWorkError) || error.code !== 'WRITER_UNAVAILABLE') return undefined;
  if (error.message === heldDirectoryUnavailable) return heldFolderUnavailable;
  if (error.effect !== 'none') return undefined;
  if (error instanceof PythonNotFoundError) return pythonNotFound;
  if (error instanceof PythonStartingSlowlyError) return pythonStartingSlowly;
  return error.message === error.code ? savingUnavailable : undefined;
}

const storeAlias = (value: string) => /(?:^|[\\/])microsoft[\\/]windowsapps(?:[\\/]|$)/i.test(value);
export function interpreterCandidates(platform: Platform, override?: string) {
  if (override !== undefined) return override.trim() && !storeAlias(override) ? [{ command: override, args: [] as string[] }] : [];
  return platform === 'win32' ? [{ command: 'py', args: ['-3'] }, { command: 'python', args: [] }] : [{ command: 'python3', args: [] }];
}
export const lockReady = (output: string) => /^locked\r?\n$/.test(output);
const probe = 'import sys, importlib; assert sys.version_info.major == 3; importlib.import_module("msvcrt" if sys.platform == "win32" else "fcntl"); sys.stdout.buffer.write((sys.executable + "\\n").encode("utf-8")); sys.stdout.buffer.flush()';
async function neutralDirectory() {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), 'sek-python-')));
  const entry = await lstat(directory);
  if (!entry.isDirectory() || entry.isSymbolicLink() || process.platform !== 'win32' &&
      (entry.mode & 0o077 || typeof process.getuid === 'function' && entry.uid !== process.getuid())) throw new OwnWorkError('WRITER_UNAVAILABLE');
  let removal: Promise<unknown> | undefined;
  return { path: directory, remove: () => removal ??= retryFilesystem(() => rmdir(directory)) };
}
/** Resolve before execution: Windows must never search the learner's current folder or run a Store alias probe. */
async function resolveExecutable(command: string, platform: Platform, neutral: string, deadline: number): Promise<string | undefined> {
  const paths = platform === 'win32' ? path.win32 : path;
  const extensions = platform === 'win32' && !paths.extname(command) ? (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';') : [''];
  const locations = /[\\/]/.test(command) ? [paths.resolve(command)] :
    (process.env.PATH ?? '').split(platform === 'win32' ? ';' : ':').map(folder => paths.resolve(neutral, folder, command));
  for (const location of locations) for (const extension of extensions) {
    if (Date.now() >= deadline) return undefined;
    const candidate = location + extension;
    if (storeAlias(candidate)) continue;
    try {
      const canonical = await realpath(candidate);
      if (storeAlias(canonical) || !(await lstat(canonical)).isFile()) continue;
      await access(canonical, constants.X_OK); return canonical;
    } catch { /* Missing or unusable candidates do not authorise a launch. */ }
  }
  return undefined;
}
type Options = { platform?: Platform; override?: string; spawnProcess?: typeof spawn; now?: () => number; deadline?: number;
  resolveExecutable?: typeof resolveExecutable };
// Reuse successful discovery only for the same selection and process backend; never cache failures.
const interpreters = new Map<string, { executable: string; spawnProcess: typeof spawn; resolver: typeof resolveExecutable }>();
function forgetInterpreter(executable: string, spawnProcess: typeof spawn) {
  for (const [key, cached] of interpreters)
    if (cached.executable === executable && cached.spawnProcess === spawnProcess) interpreters.delete(key);
}
export async function discoverInterpreter(deadline: number, options: Options = {}) {
  const spawnProcess = options.spawnProcess ?? spawn, now = options.now ?? Date.now, platform = options.platform ?? process.platform;
  const resolver = options.resolveExecutable ?? resolveExecutable;
  const key = JSON.stringify([platform, options.override ?? null, process.env.PATH ?? null, process.env.PATHEXT ?? null]);
  const cached = interpreters.get(key);
  if (cached?.spawnProcess === spawnProcess && cached.resolver === resolver) return cached.executable;
  const neutral = await neutralDirectory();
  return withCleanup(async () => {
    let timedOut = false;
    for (const candidate of interpreterCandidates(platform, options.override)) {
      const command = await resolver(candidate.command, platform, neutral.path, deadline);
      const remaining = Math.min(platform === 'win32' ? 3000 : 1000, deadline - now());
      if (remaining <= 0) break;
      if (!command || storeAlias(command)) continue;
      const executable = await new Promise<string | undefined>(resolve => {
        let output = '', settled = false;
        let child: ReturnType<typeof spawn>;
        try { child = spawnProcess(command, [...candidate.args, '-I', '-S', '-c', probe], { cwd: neutral.path, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }); }
        catch { resolve(undefined); return; }
        const finish = (value?: string) => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
        const timer = setTimeout(() => { timedOut = true; child.kill(); finish(); }, remaining);
        child.once('error', () => finish());
        child.stdout?.on('data', data => { output += String(data); if (output.length > 4096) { child.kill(); finish(); } });
        child.once('close', code => {
          const executable = output.replace(/\r?\n$/, '');
          finish(code === 0 && executable && (platform === 'win32' ? path.win32 : path).isAbsolute(executable) && !/[\r\n\u0000]/.test(executable) && !storeAlias(executable) ? executable : undefined);
        });
      });
      if (executable) {
        interpreters.set(key, { executable, spawnProcess, resolver });
        return executable;
      }
    }
    if (timedOut) throw new PythonStartingSlowlyError();
    throw new PythonNotFoundError();
  }, neutral.remove);
}
export async function acquireLock(helper: string, pathname: string, options: Options = {}): Promise<LockRelease> {
  const deadline = options.deadline ?? Date.now() + 5000;
  const spawnProcess = options.spawnProcess ?? spawn;
  const interpreter = await discoverInterpreter(deadline, { ...options,
    ...(options.override === undefined && process.env.SEKUNDANTEN_PYTHON !== undefined ? { override: process.env.SEKUNDANTEN_PYTHON } : {}) });
  const neutral = await neutralDirectory();
  let handedOver = false;
  return withCleanup(async () => {
    const release = await new Promise<LockRelease>((accept, reject) => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) { reject(new OwnWorkError('WRITER_UNAVAILABLE')); return; }
      let child: ChildProcessWithoutNullStreams;
      try {
        child = spawnProcess(interpreter, ['-I', '-S', nativePath(helper, options.platform), nativePath(pathname, options.platform), String(Math.max(0.01, (remaining - 50) / 1000))],
          { cwd: neutral.path, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      } catch {
        forgetInterpreter(interpreter, spawnProcess); reject(new OwnWorkError('WRITER_UNAVAILABLE')); return;
      }
      let received = '', ready = false;
      const timer = setTimeout(() => { child.kill(); reject(new OwnWorkError('WRITER_BUSY')); }, remaining);
      child.once('error', () => { clearTimeout(timer); forgetInterpreter(interpreter, spawnProcess); reject(new OwnWorkError('WRITER_UNAVAILABLE')); });
      child.once('close', code => { clearTimeout(timer); if (!ready) reject(code === 76 ? new DeliveryError('DRIVE_UNSUPPORTED', driveUnsupported.sv) : new OwnWorkError(code === 75 ? 'WRITER_BUSY' : 'WRITER_UNAVAILABLE')); });
      child.stdout.on('data', data => {
        received += String(data);
        if (received.length > 32) { child.kill(); return; }
        if (!ready && lockReady(received)) {
          ready = true; clearTimeout(timer);
          const setReferenced = (referenced: boolean) => {
            const method = referenced ? 'ref' : 'unref';
            child[method]();
            for (const stream of [child.stdin, child.stdout, child.stderr])
              (stream as typeof stream & { ref?(): void; unref?(): void })[method]?.();
          };
          // Idle ownership must not keep the parent alive; EOF releases the helper's lock.
          setReferenced(false);
          let releasing: Promise<void> | undefined, held = true;
          const release = (() => releasing ??= withCleanup(async () => {
            setReferenced(true);
            held = false;
            if (child.exitCode !== null || child.signalCode !== null) return;
            let closed = false, timer: ReturnType<typeof setTimeout> | undefined;
            const completed = new Promise<void>(done => child.once('close', () => { closed = true; done(); }));
            const bounded = async () => {
              try { await Promise.race([completed, new Promise<void>(done => { timer = setTimeout(done, 1000); })]); }
              finally { if (timer) clearTimeout(timer); }
            };
            child.stdin.end();
            await bounded();
            if (closed) return;
            // An unresponsive helper cannot keep a caller waiting, nor authorise another write.
            try { child.kill('SIGKILL'); } catch { /* Completion still needs its own bound. */ }
            await bounded();
            if (!closed) {
              child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy(); child.unref();
            }
            throw new OwnWorkError('WRITER_UNAVAILABLE', 'unknown');
          }, neutral.remove)) as LockRelease;
          release.verify = () => { if (!held || child.exitCode !== null || child.signalCode !== null) throw new OwnWorkError('WRITER_UNAVAILABLE', 'unknown'); };
          accept(release);
        }
      });
      child.stdin.on('error', () => undefined);
      child.stderr.resume();
    });
    handedOver = true; return release;
  }, async () => { if (!handedOver) await neutral.remove(); });
}
export type LockRelease = (() => Promise<void>) & { verify(): void | Promise<void> };
