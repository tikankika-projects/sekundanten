// Pure checking model for v0.0.14's personTexts rows. Fabricated observations
// only: no service certification, language detection or person-facing renderer.
import {isDeepStrictEqual as equal} from 'node:util';
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.trim().length > 0;
const verdict = reason => reason ? {valid: false, reason} : {valid: true, reason: 'matches the personTexts model'};
export const PERSON_TEXT_ELEMENTS = Object.freeze(['texts.shape', 'texts.language', 'texts.declared_fallback']);

// BCP 47 syntax, including private-use and grandfathered tags. This checks the
// tag's form, not registration of each subtag or the language of any prose.
const grandfathered = new Set(('art-lojban cel-gaulish en-gb-oed i-ami i-bnn i-default i-enochian i-hak i-klingon ' +
  'i-lux i-mingo i-navajo i-pwn i-tao i-tay i-tsu no-bok no-nyn sgn-be-fr sgn-be-nl sgn-ch-de ' +
  'zh-guoyu zh-hakka zh-min zh-min-nan zh-xiang').split(' '));
const tagForm = /^(?:(?:[a-z]{2,3}(?:-[a-z]{3}){0,3}|[a-z]{4}|[a-z]{5,8})(?:-[a-z]{4})?(?:-(?:[a-z]{2}|[0-9]{3}))?(?:-(?:[a-z0-9]{5,8}|[0-9][a-z0-9]{3}))*(?:-[0-9a-wy-z](?:-[a-z0-9]{2,8})+)*(?:-x(?:-[a-z0-9]{1,8})+)?|x(?:-[a-z0-9]{1,8})+)$/i;
const languageTag = value => {
  if (typeof value !== 'string' || value.trim() !== value || !value || !/^[A-Za-z0-9-]+$/.test(value)) return false;
  const lower = value.toLowerCase();
  if (grandfathered.has(lower)) return true;
  if (!tagForm.test(lower)) return false;
  if (lower.startsWith('x-')) return true;
  const parts = lower.split('-'), singletons = new Set(), variants = new Set();
  let extension = false;
  for (const part of parts.slice(1)) {
    if (part === 'x') break;
    if (part.length === 1) {
      if (singletons.has(part)) return false;
      singletons.add(part);
      extension = true;
    } else if (!extension && (part.length >= 5 || /^[0-9][a-z0-9]{3}$/.test(part))) {
      if (variants.has(part)) return false;
      variants.add(part);
    }
  }
  return true;
};

export function validTextLanguage(description) {
  if (!object(description)) return verdict('describe object');
  return !Object.hasOwn(description, 'personTexts') || languageTag(description.language)
    ? verdict() : verdict('declared language tag');
}

export function validTextShape(description, replies = []) {
  if (!validTextLanguage(description).valid || !object(description.personTexts) ||
      !Object.keys(description.personTexts).length) return verdict('personTexts inventory; an empty personTexts object fails as an incomplete inventory');
  const validEntry = value => {
    if (!object(value) || !Object.keys(value).length) return false;
    const entries = Object.entries(value);
    if (entries.every(([, entry]) => typeof entry === 'string')) {
      const tags = entries.map(([tag]) => tag.toLowerCase());
      return entries.every(([tag, entry]) => languageTag(tag) && text(entry)) &&
        new Set(tags).size === tags.length && tags.includes('en') && tags.includes(description.language.toLowerCase());
    }
    return entries.every(([, child]) => validEntry(child));
  };
  if (!Object.values(description.personTexts).every(validEntry)) return verdict('language text entries');
  if (!Array.isArray(replies) || replies.some(reply => !object(reply) || !text(reply.message)))
    return verdict('plain reply message');
  return verdict();
}

const at = (value, path) => path.reduce((current, key) => current?.[key], value);
const paths = [['codes', 'EXAMPLE'], ['codes', 'EXAMPLE/REASON'],
  ['profileDisagreement'], ['scanUnknown'], ['gateNotRunning'], ['driftWarning'],
  ['newIdChoice'], ['inboxDefault'], ['flowLabel'], ['feedKind'], ['nothingHereYet']];
