import assert from 'node:assert/strict';
import os from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, parse } from 'node:path';
import { test } from 'node:test';
import { temporaryDirectory } from './helpers.mjs';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { ContextInit } from '../dist/init-context.js';
import { gateNotRunning, needsConfirmation } from '../dist/person-texts.js';
import { COMMON_PERSON_TEXTS, RESERVATION, ROOT_LIMITS, chosenRootAllowed } from '../vendor/init-basis/basis.mjs';

for (const language of ['sv', 'en']) {
  test(`workspace confirmation uses workspace wording in ${language}`, async t => {
    const root = await temporaryDirectory(t, 'sek-workspace-wording-');
    const init = await WorkspaceInit.configure(process.cwd(), root, 'fixture', { stateDir: join(root, 'state') });
    init.setPersonLanguage(language);
    const reply = await init.run({ location: join(root, 'Selected') });
    assert.equal(reply.code, 'NEEDS_CONFIRMATION');
    assert.equal(reply.message, needsConfirmation[language]);
  });

  test(`uncertain installation uses workspace wording in ${language}`, async t => {
    const root = await temporaryDirectory(t, 'sek-uncertain-wording-');
    const location = join(root, 'Selected'); await mkdir(location);
    await writeFile(join(location, RESERVATION), 'Fabricated invalid reservation.');
    const init = await WorkspaceInit.configure(process.cwd(), root, 'fixture', { stateDir: join(root, 'state') });
    init.setPersonLanguage(language);
    const reply = await init.run({ location });
    assert.equal(reply.code, 'UNKNOWN');
    assert.equal(reply.step, 'reservation');
    assert.equal(reply.message, COMMON_PERSON_TEXTS.codes.UNKNOWN[language]);
  });

  test(`context confirmation uses context wording in ${language}`, async t => {
    const root = await temporaryDirectory(t, 'sek-context-wording-');
    const init = await WorkspaceInit.configure(process.cwd(), root, 'fixture', { stateDir: join(root, 'state') });
    const context = await ContextInit.configure(process.cwd(), init.config, 'f'.repeat(64));
    const location = join(root, 'Selected');
    const ask = await init.run({ location });
    const created = await init.run({ location, confirm: ask.confirmation.token });
    assert.equal(created.ok, true);
    init.setPersonLanguage(language);
    const reply = await context.run(location, { workspaceRef: created.workspace.ref, operationId: 'd14c91c1-5573-5e10-99db-9b2d8b1fa27e' });
    assert.equal(reply.code, 'NEEDS_CONFIRMATION');
    assert.equal(reply.message, COMMON_PERSON_TEXTS.contextCodes.NEEDS_CONFIRMATION[language]);
    const confirmed = await context.run(location, { workspaceRef: created.workspace.ref, operationId: 'd14c91c1-5573-5e10-99db-9b2d8b1fa27e', confirm: reply.confirmation.token });
    assert.equal(confirmed.ok, true);
  });
}

test('context confirmation refuses a language change during the host question without writing', async t => {
  const root = await temporaryDirectory(t, 'sek-context-language-');
  const init = await WorkspaceInit.configure(process.cwd(), root, 'fixture', { stateDir: join(root, 'state') });
  const context = await ContextInit.configure(process.cwd(), init.config, 'f'.repeat(64));
  const location = join(root, 'Selected');
  const ask = await init.run({ location });
  const created = await init.run({ location, confirm: ask.confirmation.token });
  assert.equal(created.ok, true);
  init.setPersonLanguage('sv');
  const folder = join(location, context.declaration.component.folder);
  assert.deepEqual(await readdir(folder), []);
  let asked = false;
  const result = await context.run(location, { workspaceRef: created.workspace.ref, operationId: '73bdc415-0524-5093-b8be-e0f1f66ead17' }, async question => {
    asked = true;
    assert.equal(question.personLanguage, 'sv');
    init.setPersonLanguage('en');
    return 'accept';
  });
  assert.equal(asked, true);
  assert.equal(result.code, 'CONFIRMATION_INVALID');
  assert.equal(result.ok, false);
  assert.equal(result.effect, 'none');
  assert.deepEqual(result.created, []);
  assert.deepEqual(await readdir(folder), []);
});

