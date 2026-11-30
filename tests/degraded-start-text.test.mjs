import assert from 'node:assert/strict';
import {test} from 'node:test';
import {rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {logFixture} from './log-fixture.mjs';
import {workspaceReadRef} from '../dist/workspace-read.js';

for(const language of ['sv','en'])test(`start describes surviving readable files truthfully in a degraded folder: ${language}`,async t=>{
  const f=await logFixture(t);await f.initialise();f.init.setPersonLanguage(language);
  await writeFile(join(f.root,'Eget material','Fixture.txt'),'Fabricated surviving bytes.');
  await rm(join(f.root,'portfolio'),{recursive:true});
  const start=await f.call('sekundanten_start');assert.equal(start.folder.binding,'bound-degraded');
  const text=start.say.join('\n');assert.doesNotMatch(text,/cannot read|kan inte läsa/);
  assert.match(text,language==='en'?/remain readable/:/går att läsa/);
  assert.match(text,language==='en'?/cannot save/:/inte spara/);
  assert.equal((await f.call('file_read_sek',{ref:workspaceReadRef('Eget material/Fixture.txt')})).ok,true);
});
