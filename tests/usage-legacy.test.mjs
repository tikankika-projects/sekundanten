import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdir, readFile, readdir, writeFile, lstat, chmod, symlink, link, rm } from 'node:fs/promises';
import { join } from 'node:path';
import * as legacy from '../dist/usage-log.js';
import { fixture, temporaryDirectory, cleanupAfterTest, drainStdioStderr } from './helpers.mjs';
import { testTime } from './time.mjs';
import { fixtureCredential } from '../tools/fixture-credential.mjs';
import { acquireUsageLock } from '../dist/usage-lock.js';

const now = Date.parse('2026-12-02T12:34:56.789Z');
const row = at => ({ at: new Date(at).toISOString(), kind: 'connection.open', session: randomUUID(),
  route: 'client', client: 'unknown', serviceVersion: '0.0.0' });
const serialise = rows => rows.map(value => JSON.stringify(value) + '\n').join('');
async function seed(parent, time = now) {
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const child = join(parent, randomUUID()); await mkdir(child, { mode: 0o700 });
  const fresh = row(time - 29 * 86400_000), boundary = row(time - 30 * 86400_000), old = row(time - 31 * 86400_000);
  const files = [];
  for (const directory of [parent, child]) {
    const path = join(directory, `usage-${randomUUID()}.jsonl`);
    await writeFile(path, serialise([old, boundary, fresh]), { mode: 0o600 }); files.push(path);
  }
  const exported = join(parent, 'usage-export.jsonl');
  await writeFile(exported, serialise([old, boundary, fresh]), { mode: 0o600 });
  const family = join(parent, 'usage-log'); await mkdir(family, { mode: 0o700 });
  const sentinel = join(family, `usage-${randomUUID()}.jsonl`), bytes = 'Fabricated family bytes; do not parse or delete.\n';
  await writeFile(sentinel, bytes, { mode: 0o600 });
  const marker = join(parent, '.usage-maintenance.json');
  await writeFile(marker, 'Fabricated earlier bookkeeping', { mode: 0o600 });
  return { files, exported, sentinel, bytes, marker, fresh, boundary, old };
}

test('legacy module exposes no writer, session, export or reminder API', () => {
  assert.equal(legacy.UsageSession, undefined);
  for (const name of ['append', 'export', 'markReminder', 'reminderControl', 'reminderDue', 'canRecord', 'control'])
    assert.equal(legacy.UsageStore.prototype[name], undefined, name);
});

test('legacy expiry keeps its exact age boundary and never creates rows, exports, reminders or markers', async t => {
  const parent = await temporaryDirectory(t, 'sek-legacy-bounds-'), seeded = await seed(parent);
  await legacy.cleanUpLegacyUsage({ parent, directory: parent }, async () => {}, () => now);
  for (const path of [...seeded.files, seeded.exported])
    assert.deepEqual((await readFile(path, 'utf8')).trim().split('\n').map(JSON.parse), [seeded.boundary, seeded.fresh]);
  assert.equal(await readFile(seeded.sentinel, 'utf8'), seeded.bytes);
  assert.equal(await readFile(seeded.marker, 'utf8'), 'Fabricated earlier bookkeeping');
  const empty = join(parent, 'empty'); await mkdir(empty, { mode: 0o700 });
  await writeFile(join(empty, `usage-${randomUUID()}.jsonl`), serialise([row(now - 31 * 86400_000)]), { mode: 0o600 });
  await legacy.cleanUpLegacyUsage({ parent: empty, directory: empty }, async () => {}, () => now);
  assert.deepEqual(await readdir(empty), ['.usage.lock']);
});

for (const tool of ['usage_notice_acknowledge_sek', 'usage_logging_stop_sek'])
test(`legacy expiry retains recent rows naming retired ${tool}`, async t => {
  const parent = await temporaryDirectory(t, 'sek-legacy-retired-');
  const recent = { ...row(now - 29 * 86400_000), kind: 'call', tool, outcome: 'error',
    code: 'USAGE_CHOICE_EXPIRED', durationMs: 1, resultBytes: 100 };
  const boundary = { ...recent, at: new Date(now - 30 * 86400_000).toISOString() };
  const old = { ...recent, at: new Date(now - 31 * 86400_000).toISOString() };
  const unrelated = row(now);
  for (const name of [`usage-${randomUUID()}.jsonl`, 'usage-export.jsonl'])
    await writeFile(join(parent, name), serialise([old, boundary, recent, unrelated]), { mode: 0o600 });
  const expected = serialise([boundary, recent, unrelated]);
  const paths = (await readdir(parent)).map(name => join(parent, name));
  await legacy.cleanUpLegacyUsage({ parent, directory: parent }, async () => {}, () => now);
  for (const path of paths) assert.equal(await readFile(path, 'utf8'), expected);
});

