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

for (const language of ['sv', 'en']) test(`read-only start describes surviving reads and saving in the AI client: ${language}`, async t => {
  const { setupStdio } = await import('./setup-stdio-fixture.mjs');
  const { credentialEnvironment } = await import('./helpers.mjs');
  const f = await setupStdio(t); await f.initialise();
  const reader = await f.connect(language, { route: 'shell', readOnly: true, env: await credentialEnvironment(t) });
  await writeFile(join(f.root, 'Eget material', 'Fixture.txt'), 'Fabricated surviving bytes.');
  const bound = await reader.call('sekundanten_start');
  assert.match(bound.say[2], language === 'en' ? /saving happens in the AI client/i : /sparar i AI-klienten/);
  await rm(join(f.root, 'portfolio'), { recursive: true });
  const start = await reader.call('sekundanten_start');
  assert.equal(start.folder.binding, 'bound-degraded');
  const text = start.say.join(' ');
  assert.match(text, language === 'en' ? /remain readable/ : /går att läsa/);
  assert.match(text, language === 'en' ? /saving happens in the AI client/i : /sparar i AI-klienten/);
  assert.doesNotMatch(text, /can save|cannot save|before continuing to save|kan inte spara/);
  assert.equal((await reader.call('file_read_sek', { ref: workspaceReadRef('Eget material/Fixture.txt') })).ok, true);
});
