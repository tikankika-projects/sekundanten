#!/usr/bin/env node
import type { BigIntStats } from 'node:fs';
import { readdir, rmdir, unlink } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { initConfig, type InitConfig, type InitReply } from './init-workspace.js';
import { canonicalWorkspaceDirectory } from './workspace.js';
import { pathHandleStat, sameIdentity } from './platform.js';
import { buildIdentity } from './build-identity.js';
import { inspectStudyFolder } from './older-study-folder.js';
import { addPracticeCourse } from './practice-course.js';

type Directory = { path: string; dev: bigint; ino: bigint };
interface SetupBasis {
  RESERVATION: string;
  initWorkspace(config: object): Promise<InitReply>;
  validRecord(record: unknown, config: object, complete: boolean): Record<string, unknown>;
  regular(path: string): Promise<Buffer>;
  stat(path: string): Promise<BigIntStats | null>;
  directory(path: string): Promise<Directory>;
  still(guards: Directory[]): Promise<void>;
  syncDirectory(path: string): Promise<void>;
  isOsNoise(name: string): boolean;
  noLinks(path: string): Promise<void>;
}

/** Prove the tree before removal; only two nested OS metadata names can be removed. */
async function clearInterruptedSetup(config: InitConfig, basis: SetupBasis): Promise<boolean> {
  let removing = false;
  try {
    const root = config.boxRoot!, reservationPath = join(root, basis.RESERVATION);
    const reservation = await basis.regular(reservationPath);
    const record = basis.validRecord(JSON.parse(reservation.toString('utf8')), config, false);
    const candidate = Object.fromEntries(['format', 'service', 'version', 'extension', 'mode', 'workspace', 'createdAt'].map(key => [key, record[key]]));
    if (!reservation.equals(Buffer.from(JSON.stringify(candidate) + '\n')) ||
        !(['service', 'version', 'extension', 'mode'] as const).every(key => record[key] === config[key]) ||
        typeof record.workspace !== 'string' || !/^workspace:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(record.workspace)) return false;
    const folders = new Set(config.layout.folders);
    const files = new Map<string, Buffer>([[basis.RESERVATION, reservation]]);
    for (const file of config.layout.files) files.set(file.path, await basis.regular(file.source));
    const guards: Directory[] = [await basis.directory(root)];
    const entries: { path: string; stat: BigIntStats; bytes?: Buffer; noise?: boolean }[] = [];
    async function inspect(folder: string, prefix = ''): Promise<void> {
      for (const name of await readdir(folder)) {
        const relative = prefix + name, path = join(root, relative), stat = await basis.stat(path);
        if (!stat || stat.isSymbolicLink()) throw new Error('Unproved entry');
        if (basis.isOsNoise(name)) {
          if (prefix && name !== '.DS_Store' && name !== 'Thumbs.db') throw new Error('Unproved nested noise');
          if (!stat.isFile() || stat.nlink !== 1n || !sameIdentity(stat, stat)) throw new Error('Unproved OS noise');
          await basis.noLinks(path);
          if (process.platform === 'win32' && (await pathHandleStat(path)).nlink !== 1n) throw new Error('Unproved OS noise handle');
          // Root noise can stay. Nested noise must leave before its declared folder is removed.
          if (prefix) entries.push({ path, stat, noise: true });
        } else if (folders.has(relative)) {
          guards.push(await basis.directory(path));
          await inspect(path, relative + '/');
          entries.push({ path, stat });
        } else {
          const bytes = files.get(relative);
          if (!bytes || !bytes.equals(await basis.regular(path))) throw new Error('Unproved file');
          entries.push({ path, stat, bytes });
        }
      }
    }
    await inspect(root);
    // Recheck all observations before the first deletion. Refused proofs leave the whole tree intact.
    await basis.still(guards);
    for (const entry of entries) {
      const current = await basis.stat(entry.path);
      if (!current || !sameIdentity(current, entry.stat) ||
          (entry.bytes && !entry.bytes.equals(await basis.regular(entry.path)))) return false;
    }
    if (await basis.stat(join(root, config.marker))) return false;
    // Children precede their folders. Keep the reservation until the proved layout has been removed.
    for (const entry of [...entries.filter(entry => entry.path !== reservationPath), ...entries.filter(entry => entry.path === reservationPath)]) {
      await basis.still(guards);
      const current = await basis.stat(entry.path);
      if (!current || !sameIdentity(current, entry.stat)) throw new Error('Changed recovery entry');
      if (entry.bytes && !entry.bytes.equals(await basis.regular(entry.path))) throw new Error('Changed recovery file');
      if (entry.noise && (!current.isFile() || current.nlink !== 1n)) throw new Error('Changed OS noise');
      // A slow concurrent set-up may have completed since the proof, including before reservation removal.
      if (await basis.stat(join(root, config.marker))) throw new Error('Concurrent completion marker');
      removing = true;
      if (entry.bytes || entry.noise) {
        await unlink(entry.path);
      } else {
        await rmdir(entry.path);
        guards.splice(guards.findIndex(guard => guard.path === entry.path), 1);
      }
      await basis.still(guards);
      await basis.syncDirectory(dirname(entry.path));
    }
    return true;
  } catch {
    if (removing) throw new Error('Box set-up recovery failed after removal began');
    return false;
  }
}

