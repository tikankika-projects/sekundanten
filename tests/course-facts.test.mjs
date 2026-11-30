import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { logFixture } from './log-fixture.mjs';
import { courseSavingNotice } from '../dist/person-texts.js';

test('course replies and support descriptions state the current saving limits in both languages', async t => {
  const f = await logFixture(t); const setup = await f.initialise();
  const request = { workspaceRef: setup.workspace.ref, operationId: randomUUID(), name: 'Fabricated course facts' };
  const question = await f.call('init_course', request);
  const made = await f.call('init_course', { ...request, confirm: question.confirmation.token });
  const repeat = await f.call('init_course', { ...request, operationId: randomUUID() });
  assert.match(courseSavingNotice.sv, /Om du vill.*kursfakta/);
  assert.match(courseSavingNotice.en, /If you want.*course details/);
  for (const reply of [made, repeat]) {
    assert.equal(reply.ok, true);
    for (const language of ['sv', 'en']) assert.ok(reply.personTexts[language].endsWith(courseSavingNotice[language]));
    assert.match(reply.personTexts.sv, /inte spara.*context.*manifesto \(kontext och manifest i tidigare skapade kurser\)/);
    assert.match(reply.personTexts.en, /cannot save.*context.*manifesto folders \(kontext and manifest in courses set up earlier\)/);
    assert.match(reply.personTexts.sv, /notes \(anteckningar i tidigare skapade kurser\)/);
    assert.match(reply.personTexts.en, /notes folder \(anteckningar in courses set up earlier\)/);
  }
  assert.ok(made.personTexts.sv.startsWith(`Kursen ${request.name} är skapad. `));
  assert.ok(made.personTexts.en.startsWith(`The course ${request.name} has been created. `));
  assert.ok(repeat.personTexts.sv.startsWith(`Kursen ${request.name} finns redan. `));
  assert.ok(repeat.personTexts.en.startsWith(`The course ${request.name} already exists. `));
  const tools = (await f.sdk.listTools()).tools;
  for (const name of ['init_course', 'support_prepare']) {
    const description = tools.find(tool => tool.name === name).description;
    for (const text of Object.values(courseSavingNotice)) assert.ok(description.includes(text));
    assert.match(description, /own_work_create only on their decision/);
    assert.match(description, /only after a reply confirms it was saved/);
  }
});
