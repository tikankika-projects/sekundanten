import { credentialEnvironment } from './helpers.mjs';
import { testTime } from './time.mjs';
import { cleanupAfterTest } from './helpers.mjs';
import { fixtureTemporaryParent } from '../tools/fixture-directory.mjs';
import { diagnosticFile, methodReply, methodTools, chosenRootFixture as allocateRoot, snapshot, snapshotWithoutCallLog } from './helpers.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { ContextInit, contextReplySchema } from '../dist/init-context.js';
import { CourseInit, courseReplySchema } from '../dist/init-course.js';

import { initContext as runContextVector } from '../vendor/init-basis/context.mjs';
import { workspaceContractVersion } from '../dist/workspace-contract.js';

const release = 'f'.repeat(64);
const pad = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const vectors = JSON.parse(await readFile('vendor/init-basis/test/context-vectors.json', 'utf8'));
const courseLayout = JSON.parse(await readFile('course-layout.json', 'utf8'));
const missingAll = ['document:context', 'document:statement', 'approved:statement'];

const clients = new WeakMap();
function closeBeforeFixtures(t) {
  if (!clients.has(t)) {
    const connected = []; clients.set(t, connected);
    cleanupAfterTest(t, () => Promise.all(connected.map(sdk => sdk.close())), 'close');
  }
  return clients.get(t);
}
function chosenRootFixture(t, prefix) { closeBeforeFixtures(t); return allocateRoot(t, prefix); }

/** A complete workspace made by the real step 1 with this package's layout, and the two later steps over it. */
async function workspace(t) {
  closeBeforeFixtures(t);
  const parent = await realpath(await mkdtemp(join(await fixtureTemporaryParent(), 'sek-context-course-')));
  cleanupAfterTest(t, () => rm(parent, { recursive: true, force: true }));
  const allowed = join(parent, 'allowed');
  await mkdir(allowed);
  const init = await WorkspaceInit.configure(process.cwd(), allowed, 'fixture', { stateDir: join(parent, 'state') });
  const root = join(allowed, 'Sekundanten');
  const asked = await init.run({ location: root });
  const created = await init.run({ location: root, confirm: asked.confirmation.token });
  assert.equal(created.ok, true);
  return { parent, root, ref: created.workspace.ref, init,
    context: await ContextInit.configure(process.cwd(), init.config, release), courses: await CourseInit.configure(process.cwd(), init.config) };
}
const ids = list => list.map(entry => entry.id);

for (const kind of ['course', 'context']) test(`${kind} setup refuses non-UUID operationIds before confirmation or writes`, async t => {
  const w = await workspace(t), runner = kind === 'course' ? w.courses : w.context;
  const schema = kind === 'course' ? courseReplySchema : contextReplySchema;
  const args = { workspaceRef: w.ref, ...(kind === 'course' ? { name: 'Fabricated UUID course' } : {}) };
  let questions = 0;
  const askHost = async () => { questions++; return 'accept'; };
  const before = await snapshot(w.parent);
  for (const [label, operationId] of [['plain word', 'fabricated'], ['600 characters', 'x'.repeat(600)], ['fabricated name', 'Fabricated Example'],
    ['upper-case UUID', 'BB4DCA1C-EB50-599D-B0CD-8EAEBDBB98FB'], ['braced UUID', '{bb4dca1c-eb50-599d-b0cd-8eaebdbb98fb}']]) {
    await t.test(label, async () => {
      const reply = schema.parse(await runner.run(w.root, { ...args, operationId }, askHost));
      assert.equal(reply.ok, false);
      assert.equal(reply.code, 'INVALID_INPUT');
      assert.equal(reply.effect, 'none');
      assert.deepEqual(reply.created, []);
      assert.deepEqual(reply.inputErrors.map(error => error.field), ['operationId']);
      assert.match(reply.inputErrors[0].message, /UUID/);
      assert.equal(JSON.stringify(reply).includes(operationId), false);
      assert.equal(questions, 0);
      assert.deepEqual(await snapshot(w.parent), before);
    });
  }
  await t.test('a UUID still creates the requested items after confirmation', async () => {
    const operationId = '10000000-0000-4000-8000-000000000001';
    const reply = schema.parse(await runner.run(w.root, { ...args, operationId }, askHost));
    assert.equal(reply.ok, true);
    assert.equal(questions, 1);
    assert.ok(reply.created.length > 0);
    if (kind === 'course') {
      const record = JSON.parse(await readFile(join(w.root, reply.course.folder, courseLayout.record), 'utf8'));
      assert.equal(record.ps.operation, operationId);
    }
  });
});


// The runner's own vectors that need neither its fabricated layout nor a changed declaration, played against SEK's declaration.
const portable = vectors.filter(vector => /^(request|yes):/.test(vector.name) &&
  !['declarationPatch', 'configPatch', 'workspace', 'other', 'mode'].some(key => Object.hasOwn(vector, key)) &&
  !/"(path|remove|files|absent|appear|failAfter|approved|route|on|declarationPatch)"/.test(JSON.stringify(vector.steps)));

