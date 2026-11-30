import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,lstat,rm,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {ElicitRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {fixture,cleanupAfterTest} from './helpers.mjs';

for(const outcome of ['decline','cancel','error','timeout','missing-content','unchecked']) test(`real stdio ${outcome} from an elicitation host falls back to single-use confirmation tokens`,async t=>{
  const f=await fixture();cleanupAfterTest(t,()=>rm(f.root,{recursive:true,force:true}));
  const allowed=join(f.root,'allowed'),location=join(allowed,'study');await mkdir(allowed);
  const preload=join(f.root,'question-timeout.mjs');
  await writeFile(preload, `const native=globalThis.setTimeout;globalThis.setTimeout=(fn,ms,...args)=>native(fn,ms===300000?100:ms,...args);`);
  let asked=0;
  const client=new Client({name:'fabricated-unanswered-host',version:'1'},{capabilities:{elicitation:{form:{}}}});
  cleanupAfterTest(t,()=>client.close(),'close');
  client.setRequestHandler(ElicitRequestSchema,async()=>{asked++;if(outcome==='error')throw Error('Fabricated host did not show a question.');if(outcome==='timeout') return await new Promise(resolve=>setTimeout(()=>resolve({action:'accept',content:{confirm:true}}),500));return outcome==='decline'?{action:'decline'}:outcome==='missing-content'?{action:'accept'}:outcome==='unchecked'?{action:'accept',content:{confirm:false}}:{action:'cancel'};});
  await client.connect(new StdioClientTransport({command:process.execPath,args:[...(outcome==='timeout'?['--import',pathToFileURL(preload).href]:[]),resolve('dist/index.js'),'--bundle',resolve('method-manifest.json'),'--workspace-parent',allowed,'--log-dir',f.logs],env:{...process.env,SEKUNDANTEN_STATE_DIR:join(f.root,'state')},stderr:'pipe'}));
  const call=async(name,args)=> (await client.callTool({name,arguments:args})).structuredContent;
  const proposal=await call('init_workspace_sek',{location});
  assert.equal(proposal.code,'NEEDS_CONFIRMATION');assert.equal(typeof proposal.confirmation?.token,'string');
  assert.match(proposal.personTexts.en,/No yes came through the app/);
  if(outcome==='timeout') await new Promise(resolve=>setTimeout(resolve,600));
  assert.equal(proposal.proposal.path,location);assert.deepEqual(proposal.created,[]);await assert.rejects(lstat(location),{code:'ENOENT'});
  assert.equal((await call('init_workspace_sek',{location,confirm:true})).code,'CONFIRMATION_TOKEN_REQUIRED');
  assert.equal((await call('init_workspace_sek',{location,confirm:false})).code,'DECLINED');
  const made=await call('init_workspace_sek',{location,confirm:proposal.confirmation.token});assert.equal(made.ok,true);assert.equal(made.confirmedBy,'token');
  for(const name of ['init_context_sek','init_course']){
    const request={workspaceRef:made.workspace.ref,operationId:randomUUID(),...(name==='init_course'?{name:'Fabricated course'}:{})};
    const reply=await call(name,request);assert.equal(reply.code,'NEEDS_CONFIRMATION',JSON.stringify(reply));
    assert.equal(typeof reply.confirmation?.token,'string');assert.deepEqual(reply.created,[]);
    assert.equal((await call(name,{...request,confirm:true})).code,'CONFIRMATION_TOKEN_REQUIRED');
    assert.equal((await call(name,{...request,confirm:false})).code,'DECLINED');
    const completed=await call(name,{...request,confirm:reply.confirmation.token});assert.equal(completed.ok,true);assert.equal(completed.confirmedBy,'token');
    if(name==='init_course') assert.equal((await call(name,{...request,name:'Another fabricated course',confirm:reply.confirmation.token})).code,'CONFIRMATION_INVALID');
  }
  assert.equal(asked,3,'No host question is retried instead of asking her directly');
});
