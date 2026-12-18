import { refusalTexts, personLanguage, usageLocalDisclosure, usageSetupNotice, usageSummary } from '../dist/person-texts.js';
import { personViewEvidence } from './contract-processes/amendment019.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OwnDocument, hashBytes } from '../dist/own-work-document.js';
import { markdownBody, personViewSchema } from '../dist/person-view.js';

test('document view schema admits source/body pointers, plain text and binary properties without mixed forms', () => {
  for (const document of [
    { field: '/content', bodyField: '/body', format: 'markdown', view: 'rendered' },
    { field: '/content', format: 'text', view: 'source' },
    { propertiesField: '/properties' },
  ]) assert.equal(personViewSchema.safeParse({ textFields: [], initialView: 'document', document }).success, true);
  for (const document of [
    { field: '/content', format: 'image/png', view: 'rendered' },
    { field: '/content', propertiesField: '/properties' },
    { propertiesField: '/properties', bodyField: '/content' },
  ]) assert.equal(personViewSchema.safeParse({ textFields: [], initialView: 'document', document }).success, false);
});

const id = '00000000-0000-0000-0000-000000000001';
test('usage disclosures explain retention, sending and the choice after a failed log write', () => {
  const base = { en: 'Constructed notice.', sv: 'Konstruerat meddelande.' };
  for (const [language, opening, retention, sending, failure, reminder] of [
    ['en', 'Developer mode is on.', /older than 30 days.*starts in the AI client with developer mode on/, /nothing is sent by itself/i, /work stops until you choose to continue without/, /reminded to send/],
    ['sv', 'Utvecklarläge är på.', /äldre än 30 dagar.*startar i AI-klienten med utvecklarläget på/, /inget skickas av sig självt/i, /stannar arbetet tills du väljer att fortsätta utan/, /påminns om att skicka/],
  ]) {
    assert.ok(usageLocalDisclosure[language].startsWith(opening));
    for (const text of [usageLocalDisclosure[language], usageSetupNotice(base, true)[language], usageSummary(base)[language]]) {
      for (const fact of [retention, sending, failure, reminder]) assert.match(text, fact);
      assert.doesNotMatch(text, /records activity|registrerar aktivitet|administrator|administratör|about you|om dig/i);
    }
  }
  assert.match(usageSetupNotice(base, true).en, /normally comes only after its usage entry is saved/);
  assert.match(usageSetupNotice(base, true).sv, /normalt först när dess post i användningsloggen är sparad/);
  assert.deepEqual(usageSetupNotice(base, false), base);
  for (const code of ['USAGE_REMOVAL_UNCONFIRMED', 'USAGE_UNAVAILABLE', 'USAGE_CHOICE_EXPIRED', 'USAGE_LOG_STOPPED'])
    for (const text of Object.values(refusalTexts[code]))
      assert.doesNotMatch(text, /administrator|administratör|about you|för dig|next opportunity|nästa tillfälle/i, code);
});

const header = `ps:\n  id: ${id}\n  origin: unknown\n  actor: learner\n  operation: ${id}\n  updated: 2026-11-05T00:00:00.000Z\n  created: 2026-11-05T00:00:00.000Z\n  metadata: 1\n  writer: sekundanten 0.0.11\n  normalisation: none\nparts: []\n`;
for (const [name, content, expected] of [
  ['ordinary text', '# Constructed\n', undefined],
  ['thematic breaks', '---\nMin viktiga tanke\n---\nResten.', undefined],
  ['distant breaks', `---\n${'Constructed thought\n'.repeat(50)}---\nResten.`, undefined],
  ['other mapping', '---\ntitle: Constructed\n---\nResten.', undefined],
  ['sequence', '---\n- sek\n---\nResten.', undefined],
  ['invalid YAML', '---\nsek: [\n---\nResten.', undefined],
  ['unsupported metadata', '---\nsek: {format: 2}\n---\nResten.', undefined],
  ['duplicate key', `---\n${header}ps: {}\n---\nResten.`, undefined],
  ['alias', `---\n${header}other: &x value\ncopy: *x\n---\nResten.`, undefined],
  ['unclosed header', `---\n${header}Resten.`, undefined],
  ['SEK header', `---\n${header}---\nResten.`, undefined],
  ['SEK BOM and CRLF', `\ufeff---\r\n${header.replaceAll('\n', '\r\n')}---\r\nResten.`, undefined],
  ['empty SEK body', `---\n${header}---\n`, undefined],
]) test(`Markdown body recognises only SEK headers: ${name}`, () => assert.equal(markdownBody(content), expected));