test('upstream runner vectors keep their exact expectations against the vendored runner and SEK layout', { timeout: testTime(600000) }, async t => {
  assert.ok(portable.length >= 20, `only ${portable.length} portable vectors`);
  for (const vector of portable) await t.test(vector.name, async t => {
    const w = await workspace(t), replies = [];
    const vectorConfig = { ...w.init.config, personTexts: { ...w.init.config.personTexts, codes: w.init.config.personTexts.contextCodes } };
    const runVector = (request, askHost) => runContextVector(vectorConfig, w.root, w.context.declaration, request,
      { ...(askHost ? { askHost } : {}), route: 'claude' });
    for (const step of vector.steps) {
      const before = await snapshot(w.root);
      for (const [index, o] of (step.ops ?? [step]).entries()) {
        const asked = [];
        const askHost = o.askHost && (async question => {
          asked.push(...ids(question.documents));
          if (o.askHost === 'raise') throw new Error('Fabricated host failure.');
          return o.askHost;
        });
        let request = Object.hasOwn(o, 'requestRaw') ? o.requestRaw : { workspaceRef: w.ref, operationId: 'operation:' + index, ...o.request };
        if (o.token) {
          const first = await runVector(request);
          assert.equal(first.code, 'NEEDS_CONFIRMATION');
          request = { ...request, confirm: first.confirmation.token };
        }
        if (Object.hasOwn(o, 'confirmFrom')) request = { ...request, confirm: replies[o.confirmFrom].confirmation.token };
        const reply = contextReplySchema.parse(await runVector(request, askHost || undefined));
        replies.push(reply);
        const e = o.expect ?? {};
        assert.equal(JSON.stringify(reply).includes(w.parent), false);
        if (e.code) assert.equal(reply.code, e.code, JSON.stringify(reply));
        if (e.ok) assert.equal(reply.ok, true, JSON.stringify(reply));
        if (e.workspaceRef === 'root') assert.equal(reply.workspace.ref, w.ref);
        if (e.created) assert.deepEqual(ids(reply.created), e.created);
        if (e.existing) assert.deepEqual(ids(reply.existing), e.existing);
        if (e.completeness) assert.deepEqual(reply.completeness, e.completeness);
        if (Object.hasOwn(e, 'confirmedBy')) assert.equal(reply.confirmedBy, e.confirmedBy ?? undefined);
        if (e.effect) assert.equal(reply.effect, e.effect);
        if (e.step) assert.equal(reply.step, e.step);
        if (e.token) assert.match(reply.confirmation.token, /^[A-Za-z0-9_-]{22}$/);
        if (Object.hasOwn(e, 'asked')) assert.deepEqual(asked, e.asked === false ? [] : e.asked);
        if (!reply.ok) assert.equal(reply.effect ?? 'none', reply.code === 'UNKNOWN' ? reply.effect : 'none');
      }
      if (step.unchanged) assert.deepEqual(await snapshot(w.root), before);
    }
  });
});

test('Min riktning: her yes creates both documents from the installed templates, a repeat keeps her edits', async t => {
  const w = await workspace(t);
  const marker = await readFile(join(w.root, '.sekundanten.json'));
  const first = await w.context.run(w.root, { workspaceRef: w.ref, operationId: 'bb4dca1c-eb50-599d-b0cd-8eaebdbb98fb' });
  assert.equal(first.code, 'NEEDS_CONFIRMATION');
  assert.deepEqual(first.completeness, { state: 'not_started', missing: missingAll });
  assert.deepEqual(first.guide, [{ text: { sv: 'Gå igenom din riktning', en: 'Review your direction' }, actionName: 'support_prepare' }]);
  assert.deepEqual(first.actions[0].args, { id: 'setting-direction', releaseIdentity: release });
  assert.deepEqual(await readdir(join(w.root, 'min-riktning')), []);
  const made = await w.context.run(w.root, { workspaceRef: w.ref, operationId: 'bb4dca1c-eb50-599d-b0cd-8eaebdbb98fb', confirm: first.confirmation.token });
  assert.equal(made.ok, true);
  assert.equal(made.confirmedBy, 'token');
  assert.equal(made.contractVersion, workspaceContractVersion);
  assert.deepEqual(made.created, [{ id: 'context', label: 'Mitt sammanhang', kind: 'riktning-kontext' }, { id: 'statement', label: 'Mitt manifest', kind: 'manifest' }]);
  // No approval record exists yet, so the yes approves nothing and the state stays draft.
  assert.deepEqual(made.completeness, { state: 'draft', missing: ['approved:statement'] });
  assert.equal(await readFile(join(w.root, 'min-riktning/kontext.md'), 'utf8'), `---\nkind: riktning-kontext\ncreated: ${today()}\n---\n`);
  assert.equal(await readFile(join(w.root, 'min-riktning/manifest.md'), 'utf8'), `---\nkind: manifest\ncreated: ${today()}\n---\n`);
  assert.deepEqual(await readFile(join(w.root, '.sekundanten.json')), marker);
  assert.deepEqual(await readdir(join(w.root, 'Eget material')), []);
  await writeFile(join(w.root, 'min-riktning/manifest.md'), 'Fabricated text she wrote.\n');
  const repeat = await w.context.run(w.root, { workspaceRef: w.ref, operationId: '9842fc08-f2b8-5c61-8f78-dae8e293a5e2', confirm: true });
  assert.equal(repeat.ok, true);
  assert.deepEqual(ids(repeat.existing), ['context', 'statement']);
  assert.equal(await readFile(join(w.root, 'min-riktning/manifest.md'), 'utf8'), 'Fabricated text she wrote.\n');
  const described = await w.context.describe(w.root, 'claude');
  assert.deepEqual(described.completeness, repeat.completeness);
  assert.deepEqual(described.component.documents.map(document => document.present), [true, true]);
  assert.deepEqual((await w.context.describe(w.root, 'nova')).component.guide, []);
  assert.deepEqual((await w.context.describe(w.root, 'nova')).component.actions, []);
  assert.deepEqual((await w.context.describe(undefined, 'claude')).completeness, { state: 'not_started', missing: missingAll });
});

