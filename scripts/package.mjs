/** Build an unsigned Desktop bundle from an empty stage and locked production dependencies. */
import { npm } from './npm-cli.mjs';
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { packExtension } from '@anthropic-ai/mcpb/cli';
import { bundleFiles as files, chatGPTArchive, checkPublicText, compiledInputs, declaredInputs, excluded, projectExcluded } from './chatgpt-plugin.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const { values, positionals } = parseArgs({ options: {
  'output-dir': { type: 'string' }, platform: { type: 'string', default: 'darwin' },
  chatgpt: { type: 'boolean', default: false },
} });
if (positionals.length || !['darwin', 'win32'].includes(values.platform) || values['output-dir'] === '')
  throw new Error('Usage: npm run package -- [--output-dir <folder>] [--platform darwin|win32] [--chatgpt]');
const development = (await readdir(root)).some(name => name.endsWith('-release.json'));
if (development) throw new Error('A release declaration marks a development checkout; run npm run package in a checkout of the release candidate.');
const outputDir = resolve(values['output-dir'] ?? join(root, 'artifacts'));

async function regularFile(base, name) {
  const target = resolve(base, name), within = relative(base, target);
  if (!within || within.startsWith('..') || isAbsolute(within)) throw new Error(`Bundle input escapes its root: ${name}`);
  let current = base;
  for (const part of within.split(/[\\/]/)) {
    current = join(current, part);
    if ((await lstat(current)).isSymbolicLink()) throw new Error(`A bundle input is a symbolic link: ${name}`);
  }
  if (!(await lstat(target)).isFile()) throw new Error(`Bundle input is not a regular file: ${name}`);
  return target;
}
async function runtimeInput(name) {
  if (name.split(/[\\/]/).includes('..')) throw new Error(`A runtime input has a parent path segment: ${name}`);
  if (excluded.test(name) || projectExcluded.test(name)) throw new Error(`A runtime input is excluded from bundles: ${name}`);
  return regularFile(root, name);
}
async function json(name) { return JSON.parse(await readFile(await regularFile(root, name), 'utf8')); }
async function copyFile(base, target, name) {
  const source = await regularFile(base, name);
  await mkdir(dirname(join(target, name)), { recursive: true });
  await cp(source, join(target, name));
}
const pkg = await json('package.json');
const publicSchema = await json('vendor/public-metadata/public-metadata.schema.json');
const declaration = await json('method-manifest.json');
const layout = await json('workspace-layout.json');
const launch = await json('ps-launch.json');
const notice = (await readFile(await regularFile(root, 'LICENSE'), 'utf8'))
  .match(/^Required Notice: Copyright \(c\) \d{4} (.+)$/m);
if (!notice) throw new Error('LICENSE has no recognised Required Notice author.');

// Mirror the reviewed placement, leaving the client label inferred and diagnostics state-relative.
const placement = values.platform === 'win32' ? 'local-windows' : 'local-macos';
const args = [];
const declaredArgs = launch.placements[placement].routes.client.args;
for (let index = 0; index < declaredArgs.length; index++) {
  const value = declaredArgs[index];
  if (value === '--client-label' || value === '--log-dir') { index++; continue; }
  args.push(value === 'sekundanten.mjs' || value === 'method-manifest.json' ? '${__dirname}/' + value : value);
}
const expected = ['${__dirname}/sekundanten.mjs', '--mode', 'local', '--route', 'client',
  '--connection-mode', 'local-stdio', '--bundle', '${__dirname}/method-manifest.json', '--writer-lock', 'node-only', '--developer-mode', 'false'];
if (JSON.stringify(args) !== JSON.stringify(expected)) throw new Error(`The ${placement} client route in ps-launch.json no longer matches the arguments this script expects (${expected.join(' ')}); update both together and have the change reviewed.`);
const developerArgs = launch.placements[`${placement}-developer`].routes.client.args;
const ordinaryArgs = launch.placements[placement].routes.client.args;
const expectedDeveloper = [...ordinaryArgs];
expectedDeveloper[expectedDeveloper.length - 1] = 'true';
if (JSON.stringify(developerArgs) !== JSON.stringify(expectedDeveloper))
  throw new Error('The developer placement must differ only in its literal developer-mode value.');
args[args.length - 1] = '${user_config.developer_mode}';
const manifest = {
  user_config: { developer_mode: { type: 'boolean', title: 'Developer mode',
    description: 'Developer mode (on by default in this test version). Sekundanten keeps a usage log on this computer: which tools are called, how they go and which kinds of document change; never what you write, no file names, no names. Entries older than 30 days are removed, and nothing is sent by itself; you are reminded to send it to those who build Sekundanten. If the log cannot be written, the work stops until you choose to continue without it. Untick to turn it off.',
    default: true, required: false } },
  manifest_version: '0.3', name: pkg.name, display_name: 'Sekundanten', version: pkg.version,
  description: pkg.description, author: { name: notice[1] }, license: 'PolyForm-Noncommercial-1.0.0',
  server: { type: 'node', entry_point: 'sekundanten.mjs', mcp_config: { command: 'node', args } },
  compatibility: { platforms: [values.platform], runtimes: { node: pkg.engines.node } }, tools_generated: true,
};

// The client route reads these declarations, plus the sources they explicitly name.
const inputs = declaredInputs(declaration, layout);
for (const name of inputs) await runtimeInput(name);

// A removed or renamed source must never survive through a reused dist/.
await rm(join(root, 'dist'), { recursive: true, force: true });
npm(['run', 'build'], root);
for (const name of await compiledInputs(root)) inputs.add(name);
for (const name of inputs) await runtimeInput(name);

const stage = await mkdtemp(join(tmpdir(), 'sek-package-stage-'));
try {
  for (const name of [...inputs].sort()) await copyFile(root, stage, name);
  for (const name of inputs) {
    if (!/^(?:methodology|templates)\/.+\.md$/.test(name)) continue;
    const source = await readFile(await regularFile(stage, name), 'utf8');
    checkPublicText(name, source, publicSchema);
  }
  // Do not generate command symlinks; dependency directories themselves must remain intact.
  npm(['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--bin-links=false'], stage);
  const modules = join(stage, 'node_modules'), clean = join(stage, 'production_modules');
  for (const name of await files(modules, '', false)) await copyFile(modules, clean, name);
  await rm(modules, { recursive: true, force: true });
  await rename(clean, modules);
  await writeFile(join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  // MCPB excludes lockfiles by default; retain the exact dependency evidence.
  await writeFile(join(stage, '.mcpbignore'), '!package-lock.json\n');
  await mkdir(outputDir, { recursive: true });
  const filename = `${pkg.name}-${pkg.version}${values.platform === 'win32' ? '-windows-test' : '-macos-test'}.mcpb`;
  const archive = join(outputDir, filename);
  if (!await packExtension({ extensionPath: stage, outputPath: archive, silent: true }))
    throw new Error('MCPB validation or packing failed.');
  console.log(`${filename} (${(await stat(archive)).size} bytes)`);
  if (values.chatgpt) {
    const bundle = await readFile(archive);
    for (const developer of [false, true]) {
      const pluginName = `${pkg.name}-${pkg.version}-chatgpt${developer ? '-developer' : ''}-test.zip`;
      const bytes = chatGPTArchive(bundle, developer);
      await writeFile(join(outputDir, pluginName), bytes);
      console.log(`${pluginName} (${bytes.length} bytes)`);
    }
  }
} finally { await rm(stage, { recursive: true, force: true }); }
