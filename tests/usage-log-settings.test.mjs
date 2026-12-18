import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, posix, win32 } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { usageLogSettings, boxUsageLogSettings } from '../dist/usage-log-settings.js';
import { clients, codes, documentKinds, documentWritingTools, UsageStore } from '../dist/usage-log.js';
import { loggedTools } from '../dist/workspace-logs.js';
import { checkUsageSettings, createUsageRows, familyTexts, resolveUsageFolders } from '../dist/vendor/usage-log/src/usage-log.js';
import { temporaryDirectory } from './helpers.mjs';

const version = '0.0.0-fabricated+settings';
const settings = (overrides = {}) => usageLogSettings({
  version, stateDirectory: '/fabricated/state', developerMode: undefined, mode: 'local', ...overrides,
});

for (const serviceMode of ['ordinary', 'developer']) test(`adopted box settings use only the supplied ${serviceMode} mode`, () => {
  const check = async () => {}, permission = async () => 'confirmed';
  const value = boxUsageLogSettings({ version, stateDirectory: '/fabricated/state', logDirectory: '/fabricated/usage', serviceMode, check, permission });
  assert.equal(value.enabled, serviceMode === 'developer'); assert.equal(value.box, true); assert.equal(value.explicit, true);
  assert.equal(value.check, check); assert.equal(value.permission, permission);
  assert.deepEqual(value.texts, familyTexts('Sekundanten'));
  for (const tool of ['ai_request_add_sek', 'ai_request_add_workspace_sek', 'memo_add_sek', 'ai_request_done_sek', 'ai_request_drop_sek']) {
    const row = createUsageRows({ ...value, now: () => Date.parse('2026-01-02T03:04:56.789Z') }, 'shell', 'unknown')
      .call({ tool, outcome: 'error', code: 'INVALID_INPUT', durationMs: 1, resultBytes: 1 });
    assert.equal(row.at, '2026-01-02T03:04:00.000Z', `Refused ${tool} has no edit facts but still rounds`);
  }
});

for (const mode of ['local', 'box']) for (const developerMode of [undefined, 'false', 'true']) {
  test(`family settings accept ${mode} with developer mode ${developerMode ?? 'absent'}`, () => {
    const value = settings({ mode, developerMode });
    const checked = checkUsageSettings(value);
    assert.equal(checked.enabled, mode === 'local' && developerMode === 'true');
    assert.equal(checked.explicit, developerMode !== undefined);
    assert.equal(checked.capacityBytes, 2 * 1024 * 1024);
    assert.equal(checked.lockWaitMs, 5000);
  });
}

test('settings retain the service vocabularies and family wording with a bounded capacity and an optional location check', () => {
  const value = settings();
  assert.deepEqual(value, {
    serviceName: 'Sekundanten', serviceVersion: version, toolSuffix: 'sek', usageFolderName: 'sekundanten',
    tools: loggedTools.filter(tool => !['usage_log_choice_sek', 'usage_log_status_sek', 'usage_export_sek', 'usage_notice_acknowledge_sek', 'usage_logging_stop_sek', 'unknown_tool'].includes(tool)),
    writingTools: documentWritingTools, documentKinds, clients, outcomes: ['ok', 'error'], codes: [...codes],
    fallbackCode: 'INTERNAL_ERROR', stateDirectory: '/fabricated/state', sharing: 'per-process', capacityBytes: 2 * 1024 * 1024,
    texts: familyTexts('Sekundanten'), enabled: false, explicit: false,
  });
  for (const tool of ['usage_log_choice_sek', 'usage_export_sek', 'usage_log_status_sek', 'usage_notice_acknowledge_sek', 'usage_logging_stop_sek', 'unknown_tool'])
    assert.ok(!value.tools.includes(tool), tool);
  const check = async () => {};
  assert.equal(settings({ check }).check, check);
  assert.equal(Object.hasOwn(value, 'logDirectory'), false);
  assert.equal(settings({ logDirectory: '/fabricated/diagnostics' }).logDirectory, '/fabricated/diagnostics');
});

test('the adapter imports without build.json or workspace initialisation', async () => {
  // The import guard also catches indirect imports through a reused vocabulary.
  const source = `
    import { registerHooks } from 'node:module';
    registerHooks({ resolve(specifier, context, next) {
      if (/init-workspace|ps-metadata/.test(specifier)) throw Error('Unexpected workspace import');
      return next(specifier, context);
    }});
    await import(${JSON.stringify(new URL('../dist/usage-log-settings.js', import.meta.url).href)});
  `;
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e', source]);
});

function outside(paths, parent, child) {
  const relative = paths.relative(parent, child);
  assert.ok(relative === '..' || relative.startsWith(`..${paths.sep}`) || paths.isAbsolute(relative), child);
}