test('Min riktning refuses an unbound or other workspace, and a missing template or folder writes nothing', async t => {
  const w = await workspace(t);
  assert.equal((await w.context.run(undefined, { workspaceRef: w.ref, operationId: 'bb4dca1c-eb50-599d-b0cd-8eaebdbb98fb' })).code, 'NOT_INITIALISED');
  assert.equal((await w.context.run(w.root, { workspaceRef: 'workspace:other', operationId: 'bb4dca1c-eb50-599d-b0cd-8eaebdbb98fb' })).code, 'WORKSPACE_MISMATCH');
  await rm(join(w.root, 'mallar/manifest.md'));
  let before = await snapshot(w.root);
  const missing = await w.context.run(w.root, { workspaceRef: w.ref, operationId: 'bb4dca1c-eb50-599d-b0cd-8eaebdbb98fb' });
  assert.equal(missing.code, 'TEMPLATE_MISSING');
  assert.equal(missing.effect, 'none');
  assert.deepEqual(await snapshot(w.root), before);
  // A workspace made before this layout has no min-riktning folder; the basis never adds it, so the runner cannot judge it.
  await rm(join(w.root, 'min-riktning'), { recursive: true });
  before = await snapshot(w.root);
  const old = await w.context.run(w.root, { workspaceRef: w.ref, operationId: 'bb4dca1c-eb50-599d-b0cd-8eaebdbb98fb' });
  assert.equal(old.ok, false);
  assert.equal(old.effect, 'none');
  assert.deepEqual(await snapshot(w.root), before);
});

const course = (w, extra) => ({ workspaceRef: w.ref, name: 'Biologi 1', operationId: 'b7640d94-32b3-5159-af09-e3573f1b796f', ...extra });

test('init_course creates the course on her yes from the templates as they read now, and a repeat answers it', async t => {
  const w = await workspace(t);
  const marker = await readFile(join(w.root, '.sekundanten.json'));
  // The teacher's edit to a template governs the course's copy.
  await writeFile(join(w.root, 'mallar/entry.md'), 'Fabricated teacher edit.\n');
  const before = await snapshot(w.root);
  const asked = courseReplySchema.parse(await w.courses.run(w.root, course(w)));
  assert.equal(asked.code, 'NEEDS_CONFIRMATION');
  assert.equal(asked.contractVersion, workspaceContractVersion);
  assert.equal(asked.effect, 'none');
  assert.deepEqual(await snapshot(w.root), before);
  for (const confirm of [true, 'AAAAAAAAAAAAAAAAAAAAAA']) {
    const refused = await w.courses.run(w.root, course(w, { confirm }));
    assert.equal(refused.code, confirm === true ? 'CONFIRMATION_TOKEN_REQUIRED' : 'CONFIRMATION_INVALID');
  }
  // The token is bound to the name she said yes to.
  assert.equal((await w.courses.run(w.root, course(w, { name: 'Kemi', confirm: asked.confirmation.token }))).code, 'CONFIRMATION_INVALID');
  assert.deepEqual(await snapshot(w.root), before);
  const made = courseReplySchema.parse(await w.courses.run(w.root, course(w, { confirm: asked.confirmation.token })));
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.equal(made.confirmedBy, 'token');
  assert.equal(made.contractVersion, workspaceContractVersion);
  assert.deepEqual(made.course, { name: 'Biologi 1', folder: 'kurser/Biologi 1', state: 'created' });
  assert.equal(made.created.at(-1), 'kurser/Biologi 1/_system/kurs.json');
  assert.equal(JSON.stringify(made).includes(w.parent), false);
  const target = join(w.root, 'kurser/Biologi 1');
  for (const folder of courseLayout.folders) assert.equal((await lstat(join(target, folder))).isDirectory(), true, folder);
  for (const copy of courseLayout.copies)
    assert.deepEqual(await readFile(join(target, copy.path)), await readFile(join(w.root, copy.template)));
  assert.equal(await readFile(join(target, 'method/entry.md'), 'utf8'), 'Fabricated teacher edit.\n');
  const record = JSON.parse(await readFile(join(target, '_system/kurs.json'), 'utf8'));
  assert.equal(record.format, 'sek-course-1');
  assert.equal(record.workspace, w.ref);
  assert.equal(record.copies.length, courseLayout.copies.length);
  assert.deepEqual(await readFile(join(w.root, '.sekundanten.json')), marker);
  assert.deepEqual(await readdir(join(w.root, 'Eget material')), []);
  // A repeat answers the existing course, asks for no yes and changes nothing, also after her edit of a copy.
  await writeFile(join(target, 'method/foundation.md'), 'Fabricated edit of her copy.\n');
  const after = await snapshot(w.root);
  const repeat = await w.courses.run(w.root, course(w, { confirm: true }));
  assert.equal(repeat.ok, true);
  assert.deepEqual(repeat.course, { name: 'Biologi 1', folder: 'kurser/Biologi 1', state: 'existing' });
  assert.deepEqual(repeat.created, []);
  assert.deepEqual(await snapshot(w.root), after);
});

