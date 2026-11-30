import { workspaceReadRef } from '../dist/workspace-read.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { logFixture } from './log-fixture.mjs';
import { snapshotWithoutCallLog } from './helpers.mjs';
import { samePath } from '../dist/platform.js';

const fs=createRequire(import.meta.url)('node:fs/promises');

for(const race of ['document','folder'])test(`NOT_SAVED settlement checks the final ${race} evidence under the writer lock`,{concurrency:false},async t=>{
  const f=await logFixture(t),made=await f.initialise();
  const saved=await f.call('own_work_create',{operationId:randomUUID(),title:'Fabricated settlement race',text:'Constructed original.\n'});
  const store=await OwnWorkStore.connectFolder(f.root,'Eget material',made.workspace.ref,phase=>{if(phase==='after_prepared')throw Error('Fabricated interruption');});
  const request={target:saved.target,operationId:randomUUID(),expectedRevision:saved.revision,changes:{properties:{set:{title:'Fabricated pending title'}}}};
  await assert.rejects(store.commit(request,'learner'),{effect:'unknown'});
  const folder=join(f.root,saved.folder),path=join(folder,saved.name),journal=join(f.root,'_system/own-work/journal',request.operationId+'.json');
  const document=await readFile(path),record=await readFile(journal),operation=JSON.parse(record);
  assert.equal(operation.state,'prepared');
  const originalIdentity=await fs.stat(folder,{bigint:true}),held=folder+'-before-race';
  const changed=Buffer.concat([document,Buffer.from('\n<!-- Constructed external edit -->\n')]);
  const release=await store.lock(),readdir=fs.readdir;let enumerations=0,injected=0,swapped=false;
  fs.readdir=async function(name,...args){
    const result=await readdir.call(this,name,...args);
    if(samePath(String(name),folder)&&++enumerations===2){
      injected++;
      if(race==='document')await fs.writeFile(path,changed);
      else{
        await fs.rename(folder,held);swapped=true;await fs.mkdir(folder,{mode:0o700});await fs.writeFile(path,document,{mode:0o600});
        const identity=await fs.stat(folder,{bigint:true});assert.notEqual(`${identity.dev}:${identity.ino}`,`${originalIdentity.dev}:${originalIdentity.ino}`);
      }
    }
    return result;
  };
  syncBuiltinESMExports();
  try{
    if(race==='document')assert.equal(await store.settleUnpublished(operation),undefined);
    else await assert.rejects(store.settleUnpublished(operation),{code:'WORKSPACE_BINDING_CHANGED'});
    assert.equal(injected,1,'The independent directory enumeration fault point was reached');
    assert.deepEqual(await readFile(path),race==='document'?changed:document);
    assert.deepEqual(await readFile(journal),record,'A race must not be recorded as NOT_SAVED');
  }finally{
    fs.readdir=readdir;syncBuiltinESMExports();
    try{if(swapped){await fs.rm(folder,{recursive:true,force:true});await fs.rename(held,folder);}}finally{await release();}
  }
});

test('a pending edit on one document leaves another document free and its pending history unchanged',async t=>{
  const f=await logFixture(t),made=await f.initialise();
  const create=title=>f.call('own_work_create',{operationId:randomUUID(),title,text:'Constructed original.\n'});
  const first=await create('Fabricated first'),second=await create('Fabricated second');
  const pending={target:first.target,operationId:randomUUID(),expectedRevision:first.revision,changes:{properties:{set:{title:'Fabricated pending'}}}};
  const interrupted=await OwnWorkStore.connectFolder(f.root,'Eget material',made.workspace.ref,phase=>{if(phase==='after_prepared')throw Error('Fabricated interruption');});
  await assert.rejects(interrupted.commit(pending,'learner'),{effect:'unknown'});
  const path=join(f.root,'_system/own-work/journal',pending.operationId+'.json'),history=await readFile(path);
  const firstPath=join(f.root,first.folder,first.name),firstBytes=await readFile(firstPath);
  const changed=await f.call('own_work_commit',{target:second.target,operationId:randomUUID(),expectedRevision:second.revision,changes:{properties:{set:{title:'Fabricated second changed'}}}});
  assert.equal(changed.state,'confirmed');assert.equal(changed.ok,true);
  assert.equal((await f.call('own_work_read',{target:second.target})).document.properties.title,'Fabricated second changed');
  assert.equal((await f.call('own_work_operation_read',{target:first.target,operationId:pending.operationId})).state,'unknown');
  assert.deepEqual(await readFile(firstPath),firstBytes);assert.deepEqual(await readFile(path),history);
});

test('one identifier shared by a confirmed text and import stays unknown without changing either history',async t=>{
  const f=await logFixture(t);await f.initialise();const operationId=randomUUID();
  assert.equal((await f.call('own_work_create',{operationId,title:'Fabricated same identifier',text:'Constructed saved text.\n'})).state,'confirmed');
  const inbox={addTarget:workspaceReadRef(f.init.config.layout.inbox)};
  const imported=await f.call('material_add_sek',{operationId,under:inbox.addTarget,name:'Fabricated.txt',content:Buffer.from('Constructed import.\n').toString('base64'),mediaType:'text/plain'});
  assert.equal(imported.receipt.outcome,'confirmed');
  const before=await snapshotWithoutCallLog(f.root);
  const reply=await f.call('operation_lookup_sek',{operationId});
  assert.equal(reply.ok,false);assert.equal(reply.code,'UNKNOWN');assert.equal(reply.effect,'unknown');
  assert.equal(Object.hasOwn(reply,'receipt'),false);assert.ok(reply.personTexts.sv);assert.ok(reply.personTexts.en);
  assert.deepEqual(await snapshotWithoutCallLog(f.root),before);
});