const { withSavedText } = await import('../dist/person-view.js');
for (const [name, expected] of [
  ['Constructed åäö.md', { sv: 'Sparat: Constructed åäö.md.', en: 'Saved: Constructed åäö.md.' }],
  ['Constructed\u202e.md', { sv: 'Sparat.', en: 'Saved.' }],
  ['Constructed\u2028.md', { sv: 'Sparat.', en: 'Saved.' }],
  ['Constructed\u2029.md', { sv: 'Sparat.', en: 'Saved.' }],
  ['Constructed\ud800.md', { sv: 'Sparat.', en: 'Saved.' }],
  ['Constructed\n.md', { sv: 'Sparat.', en: 'Saved.' }],
  ['../Constructed.md', { sv: 'Sparat.', en: 'Saved.' }],
  ['', { sv: 'Sparat.', en: 'Saved.' }],
  [undefined, { sv: 'Sparat.', en: 'Saved.' }],
]) test(`Saved sentence checks the displayed name: ${JSON.stringify(name)}`, () => {
  const reply = withSavedText({ name }, name);
  assert.deepEqual(reply.savedText, expected);
  assert.equal(reply.name, name);
  assert.equal(reply.personView.firstSentence, '/savedText');
});

const blockId = '00000000-0000-0000-0000-000000000002';
const blockText = '# Constructed\n\n<!-- ordinary comment -->\n';
const nativeHeader = header.replace('parts: []', 'parts: [{id: ' + blockId + ', sha256: ' + hashBytes(blockText) + ', bytes: ' + Buffer.byteLength(blockText) + ', stated: unknown, basis: own_work_create, sources: []}]');
const body = '\n# Saved heading\n\n' + blockText;
const native = '---\n' + nativeHeader + '---\n' + body;
test('Markdown body preserves marker-free authored text, its heading and comments', () => {
  assert.equal(markdownBody(native), body);
  assert.equal(new OwnDocument(Buffer.from(native)).text, native);
});

for (const [name, content] of [
  ['hand-made empty blocks', '---\nnote: Min hemliga tanke\n' + header + '---\nResten.'],
  ['changed text', native.replace(blockText, 'Changed text\n')],
  ['missing binding', native.replace(blockText, '')],
  ['changed hash', native.replace(hashBytes(blockText), 'a'.repeat(64))],
]) test('Unverified SEK body stays in content: ' + name, () => assert.equal(markdownBody(content), undefined));

test('old marker lines are plain untracked text and are never stripped by the view', () => {
  const extra = '\n<!-- sek:block:' + id + ':start -->\nExtra\n<!-- sek:block:' + id + ':end -->\n';
  assert.equal(markdownBody(native + extra), body + extra);
  const parsed = new OwnDocument(Buffer.from(native + extra));
  assert.equal(parsed.blocks[0].text, blockText);
});

test('Verified BOM and CRLF blocks retain their exact text', () => {
  const converted = blockText.replaceAll('\n', '\r\n');
  const text = native.replace(hashBytes(blockText), hashBytes(converted))
    .replace('bytes: ' + Buffer.byteLength(blockText), 'bytes: ' + Buffer.byteLength(converted)).replaceAll('\n', '\r\n');
  assert.equal(markdownBody('\ufeff' + text), body.replaceAll('\n', '\r\n'));
});

test('Every block must match; committed properties remain outside body', () => {
  const document = new OwnDocument(Buffer.from(native));
  const patched = document.mutate({ properties: { set: { note: 'Constructed property' } } }, id).bytes;
  const read = new OwnDocument(patched);
  assert.equal(read.properties.note, 'Constructed property'); assert.match(read.text, /Constructed property/);
  assert.equal(markdownBody(read.text), body);
  const second = native.replace('sources: []}]', 'sources: []}, {id: ' + id + ', sha256: ' + hashBytes('Second\n') + ', bytes: 7, stated: unknown, basis: own_work_create, sources: []}]') + '\nSecond\n';
  assert.equal(markdownBody(second), body + '\nSecond\n');
  assert.equal(markdownBody(second.replace('Second\n', 'Changed\n')), undefined);
});

const { readFile, readdir } = await import('node:fs/promises');
const { withPersonView } = await import('../dist/person-view.js');
const requiredRefusals = ['INVALID_BLOCK_TEXT', 'DOCUMENT_TOO_LARGE', 'OPERATION_CONFLICT', 'IO_ERROR', 'JOURNAL_CAPACITY',
  'WORKSPACE_NOT_PROVISIONED', 'WORKSPACE_BINDING_CHANGED', 'PS_NOT_READY', 'TOO_LARGE', 'NOT_WRITABLE', 'UNKNOWN',
  'PATCH_VALIDATION_FAILED', 'UNREADABLE_DOCUMENT', 'OPERATION_MISMATCH'];
