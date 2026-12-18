import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import * as texts from '../dist/person-texts.js';
import { boxStorage } from '../dist/notes-texts.js';
import { serviceIntroduction, ownWorkCreateAction } from '../dist/shell-declarations.js';
import { logFixture } from './log-fixture.mjs';
import { snapshot, snapshotWithoutCallLog } from './helpers.mjs';
import { operationLookup } from '../dist/operation-lookup.js';
import { initWorkspace } from '../vendor/init-basis/basis.mjs';

const resumeQuestion = {
  sv: 'Installationen av studiemappen avbröts. Ska Sekundanten slutföra den? Inget annat i mappen ändras.',
  en: 'Setting up the study folder was interrupted. Should Sekundanten finish it? Nothing else in the folder changes.',
};

async function interruptedSetUp(f) {
  const source = join(f.allowed, 'fabricated-source.md');
  await writeFile(source, '# Fabricated set-up source\n');
  f.init.config.layout.files = f.init.config.layout.files.map(file => ({ ...file, source }));
  const interrupted = await initWorkspace(f.init.config, { location: f.root }, {
    askHost: async () => 'accept',
    afterStep: step => { if (step === `file:${f.init.config.layout.files[0].path}`) throw Error('Fabricated interruption'); },
  });
  assert.equal(interrupted.code, 'PARTIAL');
}

for (const language of ['sv', 'en']) {
  test(`resume wording keeps the basis offer and token: ${language}`, async t => {
    const f = await logFixture(t, { personLanguage: language });
    await interruptedSetUp(f);
    const before = await snapshot(f.root), basis = f.init.basis;
    let offered;
    f.init.basis = { ...basis, async initWorkspace(...args) { return offered = await basis.initWorkspace(...args); } };
    const reply = await f.call('init_workspace_sek', { location: f.root });
    assert.equal(reply.code, 'PARTIAL'); assert.equal(reply.effect, 'none');
    assert.match(reply.confirmation.token, /^[A-Za-z0-9_-]{22}$/);
    assert.deepEqual(reply.confirmation, offered.confirmation);
    assert.deepEqual(reply.workspace, offered.workspace); assert.equal(reply.step, offered.step);
    assert.deepEqual(reply.personTexts, resumeQuestion); assert.equal(reply.message, resumeQuestion[language]);
    assert.deepEqual(await snapshot(f.root), before);
  });

  test(`resume wording survives a host decline and fallback-token yes: ${language}`, async t => {
    const questions = [];
    const f = await logFixture(t, { personLanguage: language, elicitation: request => {
      questions.push(request.params.message); return { action: 'decline' };
    } });
    await interruptedSetUp(f);
    const before = await snapshot(f.root);
    const declined = await f.call('init_workspace_sek', { location: f.root });
    assert.equal(declined.code, 'PARTIAL'); assert.equal(declined.effect, 'none');
    assert.deepEqual(declined.personTexts, resumeQuestion); assert.equal(declined.message, resumeQuestion[language]);
    assert.match(declined.confirmation.token, /^[A-Za-z0-9_-]{22}$/);
    assert.deepEqual(questions, [`${resumeQuestion[language]}: ${f.root}`]);
    assert.deepEqual(await snapshot(f.root), before);
    const finished = await f.call('init_workspace_sek', { location: f.root, confirm: declined.confirmation.token });
    assert.equal(finished.ok, true); assert.equal(finished.confirmedBy, 'token');
    assert.equal(questions.length, 1);
  });

  test(`unprovable interrupted set-up keeps the refusal wording: ${language}`, async t => {
    const f = await logFixture(t, { personLanguage: language });
    await interruptedSetUp(f); await writeFile(join(f.root, 'foreign.txt'), 'Fabricated foreign file.\n');
    const before = await snapshot(f.root), reply = await f.call('init_workspace_sek', { location: f.root });
    assert.equal(reply.code, 'PARTIAL'); assert.equal(reply.effect, 'none'); assert.equal(reply.confirmation, undefined);
    assert.deepEqual(reply.personTexts, texts.incompleteWorkspaceSetup);
    assert.equal(reply.message, texts.incompleteWorkspaceSetup[language]);
    assert.match(reply.personTexts.sv, /Sekundanten fortsätter inte installationen där\./);
    assert.match(reply.personTexts.en, /Sekundanten will not continue the installation there\./);
    assert.deepEqual(await snapshot(f.root), before);
  });
}

