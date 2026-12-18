/** Build disposable repository copies; exercise only fabricated state. */
import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { testTime } from './time.mjs';
import { parse, stringify } from 'yaml';
import { readArchive, writeArchive } from '../scripts/chatgpt-plugin.mjs';

const root = await realpath(import.meta.dirname + '/..');
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const { build } = JSON.parse(await readFile(join(root, 'release-build.json'), 'utf8'));
const npmCli = process.env.npm_execpath ?? join(dirname(process.execPath),
  process.platform === 'win32' ? 'node_modules/npm/bin/npm-cli.js' : '../lib/node_modules/npm/bin/npm-cli.js');
let temporary, copy, output, chatgptOutput, unpacked, entries, manifest, npmCache, npmLogs;
const excluded = /(^|\/)(?:tests?|__tests__|\.git|\.claude|ci|scratch|coverage|__pycache__|\.bin)(\/|$)|(^|\/)(?:AGENTS\.md|CLAUDE\.md|\.env(?:\..*)?|\.DS_Store)$|\.(?:map|pyc)$/i;

function run(args, cwd = copy) {
  return spawnSync(process.execPath, args, { cwd, encoding: 'utf8', timeout: testTime(180_000),
    env: { ...process.env, npm_config_offline: 'true', npm_config_cache: npmCache, npm_config_logs_dir: npmLogs }, maxBuffer: 4 * 1024 * 1024 });
}
function success(result) { assert.equal(result.status, 0, result.stderr + result.stdout); }
async function files(directory, prefix = '') {
  const result = [];
  for (const entry of await readdir(join(directory, prefix), { withFileTypes: true })) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    result.push(...(entry.isDirectory() ? await files(directory, name) : [name]));
  }
  return result.sort();
}
function unpack(archive, destination) {
  success(run([join(copy, 'node_modules/@anthropic-ai/mcpb/dist/cli/cli.js'), 'unpack', archive, destination]));
}

