import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { chosenRootFixture,cleanupAfterTest,serviceEnvironment,credentialEnvironment,checkoutDiagnostics } from './helpers.mjs';

test('the guide-generated client and both declared local routes reconnect to the same confirmed folder',{timeout: testTime(60_000)},async t=>{
  const parent=await chosenRootFixture(t,'shared-entry'),location=join(parent,'study');
  const env={...await serviceEnvironment(t),...await credentialEnvironment(t)};
  const guide=await readFile('docs/TRIAL.md','utf8'),launch=guide.split('## Launch line')[1].split('```sh')[1].split('```')[0];
  const preset=launch.includes('--workspace-parent');
  const generated=JSON.parse((await promisify(execFile)(process.execPath,['tools/trial-client-entry.mjs',...preset?['--workspace-parent',parent]:[]],{env})).stdout).mcpServers.Sekundanten;
  const open=async(command,args)=>{
    const client=new Client({name:'fabricated-shared-entry',version:'1'});cleanupAfterTest(t,()=>client.close(),'close');
    await client.connect(new StdioClientTransport({command,args,env,cwd:process.cwd(),stderr:'pipe'}));
    return {client,call:async(name,args={})=>(await client.callTool({name,arguments:args})).structuredContent};
  };
  const first=await open(generated.command,generated.args);
  if(!preset){
    const proposed=await first.call('init_workspace_sek',{root:parent});assert.ok(proposed.confirmation?.token);
    await first.call('init_workspace_sek',{root:parent,confirm:proposed.confirmation.token});
  }
  const proposed=await first.call('init_workspace_sek',{location});assert.ok(proposed.confirmation?.token);
  const made=await first.call('init_workspace_sek',{location,confirm:proposed.confirmation.token});assert.equal(made.ok,true);
  await first.client.close();
  const declaration=JSON.parse(await readFile('ps-launch.json','utf8')),placement=declaration.placements[process.platform==='darwin'?'local-macos':process.platform==='win32'?'local-windows':'local'];
  for(const route of ['client','shell']){
    const logs=await checkoutDiagnostics(t,'shared-entry');
    const args=placement.routes[route].args.map(value=>value.replaceAll('{clientLabel}','fabricated-shared-entry').replaceAll('{logDir}',logs));
    const next=await open(process.execPath,args),described=await next.call(route==='client'?'sekundanten_start':'describe_workspace_sek');
    assert.equal(route==='client'?described.workspaceRef:described.workspace,made.workspace.ref,`${route}: generated and declared entry must share remembered root and workspace`);
    if(route==='shell')assert.equal(described.route,route);
    else assert.equal((await next.client.listTools()).tools.some(tool=>tool.name==='describe_workspace_sek'),false);
  }
});
