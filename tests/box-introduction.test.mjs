import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { logFixture } from './log-fixture.mjs';
import { initConfig } from '../dist/init-workspace.js';
import { initWorkspace } from '../vendor/init-basis/basis.mjs';
import { personViewEvidence } from './contract-processes/amendment019.mjs';
import { serviceIntroduction, readerIntroduction } from '../dist/shell-declarations.js';
import { boxDescriptionAddition, boxStorage } from '../dist/notes-texts.js';
import { boxReadingSummary, gateNotRunning, olderStudyFolder,
  olderStudyFolderDataLocationText, olderStudyFolderLoggingNotice } from '../dist/person-texts.js';

const approvedDescription = {
  sv: 'Här läser du din studiemapp och Sekundantens metodtexter.',
  en: "Here you read your study folder and Sekundanten's method texts.",
};
const authentication = {
  sv: 'Sekundanten har inte kontrollerat vem du är. Anslutningen ger dig ingen särskild roll i Sekundanten.',
  en: 'Sekundanten has not verified who you are. This connection gives you no special role in Sekundanten.',
};
const folderChanged = {
  sv: 'Den anslutna mappen har ändrats. Ingen ändring utfördes i det här anropet.',
  en: 'The connected folder has changed. This request made no change.',
};
function strings(value) {
  if (typeof value === 'string') return [value];
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings);
  return [];
}
const localSentences = [serviceIntroduction, readerIntroduction].flatMap(strings)
  .flatMap(text => text.split(/(?<=[.!?])\s+/u)).filter(text => /[.!?]$/u.test(text));

for (const route of ['client', 'shell']) for (const language of ['sv', 'en']) {
  for (const tool of ['support_discover', 'support_prepare', 'method_read_sek']) {
    test(`unbound box/${route} ${tool} directs the person to the administrator in ${language}`, async t => {
      const f = await logFixture(t, { mode: 'box', route, personLanguage: language });
      const description = await f.call('describe_workspace_sek');
      const releaseIdentity = description.components.find(component => component.kind === 'methods').releaseIdentity;
      const reply = await f.call(tool, tool === 'support_discover' ? {} : { id: 'foundation', releaseIdentity });
      const expected = {
        sv: 'Ingen studiemapp är ansluten. Be den som sköter lådan att ansluta en.',
        en: 'No study folder is connected. Ask whoever manages the box to connect one.',
      };
      assert.equal(reply.ok, false);
      assert.equal(reply.code, 'NOT_INITIALISED');
      assert.equal(reply.effect, 'none');
      assert.deepEqual(reply.message, expected);
      assert.deepEqual(reply.personTexts, expected);
      assert.equal(personViewEvidence(reply, description).firstSentence, expected[language]);
      assert.equal(reply.texts, undefined);
      assert.equal(reply.folderLog, undefined);
    });
  }
}