for (const developer of [false, true]) for (const kind of ['supplied', 'default', 'box', 'box-refused', 'box-unprovisioned', 'windows-default'])
test(`real startup expires only old legacy rows (${kind}, developer=${developer})`, { timeout: testTime(30_000), skip: kind === 'windows-default' && process.platform !== 'win32' || kind === 'default' && process.platform === 'win32' }, async t => {
  const f = await fixture(); cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const outer = await temporaryDirectory(t, 'sek-legacy-start-'), state = join(outer, 'state');
  await mkdir(state, { mode: 0o700 });
  const local = join(outer, 'local'); await mkdir(local, { mode: 0o700 });
  const parent = kind === 'default' ? join(state, 'logs') : kind === 'windows-default' ? join(local, 'sekundanten', 'logs') : join(outer, 'logs');
  const time = Date.now(), seeded = await seed(parent, time);
  const args = ['dist/index.js', '--bundle', f.path, '--developer-mode', String(developer)];
  let credential = {};
  if (kind.startsWith('box')) {
    if (kind !== 'box-unprovisioned') await writeFile(join(state, 'usage-log-provision.json'), JSON.stringify({ format: 1, onePerson: true, logParent: parent }), { mode: 0o600 });
    if (kind === 'box-refused') await writeFile(join(state, 'usage-log-choice.json'), JSON.stringify({ format: 1, parent, status: 'refused' }), { mode: 0o600 });
    args.push('--mode', 'box', '--client-label', 'fabricated-box', '--log-dir', join(parent, randomUUID()));
    credential = await fixtureCredential(outer);
  } else if (kind === 'supplied') args.push('--log-dir', parent);
  const child = spawn(process.execPath, args, { stdio: ['pipe', 'ignore', 'pipe'],
    env: { ...process.env, ...credential, SEKUNDANTEN_STATE_DIR: state, LOCALAPPDATA: local } });
  const stderr = drainStdioStderr(child), errors = [];
  child.on('error', error => errors.push(error.message));
  child.stdin.on('error', () => {});
  const closed = new Promise(resolve => child.once('close', code => resolve(code)));
  cleanupAfterTest(t, async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  }, 'close');
  // EOF starts bounded shutdown; observe expiry before asking the child to stop.
  if (kind !== 'box-unprovisioned') {
    const deadline = performance.now() + testTime(10_000), expected = serialise([seeded.fresh]);
    while (true) {
      const complete = await Promise.all([...seeded.files, seeded.exported].map(async path => kind === 'box-refused'
        ? lstat(path).then(() => false, error => { if (error.code === 'ENOENT') return true; throw error; })
        : readFile(path, 'utf8').then(bytes => bytes === expected, error => { if (error.code === 'ENOENT') return false; throw error; })));
      if (complete.every(Boolean)) break;
      assert.equal(errors.length === 0 && child.exitCode === null && child.signalCode === null, true,
        `Startup ended before legacy clean-up: ${errors.join('; ')} ${stderr().text}`);
      assert.ok(performance.now() < deadline, 'Legacy startup clean-up did not settle before EOF');
      await delay(10);
    }
  }
  child.stdin.end();
  let timer;
  try {
    const code = await Promise.race([closed, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('Startup did not close after EOF')), testTime(10_000));
    })]);
    assert.equal(code, 0, stderr().text);
  } finally { clearTimeout(timer); }
  // The exact-boundary row is just over 30 days by the time the process starts.
  for (const path of [...seeded.files, seeded.exported]) {
    if (kind === 'box-refused') await assert.rejects(lstat(path), { code: 'ENOENT' });
    else {
      const values = (await readFile(path, 'utf8')).trim().split('\n').map(JSON.parse);
      assert.deepEqual(values, kind === 'box-unprovisioned' ? [seeded.old, seeded.boundary, seeded.fresh] : [seeded.fresh]);
      if (kind === 'box-unprovisioned') assert.ok(Date.parse(values[0].at) < time - 30 * 86400_000);
    }
  }
  assert.equal(await readFile(seeded.sentinel, 'utf8'), seeded.bytes);
  assert.equal(await readFile(seeded.marker, 'utf8'), 'Fabricated earlier bookkeeping');
  await assert.rejects(lstat(join(parent, '.usage-reminder.json')), { code: 'ENOENT' });
  assert.equal((await readdir(parent)).filter(name => /^usage-[a-f0-9-]{36}\.jsonl$/.test(name)).length, kind === 'box-refused' ? 0 : 1);
});