test('storage wording explains AI-understood authorship, save choice, neighbouring file and incomplete hand-edit logging plainly', () => {
  const { sv, en } = serviceIntroduction.dataLocationText;
  assert.match(sv, /AI:ns uppfattning.*vem som skrivit varje textdel.*källor.*inget bevis/);
  assert.match(en, /AI’s understanding.*who wrote each passage.*sources.*not proof/);
  assert.match(sv, /sparar när AI:n säger.*valt att spara.*utan ny fråga/);
  assert.match(en, /saves when the AI says you decided.*without asking again/);
  assert.match(sv, /normalt.*fil bredvid.*\.ps\.json.*tidpunkt.*fingeravtryck.*inget innehåll/);
  assert.match(en, /normally.*file beside.*\.ps\.json.*time added.*fingerprint.*no content/);
  assert.match(sv, /Handändringar loggas vid en senare sparning, ibland inte alls/);
  assert.match(en, /Hand edits are logged at a later save, sometimes not at all/);
  for (const text of [sv, en]) {
    assert.ok(text.length <= 1400, 'Keep the explanation close to the preceding 1254/1317-character wording');
    assert.doesNotMatch(text.replaceAll('.ps.json', ''), /\b(?:ps|stated|parts|sidecar|register|hash)\b/i);
  }
});

test('a missing document after a confirmed save never claims there was no known save',async t=>{
  const f=await logFixture(t);await f.initialise();
  const operationId=randomUUID(),saved=await f.call('own_work_create',{operationId,title:'Fabricated deleted document',text:'Constructed retained text.\n'});
  assert.equal(saved.state,'confirmed');await rm(join(f.root,saved.folder,saved.name));
  const before=await snapshotWithoutCallLog(f.root),replies=[];
  for(const id of [operationId,randomUUID()]){
    const reply=await f.call('operation_lookup_sek',{operationId:id});replies.push(reply);
    assert.equal(reply.code,'NOT_FOUND');assert.equal(reply.effect,'none');
    for(const language of ['sv','en'])assert.doesNotMatch(reply.personTexts[language],/\bid\b|id:t/);
    assert.doesNotMatch(reply.personTexts.en,/No save is known/);assert.doesNotMatch(reply.personTexts.sv,/Ingen sparning är känd/);
    assert.match(reply.personTexts.en,/save cannot be found.*Look in your study folder/s);
    assert.match(reply.personTexts.sv,/Den sparningen går inte att hitta.*Titta i din studiemapp/s);
  }
  assert.deepEqual(replies[0].personTexts,replies[1].personTexts,'Absent save evidence has no history discriminator');
  assert.deepEqual(await snapshotWithoutCallLog(f.root),before);
});

test('a read outside the connected workspace gives an actionable read refusal',async t=>{
  const f=await logFixture(t);await f.initialise();
  const before=await snapshotWithoutCallLog(f.root);
  const reply=await f.call('own_work_read',{target:{serviceId:'sekundanten',workspaceId:randomUUID(),objectId:randomUUID()}});
  assert.equal(reply.ok,false);assert.equal(reply.code,'SCOPE_MISMATCH');assert.equal(reply.effect,'none');
  assert.doesNotMatch(reply.personTexts.en,/change the file|Read the file/);
  assert.doesNotMatch(reply.personTexts.sv,/ändra filen|Läs filen/);
  assert.match(reply.personTexts.en,/connected study folder.*listed/s);assert.match(reply.personTexts.sv,/anslutna studiemapp.*listan/s);
  assert.deepEqual(reply.personTexts,(await f.describe()).personTexts.codes.SCOPE_MISMATCH);
  assert.deepEqual(await snapshotWithoutCallLog(f.root),before);
});

for(const personLanguage of ['sv','en'])test(`course refusals use supplied words in her language: ${personLanguage}`,async t=>{
  const f=await logFixture(t,{personLanguage});
  const check=async(args,code)=>{
    const before=await snapshotWithoutCallLog(f.allowed),reply=await f.call('init_course',args);
    assert.equal(reply.ok,false);assert.equal(reply.code,code);assert.equal(reply.effect,'none');
    assert.ok(reply.personTexts?.sv?.trim());assert.ok(reply.personTexts?.en?.trim());
    assert.equal(reply.message,reply.personTexts[personLanguage]);assert.equal(reply.personView.firstSentence,'/personTexts');
    assert.deepEqual(await snapshotWithoutCallLog(f.allowed),before);return reply;
  };
  await check({workspaceRef:'workspace:fabricated',operationId:'93d917b4-427c-5319-8fc9-d48680c815eb',name:'Fabricated course'},'NOT_INITIALISED');
  const made=await f.initialise(),args={workspaceRef:made.workspace.ref,operationId:'03ce9b73-3413-542e-9a01-5c6b19244e65',name:'Fabricated course'};
  for(const code of ['COURSE_NAME_INVALID','COURSE_FOLDER_TAKEN']){
    const declared=(await f.describe()).personTexts.codes[code];assert.ok(declared?.sv);assert.ok(declared?.en);
  }
  await check({...args,name:'../Fabricated'},'COURSE_NAME_INVALID');
  await check({...args,workspaceRef:'workspace:fabricated-other'},'WORKSPACE_MISMATCH');
  await check({...args,confirm:true},'CONFIRMATION_TOKEN_REQUIRED');
  await check({...args,confirm:'fabricated-invalid'},'CONFIRMATION_INVALID');
  await check({...args,confirm:false},'DECLINED');
  await check({...args,unexpected:true},'INVALID_INPUT');
  await mkdir(join(f.root,'kurser',args.name));
  await check(args,'COURSE_FOLDER_TAKEN');await rm(join(f.root,'kurser',args.name),{recursive:true});
  const basis=f.courses.basis;f.courses.basis={...basis,stat:async()=>{throw Error('Fabricated classification fault');}};
  try{await check(args,'UNKNOWN');}finally{f.courses.basis=basis;}
  const template=join(f.root,'mallar/foundation.md'),bytes=await readFile(template);await rm(template);
  try{const reply=await check(args,'TEMPLATE_MISSING');assert.match(reply.message,/mallar\/foundation.md/);}finally{await writeFile(template,bytes);}
});

