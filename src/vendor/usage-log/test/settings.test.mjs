import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  checkUsageSettings, familyTexts, usageChoiceTool, usageExportTool, usageStatusTool, UsageLogError,
} from '../src/usage-log.ts';

function settings(overrides = {}) {
  return {
    serviceName: 'Fabricated Service', serviceVersion: '2.0.0-preview+fabricated',
    enabled: true, explicit: true, toolSuffix: 'xx2', usageFolderName: 'fabricated-service',
    tools: ['inspect', 'revise'], writingTools: ['revise'], documentKinds: ['draft'],
    clients: ['fabricated-client'], outcomes: ['ok', 'error'], codes: ['OK', 'FAILED'],
    fallbackCode: 'FAILED', stateDirectory: '/srv/fabricated/state', sharing: 'process-safe',
    texts: familyTexts('Fabricated Service'), ...overrides,
  };
}

function refuses(value) {
  assert.throws(() => checkUsageSettings(value), error => {
    assert.ok(error instanceof UsageLogError);
    assert.equal(error.code, 'USAGE_SETTINGS_INVALID');
    assert.equal(error.message, 'USAGE_SETTINGS_INVALID');
    return true;
  });
}

test('settings accept closed lists, configurable capacity and default budgets', () => {
  const checked = checkUsageSettings(settings());
  assert.equal(checked.capacityBytes, 64 * 1024 * 1024);
  assert.equal(checked.lockWaitMs, 5000);
  assert.equal(checked.fallbackCode, 'FAILED');
  assert.doesNotThrow(() => checkUsageSettings(settings({
    writingTools: [], documentKinds: [], clients: [], lockWaitMs: 50, capacityBytes: 1024,
  })));
  assert.doesNotThrow(() => checkUsageSettings(settings({ lockWaitMs: 10000 })));
});

test('R12: service versions accept 1–64 permitted characters', () => {
  for (const serviceVersion of ['1', '2.0.0-rc.1+fabricated', 'x'.repeat(64)]) {
    assert.doesNotThrow(() => checkUsageSettings(settings({ serviceVersion })));
  }
  for (const serviceVersion of ['', 'x'.repeat(65), 'with spaces', 'line\nbreak', 'v2\n', 'v/2', 2]) {
    refuses(settings({ serviceVersion }));
  }
});

for (const field of ['tools', 'outcomes', 'codes']) {
  test(`settings refuse an empty ${field} list`, () => refuses(settings({ [field]: [] })));
}

for (const field of ['tools', 'writingTools', 'documentKinds', 'clients', 'outcomes', 'codes']) {
  test(`settings refuse duplicate ${field} entries`, () => {
    const value = settings()[field][0];
    refuses(settings({ [field]: [value, value] }));
  });
  test(`settings refuse non-string ${field} entries`, () => refuses(settings({ [field]: [17] })));
  test(`settings refuse a non-list ${field}`, () => refuses(settings({ [field]: 'fabricated' })));
}

test('settings refuse a writing tool outside tools', () => {
  refuses(settings({ writingTools: ['unlisted'] }));
});

test('X1: every list value uses the stored-token pattern', () => {
  for (const field of ['tools', 'writingTools', 'documentKinds', 'clients', 'outcomes', 'codes']) {
    for (const value of ['', 'with spaces', 'with/slash', 'line\nbreak', 'x'.repeat(65)]) {
      const overrides = { [field]: [value] };
      if (field === 'tools') overrides.writingTools = [];
      if (field === 'writingTools') overrides.tools = [value];
      if (field === 'codes') overrides.fallbackCode = value;
      refuses(settings(overrides));
    }
    for (const value of ['A', 'A09._+-', 'x'.repeat(64)]) {
      const overrides = { [field]: [value] };
      if (field === 'tools') overrides.writingTools = [];
      if (field === 'writingTools') overrides.tools = [value];
      if (field === 'codes') overrides.fallbackCode = value;
      assert.doesNotThrow(() => checkUsageSettings(settings(overrides)));
    }
  }
});

test('settings require fallbackCode in codes', () => {
  refuses(settings({ fallbackCode: 'UNLISTED' }));
});

