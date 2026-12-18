import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { initConfig, WorkspaceInit } from '../dist/init-workspace.js';
import { CourseInit } from '../dist/init-course.js';
import { addPracticeCourse } from '../dist/practice-course.js';
import { initWorkspace } from '../vendor/init-basis/basis.mjs';
import { fixtureCredential } from '../tools/fixture-credential.mjs';
import { cleanupAfterTest, serviceEnvironment, snapshot, temporaryDirectory } from './helpers.mjs';
import { testTime } from './time.mjs';
import { logFixture } from './log-fixture.mjs';
import { boxDescriptionAddition } from '../dist/notes-texts.js';

const boxDescription = {
  sv: 'Här läser du din studiemapp och Sekundantens metodtexter.',
  en: "Here you read your study folder and Sekundanten's method texts.",
};
const boxPractice = {
  sv: 'Övningskursen kan bara läsas här.',
  en: 'The practice course can only be read here.',
};

const names = { sv: 'Övningskurs (påhittad)', en: 'Practice course (made-up)' };
const label = { sv: 'Övningskurs med påhittat innehåll', en: 'Practice course with made-up content' };
const files = {
  sv: ['anteckningar/Börja här.md', 'anteckningar/Mönsteriakttagelser.md', 'texter/En liten påhittad trädgård.md', 'sparat/Första reflektion.md'],
  en: ['notes/Start here.md', 'notes/Pattern observations.md', 'texts/A tiny invented garden.md', 'saved/First reflection.md'],
};
const success = {
  sv: 'En övningskurs med påhittat innehåll har lagts till. Du kan ta bort den genom att radera dess mapp i din filhanterare.',
  en: 'A practice course with made-up content has been added. You can remove it by deleting its folder in your file manager.',
};

test('the local MCP host person language selects the course and presents the approved sentence', async t => {
  const f = await logFixture(t, { personLanguage: 'en' });
  const reply = await f.initialise();
  assert.equal(reply.ok, true);
  assert.deepEqual(await readdir(join(f.root, 'kurser')), [names.en]);
  assert.deepEqual(reply.practiceCourse.label, label);
  assert.ok(reply.personTexts.en.includes(success.en));
  assert.equal(reply.personView.firstSentence, '/personTexts');
});

async function local(t, language = null, beforeCreate) {
  const parent = await temporaryDirectory(t, 'sek-practice-'), allowed = join(parent, 'allowed');
  await mkdir(allowed);
  const stateDir = join(parent, 'state'), root = join(allowed, 'study');
  const init = await WorkspaceInit.configure(process.cwd(), allowed, 'fixture', { stateDir });
  init.setPersonLanguage(language);
  const proposal = await init.run({ location: root });
  if (beforeCreate) await beforeCreate({ init, root });
  const made = await init.run({ location: root, confirm: proposal.confirmation.token });
  assert.equal(made.ok, true, JSON.stringify(made));
  return { parent, allowed, stateDir, root, init, made };
}

for (const language of ['sv', 'en', null]) test(`first local set-up adds one pinned practice course: ${language}`, async t => {
  const w = await local(t, language), selected = language ?? 'sv';
  assert.deepEqual(await readdir(join(w.root, 'kurser')), [names[selected]]);
  const course = join(w.root, 'kurser', names[selected]);
  const record = JSON.parse(await readFile(join(course, '_system/kurs.json'), 'utf8'));
  assert.equal(record.format, 'sek-course-1');
  assert.equal(record.workspace, w.made.workspace.ref);
  assert.deepEqual(record.label, label);
  assert.deepEqual(w.made.practiceCourse.label, label);
  assert.deepEqual(w.made.practiceCourse.personTexts, success);
  assert.ok(w.made.personTexts[selected].includes(success[selected]));
  for (const path of files[selected]) {
    const pinned = await readFile(join('assets/practice-course', selected, path));
    assert.deepEqual(await readFile(join(course, path)), pinned);
    assert.match(pinned.toString('utf8'), selected === 'en' ? /made.up|fabricated|invented/i : /påhittad|påhittat/);
  }
  const before = await snapshot(w.root);
  const repeated = await w.init.run({ location: w.root });
  assert.equal(repeated.alreadyInitialised, true);
  assert.equal(repeated.practiceCourse, undefined);
  const restarted = await WorkspaceInit.configure(process.cwd(), w.allowed, 'fixture', { stateDir: w.stateDir });
  assert.equal((await restarted.run({ location: w.root })).alreadyInitialised, true);
  assert.deepEqual(await snapshot(w.root), before);
});