for(const personLanguage of ['sv','en'])test(`upgrade refusals supply declared words without changes: ${personLanguage}`,async t=>{
  const f=await logFixture(t,{personLanguage});
  const check=async(args,code)=>{
    const before=await snapshotWithoutCallLog(f.allowed),reply=await f.call('upgrade_workspace_sek',args);
    assert.equal(reply.ok,false);assert.equal(reply.code,code);assert.equal(reply.effect,'none');
    const declared=(await f.describe()).personTexts.codes[code];
    assert.ok(declared?.sv?.trim());assert.ok(declared?.en?.trim());
    assert.deepEqual(reply.personTexts,declared);assert.equal(reply.message,declared.sv);
    assert.equal(reply.personView.firstSentence,'/personTexts');
    assert.deepEqual(await snapshotWithoutCallLog(f.allowed),before);
  };
  await check({},'NOT_INITIALISED');await f.initialise();
  await check({confirm:true},'CONFIRMATION_TOKEN_REQUIRED');
  await check({confirm:'fabricated-invalid-confirmation'},'CONFIRMATION_INVALID');
});

test('supplied learner wording describes actions without implementation names',()=>{
  const rows=[],seen=new Set();
  const collect=(value,path)=>{
    if(!value||typeof value!=='object'||seen.has(value))return;seen.add(value);
    if(typeof value.sv==='string'&&typeof value.en==='string')rows.push([path,value]);
    else for(const [key,child] of Object.entries(value))collect(child,`${path}.${key}`);
  };
  collect(texts,'personTexts');collect(serviceIntroduction,'introduction');collect(ownWorkCreateAction.description,'saveDescription');
  collect(texts.incompleteImportTexts('Fabricated.txt'),'incompleteImport');collect(texts.unreadableOperationLookup(texts.unreadableOperation),'unreadableLookup');
  collect(texts.courseFolderCreated('Fabricated folder','kurser/Fabricated course'),'courseFolderCreated');
  collect(texts.courseListFolder('kurser/Fabricated course'),'courseListFolder');
  for (const name of ['courseDestinationRefused','courseFolderNameInvalid','courseFolderRequestInvalid','courseFolderNameUnavailable',
    'courseFolderMissing','courseFolderOutcomeUnknown','courseFolderJournalFull','courseFolderDescription']) {
    assert.ok(rows.some(([path])=>path===`personTexts.${name}`),`Walk the course folder reply ${name}`);
    assert.ok(texts[name].sv?.trim());assert.ok(texts[name].en?.trim());
  }
  const forbidden=['CONTRACT-v','XDG_CONFIG_HOME','SEKUNDANTEN_STATE_DIR','USERPROFILE','LOCALAPPDATA','APPDATA','--log-dir','blockingOperationId','own_work_','operationId','UUID','scope:workspace','Use range','Använd range','The under field','Fältet under','procfs','NOVA','pointer','spar-id','save ID'];
  const failures=[];
  for(const [path,pair] of rows)for(const language of ['sv','en'])for(const token of forbidden)if(pair[language].includes(token))failures.push(`${path}.${language}: ${token}`);
  assert.ok(rows.length>50,'Walk the shared refusal table, storage facts and operation descriptions');
  assert.deepEqual(failures,[]);
});

