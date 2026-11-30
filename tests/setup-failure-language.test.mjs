import assert from 'node:assert/strict';
import { chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setupStdio } from './setup-stdio-fixture.mjs';

function setupFailure(reply,language,code){
  assert.equal(reply.ok,false);assert.equal(reply.code,code);assert.equal(reply.effect,'unknown');
  assert.ok(reply.personTexts?.sv);assert.ok(reply.personTexts?.en);
  assert.equal(reply.message,reply.personTexts[language]);
  assert.doesNotMatch(reply.personTexts.sv,/sparning|chatten/);
  assert.doesNotMatch(reply.personTexts.en,/\bsave\b|saving|chat/);
  assert.match(reply.personTexts.sv,/resultat.*inte.*bekräftas.*kontrollera.*mapp/is);
  assert.match(reply.personTexts.en,/outcome.*cannot.*confirm.*check.*folder/is);
}
async function call(peer,name,args){
  const result=await peer.client.callTool({name,arguments:args});
  return result.structuredContent??JSON.parse(result.content[0].text);
}

for(const language of ['sv','en']){
  test(`real stdio a refused setup with no effect gives ${language} access advice`,{skip:process.platform==='win32'?'POSIX permissions; Windows ACL checks run separately':false},async t=>{
    const f=await setupStdio(t),made=await f.initialise(),peer=await f.connect(language),directory=join(f.root,'min-riktning');
    await chmod(directory,0);
    try{
      const reply=await call(peer,'init_context_sek',{workspaceRef:made.workspace.ref,operationId:'a1d6d0da-7f1e-5523-b938-00525ae17dee'});
      assert.equal(reply.effect,'none');assert.equal(reply.message,reply.personTexts[language]);
      assert.match(reply.personTexts.sv,/inte ändrat något.*åtkomst/s);
      assert.match(reply.personTexts.en,/made no changes.*access/s);
    }finally{await chmod(directory,0o700);}
  });
  test(`real stdio read-only setup failure uses truthful ${language} setup advice`,{skip:process.platform==='win32'?'POSIX permissions; Windows ACL checks run separately':false},async t=>{
    const f=await setupStdio(t),peer=await f.connect(language);
    const proposal=await peer.call('init_workspace_sek',{location:f.root});await chmod(f.parent,0o500);
    try{setupFailure(await call(peer,'init_workspace_sek',{location:f.root,confirm:proposal.confirmation.token}),language,'UNKNOWN');}
    finally{await chmod(f.parent,0o700);}
  });
  test(`real stdio inaccessible settings parent gives ${language} setup advice for all four steps`,{skip:process.platform==='win32'?'POSIX permissions; Windows ACL checks run separately':false},async t=>{
    const f=await setupStdio(t),made=await f.initialise(),peer=await f.connect(language);
    await chmod(f.stateParent,0);
    try{
      for(const [name,args] of [
        ['init_workspace_sek',{location:f.root}],['upgrade_workspace_sek',{}],
        ['init_context_sek',{workspaceRef:made.workspace.ref,operationId:'c09ebeff-cbc1-5182-abde-dc50b0ccd768'}],
        ['init_course',{workspaceRef:made.workspace.ref,operationId:'03ce9b73-3413-542e-9a01-5c6b19244e65',name:'Fabricated course'}],
      ]){
        const reply=await call(peer,name,args);
        await t.test(name,()=>setupFailure(reply,language,'IO_ERROR'));
      }
    }finally{await chmod(f.stateParent,0o700);}
  });
}
