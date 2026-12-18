import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { protectCredential } from '../tools/fixture-credential.mjs';
import { cleanupAfterTest, checkoutDiagnostics, fixture, temporaryDirectory } from './helpers.mjs';
import { seededWorkspace } from './workspace-seed.mjs';

const sessionRefusal = 'Shellanslutningens behörighetsfil är inte längre giltig. Inget gjordes.\nThe shell route’s credential file is no longer valid. Nothing was done.';

const setupTools = ['init_workspace_sek', 'upgrade_workspace_sek', 'init_context_sek', 'init_course'];
const call = async (client, name, args = {}) => (await client.callTool({ name, arguments: args })).structuredContent;

// A trailing LF is stripped; a trailing CR plus the test's appended LF becomes CRLF.
// Either can leave only 31 credential bytes rather than the intended 32.
function credentialBytes() {
  let bytes;
  do { bytes = randomBytes(32); } while (bytes.at(-1) === 10 || bytes.at(-1) === 13);
  return bytes;
}
async function provision(t, bound = true, parentFixture) {
  const f = await fixture(undefined, { production: true }); cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const parent = parentFixture ?? await temporaryDirectory(t, 'sek-route-'), allowed = join(parent, 'visible'), state = join(parent, 'state');
  await mkdir(allowed);
  const credential = join(parent, 'credential');
  await writeFile(credential, credentialBytes(), { mode: 0o600 });
  await protectCredential(credential);
  const location = join(allowed, 'study');
  let workspaceRef;
  if (bound) {
    const { created: made } = await seededWorkspace(location, allowed, state);
    assert.equal(made.ok, true); workspaceRef = made.workspace.ref;
  }
  const args = [resolve('dist/index.js'), '--bundle', f.path, '--workspace-parent', allowed,
    '--log-dir', await checkoutDiagnostics(t, 'routes')];
  const env = { ...process.env, SEKUNDANTEN_STATE_DIR: state, SEKUNDANTEN_SHELL_CREDENTIAL_FILE: credential };
  return { args, env, credential, parent, allowed, state, location, workspaceRef };
}
async function connect(t, f, extra = [], capabilities = {}, name = 'shell') {
  const client = new Client({ name, version: '1' }, { capabilities });
  let questions = 0;
  if (capabilities.elicitation) client.setRequestHandler(ElicitRequestSchema, async () => { questions++; return { action: 'decline' }; });
  const transport = new StdioClientTransport({ command: process.execPath, args: [...f.args, '--client-label', 'fabricated-reader', ...extra], env: f.env, cwd: process.cwd(), stderr: 'pipe' });
  cleanupAfterTest(t, () => client.close(), 'close');
  await client.connect(transport);
  return { client, questions: () => questions };
}

async function refusedLaunch(t, f, extra = ['--route', 'shell', '--client-label', 'fabricated-reader']) {
  const child = spawn(process.execPath, [...f.args, ...extra], { cwd: process.cwd(), env: f.env, stdio: ['pipe', 'pipe', 'pipe'] });
  cleanupAfterTest(t, async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const closed = new Promise(resolve => child.once('close', resolve));
    child.kill();
    await closed;
  }, 'close');
  let stdout = '', stderr = '';
  child.stdout.on('data', bytes => { stdout += bytes; }); child.stderr.on('data', bytes => { stderr += bytes; });
  child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fabricated', version: '1' } } }) + '\n');
  const code = await new Promise(resolve => child.on('close', resolve));
  assert.equal(code, 1); assert.equal(stdout, '');
  assert.equal(stderr.includes(f.credential), false);
  if (f.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE) assert.equal(stderr.includes(f.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE), false);
  assert.equal(stderr.includes('SECRET_SENTINEL'), false);
  return stderr;
}

export { sessionRefusal, setupTools, call, credentialBytes, provision, connect, refusedLaunch };
