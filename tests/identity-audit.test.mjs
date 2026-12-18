import { testTime } from './time.mjs';
import { requireNativePython } from './python-precondition.mjs';
import { settledAuditTest } from './audit-lifecycle.mjs';
import { fixtureTemporaryParent } from '../tools/fixture-directory.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cpSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { basename, join, resolve } from 'node:path';
import { test } from 'node:test';
import { seedOwnWork } from '../tools/seed-own-work.mjs';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { Workspace } from '../dist/workspace.js';
import { WorkspaceRead, workspaceReadRef } from '../dist/workspace-read.js';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { MaterialAdd } from '../dist/material-add.js';
import { regularBytes } from '../dist/library.js';
import { ContextInit } from '../dist/init-context.js';
import { CourseInit } from '../dist/init-course.js';
import { createServer } from '../dist/server.js';
import { pinSelectedSource } from '../dist/selected-source.js';
import { independentFile, synchroniseDirectory, supportedIdentity } from '../dist/platform.js';
import { acquireLock } from '../dist/python-lock.js';
import { registerOwnWorkTools } from '../dist/own-work-server.js';
import { registerNovaSurface } from '../dist/nova-surface.js';
import { driveUnsupported } from '../dist/person-texts.js';

const fs = createRequire(import.meta.url)('node:fs/promises');
const children = createRequire(import.meta.url)('node:child_process');
const zero = stat => new Proxy(stat, { get: (target, key) => key === 'ino' ? (typeof stat.ino === 'bigint' ? 0n : 0) : Reflect.get(target, key) });
const refusal = reply => {
  assert.equal(reply.ok, false, JSON.stringify(reply));
  assert.equal(reply.code, 'DRIVE_UNSUPPORTED', JSON.stringify(reply));
  assert.equal(reply.message, driveUnsupported.sv);
};
async function seed(host = process.platform) {
  const parent = await fs.realpath(await fs.mkdtemp(join(await fixtureTemporaryParent(), 'sek-identity-audit-'))), root = join(parent, 'study');
  try {
    const init = await WorkspaceInit.configure(process.cwd(), parent, 'fabricated', { stateDir: join(parent, 'state') });
    const made = await init.run({ location: root }, { askHost: async () => 'accept' });
    assert.equal(made.ok, true);
    // Keep this own-work matrix's small template when making hundreds of copies. Creation and hand deletion have their own coverage.
    await fs.rm(join(root, 'kurser', 'Övningskurs (påhittad)'), { recursive: true });
    const store = await OwnWorkStore.connectFolder(root, 'Eget material', made.workspace.ref);
    // Identity tests use a fabricated lock lease; real Python lock behaviour has its own regression below.
    for (const directory of ['journal', 'created']) await fs.mkdir(join(root, '_system/own-work', directory), { recursive: true });
    store.lock = async () => Object.assign(async () => {}, { verify() {} });
    const saved = await store.create({ operationId: randomUUID(), title: 'Fabricated', text: 'Fabricated text.\n' }, 'learner');
    const check = await platform(host, async () => {
      const workspace = await Workspace.configure(parent, init.config.layout, path => init.describe(path));
      await workspace.bind(root, made.workspace.ref);
      return workspace;
    });
    const reads = new WorkspaceRead('fabricated', async () => ({ path: root, ref: made.workspace.ref }));
    const options = { instance: 'fabricated', workspace: made.workspace.ref, under: workspaceReadRef('Eget material'), store: async () => store, reads };
    const imports = new MaterialAdd(options);
    const request = { operationId: randomUUID(), under: options.under, name: 'Imported.txt', mediaType: 'text/plain', content: Buffer.from('Fabricated import.\n').toString('base64') };
    assert.equal((await imports.add(request)).ok, true);
    const handlers = new Map(), server = { registerTool(name, definition, action) { handlers.set(name, action); } };
    const identity = { name: 'fabricated', version: 'fabricated', build: 'a'.repeat(64) };
    registerOwnWorkTools(server, identity, async () => store, 'learner', 'folder');
    registerNovaSurface(server, identity, 'fabricated', { init, check }, true, { store: async () => store, folder: 'Eget material' });
    // This audit directly invokes native handlers; only describe is observed on the explicit shell route.
    registerNovaSurface({ registerTool(name, definition, action) { if (name === 'describe_workspace_sek') handlers.set(name, action); } },
      identity, 'fabricated', { init, check }, true, undefined, undefined, undefined, { route: 'shell', connectionMode: 'local-stdio' });
    const commit = { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision, changes: { properties: { set: { title: 'Fabricated changed' } } } };
    assert.equal((await store.commit(commit, 'learner')).state, 'confirmed');
    const current = await store.read(saved.target, 'learner');
    return { parent, root, init, store, saved, options, imports, request, commit, current, handlers, phase: 'before',
      close: () => fs.rm(parent, { recursive: true, force: true }) };
  } catch (error) { await fs.rm(parent, { recursive: true, force: true }); throw error; }
}
let template;
async function fixture(host = process.platform, bindWorkspace = true) {
  template ??= await seed();
  const parent = await fs.realpath(await fs.mkdtemp(join(await fixtureTemporaryParent(), 'sek-identity-audit-')));
  try {
    // Cases patch process-wide APIs and run serially. Use Node's native recursive
    // copy here to avoid hundreds of asynchronous filesystem steps per fixture.
    cpSync(template.parent, parent, { recursive: true });
    const root = join(parent, 'study'), ref = template.options.workspace;
    const init = await WorkspaceInit.configure(process.cwd(), parent, 'fabricated', { stateDir: join(parent, 'state') });
    const store = await OwnWorkStore.connectFolder(root, 'Eget material', ref);
    store.lock = async () => Object.assign(async () => {}, { verify() {} });
    const check = await platform(host, async () => {
      const workspace = await Workspace.configure(parent, init.config.layout, path => init.describe(path));
      if (bindWorkspace) await workspace.bind(root, ref);
      return workspace;
    });
    const reads = new WorkspaceRead('fabricated', async () => ({ path: root, ref }));
    const options = { instance: 'fabricated', workspace: ref, under: workspaceReadRef('Eget material'), store: async () => store, reads };
    const handlers = new Map(), server = { registerTool(name, definition, action) { handlers.set(name, action); } };
    const identity = { name: 'fabricated', version: 'fabricated', build: 'a'.repeat(64) };
    registerOwnWorkTools(server, identity, async () => store, 'learner', 'folder');
    registerNovaSurface(server, identity, 'fabricated', { init, check }, true, { store: async () => store, folder: 'Eget material' });
    // This audit directly invokes native handlers; only describe is observed on the explicit shell route.
    registerNovaSurface({ registerTool(name, definition, action) { if (name === 'describe_workspace_sek') handlers.set(name, action); } },
      identity, 'fabricated', { init, check }, true, undefined, undefined, undefined, { route: 'shell', connectionMode: 'local-stdio' });
    return { parent, root, init, store, check, options, handlers, imports: new MaterialAdd(options), phase: 'before',
      ...structuredClone({ saved: template.saved, request: template.request, commit: template.commit, current: template.current }),
      close: () => fs.rm(parent, { recursive: true, force: true }) };
  } catch (error) { await fs.rm(parent, { recursive: true, force: true }); throw error; }
}
async function platform(value, action) {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...descriptor, value });
  try { return await action(); } finally { Object.defineProperty(process, 'platform', descriptor); }
}
// Probe the actual call sites, including the second held/named checks on the same source line.
// A site is keyed by caller, kind and publication phase, never by a fixture's absolute path.
async function probe(f, inject, action) {
  const inspect = fs.lstat, opener = fs.open, rows = new Map();
  const observe = (stat, name, kind) => {
    const stack = new Error().stack;
    const frame = stack.split('\n').find(line => /\/(?:dist|vendor)\//.test(line));
    const logOnly = stack.includes('/dist/workspace-logs.js:');
    const hintOnly = stack.includes('/dist/older-study-folder.js:');
    if (!frame || frame.includes('/vendor/')) return stat;
    const [, file, line, column] = /\/dist\/([^/]+\.js):(\d+):(\d+)/.exec(frame);
    const role = String(name).startsWith(f.root) ? String(name).slice(f.root.length).replace(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/g, '<id>').replace(/\.pending-[^/]+/g, '.pending')
      : String(name) === f.parent ? '<parent>' : String(name).startsWith(f.parent) ? '<state>/' + basename(String(name)) : '<ancestor>';
    const key = `${file}:${line}:${column} ${kind} ${f.phase}${logOnly ? ' log' : ''}${hintOnly ? ' hint' : ''}`;
    rows.set(key, { file, line: Number(line), key, role, logOnly, hintOnly });
    if (inject === key) { rows.get(key).hit = true; return zero(stat); }
    return stat;
  };
  fs.lstat = async (name, ...args) => observe(await inspect(name, ...args), name, 'lstat');
  fs.open = async (name, ...args) => {
    const handle = await opener(name, ...args), stat = handle.stat.bind(handle);
    handle.stat = async (...options) => observe(await stat(...options), name, 'fstat');
    return handle;
  };
  syncBuiltinESMExports();
  try { return { reply: await action(), rows }; }
  finally { fs.lstat = inspect; fs.open = opener; syncBuiltinESMExports(); }
}
const call = async (f, tool, args = {}) => (await f.handlers.get(tool)(args)).structuredContent;
const scenarios = [
  ...['workspace_tree_sek', 'file_read_sek', 'workspace_file_sek', 'describe_workspace_sek', 'own_work_describe', 'own_work_list', 'own_work_read', 'own_work_operation_read', 'own_work_operation_recover']
    .map(tool => ({ name: tool, bindWorkspace: !tool.startsWith('own_work_'), run: f => call(f, tool, tool.includes('file') ? { ref: workspaceReadRef('Eget material/Fabricated.md') }
      : tool === 'own_work_list' ? { workspaceId: f.saved.target.workspaceId }
      : tool.startsWith('own_work_') ? { target: f.saved.target, operationId: f.commit.operationId } : {}) })),
  { name: 'own_work_result_read', prepare: async f => {
    const parent = join(f.parent, 'sek-native-audit'); await fs.mkdir(parent);
    f.synthetic = await seedOwnWork(parent);
  }, run: async f => {
    const handlers = new Map();
    registerOwnWorkTools({ registerTool(name, definition, action) { handlers.set(name, action); } },
      { name: 'fabricated', version: 'fabricated', build: 'a'.repeat(64) },
      () => OwnWorkStore.connect(f.synthetic.root), 'learner', 'synthetic');
    return (await handlers.get('own_work_result_read')({ target: { serviceId: 'sekundanten', workspaceId: f.synthetic.workspaceId, objectId: f.synthetic.resultId } })).structuredContent;
  } },
  { name: 'own_work_create', run: f => call(f, 'own_work_create', { operationId: randomUUID(), title: 'Fabricated new', text: 'Fabricated new.\n' }) },
  { name: 'own_work_commit', run: async f => {
    return call(f, 'own_work_commit', { ...f.commit, operationId: randomUUID(), expectedRevision: f.current.revision, changes: { properties: { set: { title: 'Fabricated next' } } } });
  } },
  { name: 'operation_lookup_sek', bindWorkspace: true, run: f => call(f, 'operation_lookup_sek', { operationId: f.request.operationId }) },
  { name: 'material_add_sek replay', bindWorkspace: true, run: f => call(f, 'material_add_sek', f.request) },
  { name: 'material_add_sek new', run: f => {
    f.options.fault = phase => { f.phase = phase; };
    return f.imports.add({ ...f.request, operationId: randomUUID(), name: 'New.txt' });
  } },
  { name: 'own_work_describe resource reader', run: async f => {
    f.store.describe = async () => { await regularBytes(join(f.root, 'Eget material/Fabricated.md')); return {}; };
    return call(f, 'own_work_describe');
  } },
  { name: 'own_work_describe directory lease', run: async f => {
    f.store.describe = async () => { await synchroniseDirectory(f.root, 'win32'); return {}; };
    return call(f, 'own_work_describe');
  } },
  ...['temporary', 'reread'].map(kind => ({ name: `own_work_describe publication ${kind}`, run: async f => {
    const path = join(f.root, 'Fabricated.txt'), temporary = join(f.root, `.pending-${randomUUID()}-${Buffer.from('Fabricated.txt').toString('base64url')}`);
    await fs.writeFile(path, 'Fabricated.'); await fs.link(path, temporary);
    const stat = await fs.lstat(path, { bigint: true });
    if (kind === 'reread') await fs.unlink(temporary);
    f.store.describe = async () => { assert.equal(await independentFile(path, stat, fs.lstat, 'win32'), true); return {}; };
    return call(f, 'own_work_describe');
  } })),
  { name: 'sekundanten_start', bindWorkspace: true, run: async f => {
    const server = createServer({ experimental: false, releaseIdentity: 'a'.repeat(64), surfaces: {
      instructions: 'Fabricated identity audit.', discoverDescription: 'Discover fabricated methods.',
      prepareDescription: 'Prepare fabricated methods.',
    },
      discover: () => ({ release: 'fabricated', available: [] }) },
      { append: async () => 'recorded', describe: () => ({ location: 'technical diagnostics' }) },
      { name: 'fabricated', version: 'fabricated', build: 'a'.repeat(64) },
      { workspace: { init: f.init, check: f.check, refresh: f.refresh } });
    try { return (await server._registeredTools.sekundanten_start.handler({})).structuredContent; }
    finally { await server.close(); }
  } },
  { name: 'content_read', run: async f => {
    const path = join(f.root, 'Eget material/Fabricated.md');
    // Pin before the read fault, as a launch would; the selected reader performs a fresh bounded read.
    const source = { read: async () => (await pinSelectedSource(path, 'Fabricated origin')).read() };
    const server = createServer({ experimentProfile: 'making-content-intelligible', experimental: false,
      releaseIdentity: 'a'.repeat(64), surfaces: {
        instructions: 'Fabricated identity audit.', discoverDescription: 'Discover fabricated methods.',
        prepareDescription: 'Prepare fabricated methods.',
      }, discover: () => ({ texts: [] }) },
      { append: async () => 'recorded', describe: () => ({ location: 'technical diagnostics' }) },
      { name: 'fabricated', version: 'fabricated', build: 'a'.repeat(64) },
      { profile: 'making-content-intelligible', selectedSource: source });
    try { return (await server._registeredTools.content_read.handler({})).structuredContent; }
    finally { await server.close(); }
  } },
  { name: 'init_workspace_sek', run: f => f.init.run({ location: f.root }) },
  { name: 'init_workspace_sek remembered root', run: async f => {
    delete f.init.config.allowedRoot;
    await fs.writeFile(join(f.init.config.stateDir, 'allowed-root'), f.parent);
    return f.init.run({ location: f.root });
  } },
  { name: 'own_work_describe connection', run: async f => {
    const actions = new Map();
    registerOwnWorkTools({ registerTool(name, definition, action) { actions.set(name, action); } },
      { name: 'fabricated', version: 'fabricated', build: 'a'.repeat(64) },
      () => OwnWorkStore.connectFolder(f.root, 'Eget material', f.options.workspace), 'learner', 'folder');
    return (await actions.get('own_work_describe')({})).structuredContent;
  } },
];
// These observations do not read, cache or compare dev/ino: presence, type and quota only.
const metadataOnly = /(?:store\.safePath\('\.journal'\)|const exists = await lstat|await lstat\(directory\).*isDirectory|for \(const file of files\)|used \+=|const stat = await lstat\(await this.safePath|stat = await lstat\(path\);|await lstat\(path\)\.catch)/;
const sourceLines = new Map();
async function decidesIdentity(row) {
  // A bounded history hint returns unknown on failure; it is not identity admission.
  if (row.hintOnly) return false;
  if (!['platform.js', 'workspace-read.js', 'workspace.js', 'own-work-store.js', 'material-add.js', 'init-workspace.js', 'catalogue.js', 'library.js', 'publication.js', 'publication-pair.js', 'publication-probe.js'].includes(row.file)) return false;
  if (!sourceLines.has(row.file)) sourceLines.set(row.file, (await fs.readFile(resolve('dist', row.file), 'utf8')).split('\n'));
  const lines = sourceLines.get(row.file);
  const line = lines[row.line - 1];
  if (lines.slice(row.line - 1, row.line + 3).join('\n').includes('supportedIdentity')) return true;
  return !metadataOnly.test(line);
}


async function pythonSites(t) {
  const helper = resolve('dist/own-work-lock.py');
  const lines = (await fs.readFile(helper, 'utf8')).split('\n');
  for (const [index, source] of lines.entries()) {
    if (!/supported_identity\(os\.(?:lstat|fstat)/.test(source)) continue;
    const windows = index > lines.findIndex(line => line.includes('sys.exit(0)'));
    await settledAuditTest(t, `Python lock identity site ${index + 1}`, {
      skip: process.platform === 'win32' && !windows ? 'This identity site belongs to the POSIX flock branch; Windows exercises the byte-lock identity sites below.' : false,
    }, async t => {
      if (!await requireNativePython(t)) return;
      const parent = await fs.realpath(await fs.mkdtemp(join(await fixtureTemporaryParent(), 'sek-identity-python-'))), lock = join(parent, 'workspace.lock');
      await fs.writeFile(lock, '');
      const spawn = children.spawn;
      const script = `import os, runpy, sys, types
helper, path, selected, windows = sys.argv[1:]
class Entry:
    def __init__(self, entry): self.entry = entry
    def __getattr__(self, key): return 0 if key == 'st_ino' else getattr(self.entry, key)
def patch(original):
    def inspect(*args, **kwargs):
        entry = original(*args, **kwargs)
        return Entry(entry) if sys._getframe(1).f_lineno == int(selected) else entry
    return inspect
os.lstat, os.fstat = patch(os.lstat), patch(os.fstat)
if windows == 'true':
    os.name = 'nt'
    sys.modules['msvcrt'] = types.SimpleNamespace(LK_NBLCK=1, LK_UNLCK=2, locking=lambda *args: None)
sys.argv = [helper, path, '1']
runpy.run_path(helper, run_name='__main__')
`;
      children.spawn = (command, args, options) => args.some(arg => String(arg).endsWith('own-work-lock.py'))
        ? spawn(command, ['-I', '-S', '-c', script, helper, lock, String(index + 1), String(windows)], options)
        : spawn(command, args, options);
      syncBuiltinESMExports();
      try {
        const actions = new Map();
        registerOwnWorkTools({ registerTool(name, definition, action) { actions.set(name, action); } },
          { name: 'fabricated', version: 'fabricated', build: 'a'.repeat(64) }, async () => ({
            create: async () => { const release = await acquireLock(helper, lock); await release(); return { state: 'confirmed' }; },
          }), 'learner', 'folder');
        refusal((await actions.get('own_work_create')({ operationId: randomUUID(), title: 'Fabricated', text: 'Fabricated.' })).structuredContent);
      } finally { children.spawn = spawn; syncBuiltinESMExports(); await fs.rm(parent, { recursive: true, force: true }); }
    });
  }
}


async function conversionSites(t) {
  const fail = () => supportedIdentity({ dev: 1, ino: 0 });
  const rows = [
    { name: 'sekundanten_start refresh', run: async f => {
      f.refresh = fail;
      return scenarios.find(row => row.name === 'sekundanten_start').run(f);
    } },
    ...['returned', 'thrown'].map(mode => ({ name: `init_context_sek ${mode}`, run: async f => {
      const context = await ContextInit.configure(process.cwd(), f.init.config, 'fabricated');
      context.runner = { initContext: async () => mode === 'thrown' ? fail() : { ok: false, code: 'DRIVE_UNSUPPORTED', message: 'Fabricated stale wording', effect: 'unknown' } };
      const reply = await context.run(f.root, { workspaceRef: f.options.workspace, operationId: randomUUID() });
      assert.equal(reply.effect, 'unknown'); return reply;
    } })),
    ...['template', 'existing', 'writing'].map(phase => ({ name: `init_course ${phase}`, run: async f => {
      const course = await CourseInit.configure(process.cwd(), f.init.config);
      const original = course.basis;
      if (phase === 'existing') await fs.mkdir(join(f.root, 'kurser/Fabricated'));
      let still = 0;
      course.basis = { ...original,
        ...(phase === 'template' ? { regular: fail } : phase === 'existing' ? { readRecord: async path => path.includes(join('kurser', 'Fabricated')) ? fail() : original.readRecord(path) }
          : { still: async guards => ++still === 2 ? fail() : original.still(guards) }),
      };
      const reply = await course.run(f.root, { workspaceRef: f.options.workspace, operationId: randomUUID(), name: 'Fabricated' }, async () => 'accept');
      assert.equal(reply.effect, phase === 'writing' ? 'unknown' : 'none'); return reply;
    } })),
  ];
  for (const row of rows) await settledAuditTest(t, row.name, {}, async () => {
    const f = await fixture();
    try { refusal(await row.run(f)); } finally { await f.close(); }
  });
}

// The matrix makes hundreds of independent fixture copies and identity injections on NTFS.
test('identity sites retain family refusals while log-only identity failures stay silent', { timeout: testTime(process.platform === 'win32' ? 1_200_000 : 840_000) }, async t => {
  try {
    await pythonSites(t);
    await conversionSites(t);
    for (const host of [process.platform, ...(process.platform === 'win32' ? [] : ['win32'])]) {
      for (const scenario of scenarios) {
        t.signal.throwIfAborted();
        // Bind workspace consumers before probing; store-only cases use their own store directly.
        const baseline = await fixture(host, scenario.bindWorkspace === true);
        let rows;
        try {
          await scenario.prepare?.(baseline);
          const observed = await platform(host, () => probe(baseline, undefined, () => scenario.run(baseline)));
          assert.notEqual(observed.reply.ok, false, `${host} ${scenario.name}: ${JSON.stringify(observed.reply)}`);
          rows = [...observed.rows.values()];
        } finally { await baseline.close(); }
        for (const row of rows) {
          if (!await decidesIdentity(row)) continue;
          await settledAuditTest(t, `${host} ${scenario.name} ${row.key}`, {}, async () => {
            const f = await fixture(host, scenario.bindWorkspace === true);
            try {
              await scenario.prepare?.(f);
              const eventPath = join(f.root, '_system/logs/events.jsonl');
              const beforeLog = row.logOnly ? await fs.readFile(eventPath) : undefined;
              const result = await platform(host, () => probe(f, row.key, () => scenario.run(f)));
              assert.equal(result.rows.get(row.key)?.hit, true, 'The audited site must be reached');
              if (row.logOnly) {
                assert.equal(result.reply.ok, true, 'A log-only identity refusal must preserve the completed save');
                assert.deepEqual(await fs.readFile(eventPath), beforeLog, 'The refused log line writes nothing');
                return;
              }
              refusal(result.reply);
              if (['prepared', 'published'].includes(f.phase)) assert.equal(result.reply.effect, 'unknown');
            } finally { await f.close(); }
          });
        }
      }
    }
  } finally { await template?.close(); template = undefined; }
});
