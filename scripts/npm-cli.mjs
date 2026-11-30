import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';

/** Run npm without passing its arguments through a command shell. */
export function npm(args, cwd) {
  const cli = process.env.npm_execpath ?? join(dirname(process.execPath),
    process.platform === 'win32' ? 'node_modules/npm/bin/npm-cli.js' : '../lib/node_modules/npm/bin/npm-cli.js');
  execFileSync(process.execPath, [cli, ...args],
    { cwd, stdio: 'inherit', shell: false });
}
