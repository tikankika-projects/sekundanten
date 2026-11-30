import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectedSuites, suiteSurface } from '../kit/suites.mjs';

for (const [suite, expected] of [
  ['all', ['init', 'read', 'shell-read']],
  ['read', ['read', 'shell-read']],
  ['shell-read', ['shell-read']],
  ['init', ['init']],
  ['add', []],
]) test(`the kit runner selects the ${suite} suites`, () => {
  assert.deepEqual(selectedSuites(suite), expected);
});

test('the kit runner refuses an unknown suite', () => {
  assert.throws(() => selectedSuites('unknown'), /Supply --source.*--suite/);
});

for (const suite of ['init', 'read', 'shell-read']) {
  test(`the ${suite} suite selects its profile and factory`, () => {
    const profile = { service: 'fixture', route: 'client', modes: ['local', 'box'], source: 'fixture-source',
      shellRead: { service: 'fixture-shell', modes: ['box'], routes: { box: 'shell' } } };
    const original = structuredClone(profile);
    const clientFactory = {}, shellFactory = {}, calls = [];
    const selected = suiteSurface(suite, profile, clientFactory, selectedProfile => {
      calls.push(selectedProfile);
      return shellFactory;
    });
    if (suite === 'shell-read') {
      assert.deepEqual(selected.profile, { ...profile, ...profile.shellRead });
      assert.equal(selected.factory, shellFactory);
      assert.deepEqual(calls, [selected.profile]);
    } else {
      assert.equal(selected.profile, profile);
      assert.equal(selected.factory, clientFactory);
      assert.deepEqual(calls, []);
    }
    assert.deepEqual(profile, original);
  });
}
