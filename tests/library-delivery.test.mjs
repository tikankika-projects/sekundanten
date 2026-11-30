import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, rm, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { componentDeclarationIds } from '../dist/component-declarations.js';
import { cleanupAfterTest, expectedBody, fixture, hash, methodReply } from './helpers.mjs';

test('production stdio tools list every inventory file and deliver method bodies without component declarations', async t => {
  const f = await fixture();
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const allowed = join(f.root, 'allowed'); await mkdir(allowed);
  const client = new Client({ name: 'fabricated-library-delivery-test', version: '1' });
  cleanupAfterTest(t, () => client.close(), 'close');
  await client.connect(new StdioClientTransport({ command: process.execPath,
    args: [resolve('dist/index.js'), '--bundle', resolve('method-manifest.json'), '--log-dir', f.logs, '--workspace-parent', allowed],
    env: { ...process.env, SEKUNDANTEN_STATE_DIR: join(f.root, 'state') }, stderr: 'pipe' }));
  const inventoryTools = (await client.listTools()).tools;
  const tools = inventoryTools.map(tool => tool.name);
  const discoverDescription = inventoryTools.find(tool => tool.name === 'support_discover').description;
  assert.match(discoverDescription, /Reading a listed component declaration returns the method texts it names, with the texts they depend on, without its own text\./);
  assert.doesNotMatch(discoverDescription, /Read one listed text with method_read_sek/);
  const prepareDescription = inventoryTools.find(tool => tool.name === 'support_prepare').description;
  assert.match(prepareDescription, /Obtain a declared method with its companions, or the method closure for a component declaration without declaration bodies/);
  assert.doesNotMatch(prepareDescription, /Obtain any declared method or component text with its declared parent and method-text companions/);
  assert.match(client.getInstructions(), /declared method closure for a component declaration without declaration bodies/);
  assert.doesNotMatch(client.getInstructions(), /method_read_sek returns exactly one requested text/);
  const location = join(allowed, 'study');
  const proposal = (await client.callTool({ name: 'init_workspace_sek', arguments: { location } })).structuredContent;
  assert.equal((await client.callTool({ name: 'init_workspace_sek', arguments: { location, confirm: proposal.confirmation.token } })).structuredContent.ok, true);
  const inventory = JSON.parse(await readFile('method-library-inventory.json', 'utf8'));
  const manifest = JSON.parse(await readFile('method-manifest.json', 'utf8'));
  const expectedIds = id => {
    const ids = new Set();
    const visit = id => {
      for (const dependency of manifest.texts.find(text => text.id === id).dependencies) visit(dependency);
      ids.add(id);
    };
    visit(id);
    return [...ids].filter(id => !componentDeclarationIds.includes(id));
  };
  const discovery = methodReply(await client.callTool({ name: 'support_discover', arguments: {} }));
  assert.equal(discovery.ok, true); assert.equal(discovery.deliveryPolicy, 'all-declared');
  assert.deepEqual(discovery.texts.map(text => text.id), ['foundation', 'entry']);
  assert.equal(discovery.available.length, inventory.fileCount - 2);
  const started = await client.callTool({ name: 'sekundanten_start', arguments: {} });
  assert.equal(started.isError, undefined);
  assert.deepEqual(started.structuredContent.methods, discovery.available);
  const absent = new Set(); let blockedInputs = 0, blockedRead = 0;
  for (const source of inventory.files) {
    const raw = await readFile(source.path, 'utf8');
    const authored = parse(/^---\r?\n([\s\S]*?)\r?\n---/.exec(raw)[1]);
    const declarationOnly = componentDeclarationIds.includes(authored.id);
    const declaration = manifest.texts.find(text => text.id === authored.id);
    if (authored.kind === 'component' && authored.delivery === 'blocked') blockedInputs++;
    const entry = discovery.available.find(text => text.id === authored.id);
    if (entry) {
      assert.equal(entry.kind, authored.kind); assert.equal(entry.summary, authored.summary);
      assert.equal(entry.status, authored.status);
      for (const key of ['delivery', 'delivery_reason']) assert.equal(Object.hasOwn(entry, key), false, authored.id + '/' + key);
      if (authored.kind === 'component') {
        assert.equal(entry.situation, authored.situation); assert.equal(entry.not_when, authored.not_when);
        assert.deepEqual(entry.tools, authored.tools); assert.deepEqual(entry.exits, authored.exits);
        if (Object.hasOwn(authored, 'tools')) {
          assert.ok(Array.isArray(entry.tools));
          for (const tool of entry.tools) if (!tools.includes(tool)) absent.add(tool);
        } else assert.equal(Object.hasOwn(entry, 'tools'), false, authored.id);
      }
    }
    for (const name of ['support_prepare', 'method_read_sek']) {
      const reply = methodReply(await client.callTool({ name, arguments: { id: authored.id, releaseIdentity: discovery.releaseIdentity } }));
      assert.equal(reply.ok, true, name + '/' + authored.id);
      if (name === 'method_read_sek') {
        assert.deepEqual(reply.texts.map(text => text.id), declarationOnly ? expectedIds(authored.id) : [authored.id]);
        assert.deepEqual(reply.relatedIds, [...new Set([...declaration.dependencies, ...(authored.exits ?? [])])]);
      } else assert.deepEqual(reply.texts.map(text => text.id), expectedIds(authored.id));
      assert.equal(reply.totalBytes, reply.texts.reduce((bytes, text) => bytes + text.bytes, 0));
      assert.equal(reply.texts.some(text => componentDeclarationIds.includes(text.id)), false);
      for (const emitted of reply.texts) {
        const input = inventory.files.find(source => source.path === manifest.texts.find(text => text.id === emitted.id).path);
        const sourceText = await readFile(input.path, 'utf8');
        assert.equal(emitted.sourceSha256, input.sha256);
        assert.equal(emitted.body, expectedBody(sourceText));
        assert.equal(emitted.sha256, hash(expectedBody(sourceText)));
        assert.equal(emitted.bytes, Buffer.byteLength(expectedBody(sourceText)));
      }
      const text = reply.texts.find(text => text.id === authored.id);
      if (declarationOnly) { assert.equal(text, undefined); continue; }
      assert.ok(text);
      assert.equal(text.sourceSha256, source.sha256); assert.equal(text.body, expectedBody(raw));
      const publicKeys = ['kind', 'summary', 'status', 'delivery', 'delivery_reason', 'situation', 'not_when',
        'method', 'method_version', 'method_status', 'method_texts', 'related_support', 'tools', 'exits'];
      assert.deepEqual(text.authored, Object.fromEntries(Object.entries(authored).filter(([key]) => publicKeys.includes(key))));
      if (name === 'method_read_sek' && text.authored.kind === 'component' && text.authored.delivery === 'blocked') blockedRead++;
    }
  }
  assert.equal(blockedInputs, inventory.files.some(source => Object.hasOwn(source.frontmatter, 'delivery')) ? 8 : 0,
    'The input inventory contains the expected authored blocked components.');
  assert.equal(blockedRead, inventory.files.some(source => Object.hasOwn(source.frontmatter, 'delivery')) ? 1 : 0);
  assert.equal(absent.size, inventory.files.some(source => Object.hasOwn(source.frontmatter, 'tools')) ? 7 : 0);
});
