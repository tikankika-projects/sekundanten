import { shellObserver } from './shell-observer.mjs';
import { cleanupAfterTest } from './helpers.mjs';
import { mkdir, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { loadCatalogue } from '../dist/catalogue.js';
import { Diagnostics } from '../dist/diagnostics.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { ContextInit } from '../dist/init-context.js';
import { CourseInit } from '../dist/init-course.js';
import { Workspace } from '../dist/workspace.js';
import { createServer } from '../dist/server.js';
import { openUsageLog } from '../dist/vendor/usage-log/src/usage-log.js';
import { usageLogSettings } from '../dist/usage-log-settings.js';
import { fixture, methodReply, methodTools } from './helpers.mjs';
export async function logFixture(t, { boxShape, readOnly = false, mode = 'local', serviceMode = 'ordinary', legacy = false, version = 'fixture', client = 'stdio', elicitation, personLanguage, route = 'client', connectionMode = 'local-stdio', fixturePrefix } = {}) {
  const f = await fixture(fixturePrefix); f.root = await realpath(f.root); cleanupAfterTest(t, () => server.close(), 'close'); cleanupAfterTest(t, () => sdk.close(), 'close'); cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const allowed = join(await realpath(f.root), 'allowed'); await mkdir(allowed);
  const init = await WorkspaceInit.configure(process.cwd(), allowed, version, { stateDir: join(f.root, 'state'), mode });
  if (legacy) init.config.layout.inbox = undefined;
  const check = await Workspace.configure(allowed, init.config.layout, path => init.describe(path), { readOnly });
  const catalogue = await loadCatalogue(f.path);
  const context = await ContextInit.configure(process.cwd(), init.config, catalogue.releaseIdentity);
  const courses = await CourseInit.configure(process.cwd(), init.config);
  const diagnostics = new Diagnostics(f.logs);
  const usageLog = { log: await openUsageLog(usageLogSettings({ version: '0.0.0', stateDirectory: init.config.stateDir,
    logDirectory: f.logs, developerMode: 'false', mode })), ready: () => init.hasRecordedWorkspaceChoice(), endReason: 'closed' };
  const server = createServer(catalogue, diagnostics, { name: 'sekundanten', version: 'fixture', build: 'a'.repeat(64) }, { ...(boxShape === undefined ? {} : { boxShape }), readOnly, serviceMode, clientLabel: client, route, connectionMode, workspace: { init, check, context, courses } }, usageLog);
  const sdk = new Client({ name: 'fabricated-log-test', version: '1' }, { capabilities: {
    ...(elicitation ? { elicitation: { form: {} } } : {}),
    ...(personLanguage ? { experimental: { 'nova-ps-extension': { personLanguage } } } : {}),
  } });
  if (elicitation) sdk.setRequestHandler(ElicitRequestSchema, elicitation);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport); await sdk.connect(clientTransport);
  const call = async (name, args = {}) => {
    const reply = await sdk.callTool({ name, arguments: args });
    return methodTools.includes(name) ? methodReply(reply) : reply.structuredContent;
  };
  const root = join(allowed, 'study');
  const initialise = async () => {
    const proposed = await call('init_workspace_sek', { location: root });
    return call('init_workspace_sek', { location: root, confirm: proposed.confirmation.token });
  };
  let observer;
  const describe = async () => (await (observer ??= shellObserver(t, catalogue, diagnostics,
    { name: 'sekundanten', version: 'fixture', build: 'a'.repeat(64) }, { init, check, context, courses }))).describe();
  const closeDeclarations = async () => { if (observer) await (await observer).server.close(); };
  return { ...f, root, allowed, server, sdk, check, init, context, courses, diagnostics, call, initialise, describe, closeDeclarations };
}