test('settings refuse blank text in either language for each notice', () => {
  for (const name of ['start', 'reminder', 'boxReminder', 'stop', 'offByChoice']) {
    for (const language of ['en', 'sv']) {
      const texts = familyTexts('Fabricated Service');
      texts[name][language] = ' \n ';
      refuses(settings({ texts }));
    }
  }
});

test('UsageTexts accepts the five earlier notices or those and boxSetup, with both languages', () => {
  const texts = familyTexts('Fabricated Service');
  assert.deepEqual(Object.keys(texts).sort(), ['boxReminder', 'boxSetup', 'offByChoice', 'reminder', 'start', 'stop']);
  const { boxSetup, ...earlier } = texts;
  assert.doesNotThrow(() => checkUsageSettings(settings({ texts: earlier })));
  assert.doesNotThrow(() => checkUsageSettings(settings({ texts })));
  for (const language of ['en', 'sv']) refuses(settings({ texts: { ...texts, boxSetup: { ...boxSetup, [language]: ' ' } } }));
  refuses(settings({ texts: { ...texts, other: texts.start } }));
  const { start, ...missing } = texts;
  refuses(settings({ texts: missing }));
  refuses(settings({ texts: { ...texts, start: { en: start.en } } }));
});

test('settings refuse invalid tool suffixes and usage folder names', () => {
  for (const toolSuffix of ['', 'UPPER', 'with-hyphen', '../x', 'xx\n']) refuses(settings({ toolSuffix }));
  for (const usageFolderName of ['', 'with space', '../x', 'folder\n']) refuses(settings({ usageFolderName }));
});

