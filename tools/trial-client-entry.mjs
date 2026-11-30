import { access, lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { 'workspace-parent': { type: 'string' },
  'developer-mode': { type: 'string', default: process.platform === 'linux' ? 'false' : 'true' } }, strict: true });
if (!['true', 'false'].includes(values['developer-mode']))
  throw new Error('Choose --developer-mode true or false.');
const permitted = values['workspace-parent'];
if (permitted !== undefined && (!isAbsolute(permitted) || resolve(permitted) !== permitted ||
    !(await lstat(permitted)).isDirectory() || await realpath(permitted) !== permitted)
  ) throw new Error('When preset, --workspace-parent must be the full canonical path of an existing folder.');
const checkout = resolve(fileURLToPath(new URL('../', import.meta.url)));
await access(join(checkout, 'dist/index.js'));
process.stdout.write(JSON.stringify({ mcpServers: { Sekundanten: {
  command: process.execPath,
  args: [join(checkout, 'dist/index.js'), '--bundle', join(checkout, 'method-manifest.json'), '--developer-mode', values['developer-mode'],
    ...(permitted ? ['--workspace-parent', permitted] : [])],
} } }, null, 2) + '\n');
