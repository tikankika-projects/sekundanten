import { fixtureTemporaryParent } from './fixture-directory.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = await realpath(await mkdtemp(join(await fixtureTemporaryParent(), 'sek-smoke-')));
const home = join(root, 'home'), state = join(root, 'state');
await mkdir(home); await mkdir(state);
const logs = join(root, 'diagnostics'); await mkdir(logs, { recursive: true });
const client = new Client({ name: 'minimum-runtime-smoke', version: 'fixture' });
const transport = new StdioClientTransport({ command: process.execPath, cwd: process.cwd(),
  args: [resolve('dist/index.js'), '--mode', 'local', '--bundle', resolve('method-manifest.json'), '--log-dir', logs],
  env: { ...process.env, HOME: home, USERPROFILE: home, SEKUNDANTEN_STATE_DIR: state }, stderr: 'pipe' });
let childStderr = Buffer.alloc(0);
transport.stderr.on('data', chunk => {
  childStderr = Buffer.concat([childStderr, Buffer.from(chunk)]).subarray(-4096);
});
const timer = setTimeout(() => { transport.close(); process.exitCode = 1; }, 20000);
try {
  // connect performs MCP initialise; listTools then checks the declared interface under this runtime.
  await client.connect(transport);
  assert.equal(client.getServerVersion()?.name, 'sekundanten');
  const { tools } = await client.listTools();
  for (const name of ['support_discover', 'init_workspace_sek', 'own_work_create'])
    assert.ok(tools.some(tool => tool.name === name), `Missing tool: ${name}`);
  assert.ok(!tools.some(tool => tool.name === 'describe_workspace_sek'));
  process.stdout.write(`MCP initialise and tools/list passed on Node ${process.version}.\n`);
} catch (error) {
  if (childStderr.length) {
    process.stderr.write('Server stderr (last 4096 bytes):\n');
    process.stderr.write(childStderr);
  }
  throw error;
} finally {
  clearTimeout(timer);
  await client.close();
  await rm(root, { recursive: true, force: true });
}
