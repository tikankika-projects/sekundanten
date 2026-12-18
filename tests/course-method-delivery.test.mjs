import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { FolderLog, folderLogLimit } from '../dist/diagnostics.js';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { diagnosticFile, rows, snapshot } from './helpers.mjs';
import { logFixture } from './log-fixture.mjs';

async function setup(t) {
  const f = await logFixture(t), made = await f.initialise();
  const args = { workspaceRef: made.workspace.ref, name: 'Fabricated delivery course', operationId: randomUUID() };
  const question = await f.call('init_course', args);
  const course = await f.call('init_course', { ...args, confirm: question.confirmation.token });
  assert.equal(course.ok, true, JSON.stringify(course));
  const discovery = await f.call('support_discover');
  return { ...f, workspaceRef: made.workspace.ref, course: course.course.folder, args: { id: 'foundation', releaseIdentity: discovery.releaseIdentity } };
}
const readLog = path => readFile(path, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });

for (const tool of ['support_prepare', 'method_read_sek']) {
  test(`${tool} ties only its unchanged delivery row to a valid course and keeps the default reply unchanged`, async t => {
    const f = await setup(t), study = join(f.root, '_system/logs/delivery.jsonl');
    const original = await f.call(tool, f.args);
    assert.equal(Object.hasOwn(original, 'deliveryCourse'), false);
    assert.equal(original.folderLog, 'recorded');
    const before = await readLog(study), baseline = JSON.parse(before.trim().split('\n').at(-1));
    const reply = await f.call(tool, { ...f.args, course: f.course });
    assert.equal(reply.ok, true); assert.deepEqual(reply.texts, original.texts);
    assert.deepEqual(reply.deliveryCourse, { course: f.course, tied: true });
    assert.equal(reply.folderLog, 'recorded'); assert.equal(await readLog(study), before);
    const courseRows = await rows(join(f.root, f.course, '_system/logs/delivery.jsonl'));
    assert.equal(courseRows.length, 1); assert.equal(courseRows[0].requestId, reply.requestId);
    assert.deepEqual(Object.keys(courseRows[0]), Object.keys(baseline));
    assert.deepEqual(courseRows[0].texts, baseline.texts);
    assert.equal(JSON.stringify(await rows(await diagnosticFile(f.logs))).includes(f.course), false);
    assert.equal((await readFile(join(f.root, '_system/logs/calls.jsonl'), 'utf8')).includes(f.course), false);
  });

  for (const problem of ['unknown', 'malformed', 'empty', 'long', 'absolute', 'traversal', 'link', 'foreign', 'renamed', 'log-unwritable', 'logs-link', 'delivery-link']) {
    test(`${tool} delivers unchanged text and falls back to the study log for ${problem} course selection`, async t => {
      const f = await setup(t), study = join(f.root, '_system/logs/delivery.jsonl');
      const original = await f.call(tool, f.args);
      const outside = join(f.allowed, 'outside'); await mkdir(outside); await writeFile(join(outside, 'retained.txt'), 'Constructed retained bytes.');
      let course = f.course;
      const logs = join(f.root, f.course, '_system/logs');
      if (problem === 'unknown') course = 'kurser/Unknown fabricated course';
      if (problem === 'malformed') course = 'not/a/course';
      if (problem === 'empty') course = '';
      if (problem === 'long') course = 'kurser/' + 'x'.repeat(4096 - 'kurser/'.length);
      if (problem === 'absolute') course = outside;
      if (problem === 'traversal') course = '../outside';
      if (problem === 'link') {
        course = 'kurser/Linked fabricated course';
        await symlink(outside, join(f.root, course), process.platform === 'win32' ? 'junction' : 'dir');
      }
      if (problem === 'foreign') {
        const path = join(f.root, course, '_system/kurs.json'), record = JSON.parse(await readFile(path, 'utf8'));
        await writeFile(path, JSON.stringify({ ...record, workspace: `workspace:${randomUUID()}` }));
      }
      if (problem === 'renamed') {
        course = 'kurser/Renamed fabricated course'; await rename(join(f.root, f.course), join(f.root, course));
      }
      if (problem === 'log-unwritable') await mkdir(join(logs, 'delivery.jsonl'));
      if (problem === 'logs-link') {
        await rm(logs, { recursive: true }); await symlink(outside, logs, process.platform === 'win32' ? 'junction' : 'dir');
      }
      if (problem === 'delivery-link') try {
        await symlink(join(outside, 'retained.txt'), join(logs, 'delivery.jsonl'));
      } catch (error) {
        if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
        t.diagnostic('Windows file symlink creation was refused with EPERM: the required privilege is unavailable.');
        t.skip('Windows file symlink privilege is unavailable (EPERM)');
        return;
      }
      const before = await readLog(study), courseBefore = await snapshot(join(f.root, 'kurser')), outsideBefore = await snapshot(outside);
      const reply = await f.call(tool, { ...f.args, course });
      assert.equal(reply.ok, true, JSON.stringify(reply)); assert.deepEqual(reply.texts, original.texts);
      assert.equal(reply.deliveryCourse?.tied, false, JSON.stringify(reply));
      assert.equal(reply.folderLog, 'recorded');
      assert.ok((await readLog(study)).startsWith(before));
      const delivered = await rows(study);
      assert.equal(delivered.filter(row => row.requestId === reply.requestId).length, 1);
      assert.deepEqual(delivered.at(-1).texts, reply.texts.map(({ id, version, sha256 }) => ({ id, version, sha256 })));
      assert.deepEqual(await snapshot(join(f.root, 'kurser')), courseBefore);
      assert.deepEqual(await snapshot(outside), outsideBefore);
      assert.equal(JSON.stringify(reply).includes(JSON.stringify(outside).slice(1, -1)), false);
      if (course) {
        assert.equal(JSON.stringify(await rows(await diagnosticFile(f.logs))).includes(course), false);
        assert.equal((await readFile(join(f.root, '_system/logs/calls.jsonl'), 'utf8')).includes(course), false);
      }
    });
  }

  test(`${tool} rotates only the course delivery log and retains older archives`, async t => {
    const f = await setup(t), logs = join(f.root, f.course, '_system/logs'), study = join(f.root, '_system/logs/delivery.jsonl');
    const before = await readLog(study), old = 'delivery-retained-fixture.jsonl', bytes = 'x'.repeat(folderLogLimit);
    await writeFile(join(logs, old), 'Constructed older log.\n');
    for (let index = 0; index < 2; index++) {
      await writeFile(join(logs, 'delivery.jsonl'), bytes);
      const reply = await f.call(tool, { ...f.args, course: f.course });
      assert.deepEqual(reply.deliveryCourse, { course: f.course, tied: true });
      const archive = `delivery-${(await rows(join(logs, 'delivery.jsonl')))[0].timestamp.replace(/[:.]/g, '-')}-${reply.requestId.slice(0, 8)}.jsonl`;
      assert.equal(await readFile(join(logs, archive), 'utf8'), bytes);
    }
    assert.equal((await readdir(logs)).filter(name => /^delivery-/.test(name)).length, 3);
    assert.equal(await readFile(join(logs, old), 'utf8'), 'Constructed older log.\n');
    assert.equal(await readLog(study), before);
  });

  test(`${tool} refuses a course validation from another workspace without blocking delivery`, async t => {
    const f = await setup(t), other = await setup(t);
    const foreign = await (await OwnWorkStore.connectFolder(other.root, 'Eget material', other.workspaceRef)).atLocation({ course: other.course });
    const original = OwnWorkStore.prototype.atLocation;
    OwnWorkStore.prototype.atLocation = async function (location) { await original.call(this, location); return foreign; };
    let reply;
    try { reply = await f.call(tool, { ...f.args, course: f.course }); }
    finally { OwnWorkStore.prototype.atLocation = original; }
    assert.equal(reply.ok, true); assert.deepEqual(reply.deliveryCourse, { course: f.course, tied: false });
    assert.equal(reply.folderLog, 'recorded');
    assert.equal(await readLog(join(f.root, f.course, '_system/logs/delivery.jsonl')), '');
    assert.equal((await rows(join(f.root, '_system/logs/delivery.jsonl'))).at(-1).requestId, reply.requestId);
  });

  for (const logState of ['full', 'absent']) test(`${tool} rechecks course identity inside the queued write before changing its ${logState} log`, async t => {
    const f = await setup(t), course = join(f.root, f.course), marker = join(course, '_system/kurs.json'), logs = join(course, '_system/logs');
    if (logState === 'full') await writeFile(join(logs, 'delivery.jsonl'), 'x'.repeat(folderLogLimit));
    else await rm(logs, { recursive: true });
    const before = await snapshot(course);
    const bytes = await readFile(marker), original = FolderLog.prototype.append;
    FolderLog.prototype.append = function (destination, row, beforeWrite) {
      // Change after append has queued the write: a check before queueing cannot protect either fixture.
      if (destination.under) this.pending = this.pending.then(() => writeFile(marker, Buffer.concat([bytes, Buffer.from('\n')])));
      return original.call(this, destination, row, beforeWrite);
    };
    let reply;
    try { reply = await f.call(tool, { ...f.args, course: f.course }); }
    finally { FolderLog.prototype.append = original; await writeFile(marker, bytes); }
    assert.equal(reply.ok, true); assert.deepEqual(reply.deliveryCourse, { course: f.course, tied: false });
    assert.equal(reply.folderLog, 'recorded');
    assert.deepEqual(await snapshot(course), before, 'No log folder, empty file or archive may be created by an already-invalid queued write');
    assert.equal((await rows(join(f.root, '_system/logs/delivery.jsonl'))).at(-1).requestId, reply.requestId);
  });
}

