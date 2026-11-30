import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { npm } from '../scripts/npm-cli.mjs';

for (const platform of ['win32', 'darwin', 'linux']) for (const inherited of [false, true])
  test(`npm uses a Node CLI and literal arguments on ${platform}, inherited CLI: ${inherited}`, () => {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
    const previous = process.env.npm_execpath, execute = childProcess.execFileSync;
    const cli = join(dirname(process.execPath), inherited ? 'fabricated npm/bin/npm-cli.js' :
      platform === 'win32' ? 'node_modules/npm/bin/npm-cli.js' : '../lib/node_modules/npm/bin/npm-cli.js');
    const args = ['ci', '--prefix', 'Fabricated folder & echo sentinel', '$(fabricated)', '%FABRICATED%'];
    let calls = 0;
    try {
      Object.defineProperty(process, 'platform', { ...descriptor, value: platform });
      if (inherited) process.env.npm_execpath = cli;
      else delete process.env.npm_execpath;
      childProcess.execFileSync = (command, actual, options) => {
        calls++;
        assert.equal(command, process.execPath);
        assert.deepEqual(actual, [cli, ...args]);
        assert.deepEqual(options, { cwd: 'Fabricated working folder', stdio: 'inherit', shell: false });
      };
      syncBuiltinESMExports();
      npm(args, 'Fabricated working folder');
      assert.equal(calls, 1);
    } finally {
      childProcess.execFileSync = execute; syncBuiltinESMExports();
      Object.defineProperty(process, 'platform', descriptor);
      if (previous === undefined) delete process.env.npm_execpath;
      else process.env.npm_execpath = previous;
    }
  });
