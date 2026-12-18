import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { cleanupAfterTest, checkoutDiagnostics, credentialEnvironment, temporaryDirectory } from './helpers.mjs';
import { seededWorkspace } from './workspace-seed.mjs';

async function courseWorkspace(t, name = 'Fabricated course', earlier = false) {
  const parent = await temporaryDirectory(t, 'sek-course-save-');
  const root = join(parent, 'study'), state = join(parent, 'state');
  const { created } = await seededWorkspace(root, parent, state);
  assert.equal(created.ok, true);
  const logs = await checkoutDiagnostics(t, 'course-save');
  async function connect({ observer, env = {}, language, route = 'client' } = {}) {
    const transport = new StdioClientTransport({ command: process.execPath,
      args: [...observer ? ['--import', pathToFileURL(observer).href] : [], join(process.cwd(), 'dist/index.js'), '--bundle', join(process.cwd(), 'method-manifest.json'),
        '--workspace-parent', parent, '--log-dir', logs, '--route', route, '--client-label', route === 'shell' ? 'fixture-course' : 'course-save-fixture'],
      env: { ...process.env, SEKUNDANTEN_STATE_DIR: state, ...env }, stderr: 'pipe' });
    transport.stderr.on('data', () => {});
    const client = new Client({ name: 'course-save-fixture', version: '1' }, language
      ? { capabilities: { experimental: { 'nova-ps-extension': { personLanguage: language } } } } : undefined);
    cleanupAfterTest(t, () => client.close(), 'close');
    await client.connect(transport);
    return { client, transport, describe: async () => (await connect({ route: 'shell', env: await credentialEnvironment(t) })).call('describe_workspace_sek'), call: async (name, args) => {
      const reply = await client.callTool({ name, arguments: args });
      assert.ok(reply.structuredContent, JSON.stringify(reply));
      return reply.structuredContent;
    } };
  }
  const sdk = await connect();
  if (earlier) {
    // Keep legacy reserved-folder checks on a hand-built layout-1 course.
    const course = `kurser/${name}`;
    for (const folder of ['metod', 'kontext', 'manifest/tidigare', 'sparat/avsikt', 'anteckningar', '_system/logs'])
      await mkdir(join(root, course, folder), { recursive: true });
    await writeFile(join(root, course, '_system/kurs.json'), JSON.stringify({ format: 'sek-course-1', name,
      workspace: created.workspace.ref, createdAt: '2026-01-01T00:00:00.000Z', copies: [] }) + '\n');
    return { ...sdk, root, parent, connect, workspaceId: created.workspace.ref, course };
  }
  const request = { workspaceRef: created.workspace.ref, name, operationId: randomUUID() };
  const question = await sdk.call('init_course', request);
  const made = await sdk.call('init_course', { ...request, confirm: question.confirmation.token });
  assert.equal(made.ok, true, JSON.stringify(made));
  return { ...sdk, root, parent, connect, workspaceId: created.workspace.ref, course: made.course.folder };
}

export { courseWorkspace };
