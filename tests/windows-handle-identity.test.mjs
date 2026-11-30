import assert from 'node:assert/strict';
import { lstat, open, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { openRegular, pathHandleStat, verifyRegular, verifyComponent } from '../dist/platform.js';
import { temporaryDirectory } from './helpers.mjs';

async function fixture(t) {
  const root = await temporaryDirectory(t, 'sek-handle-identity-');
  const pathname = join(root, 'fabricated.txt'); await writeFile(pathname, 'Fabricated bytes.');
  return pathname;
}
test('Windows compares handle identities despite a different path device representation', async t => {
  const pathname = await fixture(t);
  const inspect = async (...args) => {
    const stat = await lstat(...args);
    return new Proxy(stat, { get: (target, key) => key === 'dev' ? stat.dev + 9007199254740993n : Reflect.get(target, key) });
  };
  const handle = await openRegular(pathname, false, false, { platform: 'win32', inspect });
  try { assert.equal((await verifyRegular(pathname, handle, inspect, 'win32')).ino, (await handle.stat({ bigint: true })).ino); }
  finally { await handle.close(); }
});
for (const [field, value] of [['dev', 0n], ['ino', 0n], ['dev', undefined], ['ino', undefined], ['dev', 1], ['ino', 1]]) {
  test(`Windows refuses an unknown handle identity: ${field} ${String(value)}`, async t => {
    const pathname = await fixture(t); let closed = 0;
    await assert.rejects(pathHandleStat(pathname, false, 'win32', lstat, async (...args) => {
      const handle = await open(...args);
      return { stat: async () => new Proxy(await handle.stat({ bigint: true }), {
        get: (target, key) => key === field ? value : Reflect.get(target, key),
      }), close: async () => { closed++; await handle.close(); } };
    }));
    assert.equal(closed, 1);
  });
}
test('Windows retains path type, link-count and non-zero-inode checks', async t => {
  const pathname = await fixture(t);
  for (const change of [{ ino: 0n }, { nlink: 3n }, { isFile: () => false }, { isSymbolicLink: () => true }]) {
    const inspect = async (...args) => new Proxy(await lstat(...args), {
      get: (target, key) => Object.hasOwn(change, key) ? change[key] : Reflect.get(target, key),
    });
    await assert.rejects(openRegular(pathname, false, false, { platform: 'win32', inspect,
      opener: async () => assert.fail('Invalid path metadata must refuse before opening') }));
  }
});

for (const kind of ['same entry', 'different entry', 'different parent', 'unknown inode']) {
  test(`Windows short-name alias: ${kind}`, async () => {
    const pathname = 'C:\\Fabricated\\SHORT~1';
    const canonical = kind === 'different parent' ? 'C:\\Elsewhere\\Long name' : 'C:\\Fabricated\\Long name';
    const action = verifyComponent(pathname, { platform: 'win32',
      canonical: async name => name === pathname ? canonical : name,
      inspect: async name => ({ dev: 1n, ino: name === canonical ? kind === 'unknown inode' ? 0n : kind === 'different entry' ? 2n : 1n : 1n,
        isSymbolicLink: () => false }),
    });
    if (kind === 'same entry') await action; else await assert.rejects(action);
  });
}
