import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createChatGPTDeclarations, declaredInputs, readArchive, writeArchive } from '../scripts/chatgpt-plugin.mjs';

test('the shared package inputs include the launch declaration at the package root', () => {
  assert.ok(declaredInputs({ texts: [] }, { layout: { files: [] } }).has('ps-launch.json'));
});

const manifest = () => ({ name: 'sekundanten', version: '1.2.3', description: 'Fabricated study support',
  display_name: 'Sekundanten', author: { name: 'Fabricated author' },
  server: { mcp_config: { command: 'node', args: ['${__dirname}/sekundanten.mjs', '--mode', 'local',
    '--route', 'client', '--connection-mode', 'local-stdio', '--bundle', '${__dirname}/method-manifest.json',
    '--writer-lock', 'node-only', '--developer-mode', '${user_config.developer_mode}'] } } });

test('ChatGPT declarations derive their identity and arguments from the bundle manifest', () => {
  const source = manifest(), before = structuredClone(source);
  const { plugin, config } = createChatGPTDeclarations(source);
  assert.deepEqual(source, before);
  assert.equal(plugin.version, source.version);
  assert.equal(plugin.description, 'Sekundanten: method support and your study folder, as a local test version.');
  assert.equal(plugin.interface.longDescription, 'Sekundanten gives method support for studying and works in your own study folder on this computer: it connects or creates the folder, keeps your own texts and courses, and delivers the method texts. Local test version.');
  assert.equal(plugin.interface.developerName, source.author.name);
  assert.deepEqual(config.mcpServers.sekundanten, { type: 'stdio', command: 'node', cwd: '.', args: [
    './sekundanten.mjs', '--mode', 'local', '--route', 'client', '--connection-mode', 'local-stdio',
    '--bundle', './method-manifest.json', '--writer-lock', 'node-only', '--developer-mode', 'false'] });
});

test('developer declarations retain the payload route and select a distinct identity and usage logging', () => {
  const source = manifest(), before = structuredClone(source);
  const ordinary = createChatGPTDeclarations(source);
  const { plugin, config } = createChatGPTDeclarations(source, true);
  assert.deepEqual(source, before);
  assert.equal(plugin.name, 'sekundanten-developer');
  assert.equal(plugin.interface.displayName, 'Sekundanten (developer mode)');
  assert.ok([...plugin.interface.shortDescription].length <= 30);
  for (const text of [plugin.description, plugin.interface.longDescription]) {
    assert.match(text, /usage log.*on this computer/i);
    assert.match(text, /tells you at start that (?:it|the log) is kept/i);
    assert.match(text, /ask to stop or restart it, check its status or export it/i);
    assert.match(text, /if the log cannot be written, you are asked whether to continue without it/i);
    assert.match(text, /nothing is sent by itself/i);
    assert.match(text, /local test version/i);
    assert.doesNotMatch(text, /asks? you at start/i);
    assert.doesNotMatch(text, /MCP|stdio|method delivery/);
  }
  assert.equal(plugin.version, source.version);
  assert.deepEqual(plugin.author, ordinary.plugin.author);
  const expected = structuredClone(ordinary.config);
  expected.mcpServers.sekundanten.args[expected.mcpServers.sekundanten.args.length - 1] = 'true';
  assert.deepEqual(config, expected);
});

for (const developer of [false, true]) for (const [label, change] of [
  ['opposite literal', args => { args[args.length - 1] = String(!developer); }],
  ['missing option', args => { args.splice(-2); }],
  ['duplicate false', args => { args.push('--developer-mode', 'false'); }],
  ['duplicate true', args => { args.push('--developer-mode', 'true'); }],
  ['duplicate assignment syntax', args => { args.push('--developer-mode=true'); }],
]) test(`${developer ? 'developer' : 'ordinary'} ChatGPT derivation refuses ${label}`, () => {
  const source = manifest();
  change(source.server.mcp_config.args);
  assert.throws(() => createChatGPTDeclarations(source, developer), /developer.mode/i);
});

for (const placeholder of ['${PLUGIN_ROOT}/sekundanten.mjs', '${user_config.other}', '${__dirname}'])
  test(`ChatGPT derivation refuses the unresolved placeholder ${placeholder}`, () => {
    const source = manifest();
    source.server.mcp_config.args[0] = placeholder;
    assert.throws(() => createChatGPTDeclarations(source), /placeholder/i);
  });

test('archive output has deterministic entry order and timestamps', () => {
  const a = Buffer.from('Fabricated first file'), b = Buffer.from('Fabricated second file');
  const first = writeArchive({ 'z.txt': b, 'a.txt': a });
  const second = writeArchive({ 'a.txt': a, 'z.txt': b });
  assert.deepEqual(first, second);
  assert.deepEqual(Object.keys(readArchive(first)), ['a.txt', 'z.txt']);
  assert.deepEqual(Buffer.from(readArchive(first)['a.txt']), a);
});

for (const name of ['../escape.txt', '/absolute.txt', 'C:/absolute.txt', 'a/../escape.txt',
  'a\\escape.txt', 'a//escape.txt', '__MACOSX/file', '.git/config', '.env', 'AGENTS.md', 'dist/tests/file.js'])
  test(`an archive refuses the unsafe or excluded path ${name}`, () => {
    assert.throws(() => readArchive(writeArchive({ [name]: Buffer.from('Fabricated') })), /path|excluded/i);
  });

test('an archive refuses names which collide on Windows', () => {
  assert.throws(() => readArchive(writeArchive({ 'A.txt': Buffer.from('A'), 'a.txt': Buffer.from('a') })), /duplicate|collid/i);
});

test('an archive refuses symbolic links before extraction', () => {
  const bytes = writeArchive({ 'link.txt': Buffer.from('fabricated-target') });
  const directory = bytes.readUInt32LE(bytes.length - 6);
  bytes.writeUInt32LE((0o120777 << 16) >>> 0, directory + 38);
  assert.throws(() => readArchive(bytes), /entry type/);
});

test('an archive refuses exact duplicate entries before decoding can hide them', () => {
  const bytes = writeArchive({ 'a.txt': Buffer.from('A'), 'b.txt': Buffer.from('B') });
  let directory = bytes.readUInt32LE(bytes.length - 6);
  directory += 46 + bytes.readUInt16LE(directory + 28) + bytes.readUInt16LE(directory + 30) + bytes.readUInt16LE(directory + 32);
  bytes.write('a.txt', directory + 46);
  assert.throws(() => readArchive(bytes), /duplicate|collid/i);
});

test('an archive refuses a local-header name which differs from its central-directory name', () => {
  const bytes = writeArchive({ 'safe.txt': Buffer.from('Fabricated') });
  bytes.write('../x.txt', 30);
  assert.throws(() => readArchive(bytes), /local.*name|name.*differ/i);
});