for (const status of ['confirmed', 'refused', 'missing', 'wrong-parent', 'invalid', 'oversized', 'public', 'hard-link', 'symbolic-link'])
test(`legacy box reads the stored choice without changing provision or choice (${status})`, { skip: status === 'public' && process.platform === 'win32' }, async t => {
  const root = await temporaryDirectory(t, 'sek-legacy-box-'), parent = join(root, 'logs'), state = join(root, 'state');
  await mkdir(state, { mode: 0o700 });
  const seeded = await seed(parent), provision = join(state, 'usage-log-provision.json'), choice = join(state, 'usage-log-choice.json');
  const provisionBytes = JSON.stringify({ format: 1, onePerson: true, logParent: parent });
  await writeFile(provision, provisionBytes, { mode: 0o600 });
  const unsafe = ['oversized', 'public', 'hard-link', 'symbolic-link'].includes(status);
  const choiceBytes = status === 'invalid' ? '{broken' : JSON.stringify({ format: 1, parent: status === 'wrong-parent' ? root : parent,
    status: status === 'refused' || unsafe ? 'refused' : 'confirmed' }) + (status === 'oversized' ? ' '.repeat(4097) : '');
  if (status === 'hard-link' || status === 'symbolic-link') {
    const target = join(root, 'earlier-choice'); await writeFile(target, choiceBytes, { mode: 0o600 });
    try { if (status === 'hard-link') await link(target, choice); else await symlink(target, choice); }
    catch (error) { if (process.platform !== 'win32' || error.code !== 'EPERM') throw error; t.skip('Windows file symlink privilege is unavailable'); return; }
  } else if (status !== 'missing') await writeFile(choice, choiceBytes, { mode: 0o600 });
  if (status === 'public') await chmod(choice, 0o644);
  await legacy.cleanUpLegacyUsage({ parent: root, directory: join(parent, randomUUID()), boxStateDirectory: state }, async () => {}, () => now);
  for (const path of [...seeded.files, seeded.exported]) {
    if (status === 'refused') await assert.rejects(lstat(path), { code: 'ENOENT' });
    else assert.deepEqual((await readFile(path, 'utf8')).trim().split('\n').map(JSON.parse), [seeded.boundary, seeded.fresh]);
  }
  assert.equal(await readFile(provision, 'utf8'), provisionBytes);
  if (status !== 'missing') assert.equal(await readFile(choice, 'utf8'), choiceBytes);
  else await assert.rejects(lstat(choice), { code: 'ENOENT' });
  assert.equal(await readFile(seeded.sentinel, 'utf8'), seeded.bytes);
});

for (const fault of ['absent', 'oversized', 'public', 'hard-link', 'symbolic-link', 'relative-parent', 'non-uuid-directory', 'wrong-directory', 'rejected-parent'])
test(`legacy box scans nothing for an invalid provision (${fault})`, { skip: fault === 'public' && process.platform === 'win32' }, async t => {
  const root = await temporaryDirectory(t, 'sek-legacy-invalid-'), parent = join(root, 'logs'), state = join(root, 'state');
  await mkdir(state, { mode: 0o700 }); const seeded = await seed(parent);
  const path = join(state, 'usage-log-provision.json'), target = join(root, 'target');
  const bytes = fault === 'oversized' ? ' '.repeat(4097) : JSON.stringify({ format: 1, onePerson: true, logParent: fault === 'relative-parent' ? 'logs' : parent });
  if (fault === 'hard-link' || fault === 'symbolic-link') {
    await writeFile(target, bytes, { mode: 0o600 });
    try { if (fault === 'hard-link') await link(target, path); else await symlink(target, path); }
    catch (error) { if (process.platform !== 'win32' || error.code !== 'EPERM') throw error; t.skip('Windows file symlink privilege is unavailable'); return; }
  } else if (fault !== 'absent') await writeFile(path, bytes, { mode: 0o600 });
  if (fault === 'public') await chmod(path, 0o644);
  const before = await Promise.all(seeded.files.map(path => readFile(path)));
  await legacy.cleanUpLegacyUsage({ parent, directory: fault === 'non-uuid-directory' ? join(parent, 'process') : fault === 'wrong-directory' ? join(root, randomUUID()) : join(parent, randomUUID()), boxStateDirectory: state },
    async () => { if (fault === 'rejected-parent') throw Error('Fabricated boundary refusal'); }, () => now);
  for (let i = 0; i < seeded.files.length; i++) assert.deepEqual(await readFile(seeded.files[i]), before[i]);
  await assert.rejects(lstat(join(parent, '.usage.lock')), { code: 'ENOENT' });
});