test('every service refusal code has Swedish and English and a first sentence', async () => {
  const codes = new Set(requiredRefusals);
  for (const name of await readdir('src')) {
    if (!name.endsWith('.ts') || name === 'person-texts.ts') continue;
    const source = await readFile('src/' + name, 'utf8');
    for (const expression of [/(?:refuse|fail|failure|OwnWorkError|DeliveryError)\(\s*['"]([A-Z][A-Z_]+)['"]/g, /code:\s*['"]([A-Z][A-Z_]+)['"]/g])
      for (const match of source.matchAll(expression)) codes.add(match[1]);
  }
  // These parser refusals are chosen dynamically from the YAML error code.
  for (const code of ['DUPLICATE_KEY', 'MALFORMED_YAML']) codes.add(code);
  for (const code of codes) {
    const reply = withPersonView({ ok: false, code, effect: 'none' });
    assert.equal(typeof reply.personTexts?.sv, 'string', code + ' sv');
    assert.equal(typeof reply.personTexts?.en, 'string', code + ' en');
    assert.equal(reply.personView.firstSentence, '/personTexts', code);
    assert.ok(reply.personTexts.sv.length > 15 && reply.personTexts.en.length > 15, code);
  }
});
test('refusal text completion preserves supplied message and bilingual wording', () => {
  const personTexts = { sv: 'En bestämd förklaring.', en: 'A specific explanation.' };
  const reply = withPersonView({ ok: false, code: 'IO_ERROR', message: 'Specific message', personTexts });
  assert.equal(reply.message, 'Specific message'); assert.deepEqual(reply.personTexts, personTexts);
  const messageOnly = withPersonView({ ok: false, code: 'IO_ERROR', message: 'Already supplied' });
  assert.equal(messageOnly.message, 'Already supplied');
});

test('a specific supplied message remains the first sentence when only generic translations can be filled', () => {
  const reply = withPersonView({ ok: false, code: 'IO_ERROR', message: 'A precise supplied reason.' });
  assert.equal(reply.personView.firstSentence, '/message');
  assert.equal(reply.message, 'A precise supplied reason.');
  assert.ok(reply.personTexts.sv); assert.ok(reply.personTexts.en);
});

test('a journal-capacity reason explains how to continue even in an unavailable envelope', () => {
  const reply = withPersonView({ ok: false, code: 'UNAVAILABLE', effect: 'none', reason: { code: 'JOURNAL_CAPACITY' } });
  assert.match(reply.personTexts.en, /1,000/); assert.match(reply.personTexts.en, /new study folder/);
  assert.match(reply.personTexts.sv, /1 000/);
});


test('every supplied fixed refusal message exposes its translations in the announced language', t => {
  const failures = [], entries = Object.entries(refusalTexts);
  const pairs = new Set(entries.map(([, texts]) => JSON.stringify(texts)));
  const messages = new Set(entries.flatMap(([, texts]) => Object.values(texts)));
  t.diagnostic(`${entries.length} refusal codes; ${pairs.size} distinct bilingual pairs; ${messages.size} distinct fixed messages`);
  for (const [code, texts] of entries) for (const sourceLanguage of ['sv', 'en']) {
    const reply = withPersonView({ ok: false, code, effect: 'none', message: texts[sourceLanguage] });
    assert.equal(reply.message, texts[sourceLanguage], code + ': supplied text is preserved');
    assert.deepEqual(reply.personTexts, texts, code);
    if (reply.personView.firstSentence !== '/personTexts') failures.push(code + '/' + sourceLanguage + ': translation pointer');
    for (const [personLanguageChoice, expectedLanguage] of [[null, 'sv'], ['sv', 'sv'], ['en', 'en'], ['EN', 'en'], ['en-GB', 'sv'], ['sv-SE', 'sv'], ['de', 'sv']]) {
      const description = { personLanguage: personLanguageChoice, language: personLanguage(personLanguageChoice) };
      assert.equal(description.language, expectedLanguage);
      if (personViewEvidence(reply, description).firstSentence !== texts[expectedLanguage])
        failures.push(code + '/' + sourceLanguage + '/' + personLanguageChoice + ': selected language');
    }
  }
  assert.deepEqual(failures, []);
});