type Code = 'WORKSPACE_INITIALISED' | 'WORKSPACE_ALREADY_INITIALISED' | 'WORKSPACE_REFUSED' | 'SETUP_FAILED' | 'USAGE';
type Result = { ok: boolean; code: Code; exit_code: number };
// Launcher exit envelopes are separate from learner-facing service refusals.
const setupFailure = (code: Code, exit_code: number): Result => ({ ok: false, code, exit_code });

function workspaceArgument(args: string[]): string | undefined {
  let workspace: string | undefined, json = false;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--json' && !json) json = true;
    else if (args[index] === '--workspace' && workspace === undefined) {
      const value = args[++index];
      if (!value || value.startsWith('--')) return undefined;
      workspace = value;
    } else return undefined;
  }
  return workspace;
}

async function initialise(workspace: string): Promise<Result> {
  let boxRoot: string;
  try { boxRoot = await canonicalWorkspaceDirectory(workspace); }
  catch { return setupFailure('WORKSPACE_REFUSED', 2); }
  try {
    const packageRoot = fileURLToPath(new URL('..', import.meta.url));
    const { version } = await buildIdentity();
    const config = await initConfig(packageRoot, undefined, version, { mode: 'box', boxRoot });
    const basis = await import(pathToFileURL(join(packageRoot, 'vendor/init-basis/basis.mjs')).href) as SetupBasis;
    // Box provisioning is a launcher operation. Runtime MCP connections retain their read-only adapter.
    let reply = await basis.initWorkspace(config), recovered = false;
    if (reply.code === 'PARTIAL') {
      if (!await clearInterruptedSetup(config, basis)) return setupFailure('WORKSPACE_REFUSED', 2);
      recovered = true;
      reply = await basis.initWorkspace(config);
    }
    if (!reply.ok) return recovered || reply.effect === 'unknown' || reply.code === 'LAYOUT_INVALID'
      ? setupFailure('SETUP_FAILED', 3) : setupFailure('WORKSPACE_REFUSED', 2);
    // The basis has already checked the local marker, reservation and recorded folders read-only; only box provenance may be recovered or created here.
    const acceptedMode = reply.recordedMode === 'box' || reply.recordedMode === 'local' && reply.alreadyInitialised && !recovered &&
      await inspectStudyFolder(boxRoot, reply.workspace.ref ?? '', { readOnly: true }) !== 'older';
    if (reply.legacy || !acceptedMode) return recovered ? setupFailure('SETUP_FAILED', 3) : setupFailure('WORKSPACE_REFUSED', 2);
    await addPracticeCourse(packageRoot, config, reply);
    return { ok: true, code: reply.alreadyInitialised ? 'WORKSPACE_ALREADY_INITIALISED' : 'WORKSPACE_INITIALISED', exit_code: 0 };
  } catch { return setupFailure('SETUP_FAILED', 3); }
}

const workspace = workspaceArgument(process.argv.slice(2));
const result = workspace === undefined ? setupFailure('USAGE', 3) : await initialise(workspace);
// Every exit uses the same content-free envelope, including when --json is omitted.
process.stdout.write(JSON.stringify(result) + '\n');
process.exitCode = result.exit_code;
