/** Validate the plugin declarations and the same public payload as a Desktop bundle. */
import { isDeepStrictEqual } from 'node:util';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { VERSIONED_MANIFEST_SCHEMAS } from '@anthropic-ai/mcpb/schemas';
import { createChatGPTDeclarations, checkDeveloperMode, checkPublicText, payloadNames, readArchive } from '../scripts/chatgpt-plugin.mjs';
// Method validation uses this checkout's dist/; build a checkout of the same version first.
import { loadCatalogue } from '../dist/catalogue.js';
import { loadLibrary } from '../dist/library.js';

export async function checkChatGPTArchive(path) {
  const files = readArchive(await readFile(path));
  const json = name => {
    if (!Object.hasOwn(files, name)) throw new Error(`Missing archive file: ${name}`);
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files[name]));
  };
  const manifest = json('manifest.json'), pkg = json('package.json');
  const schema = VERSIONED_MANIFEST_SCHEMAS[manifest.manifest_version];
  if (!schema?.safeParse(manifest).success) throw new Error('Invalid bundle manifest.');
  if (manifest.name !== 'sekundanten' || manifest.version !== pkg.version || manifest.name !== pkg.name)
    throw new Error('Bundle and package identity differ.');
  const ordinaryName = `${pkg.name}-${pkg.version}-chatgpt-test.zip`;
  const developerName = `${pkg.name}-${pkg.version}-chatgpt-developer-test.zip`;
  if (![ordinaryName, developerName].includes(basename(path))) throw new Error('Unexpected ChatGPT archive name.');
  const developer = basename(path) === developerName;
  const plugin = json('.codex-plugin/plugin.json'), config = json('.mcp.json');
  const expected = createChatGPTDeclarations(manifest, developer);
  const server = config.mcpServers.sekundanten;
  checkDeveloperMode(server.args, developer);
  if (!isDeepStrictEqual(plugin, expected.plugin) || !isDeepStrictEqual(config, expected.config))
    throw new Error('Plugin declarations differ from the bundle manifest derivation.');
  if (!plugin.interface.shortDescription || [...plugin.interface.shortDescription].length > 30 ||
      !plugin.interface.longDescription || !plugin.author.name || server.command !== 'node' ||
      server.args[0] !== './sekundanten.mjs' ||
      server.args[server.args.indexOf('--bundle') + 1] !== './method-manifest.json')
    throw new Error('Invalid plugin fields or launch arguments.');
  for (const name of ['sekundanten.mjs', 'ps-launch.json', 'dist/index.js', 'method-manifest.json', 'package-lock.json',
    'workspace-layout.json', 'course-layout.json', 'course-kinds.json', 'context-declaration.json',
    'method-library-inventory.json', 'node_modules/@modelcontextprotocol/sdk/package.json'])
    if (!Object.hasOwn(files, name)) throw new Error(`Missing archive file: ${name}`);
  const allowed = await payloadNames(fileURLToPath(new URL('../', import.meta.url)),
    json('method-manifest.json'), json('workspace-layout.json'));
  allowed.add('.codex-plugin/plugin.json'); allowed.add('.mcp.json');
  for (const name of Object.keys(files))
    if (!allowed.has(name)) throw new Error(`Unexpected archive file: ${name}`);
  const publicSchema = JSON.parse(await readFile(new URL('../vendor/public-metadata/public-metadata.schema.json', import.meta.url), 'utf8'));
  for (const [name, bytes] of Object.entries(files))
    if (/^(?:methodology|templates)\/.+\.md$/.test(name)) checkPublicText(name, new TextDecoder('utf-8', { fatal: true }).decode(bytes), publicSchema);
  const temporary = await realpath(await mkdtemp(join(tmpdir(), 'sek-plugin-check-')));
  try {
    for (const [name, bytes] of Object.entries(files)) {
      await mkdir(dirname(join(temporary, name)), { recursive: true });
      await writeFile(join(temporary, name), bytes);
    }
    const catalogue = await loadCatalogue(join(temporary, 'method-manifest.json'));
    await loadLibrary(temporary);
    return { ready: true, name: plugin.name, version: plugin.version, files: Object.keys(files).length,
      release: catalogue.discover().release };
  } finally { await rm(temporary, { recursive: true, force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node tools/check-chatgpt.mjs <archive.zip>');
    console.log(JSON.stringify(await checkChatGPTArchive(process.argv[2])));
  } catch (error) {
    console.error(`ChatGPT archive check failed: ${error.message}`);
    process.exitCode = 1;
  }
}
