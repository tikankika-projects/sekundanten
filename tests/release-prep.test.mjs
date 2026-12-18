import { cleanupAfterTest } from './helpers.mjs';
import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadCatalogue } from '../dist/catalogue.js';
import { Diagnostics } from '../dist/diagnostics.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { Workspace } from '../dist/workspace.js';
import { createServer } from '../dist/server.js';
import { boxDescriptionAddition, boxStorage } from '../dist/notes-texts.js';
import { stateFolderNotice } from '../dist/person-texts.js';
import { checkoutDiagnostics, fixture, methodTools } from './helpers.mjs';

const boxNotice = 'Det här är en testversion av Sekundanten. Den kan ändras och innehålla fel.';
const notice = `${boxNotice} Om AI:n inte har hela filen oförändrad lägger du den själv i Osorterat.`;
const restrictedInstructions = 'Set-up, upgrade, context and course actions are unavailable on this connection.';
const boxInstructions = 'Set-up, upgrade, context, ordinary study-file editing and course creation are unavailable.';
const readJson = async path => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));

const releaseVersion = (await readJson('../package.json')).version;
const lock = await readJson('../package-lock.json');

test('package declares a release version with three numeric components', () => {
  assert.match(releaseVersion, /^\d+\.\d+\.\d+$/);
});

for (const [label, version] of [
  ['lock root', lock.version],
  ['lock package', lock.packages[''].version],
]) {
  test(`${label} declares the package release version`, () => {
    assert.equal(version, releaseVersion);
  });
}

async function connect(t, mode, route = 'client', connectionMode = 'local-stdio') {
  const f = await fixture();
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const experiment = mode === 'experiment';
  if (experiment) {
    f.manifest.purpose = 'experiment';
    f.manifest.experimentProfile = 'reviewing-and-reworking-text';
    delete f.manifest.entry;
    f.manifest.initial = 'part';
    f.manifest.capabilityDeclaration = 'Fabricated experiment. No saving or assessment.';
    f.manifest.texts = f.manifest.texts.filter(text => text.id !== 'entry');
    await f.save();
  }
  const profile = experiment ? 'reviewing-and-reworking-text' : undefined;
  const catalogue = await loadCatalogue(f.path, profile ?? 'production');
  let workspace;
  if (!experiment && mode !== 'fixture') {
    const init = await WorkspaceInit.configure(process.cwd(), undefined, 'fixture', {
      mode, stateDir: join(f.root, 'state'),
    });
    const check = await Workspace.configure(undefined, init.config.layout, path => init.describe(path));
    workspace = { init, check };
  }
  const server = createServer(catalogue, new Diagnostics(await checkoutDiagnostics(t, 'release-prep')),
    { name: 'sekundanten', version: 'fixture', build: 'a'.repeat(64) },
    { ...(experiment ? { profile } : workspace ? { workspace } : {}), clientLabel: 'fixture-release', route, connectionMode });
  const sdk = new Client({ name: 'release-prep-proof', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  cleanupAfterTest(t, () => sdk.close(), 'close');
  await server.connect(serverTransport);
  await sdk.connect(clientTransport);
  return { sdk, instructions: catalogue.surfaces.instructions };
}

for (const mode of ['local', 'box', 'experiment', 'fixture']) for (const route of ['client', 'shell']) for (const connectionMode of ['local-stdio', 'bridged']) {
  test(`${mode}/${route}/${connectionMode} serves the route's instructions and fixed launch sentences`, async t => {
    const { sdk, instructions } = await connect(t, mode, route, connectionMode);
    const availability = mode === 'box'
      ? ` ${route === 'shell' ? boxDescriptionAddition.en + ' ' : ''}${boxStorage.en} ${boxInstructions}`
      : route === 'shell' || connectionMode === 'bridged' ? ` ${restrictedInstructions}` : '';
    const noticeInstruction = mode === 'experiment' || mode === 'fixture'
      ? ` Mention this notice to the person once at the start: ${route === 'shell' ? boxNotice : notice}`
      : ' Mention the test-version notice returned by ' + (mode === 'local' && route === 'client' ? 'sekundanten_start' : 'describe_workspace_sek') + ' once at the start, in their announced language' +
        (mode === 'box' ? '.' : ', and state the version reported by sekundanten_start.');
    if (mode === 'box') {
      assert.match(sdk.getInstructions(), /study folder.*method support.*delivery log/);
      for (const tool of ['describe_workspace_sek', 'workspace_tree_sek', 'file_read_sek', ...methodTools]) assert.ok(sdk.getInstructions().includes(tool));
      assert.equal(sdk.getInstructions().endsWith(noticeInstruction + availability), true);
    } else assert.equal(sdk.getInstructions(), instructions + noticeInstruction + availability);
  });
}

for (const mode of ['local', 'box']) {
  test(`${mode} opening reply returns the exact notice and presents box storage once`, async t => {
    const { sdk } = await connect(t, mode);
    const result = await sdk.callTool({ name: mode === 'local' ? 'sekundanten_start' : 'describe_workspace_sek', arguments: {} });
    if (mode === 'box') {
      assert.deepEqual(result.structuredContent.notice, {
        sv: boxNotice, en: 'This is a test version of Sekundanten. It may change and contain faults.',
      });
      assert.deepEqual(result.structuredContent.dataLocationText, boxStorage);
      assert.equal(Object.hasOwn(result.structuredContent, 'message'), false);
    } else {
      assert.equal(result.structuredContent.notice, notice);
      assert.equal(result.structuredContent.message, undefined);
    }
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  });
}

test('sekundanten_start returns the exact notice in both reply surfaces and its schema', async t => {
  const { sdk } = await connect(t, 'local');
  assert.ok(sdk.getInstructions().includes(', and state the version reported by sekundanten_start.'));
  const result = await sdk.callTool({ name: 'sekundanten_start', arguments: {} });
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.notice, notice);
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  const tool = (await sdk.listTools()).tools.find(tool => tool.name === 'sekundanten_start');
  assert.equal(tool.outputSchema.properties.notice.type, 'string');
  assert.ok(tool.outputSchema.required.includes('notice'));
});


test('local start presents the fixed bilingual logging notice before a folder exists', async t => {
  const { sdk } = await connect(t, 'local');
  const reply = (await sdk.callTool({ name: 'sekundanten_start', arguments: {} })).structuredContent;
  for (const language of ['sv', 'en']) {
    assert.match(reply.loggingNotice[language], /_system\/logs/);
    assert.doesNotMatch(reply.loggingNotice[language], /1 MiB|jsonl/);
    assert.equal(reply.loggingNotice[language].split('. ').length, 4);
  }
  assert.match(reply.loggingNotice.en, /Successful reads of files or named folders log the workspace-relative path/);
  assert.match(reply.loggingNotice.en, /Refusals and errors log no file name/);
  assert.match(reply.loggingNotice.en, /do not put pupils’ names in file names/);
  assert.ok(reply.say.includes(reply.loggingNotice.sv));
  assert.ok(reply.say.includes(stateFolderNotice.sv));
  const description = reply;
  for (const [language,text] of Object.entries(description.dataLocationText)) {
    assert.ok(text.includes(stateFolderNotice[language]));
    assert.doesNotMatch(text,/XDG_CONFIG_HOME|SEKUNDANTEN_STATE_DIR|CONTRACT-v/);
  }
  const proposal = (await sdk.callTool({ name: 'init_workspace_sek', arguments: {} })).structuredContent;
  assert.deepEqual(proposal.loggingNotice, reply.loggingNotice);
});
