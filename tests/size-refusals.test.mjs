import { workspaceReadRef } from '../dist/workspace-read.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { readFile, realpath, rm } from 'node:fs/promises';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { cleanupAfterTest, checkoutDiagnostics, fixture, snapshotWithoutCallLog } from './helpers.mjs';

async function connect(t) {
  const f=await fixture(),parent=await realpath(f.root),client=new Client({name:'fabricated-size-reader',version:'1'});
  cleanupAfterTest(t,()=>client.close(),'close');cleanupAfterTest(t,()=>rm(parent,{recursive:true,force:true}));
  await client.connect(new StdioClientTransport({command:process.execPath,cwd:process.cwd(),stderr:'pipe',
    args:[resolve('dist/index.js'),'--bundle',f.path,'--workspace-parent',parent,'--client-label','fixture-size','--log-dir',await checkoutDiagnostics(t,'size')],
    env:{...process.env,SEKUNDANTEN_STATE_DIR:join(parent,'state')}}));
  const call=async(name,args={})=>{
    const reply=await client.callTool({name,arguments:args});assert.ok(reply.structuredContent,'Size refusals use the service envelope');return reply.structuredContent;
  };
  const root=join(parent,'study'),asked=await call('init_workspace_sek',{location:root});
  const made=await call('init_workspace_sek',{location:root,confirm:asked.confirmation.token});assert.equal(made.ok,true);
  return {client,call,root,workspace:made.workspace.ref};
}

test('real stdio imports at the byte limit work and every larger payload gives size advice',async t=>{
  const f=await connect(t);
  const inbox={addTarget:workspaceReadRef('Osorterat')};
  const request=bytes=>({operationId:randomUUID(),under:inbox.addTarget,name:'Fabricated.txt',mediaType:'text/plain',content:bytes.toString('base64')});
  assert.equal((await f.call('material_add_sek',request(Buffer.alloc(1024*1024,65)))).ok,true);
  const before=await snapshotWithoutCallLog(join(f.root,'Osorterat'));
  for(const extra of [1,2,3,4096,1024*1024]){
    const reply=await f.call('material_add_sek',request(Buffer.alloc(1024*1024+extra,65)));
    assert.equal(reply.ok,false);assert.equal(reply.code,'TOO_LARGE',`extra bytes: ${extra}`);assert.equal(reply.effect,'none');
    assert.match(reply.personTexts.sv,/1 MiB.*Osorterat/);assert.match(reply.personTexts.en,/1 MiB.*Osorterat/);
    assert.equal(reply.personView.firstSentence,'/personTexts');
    assert.deepEqual(await snapshotWithoutCallLog(join(f.root,'Osorterat')),before);
  }
  const ordinary=await f.call('material_add_sek',request(Buffer.from('Constructed')));
  assert.equal(ordinary.ok,true,'The connection still accepts ordinary small imports');
  const invalid=await f.call('material_add_sek',{...request(Buffer.from('Constructed')),content:'not strict base64'});
  assert.equal(invalid.code,'INVALID_INPUT');assert.equal(invalid.effect,'none');
});

test('real stdio oversized creations give document-size advice and preserve the folder',async t=>{
  const f=await connect(t),before=await snapshotWithoutCallLog(join(f.root,'Eget material'));
  for(const text of ['x'.repeat(300_000),'å'.repeat(150_000)]){
    const reply=await f.call('own_work_create',{operationId:randomUUID(),title:'Fabricated large text',text});
    assert.equal(reply.ok,false);assert.equal(reply.code,'DOCUMENT_TOO_LARGE');assert.equal(reply.effect,'none');
    for(const language of ['sv','en'])assert.match(reply.personTexts[language],/256 KiB/);
    assert.equal(reply.personView.firstSentence,'/personTexts');
    assert.deepEqual(await snapshotWithoutCallLog(join(f.root,'Eget material')),before);
  }
});

test('real stdio oversized edits reach the service size refusal and keep the saved document',async t=>{
  const f=await connect(t),saved=await f.call('own_work_create',{operationId:randomUUID(),title:'Fabricated retained text',text:'Constructed retained text.\n'});
  const read=(await f.call('own_work_read',{target:saved.target})).document;
  const path=join(f.root,saved.folder,saved.name),before=await readFile(path);
  const tool=(await f.client.listTools()).tools.find(tool=>tool.name==='own_work_commit');
  assert.equal(tool.inputSchema.properties.changes.properties.blocks.items.properties.text.maxLength,262_144,'The declared text limit stays available to readers');
  for(const [text,code] of [['x'.repeat(300_000),'DOCUMENT_TOO_LARGE'],['å'.repeat(150_000),'DOCUMENT_TOO_LARGE'],['x'.repeat(600_000),'REQUEST_TOO_LARGE']]){
    const operationId=randomUUID(),reply=await f.call('own_work_commit',{target:saved.target,operationId,expectedRevision:read.revision,
      changes:{blocks:[{id:read.blocks[0].id,text}]}});
    assert.equal(reply.ok,false);assert.equal(reply.code,code);assert.equal(reply.effect,'none');
    assert.equal(reply.personView.firstSentence,'/personTexts');assert.ok(reply.personTexts.sv);assert.ok(reply.personTexts.en);
    if(code==='DOCUMENT_TOO_LARGE')for(const language of ['sv','en'])assert.match(reply.personTexts[language],/256 KiB/);
    assert.deepEqual(await readFile(path),before);
    const history=await f.call('own_work_operation_read',{target:saved.target,operationId});assert.equal(history.state,'refused');assert.equal(history.code,code);
  }
  assert.equal((await f.call('operation_lookup_sek',{operationId:saved.operationId})).state,'confirmed');
});
