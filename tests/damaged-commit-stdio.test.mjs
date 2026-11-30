import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { snapshotWithoutCallLog } from './helpers.mjs';
import { setupStdio } from './setup-stdio-fixture.mjs';

test('real stdio fresh commit recognises a saved document with hand-damaged YAML without changing it',async t=>{
  const f=await setupStdio(t);await f.initialise();
  const saved=await f.call('own_work_create',{operationId:randomUUID(),title:'Fabricated damaged document',text:'Constructed retained text.\n'});
  assert.equal(saved.ok,true);
  const document=(await f.call('own_work_read',{target:saved.target})).document,path=join(f.root,saved.folder,saved.name);
  const original=await readFile(path,'utf8'),damaged=original.replace(/^title:.*$/m,'title: [');
  assert.notEqual(damaged,original);await writeFile(path,damaged);
  const before=await snapshotWithoutCallLog(f.root),listed=await f.call('own_work_list',{workspaceId:saved.target.workspaceId});
  assert.equal(listed.documents.find(row=>row.name===saved.name).editable,false);
  const read=await f.call('own_work_read',{target:saved.target});assert.equal(read.code,'UNREADABLE_DOCUMENT');
  const commit=await f.call('own_work_commit',{target:saved.target,operationId:randomUUID(),expectedRevision:document.revision,
    changes:{blocks:[{id:document.blocks[0].id,text:'Constructed replacement.'}]}});
  assert.equal(commit.code,'UNREADABLE_DOCUMENT');assert.equal(commit.effect,'none');
  assert.deepEqual(commit.personTexts,read.personTexts);assert.equal(commit.message,commit.personTexts.sv);
  assert.equal(await readFile(path,'utf8'),damaged);assert.deepEqual(await snapshotWithoutCallLog(f.root),before);
});