for (const platform of ['darwin', 'linux', 'win32']) {
  test(`family folders are separate from legacy process folders and metadata (${platform} policy)`, () => {
    const paths = platform === 'win32' ? win32 : posix;
    const stateDirectory = platform === 'win32' ? 'C:\\Users\\Fabricated\\.local\\state\\sekundanten' : '/fabricated/state';
    // Test-only platform injection exercises path policy, not native platform I/O.
    const folders = resolveUsageFolders({ ...settings({ stateDirectory }),
      testHooks: { platform, localAppData: 'C:\\Users\\Fabricated\\AppData\\Local' } });
    const legacyParent = platform === 'win32'
      ? 'C:\\Users\\Fabricated\\AppData\\Local\\sekundanten\\logs' : paths.join(stateDirectory, 'logs');
    const expected = platform === 'win32'
      ? 'C:\\Users\\Fabricated\\AppData\\Local\\sekundanten\\usage-log' : paths.join(stateDirectory, 'logs', 'usage-log');
    assert.equal(folders.parent, expected);
    assert.equal(paths.dirname(folders.directory), expected);
    assert.match(paths.basename(folders.directory), /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/);
    for (const legacyRoot of new Set([legacyParent, paths.join(stateDirectory, 'logs')])) {
      const oldProcess = paths.join(legacyRoot, randomUUID());
      outside(paths, oldProcess, folders.parent);
      outside(paths, oldProcess, folders.directory);
      for (const name of ['.usage.lock', '.usage-reminder.json', '.usage-maintenance.json', 'usage-export.jsonl'])
        outside(paths, folders.parent, paths.join(legacyRoot, name));
    }
  });
}

test('Linux default parent fits a home of 32 UTF-8 bytes but exceeds the limit at 33', () => {
  const linuxParentLimit = 67;
  for (const [homeBytes, parentBytes] of [[32, 67], [33, 68]]) {
    const home = '/' + 'x'.repeat(homeBytes - 1);
    assert.equal(Buffer.byteLength(home), homeBytes);
    const stateDirectory = posix.join(home, '.config', 'sekundanten');
    const folders = resolveUsageFolders({ ...settings({ stateDirectory }), testHooks: { platform: 'linux' } });
    assert.equal(Buffer.byteLength(stateDirectory), homeBytes + 20);
    assert.equal(Buffer.byteLength(folders.parent), parentBytes);
    assert.equal(parentBytes <= linuxParentLimit, homeBytes === 32);
  }
  // The limit counts bytes, so a shorter character count can still be overlong.
  const home = '/' + 'é'.repeat(16);
  assert.equal(Buffer.byteLength(home), 33);
  assert.equal(Buffer.byteLength(resolveUsageFolders({ ...settings({
    stateDirectory: posix.join(home, '.config', 'sekundanten'),
  }), testHooks: { platform: 'linux' } }).parent), 68);
});

test('a supplied log folder nests the family parent while legacy scan, expiry and retirement preserve it', async t => {
  const root = await temporaryDirectory(t, 'sek-usage-coexist-');
  const logDirectory = join(root, 'diagnostics');
  await mkdir(logDirectory, { mode: 0o700 });
  const folders = resolveUsageFolders(settings({ stateDirectory: join(root, 'state'), logDirectory }));
  assert.equal(folders.parent, join(logDirectory, 'usage-log'));
  await mkdir(folders.directory, { recursive: true, mode: 0o700 });
  const sentinel = join(folders.directory, `usage-${randomUUID()}.jsonl`);
  const bytes = 'Fabricated family-owned bytes; legacy code must not inspect them.\n';
  await writeFile(sentinel, bytes, { mode: 0o600 });
  const now = Date.parse('2026-11-20T12:34:56.789Z');
  const row = { at: new Date(now).toISOString(), kind: 'connection.open', session: randomUUID(),
    route: 'client', client: 'unknown', serviceVersion: '0.0.0' };
  const oldSegment = join(logDirectory, `usage-${randomUUID()}.jsonl`);
  await writeFile(oldSegment, JSON.stringify({ ...row, at: '2020-01-01T00:00:00.000Z' }) + '\n', { mode: 0o600 });
  const legacy = new UsageStore(logDirectory, logDirectory, async () => {}, () => now);
  await legacy.maintain();
  assert.ok(!(await readdir(logDirectory)).includes(oldSegment.slice(logDirectory.length + 1)));
  await writeFile(oldSegment, JSON.stringify(row) + '\n', { mode: 0o600 });
  await legacy.remove();
  assert.equal(await readFile(sentinel, 'utf8'), bytes);
  await writeFile(oldSegment, JSON.stringify(row) + '\n', { mode: 0o600 });
  await legacy.retire();
  assert.equal(await readFile(sentinel, 'utf8'), bytes);
  assert.deepEqual(await readdir(folders.directory), [sentinel.slice(folders.directory.length + 1)]);
});
