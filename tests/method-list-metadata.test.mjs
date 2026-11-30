import assert from 'node:assert/strict';
import { readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { loadCatalogue } from '../dist/catalogue.js';
import { componentFixture, cleanupAfterTest, checkoutDiagnostics, credentialEnvironment, expectedBody, fixture, hash, methodReply } from './helpers.mjs';

test('declaration filtering preserves discovery applicability and catalogue listing metadata', async t => {
  const f = await componentFixture();
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const catalogue = await loadCatalogue(f.path), discovery = catalogue.discover();
  assert.deepEqual(discovery.texts.map(text => text.id), ['foundation', 'entry']);
  assert.deepEqual(discovery.available.map(text => text.id), f.manifest.texts.slice(2).map(text => text.id));
  assert.deepEqual(catalogue.methodItems().map(text => text.id), f.manifest.texts.map(text => text.id));
  for (const id of f.sources.keys()) for (const list of [discovery.available, catalogue.methodItems()]) {
    const entry = list.find(text => text.id === id);
    assert.equal(entry.kind, 'component'); assert.equal(entry.summary, 'Fabricated component summary.');
    assert.equal(entry.status, 'draft'); assert.equal(entry.situation, 'Fabricated situation.');
    assert.equal(entry.not_when, 'Fabricated exclusion.'); assert.deepEqual(entry.exits, ['entry']);
    assert.equal(entry.method, id === 'reviewing-and-reworking-text' ? 'own' : 'none');
  }
});

for(const route of ['client','shell'])test(`first method lists omit delivery observations while full reads retain them over stdio: ${route}`,async t=>{
  const f=await fixture(),parent=await realpath(f.root),root=join(parent,'study'),state=join(parent,'state');
  cleanupAfterTest(t,()=>rm(parent,{recursive:true,force:true}));
  // A fabricated declared text reproduces the misleading observation without changing product sources or policy.
  f.manifest.deliveryPolicy='all-declared';
  const declaration=f.manifest.texts.find(text=>text.id==='part'),path=join(f.bundle,declaration.path);
  const reason='Fabricated record support is not implemented.';
  const source=(await readFile(path,'utf8')).replace('status: draft\n',`status: draft\nkind: method\nsummary: Fabricated method summary\ndelivery: blocked\ndelivery_reason: ${reason}\n`);
  await writeFile(path,source);declaration.sourceSha256=hash(source);declaration.delivery='blocked';declaration.reason=reason;await f.save();
  const init=await WorkspaceInit.configure(process.cwd(),parent,'fixture',{stateDir:state});
  const proposed=await init.run({location:root}),made=await init.run({location:root,confirm:proposed.confirmation.token});assert.equal(made.ok,true);
  const client=new Client({name:'fabricated-method-list-reader',version:'1'});
  cleanupAfterTest(t,()=>client.close(),'close');
  await client.connect(new StdioClientTransport({command:process.execPath,cwd:process.cwd(),stderr:'pipe',
    args:[resolve('dist/index.js'),'--bundle',f.path,'--workspace-parent',parent,'--client-label','fixture-method-list','--route',route,'--log-dir',await checkoutDiagnostics(t,'method-list')],
    env:{...process.env,...await credentialEnvironment(t),SEKUNDANTEN_STATE_DIR:state}}));
  const discovery=methodReply(await client.callTool({name:'support_discover',arguments:{}}));assert.equal(discovery.ok,true);
  const start=(await client.callTool({name:'sekundanten_start',arguments:{}})).structuredContent;
  let declarationClient=client;
  if(route==='client'){
    declarationClient=new Client({name:'fabricated-method-shell',version:'1'});
    cleanupAfterTest(t,()=>declarationClient.close(),'close');
    await declarationClient.connect(new StdioClientTransport({command:process.execPath,cwd:process.cwd(),stderr:'pipe',
      args:[resolve('dist/index.js'),'--bundle',f.path,'--workspace-parent',parent,'--client-label','fixture-method-shell','--route','shell','--log-dir',await checkoutDiagnostics(t,'method-shell')],
      env:{...process.env,...await credentialEnvironment(t),SEKUNDANTEN_STATE_DIR:state}}));
  }
  const describeReply=await declarationClient.callTool({name:'describe_workspace_sek',arguments:{}});
  const description=describeReply.structuredContent;
  assert.equal(describeReply.content[0].text,JSON.stringify(description));
  const items=description.components.find(component=>component.kind==='methods').items;
  assert.deepEqual(start.methods,discovery.available);
  assert.deepEqual(items.map(item=>item.id),f.manifest.texts.map(text=>text.id));
  for(const [name,rows] of [['discovery',discovery.available],['start',start.methods]]){
    assert.ok(rows.length>0,name);
    for(const row of rows)for(const key of ['delivery','delivery_reason'])assert.equal(Object.hasOwn(row,key),false,`${name}/${row.id}/${key}`);
    const part=rows.find(row=>row.id==='part');assert.equal(part.status,'draft');assert.equal(part.kind,'method');assert.equal(part.summary,'Fabricated method summary');
  }
  for(const row of items){
    assert.deepEqual(Object.keys(row).sort(),['id','label','version',...(row.group===undefined?[]:['group'])].sort());
    for(const key of ['id','label','version'])assert.equal(typeof row[key],'string');
  }
  assert.deepEqual(items.find(row=>row.id==='part'),{id:'part',label:'part',version:'1.0.0',group:'parent'});
  const args={id:'part',releaseIdentity:discovery.releaseIdentity};
  const read=methodReply(await client.callTool({name:'method_read_sek',arguments:args}));
  const prepared=methodReply(await client.callTool({name:'support_prepare',arguments:args}));
  assert.equal(read.ok,true);assert.equal(prepared.ok,true);assert.equal(read.texts.length,1);
  for(const text of [read.texts[0],prepared.texts.find(text=>text.id==='part')]){
    assert.equal(text.authored.delivery,'blocked');assert.equal(text.authored.delivery_reason,reason);
    assert.equal(text.authored.status,'draft');assert.equal(text.sourceSha256,declaration.sourceSha256);
  }
  assert.deepEqual(read.texts[0],prepared.texts.find(text=>text.id==='part'));
});

test('only public header fields reach full method reads and method lists', async t => {
  const f = await fixture(), state = join(f.root, 'state'), root = join(f.root, 'study');
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  f.manifest.deliveryPolicy = 'all-declared';
  const publicHeader = {
    kind: 'method', summary: 'Fabricated public summary.', status: 'draft',
    delivery: 'blocked', delivery_reason: 'Fabricated observation only.',
    situation: 'Fabricated situation.', not_when: 'Fabricated exclusion.',
    method: 'parent', method_version: '1.0.0', method_status: 'draft',
    method_texts: ['parent@1.0.0'], related_support: ['foundation'],
    tools: ['fabricated_tool'], exits: ['entry'],
  };
  const sources = new Map(), headers = new Map();
  for (const declaration of f.manifest.texts) {
    // Missing and malformed public fields must not acquire full-read defaults.
    const header = declaration.id === 'foundation' ? { status: 'draft' }
      : declaration.id === 'parent' ? { status: null, delivery: null } : publicHeader;
    const invalid = declaration.id === 'parent' ? { tools: ['valid', 42], summary: { private: 'PRIVATE_HEADER_SENTINEL' } } : {};
    const fields = { ...header, ...invalid, author: 'FABRICATED_AUTHOR_SENTINEL', private_field: { nested: 'PRIVATE_HEADER_SENTINEL' } };
    const path = join(f.bundle, declaration.path), original = await readFile(path, 'utf8');
    const source = original.replace('status: draft\n', Object.entries(fields).map(([key, value]) => `${key}: ${JSON.stringify(value)}\n`).join(''));
    await writeFile(path, source);
    declaration.sourceSha256 = hash(source);
    sources.set(declaration.id, source); headers.set(declaration.id, header);
  }
  await f.save();
  const catalogue = await loadCatalogue(f.path), discovery = catalogue.discover();
  assert.equal(catalogue.releaseIdentity, hash(await readFile(f.path)));
  const safe = (value, label) => {
    assert.doesNotMatch(JSON.stringify(value), /FABRICATED_AUTHOR_SENTINEL|PRIVATE_HEADER_SENTINEL|"author"|"private_field"/, label);
  };
  const full = (reply, label) => {
    safe(reply, label);
    for (const text of reply.texts) {
      assert.deepEqual(text.authored, headers.get(text.id), `${label}/${text.id}`);
      assert.equal(text.sourceSha256, hash(sources.get(text.id)));
      assert.equal(text.body, expectedBody(sources.get(text.id)));
      assert.equal(text.sha256, hash(text.body));
      assert.equal(text.bytes, Buffer.byteLength(text.body));
    }
  };
  const lists = (rows, label) => {
    safe(rows, label);
    for (const row of rows) for (const key of ['delivery', 'delivery_reason'])
      assert.equal(Object.hasOwn(row, key), false, `${label}/${row.id}/${key}`);
  };
  full(discovery, 'discover.texts'); lists(discovery.available, 'discovery.available');
  lists(catalogue.methodItems(), 'methodItems');
  assert.equal(catalogue.methodItems().find(item => item.id === 'foundation').kind, null);
  for (const declaration of f.manifest.texts) {
    const prepared = catalogue.prepare(declaration.id, catalogue.releaseIdentity);
    full(prepared, 'prepare.texts');
    assert.deepEqual(prepared.texts.map(text => text.id), declaration.id === 'part' || declaration.id === 'blocked'
      ? ['foundation', 'parent', declaration.id] : declaration.id === 'parent' ? ['foundation', 'parent'] : [declaration.id]);
    const read = catalogue.read(declaration.id, catalogue.releaseIdentity);
    full(read, 'read.texts');
    assert.deepEqual(read.relatedIds, [...new Set([...declaration.dependencies, ...(headers.get(declaration.id).exits ?? [])])]);
  }
  const init = await WorkspaceInit.configure(process.cwd(), f.root, 'fixture', { stateDir: state });
  const proposal = await init.run({ location: root });
  assert.equal((await init.run({ location: root, confirm: proposal.confirmation.token })).ok, true);
  for (const route of ['client', 'shell']) {
    const client = new Client({ name: 'fabricated-public-metadata-reader', version: '1' });
    cleanupAfterTest(t, () => client.close(), 'close');
    await client.connect(new StdioClientTransport({ command: process.execPath, cwd: process.cwd(), stderr: 'pipe',
      args: [resolve('dist/index.js'), '--bundle', f.path, '--workspace-parent', f.root, '--route', route,
        '--client-label', 'fixture-public-metadata', '--log-dir', await checkoutDiagnostics(t, 'public-metadata')],
      env: { ...process.env, ...await credentialEnvironment(t), SEKUNDANTEN_STATE_DIR: state } }));
    const discovered = methodReply(await client.callTool({ name: 'support_discover', arguments: {} }));
    assert.equal(discovered.ok, true); full(discovered, `${route}/discover`); lists(discovered.available, `${route}/available`);
    const args = { id: 'part', releaseIdentity: discovered.releaseIdentity };
    for (const name of ['support_prepare', 'method_read_sek']) {
      const reply = methodReply(await client.callTool({ name, arguments: args }));
      assert.equal(reply.ok, true); full(reply, `${route}/${name}`);
    }
    const start = (await client.callTool({ name: 'sekundanten_start', arguments: {} })).structuredContent;
    assert.equal(start.ok, true); lists(start.methods, `${route}/start.methods`);
    assert.deepEqual(start.methods, discovered.available);
    if (route === 'shell') {
      const description = (await client.callTool({ name: 'describe_workspace_sek', arguments: {} })).structuredContent;
      assert.equal(description.ok, true); safe(description, 'shell declaration');
      const items = description.components.find(component => component.kind === 'methods').items;
      assert.equal(items.length, f.manifest.texts.length); lists(items, 'shell method lists');
      for (const item of items) assert.deepEqual(Object.keys(item).sort(), ['id', 'label', 'version', ...(item.group === undefined ? [] : ['group'])].sort());
    }
    await client.close();
  }
});
