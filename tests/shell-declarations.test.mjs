import { cleanupAfterTest } from './helpers.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { resolve } from 'node:path';
import { personViewEvidence } from './contract-processes/amendment019.mjs';
import { serviceEnvironment, checkoutDiagnostics, credentialEnvironment } from './helpers.mjs';
import { stateFolderNotice } from '../dist/person-texts.js';

for (const mode of ['local', 'box', 'reader']) for (const personLanguage of [null, 'en', 'EN', 'sv-SE', 'x-private', 'i-klingon', 'en-GB-oed']) {
  test(`shell declarations in ${mode} echo explicit language ${personLanguage} with amendment 0.0.45`, async t => {
    const client = new Client({ name: 'fabricated-declaration-proof', version: '1' }, {
      capabilities: { experimental: { 'nova-ps-extension': { personLanguage } } },
    });
    cleanupAfterTest(t, () => client.close(), 'close');
    await client.connect(new StdioClientTransport({ command: process.execPath,
      args: [resolve('dist/index.js'), '--route', 'shell', '--mode', mode === 'reader' ? 'local' : mode, ...(mode === 'reader' ? ['--read-only', 'true'] : []), '--client-label', 'fixture-declarations', '--bundle', resolve('method-manifest.json'),
        '--log-dir', await checkoutDiagnostics(t, 'declarations')], env: { ...await serviceEnvironment(t), ...await credentialEnvironment(t) }, stderr: 'pipe' }));
    const reply = (await client.callTool({ name: 'describe_workspace_sek', arguments: {} })).structuredContent;
    assert.equal(reply.personLanguage, personLanguage);
    assert.match(client.getInstructions(), /notice returned by describe_workspace_sek/);
    assert.doesNotMatch(client.getInstructions(), /Mention this notice to the person once at the start: Det här är en testversion/);
    const selectedLanguage = personLanguage?.toLowerCase() === 'en' ? 'en' : 'sv';
    assert.equal(reply.language, selectedLanguage);
    assert.match(mode === 'box' ? reply.notice[selectedLanguage] : reply.notice, selectedLanguage === 'en' ? /This is a test version/ : /Det här är en testversion/);
    if (mode !== 'box') {
    const start = (await client.callTool({ name: 'sekundanten_start', arguments: {} })).structuredContent;
    assert.equal(start.notice, reply.notice);
    assert.equal(start.say[0], reply.notice);
    assert.equal(start.say[1], `Version ${client.getServerVersion().version}.`);
    const startTool = (await client.listTools()).tools.find(tool => tool.name === 'sekundanten_start');
    assert.match(startTool.description, /test-version notice.*first two say lines/i);
    assert.match(start.say[2], selectedLanguage === 'en' ? /no folder connected/ : /ingen mapp ansluten/);
    assert.equal(start.say[3], selectedLanguage === 'en' ? 'Sekundanten needs a folder first. Connect or create it before using the method support. Nothing has changed.' : 'Sekundanten behöver en mapp först. Anslut eller skapa den innan du använder metodstödet. Inget har ändrats.');
    assert.match(start.say[4], selectedLanguage === 'en'
      ? /^In the study folder’s _system\/logs, Sekundanten logs which tools are used and when\./
      : /^I studiemappens _system\/logs loggar Sekundanten vilka verktyg som används och när\./);
    assert.equal(start.say[5],stateFolderNotice[selectedLanguage]);
    }
    assert.equal(reply.declareAmendment, '0.0.45');
    assert.equal(reply.serviceMode, 'ordinary');
    assert.equal(personViewEvidence(reply, reply).firstSentence,
      mode === 'box' ? reply.description[selectedLanguage] : reply.personTexts.workspaceNotSetUp[selectedLanguage]);
    assert.deepEqual(reply.gate, { running: false });
    assert.deepEqual(reply.catalogue, { complete: true, nextCursor: null });
    for (const key of ['serviceName', 'description', 'dataLocationText', 'authenticationText', 'summary'])
      for (const language of ['sv', 'en']) assert.equal(typeof reply[key][language], 'string', `${key}.${language}`);
    if (mode === 'box') {
      const courses = reply.navigation.items.find(item => item.componentId === 'courses');
      assert.ok(courses);
      assert.deepEqual(reply.navigation.order, [courses.id,
        ...reply.navigation.items.filter(item => item !== courses).map(item => item.id)]);
    } else assert.equal(reply.navigation.order, null);
    for (const item of reply.navigation.items)
      assert.ok(reply.scopes.some(scope => scope.ref === item.scopeRef));
    const tools = (await client.listTools()).tools;
    for (const action of reply.actions) {
      assert.equal(action.kind, action.name === 'method.read' ? 'operation' : 'read');
      if (action.name === 'method.read') assert.deepEqual(action.label, {
        sv: 'Läs metodstöd och logga leveransen', en: 'Read method support and log the delivery',
      });
      const tool = tools.find(tool => tool.name === action.tool);
      assert.ok(tool, action.name);
      assert.equal(action.inputSchema.type, 'object');
      for (const key of Object.keys(action.inputSchema.properties)) assert.ok(Object.hasOwn(tool.inputSchema.properties, key));
    }
    assert.ok(reply.actions.some(action => action.tool === 'workspace_tree_sek'));
    assert.equal(reply.actions.some(action => action.tool === 'method_read_sek'), true);
    if (mode === 'reader') {
      assert.equal(reply.readOnly, true);
      assert.match(reply.description.en, /saving happens in the AI client/i);
      assert.match(reply.dataLocationText.en, /call log.*method-delivery log/);
    }
    const workspace = reply.scopes.find(scope => scope.ref === 'scope:workspace');
    assert.deepEqual(workspace.label, { sv: 'Studiemappen', en: 'Study folder' });
    assert.deepEqual(reply.scopes.find(scope => scope.ref === 'scope:methods').label,
      { sv: 'Teori', en: 'Theory' });
    assert.equal(typeof workspace.listing.order.sv, 'string');
    for (const component of reply.components.filter(component => component.folder)) {
      assert.equal(typeof component.stateLabel.sv, 'string');
      assert.equal(component.links[0].rel, 'folder');
      assert.equal(typeof component.links[0].ref, 'string');
    }
    if (mode === 'local') {
      const setupClient = new Client({ name: 'fabricated-client-setup', version: '1' }, {
        capabilities: { experimental: { 'nova-ps-extension': { personLanguage } } },
      });
      cleanupAfterTest(t, () => setupClient.close(), 'close');
      await setupClient.connect(new StdioClientTransport({ command: process.execPath,
        args: [resolve('dist/index.js'), '--route', 'client', '--mode', 'local', '--bundle', resolve('method-manifest.json'),
          '--log-dir', await checkoutDiagnostics(t, 'client-language')], env: await serviceEnvironment(t), stderr: 'pipe' }));
      const init = (await setupClient.callTool({ name: 'init_workspace_sek', arguments: {} })).structuredContent;
      assert.equal(init.personLanguage, personLanguage);
      assert.equal(init.language, selectedLanguage);
    }
  });
}
