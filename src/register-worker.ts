import { parentPort, workerData } from 'node:worker_threads';
import { randomUUID } from 'node:crypto';
import { lstat, opendir, realpath } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { hashBytes, ownWorkFrontmatter } from './own-work-document.js';
import { openRegular, sameIdentity, supportedIdentity, synchroniseDirectory, verifyRegular, type Identity } from './platform.js';
import { appendLog, changeLine, relativePath } from './workspace-logs.js';
import { publishGuardedFile } from './publication.js';
import { workspaceReadAdmitted } from './workspace-read.js';
import type { RegisterRequest, RegisterResult, RegisterReading, RegisterCache, RegisterCacheEntry } from './register-rebuild.js';

export const registerRowLimit = 5000;
export const registerHashLimit = 64 * 1024 * 1024;
const entryLimit = 20000;
const registerLocator = '_system/ps-register.json';
type Block = { id: string; origin: string; actor: string; operation: string; updated: string };
type Manifest = { id: string; files: { id: string; path: string }[]; left?: string[] };
type Row = { id: string; path: string; kind: string; revision: string; origin: string; actor: string;
  changed: { at: string; operation: string }; unit: string | null; manifest: string | null };
type Bytes = RegisterReading;
type Contract = { validBlock(value: unknown): { valid: boolean }; validManifest(value: unknown): { valid: boolean };
  validRegister(value: unknown, options: { manifests: Record<string, Manifest> }): { valid: boolean } };
class Limit extends Error {}
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