test('a same-named folder is untouched when practice creation begins', async t => {
  const original = CourseInit.prototype.createForSetup;
  t.mock.method(CourseInit.prototype, 'createForSetup', async function (root, ...args) {
    const path = join(root, 'kurser', names.sv);
    await mkdir(path);
    await writeFile(join(path, 'keep.md'), 'Fabricated pre-existing content.\n');
    const before = await snapshot(path);
    const reply = await original.call(this, root, ...args);
    assert.deepEqual(await snapshot(path), before);
    return reply;
  });
  const w = await local(t);
  assert.equal(w.made.practiceCourse.state, 'existing');
  assert.deepEqual(await readdir(join(w.root, 'kurser', names.sv)), ['keep.md']);
});

test('a practice-course failure preserves successful set-up and is never retried', async t => {
  t.mock.method(CourseInit.prototype, 'createForSetup', async () => { throw new Error('Fabricated practice failure'); });
  const w = await local(t, 'en');
  assert.deepEqual(w.made.practiceCourse.personTexts, {
    sv: 'Studiemappen är klar, men övningskursen kunde inte läggas till.',
    en: 'Your study folder is ready, but the practice course could not be added.',
  });
  assert.equal(w.made.practiceCourse.state, 'unavailable');
  assert.ok(w.made.personTexts.en.includes(w.made.practiceCourse.personTexts.en));
  assert.deepEqual(await readdir(join(w.root, 'kurser')), []);
  await w.init.run({ location: w.root });
  assert.equal(CourseInit.prototype.createForSetup.mock.callCount(), 1);
});

test('initial course content refuses unsafe, reserved and duplicate destinations before creating a course', async t => {
  const w = await local(t), courses = await CourseInit.configure(process.cwd(), w.init.config);
  const before = await snapshot(w.root), bytes = Buffer.from('Fabricated content.\n');
  for (const paths of [['notes/../outside.md'], ['method/foundation.md'], ['unexpected/Fabricated.md'], ['notes/Repeated.md', 'notes/Repeated.md']]) {
    const reply = await courses.createForSetup(w.root, w.made.workspace.ref, 'Fabricated unsafe content', {
      label, files: paths.map(path => ({ path, bytes })),
    });
    assert.equal(reply.ok, false);
    assert.equal(reply.code, 'LAYOUT_INVALID');
    assert.equal(reply.effect, 'none');
    assert.deepEqual(await snapshot(w.root), before);
  }
});

const entryRef = path => `sek-entry:${Buffer.from(path).toString('base64url')}`;
async function connect(t, w, box, route = 'client') {
  const env = { ...await serviceEnvironment(t), SEKUNDANTEN_STATE_DIR: w.stateDir, ...await fixtureCredential(w.parent) };
  const client = new Client({ name: 'fabricated-practice', version: '1' });
  cleanupAfterTest(t, () => client.close(), 'close');
  await client.connect(new StdioClientTransport({ command: process.execPath, cwd: process.cwd(), env, stderr: 'pipe',
    args: [resolve('dist/index.js'), '--bundle', resolve('method-manifest.json'), '--mode', box ? 'box' : 'local',
      '--route', route, '--client-label', 'fabricated-practice', '--log-dir', join(w.parent, 'logs'),
      ...(box ? ['--box-workspace', w.root] : ['--workspace-parent', w.allowed])] }));
  return { client, call: async (name, args = {}) => (await client.callTool({ name, arguments: args })).structuredContent };
}

test('hand deletion leaves local describe, tree, course listing, restart and repeated set-up usable without restoration', async t => {
  const w = await local(t);
  const client = await connect(t, w, false, 'shell');
  const path = join(w.root, 'kurser', names.sv);
  await rm(path, { recursive: true });
  assert.equal((await client.call('describe_workspace_sek')).ok, true);
  const list = await client.call('workspace_tree_sek', { scope: 'scope:workspace', under: entryRef('kurser'), depth: 1 });
  assert.equal(list.ok, true);
  assert.deepEqual(list.entries, []);
  assert.equal((await client.call('own_work_list', { workspaceId: w.made.workspace.ref, course: `kurser/${names.sv}`, folder: 'saved' })).ok, false);
  assert.equal((await client.call('own_work_list', { workspaceId: w.made.workspace.ref })).ok, true);
  await client.client.close();
  const restarted = await connect(t, w, false);
  assert.equal((await restarted.call('sekundanten_start')).folder.binding, 'bound');
  assert.equal((await restarted.call('init_workspace_sek', { location: w.root })).alreadyInitialised, true);
  assert.deepEqual(await readdir(join(w.root, 'kurser')), []);
});