before(async () => {
  temporary = await realpath(await mkdtemp(join(tmpdir(), 'sek-package-fiction-')));
  copy = join(temporary, 'repository');
  output = join(temporary, 'output');
  chatgptOutput = join(temporary, 'chatgpt-output');
  unpacked = join(temporary, 'unpacked');
  // Name only software inputs, so this also works in a source release without Git.
  const sources = ['src', 'tools', 'scripts', 'methodology', 'templates', 'assets', 'vendor', 'kit',
    'package.json', 'package-lock.json', 'release-build.json', 'tsconfig.json', 'sekundanten.mjs', 'ps-launch.json',
    'method-manifest.json', 'experiment-manifest.json', 'reviewing-text-experiment-manifest.json',
    'workspace-init-experiment-manifest.json', 'workspace-layout.json', 'course-layout.json', 'course-kinds.json',
    'context-declaration.json', 'method-library-inventory.json', 'LICENSE', 'README.md'];
  await mkdir(copy, { recursive: true });
  for (const name of sources) await cp(join(root, name), join(copy, name), { recursive: true });
  // Include the unused interval template too, exercising all three shipped header shapes.
  const layoutPath = join(copy, 'workspace-layout.json');
  const layout = JSON.parse(await readFile(layoutPath, 'utf8'));
  layout.layout.files.push({ path: 'mallar/intervall.md', source: 'templates/intervall.md', version: '0.0.1' });
  await writeFile(layoutPath, JSON.stringify(layout));
  // Fabricated public texts model the stripped candidate without changing authored sources.
  const schema = JSON.parse(await readFile(join(copy, 'vendor/public-metadata/public-metadata.schema.json'), 'utf8'));
  for (const name of (await files(join(copy, 'methodology'))).filter(name => name.endsWith('.md'))) {
    const path = join(copy, 'methodology', name);
    const source = await readFile(path, 'utf8');
    const metadata = parse(source.match(/^---\r?\n([\s\S]*?)^---/m)[1]);
    const publicMetadata = Object.fromEntries(Object.entries(metadata).filter(([key]) => Object.hasOwn(schema.properties, key)));
    publicMetadata.author = 'Fabricated package author';
    await writeFile(path, `---\n${stringify(publicMetadata)}---\n\n# Fabricated method\n\nA fabricated public body.\n`);
  }
  // The build tools are read only; the script installs its own locked production modules.
  await symlink(join(root, 'node_modules'), join(copy, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  await mkdir(join(copy, 'dist'), { recursive: true });
  await writeFile(join(copy, 'dist/stale.js'), 'throw new Error("stale build");');
  await mkdir(join(copy, 'src/tests'), { recursive: true });
  await writeFile(join(copy, 'src/tests/fabricated.ts'), 'export const fabricated = true;\n');
  success(run([join(root, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.json']));
  success(run(['--input-type=module', '-e', "import { refreshMethodHashes } from './tools/refresh-method-hashes.mjs'; await refreshMethodHashes();"]));
  await writeFile(join(copy, 'methodology/undeclared-fixture.md'), '# Fabricated undeclared text\n');
  await mkdir(output);
  assert.deepEqual(await readdir(output), []);
  npmCache = join(temporary, 'npm-cache'); npmLogs = join(temporary, 'npm-logs');
  // Read the configured dependency cache; every npm write belongs to this fixture.
  const located = spawnSync(process.execPath, [npmCli, 'config', 'get', 'cache'], {
    cwd: copy, encoding: 'utf8', env: { ...process.env,
      ...(process.platform === 'win32' && process.env.SEK_TEST_NPM_LOCALAPPDATA !== undefined
        ? { LOCALAPPDATA: process.env.SEK_TEST_NPM_LOCALAPPDATA || undefined } : {}), npm_config_logs_dir: npmLogs },
  });
  success(located);
  await cp(join(located.stdout.trim(), '_cacache'), join(npmCache, '_cacache'), { recursive: true });
  // Borrow installed build tools offline, with a private copy of the dependency cache.
  // The release step separately proves npm ci with an empty cache.
  for (const [command, ...args] of build.steps.slice(1)) {
    assert.equal(command, 'npm');
    success(run([npmCli, ...args.map(arg => arg === '{OUT}' ? output : arg)]));
  }
  // Keep the focused ChatGPT fixture separate from the four declared release outputs.
  success(run([npmCli, 'run', 'package', '--', '--chatgpt', '--output-dir', chatgptOutput]));
  unpack(join(output, `${pkg.name}-${pkg.version}-macos-test.mcpb`), unpacked);
  entries = await files(unpacked);
  manifest = JSON.parse(await readFile(join(unpacked, 'manifest.json'), 'utf8'));
}, { timeout: testTime(420_000) });
after(async () => { if (temporary) await rm(temporary, { recursive: true, force: true }); });

test('the declared packaging steps leave exactly the promised archives in the offline fixture', async () => {
  const names = await readdir(output);
  assert.equal(names.length, build.expect_count);
  assert.deepEqual(names.sort(), [`${pkg.name}-${pkg.version}-windows-test.mcpb`, `${pkg.name}-${pkg.version}-macos-test.mcpb`,
    `${pkg.name}-${pkg.version}-chatgpt-test.zip`, `${pkg.name}-${pkg.version}-chatgpt-developer-test.zip`].sort());
  for (const name of names) {
    assert.match(name, /^[A-Za-z0-9._\-]+$/);
    assert.ok(build.outputs.some(pattern => new RegExp('^' + pattern.split('*')
      .map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$').test(name)), name);
    const file = await lstat(join(output, name));
    assert.equal(file.isFile(), true); assert.equal(file.nlink, 1);
    // Inspect central-directory entries before unpacking can hide duplicate names.
    const bytes = await readFile(join(output, name));
    const end = bytes.length - 22;
    assert.equal(bytes.readUInt32LE(end), 0x06054b50);
    const count = bytes.readUInt16LE(end + 10), paths = new Set();
    let offset = bytes.readUInt32LE(end + 16);
    for (let index = 0; index < count; index++) {
      assert.equal(bytes.readUInt32LE(offset), 0x02014b50);
      assert.ok([0, 8].includes(bytes.readUInt16LE(offset + 10)), 'Only stored or deflated ZIP entries');
      const length = bytes.readUInt16LE(offset + 28);
      const path = bytes.toString('utf8', offset + 46, offset + 46 + length);
      assert.equal(paths.has(path.toLowerCase()), false, `Duplicate or case-colliding ZIP path: ${path}`);
      paths.add(path.toLowerCase());
      assert.doesNotMatch(path, /(^|\/)\.git(\/|$)/i);
      assert.notEqual((bytes.readUInt32LE(offset + 38) >>> 16) & 0o170000, 0o120000, 'No ZIP symbolic links');
      offset += 46 + length + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
    }
    assert.equal(offset, end);
  }
});

test('all learner archives exclude the source-only box set-up entry', async () => {
  for (const directory of [output, chatgptOutput]) for (const name of await readdir(directory)) {
    if (!/\.(?:mcpb|zip)$/.test(name)) continue;
    const archive = readArchive(await readFile(join(directory, name)));
    assert.equal(Object.hasOwn(archive, 'dist/box-setup.js'), false, name);
    assert.equal(JSON.parse(Buffer.from(archive['package.json']).toString()).bin['sekundanten-box-setup'], 'dist/box-setup.js');
  }
});

test('the second declared archive is a Windows bundle after both builds reuse the same checkout', async () => {
  const destination = join(temporary, 'declared-windows');
  unpack(join(output, `${pkg.name}-${pkg.version}-windows-test.mcpb`), destination);
  const windows = JSON.parse(await readFile(join(destination, 'manifest.json'), 'utf8'));
  assert.deepEqual(windows.compatibility.platforms, ['win32']);
  assert.equal(windows.version, pkg.version);
  assert.deepEqual(windows.server, manifest.server);
  assert.ok((await files(destination)).includes('dist/index.js'));
  assert.deepEqual(await files(destination), entries);
  const mac = structuredClone(manifest);
  mac.compatibility.platforms = ['win32'];
  assert.deepEqual(windows, mac, 'Only the declared platform differs');
  for (const name of entries.filter(name => name !== 'manifest.json'))
    assert.deepEqual(await readFile(join(destination, name)), await readFile(join(unpacked, name)), name);
});

test('every release archive keeps the repository launch declaration byte for byte', async () => {
  const expected = await readFile(join(root, 'ps-launch.json'));
  for (const name of await readdir(output)) {
    const files = readArchive(await readFile(join(output, name)));
    assert.ok(Object.hasOwn(files, 'ps-launch.json'), name);
    assert.deepEqual(Buffer.from(files['ps-launch.json']), expected, name);
  }
});

test('the separate ChatGPT fixture keeps both modes alongside the four release outputs', async () => {
  assert.deepEqual((await readdir(chatgptOutput)).sort(), [
    `${pkg.name}-${pkg.version}-macos-test.mcpb`, `${pkg.name}-${pkg.version}-chatgpt-test.zip`,
    `${pkg.name}-${pkg.version}-chatgpt-developer-test.zip`,
  ].sort());
  assert.deepEqual((await readdir(output)).sort(), [
    `${pkg.name}-${pkg.version}-macos-test.mcpb`, `${pkg.name}-${pkg.version}-windows-test.mcpb`,
    `${pkg.name}-${pkg.version}-chatgpt-test.zip`, `${pkg.name}-${pkg.version}-chatgpt-developer-test.zip`,
  ].sort());
});

test('the ChatGPT archive adds only its two root declarations and starts from its installed folder', { timeout: testTime(180_000) }, async () => {
  const archive = join(chatgptOutput, `${pkg.name}-${pkg.version}-chatgpt-test.zip`);
  const destination = join(temporary, 'chatgpt');
  unpack(archive, destination);
  const names = await files(destination);
  assert.deepEqual(names, [...entries, '.codex-plugin/plugin.json', '.mcp.json'].sort());
  for (const name of entries)
    assert.deepEqual(await readFile(join(destination, name)), await readFile(join(unpacked, name)), name);
  const plugin = JSON.parse(await readFile(join(destination, '.codex-plugin/plugin.json'), 'utf8'));
  assert.equal(plugin.name, 'sekundanten');
  assert.equal(plugin.version, pkg.version);
  assert.equal(plugin.description, 'Sekundanten: method support and your study folder, as a local test version.');
  assert.equal(plugin.interface.longDescription, 'Sekundanten gives method support for studying and works in your own study folder on this computer: it connects or creates the folder, keeps your own texts and courses, and delivers the method texts. Local test version.');
  assert.deepEqual(plugin.author, manifest.author);
  assert.equal(plugin.mcpServers, './.mcp.json');
  assert.equal(plugin.interface.displayName, 'Sekundanten');
  assert.ok(plugin.interface.shortDescription.length <= 30);
  assert.equal(plugin.interface.developerName, manifest.author.name);
  assert.equal(plugin.interface.category, 'Education');
  assert.deepEqual(plugin.interface.capabilities, ['Read', 'Write']);
  const config = JSON.parse(await readFile(join(destination, '.mcp.json'), 'utf8'));
  const server = config.mcpServers.sekundanten;
  assert.deepEqual(server, { type: 'stdio', command: 'node', cwd: '.', args: manifest.server.mcp_config.args
    .map(arg => arg.replaceAll('${__dirname}/', './').replaceAll('${user_config.developer_mode}', 'false')) });
  assert.doesNotMatch(JSON.stringify({ plugin, config }), /\$\{/);
  const checked = run(['tools/check-chatgpt.mjs', archive]);
  success(checked);
  assert.equal(JSON.parse(checked.stdout).ready, true);
  const client = new Client({ name: 'fabricated-chatgpt-package-check', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: server.args,
    cwd: join(destination, server.cwd), stderr: 'pipe',
    env: { ...process.env, SEKUNDANTEN_STATE_DIR: join(temporary, 'chatgpt-state') } });
  let stderr = '';
  transport.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4096); });
  try {
    await client.connect(transport);
    assert.deepEqual(client.getServerVersion(), { name: pkg.name, version: pkg.version }, stderr);
    const listing = await client.listTools();
    for (const name of ['sekundanten_start', 'support_discover', 'init_workspace_sek', 'own_work_create'])
      assert.ok(listing.tools.some(tool => tool.name === name), name);
    const start = await client.callTool({ name: 'sekundanten_start', arguments: {} });
    assert.equal(start.structuredContent.loggingNotice.en.includes('Developer mode is on.'), false);
    const bytes = await readFile(archive);
    console.log(`ChatGPT smoke: ${bytes.length} bytes; ${names.length} files; sha256 ${createHash('sha256').update(bytes).digest('hex')}; MCP initialise and tools/list passed; developer mode off`);
  } finally { await client.close(); }
});

test('the developer ChatGPT archive keeps the same payload and discloses usage logging at start', { timeout: testTime(180_000) }, async () => {
  const archive = join(chatgptOutput, `${pkg.name}-${pkg.version}-chatgpt-developer-test.zip`);
  const destination = join(temporary, 'chatgpt-developer');
  unpack(archive, destination);
  assert.deepEqual(await files(destination), [...entries, '.codex-plugin/plugin.json', '.mcp.json'].sort());
  for (const name of entries)
    assert.deepEqual(await readFile(join(destination, name)), await readFile(join(unpacked, name)), name);
  const checked = run(['tools/check-chatgpt.mjs', archive]);
  success(checked);
  assert.equal(JSON.parse(checked.stdout).name, 'sekundanten-developer');
  const { mcpServers: { sekundanten: server } } = JSON.parse(await readFile(join(destination, '.mcp.json'), 'utf8'));
  const home = join(temporary, 'developer-home');
  await mkdir(home);
  const client = new Client({ name: 'fabricated-developer-package-check', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: server.args,
    cwd: join(destination, server.cwd), stderr: 'pipe', env: { ...process.env,
      HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, 'local'), XDG_CONFIG_HOME: join(home, 'config'),
      SEKUNDANTEN_STATE_DIR: join(home, 'state') } });
  try {
    await client.connect(transport);
    assert.deepEqual(client.getServerVersion(), { name: pkg.name, version: pkg.version });
    const listing = await client.listTools();
    for (const name of ['sekundanten_start', 'support_discover', 'init_workspace_sek', 'own_work_create'])
      assert.ok(listing.tools.some(tool => tool.name === name), name);
    const choice = listing.tools.find(tool => tool.name === 'usage_log_choice_sek');
    assert.deepEqual(choice?.inputSchema.properties.action.enum, ['continue_without_log', 'continue_with_log', 'stop_log']);
    const start = await client.callTool({ name: 'sekundanten_start', arguments: {} });
    assert.equal(start.isError, undefined);
    assert.match(start.structuredContent.loggingNotice.en, /usage log/i);
    assert.match(start.structuredContent.loggingNotice.en, /choos\w*.*continue.*without.*log/i);
  } finally { await client.close(); }
});

test('the checker refuses a valid archive without its versioned mode name', async () => {
  const path = join(temporary, 'unknown-plugin.zip');
  await cp(join(chatgptOutput, `${pkg.name}-${pkg.version}-chatgpt-test.zip`), path);
  const checked = run(['tools/check-chatgpt.mjs', path]);
  assert.notEqual(checked.status, 0, checked.stdout);
  assert.match(checked.stderr, /archive name/i);
});

for (const developer of [false, true]) test(`the checker refuses the ${developer ? 'developer' : 'ordinary'} archive under the other mode's name`, async () => {
  const filename = `${pkg.name}-${pkg.version}-chatgpt${developer ? '-developer' : ''}-test.zip`;
  const otherName = `${pkg.name}-${pkg.version}-chatgpt${developer ? '' : '-developer'}-test.zip`;
  const directory = join(temporary, `misnamed-${developer}`);
  await mkdir(directory);
  await cp(join(chatgptOutput, filename), join(directory, otherName));
  const checked = run(['tools/check-chatgpt.mjs', join(directory, otherName)]);
  assert.notEqual(checked.status, 0, checked.stdout);
  assert.match(checked.stderr, /developer.mode|derivation/i);
});

for (const [label, mutate, reason] of [
  ['invalid plugin JSON', files => { files['.codex-plugin/plugin.json'] = Buffer.from('{'); }, /JSON/],
  ['missing interface', files => changeJSON(files, '.codex-plugin/plugin.json', value => { delete value.interface; }), /derivation/],
  ['long short description', files => changeJSON(files, '.codex-plugin/plugin.json', value => { value.interface.shortDescription = 'x'.repeat(31); }), /derivation/],
  ['invalid MCP JSON', files => { files['.mcp.json'] = Buffer.from('{'); }, /JSON/],
  ['argument drift', files => changeJSON(files, '.mcp.json', value => { value.mcpServers.sekundanten.args.push('--fabricated'); }), /derivation/],
  ['unresolved placeholder', files => changeJSON(files, '.mcp.json', value => { value.mcpServers.sekundanten.args[0] = '${PLUGIN_ROOT}/sekundanten.mjs'; }), /derivation|placeholder/],
  ['developer mode on', files => changeJSON(files, '.mcp.json', value => { value.mcpServers.sekundanten.args[value.mcpServers.sekundanten.args.length - 1] = 'true'; }), /developer.mode|derivation/i],
  ...['description', 'longDescription'].flatMap(field => ['MCP', 'stdio', 'method delivery'].map(term =>
    [`internal term ${term} in ${field}`, files => changeJSON(files, '.codex-plugin/plugin.json', value => {
      (field === 'description' ? value : value.interface)[field] = `Fabricated ${term} description`;
    }), /derivation/])),
  ...[
    ['literal true', args => { args[args.length - 1] = 'true'; }],
    ['missing option', args => { args.splice(-2); }],
    ['duplicate false', args => { args.push('--developer-mode', 'false'); }],
    ['duplicate true', args => { args.push('--developer-mode', 'true'); }],
    ['duplicate assignment syntax', args => { args.push('--developer-mode=true'); }],
  ].map(([label, change]) => [`matching manifest and config with developer mode ${label}`, files => {
    changeJSON(files, 'manifest.json', value => change(value.server.mcp_config.args));
    changeJSON(files, '.mcp.json', value => change(value.mcpServers.sekundanten.args));
  }, /developer.mode/i]),
  ...['extra.txt', '.codex-plugin/extra.json', 'dist/extra.js', 'node_modules/zod/extra.js',
    'vendor/init-basis/extra.mjs'].map(name => [`extra payload file ${name}`, files => {
      files[name] = Buffer.from('Fabricated extra file');
    }, /Unexpected archive file/]),
  ['missing entry', files => { delete files['sekundanten.mjs']; }, /Missing archive file/],
  ['missing launch declaration', files => { delete files['ps-launch.json']; }, /Missing archive file: ps-launch\.json/],
  ['missing method bundle', files => { delete files['method-manifest.json']; }, /Missing archive file/],
  ['invalid bundle manifest', files => changeJSON(files, 'manifest.json', value => { delete value.server; }), /bundle manifest/],
  ['unstripped private section', files => { files['methodology/foundation.md'] = Buffer.concat([files['methodology/foundation.md'], Buffer.from('\n## Working Log\n\nFabricated note.\n')]); }, /Unstripped/],
  ['invalid public metadata', files => { files['methodology/foundation.md'] = Buffer.from(Buffer.from(files['methodology/foundation.md']).toString('utf8').replace('---\n', '---\nprivate_note: Fabricated\n')); }, /public metadata/],
  ['damaged method body', files => { files['methodology/foundation.md'] = Buffer.concat([files['methodology/foundation.md'], Buffer.from('\nFabricated changed body.\n')]); }, /hash|bytes|mismatch/i],
]) test(`the ChatGPT checker refuses ${label}`, { timeout: testTime(30_000) }, async () => {
  const files = readArchive(await readFile(join(chatgptOutput, `${pkg.name}-${pkg.version}-chatgpt-test.zip`)));
  mutate(files);
  const directory = join(temporary, 'mutated');
  await mkdir(directory, { recursive: true });
  const path = join(directory, `${pkg.name}-${pkg.version}-chatgpt-test.zip`);
  await writeFile(path, writeArchive(files));
  const checked = run(['tools/check-chatgpt.mjs', path]);
  assert.notEqual(checked.status, 0, checked.stdout);
  assert.match(checked.stderr, reason);
});

test('the ChatGPT checker refuses contradictory ZIP header names', async () => {
  const bytes = await readFile(join(chatgptOutput, `${pkg.name}-${pkg.version}-chatgpt-test.zip`));
  bytes[30] = 'X'.charCodeAt(0);
  const path = join(temporary, 'contradictory-plugin.zip');
  await writeFile(path, bytes);
  const checked = run(['tools/check-chatgpt.mjs', path]);
  assert.notEqual(checked.status, 0, checked.stdout);
  assert.match(checked.stderr, /local.*name|name.*differ/i);
});

function changeJSON(files, name, mutate) {
  const value = JSON.parse(Buffer.from(files[name]).toString('utf8'));
  mutate(value);
  files[name] = Buffer.from(JSON.stringify(value));
}

test('the manifest declares the approved macOS client launch and package identity', () => {
  assert.equal(manifest.manifest_version, '0.3');
  assert.equal(manifest.name, pkg.name);
  assert.equal(manifest.display_name, 'Sekundanten');
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.description, pkg.description);
  assert.equal(manifest.license, 'PolyForm-Noncommercial-1.0.0');
  assert.deepEqual(manifest.compatibility, { platforms: ['darwin'], runtimes: { node: pkg.engines.node } });
  assert.equal(manifest.tools_generated, true);
  assert.deepEqual(manifest.user_config, { developer_mode: { type: 'boolean', title: 'Developer mode',
    description: 'Developer mode (on by default in this test version). Sekundanten keeps a usage log on this computer: which tools are called, how they go and which kinds of document change; never what you write, no file names, no names. Entries older than 30 days are removed, and nothing is sent by itself; you are reminded to send it to those who build Sekundanten. If the log cannot be written, the work stops until you choose to continue without it. Untick to turn it off.',
    default: true, required: false } });
  assert.deepEqual(manifest.server, { type: 'node', entry_point: 'sekundanten.mjs', mcp_config: {
    command: 'node', args: ['${__dirname}/sekundanten.mjs', '--mode', 'local', '--route', 'client',
      '--connection-mode', 'local-stdio', '--bundle', '${__dirname}/method-manifest.json', '--writer-lock', 'node-only', '--developer-mode', '${user_config.developer_mode}'],
  } });
});

test('the archive keeps declared sources and lockfile, without development files or stale output', async () => {
  for (const name of entries.filter(name => !name.startsWith('node_modules/'))) assert.equal(excluded.test(name), false, name);
  for (const name of ['dist/stale.js', 'methodology/undeclared-fixture.md', 'scripts/package.mjs',
    'node_modules/typescript/package.json', 'node_modules/@anthropic-ai/mcpb/package.json']) assert.ok(!entries.includes(name), name);
  const declaration = JSON.parse(await readFile(join(copy, 'method-manifest.json'), 'utf8'));
  const layout = JSON.parse(await readFile(join(copy, 'workspace-layout.json'), 'utf8'));
  const expected = new Set([...declaration.texts.map(text => text.path), ...layout.layout.files.map(file => file.source)]);
  for (const name of [...expected, 'ps-launch.json', 'package-lock.json', 'workspace-layout.json', 'course-layout.json', 'course-kinds.json',
    'context-declaration.json', 'method-library-inventory.json', 'vendor/init-basis/basis.mjs',
    'vendor/init-basis/context.mjs', 'vendor/init-basis/examples/markers.json', 'vendor/ps-metadata-001/metadata.mjs']) {
    assert.ok(entries.includes(name), name);
    assert.deepEqual(await readFile(join(unpacked, name)), await readFile(join(copy, name)), name);
  }
  for (const name of entries.filter(name => name.startsWith('methodology/') && name.endsWith('.md'))) {
    const source = await readFile(join(unpacked, name), 'utf8');
    assert.doesNotMatch(source, /^#{1,6}\s+(?:State|Working Log)\s*#*\s*$/m, name);
  }
  const notice = (await readFile(join(copy, 'LICENSE'), 'utf8')).match(/^Required Notice: Copyright \(c\) \d{4} (.+)$/m);
  assert.deepEqual(manifest.author, { name: notice[1] });
  assert.ok(entries.includes('node_modules/@modelcontextprotocol/sdk/package.json'));
  assert.deepEqual(entries.filter(name => name.startsWith('methodology/')), [...expected].filter(name => name.startsWith('methodology/')).sort());
});

test('a dependency path containing a tests segment is kept unchanged', async () => {
  const name = 'node_modules/zod/src/v3/tests/array.test.ts';
  assert.ok(entries.includes(name), name);
  assert.deepEqual(await readFile(join(unpacked, name)), await readFile(join(root, name)));
});

test('the project’s own compiled tests folder is excluded', async () => {
  assert.match(await readFile(join(copy, 'dist/tests/fabricated.js'), 'utf8'), /export const fabricated = true/);
  assert.ok(!entries.includes('dist/tests/fabricated.js'));
});

test('all three shipped template header shapes pass and keep their bytes', async () => {
  for (const name of ['kontext', 'manifest', 'intervall']) {
    const path = `templates/${name}.md`;
    assert.deepEqual(await readFile(join(unpacked, path)), await readFile(join(root, path)));
  }
});

for (const choice of ['default', 'false']) test(`the unpacked bundle initialises with its opening notice (developer mode: ${choice})`, { timeout: testTime(30_000) }, async () => {
  const developer = choice === 'default' ? String(manifest.user_config.developer_mode.default) : choice;
  const client = new Client({ name: 'fabricated-package-check', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath, cwd: unpacked, stderr: 'pipe',
    args: manifest.server.mcp_config.args.map(arg => arg.replaceAll('${__dirname}', unpacked).replaceAll('${user_config.developer_mode}', developer)),
    env: { ...process.env, SEKUNDANTEN_STATE_DIR: join(temporary, 'state') } });
  let stderr = '';
  transport.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4096); });
  try {
    await client.connect(transport);
    assert.equal(client.getServerVersion()?.version, pkg.version, stderr);
    const listing = await client.listTools();
    for (const name of ['support_discover', 'init_workspace_sek', 'own_work_create'])
      assert.ok(listing.tools.some(tool => tool.name === name), name);
    assert.equal(listing.tools.some(tool => tool.name === 'describe_workspace_sek'), false);
    const start = await client.callTool({ name: 'sekundanten_start', arguments: {} });
    assert.equal(start.structuredContent.loggingNotice.en.includes('Developer mode is on.'), developer === 'true');
    assert.equal(start.structuredContent.loggingNotice.sv.includes('Utvecklarläge är på.'), developer === 'true');
    assert.deepEqual(JSON.parse(start.content[0].text), start.structuredContent);
    const archive = join(output, `${pkg.name}-${pkg.version}-macos-test.mcpb`);
    const bytes = await readFile(archive);
    console.log(`darwin smoke: ${bytes.length} bytes; ${entries.length} files; sha256 ${createHash('sha256').update(bytes).digest('hex')}; MCP initialise and tools/list passed`);
  } finally { await client.close(); }
});

test('the unpacked bundle installs and copies all 36 fabricated library files', async () => {
  const { WorkspaceInit } = await import(pathToFileURL(join(unpacked, 'dist/init-workspace.js')).href);
  const { CourseInit } = await import(pathToFileURL(join(unpacked, 'dist/init-course.js')).href);
  const parent = join(temporary, 'allowed'), study = join(parent, 'study');
  await mkdir(parent);
  const init = await WorkspaceInit.configure(unpacked, parent, pkg.version, { stateDir: join(temporary, 'library-state') });
  const asked = await init.run({ location: study });
  const made = await init.run({ location: study, confirm: asked.confirmation.token });
  assert.equal(made.ok, true, JSON.stringify(made));
  const courses = await CourseInit.configure(unpacked, init.config);
  const request = { workspaceRef: made.workspace.ref, name: 'Fabricated packaged course', operationId: randomUUID() };
  const proposal = await courses.run(study, request);
  const course = await courses.run(study, { ...request, confirm: proposal.confirmation.token });
  assert.equal(course.ok, true, JSON.stringify(course));
  const layout = JSON.parse(await readFile(join(unpacked, 'workspace-layout.json'), 'utf8'));
  const methods = layout.layout.files.filter(file => file.source.startsWith('methodology/'));
  assert.equal(methods.length, 36);
  for (const file of methods) {
    const source = await readFile(join(unpacked, file.source));
    assert.deepEqual(await readFile(join(study, file.path)), source, file.source);
    assert.deepEqual(await readFile(join(study, course.course.folder, 'method', file.path.slice('mallar/'.length))), source, file.source);
  }
});

test('Windows packaging is explicitly named as a test and retains the Node writer lock', { timeout: testTime(180_000) }, async () => {
  const licence = await readFile(join(copy, 'LICENSE'), 'utf8');
  await writeFile(join(copy, 'LICENSE'), licence.replace(/^Required Notice:.*$/m, 'Required Notice: Copyright (c) 2026 Fabricated package author'));
  try { success(run(['scripts/package.mjs', '--platform', 'win32'])); }
  finally { await writeFile(join(copy, 'LICENSE'), licence); }
  const destination = join(temporary, 'windows');
  unpack(join(copy, 'artifacts', `${pkg.name}-${pkg.version}-windows-test.mcpb`), destination);
  const windows = JSON.parse(await readFile(join(destination, 'manifest.json'), 'utf8'));
  assert.deepEqual(windows.compatibility.platforms, ['win32']);
  assert.deepEqual(windows.server, manifest.server);
  assert.deepEqual(windows.author, { name: 'Fabricated package author' });
});

test('a selected symbolic link is refused', { timeout: testTime(180_000) }, async t => {
  const readme = join(copy, 'README.md');
  await rm(readme);
  try {
    try { await symlink(join(copy, 'LICENSE'), readme); }
    catch (error) {
      if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
      t.skip('Windows symlink privilege is unavailable (EPERM); enable Developer Mode or the required privilege');
      return;
    }
    const result = run(['scripts/package.mjs', '--output-dir', temporary]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr + result.stdout, /symbolic link/i);
  } finally {
    await rm(readme, { force: true });
    await cp(join(root, 'README.md'), readme);
  }
});

test('a missing declared template is refused', { timeout: testTime(180_000) }, async () => {
  const file = join(copy, 'templates/kontext.md');
  const original = await readFile(file);
  await rm(file);
  try {
    const result = run(['scripts/package.mjs', '--output-dir', temporary]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr + result.stdout, /ENOENT.*templates[\\/]kontext\.md/);
  } finally { await writeFile(file, original); }
});

test('the development declaration is refused even in a disposable tree', async () => {
  const file = join(copy, 'sample-release.json');
  await writeFile(file, '{}');
  try {
    const result = run(['scripts/package.mjs']);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr + result.stdout, /checkout of the release candidate/i);
    assert.doesNotMatch(result.stderr + result.stdout, /test.only|bypass/i);
  } finally { await rm(file); }
});

for (const section of ['State', 'Working Log']) test(`an unstripped ${section} section is refused`, async () => {
  const file = join(copy, 'methodology/foundation.md'), original = await readFile(file, 'utf8');
  await writeFile(file, original + `\n## ${section}\n\nFabricated private note.\n`);
  try {
    const result = run(['scripts/package.mjs']);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr + result.stdout, /unstripped methodology text/i);
  } finally { await writeFile(file, original); }
});

for (const section of ['State', 'Working Log']) test(`a template with an unstripped ${section} section is refused`, async () => {
  const file = join(copy, 'templates/kontext.md'), original = await readFile(file, 'utf8');
  await writeFile(file, original + `\n## ${section}\n\nFabricated private note.\n`);
  try {
    const result = run(['scripts/package.mjs']);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr + result.stdout, /unstripped .*text.*templates\/kontext\.md/i);
  } finally { await writeFile(file, original); }
});

