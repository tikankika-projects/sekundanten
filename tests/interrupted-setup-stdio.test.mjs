import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import { access, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { methodReply, snapshotWithoutCallLog } from './helpers.mjs';
import { setupStdio } from './setup-stdio-fixture.mjs';
import { validManifest } from '../vendor/ps-metadata-001/metadata.mjs';
import { workspaceResumeQuestion } from '../dist/person-texts.js';

test('real stdio incomplete-folder advice also stays true after a recorded folder is deleted',async t=>{
  const f=await setupStdio(t);await f.initialise();await rm(join(f.root,'portfolio'),{recursive:true});
  const before=await snapshotWithoutCallLog(f.root),reply=await f.call('init_workspace_sek',{location:f.root});
  assert.equal(reply.code,'PARTIAL');assert.equal(reply.step,'installed');assert.equal(reply.effect,'none');
  assert.match(reply.personTexts.sv,/inte färdig.*inte tagit bort.*annan plats/s);
  assert.match(reply.personTexts.en,/incomplete.*not removed.*different location/s);
  assert.doesNotMatch(reply.personTexts.en,/Files already created remain/);
  assert.equal(reply.message,reply.personTexts.sv);assert.deepEqual(await snapshotWithoutCallLog(f.root),before);
});

test('real SIGKILL after yes preserves the reservation and offers working setup choices in both languages',{timeout: testTime(30_000)},async t=>{
  const f=await setupStdio(t),preloader=join(f.parent,'hold-setup.mjs'),ready=join(f.parent,'ready');
  await writeFile(preloader,`
import {createRequire,syncBuiltinESMExports} from 'node:module';
import {join} from 'node:path';
const fs=createRequire(import.meta.url)('node:fs/promises'),mkdir=fs.mkdir;
fs.mkdir=async(path,...args)=>{
  const result=await mkdir(path,...args);
  if(String(path)===join(process.env.SEK_SETUP_ROOT,'mallar')){
    await fs.writeFile(process.env.SEK_SETUP_READY,'reserved');
    await new Promise(()=>{});
  }
  return result;
};syncBuiltinESMExports();
`);
  const killed=await f.connect('sv',{import:preloader,env:{SEK_SETUP_ROOT:f.root,SEK_SETUP_READY:ready}});
  const proposal=await killed.call('init_workspace_sek',{location:f.root});
  const pending=killed.call('init_workspace_sek',{location:f.root,confirm:proposal.confirmation.token}).then(()=>assert.fail('A killed process cannot finish setup'),()=>{});
  const deadline=Date.now()+testTime(10_000);
  while(true){try{await access(ready);break;}catch(error){if(error.code!=='ENOENT')throw error;assert.ok(Date.now()<deadline,'Confirmed setup reached the reservation');await pause(10);}}
  process.kill(killed.transport.pid,'SIGKILL');await pending;await killed.client.close();
  const reservation=await readFile(join(f.root,'.init-workspace-reservation.json'));
  assert.ok(reservation.length);const before=await snapshotWithoutCallLog(f.root);
  for(const language of ['sv','en']){
    const peer=await f.connect(language);
    for(let repeat=0;repeat<2;repeat++){
      const reply=await peer.call('init_workspace_sek',{location:f.root});
      assert.equal(reply.code,'PARTIAL');assert.equal(reply.effect,'none');
      assert.deepEqual(reply.personTexts,workspaceResumeQuestion);
      assert.equal(reply.message,reply.personTexts[language]);
      assert.match(reply.personTexts.sv,/avbröts.*slutföra.*Inget annat/s);
      assert.match(reply.personTexts.en,/interrupted.*finish.*Nothing else/s);
      assert.match(reply.confirmation.token,/^[A-Za-z0-9_-]{22}$/);
    }
    const methods=methodReply(await peer.client.callTool({name:'support_discover',arguments:{}}));
    assert.equal(methods.ok,false);assert.equal(methods.code,'NOT_INITIALISED');
  }
  assert.deepEqual(await snapshotWithoutCallLog(f.root),before);
  const peer=await f.connect('en'),other=join(f.parent,'different-study');
  const asked=await peer.call('init_workspace_sek',{location:other});assert.equal(asked.code,'NEEDS_CONFIRMATION');
  const created=await peer.call('init_workspace_sek',{location:other,confirm:asked.confirmation.token});assert.equal(created.ok,true);
  assert.equal(methodReply(await peer.client.callTool({name:'support_discover',arguments:{}})).ok,true);
  assert.equal((await peer.call('init_workspace_sek',{location:other})).alreadyInitialised,true);
  const second=join(f.parent,'another-complete-study');
  const newProposal=await peer.call('init_workspace_sek',{location:second});
  assert.equal((await peer.call('init_workspace_sek',{location:second,confirm:newProposal.confirmation.token})).ok,true);
  const existing=await peer.call('init_workspace_sek',{location:other});
  assert.equal(existing.ok,true);assert.equal(existing.pointer,'not-written');assert.ok(existing.confirmation?.token);
  const selected=await peer.call('init_workspace_sek',{location:other,confirm:existing.confirmation.token});
  assert.equal(selected.ok,true);assert.equal(selected.alreadyInitialised,true);assert.equal(selected.pointer,'written');
  assert.deepEqual(await snapshotWithoutCallLog(f.root),before);
  const resumed=await f.connect('en');
  const resumeOffer=await resumed.call('init_workspace_sek',{location:f.root});
  const finished=await resumed.call('init_workspace_sek',{location:f.root,confirm:resumeOffer.confirmation.token});
  assert.equal(finished.ok,true);assert.equal(finished.confirmedBy,'token');
  assert.deepEqual(await readFile(join(f.root,'.init-workspace-reservation.json')),reservation);
  assert.equal((await resumed.call('init_workspace_sek',{location:f.root})).alreadyInitialised,true);
});


test('real SIGKILL after the completion marker restores the missing manifest without a late setup event', { timeout: testTime(30000) }, async t => {
  const f = await setupStdio(t), preloader = join(f.parent, 'hold-manifest.mjs'), ready = join(f.parent, 'marker-ready');
  await writeFile(preloader, `import {WorkspaceInit} from ${JSON.stringify(new URL('../dist/init-workspace.js', import.meta.url).href)};
import {writeFile} from 'node:fs/promises';
const install=WorkspaceInit.prototype.installManifest;
WorkspaceInit.prototype.installManifest=async function(root,...args){
  if(root===process.env.SEK_SETUP_ROOT){await writeFile(process.env.SEK_SETUP_READY,'marker written');await new Promise(()=>{});}
  return install.call(this,root,...args);
};`);
  const victim = await f.connect('sv', { import: preloader, env: { SEK_SETUP_ROOT: f.root, SEK_SETUP_READY: ready } });
  const proposal = await victim.call('init_workspace_sek', { location: f.root });
  const pending = victim.call('init_workspace_sek', { location: f.root, confirm: proposal.confirmation.token })
    .then(() => assert.fail('The held manifest installation cannot finish'), () => {});
  const deadline = Date.now() + testTime(10000);
  for (;;) {
    try { await access(ready); break; }
    catch (error) { if (error.code !== 'ENOENT') throw error; assert.ok(Date.now() < deadline, 'Setup reached the completed marker'); await pause(10); }
  }
  await access(join(f.root, '.sekundanten.json'));
  process.kill(victim.transport.pid, 'SIGKILL'); await pending; await victim.client.close();
  const manifestPath = join(f.root, '_system/ps-manifest.json'), eventPath = join(f.root, '_system/logs/events.jsonl');
  await assert.rejects(readFile(manifestPath), { code: 'ENOENT' });
  await assert.rejects(readFile(eventPath), { code: 'ENOENT' });
  const unchanged = async () => (await snapshotWithoutCallLog(f.root)).filter(([path]) =>
    !['_system', '_system/logs', '_system/ps-manifest.json', '_system/ps-register.json'].includes(path));
  const before = await unchanged();
  const restored = await f.call('init_workspace_sek', { location: f.root });
  assert.equal(restored.ok, true, JSON.stringify(restored)); assert.equal(restored.alreadyInitialised, true);
  assert.deepEqual(restored.created, ['_system/ps-manifest.json']);
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  assert.equal(validManifest(manifest).valid, true);
  assert.deepEqual(await unchanged(), before);
  await assert.rejects(readFile(eventPath), { code: 'ENOENT' });
  const register = JSON.parse(await readFile(join(f.root, '_system/ps-register.json'), 'utf8'));
  assert.ok(register.some(row => row.manifest === manifest.id), 'A confirmed manifest publication refreshes the derived register');
  const retained = await snapshotWithoutCallLog(f.root);
  const repeat = await f.call('init_workspace_sek', { location: f.root });
  assert.equal(repeat.alreadyInitialised, true); assert.deepEqual(repeat.created, []);
  assert.deepEqual(await snapshotWithoutCallLog(f.root), retained);
});

test('a partial workspace without a manifest is left unchanged on the next setup call', async t => {
  const f = await setupStdio(t); await f.initialise();
  const path = join(f.root, '_system/ps-manifest.json');
  await rm(path); await rm(join(f.root, 'portfolio'), { recursive: true });
  const before = await snapshotWithoutCallLog(f.root), reply = await f.call('init_workspace_sek', { location: f.root });
  assert.equal(reply.code, 'PARTIAL'); assert.equal(reply.effect, 'none');
  assert.deepEqual(await snapshotWithoutCallLog(f.root), before);
  await assert.rejects(readFile(path), { code: 'ENOENT' });
});