test('method course declarations share one optional string bounded at 4096 characters and discovery keeps its empty input', async t => {
  const f = await setup(t), tools = (await f.sdk.listTools()).tools;
  const prepare = tools.find(tool => tool.name === 'support_prepare'), read = tools.find(tool => tool.name === 'method_read_sek');
  assert.deepEqual(prepare.inputSchema, read.inputSchema);
  assert.deepEqual(read.inputSchema.required, ['id', 'releaseIdentity']);
  assert.equal(read.inputSchema.properties.course.type, 'string');
  assert.equal(read.inputSchema.properties.course.maxLength, 4096);
  assert.match(read.inputSchema.properties.course.description, /only.*log.*does not select/s);
  assert.equal(read.inputSchema.properties.course.title, 'Course folder');
  const description = await f.describe();
  assert.match(description.dataLocationText.sv, /Leveransloggen.*följer med kursmappen.*delar eller flyttar/s);
  assert.match(description.dataLocationText.en, /delivery log.*travels with the course folder.*share or move/s);
  const action = description.actions.find(action => action.tool === 'method_read_sek');
  assert.deepEqual(action.inputSchema, read.inputSchema);
  assert.deepEqual(action.fieldLabels.course, { sv: 'Kursmapp', en: 'Course folder' });
  assert.deepEqual(tools.find(tool => tool.name === 'support_discover').inputSchema.properties, {});
  const discovery = await f.call('support_discover'); assert.equal(Object.hasOwn(discovery, 'deliveryCourse'), false);
});