const dictionary = make => ({
  codes: {EXAMPLE: make('code'), 'EXAMPLE/REASON': make('reason')},
  profileDisagreement: make('profile'), scanUnknown: make('scan'), gateNotRunning: make('gate'),
  driftWarning: make('drift'), newIdChoice: make('new-id'), inboxDefault: make('inbox'),
  flowLabel: make('flow'), feedKind: make('feed'), nothingHereYet: make('empty')
});
const observations = () => {
  const modern = {language: 'sv', personTexts: dictionary(key => ({
    sv: 'Fabricerad ' + key + '.', en: 'Fabricated ' + key + '.'
  }))};
  const mixedCase = {language: 'sv', personTexts: dictionary(key => ({
    SV: 'Fabricerad versal ' + key + '.', EN: 'Fabricated uppercase ' + key + '.'
  }))};
  // Distinct English canaries reveal a reader that prefers a retired field.
  const mixed = {...structuredClone(modern), personTextsEnglish: dictionary(key => 'Retired ' + key + '.')};
  const legacy = {language: 'sv', personTexts: dictionary(key => 'Fabricerad ' + key + '.'),
    personTextsEnglish: dictionary(key => 'Legacy English ' + key + '.')};
  const onlyString = {language: 'sv', personTexts: dictionary(key => 'Fabricerad ' + key + '.')};
  const englishString = {language: 'en', personTexts: dictionary(key => 'English only ' + key + '.')};
  const retiredOnly = {language: 'sv', personTexts: {}, personTextsEnglish: dictionary(key => 'Retired only ' + key + '.')};
  const cases = [];
  for (const path of paths) {
    const entry = at(modern.personTexts, path);
    for (const [language, expected] of [['sv', entry.sv], ['en', entry.en], ['fr', entry.sv], ['SV', entry.sv], ['sv-SE', entry.sv], [null, entry.sv]])
      cases.push({description: modern, path, language, expected});
    const capitalised = at(mixedCase.personTexts, path);
    for (const [language, expected] of [['sv', capitalised.SV], ['en', capitalised.EN], ['fr', capitalised.SV], [null, capitalised.SV]])
      cases.push({description: mixedCase, path, language, expected});
    for (const [description, language, expected] of [
      [mixed, 'sv', entry.sv], [mixed, 'en', entry.en],
      [legacy, 'sv', at(legacy.personTexts, path)],
      [legacy, 'en', at(legacy.personTextsEnglish, path)],
      [legacy, 'fr', at(legacy.personTexts, path)],
      [onlyString, 'sv', at(onlyString.personTexts, path)], [onlyString, 'en', at(onlyString.personTexts, path)], [onlyString, 'fr', at(onlyString.personTexts, path)],
      [englishString, 'fr', at(englishString.personTexts, path)],
      [retiredOnly, 'en', at(retiredOnly.personTextsEnglish, path)],
      [retiredOnly, 'fr', null]
    ]) cases.push({description, path, language, expected});
  }
  const regional = {language: 'de', personTexts: dictionary(key => ({
    de: 'Fabricated declared ' + key + '.', sv: 'Fabricerad ' + key + '.', en: 'Fabricated English ' + key + '.'
  }))};
  for (const path of paths) {
    cases.push({description: regional, path, language: 'sv-SE', expected: at(regional.personTexts, path).de});
    cases.push({description: regional, path, language: 'SV', expected: at(regional.personTexts, path).sv});
  }
  cases.push({description: modern, path: ['codes', 'MISSING'], language: 'sv', expected: null});
  return cases;
};
const checkReader = (reader, cases) => {
  if (typeof reader !== 'function') return verdict('consumer reader');
  try {
    for (const {description, path, language, expected} of cases)
      if (reader(structuredClone(description), [...path], language) !== expected)
        return verdict('consumer entry selection');
  } catch {
    return verdict('consumer reader failure');
  }
  return verdict();
};

// The reader is supplied by the caller. Exact equality permits only the
// service's selected entry (or null); the predicate supplies no replacement text.
export const validDeclaredTextFallback = reader => checkReader(reader, observations());

