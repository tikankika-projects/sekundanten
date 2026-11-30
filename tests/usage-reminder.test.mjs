import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { UsageStore, UsageSession, usageLimits } from '../dist/usage-log.js';
import { usageBoxNotice, usageBoxReminder, usageLocalReminder, usageSummary, usageSetupNotice } from '../dist/person-texts.js';
import { temporaryDirectory } from './helpers.mjs';

const fabricatedServiceVersion = '0.0.0';

// Deterministic shared exclusion; reminder scheduling tests do not measure backend startup.
function stubLock() {
  let held = false;
  return async () => {
    if (held) throw Object.assign(Error('Fabricated busy'), { code: 'WRITER_BUSY' });
    held = true;
    return Object.assign(async () => { held = false; }, { verify: async () => assert.equal(held, true) });
  };
}

test('weekly bookkeeping is shared across connections and survives a new store', async t => {
  const parent = await temporaryDirectory(t, 'sek-reminder-');
  let now = Date.parse('2026-11-20T12:00:00.000Z'), allowed = true;
  const store = () => new UsageStore(parent, parent, async () => allowed, async () => {}, () => now);
  assert.equal(await store().reminderDue(), true);
  assert.equal(await store().reminderDue(), true, 'checking does not mark delivery');
  await store().markReminder();
  assert.equal(await store().reminderDue(), false);
  now += 7 * 86400_000 - 1;
  assert.equal(await store().reminderDue(), false);
  now++;
  assert.equal(await store().reminderDue(), true);
  await store().markReminder();
  assert.deepEqual(Object.keys(JSON.parse(await readFile(join(parent, '.usage-reminder.json'), 'utf8'))), ['at']);
  allowed = false; now += 8 * 86400_000;
  assert.equal(await store().reminderDue(), false);
});

test('local reminder names the export act without a path and preserves box forwarding and stop facts', () => {
  const reminder = usageLocalReminder();
  assert.deepEqual(reminder, {
    en: 'Developer mode is on: Sekundanten keeps a usage log on this computer. To send it to those who build Sekundanten, ask for a usage export, then send the file yourself.',
    sv: 'Utvecklarläget är på: Sekundanten för en användningslogg på den här datorn. Vill du skicka den till dem som bygger Sekundanten, be om en export av användningsloggen och skicka sedan filen själv.',
  });
  for (const text of Object.values(reminder)) {
    assert.doesNotMatch(text, /Fabricated log directory|\/fabricated\/private|C:\\Fabricated|log folder|loggmapp/);
    assert.match(text, /export/);
  }
  assert.match(reminder.en, /send the file yourself/);
  assert.match(usageBoxNotice.en, /before you confirm/);
  assert.match(usageBoxNotice.en, /administrator.*read.*send/is);
  assert.match(usageBoxReminder.en, /Choose Stop usage logging in the connection where you confirmed/);
  for (const wording of [reminder, usageBoxNotice, usageBoxReminder]) {
    assert.match(wording.sv, /[Uu]tvecklarläge/);
    assert.doesNotMatch(wording.sv, /Developer mode/);
  }
  const base = { sv: 'Fast text.', en: 'Fixed text.' };
  assert.deepEqual(usageSetupNotice(base, false), base);
  assert.ok(usageSetupNotice(base, true).en.startsWith(base.en));
  assert.ok(usageSummary(base, true).en.startsWith(base.en));
});

test('a due reminder bypasses a slow append in the same store', { timeout: 10000 }, async t => {
  const parent = await temporaryDirectory(t, 'sek-reminder-queue-');
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  let first = true, held = false, attached = false;
  const store = new UsageStore(parent, parent, async () => {
    if (first) { first = false; held = true; entered.resolve(); await resume.promise; held = false; }
    return true;
  }, async () => {}, Date.now, usageLimits, stubLock());
  const append = new UsageSession(store, 'client', 'NOVA', fabricatedServiceVersion).open();
  await entered.promise;
  try {
    await store.reminderControl(async () => { assert.equal(held, true); attached = true; await store.markReminder(); });
    assert.equal(attached, true); assert.equal(held, true);
  } finally { resume.resolve(); await append; }
});

