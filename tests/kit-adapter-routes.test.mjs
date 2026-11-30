import assert from 'node:assert/strict';
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { test } from 'node:test';
import { sekFactory } from '../kit/sek.mjs';
import { temporaryDirectory } from './helpers.mjs';

const profile = JSON.parse(await readFile('kit/sek.json', 'utf8'));

// Adapter unit fixtures only: these scripted sessions establish no process or conformance evidence.
async function scriptedAdapter(t, mode, { missing, connectError, closeError, failingMode = mode, shellRead = false } = {}) {
  const parent = await temporaryDirectory(t, 'sek-kit-adapter-'), launches = [], calls = [];
  const Session = { async connect(launch) {
    launches.push(launch);
    const resources = dirname(launch.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE);
    t.after(() => rm(resources, { recursive: true, force: true }));
    await mkdir(join(resources, 'logs'), { recursive: true });
    const serving = launch.args[launch.args.indexOf('--mode') + 1];
    if (connectError && serving === failingMode) throw connectError;
    const names = [profile.tool, profile.tree, profile.read, ...(serving === 'box' ? [profile.describe] : [])].filter(name => name !== missing);
    return { launch, server: {}, audit: [], lifecycle: [], inventory: names.map(name => ({ name })),
      async call(name, args) {
        calls.push(name);
        if (name === profile.tool) return args.confirm ? { ok: true, pointer: 'written', workspace: { ref: 'workspace:fixture' } }
          : { code: 'NEEDS_CONFIRMATION', confirmation: { token: ['fabricated', 'token'].join('-') } };
        return { ok: true };
      }, async close() { if (closeError && serving === failingMode) throw closeError; } };
  } };
  const factory = sekFactory({ profile: shellRead ? { ...profile, ...profile.shellRead } : profile,
    checkout: process.cwd(), Session, decode: value => value });
  return { open: () => factory.open({ root: join(parent, 'study'), parent, mode }), launches, calls };
}

async function adapter(t, mode, missing) {
  const fixture = await scriptedAdapter(t, mode, { missing });
  const opened = await fixture.open();
  t.after(() => opened.close());
  return { opened, ...fixture };
}

test('the client kit adapter leaves an absent describe mapping unavailable and keeps native reads', async t => {
  const { opened, launches, calls } = await adapter(t, 'local');
  assert.equal(Object.hasOwn(opened, 'describe'), false);
  assert.equal(opened.route, 'client');
  assert.equal(launches[0].args[launches[0].args.indexOf('--route') + 1], 'client');
  assert.equal((await opened.tree({})).ok, true);
  assert.equal((await opened.read({ ref: 'fabricated' })).ok, true);
  assert.deepEqual(calls, [profile.tree, profile.read]);
});

test('the box kit adapter keeps describe on its declared client route', async t => {
  const { opened, calls } = await adapter(t, 'box');
  assert.equal(typeof opened.describe, 'function');
  assert.equal((await opened.describe()).ok, true);
  assert.equal(calls.at(-1), profile.describe);
});

test('the shell read leg prepares on the client route and probes only the box shell route', async t => {
  assert.deepEqual(profile.shellRead.modes, ['box']);
  assert.deepEqual(profile.shellRead.routes, { box: 'shell' });
  const fixture = await scriptedAdapter(t, 'box', { shellRead: true });
  const opened = await fixture.open();
  try {
    assert.deepEqual(fixture.launches.map(launch => [
      launch.args[launch.args.indexOf('--mode') + 1], launch.args[launch.args.indexOf('--route') + 1],
    ]), [['local', 'client'], ['box', 'shell']]);
    assert.equal(opened.route, 'shell');
    assert.equal(typeof opened.describe, 'function');
    assert.equal((await opened.tree({})).ok, true);
    assert.equal((await opened.read({ ref: 'fabricated' })).ok, true);
    assert.deepEqual(fixture.calls, [profile.tool, profile.tool, profile.tree, profile.read]);
  } finally { await opened.close(); }
  await assertResources(fixture.launches.at(-1), false);
});