function boxSetup(w, nodeArgs = []) {
  const result = spawnSync(process.execPath, [...nodeArgs, resolve('dist/box-setup.js'), '--workspace', w.root, '--json'], {
    env: { ...process.env, SEKUNDANTEN_STATE_DIR: w.stateDir }, encoding: 'utf8', timeout: testTime(10000),
  });
  assert.equal(result.status, 0, result.stderr);
  const reply = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(reply), ['ok', 'code', 'exit_code']);
  return reply;
}

test('fresh box set-up adds one course, keeps its envelope and describes the read-only course on both routes', async t => {
  const parent = await temporaryDirectory(t, 'sek-practice-box-'), root = join(parent, 'study');
  await mkdir(root);
  const w = { parent, root, stateDir: join(parent, 'state') };
  assert.equal(boxSetup(w).code, 'WORKSPACE_INITIALISED');
  assert.deepEqual(await readdir(join(root, 'kurser')), [names.sv]);
  const before = await snapshot(root);
  assert.equal(boxSetup(w).code, 'WORKSPACE_ALREADY_INITIALISED');
  for (const route of ['client', 'shell']) {
    const c = await connect(t, w, true, route);
    const description = await c.call('describe_workspace_sek');
    assert.deepEqual(description.description, {
      sv: `${boxDescription.sv} ${boxPractice.sv}` + (route === 'shell' ? ` ${boxDescriptionAddition.sv}` : ''),
      en: `${boxDescription.en} ${boxPractice.en}` + (route === 'shell' ? ` ${boxDescriptionAddition.en}` : ''),
    });
    const methodTools = ['support_discover', 'support_prepare', 'method_read_sek'];
    const tools = (await c.client.listTools()).tools;
    assert.deepEqual(tools.map(tool => tool.name).sort(),
      ['describe_workspace_sek', 'workspace_tree_sek', 'file_read_sek', 'workspace_file_sek', ...methodTools,
        'ai_request_drop_sek', 'memos_read_sek', 'ai_requests_read_sek', 'operation_lookup_sek',
        ...(route === 'shell' ? ['service_course_read_sek', 'ai_request_add_sek', 'ai_request_add_workspace_sek', 'memo_add_sek'] : ['ai_request_done_sek', 'next_step_sek'])].sort());
    for (const tool of tools) {
      assert.equal(tool.annotations.readOnlyHint, ![...methodTools, 'ai_request_add_sek', 'ai_request_add_workspace_sek', 'memo_add_sek', 'ai_request_done_sek', 'ai_request_drop_sek', 'operation_lookup_sek'].includes(tool.name), tool.name);
      assert.equal(tool.annotations.destructiveHint, ['ai_request_done_sek', 'ai_request_drop_sek'].includes(tool.name), tool.name);
    }
    const tree = await c.call('workspace_tree_sek', { scope: 'scope:workspace', under: entryRef('kurser'), depth: 1 });
    assert.ok(tree.entries.some(entry => entry.name === names.sv));
    const opened = await c.call('file_read_sek', { ref: entryRef(`kurser/${names.sv}/${files.sv[0]}`) });
    assert.equal(opened.ok, true);
    assert.equal(opened.content, await readFile(join('assets/practice-course/sv', files.sv[0]), 'utf8'));
    await c.client.close();
  }
  assert.deepEqual(await snapshot(root), before);
  const removed = await connect(t, w, true);
  assert.match((await removed.call('describe_workspace_sek')).description.en, /The practice course can only be read here\./);
  await rm(join(root, 'kurser', names.sv), { recursive: true });
  assert.equal(boxSetup(w).code, 'WORKSPACE_ALREADY_INITIALISED');
  assert.deepEqual(await readdir(join(root, 'kurser')), []);
  const description = await removed.call('describe_workspace_sek');
  assert.deepEqual(description.description, boxDescription);
});

