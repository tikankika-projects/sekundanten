import assert from 'node:assert/strict';
import { chmod, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setupStdio } from './setup-stdio-fixture.mjs';

test('real stdio start offers direction only while its documents are known to be missing',async t=>{
  const f=await setupStdio(t),made=await f.initialise();
  const offer=async call=>{
    const start=await call('sekundanten_start');
    assert.match(start.instructions,/next step is init_context_sek/);
    assert.match(start.say.join(' '),/Nästa steg är att gå igenom Min riktning/);
  };
  await offer(f.call);
  const args={workspaceRef:made.workspace.ref,operationId:'52228eb0-d5bd-5303-b50c-8721b8103134'};
  assert.equal((await f.call('init_context_sek',{...args,confirm:false})).ok,false);
  const later=await f.connect();await offer(later.call); // A refusal is not stored across chats.
  const asked=await later.call('init_context_sek',args);
  const created=await later.call('init_context_sek',{...args,confirm:asked.confirmation.token});
  assert.equal(created.ok,true);assert.equal(created.completeness.state,'draft');
  const paths=['kontext.md','manifest.md'].map(name=>join(f.root,'min-riktning',name));
  const before=await Promise.all(paths.map(path=>readFile(path)));
  for(const language of ['sv','en']){
    const next=await f.connect(language),start=await next.call('sekundanten_start');
    assert.doesNotMatch(start.instructions,/init_context_sek/);
    assert.doesNotMatch(start.say.join(' '),/Nästa steg.*Min riktning|next step.*My direction/);
    assert.match(start.say[3],language==='sv'?/båda dokumenten.*finns/:/both My direction documents.*there/);
  }
  assert.deepEqual(await Promise.all(paths.map(path=>readFile(path))),before);
  await rm(paths[1]);await offer(later.call);
  await writeFile(paths[1],before[1]);
  if(process.platform!=='win32'){
    const directory=join(f.root,'min-riktning');await chmod(directory,0);
    try{
      const start=await later.call('sekundanten_start');
      assert.equal(start.folder.binding,'bound-degraded');
      assert.doesNotMatch(start.instructions,/init_context_sek/,JSON.stringify(start));
      assert.match(start.instructions,/cannot determine/i);
      assert.match(start.say.join(' '),/kan inte avgöra/);
      assert.doesNotMatch(start.say.join(' '),/Nästa steg.*Min riktning/);
      // A fresh connection cannot bind this unreadable workspace: folder setup comes first.
      const fresh=await f.connect(),unbound=await fresh.call('sekundanten_start');
      assert.equal(unbound.folder.binding,'unbound');
      assert.match(unbound.instructions,/first step is init_workspace_sek/);
      assert.doesNotMatch(unbound.say.join(' '),/Min riktning|My direction/);
    }finally{await chmod(directory,0o700);}
  }
});