test('a refused course name says the length limit and the characters that are not allowed', () => {
  assert.match(texts.refusalTexts.COURSE_NAME_INVALID.sv, /högst 64 tecken utan kolon, snedstreck/);
  assert.match(texts.refusalTexts.COURSE_NAME_INVALID.en, /at most 64 characters without a colon, a slash/);
  assert.match(texts.refusalTexts.COURSE_NAME_INVALID.sv, /Ett namn med emoji kan bli för långt fast det ser kortare ut\./);
  assert.match(texts.refusalTexts.COURSE_NAME_INVALID.en, /A name with emoji can be too long even when it looks shorter\./);
  assert.match(texts.refusalTexts.COURSE_NAME_INVALID.sv, /ett namn som Windows reserverar, som NUL/);
  assert.match(texts.refusalTexts.COURSE_NAME_INVALID.en, /a name Windows reserves, such as NUL/);
  assert.match(texts.refusalTexts.COURSE_NAME_INVALID.sv, /eller ett av studiemappens egna namn, på svenska eller engelska, som mallar eller inbox/);
  assert.match(texts.refusalTexts.COURSE_NAME_INVALID.en, /or one of the study folder's own names, in Swedish or English, such as mallar or inbox/);
});

test('course destination wording names the current and earlier reserved folders in both languages', () => {
  assert.match(texts.courseDestinationRefused.sv, /_system, method, context och manifesto \(metod, kontext och manifest i tidigare skapade kurser\)/);
  assert.match(texts.courseDestinationRefused.en, /_system, method, context and manifesto \(metod, kontext and manifest in courses set up earlier\)/);
});

test('box wording follows her language and explains the connection without implementation names',async t=>{
  const f=await logFixture(t,{mode:'box'});
  for(const language of ['sv','en']){
    f.init.setPersonLanguage(language);const reply=await f.call('describe_workspace_sek');
    assert.equal(reply.readOnly,false);assert.equal(reply.language,language);
    assert.deepEqual(reply.dataLocationText,boxStorage);
    assert.equal(Object.hasOwn(reply,'message'),false);
    assert.doesNotMatch(reply.dataLocationText[language],/NOVA|pointer|SEKUNDANTEN_STATE_DIR/);
  }
});

test('invalid save details give plain bilingual refusals without changing files',async t=>{
  const f=await logFixture(t);await f.initialise();const before=await snapshot(f.root);
  for(const [tool,args] of [['own_work_create',{operationId:'fabricated-invalid',title:'Fabricated title',text:'Fabricated retained draft.'}],['operation_lookup_sek',{operationId:'fabricated-invalid'}]]){
    const reply=await f.call(tool,args);assert.equal(reply.ok,false);assert.equal(reply.code,'INVALID_INPUT');assert.equal(reply.effect,'none');
    assert.match(reply.personTexts.sv,/Inget har ändrats/);assert.match(reply.personTexts.en,/Nothing has changed/);
    for(const language of ['sv','en'])assert.doesNotMatch(reply.personTexts[language],/UUID|operationId|own_work_/);
  }
  const native=await operationLookup({operationId:'fabricated-invalid'},'fabricated');
  assert.equal(native.code,'INVALID_INPUT');assert.equal(native.effect,'none');
  assert.match(native.personTexts.sv,/ogiltiga.*AI:n.*försöka igen/s);assert.match(native.personTexts.en,/invalid.*AI.*try again/s);
  for(const language of ['sv','en'])assert.doesNotMatch(native.personTexts[language],/UUID|operationId/);
  // Calls may append to the separate call log; saved documents and save journals remain unchanged.
  const withoutCalls=rows=>rows.filter(([path])=>!path.startsWith('_system/logs/'));
  assert.deepEqual(withoutCalls(await snapshot(f.root)),withoutCalls(before));
});


test('busy refusals choose their exact platform text at module construction', async () => {
  const source = await readFile(new URL('../dist/person-texts.js', import.meta.url), 'utf8');
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  for (const platform of ['win32', 'darwin', 'linux', 'freebsd', 'openbsd', 'aix', 'sunos', 'android']) {
    let built;
    try {
      Object.defineProperty(process, 'platform', { ...descriptor, value: platform });
      built = await import('data:text/javascript;base64,' + Buffer.from(source + '\n//' + platform).toString('base64'));
    } finally { Object.defineProperty(process, 'platform', descriptor); }
    const expected = platform === 'win32' ? {
      sv: 'Studiemappen är upptagen just nu, av en annan sparning eller ett program som läser filerna. Den här begäran har inte sparat något. Vänta en stund och försök igen.',
      en: 'The study folder is busy just now, with another save or a program reading its files. This request has saved nothing. Wait a moment and try again.',
    } : {
      sv: 'Studiemappen är upptagen just nu av en annan sparning. Den här begäran har inte sparat något. Vänta en stund och försök igen.',
      en: 'The study folder is busy just now with another save. This request has saved nothing. Wait a moment and try again.',
    };
    for (const code of ['BUSY', 'WRITER_BUSY']) {
      const reply = built.withRefusalTexts({ ok: false, code, effect: 'none' });
      assert.equal(reply.code, code); assert.equal(reply.effect, 'none');
      assert.deepEqual(reply.personTexts, expected, platform); assert.equal(reply.message, expected.sv);
    }
  }
});