test('settings refuse invalid capacity and lock budgets', () => {
  for (const capacityBytes of [0, -1, 0.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    refuses(settings({ capacityBytes }));
  }
  for (const lockWaitMs of [49, 10001, NaN, Infinity]) refuses(settings({ lockWaitMs }));
});

test('the three tool-name helpers use the service suffix', () => {
  assert.equal(usageChoiceTool('xx2'), 'usage_log_choice_xx2');
  assert.equal(usageExportTool('xx2'), 'usage_export_xx2');
  assert.equal(usageStatusTool('xx2'), 'usage_log_status_xx2');
  for (const helper of [usageChoiceTool, usageExportTool, usageStatusTool]) {
    assert.throws(() => helper('../invalid'), UsageLogError);
    assert.throws(() => helper('xx\n'), UsageLogError);
  }
});

test('familyTexts fills both placeholders and explains the logging choice', () => {
  const texts = familyTexts('Fabricated Service');
  assert.doesNotMatch(JSON.stringify(texts), /\[Service\]|\[Tjänsten\]/);
  assert.match(texts.start.en, /Fabricated Service/);
  assert.match(texts.reminder.sv, /Fabricated Service/);
  assert.match(texts.boxReminder.en, /Fabricated Service/);
  assert.equal(texts.stop.en, 'Fabricated Service could not confirm that the usage log was written. Do you want to continue without it? If you answer yes, nothing more is logged until you turn the log on again.');
  assert.equal(texts.stop.sv, 'Fabricated Service kunde inte bekräfta att användningsloggen skrevs. Vill du fortsätta utan den? Svarar du ja loggas inget mer förrän du slår på loggen igen.');
});

const named = { en: 'Usage log', sv: 'Användningslogg' };

test('B1: box settings require an explicit setting, a supplied directory and boxSetup', () => {
  const valid = settings({ box: true, logDirectory: (process.platform === 'win32' ? 'C:\\fabricated\\logs' : '/srv/fabricated/logs') });
  assert.doesNotThrow(() => checkUsageSettings(valid));
  for (const explicit of [false, undefined, 'true']) refuses({ ...valid, explicit });
  for (const logDirectory of [undefined, '', 4]) refuses({ ...valid, logDirectory });
  const { boxSetup, ...texts } = valid.texts;
  assert.ok(boxSetup);
  refuses({ ...valid, texts });
  for (const box of [null, 1, 'true']) refuses(settings({ box }));
  for (const box of [undefined, false]) assert.doesNotThrow(() => checkUsageSettings(settings({ box, explicit: false, texts })));
});

test('B2: boxSetup uses the exact family wording and the supplied setting name', () => {
  const plain = familyTexts('Fabricated Service').boxSetup;
  assert.deepEqual(plain, {
    en: 'Developer mode is on in this box: from now on Fabricated Service keeps a usage log of the calls you make here, with no content and no file names. The administrator of this box can read it and may send it to those who build Fabricated Service. You can say no at any time: ask to stop the usage log, and what has been written about you is removed.',
    sv: 'Utvecklarläget är på i den här boxen: från och med nu för Fabricated Service en användningslogg över de anrop du gör här, utan innehåll och utan filnamn. Den som administrerar boxen kan läsa den och får skicka den vidare till dem som bygger Fabricated Service. Du kan säga nej när som helst: be om att stoppa användningsloggen, så tas det som har skrivits om dig bort.',
  });
  assert.deepEqual(familyTexts('Fabricated Service', named).boxSetup, {
    en: plain.en.replace('Developer mode is on in this box: ', 'The setting "Usage log" is on in this box: '),
    sv: plain.sv.replace('Utvecklarläget är på i den här boxen: ', 'Inställningen "Användningslogg" är på i den här boxen: '),
  });
});

test('H1: box Linux settings check the UTF-8 state-mutex bound without filesystem access', () => {
  const limit = process.platform === 'darwin' ? 39 : 43;
  const base = { box: true, logDirectory: '/fabricated/log', testHooks: { platform: 'linux', lockPlatform: 'linux', io: () => assert.fail('settings must be lexical') } };
  const boundary = '/' + 'x'.repeat(limit - 1);
  assert.doesNotThrow(() => checkUsageSettings(settings({ ...base, stateDirectory: boundary })));
  assert.doesNotThrow(() => checkUsageSettings(settings({ ...base, stateDirectory: boundary + '/' })));
  refuses(settings({ ...base, stateDirectory: boundary + 'x' }));
  const unicode = '/' + 'é'.repeat((limit - 1) / 2);
  assert.equal(Buffer.byteLength(unicode), limit);
  assert.doesNotThrow(() => checkUsageSettings(settings({ ...base, stateDirectory: unicode })));
  refuses(settings({ ...base, stateDirectory: unicode + 'é' }));
  assert.doesNotThrow(() => checkUsageSettings(settings({ ...base, box: false, stateDirectory: boundary + 'x' })));
  assert.doesNotThrow(() => checkUsageSettings(settings({ ...base, stateDirectory: boundary + 'x', testHooks: { lockPlatform: 'darwin' } })));
});

test('F5: box settings validate the supplied local folder without filesystem access', () => {
  for (const logDirectory of ['relative', '../fabricated', '/srv/../fabricated', '\\\\server\\share', '\\\\?\\C:\\fabricated', '//server/share']) {
    refuses(settings({ box: true, logDirectory }));
  }
  for (const logDirectory of [(process.platform === 'win32' ? 'C:\\fabricated\\logs' : '/srv/fabricated/logs'), (process.platform === 'win32' ? 'C:\\fabricated\\missing' : '/srv/fabricated/missing')]) {
    assert.doesNotThrow(() => checkUsageSettings(settings({ box: true, logDirectory,
      testHooks: { io: () => assert.fail('settings are pure') } })));
  }
  // The local path still defers its folder refusal to the first ready gate.
  assert.doesNotThrow(() => checkUsageSettings(settings({ logDirectory: 'relative' })));
});

test('X1: familyTexts without a setting name returns the 0.0.5 texts unchanged', () => {
  const service = 'Fabricated Service';
  const { boxSetup, ...earlier } = familyTexts(service);
  assert.ok(boxSetup);
  assert.deepEqual(earlier, {
    start: {
      en: 'Developer mode is on: Fabricated Service keeps a usage log on this computer, with no content and no file names. Turn it off with the setting Developer mode.',
      sv: 'Utvecklarläget är på: Fabricated Service för en användningslogg på den här datorn, utan innehåll och utan filnamn. Stäng av det med inställningen Utvecklarläge.',
    },
    reminder: {
      en: 'Developer mode is on: Fabricated Service keeps a usage log on this computer. To send it to those who build Fabricated Service, ask for a usage export, then send the file yourself.',
      sv: 'Utvecklarläget är på: Fabricated Service för en användningslogg på den här datorn. Vill du skicka den till dem som bygger Fabricated Service, be om en export av användningsloggen och skicka sedan filen själv.',
    },
    boxReminder: {
      en: "Developer mode is on: the administrator of this box can read Fabricated Service's usage log, which holds no content and no file names.",
      sv: 'Utvecklarläget är på: den som administrerar den här boxen kan läsa användningsloggen för Fabricated Service, som inte innehåller något innehåll och inga filnamn.',
    },
    stop: {
      en: 'Fabricated Service could not confirm that the usage log was written. Do you want to continue without it? If you answer yes, nothing more is logged until you turn the log on again.',
      sv: 'Fabricated Service kunde inte bekräfta att användningsloggen skrevs. Vill du fortsätta utan den? Svarar du ja loggas inget mer förrän du slår på loggen igen.',
    },
    offByChoice: {
      en: 'The usage log is off by your choice. Say so if you want to turn it on again.',
      sv: 'Användningsloggen är avstängd av ditt val. Säg till om du vill slå på den igen.',
    },
  });
  assert.deepEqual(familyTexts(service, undefined), familyTexts(service));
});

test('X1: a supplied setting name opens the three setting notices and closes start', () => {
  const plain = familyTexts('Fabricated Service'), texts = familyTexts('Fabricated Service', named);
  assert.deepEqual(texts.start, {
    en: 'The setting "Usage log" is on: Fabricated Service keeps a usage log on this computer, with no content and no file names. Turn it off with the setting "Usage log".',
    sv: 'Inställningen "Användningslogg" är på: Fabricated Service för en användningslogg på den här datorn, utan innehåll och utan filnamn. Stäng av den med inställningen "Användningslogg".',
  });
  for (const name of ['reminder', 'boxReminder']) {
    assert.equal(texts[name].en, plain[name].en.replace('Developer mode is on: ', 'The setting "Usage log" is on: '));
    assert.equal(texts[name].sv, plain[name].sv.replace('Utvecklarläget är på: ', 'Inställningen "Användningslogg" är på: '));
  }
  assert.doesNotMatch(JSON.stringify(texts), /Developer mode|Utvecklarl/);
  assert.deepEqual(texts.stop, plain.stop);
  assert.deepEqual(texts.offByChoice, plain.offByChoice);
  assert.deepEqual(Object.keys(texts), Object.keys(plain));
  const spaced = familyTexts('Fabricated Service', { en: 'usage  LOG', sv: 'x'.repeat(60) });
  assert.match(spaced.start.en, /^The setting "usage {2}LOG" is on: .* Turn it off with the setting "usage {2}LOG"\.$/);
  assert.match(spaced.boxReminder.sv, /^Inställningen "x{60}" är på: /);
});

function refusesName(value) {
  assert.throws(() => familyTexts('Fabricated Service', value), error => {
    assert.ok(error instanceof UsageLogError);
    assert.equal(error.code, 'USAGE_SETTINGS_INVALID');
    return true;
  });
}

test('X1: familyTexts refuses an invalid setting name', () => {
  const values = [
    null, 'Usage log', ['Usage log', 'Användningslogg'], { en: 'Usage log' }, { sv: 'Användningslogg' },
    { ...named, de: 'Nutzungsprotokoll' }, { ...named, en: ' \t ' }, { ...named, sv: '' }, { ...named, en: 7 },
    { ...named, en: 'Usage\nlog' }, { ...named, sv: 'Användnings\u2028logg' },
    { ...named, en: 'Usage\u0007log' }, { ...named, sv: 'Användnings\u007flogg' },
  ];
  for (const value of values) refusesName(value);
  for (const language of ['en', 'sv']) {
    for (const value of ['x'.repeat(61), ' Usage log', 'Usage log ']) refusesName({ ...named, [language]: value });
  }
});

test('F1: familyTexts refuses a setting name with a character a person cannot see', () => {
  const unseen = [
    '\u200b', '\u202e', '\u2066', '\u{e0041}', '\ud800', '\ue000', '\u0378', '\u2028', '\u2029', '\t', '\u0085',
  ];
  for (const mark of unseen) {
    for (const language of ['en', 'sv']) refusesName({ ...named, [language]: `Usage${mark}log` });
  }
});

test('F1: the setting name counts code points, at most 60', () => {
  const astral = '\u{1f4d8}';
  const texts = familyTexts('Fabricated Service', { en: astral.repeat(60), sv: astral.repeat(60) });
  assert.ok(texts.start.en.includes(`"${astral.repeat(60)}"`));
  for (const language of ['en', 'sv']) refusesName({ ...named, [language]: astral.repeat(61) });
});

test('F1: familyTexts reads each setting name once', () => {
  const reads = { en: 0, sv: 0 };
  const shifting = {
    get en() { reads.en += 1; return reads.en === 1 ? 'Usage log' : 'Usage\nlog'; },
    get sv() { reads.sv += 1; return reads.sv === 1 ? 'Användningslogg' : 'Användnings\nlogg'; },
  };
  const texts = familyTexts('Fabricated Service', shifting);
  assert.deepEqual(reads, { en: 1, sv: 1 });
  assert.deepEqual(texts, familyTexts('Fabricated Service', named));
});

test('X1: familyTexts refuses a setting name with a double quotation mark', () => {
  const marks = [
    '"', '“', '”', '„', '‟', '«', '»', '＂', '″', '❝', '❞', '⹂',
    '〝', '〞', '〟', '\u{1f676}', '\u{1f677}', '\u{1f678}',
  ];
  for (const mark of marks) {
    for (const language of ['en', 'sv']) refusesName({ ...named, [language]: `Usage ${mark}log${mark}` });
  }
  assert.doesNotThrow(() => familyTexts('Fabricated Service', { en: "The teacher's log", sv: 'Lärarens logg' }));
  assert.doesNotThrow(() => familyTexts('Fabricated Service', { en: 'The teacher’s log', sv: 'Lärarens logg' }));
});

test('strict consumer: the source compiles unchanged under exactOptionalPropertyTypes and the strict flags', t => {
  const typescript = process.env.PS_TYPESCRIPT;
  if (!typescript) {
    t.skip('PS_TYPESCRIPT names no TypeScript package folder, so the strict compile is not checked here');
    return;
  }
  // The variable was set, so a compiler or types folder that cannot be found fails rather than skips.
  assert.ok(isAbsolute(typescript), 'PS_TYPESCRIPT must be an absolute path');
  const compiler = join(typescript, 'bin', 'tsc');
  const typeRoots = join(dirname(typescript), '@types');
  assert.ok(existsSync(compiler), `no compiler at ${compiler}`);
  assert.ok(existsSync(join(typeRoots, 'node')), `no Node types under ${typeRoots}`);
  const help = spawnSync(process.execPath, [compiler, '--help', '--all'], { encoding: 'utf8' });
  assert.equal(help.error, undefined, String(help.error));
  assert.equal(help.status, 0, `${help.stdout ?? ''}${help.stderr ?? ''}`);
  assert.equal(help.stderr, '');
  const ignoreConfig = /^--ignoreConfig\b/m.test(help.stdout) ? ['--ignoreConfig'] : [];
  const source = fileURLToPath(new URL('../src/usage-log.ts', import.meta.url));
  const result = spawnSync(process.execPath, [
    compiler, ...ignoreConfig, '--noEmit', '--strict', '--exactOptionalPropertyTypes', '--noUncheckedIndexedAccess',
    '--noUnusedLocals', '--noUnusedParameters', '--target', 'es2022', '--module', 'nodenext',
    '--moduleResolution', 'nodenext', '--erasableSyntaxOnly', '--types', 'node', '--typeRoots', typeRoots, source,
  ], { encoding: 'utf8' });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  assert.equal(result.error, undefined, String(result.error));
  assert.equal(result.status, 0, output);
  assert.equal(output, '');
});