for (const mode of ['local', 'box']) for (const language of ['sv', 'en'])
  for (const route of mode === 'box' ? ['client', 'shell'] : ['shell'])
    for (const serviceMode of ['ordinary', 'developer']) for (const folder of ['unbound', 'bound', 'older', ...(mode === 'box' ? ['degraded'] : [])]) {
      test(`${mode}/${route} ${serviceMode} introduction in ${language}: ${folder}`, async t => {
        const f = await logFixture(t, { mode, route, serviceMode, personLanguage: language });
        if (folder !== 'unbound') {
          let made;
          if (mode === 'box') {
            await mkdir(f.root);
            made = await initWorkspace(await initConfig(process.cwd(), undefined, 'fixture', {
              mode: 'box', boxRoot: f.root, stateDir: f.init.config.stateDir,
            }));
          } else {
            const asked = await f.init.run({ location: f.root });
            made = await f.init.run({ location: f.root, confirm: asked.confirmation.token });
          }
          assert.equal(made.ok, true);
          if (folder === 'older') {
            const records = join(f.root, '_system/own-work/created');
            await mkdir(records, { recursive: true });
            await writeFile(join(records, randomUUID() + '.json'), '{"format":1}');
          }
          await f.check.bind(f.root, made.workspace.ref);
          if (folder === 'degraded') await rm(join(f.root, 'kurser'), { recursive: true });
        }
        const reply = await f.call('describe_workspace_sek');
        assert.equal(reply.ok, folder !== 'degraded');
        if (folder === 'degraded') {
          assert.equal(reply.code, 'PARTIAL');
          assert.equal(reply.effect, 'none');
        }
        assert.equal(reply.language, language);
        assert.equal(reply.serviceMode, serviceMode);
        assert.equal(reply.workspace === null, folder === 'unbound');
        if (folder === 'older') assert.equal((await f.check.check()).saveRecords, 'older');
        assert.deepEqual(reply.authenticationText, authentication);
        assert.deepEqual(reply.personTexts.gateNotRunning, gateNotRunning);
        if (mode === 'box') {
          assert.deepEqual(reply.description, route === 'shell' ? {
            sv: approvedDescription.sv + ' ' + boxDescriptionAddition.sv,
            en: approvedDescription.en + ' ' + boxDescriptionAddition.en,
          } : approvedDescription);
          assert.deepEqual(reply.dataLocationText, boxStorage);
          assert.deepEqual(reply.summary, boxReadingSummary);
          if (folder === 'degraded') assert.deepEqual(reply.message, folderChanged);
          else assert.equal(Object.hasOwn(reply, 'message'), false);
          assert.deepEqual(reply.notice, {
            sv: 'Det här är en testversion av Sekundanten. Den kan ändras och innehålla fel.',
            en: 'This is a test version of Sekundanten. It may change and contain faults.',
          });
          for (const field of ['serviceName', 'description', 'dataLocationText', 'authenticationText', 'summary', 'notice', ...(folder === 'degraded' ? ['message'] : [])]) {
            assert.deepEqual(Object.keys(reply[field]).sort(), ['en', 'sv'], field);
            for (const selected of ['sv', 'en']) {
              assert.equal(typeof reply[field][selected], 'string', `${field}.${selected}`);
              assert.doesNotMatch(reply[field][selected], /\s\/\s|Files are stored where|Filer lagras där|call log|usage log|verktygsanrop|användningslogg/);
            }
          }
          assert.equal(reply.loggingNotice, undefined);
          assert.equal(reply.callLog, undefined);
          for (const field of ['serviceName', 'description', 'dataLocationText', 'authenticationText', 'summary', 'message', 'notice', 'personTexts']) {
            for (const text of strings(reply[field])) for (const sentence of localSentences) {
              assert.equal(text.includes(sentence), false, `${field} contains local introduction sentence: ${sentence}`);
            }
          }
          assert.equal(reply.personView.firstSentence, folder === 'degraded' ? '/message' : '/description');
          assert.equal(personViewEvidence(reply, reply).firstSentence,
            folder === 'degraded' ? folderChanged[language] : approvedDescription[language] + (route === 'shell' ? ' ' + boxDescriptionAddition[language] : ''));
        } else {
          assert.deepEqual(reply.description, folder === 'older' ? olderStudyFolder : serviceIntroduction.description);
          assert.deepEqual(reply.summary, folder === 'older' ? olderStudyFolder : serviceIntroduction.summary);
          assert.deepEqual(reply.dataLocationText, folder === 'older' ? olderStudyFolderDataLocationText : serviceIntroduction.dataLocationText);
          assert.deepEqual(reply.loggingNotice, folder === 'older' ? olderStudyFolderLoggingNotice : undefined);
          assert.equal(typeof reply.notice, 'string');
          assert.equal(reply.personView.firstSentence, folder === 'older' ? '/personTexts/olderStudyFolder'
            : folder === 'unbound' ? '/personTexts/workspaceNotSetUp' : '/description');
        }
      });
    }
