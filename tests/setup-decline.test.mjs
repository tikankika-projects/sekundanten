import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {WorkspaceInit} from '../dist/init-workspace.js';
import {logFixture} from './log-fixture.mjs';
import {snapshotWithoutCallLog} from './helpers.mjs';

test('explicit decline wording names the actual operation and offers another attempt', async t => {
  const f=await logFixture(t);
  const workspace=await f.init.run({location:f.root,confirm:false},{askHost:async()=> {throw Error('Must not ask the host');}});
  assert.equal(workspace.code,'DECLINED'); assert.match(workspace.personTexts.en,/workspace/);
  assert.match(workspace.personTexts.en,/ask.*again/i); assert.doesNotMatch(workspace.personTexts.en,/course|you.*declined/i);
  const made=await f.initialise();assert.equal(made.ok,true);
  const before=await snapshotWithoutCallLog(f.root);
  const context=await f.context.run(f.root,{workspaceRef:made.workspace.ref,operationId:randomUUID(),confirm:false},async()=> {throw Error('Must not ask the host');});
  const course=await f.courses.run(f.root,{workspaceRef:made.workspace.ref,operationId:randomUUID(),name:'Fabricated course',confirm:false},async()=> {throw Error('Must not ask the host');});
  for(const [reply,object] of [[context,/documents/],[course,/course/]]){
    assert.equal(reply.code,'DECLINED');assert.match(reply.personTexts.en,object);
    assert.match(reply.personTexts.en,/ask.*again/i);assert.match(reply.personTexts.sv,/be.*igen/i);
    assert.doesNotMatch(reply.personTexts.en,/you.*declined/i);
  }
  assert.deepEqual(await snapshotWithoutCallLog(f.root),before);
});

test('an explicitly declined inbox upgrade has upgrade wording rather than a course claim',async t=>{
  const f=await logFixture(t);
  f.init.config.layout.folders=f.init.config.layout.folders.filter(folder=>folder!=='Osorterat');delete f.init.config.layout.inbox;
  const made=await f.initialise();assert.equal(made.ok,true);
  const current=await WorkspaceInit.configure(process.cwd(),f.allowed,'current',{stateDir:f.init.config.stateDir});
  const reply=await current.upgrade(f.root,{confirm:false},async()=> {throw Error('Must not ask the host');});
  assert.equal(reply.code,'DECLINED');assert.match(reply.personTexts.en,/upgrade/);
  assert.match(reply.personTexts.en,/ask.*again/i);assert.doesNotMatch(reply.personTexts.en,/course/i);
});