async function rebuild({ destination, paths, caller, readings }: RegisterRequest): Promise<RegisterResult> {
  const root = destination.path, written = new Set(paths);
  const contract = await import(new URL('../vendor/ps-metadata-001/metadata.mjs', import.meta.url).href) as Contract;
  const rootStat = supportedIdentity(await lstat(root, { bigint: true }));
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || await realpath(root) !== root || destination.identity && !sameIdentity(rootStat, destination.identity)) throw Error('Changed root');
  const guards = new Map<string, Identity>([[root, rootStat]]), cache = new Map<string, Bytes>();
  const updated: RegisterCache = new Map();
  let used = 0, entries = 0;
  type Child = { name: string; actualName: string; folder: boolean; regular: boolean; link: boolean };
  const listings = new Map<string, Child[]>();
  const children = async (directory: string) => {
    const retained = listings.get(directory); if (retained) return retained;
    const listed: Child[] = [], frequencies = new Map<string, number>();
    for await (const entry of await opendir(directory)) {
      if (++entries > entryLimit) throw new Limit();
      const name = entry.name.normalize('NFC'); frequencies.set(name, (frequencies.get(name) ?? 0) + 1);
      listed.push({ name, actualName: entry.name, folder: entry.isDirectory(), regular: entry.isFile(), link: entry.isSymbolicLink() });
    }
    const unique = listed.filter(entry => frequencies.get(entry.name) === 1); listings.set(directory, unique); return unique;
  };
  const verify = async () => {
    for (const [path, identity] of guards) {
      const stat = supportedIdentity(await lstat(path, { bigint: true }));
      if (!stat.isDirectory() || stat.isSymbolicLink() || !sameIdentity(stat, identity)) throw Error('Changed folder');
    }
  };
  const locate = async (locator: string) => {
    if (!relativePath.safeParse(locator).success || locator !== locator.normalize('NFC')) return undefined;
    let path = root;
    const parts = locator.split('/');
    for (const [index, part] of parts.entries()) {
      const child = (await children(path)).find(entry => entry.name === part);
      if (!child || child.link) return undefined;
      path = join(path, child.actualName);
      const stat = await lstat(path, { bigint: true }).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
      if (!stat || stat.isSymbolicLink()) return undefined;
      supportedIdentity(stat);
      const previous = guards.get(path);
      if (previous && !sameIdentity(previous, stat)) throw Error('Changed folder');
      if (index < parts.length - 1 || stat.isDirectory()) {
        if (!stat.isDirectory()) return undefined;
        guards.set(path, stat);
      }
    }
    return path;
  };
  const read = async (locator: string, parsed?: 'json' | 'ps'): Promise<Bytes | undefined> => {
    const retained = cache.get(locator); if (retained && (!parsed || retained.parsed === parsed)) return retained;
    const path = await locate(locator); if (!path) return undefined;
    const named = supportedIdentity(await lstat(path, { bigint: true }));
    if (!named.isFile() || named.nlink !== 1n) return undefined;
    if (named.size > BigInt(registerHashLimit - used)) throw new Limit();
    const previous = locator === registerLocator ? undefined : readings.get(path);
    const recorded = previous && BigInt(previous.recordedAt) * 1000000n;
    if (previous && sameIdentity(previous, named) && previous.size === named.size && previous.mtimeNs === named.mtimeNs && previous.ctimeNs === named.ctimeNs &&
        recorded! - named.mtimeNs > 2000000000n && recorded! - named.ctimeNs > 2000000000n && (!parsed || previous.reading.parsed === parsed)) {
      used += Number(named.size); cache.set(locator, previous.reading); updated.set(path, previous); return previous.reading;
    }
    const handle = await openRegular(path);
    try {
      const before = await handle.stat({ bigint: true }), chunks: Buffer[] = [];
      for (;;) {
        const chunk = Buffer.alloc(Math.min(65536, registerHashLimit - used + 1));
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
        if (!bytesRead) break;
        used += bytesRead; if (used > registerHashLimit) throw new Limit();
        chunks.push(chunk.subarray(0, bytesRead));
      }
      const after = await handle.stat({ bigint: true });
      await verifyRegular(path, handle);
      if (before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) throw Error('Changed file');
      const bytes = Buffer.concat(chunks), value: Bytes = { revision: hashBytes(bytes), modifiedAt: new Date(Number(after.mtimeNs / 1000000n)).toISOString(), ...(parsed ? { parsed } : {}) };
      if (parsed === 'json') {
        try { value.json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { /* Unreadable metadata stays absent. */ }
      }
      if (parsed === 'ps') {
        try {
          const front = ownWorkFrontmatter(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
          if (!front.yaml.errors.length && !front.yaml.warnings.length) {
            const block: unknown = front.yaml.toJS({ maxAliasCount: 0 });
            if (object(block) && object(block.ps)) value.ps = { ...block.ps, metadata: typeof block.ps.metadata === 'bigint' && block.ps.metadata <= BigInt(Number.MAX_SAFE_INTEGER)
              ? Number(block.ps.metadata) : block.ps.metadata };
          }
        } catch { /* Invalid native metadata supplies no register row. */ }
      }
      const entry: RegisterCacheEntry = { dev: named.dev, ino: named.ino, size: after.size, mtimeNs: after.mtimeNs, ctimeNs: after.ctimeNs, recordedAt: Date.now(), reading: value };
      // The derived register is replaced below; retaining its reading only clones a guaranteed miss into the next worker.
      if (locator !== registerLocator) updated.set(path, entry);
      cache.set(locator, value); return value;
    } finally { await handle.close(); }
  };
  const json = async (locator: string) => {
    return (await read(locator, 'json'))?.json;
  };
  const rows = new Map<string, Row>(), ids = new Map<string, string>(), seenPaths = new Set<string>();
  const manifests: Record<string, Manifest> = {}, courseRoutes = new Map<string, string>();
  const add = (row: Row) => {
    if (seenPaths.has(row.path)) throw Error('Duplicate path');
    seenPaths.add(row.path);
    const previous = ids.get(row.id);
    if (previous !== undefined) { rows.delete(previous); return; }
    if (rows.size >= registerRowLimit) throw new Limit();
    rows.set(row.path, row); ids.set(row.id, row.path);
  };
  const fromBlock = (ps: Block, path: string, kind: string, bytes: Bytes, unit: string | null): Row => ({
    id: ps.id, path, kind, revision: bytes.revision, origin: kind === 'own_work' || kind === 'import' ? 'unknown' : ps.origin, actor: ps.actor, changed: { at: ps.updated, operation: ps.operation }, unit, manifest: null,
  });
  const manifest = async (under: string, unit: string | null) => {
    const locator = (under ? under + '/' : '') + '_system/ps-manifest.json', value = await json(locator);
    if (!contract.validManifest(value).valid) return;
    const copy = value as Manifest, at = cache.get(locator)!.modifiedAt;
    manifests[copy.id] = copy;
    for (const file of copy.files) {
      const path = (under ? under + '/' : '') + file.path;
      if (copy.left?.includes(file.id) || !workspaceReadAdmitted(path)) continue;
      const bytes = await read(path); if (!bytes) continue;
      add({ id: file.id, path, kind: 'sekundanten-method', revision: bytes.revision, origin: 'source', actor: 'system', changed: { at, operation: copy.id }, unit, manifest: copy.id });
    }
  };
  const marker = await json('.sekundanten.json');
  if (!object(marker) || !object(marker.layout) || !Array.isArray(marker.layout.components)) throw Error('Missing layout');
  const component = (kind: string, fallback: string) => {
    const value = marker.layout as Record<string, unknown>;
    const found = (value.components as unknown[]).find(item => object(item) && item.kind === kind);
    return object(found) && typeof found.folder === 'string' ? found.folder : fallback;
  };
  const own = component('own', 'Eget material'), courses = component('courses', 'kurser');
  await manifest('', null);
  const sidecarBlock = async (path: string): Promise<Block | undefined> => {
    const value = await json(path);
    if (!object(value) || !contract.validBlock(value.ps).valid || !object(value.file) ||
        typeof value.file.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.file.sha256) || !Number.isSafeInteger(value.file.bytes) || Number(value.file.bytes) < 0) return undefined;
    return value.ps as Block;
  };
  const walk = async (under: string, unit: string | null, native: boolean): Promise<void> => {
    const directory = under ? await locate(under) : root; if (!directory) return;
    const names: { name: string; folder: boolean }[] = [];
    for (const entry of await children(directory)) {
      const path = (under ? under + '/' : '') + entry.name;
      if (entry.link || !workspaceReadAdmitted(path)) continue;
      if (entry.folder || entry.regular) names.push({ name: entry.name, folder: entry.folder });
    }
    for (const entry of names) {
      const path = (under ? under + '/' : '') + entry.name;
      if (entry.folder) {
        let selected = unit;
        if (under === courses) {
          const actual = await locate(path); if (!actual) throw Error('Changed course');
          courseRoutes.set(path, relative(root, actual).split('\\').join('/'));
          const recordPath = path + '/_system/kurs.json', record = await json(recordPath);
          if (object(record) && contract.validBlock(record.ps).valid) {
            const ps = record.ps as Block; selected = ps.id;
            add(fromBlock(ps, recordPath, 'course', cache.get(recordPath)!, selected));
          }
          await manifest(path, selected);
        }
        await walk(path, selected, native || path === own || under === courses);
      }
    }
    if (native) for (const entry of names) {
      const path = under + '/' + entry.name;
      if (entry.folder || !entry.name.endsWith('.md') || seenPaths.has(path)) continue;
      const bytes = await read(path, 'ps'); if (!bytes) continue;
      const ps = bytes.ps;
      if (contract.validBlock(ps).valid) add(fromBlock(ps as Block, path, 'own_work', bytes, unit));
    }
    for (const entry of names) {
      if (entry.folder || !entry.name.endsWith('.ps.json')) continue;
      const metadataPath = (under ? under + '/' : '') + entry.name;
      // A JSON import can itself look like metadata; its own adjacent sidecar identifies it as the material.
      if (await sidecarBlock(metadataPath + '.ps.json')) continue;
      const source = (under ? under + '/' : '') + entry.name.slice(0, -8);
      if (seenPaths.has(source) || !workspaceReadAdmitted(source)) continue;
      const ps = await sidecarBlock(metadataPath); if (!ps) continue;
      const bytes = await read(source); if (bytes) add(fromBlock(ps, source, 'import', bytes, unit));
    }
  };
  await walk('', null, false);
  let previous: Row[] = [];
  const retained = await json(registerLocator);
  if (contract.validRegister(retained, { manifests }).valid) previous = retained as Row[];
  const byId = new Map(previous.map(row => [row.id, row])), direct: Row[] = [], at = new Date().toISOString();
  const result = [...rows.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  for (const row of result) {
    const before = byId.get(row.id);
    if (!before || written.has(row.path)) continue;
    if (before.changed.operation === 'direct') { row.origin = 'unknown'; row.changed = before.changed; }
    else if (before.revision !== row.revision && before.changed.operation === row.changed.operation) {
      row.origin = 'unknown'; row.changed = { at, operation: 'direct' }; direct.push(row);
    }
  }
  if (!contract.validRegister(result, { manifests }).valid) throw Error('Invalid derived register');
  const system = await locate('_system'); if (!system) throw Error('Missing internal folder');
  await verify();
  let complete = true;
  for (const row of direct) {
    const under = [...courseRoutes].find(([course]) => row.path.startsWith(course + '/'))?.[1];
    const outcome = await appendLog({ ...destination, ...(under ? { under } : {}) }, 'events.jsonl', changeLine({
      eventRef: randomUUID(), kind: 'direct', operationId: null, ref: row.id, revision: row.revision, unitRef: row.unit,
      path: row.path, route: null, actor: row.actor as 'teacher' | 'learner' | 'system', origin: 'unknown', caller, at: row.changed.at,
    }), { sync: true, beforeWrite: verify });
    if (outcome !== 'recorded') complete = false;
  }
  if (!complete) return 'REGISTER_LOG_UNAVAILABLE';
  await verify();
  await publishGuardedFile(join(system, 'ps-register.json'), Buffer.from(JSON.stringify(result)), { replace: true, verify,
    synchronise: () => synchroniseDirectory(system) });
  readings.clear();
  for (const [path, entry] of updated) readings.set(path, entry);
  return 'complete';
}

const request = workerData as RegisterRequest;
try { parentPort?.postMessage({ result: await rebuild(request), readings: request.readings }); }
catch (error) { parentPort?.postMessage({ result: error instanceof Limit ? 'REGISTER_LIMIT' : 'REGISTER_UNAVAILABLE', readings: request.readings }); }
finally { parentPort?.close(); }
