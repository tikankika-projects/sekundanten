import { cleanupAfterTest } from './helpers.mjs';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { test } from 'node:test';
import { stateDirectory, validateStateDirectory, WorkspaceInit } from '../dist/init-workspace.js';
import { stateDirectoryAppData, stateDirectorySettingsInvalid } from '../dist/person-texts.js';
import { temporaryDirectory } from './helpers.mjs';

const environment = { USERPROFILE: 'C:\\Fabricated' };
const refusal = (code, texts) => error => {
  assert.equal(error.code, code);
  assert.equal(error.message, `${texts.sv}\n${texts.en}`);
  assert.doesNotMatch(error.message, /[a-z]:[\\/]|Fabricated|\\\\|\/\//i);
  return true;
};
function defaultDirectory(platform, settings, home) {
  const previous = process.env.SEKUNDANTEN_STATE_DIR;
  delete process.env.SEKUNDANTEN_STATE_DIR;
  try { return stateDirectory(undefined, platform, settings, home); }
  finally { if (previous !== undefined) process.env.SEKUNDANTEN_STATE_DIR = previous; }
}
test('Windows keeps the lowercase service state component and the explicit override', () => {
  assert.equal(defaultDirectory('win32', environment), 'C:\\Fabricated\\.local\\state\\sekundanten');
  assert.equal(stateDirectory('D:/Fabricated/Temporary/../State', 'win32', {}), 'D:\\Fabricated\\State');
});
test('an empty Windows state override selects the private default and still validates the profile', () => {
  assert.equal(stateDirectory('', 'win32', environment), 'C:\\Fabricated\\.local\\state\\sekundanten');
  for (const USERPROFILE of [undefined, '', 'Fabricated', 'C:Fabricated', '\\Fabricated', '/Fabricated'])
    assert.throws(() => stateDirectory('', 'win32', { USERPROFILE }), refusal('STATE_LOCATION_INVALID', stateDirectorySettingsInvalid));
});
test('Windows requires an absolute profile only when selecting the default', () => {
  for (const USERPROFILE of [undefined, '', 'Fabricated', 'C:Fabricated', '\\Fabricated', '/Fabricated'])
    assert.throws(() => defaultDirectory('win32', { USERPROFILE }), refusal('STATE_LOCATION_INVALID', stateDirectorySettingsInvalid));
});
for (const code of ['STATE_UNDER_APPDATA', 'STATE_LOCATION_INVALID', 'UNRECOGNISED']) {
  test(`configured AppData and alias admission retains its refusal: ${code}`, async t => {
    const profile = await temporaryDirectory(t, 'sek-state-reply-'), directory = join(profile, 'State');
    const calls = [];
    await assert.rejects(validateStateDirectory(directory, 'win32', async (...args) => {
      calls.push(args); return { ok: false, code };
    }, { USERPROFILE: profile }), refusal(code, code === 'STATE_UNDER_APPDATA' ? stateDirectoryAppData : stateDirectorySettingsInvalid));
    assert.deepEqual(calls, [[directory, directory, '.sekundanten.json']]);
  });
}
for (const code of ['POINTER_MISSING', 'POINTER_INVALID', 'POINTER_TARGET_MISSING'])
  test(`a pointer refusal does not invent a state-location refusal: ${code}`, async t => {
    const profile = await temporaryDirectory(t, 'sek-state-pointer-');
    await validateStateDirectory(join(profile, 'State'), 'win32', async () => ({ ok: false, code }), { USERPROFILE: profile });
  });
test('canonical AppData admission comes from the installed basis before any write', async t => {
  const root = await temporaryDirectory(t, 'sek-state-basis-');
  const appData = join(root, 'AppData'); await mkdir(appData);
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  const old = process.env.LOCALAPPDATA;
  try {
    process.env.LOCALAPPDATA = appData;
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    await assert.rejects(validateStateDirectory(join(appData, 'missing', 'state')),
      refusal('STATE_UNDER_APPDATA', stateDirectoryAppData));
  } finally {
    Object.defineProperty(process, 'platform', platform);
    if (old === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = old;
  }
});
test('an empty POSIX state override selects the private default rather than the working folder', () => {
  for (const platform of ['darwin', 'linux'])
    assert.equal(stateDirectory('', platform, {}, '/fabricated'), resolve('/fabricated/.config/sekundanten'));
});
test('POSIX state defaults use configuration while overrides and admission remain intact', async () => {
  for (const platform of ['darwin', 'linux']) {
    assert.equal(defaultDirectory(platform, environment, '/fabricated'), resolve('/fabricated/.config/sekundanten'));
    assert.equal(stateDirectory('fabricated-state', platform, {}), resolve('fabricated-state'));
    await validateStateDirectory('/fabricated/AppData/State', platform, async () => assert.fail('POSIX needs no Windows validator'));
  }
});

for (const part of ['LocalLow/x', 'x', 'Local/x', 'Roaming/x']) {
  for (const overridden of [false, true]) {
    test(`the whole profile AppData tree is refused before delegation: ${part}, overrides: ${overridden}`, async t => {
      const profile = await temporaryDirectory(t, 'sek-state-profile-');
      await mkdir(join(profile, 'AppData'));
      const settings = { USERPROFILE: profile, ...(overridden ? {
        LOCALAPPDATA: join(profile, 'OtherLocal'), APPDATA: join(profile, 'OtherRoaming'),
      } : {}) };
      await assert.rejects(validateStateDirectory(join(profile, 'AppData', part), 'win32',
        async () => assert.fail('Profile AppData must be refused before the basis call'), settings),
      refusal('STATE_UNDER_APPDATA', stateDirectoryAppData));
      assert.deepEqual(await readdir(join(profile, 'AppData')), []);
    });
  }
}
test('canonical aliases cannot bypass the profile AppData boundary', async t => {
  const profile = await temporaryDirectory(t, 'sek-state-profile-alias-');
  await mkdir(join(profile, 'AppData'));
  await symlink(join(profile, 'AppData'), join(profile, 'Alias'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(validateStateDirectory(join(profile, 'Alias', 'LocalLow', 'State'), 'win32',
    async () => assert.fail('A canonical AppData alias must be refused before delegation'), { USERPROFILE: profile }),
  refusal('STATE_UNDER_APPDATA', stateDirectoryAppData));
});
for (const selected of ['home', 'override']) {
  for (const alias of [false, true]) {
    test(`both profiles protect AppData with USERPROFILE overridden: ${selected}, alias: ${alias}`, async t => {
      const root = await temporaryDirectory(t, 'sek-state-two-profiles-');
      const profiles = { home: join(root, 'Home'), override: join(root, 'Override') };
      for (const profile of Object.values(profiles)) await mkdir(join(profile, 'AppData'), { recursive: true });
      const profile = profiles[selected];
      if (alias) await symlink(join(profile, 'AppData'), join(profile, 'Alias'), process.platform === 'win32' ? 'junction' : 'dir');
      await assert.rejects(validateStateDirectory(join(profile, alias ? 'Alias' : 'AppData', 'LocalLow', 'State'), 'win32',
        async () => assert.fail('Both profile AppData trees must be refused before delegation'),
        { USERPROFILE: profiles.override, LOCALAPPDATA: join(root, 'OtherLocal'), APPDATA: join(root, 'OtherRoaming') }, profiles.home),
      refusal('STATE_UNDER_APPDATA', stateDirectoryAppData));
      for (const directory of Object.values(profiles)) assert.deepEqual(await readdir(join(directory, 'AppData')), []);
    });
  }
}
test('separate profile roots admit a state folder outside both AppData trees', async t => {
  const root = await temporaryDirectory(t, 'sek-state-two-profiles-admitted-'); let calls = 0;
  await mkdir(join(root, 'Override')); await mkdir(join(root, 'Home'));
  await validateStateDirectory(join(root, 'State'), 'win32', async () => {
    calls++; return { ok: false, code: 'POINTER_MISSING' };
  }, { USERPROFILE: join(root, 'Override') }, join(root, 'Home'));
  assert.equal(calls, 1);
});
test('an AppData-like sibling stays admitted to the existing alias validator', async t => {
  const profile = await temporaryDirectory(t, 'sek-state-sibling-'); let calls = 0;
  await validateStateDirectory(join(profile, 'AppDataElsewhere', 'State'), 'win32', async () => {
    calls++; return { ok: false, code: 'POINTER_MISSING' };
  }, { USERPROFILE: profile });
  assert.equal(calls, 1);
});
test('unverifiable profile settings fail closed with the fixed state-setting text', async t => {
  const profile = await temporaryDirectory(t, 'sek-state-invalid-');
  await assert.rejects(validateStateDirectory(join(profile, 'State'), 'win32',
    async () => assert.fail('Unknown profile settings must not reach the basis'), { USERPROFILE: 'relative' }),
  refusal('STATE_LOCATION_INVALID', stateDirectorySettingsInvalid));
});
test('a state-only probe restores the basis’s mapped invalid-state code', async t => {
  const profile = await temporaryDirectory(t, 'sek-state-mapped-');
  await assert.rejects(validateStateDirectory(join(profile, 'State'), 'win32',
    async () => ({ ok: false, code: 'LOCATION_INVALID' }), { USERPROFILE: profile }),
  refusal('STATE_LOCATION_INVALID', stateDirectorySettingsInvalid));
});
test('init rechecks changed state settings before requesting confirmation or writing', async t => {
  const profile = await temporaryDirectory(t, 'sek-state-recheck-');
  const init = await WorkspaceInit.configure(process.cwd(), profile, 'fabricated', { stateDir: join(profile, 'State') });
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  const keys = ['USERPROFILE', 'LOCALAPPDATA', 'APPDATA'], previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  try {
    Object.assign(process.env, { USERPROFILE: profile, LOCALAPPDATA: 'relative', APPDATA: join(profile, 'AppData', 'Roaming') });
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    let questions = 0;
    await assert.rejects(init.run({ location: join(profile, 'Study') }, { askHost: async () => { questions++; return 'accept'; } }),
      refusal('STATE_LOCATION_INVALID', stateDirectorySettingsInvalid));
    assert.equal(questions, 0);
    assert.deepEqual(await readdir(profile), []);
  } finally {
    Object.defineProperty(process, 'platform', platform);
    for (const key of keys) if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
  }
});

for (const platform of ['darwin', 'linux']) test(`POSIX state uses XDG_CONFIG_HOME and ignores it for an explicit override: ${platform}`, { skip: process.platform === 'win32' }, () => {
  assert.equal(stateDirectory('', platform, { XDG_CONFIG_HOME: '/fabricated/config' }, '/fabricated/profile'), '/fabricated/config/sekundanten');
  assert.equal(stateDirectory('', platform, { XDG_CONFIG_HOME: '' }, '/fabricated/profile'), '/fabricated/profile/.config/sekundanten');
  assert.equal(stateDirectory('/fabricated/override', platform, { XDG_CONFIG_HOME: '/fabricated/config' }, '/fabricated/profile'), '/fabricated/override');
  assert.throws(() => stateDirectory('', platform, { XDG_CONFIG_HOME: 'relative' }, '/fabricated/profile'), { code: 'STATE_LOCATION_INVALID' });
});
test('Windows credentials share canonical AppData boundaries, require resolved profiles and stay inside the profile', async t => {
  const { validateCredentialLocation } = await import('../dist/launch-route.js');
  assert.equal(typeof validateCredentialLocation, 'function');
  const root = await temporaryDirectory(t, 'sek-win-credential-'), home = join(root, 'Profile');
  const roaming = join(home, 'MovedRoaming'), local = join(home, 'MovedLocal'), appData = join(home, 'AppData');
  for (const directory of [home, roaming, local, appData]) await mkdir(directory);
  const env = { USERPROFILE: home, APPDATA: roaming, LOCALAPPDATA: local };
  const safe = join(home, 'credential'); await writeFile(safe, 'Fabricated secret fixture');
  assert.equal(await validateCredentialLocation(safe, env, 'win32', home), safe);
  for (const directory of [roaming, local, appData]) {
    const credential = join(directory, 'credential'); await writeFile(credential, 'Fabricated secret fixture');
    await assert.rejects(validateCredentialLocation(credential, env, 'win32', home));
    const alias = join(home, 'Alias-' + basename(directory));
    await symlink(directory, alias, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(validateCredentialLocation(join(alias, 'credential'), env, 'win32', home));
  }
  const casePath = join(home, 'APPDATA', 'credential');
  // Case-insensitive matching is exercised on every OS without relying on the fixture volume's folding.
  await mkdir(join(home, 'APPDATA')).catch(error => { if (error.code !== 'EEXIST') throw error; });
  await writeFile(casePath, 'Fabricated secret fixture');
  await assert.rejects(validateCredentialLocation(casePath, env, 'win32', home));
  const outside = join(root, 'outside'); await writeFile(outside, 'Fabricated secret fixture');
  await assert.rejects(validateCredentialLocation(outside, env, 'win32', home));
  const sibling = join(home, 'AppData-safe'); await mkdir(sibling); await writeFile(join(sibling, 'credential'), 'Fabricated secret fixture');
  assert.equal(await validateCredentialLocation(join(sibling, 'credential'), env, 'win32', home), join(sibling, 'credential'));
  for (const variable of ['USERPROFILE', 'LOCALAPPDATA', 'APPDATA']) for (const invalid of ['', 'relative', join(root, 'missing')])
    await assert.rejects(validateCredentialLocation(safe, { ...env, [variable]: invalid }, 'win32', home));
  await assert.rejects(validateCredentialLocation(safe, env, 'win32', join(root, 'missing-profile')));
});

for (const boundary of ['profile', 'APPDATA', 'LOCALAPPDATA']) test(`Windows placement refuses an unsupported directory identity: ${boundary}`, async t => {
  const { createRequire, syncBuiltinESMExports } = await import('node:module');
  const fs = createRequire(import.meta.url)('node:fs/promises'), inspect = fs.lstat;
  const { validateCredentialLocation } = await import('../dist/launch-route.js');
  const root = await temporaryDirectory(t, 'sek-placement-identity-'), profile = join(root, 'Profile'), appData = join(root, 'MovedAppData');
  await mkdir(profile); await mkdir(appData);
  const credential = join(profile, 'credential'); await writeFile(credential, 'Fabricated credential bytes only');
  const environment = { USERPROFILE: profile, ...(boundary === 'profile' ? {} : { [boundary]: appData }) };
  const selected = boundary === 'profile' ? profile : appData;
  let injected = 0, delegated = 0;
  fs.lstat = async (path, ...args) => {
    const stat = await inspect(path, ...args);
    if (path !== selected) return stat;
    injected++;
    return new Proxy(stat, { get: (target, key) => key === 'ino' ? (typeof stat.ino === 'bigint' ? 0n : 0) : Reflect.get(target, key) });
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(validateStateDirectory(join(profile, 'State'), 'win32', async () => { delegated++; return { ok: false, code: 'POINTER_MISSING' }; }, environment, profile), { code: 'DRIVE_UNSUPPORTED' });
    await assert.rejects(validateCredentialLocation(credential, environment, 'win32', profile), { code: 'DRIVE_UNSUPPORTED' });
  } finally { fs.lstat = inspect; syncBuiltinESMExports(); }
  assert.equal(injected, 2); assert.equal(delegated, 0);
});

test('a real POSIX process starts with fresh state without inspecting old allowed-root or pointer files', { skip: process.platform === 'win32' }, async t => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const { fixture } = await import('./helpers.mjs');
  const { lstat, rm } = await import('node:fs/promises');
  const { pathToFileURL } = await import('node:url');
  const bundle = await fixture(undefined, { production: true });
  cleanupAfterTest(t, () => rm(bundle.root, { recursive: true, force: true }));
  const home = await temporaryDirectory(t, 'sek-old-state-start-'), old = join(home, '.local/state/sekundanten');
  await mkdir(old, { recursive: true, mode: 0o700 });
  const entries = { 'allowed-root': 'Fabricated old root.\n', ['a'.repeat(64)]: 'Fabricated old workspace pointer.\n' };
  const identities = new Map();
  for (const [name, bytes] of Object.entries(entries)) {
    await writeFile(join(old, name), bytes, { mode: 0o600 });
    identities.set(name, await lstat(join(old, name), { bigint: true }));
  }
  const marker = join(home, 'old-state-inspected'), observer = join(home, 'observer.mjs');
  await writeFile(observer, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const old = ${JSON.stringify(old)}, marker = ${JSON.stringify(marker)};
for (const name of ['readFile', 'readdir', 'opendir', 'open', 'lstat', 'stat', 'realpath', 'rename', 'copyFile', 'unlink', 'rm']) {
  const original = fs.promises[name];
  fs.promises[name] = async (...args) => {
    if (args.some(value => typeof value === 'string' && (value === old || value.startsWith(old + '/')))) {
      fs.writeFileSync(marker, name); throw Error('OLD_STATE_INSPECTED');
    }
    return original(...args);
  };
}
syncBuiltinESMExports();
`);
  const environment = { ...process.env, HOME: home };
  delete environment.SEKUNDANTEN_STATE_DIR; delete environment.XDG_CONFIG_HOME;
  const client = new Client({ name: 'fabricated-old-state-proof', version: '1' });
  cleanupAfterTest(t, () => client.close(), 'close');
  await client.connect(new StdioClientTransport({ command: process.execPath,
    args: ['--import', pathToFileURL(observer).href, resolve('dist/index.js'), '--bundle', bundle.path], env: environment, stderr: 'pipe' }));
  const names = (await client.listTools()).tools.map(tool => tool.name);
  for (const name of ['support_discover', 'init_workspace_sek', 'sekundanten_start']) assert.ok(names.includes(name), name);
  const description = (await client.callTool({ name: 'sekundanten_start', arguments: {} })).structuredContent;
  assert.equal(description.workspaceRef, null);
  await client.close();
  await assert.rejects(lstat(marker), { code: 'ENOENT' });
  await assert.rejects(lstat(join(home, '.config/sekundanten/allowed-root')), { code: 'ENOENT' });
  assert.deepEqual((await readdir(old)).sort(), Object.keys(entries).sort());
  for (const [name, bytes] of Object.entries(entries)) {
    assert.equal(await readFile(join(old, name), 'utf8'), bytes);
    const before = identities.get(name), after = await lstat(join(old, name), { bigint: true });
    for (const field of ['dev', 'ino', 'size', 'mode', 'mtimeNs', 'ctimeNs']) assert.equal(after[field], before[field], name + '/' + field);
  }
});
