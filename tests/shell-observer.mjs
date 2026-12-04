import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../dist/server.js';
import { validateShellCredential } from '../dist/launch-route.js';
import { credentialEnvironment, cleanupAfterTest } from './helpers.mjs';

/** A separate shell connection for declaration assertions; client operations keep their original route. */
export async function shellObserver(t, catalogue, diagnostics, identity, workspace, readOnly = false) {
  const environment = { ...process.env, ...await credentialEnvironment(t) };
  const roots = [workspace.init.config.allowedRoot, workspace.init.config.stateDir].filter(root => typeof root === 'string');
  const checkCredential = await validateShellCredential(process.cwd(), roots, environment, workspace.init.config.mode === 'box');
  const server = createServer(catalogue, diagnostics, identity, { readOnly, route: 'shell', clientLabel: 'fixture-shell', checkCredential, workspace });
  const client = new Client({ name: 'fabricated-shell-observer', version: '1' }, {
    capabilities: { experimental: { 'nova-ps-extension': { personLanguage: workspace.init.config.personLanguage ?? null } } },
  });
  const [left, right] = InMemoryTransport.createLinkedPair();
  cleanupAfterTest(t, () => client.close(), 'close');
  cleanupAfterTest(t, () => server.close(), 'close');
  await server.connect(right); await client.connect(left);
  return { client, server, describe: async () => (await client.callTool({ name: 'describe_workspace_sek', arguments: {} })).structuredContent };
}