test('a reminder which is not due never attempts the lock', async t => {
  const parent = await temporaryDirectory(t, 'sek-reminder-not-due-');
  let acquisitions = 0;
  const store = new UsageStore(parent, parent, async () => true, async () => {}, Date.now, usageLimits,
    async () => { acquisitions++; throw Error('No lock should be needed'); });
  await store.markReminder();
  await store.reminderControl(async () => assert.fail('No reminder is due'));
  assert.equal(acquisitions, 0);
});

test('two copies recheck due-ness under the lock after both observe a due reminder', async t => {
  const parent = await temporaryDirectory(t, 'sek-reminder-race-'), lock = stubLock();
  const first = new UsageStore(parent, parent, async () => true, async () => {}, Date.now, usageLimits, lock);
  const attempted = Promise.withResolvers(), resume = Promise.withResolvers();
  const second = new UsageStore(parent, parent, async () => true, async () => {}, Date.now, usageLimits,
    async (...args) => { assert.equal(args[1].budgetMs, 50); attempted.resolve(); await resume.promise; return lock(...args); });
  let blocks = 0;
  const waiting = second.reminderControl(async () => { blocks++; await second.markReminder(); });
  await attempted.promise;
  await first.reminderControl(async () => { blocks++; await first.markReminder(); });
  resume.resolve(); await waiting;
  assert.equal(blocks, 1);
});

test('reminder control still omits a block when another store owns the shared mutex', async t => {
  const parent = await temporaryDirectory(t, 'sek-reminder-contention-');
  const lock = stubLock();
  const store = new UsageStore(parent, parent, async () => true, async () => {}, Date.now, usageLimits, lock),
    other = new UsageStore(parent, parent, async () => true, async () => {}, Date.now, usageLimits, lock);
  const { promise: entered, resolve: reportEntered } = Promise.withResolvers();
  const { promise: resume, resolve: release } = Promise.withResolvers();
  const held = other.control(async () => { reportEntered(); await resume; });
  await entered; let attached = false;
  try {
    assert.equal(await store.reminderControl(async () => { attached = true; }), undefined);
    assert.equal(attached, false);
  }
  finally { release(); await held; }
});

for (const failure of ['WRITER_BUSY', 'WRITER_UNAVAILABLE', 'DRIVE_UNSUPPORTED', 'work throws']) test(`failed reminder backs off for 60 seconds and then retries: ${failure}`, async t => {
  const parent = await temporaryDirectory(t, 'sek-reminder-backoff-');
  let now = Date.parse('2026-11-20T12:00:00.000Z'), acquisitions = 0, fail = true, attached = 0;
  const lock = stubLock();
  const store = new UsageStore(parent, parent, async () => true, async () => {}, () => now, usageLimits,
    async (...args) => {
      assert.equal(args[1].budgetMs, 50); acquisitions++;
      now += 100; // Back-off starts after the failed attempt, using the injected clock.
      if (fail && failure !== 'work throws') throw Object.assign(Error('Fabricated unavailable'), { code: failure });
      return lock(...args);
    });
  const work = async () => {
    if (fail) throw Error('Fabricated reminder work failure');
    attached++; await store.markReminder();
  };
  if (failure === 'work throws') await assert.rejects(store.reminderControl(work), /Fabricated reminder/);
  else await store.reminderControl(work);
  assert.equal(acquisitions, 1); assert.equal(attached, 0);
  fail = false;
  await store.reminderControl(work);
  now += 59999;
  await store.reminderControl(work);
  assert.equal(acquisitions, 1); assert.equal(attached, 0);
  now++;
  await store.reminderControl(work);
  assert.equal(acquisitions, 2); assert.equal(attached, 1);
});
