import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { matchesGlob } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const { version: releaseVersion } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

test('ChatGPT installation clones and checks the current release version', async () => {
  const guide = await readFile(new URL('../docs/CHATGPT.md', import.meta.url), 'utf8');
  assert.ok(guide.includes(`git clone --branch v${releaseVersion} https://github.com/tikankika-projects/sekundanten.git sekundanten`));
  assert.ok(guide.includes(`Check that it reports version **${releaseVersion}**.`));
});

async function internalTerms() {
  const releases = [];
  for (const name of await readdir(new URL('../', import.meta.url))) {
    if (!name.endsWith('-release.json')) continue;
    const value = JSON.parse(await readFile(new URL(`../${name}`, import.meta.url), 'utf8'));
    if (value.schemaVersion === 1 && Array.isArray(value.gates?.internal_terms)) releases.push(value);
  }
  assert(releases.length <= 1, 'Expected at most one release declaration');
  return releases[0]?.gates.internal_terms ?? [];
}

async function noInternalTerms(text) {
  for (const term of await internalTerms()) {
    assert(!text.toLowerCase().includes(term.toLowerCase()), 'Contains an internal release term');
  }
}

test('README starts with a complete installation guide for teachers and pupils without internal terms', async () => {
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  assert.match(readme, /^# Sekundanten\n\n## For teachers and pupils\b/);
  const [learner, developer] = readme.split(/^## For developers\s*$/m);
  assert.ok(developer, 'Expected a separate developer section');
  const steps = learner.split('### Claude Desktop bundles on macOS and Windows\n')[1].split('\n### ')[0];
  assert.match(learner, /\[installation guide\]\(docs\/INSTALL\.md\)/);
  const installation = await readFile(new URL('../docs/INSTALL.md', import.meta.url), 'utf8');
  assert.deepEqual([...installation.matchAll(/^(\d)\. /gm)].map(match => match[1]), ['1', '2', '3', '4', '5', '6', '7', '8']);
  for (const wording of [/Settings/, /Desktop app/, /Extensions/, /Manage/, /Drag \.MCPB or \.DXT files here to install/, /Uninstall/, /Plugins/, /usage-.*jsonl/, /tray icon/, /Command-Q/, /Dra \.MCPB- eller \.DXT-filer hit för att installera/, new RegExp(`sekundanten-${releaseVersion.replaceAll('.', '\\.')}-macos-test\\.mcpb`), new RegExp(`sekundanten-${releaseVersion.replaceAll('.', '\\.')}-windows-test\\.mcpb`)])
    assert.match(installation, wording);
  assert.ok(installation.includes(`**${releaseVersion}**`));
  for (const wording of [/teacher/, /18 and over/, /uninstall the earlier/, /Settings → Desktop app → Extensions → Manage/, /Drag \.MCPB or \.DXT files here to install/, /publisher warning/, /usage-log warning/, /Developer mode starts ticked/, /Untick/, /Quit Desktop completely/, /tray icon/, /Command-Q/, /new chat/, /Start Sekundanten and tell me its version/, /logging choice/, /computer’s own disk/])
    assert.match(steps, wording);
  assert.ok(steps.includes(`**${releaseVersion}**`));
  assert.doesNotMatch(steps, /git clone|npm ci|```json|SHA-256|Node 24/);
  assert.match(steps, /\[installer checklist\]\(#teacher-and-installer-checklist\)/);
  assert.match(developer, /### Teacher and installer checklist/);
  assert.match(developer, /shasum -a 256/); assert.match(developer, /Get-FileHash -Algorithm SHA256/);
  assert.match(developer, /### Developer installation from GitHub/);
  assert(developer.includes(`git clone --branch v${releaseVersion} https://github.com/tikankika-projects/sekundanten.git sekundanten`));
  assert.match(developer, /Python 3/);
  assert.match(developer, /connector named `Sekundanten`/);
  assert.match(developer, /Node\.js 24 for production \(24\.11 minimum\)/);
  assert.match(developer, /Later major versions are allowed by the package but have not been checked/);
  assert.match(developer, /npm ci --ignore-scripts/);
  assert.match(developer, /--mode[\s\S]*local[\s\S]*--bundle[\s\S]*<installation>\/method-manifest\.json/);
  assert.match(developer, /"--developer-mode", "true"/);
  await noInternalTerms(learner);
});

test('the route table distinguishes dated client installation evidence from automated checks', async () => {
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  const table = readme.split('| Route | Recorded tests on macOS and Windows |\n')[1]?.split('\n\n')[0];
  assert.ok(table, 'Expected the installation route table');
  assert.deepEqual(table.split('\n'), [
    '| --- | --- |',
    '| A: Claude Desktop bundle | macOS: not yet tested. Windows: the 0.0.28 test bundle was installed and used on 25 November 2026, and the 0.0.33 test file was installed and used in Claude Desktop on a Windows 11 work computer on 2 December 2026; neither establishes full readiness. |',
    '| B: GitHub source installation | macOS and Windows: not yet tested. |',
  ]);
  assert.match(readme, /Earlier observations without both a full version and a date are not counted in this table/);
  assert.match(readme, /Automated test-suite results are separate evidence and do not establish that an installation route works in the intended client/);
  assert.ok(readme.indexOf('| Route |') < readme.indexOf('### Claude Desktop bundles'));
  const trial = await readFile(new URL('../docs/TRIAL.md', import.meta.url), 'utf8');
  assert.match(trial, /\[installation guide\]\(INSTALL\.md\)/);
  assert.match(trial, /## Teacher and installer checklist/);
  assert.match(trial, /Building and automated checks do not establish readiness in Desktop/);
});

test('current installation instructions avoid the earlier Desktop route and double-click wording', async () => {
  for (const file of ['README.md', 'docs/TRIAL.md', 'docs/WINDOWS.md']) {
    const text = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /Settings → Extensions(?! →)/, file);
    assert.doesNotMatch(text, /double-click/i, file);
  }
});

test('public Markdown uses public repository installation and reporting wording', async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const releases = [];
  for (const name of await readdir(root)) {
    if (!name.endsWith('-release.json')) continue;
    const value = JSON.parse(await readFile(new URL(`../${name}`, import.meta.url), 'utf8'));
    if (value.schemaVersion === 1 && Array.isArray(value.allow)) releases.push(value);
  }
  assert.ok(releases.length <= 1, 'Expected at most one release allow list');
  const allow = releases[0]?.allow;
  const tracked = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' });
  assert.equal(tracked.status, 0, tracked.stderr || String(tracked.error));
  const files = tracked.stdout.split('\0').filter(file => file.endsWith('.md')
    && !/^(?:methodology|node_modules|dist|\.git)\//.test(file)
    && (allow === undefined || allow.some(pattern => matchesGlob(file, pattern))));
  assert.ok(files.length > 0, 'Expected public Markdown files');
  for (const file of files) {
    const text = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /private repository|invited you|gh auth login|personal access token/i, file);
  }
});

test('CHANGELOG gives testers three to eight release lines without internal terms', async () => {
  const changelog = await readFile(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
  const escapedVersion = releaseVersion.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const section = new RegExp(`^## \\[${escapedVersion}\\] - \\d{4}-\\d{2}-\\d{2}\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, 'm').exec(changelog);
  assert(section, `Expected a dated section for release ${releaseVersion}`);
  const lines = section[1].split('\n').filter(line => line.trim() && !/^\s*#/.test(line));
  assert(lines.length >= 3 && lines.length <= 8, 'Expected three to eight bullet or text lines');
  await noInternalTerms(changelog);
});

test('README describes the method tools as one complete JSON text block', async () => {
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  assert.match(readme, /The method tools return one text block containing the complete result as JSON, without a separate `structuredContent` payload\./);
  assert.doesNotMatch(readme, /The method tools return structured results and the same information as JSON text/);
});

test('README states the own-client log-root contract gap beside the call-log bounds', async () => {
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  const gaps = readme.split('\n').find(line => line.startsWith('The call log has no enforced'));
  assert.ok(gaps, 'Expected the call-log bounds and visible-folder gap together');
  assert.match(gaps, /no enforced total byte limit or retention period/);
  assert.match(gaps, /On your own AI-client connection without a launcher, Sekundanten checks diagnostics against the package, the remembered parent and the connected study folder/);
  assert.match(gaps, /cannot observe every folder open in the AI client/);
  assert.match(gaps, /Complete checks need an explicit, non-empty list of absolute visible folder paths/);
  assert.match(gaps, /still accepts an empty list and checks only its known roots/);
  assert.match(gaps, /cannot promise that diagnostics are outside an unreported client folder/);
});

test('file guidance applies whenever the AI lacks exact bytes and the trial quotes both opening notices', async () => {
  for (const file of ['README.md', 'docs/TRIAL.md', 'docs/own-work.md']) {
    const text = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /Place images, PDFs and other non-text files/);
    assert.match(text, /If the AI does not hold a file’s exact bytes from the client, it asks you to put the file in `Osorterat` yourself/);
  }
  const trial = await readFile(new URL('../docs/TRIAL.md', import.meta.url), 'utf8');
  assert.match(trial, /Om AI:n inte har hela filen oförändrad lägger du den själv i Osorterat/);
  assert.match(trial, /box connection omits the sentence about files/);
});

test('Windows credential guidance distinguishes local client, local shell and box connections', async () => {
  const windows = await readFile(new URL('../docs/WINDOWS.md', import.meta.url), 'utf8');
  const guidance = windows.split('\n').find(line => line.startsWith('- **Connection credentials:**'));
  assert.ok(guidance, 'Expected credential guidance');
  assert.match(guidance, /Only .*local client connection needs no separate credential file/);
  assert.match(guidance, /Every local shell connection and every box connection.*requires an external credential file/);
  assert.match(guidance, /read-only box client route/);
  assert.match(guidance, /`SEKUNDANTEN_SHELL_CREDENTIAL_FILE`/);
});

test('Windows credential provisioning checks existing ownership before applying a protected user-only DACL', async () => {
  for (const file of ['tools/fixture-credential.mjs', 'docs/TRIAL.md']) {
    const source = await readFile(file, 'utf8');
    assert.doesNotMatch(source, /\.SetOwner\s*\(/, file);
    assert.doesNotMatch(source, /\bSet-Acl\b/, file);
    assert.match(source, /\[System\.IO\.File\]::SetAccessControl\(\$env:SEKUNDANTEN_SHELL_CREDENTIAL_FILE, \$acl\)/, file);
    assert.match(source, /\$existing = \[System\.IO\.File\]::GetAccessControl\(\$env:SEKUNDANTEN_SHELL_CREDENTIAL_FILE\)/, file);
    assert.match(source, /if \(\$existing\.GetOwner\(\[System\.Security\.Principal\.SecurityIdentifier\]\)\.Value -ne \$sid\.Value\) \{\s*throw 'The credential file must already be owned by the user who launches Sekundanten\.'\s*\}/, file);
    assert.ok(source.indexOf('$existing.GetOwner(') < source.indexOf('$acl = New-Object'), file);
    assert.match(source, /\$acl\.SetAccessRuleProtection\(\$true, \$false\)/, file);
    assert.match(source, /FileSystemAccessRule\(\$sid, 'FullControl', 'Allow'\)/, file);
  }
});

test('launch documentation names the declared entry and route credentials', async () => {
  const launch = JSON.parse(await readFile(new URL('../ps-launch.json', import.meta.url), 'utf8'));
  for (const file of ['docs/WORKSPACE.md', 'docs/GLOSSARY.md']) {
    const text = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
    const entry = /puts (?:the )?package-relative `([^`]+)` first in each route’s `args`/.exec(text)?.[1];
    assert.ok(entry, `Expected the declared entry in ${file}`);
    for (const [name, placement] of Object.entries(launch.placements)) for (const [routeName, route] of Object.entries(placement.routes)) {
      assert.equal(entry, route.args[0], `Wrong documented entry in ${file} for ${name}/${routeName}`);
    }
    assert.match(text, /declares `credential: \{mode: "none"\}` only for the local client route and a file credential for shell and box routes/);
  }
});

test('the glossary and trial distinguish routes, current state defaults and failed save evidence', async () => {
  const glossary = await readFile('docs/GLOSSARY.md', 'utf8'), trial = await readFile('docs/TRIAL.md', 'utf8');
  const route = glossary.split('**Route.**')[1].split('\n\n')[0];
  for (const value of ['client', 'shell', 'local-stdio', 'bridged']) assert.ok(route.includes(value), value);
  const state = glossary.split('**State folder.**')[1].split('\n\n')[0];
  assert.match(state, /XDG_CONFIG_HOME/); assert.match(state, /~\/\.config\/sekundanten/);
  assert.match(trial, /older saved texts can be read without changing them/i);
  assert.match(trial, /ask the AI to list and read an older text with the own-work tools, then save its visible text as a new file on your decision/i);
  assert.match(trial, /keep the original until you have checked it/i);
  assert.doesNotMatch(trial, /copy its words from an editor/i, 'There is one route for continuing an older text');
  assert.match(trial, /NOT_FOUND.*no save.*new.*id/is);
});

test('crash guidance explains unchanged old bytes, complete publication and checking a missing reply', async () => {
  const readme = await readFile('README.md', 'utf8');
  assert.match(readme, /prepared save record.*no journalled text.*never publishes the interrupted text/is);
  assert.match(readme, /before the replacement.*hidden temporary.*does not publish its text/is);
  assert.match(readme, /exclusive link publishes the complete file on every platform.*no visible partial file/is);
  assert.match(readme, /close the chat or the app.*finish even though you see no reply.*check the same save id/is);
});

test('sequential-edit guidance explains the confirmed-save race and an action to avoid it', async () => {
  for (const path of ['README.md', 'docs/TRIAL.md']) {
    const prose = await readFile(path, 'utf8');
    assert.match(prose, /sequential_external_edits/);
    assert.match(prose, /hand edit.*overwritten.*confirmed/is);
    assert.match(prose, /Do not edit a file by hand while the AI is saving it/);
  }
});

test('local folder-link substitution gap is stated in both public guides', async () => {
  for (const path of ['README.md', 'SECURITY.md']) {
    const prose = await readFile(path, 'utf8');
    assert.match(prose, /program already running on your computer.*deliberately swap a folder for a symbolic link.*between Sekundanten.s check and its write/is, path);
    assert.match(prose, /text could then be written somewhere else/i, path);
    assert.match(prose, /requires a program deliberately making that swap/i, path);
    assert.match(prose, /gap is not fixed in this release/i, path);
  }
});


test('Windows guides name Node saving, its share-denying lock and shared validation evidence', async () => {
  const files = ['README.md', 'docs/WINDOWS.md', 'docs/TRIAL.md', 'docs/own-work.md', 'docs/GLOSSARY.md', 'docs/WORKSPACE.md'];
  for (const file of files) {
    const text = await readFile(file, 'utf8');
    assert.match(text, /Windows[^.\n]*does not (?:need|use|require) Python/, file);
    assert.match(text, /share-denying open/, file);
    assert.match(text, /scanner|reader/, file);
    assert.match(text, /[Cc]loud.*network.*unsupported/, file);
    assert.match(text, file === 'docs/WINDOWS.md'
      ? /\[Windows validation evidence\]\(#validation-evidence\)/
      : /(?:docs\/)?WINDOWS\.md#validation-evidence/, file);
  }
  for (const file of ['README.md', 'docs/TRIAL.md']) {
    const text = await readFile(file, 'utf8');
    assert.match(text, /`local-windows`[^.\n]*Windows/, file);
    assert.match(text, /`local`[^.\n]*Linux[^.\n]*Python 3/, file);
  }
  const glossary = await readFile('docs/GLOSSARY.md', 'utf8');
  assert.match(glossary, /UV_FS_O_EXLOCK/); assert.match(glossary, /undocumented in Node/);
  const evidence = await readFile('docs/WINDOWS.md', 'utf8');
  assert.match(evidence, /Version 0\.0\.12 passed the whole automated suite on GitHub.s Windows Server/);
  assert.match(evidence, /Version 0\.0\.12 passed[^\n]*result recorded on 6 November 2026/);
  assert.match(evidence, /tester on Windows 11 with Node 24\.15/);
  assert.match(evidence, /full Windows 11 suite finished with failures and time-outs/);
  // Recorded platform evidence names the tested candidates, independently of the current package label.
  const linuxEvidence = "The whole automated suite passed on the project's Linux test machine for 0.0.19, 0.0.20 and 0.0.21. The manual Linux trial remains pending.";
  assert.equal(evidence.split('## Validation evidence\n').length, 2);
  assert.ok(evidence.split('## Validation evidence\n')[1].split('\n## ')[0].includes(linuxEvidence));
  assert.match(evidence, /Windows 11 under a standard account had 371 failures/);
  assert.match(evidence, /test fixtures and the documented shell-credential PowerShell instructions/);
  assert.match(evidence, /A complete manual run of 0\.0\.28's code on Windows 11 Home under a standard account, without Python, used Node v24\.22\.3 and the project's Windows test script: 2,670 tests, 2,493 passed, 0 failed, 0 cancelled and 177 skipped; the basis suite completed with 448 tests and 0 failed/);
  for (const file of ['README.md', 'docs/WORKSPACE.md', 'docs/WINDOWS.md']) {
    const text = await readFile(file, 'utf8');
    if (file !== 'docs/WINDOWS.md') {
      assert.ok(!text.includes(linuxEvidence), file);
      // The other guides must still lead to the one account of the Linux result.
      assert.ok(text.includes('WINDOWS.md#validation-evidence'), file);
    }
    assert.doesNotMatch(text, /The recorded full-suite Linux pass is for/, file);
    assert.match(text, /Automated results apply only to their named candidates/, file);
    assert.doesNotMatch(text, /Ubuntu whole-suite pass has been established|passed on Ubuntu/, file);
  }
});