test('init_course refuses declared study-folder names in either case, preserving earlier courses', async t => {
  const w = await workspace(t);
  const declaration = JSON.parse(await readFile('workspace-layout.json', 'utf8')).layout;
  const context = JSON.parse(await readFile('context-declaration.json', 'utf8')).component;
  const { inboxComponent } = await import('../dist/workspace-components.js');
  const components = [...declaration.components, context, inboxComponent(declaration.inbox)];
  const names = new Set([...declaration.folders.filter(folder => !folder.includes('/')),
    ...components.flatMap(component => [component.folder, component.label, component.id, component.kind])]
    .map(name => name.normalize('NFC').toLowerCase()));
  const before = await snapshot(w.root);
  for (const reserved of names) for (const name of [reserved.toLowerCase(), reserved.toUpperCase()]) {
    const reply = await w.courses.run(w.root, course(w, { name }), async () => { assert.fail('No confirmation for a reserved name'); });
    assert.equal(reply.code, 'COURSE_NAME_INVALID', name);
    assert.equal(reply.effect, 'none');
    assert.deepEqual(reply.created, []);
    assert.deepEqual(await snapshot(w.root), before, name);
  }
  for (const name of ['courſes', 'templateſ']) {
    const reply = await w.courses.run(w.root, course(w, { name }), async () => { assert.fail('No confirmation for a reserved name'); });
    assert.equal(reply.code, 'COURSE_NAME_INVALID', name);
    assert.equal(reply.effect, 'none');
    assert.deepEqual(reply.created, []);
    assert.deepEqual(await snapshot(w.root), before, name);
  }
  const name = 'mallar', system = join(w.root, 'kurser', name, '_system');
  await mkdir(system, { recursive: true });
  await writeFile(join(system, 'kurs.json'), JSON.stringify({ format: 'sek-course-1', name, workspace: w.ref }));
  const existingBefore = await snapshot(w.root), existing = await w.courses.run(w.root, course(w, { name }));
  assert.deepEqual(existing.course, { name, folder: 'kurser/mallar', state: 'existing' });
  assert.deepEqual(await snapshot(w.root), existingBefore);
  const made = await w.courses.run(w.root, course(w, { name: 'Mallar och mer' }), async () => 'accept');
  assert.equal(made.ok, true); assert.equal(made.course.state, 'created');
});

test('init_course recognises earlier POSIX names before applying creation-only name rules', { skip: process.platform === 'win32' }, async t => {
  const w = await workspace(t);
  for (const name of ['CON', 'Sagokurs.', 'Fysik?']) {
    const request = course(w, { name });
    assert.equal((await w.courses.run(w.root, request)).code, 'COURSE_NAME_INVALID');
    const system = join(w.root, 'kurser', name, '_system');
    await mkdir(system, { recursive: true });
    await writeFile(join(system, 'kurs.json'), JSON.stringify({ format: 'sek-course-1', name, workspace: w.ref }));
    const before = await snapshot(w.root);
    const existing = await w.courses.run(w.root, request);
    assert.equal(existing.ok, true);
    assert.deepEqual(existing.course, { name, folder: `kurser/${name}`, state: 'existing' });
    assert.deepEqual(existing.created, []);
    assert.deepEqual(await snapshot(w.root), before);
  }
});