test('service context migration explicitly preserves creation and pending approval rules', async t => {
  const root = await temporaryDirectory(t, 'sek-adoption-');
  const allowed = join(root, 'allowed'); await mkdir(allowed);
  const init = await WorkspaceInit.configure(process.cwd(), allowed, 'fixture', { stateDir: join(root, 'state') });
  assert.equal(init.config.personLanguage, null);
  assert.equal(init.config.language, 'sv');
  assert.ok(init.config.personTexts.contextCodes.CONTEXT_DECLARATION_REQUIRED);
  const context = await ContextInit.configure(process.cwd(), init.config, 'f'.repeat(64));
  assert.deepEqual(context.declaration.creationPolicy, { trigger: 'missing-required', include: 'all-missing' });
  assert.deepEqual(context.declaration.documents.map(d => [d.required, d.approvalRequired]), [[true, false], [true, true]]);
  const location = join(allowed, 'Selected');
  const ask = await init.run({ location });
  const created = await init.run({ location, confirm: ask.confirmation.token });
  assert.equal(created.ok, true);
  let question;
  const result = await context.run(location, { workspaceRef: created.workspace.ref, operationId: '769575c8-32be-5c6b-8490-3ecdfff1ddf5' }, async value => {
    question = value; return 'accept';
  });
  assert.equal(result.ok, true);
  assert.equal(question.personLanguage, null);
  assert.equal(question.language, 'sv');
  assert.deepEqual(question.questionText, init.config.questionText);
  assert.deepEqual(result.completeness, { state: 'draft', missing: ['approved:statement'] });
  assert.equal(result.guide[0].actionName, 'support_prepare');
  assert.equal(result.actions[0].tool, 'support_prepare');
  assert.deepEqual((await context.describe(location, 'nova')).component.actions, []);
  assert.deepEqual((await context.describe(location, 'nova')).component.guide, []);
  assert.equal((await readFile(join(location, 'min-riktning/manifest.md'), 'utf8')).includes('{{date}}'), false);
  init.setPersonLanguage('en');
  const invalid = await context.run(location, { workspaceRef: created.workspace.ref });
  assert.equal(invalid.code, 'INVALID_INPUT');
  assert.equal(invalid.language, 'en');
  assert.equal(invalid.personLanguage, 'en');
  await writeFile(join(root, 'state', createHash('sha256').update(allowed).digest('hex')), '../fabricated-invalid');
  const pointer = await init.readPointer();
  assert.equal(pointer.code, 'POINTER_INVALID');
  assert.equal(pointer.message, init.config.personTexts.codes.POINTER_INVALID.en);
});

test('SEK root selection refuses a whole-disk home before asking or writing', { concurrency: false }, async t => {
  const root = await temporaryDirectory(t, 'sek-disk-home-');
  const chosen = join(root, 'chosen'); await mkdir(chosen);
  const original = os.homedir, limits = ROOT_LIMITS[process.platform];
  // Use the basis root fixtures' fabricated volume, rather than a real mounted drive.
  ROOT_LIMITS[process.platform] = { system: [], volumes: [{ base: root, depth: 0 }] };
  try {
    os.homedir = () => 'fabricated-relative-home'; syncBuiltinESMExports();
    assert.equal(await chosenRootAllowed(chosen), true);
    os.homedir = () => parse(root).root; syncBuiltinESMExports();
    const init = await WorkspaceInit.configure(process.cwd(), undefined, 'fixture', { stateDir: join(root, 'state') });
    let asked = false;
    const result = await init.run({ root: chosen }, { askHost: async () => { asked = true; return 'accept'; } });
    assert.equal(result.code, 'ROOT_INVALID');
    assert.equal(result.effect, 'none');
    assert.equal(asked, false);
    assert.deepEqual(await readdir(root), ['chosen']);
  } finally {
    ROOT_LIMITS[process.platform] = limits;
    os.homedir = original; syncBuiltinESMExports();
  }
});

test('gate notice uses the fixed contract wording in both languages', () => {
  assert.deepEqual(gateNotRunning, {
    sv: 'Grindvakten är inte igång. Filer genomsöks inte efter personuppgifter innan de läggs in.',
    en: 'The gatekeeper is not running. Files are not scanned for personal data before they are added.',
  });
});