test('frontmatter outside the public metadata schema is refused', async () => {
  const file = join(copy, 'methodology/foundation.md'), original = await readFile(file, 'utf8');
  await writeFile(file, original.replace('---\n', '---\nprivate_note: Fabricated note\n'));
  try {
    const result = run(['scripts/package.mjs']);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr + result.stdout, /public metadata/i);
  } finally { await writeFile(file, original); }
});

test('an altered launch placement requires review before packaging', { timeout: testTime(180_000) }, async () => {
  const file = join(copy, 'ps-launch.json'), original = await readFile(file);
  const launch = JSON.parse(original);
  launch.placements['local-macos'].routes.client.args.push('--workspace', 'fabricated');
  await writeFile(file, JSON.stringify(launch));
  try {
    const result = run(['scripts/package.mjs', '--output-dir', temporary]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr + result.stdout, /ps-launch\.json no longer matches the arguments/);
  } finally { await writeFile(file, original); }
});

test('unsupported platforms and empty output directories are refused', () => {
  for (const args of [['--platform', 'linux'], ['--output-dir', '']]) {
    const result = run(['scripts/package.mjs', ...args]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr + result.stdout, /Usage:/);
  }
});

for (const name of ['vendor/init-basis/test/basis.test.mjs', 'vendor/init-basis/.env',
  'vendor/init-basis/../init-basis/basis.mjs']) test(`a built literal cannot include the excluded or parent-segment input ${name}`, async () => {
  const source = join(copy, 'src/package-input-fixture.ts');
  const hidden = join(copy, 'vendor/init-basis/.env');
  await writeFile(source, `export const fixturePath = ${JSON.stringify(name)};\n`);
  if (name.endsWith('.env')) await writeFile(hidden, 'Fabricated bundle exclusion fixture.\n');
  try {
    const result = run(['scripts/package.mjs', '--output-dir', temporary]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr + result.stdout, /runtime input.*excluded|parent.*segment/i);
  } finally {
    await rm(source);
    if (name.endsWith('.env')) await rm(hidden);
  }
});