test('init_course refuses a name over 255 UTF-8 bytes before any disk lookup, regardless of stat errors', async t => {
  const w = await workspace(t), before = await snapshot(w.root);
  let lookups = 0;
  const unexpected = async () => { lookups++; throw Object.assign(Error('Fabricated unexpected stat failure'), { code: 'EIO' }); };
  w.courses.basis = { ...w.courses.basis, stat: unexpected, directory: unexpected, readRecord: unexpected, regular: unexpected };
  const reply = await w.courses.run(w.root, course(w, { name: '😀'.repeat(64) }));
  assert.equal(reply.code, 'COURSE_NAME_INVALID'); assert.equal(reply.effect, 'none');
  assert.equal(lookups, 0);
  assert.deepEqual(await snapshot(w.root), before);
});

test('init_course refuses names outside kurser, foreign folders, missing templates and other workspaces without writing', async t => {
  const w = await workspace(t);
  const before = await snapshot(w.root);
  for (const name of ['', ' Biologi', '../Eget material', 'Eget material/../x', 'a/b', 'a\\b', '.dold', '_system', '~hem', 'x'.repeat(65), 'rad\nbrytning', 'c:d', 'Sago*kurs?', 'Sago"kurs"', 'Sago<kurs>', 'Sago|kurs', 'Sagokurs.', 'CON', 'con.txt', 'LPT1', '😀'.repeat(64)])
    assert.equal((await w.courses.run(w.root, course(w, { name }))).code, 'COURSE_NAME_INVALID', JSON.stringify(name));
  for (const request of [undefined, 'x', [], { ...course(w), location: '/elsewhere' }, { ...course(w), source: 'x' }, { workspaceRef: w.ref, name: 'x' }, course(w, { name: 3 })])
    assert.equal((await w.courses.run(w.root, request)).code, 'INVALID_INPUT', JSON.stringify(request));
  assert.equal((await w.courses.run(undefined, course(w))).code, 'NOT_INITIALISED');
  assert.equal((await w.courses.run(w.root, course(w, { workspaceRef: 'workspace:other' }))).code, 'WORKSPACE_MISMATCH');
  assert.deepEqual(await snapshot(w.root), before);
  await mkdir(join(w.root, 'kurser/Egen mapp'));
  await writeFile(join(w.root, 'kurser/Egen mapp/note.md'), 'Fabricated.\n');
  const taken = await w.courses.run(w.root, course(w, { name: 'Egen mapp' }));
  assert.equal(taken.code, 'COURSE_FOLDER_TAKEN');
  assert.equal(taken.effect, 'none');
  await rm(join(w.root, 'mallar/surveying.md'));
  const unchanged = await snapshot(w.root);
  assert.equal((await w.courses.run(w.root, course(w))).code, 'TEMPLATE_MISSING');
  assert.deepEqual(await snapshot(w.root), unchanged);
});

test('init_course asks the host when it can, and a declined or failing host writes nothing', async t => {
  const w = await workspace(t);
  const before = await snapshot(w.root);
  const questions = [];
  for (const answer of ['decline', 'cancel', 'raise']) {
    const reply = await w.courses.run(w.root, course(w), async question => {
      questions.push(question);
      if (answer === 'raise') throw new Error('Fabricated host failure.');
      return answer;
    });
    assert.equal(reply.code, 'NEEDS_CONFIRMATION');
    assert.equal(typeof reply.confirmation?.token, 'string');
    assert.equal(reply.effect, 'none');
  }
  assert.deepEqual(questions[0], { workspaceRef: w.ref, name: 'Biologi 1' });
  assert.deepEqual(await snapshot(w.root), before);
  const made = await w.courses.run(w.root, course(w), async () => 'accept');
  assert.equal(made.confirmedBy, 'host');
});

async function client(t, args, elicit, personLanguage) {
  const sdk = new Client({ name: 'context-course-proof', version: '1' }, { capabilities: {
    ...(elicit ? { elicitation: { form: {} } } : {}),
    ...(personLanguage ? { experimental: { 'nova-ps-extension': { personLanguage } } } : {}),
  } });
  if (elicit) sdk.setRequestHandler(ElicitRequestSchema, elicit);
  closeBeforeFixtures(t).push(sdk);
  const logs = args[args.indexOf('--log-dir') + 1];
  await sdk.connect(new StdioClientTransport({ command: process.execPath, args: [resolve('dist/index.js'), ...args],
    env: { ...process.env, ...await credentialEnvironment(t), SEKUNDANTEN_STATE_DIR: join(logs, '../state') }, cwd: process.cwd(), stderr: 'pipe' }));
  return sdk;
}
const call = async (sdk, name, args = {}) => {
  const reply = await sdk.callTool({ name, arguments: args });
  return methodTools.includes(name) ? methodReply(reply) : reply.structuredContent;
};

