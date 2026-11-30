import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { cleanupAfterTest, temporaryDirectory } from './helpers.mjs';

test('cleanup attempts every close and removal, and reports removal codes without private paths', async () => {
  let hook;
  const diagnostics = [], order = [], context = { after: action => { hook = action; }, diagnostic: message => diagnostics.push(message) };
  const path = '/fabricated/private/removal-path';
  cleanupAfterTest(context, () => { order.push('remove first'); throw Object.assign(Error(`EPERM: remove ${path}`), { code: 'EPERM' }); });
  cleanupAfterTest(context, () => { order.push('close first'); throw Error('Fabricated close fault'); }, 'close');
  cleanupAfterTest(context, () => { order.push('close second'); }, 'close');
  cleanupAfterTest(context, () => { order.push('remove second'); });
  await assert.rejects(hook(), error => {
    assert.ok(error instanceof AggregateError); assert.equal(error.errors.length, 2);
    assert.equal(error.errors[1].code, 'EPERM'); assert.ok(!error.errors[1].message.includes(path));
    return true;
  });
  assert.deepEqual(order, ['close first', 'close second', 'remove first', 'remove second']);
  assert.deepEqual(diagnostics, ['Test fixture clean-up failed (EPERM).']);
});

for (const failedClose of [false, true]) test(`tool-failure fixture closes both peers even when removal or close fails (close fails: ${failedClose})`, async t => {
  const root = await temporaryDirectory(t, 'sek-hook-fault-'), preload = join(root, 'preload.mjs'), closed = join(root, 'closed'), fixturePath = join(root, 'fixture-path');
  await writeFile(preload, `
    import fs from 'node:fs/promises';
    import { appendFileSync, writeFileSync } from 'node:fs';
    import { basename } from 'node:path';
    import { syncBuiltinESMExports } from 'node:module';
    import { Client } from ${JSON.stringify(pathToFileURL(resolve('node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js')).href)};
    import { McpServer } from ${JSON.stringify(pathToFileURL(resolve('node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js')).href)};
    const remove = fs.rm;
    fs.rm = async (path, ...args) => {
      if (basename(path).startsWith('sek-failure-boundary-')) {
        writeFileSync(${JSON.stringify(fixturePath)}, path);
        throw Object.assign(Error('Fabricated removal fault'), { code: 'EPERM' });
      }
      return remove(path, ...args);
    };
    for (const [name, prototype] of [['client', Client.prototype], ['server', McpServer.prototype]]) {
      const close = prototype.close;
      prototype.close = async function(...args) {
        appendFileSync(${JSON.stringify(closed)}, name + '\\n');
        await close.apply(this, args);
        if (name === 'client' && ${failedClose}) throw Error('Fabricated close fault');
      };
    }
    syncBuiltinESMExports();
  `);
  cleanupAfterTest(t, async () => {
    const path = await readFile(fixturePath, 'utf8').catch(() => undefined);
    if (path) await rm(path, { recursive: true, force: true });
  }, 'close');
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, '--test', resolve('tests/tool-failures.test.mjs')], { env, encoding: 'utf8', timeout: testTime(10_000) });
  assert.equal(result.error, undefined); assert.equal(result.status, 1, result.stdout + result.stderr);
  const peers = (await readFile(closed, 'utf8')).trim().split('\n');
  assert.ok(peers.includes('client')); assert.ok(peers.includes('server'));
  assert.match(result.stdout + result.stderr, /Test fixture clean-up failed \(EPERM\)/);
});