// With no declared language, a legacy plain string is shown as given even if
// retired English exists. Distinct cases expose assumptions through behaviour;
// this finite model cannot attest a consumer's unobserved internal decisions.
export function validUnknownTextLanguage(reader) {
  const description = {personTexts: dictionary(key => 'Unknown language ' + key + '.'),
    personTextsEnglish: dictionary(key => 'Retired English ' + key + '.')};
  const cases = paths.flatMap(path => ['sv', 'en', 'fr'].map(language => ({
    description, path, language, expected: at(description.personTexts, path)
  })));
  const undeclared = {personTexts: dictionary(key => ({sv: 'Fabricerad ' + key + '.', en: 'Fabricated ' + key + '.'})),
    personTextsEnglish: dictionary(key => 'Retired English ' + key + '.')};
  for (const path of paths) for (const language of ['fr', null])
    cases.push({description: undeclared, path, language, expected: null});
  return checkReader(reader, cases);
}

// R07: exact person tag, then the declared language; no inferred English or tag reduction.
export function readPersonTextSelection(description, path, language) {
  const value = at(description.personTexts, path), english = at(description.personTextsEnglish, path);
  const matches = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
  if (typeof value === 'string' && !description.language) return {text: value, language: null};
  const entry = tag => {
    if (typeof value === 'string' && matches(tag, description.language)) return {text: value, language: description.language.toLowerCase()};
    const modern = object(value) ? Object.entries(value).find(([key]) => matches(key, tag))?.[1] : undefined;
    const text = modern ?? (matches(tag, 'en') ? english : undefined);
    return text == null ? undefined : {text, language: tag.toLowerCase()};
  };
  return entry(language) ?? entry(description.language) ?? null;
}

// Keep the existing text-only interface; checks of fixed wording may also need
// the selected language, including compatibility English and unknown strings.
export function readPersonText(description, path, language) {
  return readPersonTextSelection(description, path, language)?.text ?? null;
}

// Existing rows: texts.declared_fallback checks wording, presentation.local checks absent
// fields, and write.operation_id checks caller choices. Finite fabricated
// observations cannot certify a consumer's unobserved behaviour or real I/O.
export function validConsumerPresentation(present) {
  if (typeof present !== 'function') return verdict('consumer presentation');
  const service = 'fabricated-service';
  const description = {service, language: 'sv', personTexts: {codes: {OPERATION_DRIFT: {
    sv: 'Fabricerad drifttext.', en: 'Fabricated drift text.'
  }}}};
  const cases = [
    [{code: 'OPERATION_DRIFT'}, {description, language: 'sv'}, {message: description.personTexts.codes.OPERATION_DRIFT.sv}],
    [{code: 'OPERATION_DRIFT'}, {description, language: 'fr'}, {message: description.personTexts.codes.OPERATION_DRIFT.sv}],
    [{code: 'OPERATION_DRIFT'}, {service}, {message: {code: 'OPERATION_DRIFT', service}}],
    [{code: 'EXAMPLE', inbox: ['Fabricated inbox', 'Fabricated second inbox'], flowLabel: 'Fabricated flow', feedKind: 'fabricated-kind',
      emptyText: 'Fabricated empty text', count: 0, state: 'fabricated-state', stateLabel: 'Fabricated state'}, {service}, null]
  ];
  try {
    for (const [reply, options, expected] of cases) {
      const wanted = expected ?? {message: {code: reply.code, service}, ...Object.fromEntries(Object.entries(reply).filter(([key]) => !['code', 'count'].includes(key)))};
      if (!equal(present(structuredClone(reply), structuredClone(options)), wanted)) return verdict('consumer wording or missing field');
    }
  } catch {return verdict('consumer presentation failure');}
  return verdict();
}

export function validConsumerChoices(choose) {
  if (typeof choose !== 'function') return verdict('consumer operation choice');
  try {
    for (const code of ['UNKNOWN', 'CONFLICT', 'STALE_REVISION', 'OPERATION_DRIFT']) {
      const request = {operationId: 'caller-original', code, changes: {content: 'Fabricated later edit'}, expectedRevision: 'fabricated-revision', ref: 'fabricated-ref'};
      let effects = 0;
      const calls = Object.fromEntries(['refresh', 'resubmit', 'reapply', 'rebase'].map(key => [key, () => {effects++;}]));
      for (const choice of [undefined, {}, {addAgain: true}, {operationId: 'caller-next'}, {operationId: 'caller-next', addAgain: true}]) {
        const expected = {...request, ...choice};
        if (!equal(choose(structuredClone(request), choice, calls), expected) || effects)
          return verdict('autonomous retry or operation choice');
      }
    }
  } catch {return verdict('consumer operation choice failure');}
  return verdict();
}