test('over MCP both steps are declared, refuse injected fields and agree with describe', async t => {
  const path = await chosenRootFixture(t, 'context-course');
  const permitted = join(path, 'permitted'), location = join(permitted, 'Sekundanten'), logs = join(path, 'logs');
  await mkdir(permitted);
  const questions = [];
  const sdk = await client(t, ['--bundle', resolve('method-manifest.json'), '--workspace-parent', permitted, '--log-dir', logs], async request => {
    questions.push(request.params.message);
    return { action: 'accept', content: { confirm: true } };
  });
  const before = await call(sdk, 'sekundanten_start');
  assert.deepEqual((await sdk.listTools()).tools.filter(o => o.name.startsWith('init_')).map(o => o.name), ['init_workspace_sek', 'init_context_sek', 'init_course']);
  assert.equal((await call(sdk, 'init_context_sek', { workspaceRef: 'workspace:none', operationId: 'bb4dca1c-eb50-599d-b0cd-8eaebdbb98fb' })).code, 'NOT_INITIALISED');
  const created = await call(sdk, 'init_workspace_sek', { location });
  assert.equal(created.confirmedBy, 'host');
  const ref = created.workspace.ref;
  for (const [tool, extra] of [['init_context_sek', { location }], ['init_context_sek', { root: permitted }], ['init_course', { source: 'x', name: 'Kurs' }]]) {
    const refused = await call(sdk, tool, { workspaceRef: ref, operationId: 'bb4dca1c-eb50-599d-b0cd-8eaebdbb98fb', ...extra });
    assert.equal(refused.code, 'INVALID_INPUT', tool);
    assert.equal(refused.effect, 'none');
  }
  const context = await call(sdk, 'init_context_sek', { workspaceRef: ref, operationId: 'bb4dca1c-eb50-599d-b0cd-8eaebdbb98fb' });
  assert.equal(context.confirmedBy, 'host');
  assert.equal(context.instance, before.instance);
  const observer = await client(t, ['--bundle', resolve('method-manifest.json'), '--workspace-parent', permitted, '--log-dir', logs, '--route', 'shell', '--client-label', 'fixture-context']);
  const described = await call(observer, 'describe_workspace_sek');
  const component = described.components.find(c => c.kind === 'context');
  assert.deepEqual(component.completeness, context.completeness);
  assert.equal(component.folder, 'min-riktning');
  assert.equal(context.actions[0].args.releaseIdentity, (await call(sdk, 'support_discover')).releaseIdentity);
  const made = await call(sdk, 'init_course', { workspaceRef: ref, name: 'Historia', operationId: '9842fc08-f2b8-5c61-8f78-dae8e293a5e2' });
  assert.equal(made.ok, true);
  assert.equal(made.course.state, 'created');
  assert.deepEqual(questions.slice(-2), ['Skapa de dokument som saknas i Min riktning?', 'Skapa kursen: Historia']);
  assert.equal(JSON.stringify([context, described, made]).includes(path), false);
  const log = await readFile(await diagnosticFile(logs), 'utf8');
  assert.match(log, /"operation":"init_context_sek","outcome":"created"/);
  assert.match(log, /"operation":"init_course","outcome":"created"/);
  assert.equal(log.includes('Historia'), false);
});

/** A production launch over MCP with her host yes, and a workspace it created and bound. */
async function bound(t, personLanguage) {
  const path = await chosenRootFixture(t, 'context-course');
  const permitted = join(path, 'permitted'), location = join(permitted, 'Sekundanten');
  await mkdir(permitted);
  const sdk = await client(t, ['--bundle', resolve('method-manifest.json'), '--workspace-parent', permitted, '--log-dir', join(path, 'logs')],
    async () => ({ action: 'accept', content: { confirm: true } }), personLanguage);
  const created = await call(sdk, 'init_workspace_sek', { location });
  assert.equal(created.ok, true);
  return { sdk, path, location, ref: created.workspace.ref };
}

test('init_context_sek gives an English session the English UUID instruction without writes', async t => {
  const w = await bound(t, 'en'), before = await snapshotWithoutCallLog(w.location);
  const reply = await call(w.sdk, 'init_context_sek', { workspaceRef: w.ref, operationId: 'fabricated' });
  assert.equal(reply.ok, false);
  assert.equal(reply.code, 'INVALID_INPUT');
  assert.equal(reply.effect, 'none');
  assert.equal(reply.language, 'en');
  assert.equal(reply.message, reply.personTexts.en);
  assert.match(reply.message, /send a new operationId \(a new lower-case UUID\)/);
  assert.match(reply.personTexts.sv, /ett nytt UUID med små bokstäver/);
  assert.deepEqual(reply.inputErrors.map(error => error.field), ['operationId']);
  assert.deepEqual(await snapshotWithoutCallLog(w.location), before);
});
async function refusedWithoutWrites(w, folders, takeSnapshot = snapshotWithoutCallLog) {
  const before = await Promise.all(folders.map(takeSnapshot));
  for (const [tool, args] of [['init_context_sek', { workspaceRef: w.ref, operationId: 'bb4dca1c-eb50-599d-b0cd-8eaebdbb98fb' }], ['init_course', course(w)]]) {
    const reply = await call(w.sdk, tool, args);
    assert.equal(reply.ok, false, tool);
    assert.equal(reply.code, 'WORKSPACE_BINDING_CHANGED', `${tool}: ${JSON.stringify(reply)}`);
    assert.equal(reply.effect, 'none', tool);
    assert.equal(reply.workspace.ref, w.ref, tool);
    assert.deepEqual(reply.created, [], tool);
    assert.equal(JSON.stringify(reply).includes(w.path), false, tool);
  }
  assert.deepEqual(await Promise.all(folders.map(takeSnapshot)), before);
}