for (const failingMode of ['local', 'box']) {
  test(`the shell read leg retains resources after an unconfirmed ${failingMode} close`, async t => {
    const failure = new Error('Fabricated shell read close failure.');
    const fixture = await scriptedAdapter(t, 'box', { shellRead: true, closeError: failure, failingMode });
    const run = async () => { const opened = await fixture.open(); await opened.close(); };
    await assert.rejects(run, error => {
      assert.equal(error, failure);
      assertRetentionReport(error, fixture.launches.at(-1));
      return true;
    });
    assert.deepEqual(fixture.launches.map(launch => [
      launch.args[launch.args.indexOf('--mode') + 1], launch.args[launch.args.indexOf('--route') + 1],
    ]), failingMode === 'local' ? [['local', 'client']] : [['local', 'client'], ['box', 'shell']]);
    await assertResources(fixture.launches.at(-1), true);
  });
}

for (const role of ['tree', 'read']) test(`the client kit adapter still refuses a missing ${role} tool`, async t => {
  await assert.rejects(adapter(t, 'local', profile[role]), /A mapped native tool is absent/);
});

async function assertResources(launch, retained) {
  const credential = launch.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE;
  for (const path of [dirname(credential), credential, join(dirname(credential), 'logs')]) {
    if (retained) await stat(path);
    else await assert.rejects(stat(path), { code: 'ENOENT' });
  }
}

function assertRetentionReport(error, launch) {
  assert.equal(error.retainWorkspace, true);
  assert.deepEqual(error.retainedFolders, ['credential', 'logs']);
  for (const name of error.retainedFolders) {
    assert.equal(isAbsolute(name), false);
    assert.equal(name.includes('..'), false);
  }
  const report = JSON.stringify(error);
  for (const value of Object.values(launch.env)) assert.equal(report.includes(value), false);
  assert.equal(report.includes(dirname(launch.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE)), false);
}

for (const mode of ['local', 'box']) {
  test(`a confirmed ${mode} close removes the private launch resources`, async t => {
    const fixture = await scriptedAdapter(t, mode);
    const opened = await fixture.open();
    await assertResources(fixture.launches.at(-1), true);
    await opened.close();
    await assertResources(fixture.launches.at(-1), false);
  });

  test(`an unconfirmed ${mode} close keeps and reports the private launch resources`, async t => {
    const failure = new Error('Fabricated close failure.');
    const fixture = await scriptedAdapter(t, mode, { closeError: failure });
    const opened = await fixture.open();
    await assert.rejects(opened.close(), error => {
      assert.equal(error, failure);
      assertRetentionReport(error, fixture.launches.at(-1));
      return true;
    });
    await assertResources(fixture.launches.at(-1), true);
  });

  for (const retainWorkspace of [false, true]) {
    test(`a ${mode} connection failure ${retainWorkspace ? 'keeps and reports' : 'removes'} the private launch resources`, async t => {
      const failure = Object.assign(new Error('Fabricated connection failure.'), { retainWorkspace });
      const fixture = await scriptedAdapter(t, mode, { connectError: failure });
      await assert.rejects(fixture.open(), error => {
        assert.equal(error, failure);
        if (retainWorkspace) assertRetentionReport(error, fixture.launches.at(-1));
        else assert.equal(Object.hasOwn(error, 'retainedFolders'), false);
        return true;
      });
      await assertResources(fixture.launches.at(-1), retainWorkspace);
    });
  }
}

test('an unconfirmed local preparation close keeps and reports the box launch resources', async t => {
  const failure = new Error('Fabricated preparation close failure.');
  const fixture = await scriptedAdapter(t, 'box', { closeError: failure, failingMode: 'local' });
  await assert.rejects(fixture.open(), error => {
    assert.equal(error, failure);
    assertRetentionReport(error, fixture.launches[0]);
    return true;
  });
  assert.equal(fixture.launches.length, 1);
  await assertResources(fixture.launches[0], true);
});

test('an unconfirmed close after a missing tool keeps and reports the launch resources', async t => {
  const failure = new Error('Fabricated missing-tool close failure.');
  const fixture = await scriptedAdapter(t, 'local', { missing: profile.read, closeError: failure });
  await assert.rejects(fixture.open(), error => {
    assert.equal(error, failure);
    assertRetentionReport(error, fixture.launches[0]);
    return true;
  });
  await assertResources(fixture.launches[0], true);
});
