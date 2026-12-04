import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { mkdir, realpath, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { cleanupAfterTest, checkoutDiagnostics, fixture, drainStdioStderr } from './helpers.mjs';

export async function setupStdio(t) {
  const f=await fixture(),parent=await realpath(f.root),stateParent=join(parent,'settings'),state=join(stateParent,'state'),root=join(parent,'study');
  cleanupAfterTest(t,()=>rm(parent,{recursive:true,force:true}));
  await mkdir(stateParent);
  async function connect(language='sv',extra={}) {
    const client=new Client({name:'fabricated-setup-reader',version:'1'},{capabilities:{experimental:{'nova-ps-extension':{personLanguage:language}}}});
    const transport=new StdioClientTransport({command:process.execPath,cwd:process.cwd(),stderr:'pipe',
      args:[...(extra.import?['--import',pathToFileURL(extra.import).href]:[]),resolve('dist/index.js'),'--route',extra.route??'client',...(extra.readOnly ? ['--read-only','true'] : []),'--bundle',f.path,'--workspace-parent',extra.workspaceParent??parent,'--client-label','fixture-setup','--log-dir',await checkoutDiagnostics(t,'setup-stdio')],
      env:{...process.env,SEKUNDANTEN_STATE_DIR:state,...extra.env}});
    const stderr=drainStdioStderr(transport);
    cleanupAfterTest(t,async()=>{
      if(stderr().bytes)t.diagnostic(JSON.stringify({server:'setup-stdio',stderr:stderr()}));
      await client.close();
    },'close');
    await client.connect(transport);
    const call=async(name,args={})=>{
      const response=await client.callTool({name,arguments:args});
      assert.ok(response.structuredContent,`${name} uses its service envelope`);
      return response.structuredContent;
    };
    return {client,transport,call};
  }
  const peer=await connect();
  async function initialise() {
    const proposal=await peer.call('init_workspace_sek',{location:root});
    const made=await peer.call('init_workspace_sek',{location:root,confirm:proposal.confirmation.token});
    assert.equal(made.ok,true);return made;
  }
  return {f,parent,stateParent,state,root,connect,initialise,...peer};
}