for (const language of ['sv', 'en']) test(`box provisioning uses pinned bytes for its configured person language: ${language}`, async t => {
  const parent = await temporaryDirectory(t, 'sek-practice-box-language-'), root = join(parent, 'study');
  await mkdir(root);
  const config = await initConfig(process.cwd(), undefined, 'fixture', { mode: 'box', boxRoot: root, stateDir: join(parent, 'state') });
  config.personLanguage = language;
  const reply = await initWorkspace(config);
  const added = await addPracticeCourse(process.cwd(), config, reply);
  assert.equal(added.state, 'added');
  assert.deepEqual(added.label, label);
  assert.deepEqual(await readdir(join(root, 'kurser')), [names[language]]);
  for (const path of files[language]) assert.deepEqual(await readFile(join(root, 'kurser', names[language], path)),
    await readFile(join('assets/practice-course', language, path)));
  const c = await connect(t, { parent, root, stateDir: config.stateDir }, true);
  const description = await c.call('describe_workspace_sek');
  assert.match(description.description.sv, /Övningskursen kan bara läsas här\./);
  assert.match(description.description.en, /The practice course can only be read here\./);
});

test('a box practice-course failure preserves successful provisioning and its fixed envelope without retry', async t => {
  const parent = await temporaryDirectory(t, 'sek-practice-box-failure-'), root = join(parent, 'study');
  await mkdir(root);
  const preload = join(parent, 'fabricated-practice-failure.mjs');
  await writeFile(preload, `import { CourseInit } from ${JSON.stringify(pathToFileURL(resolve('dist/init-course.js')).href)};
    CourseInit.prototype.createForSetup = async () => { throw new Error('Fabricated practice failure'); };\n`);
  const w = { parent, root, stateDir: join(parent, 'state') };
  assert.equal(boxSetup(w, ['--import', pathToFileURL(preload).href]).code, 'WORKSPACE_INITIALISED');
  assert.deepEqual(await readdir(join(root, 'kurser')), []);
  assert.equal(boxSetup(w).code, 'WORKSPACE_ALREADY_INITIALISED');
  assert.deepEqual(await readdir(join(root, 'kurser')), []);
  const c = await connect(t, w, true);
  const description = await c.call('describe_workspace_sek');
  assert.deepEqual(description.description, boxDescription);
});

test('box adoption never adds a course after its manual deletion', async t => {
  const w = await local(t);
  await rm(join(w.root, 'kurser', names.sv), { recursive: true });
  const before = await snapshot(w.root);
  assert.equal(boxSetup(w).code, 'WORKSPACE_ALREADY_INITIALISED');
  assert.deepEqual(await snapshot(w.root), before);
  assert.deepEqual(await readdir(join(w.root, 'kurser')), []);
});

test('an adopted study folder without a practice course has no practice-course box sentence', async t => {
  const parent = await temporaryDirectory(t, 'sek-practice-adopted-'), allowed = join(parent, 'allowed');
  await mkdir(allowed);
  const root = join(allowed, 'study'), stateDir = join(parent, 'state');
  const config = await initConfig(process.cwd(), allowed, 'fixture', { stateDir });
  const proposed = await initWorkspace(config, { location: root });
  const made = await initWorkspace(config, { location: root, confirm: proposed.confirmation.token });
  assert.equal(made.ok, true);
  assert.deepEqual(await readdir(join(root, 'kurser')), []);
  const w = { parent, allowed, root, stateDir };
  assert.equal(boxSetup(w).code, 'WORKSPACE_ALREADY_INITIALISED');
  const c = await connect(t, w, true);
  const description = await c.call('describe_workspace_sek');
  assert.deepEqual(description.description, boxDescription);
});

test('a failed addition leaving an unfinished course folder has no practice-course box sentence', async t => {
  t.mock.method(CourseInit.prototype, 'createForSetup', async root => {
    await mkdir(join(root, 'kurser', names.sv));
    throw new Error('Fabricated failure after course-folder creation');
  });
  const w = await local(t);
  assert.equal(w.made.practiceCourse.state, 'unavailable');
  assert.deepEqual(await readdir(join(w.root, 'kurser')), [names.sv]);
  const c = await connect(t, w, true);
  const description = await c.call('describe_workspace_sek');
  assert.deepEqual(description.description, boxDescription);
});