test('a root replaced by a copy of the same marker and reservation is refused by both steps without writing', async t => {
  const w = await bound(t);
  const old = w.location + '-old';
  await rename(w.location, old);
  await cp(old, w.location, { recursive: true });
  await refusedWithoutWrites(w, [w.location, old], snapshot);
});

test('a changed marker or a missing recorded folder refuses both steps without writing', async t => {
  for (const change of ['marker', 'folder']) await t.test(change, async t => {
    const w = await bound(t);
    if (change === 'marker') {
      // Still a valid record of the same workspace, but not the marker this instance bound.
      const marker = join(w.location, '.sekundanten.json');
      await writeFile(marker, JSON.stringify(JSON.parse(await readFile(marker, 'utf8'))));
    } else await rm(join(w.location, 'portfolio'), { recursive: true });
    await refusedWithoutWrites(w, [w.location]);
  });
});

test('init_course requires the complete workspace judgement: reservation, mode and every recorded folder', async t => {
  const rewrite = async (path, patch) => writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), ...patch }, null, 2) + '\n');
  for (const [name, change] of [
    ['a missing reservation', w => rm(join(w.root, '.init-workspace-reservation.json'))],
    ['a reservation of another workspace', w => rewrite(join(w.root, '.init-workspace-reservation.json'), { workspace: 'workspace:other' })],
    ['a box-mode marker under local configuration', async w => {
      for (const file of ['.sekundanten.json', '.init-workspace-reservation.json']) await rewrite(join(w.root, file), { mode: 'box' });
    }],
    ['a missing recorded folder', w => rm(join(w.root, 'portfolio'), { recursive: true })],
  ]) await t.test(name, async t => {
    const w = await workspace(t);
    await change(w);
    const before = await snapshot(w.root);
    for (const answer of [undefined, async () => 'accept']) {
      const reply = await w.courses.run(w.root, course(w), answer);
      assert.equal(reply.code, 'NOT_INITIALISED', JSON.stringify(reply));
      assert.equal(reply.effect, 'none');
      assert.deepEqual(reply.created, []);
    }
    assert.deepEqual(await snapshot(w.root), before);
  });
});

test('SEK init replies use the running extension even with an older completion marker', async t => {
  const path = await chosenRootFixture(t, 'extension'), permitted = join(path, 'allowed');
  await mkdir(permitted);
  const location = join(permitted, 'Sekundanten');
  const sdk = await client(t, ['--bundle', resolve('method-manifest.json'), '--workspace-parent', permitted, '--log-dir', join(path, 'logs')]);
  const replies = [];
  const asked = await call(sdk, 'init_workspace_sek', { location });
  replies.push(asked, await call(sdk, 'init_workspace_sek', { location, confirm: true }));
  const made = await call(sdk, 'init_workspace_sek', { location, confirm: asked.confirmation.token });
  replies.push(made);
  for (const file of ['.sekundanten.json', '.init-workspace-reservation.json']) {
    const target = join(location, file), record = JSON.parse(await readFile(target, 'utf8'));
    record.extension = '0.0.4';
    await writeFile(target, JSON.stringify(record, null, 2) + '\n');
  }
  const second = await client(t, ['--bundle', resolve('method-manifest.json'), '--workspace-parent', permitted, '--log-dir', join(path, 'logs')]);
  replies.push(await call(second, 'init_workspace_sek', { location }));
  for (const [tool, extra] of [['init_context_sek', {}], ['init_course', { name: 'Biologi' }]]) {
    const args = { workspaceRef: made.workspace.ref, operationId: '00a3d710-53cd-5ed2-95e1-8b3c8ff2b4aa', ...extra };
    const proposal = await call(second, tool, args);
    replies.push(proposal, await call(second, tool, { ...args, confirm: true }),
      await call(second, tool, { ...args, confirm: proposal.confirmation.token }),
      await call(second, tool, { ...args, location }));
  }
  for (const reply of replies) {
    assert.equal(reply.extension, '0.0.8', JSON.stringify(reply));
    assert.equal(reply.contractVersion, '0.0.4');
  }
});