test('legacy scanning excludes the family child even if it is supplied as the old process directory', async t => {
  const parent = await temporaryDirectory(t, 'sek-legacy-family-'), seeded = await seed(parent);
  const store = new legacy.UsageStore(join(parent, 'usage-log'), parent, undefined, () => now);
  await store.maintain(); await store.remove(); await store.retire();
  assert.equal(await readFile(seeded.sentinel, 'utf8'), seeded.bytes);
});

for (const kind of ['hard-link', 'symbolic-link']) test(`legacy refused box removes pending rows and ${kind} segments without following them`, async t => {
  const root = await temporaryDirectory(t, 'sek-legacy-refused-links-'), parent = join(root, 'logs'), state = join(root, 'state');
  await mkdir(state, { mode: 0o700 }); await mkdir(parent, { mode: 0o700 });
  const directory = join(parent, randomUUID()); await mkdir(directory, { mode: 0o700 });
  const target = join(root, 'target'), bytes = 'Fabricated untouched target'; await writeFile(target, bytes, { mode: 0o600 });
  const segment = join(directory, `usage-${randomUUID()}.jsonl`);
  try { if (kind === 'hard-link') await link(target, segment); else await symlink(target, segment); }
  catch (error) { if (process.platform !== 'win32' || error.code !== 'EPERM') throw error; t.skip('Windows file symlink privilege is unavailable'); return; }
  const pending = join(directory, `.usage-pending-${randomUUID()}`);
  await writeFile(pending, 'Fabricated abandoned row', { mode: 0o600 });
  const provision = JSON.stringify({ format: 1, onePerson: true, logParent: parent });
  const choice = JSON.stringify({ format: 1, parent, status: 'refused' });
  await writeFile(join(state, 'usage-log-provision.json'), provision, { mode: 0o600 });
  await writeFile(join(state, 'usage-log-choice.json'), choice, { mode: 0o600 });
  await legacy.cleanUpLegacyUsage({ parent, directory, boxStateDirectory: state });
  assert.deepEqual(await readdir(directory), []);
  assert.equal(await readFile(target, 'utf8'), bytes);
  assert.equal(await readFile(join(state, 'usage-log-provision.json'), 'utf8'), provision);
  assert.equal(await readFile(join(state, 'usage-log-choice.json'), 'utf8'), choice);
});

test('legacy box refusal waits for the existing lock and retries removal on a later startup', async t => {
  const root = await temporaryDirectory(t, 'sek-legacy-refused-lock-'), parent = join(root, 'logs'), state = join(root, 'state');
  await mkdir(state, { mode: 0o700 }); const seeded = await seed(parent);
  await writeFile(join(state, 'usage-log-provision.json'), JSON.stringify({ format: 1, onePerson: true, logParent: parent }), { mode: 0o600 });
  const choice = JSON.stringify({ format: 1, parent, status: 'refused' });
  await writeFile(join(state, 'usage-log-choice.json'), choice, { mode: 0o600 });
  const options = { parent, directory: join(parent, randomUUID()), boxStateDirectory: state };
  const held = await acquireUsageLock(join(parent, '.usage.lock'));
  try {
    await legacy.cleanUpLegacyUsage(options, undefined, () => now);
    for (const path of [...seeded.files, seeded.exported]) assert.equal((await lstat(path)).isFile(), true);
  } finally { await held(); }
  await legacy.cleanUpLegacyUsage(options, undefined, () => now);
  for (const path of [...seeded.files, seeded.exported]) await assert.rejects(lstat(path), { code: 'ENOENT' });
  assert.equal(await readFile(join(state, 'usage-log-choice.json'), 'utf8'), choice);
  assert.equal(await readFile(seeded.sentinel, 'utf8'), seeded.bytes);
});
