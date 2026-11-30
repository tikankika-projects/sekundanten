import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {logFixture} from './log-fixture.mjs';
import {snapshotWithoutCallLog} from './helpers.mjs';

test('local method tools require a connected workspace and optional context never gates them',async t=>{
  const f=await logFixture(t), start=await f.call('sekundanten_start');
  assert.equal(start.folder.binding,'unbound');
  const before=await snapshotWithoutCallLog(f.allowed);
  for(let attempt=0;attempt<2;attempt++)for(const name of ['support_discover','support_prepare','method_read_sek']){
    const reply=await f.call(name,name==='support_discover'?{}:{id:'part',releaseIdentity:start.releaseIdentity});
    assert.equal(reply.ok,false);assert.equal(reply.code,'NOT_INITIALISED');assert.equal(reply.effect,'none');
    assert.match(reply.personTexts.sv,/mapp först/);assert.match(reply.personTexts.en,/folder first/);
    assert.match(reply.instructions,/init_workspace_sek/);assert.equal(reply.texts,undefined);assert.equal(reply.available,undefined);
  }
  assert.deepEqual(await snapshotWithoutCallLog(f.allowed),before);
  assert.equal(start.tools.support_discover,'after-folder');assert.equal((await f.sdk.listTools()).tools.some(tool=>tool.name==='describe_workspace_sek'),false);
  const no=await f.call('init_workspace_sek',{location:f.root,confirm:false});assert.equal(no.code,'DECLINED');
  assert.equal((await f.call('support_discover')).code,'NOT_INITIALISED');
  const made=await f.initialise();assert.equal(made.ok,true);
  const context=await f.call('init_context_sek',{workspaceRef:made.workspace.ref,operationId:randomUUID(),confirm:false});assert.equal(context.code,'DECLINED');
  for(const name of ['support_discover','support_prepare','method_read_sek'])assert.equal((await f.call(name,name==='support_discover'?{}:{id:'part',releaseIdentity:start.releaseIdentity})).ok,true);
});