test('an older incomplete workspace reports missing installation parts and never repairs them', async t => {
  const w = await workspace(t);
  // An older completion record did not promise the newer context folder or any installed templates.
  for (const file of ['.sekundanten.json', '.init-workspace-reservation.json']) {
    const path = join(w.root, file), record = JSON.parse(await readFile(path, 'utf8'));
    if (record.layout) {
      record.layout.folders = record.layout.folders.filter(folder => folder !== 'min-riktning' && !folder.startsWith('mallar/'));
      record.layout.files = [];
    }
    await writeFile(path, JSON.stringify(record, null, 2) + '\n');
  }
  await rm(join(w.root, 'min-riktning'), { recursive: true });
  for (const name of await readdir(join(w.root, 'mallar'))) await rm(join(w.root, 'mallar', name), { recursive: true });
  const before = await snapshotWithoutCallLog(w.root);
  const connected = await w.init.run({ location: w.root });
  assert.equal(connected.ok, true);
  assert.equal(connected.alreadyInitialised, true);
  assert.ok(connected.missingParts.some(part => part.kind === 'folder' && part.path === 'min-riktning'));
  assert.ok(connected.missingParts.some(part => part.kind === 'template' && part.path === 'mallar/kontext.md'));
  assert.match(connected.message, /saknas/);
  const sdk = await client(t, ['--bundle', resolve('method-manifest.json'), '--workspace-parent', join(w.parent, 'allowed'), '--log-dir', join(w.parent, 'logs')]);
  const proposal = await call(sdk, 'init_workspace_sek', { location: w.root });
  if (proposal.confirmation) await call(sdk, 'init_workspace_sek', { location: w.root, confirm: proposal.confirmation.token });
  const observer = await client(t, ['--bundle', resolve('method-manifest.json'), '--workspace-parent', join(w.parent, 'allowed'), '--log-dir', join(w.parent, 'logs'), '--route', 'shell', '--client-label', 'fixture-context']);
  const described = await call(observer, 'describe_workspace_sek');
  assert.equal(described.components.find(c => c.kind === 'templates').state, 'incomplete');
  assert.equal(described.components.find(c => c.kind === 'context').state, 'missing');
  assert.equal(described.components.find(c => c.kind === 'own').state, 'present');
  const context = await call(sdk, 'init_context_sek', { workspaceRef: w.ref, operationId: '15024a1d-ab23-52fb-91b0-013fb3db015d' });
  assert.equal(context.code, 'CONTEXT_FOLDER_MISSING');
  assert.equal(context.step, 'folder:min-riktning');
  assert.match(context.message, /min-riktning/);
  const course = await call(sdk, 'init_course', { workspaceRef: w.ref, operationId: '15024a1d-ab23-52fb-91b0-013fb3db015d', name: 'Biologi' });
  assert.equal(course.code, 'TEMPLATE_MISSING');
  assert.equal(course.step, 'template:mallar/foundation.md');
  assert.match(course.message, /mallar\/foundation.md/);
  assert.deepEqual(await snapshotWithoutCallLog(w.root), before);
});

test('a missing context template is named in the MCP refusal', async t => {
  const w = await bound(t);
  await rm(join(w.location, 'mallar/kontext.md'));
  const before = await snapshotWithoutCallLog(w.location);
  const reply = await call(w.sdk, 'init_context_sek', { workspaceRef: w.ref, operationId: 'f8b3cdbd-3815-50b4-92ae-a7d581e42166' });
  assert.equal(reply.code, 'TEMPLATE_MISSING');
  assert.equal(reply.step, 'template:mallar/kontext.md');
  assert.match(reply.message, /mallar\/kontext.md/);
  assert.deepEqual(await snapshotWithoutCallLog(w.location), before);
});

test('context and course confirmation refusals supply both languages', async t => {
  const w = await workspace(t);
  for (const [kind, service] of [['context', w.context], ['course', w.courses]]) {
    const request = { workspaceRef: w.ref, operationId: '09b14547-b01c-56ff-b497-c27a6b98ab17', ...(kind === 'course' ? { name: 'Constructed course' } : {}) };
    for (const [code, extra, host] of [
      ['NEEDS_CONFIRMATION', {}, undefined],
      ['CONFIRMATION_TOKEN_REQUIRED', { confirm: true }, undefined],
      ['CONFIRMATION_INVALID', { confirm: 'invalid' }, undefined],
      ['NEEDS_CONFIRMATION', {}, async () => 'decline'],
      ['DECLINED', { confirm: false }, undefined],
    ]) {
      const before = await snapshot(w.root);
      const reply = await service.run(w.root, { ...request, ...extra }, host);
      assert.equal(reply.code, code);
      assert.equal(typeof reply.personTexts?.sv, 'string', `${kind}/${code}/sv`);
      assert.equal(typeof reply.personTexts?.en, 'string', `${kind}/${code}/en`);
      assert.notEqual(reply.personTexts.sv, reply.personTexts.en);
      assert.deepEqual(await snapshot(w.root), before);
    }
  }
});
