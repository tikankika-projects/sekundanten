/** Add the desktop plugin declarations without changing any bundled file. */
import { createRequire } from 'node:module';
import { readdir, readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { shouldExclude } from '@anthropic-ai/mcpb/node';
import { isMap, parseDocument } from 'yaml';
import { checkMetadata } from '../vendor/public-metadata/checker.mjs';

// Reuse the locked MCPB packer's ZIP implementation; no additional dependency.
const { zipSync, unzipSync } = createRequire(import.meta.resolve('@anthropic-ai/mcpb/cli'))('fflate');

export const projectExcluded = /(^|\/)(?:tests?|__tests__|\.git|\.claude|ci|scratch|coverage|__pycache__|\.bin)(\/|$)/i;
export const excluded = /(^|\/)(?:CLAUDE\.md|AGENTS\.md|\.env(?:\..*)?|\.DS_Store)$|\.(?:pyc|map)$/i;

export async function bundleFiles(base, prefix = '', project = true) {
  const result = [];
  for (const entry of await readdir(join(base, prefix), { withFileTypes: true })) {
    const name = posix.join(prefix, entry.name);
    if (excluded.test(name) || project && projectExcluded.test(name)) continue;
    if (entry.isSymbolicLink()) throw new Error(`A bundle input is a symbolic link: ${name}`);
    if (entry.isDirectory()) result.push(...await bundleFiles(base, name, project));
    else if (entry.isFile()) result.push(name);
    else throw new Error(`Bundle input is not a regular file: ${name}`);
  }
  return result.sort();
}

export function declaredInputs(declaration, layout) {
  const practiceManifest = 'assets/practice-course/manifest.json';
  const practice = JSON.parse(readFileSync(new URL('../' + practiceManifest, import.meta.url), 'utf8'));
  return new Set(['sekundanten.mjs', 'ps-launch.json', 'method-manifest.json', 'workspace-layout.json', 'course-layout.json', 'course-kinds.json',
    'context-declaration.json', 'method-library-inventory.json', 'LICENSE', 'README.md', 'package.json', 'package-lock.json',
    'assets/service-course/about-sekundanten.md',
    practiceManifest, ...Object.entries(practice.courses).flatMap(([language, course]) =>
      course.files.map(path => `assets/practice-course/${language}/${path}`)),
    ...declaration.texts.map(text => text.path), ...layout.layout.files.map(file => file.source)]);
}

export async function compiledInputs(root) {
  const inputs = new Set();
  for (const name of await bundleFiles(join(root, 'dist'))) {
    // Box provisioning builds from pinned Git source, outside learner installations.
    if (name === 'box-setup.js') continue;
    if (!/\.(?:js|json|py)$/.test(name)) continue;
    inputs.add(`dist/${name}`);
    if (!name.endsWith('.js')) continue;
    const code = await readFile(join(root, 'dist', name), 'utf8');
    // Include the literal kit paths the built modules load, including require/import and registry reads.
    for (const match of code.matchAll(/['"](?:\.\.\/)?(vendor\/[a-zA-Z0-9_./-]+)['"]/g)) inputs.add(match[1]);
  }
  return inputs;
}

/** Use the same staged input names and MCPB exclusions when checking for additions. */
export async function payloadNames(root, declaration, layout) {
  const names = new Set([...declaredInputs(declaration, layout), ...await compiledInputs(root), 'manifest.json',
    'node_modules/.package-lock.json']);
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
  for (const [directory, metadata] of Object.entries(lock.packages)) {
    if (!directory || metadata.dev) continue;
    for (const name of await bundleFiles(join(root, directory), '', false)) {
      // Nested packages have their own lockfile entries and production/dev selection.
      if (!name.startsWith('node_modules/')) names.add(`${directory}/${name}`);
    }
  }
  return new Set([...names].filter(name => !shouldExclude(name, ['!package-lock.json'])));
}

export function checkPublicText(name, source, schema) {
  if (!/^(?:methodology|templates)\/.+\.md$/.test(name)) return;
  const header = /^---\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(source);
  if (name.startsWith('methodology/')) {
    if (!header || header.index !== 0) throw new Error(`Invalid public metadata in bundle input: ${name}`);
    const document = parseDocument(header[1], { uniqueKeys: true });
    if (document.errors.length || !isMap(document.contents) ||
        !checkMetadata(schema, document.toJS({ maxAliasCount: 100 })).valid)
      throw new Error(`Invalid public metadata in bundle input: ${name}`);
  }
  const body = header?.index === 0 ? source.slice(header[0].length) : source;
  if (/^ {0,3}#{1,6}[ \t]+(?:State|Working Log)(?:[ \t]+#+)?[ \t]*\r?$/mi.test(body) ||
      /^ {0,3}(?:State|Working Log)[ \t]*\r?\n {0,3}(?:=+|-+)[ \t]*\r?$/mi.test(body))
    throw new Error(`Unstripped ${name.startsWith('methodology/') ? 'methodology' : 'template'} text in bundle input: ${name}`);
}

export function createChatGPTDeclarations(manifest, developer = false) {
  const args = manifest.server.mcp_config.args.map(arg =>
    arg.replaceAll('${__dirname}/', './').replaceAll('${user_config.developer_mode}', String(developer)));
  checkDeveloperMode(args, developer);
  const plugin = {
    name: manifest.name + (developer ? '-developer' : ''), version: manifest.version,
    description: developer
      ? 'Sekundanten keeps a usage log on this computer and tells you at start that it is kept. You can ask to stop or restart it, check its status or export it. If the log cannot be written, you are asked whether to continue without it. Nothing is sent by itself. Local test version.'
      : 'Sekundanten: method support and your study folder, as a local test version.',
    author: { name: manifest.author.name }, mcpServers: './.mcp.json',
    interface: { displayName: developer ? 'Sekundanten (developer mode)' : manifest.display_name,
      shortDescription: developer ? 'Study with a local usage log' : 'Study with Sekundanten',
      longDescription: developer
        ? 'Sekundanten gives method support for studying and works in your own study folder. It keeps a usage log on this computer and tells you at start that the log is kept. You can ask to stop or restart it, check its status or export it. If the log cannot be written, you are asked whether to continue without it. Nothing is sent by itself. Local test version.'
        : 'Sekundanten gives method support for studying and works in your own study folder on this computer: it connects or creates the folder, keeps your own texts and courses, and delivers the method texts. Local test version.',
      developerName: manifest.author.name,
      category: 'Education', capabilities: ['Read', 'Write'] },
  };
  const config = { mcpServers: { sekundanten: { type: 'stdio', command: manifest.server.mcp_config.command, args, cwd: '.' } } };
  if (JSON.stringify({ plugin, config }).includes('${')) throw new Error('Unresolved plugin placeholder.');
  return { plugin, config };
}

export function checkDeveloperMode(args, developer = false) {
  const options = args.filter(arg => arg === '--developer-mode' || arg.startsWith('--developer-mode='));
  if (options.length !== 1 || options[0] !== '--developer-mode' || args[args.indexOf('--developer-mode') + 1] !== String(developer))
    throw new Error(`Plugin developer mode requires exactly one --developer-mode option with value ${developer}.`);
}

export function writeArchive(files) {
  const ordered = Object.fromEntries(Object.keys(files).sort().map(name => [name,
    [files[name], { os: 3, attrs: (0o100644 << 16) >>> 0 }]]));
  return Buffer.from(zipSync(ordered, { level: 9, mtime: new Date(1980, 0, 1) }));
}

/** Check directory entries before a decoder can hide duplicate names or extract paths. */
export function readArchive(input) {
  const bytes = Buffer.from(input), end = bytes.length - 22;
  if (bytes.length > 64 * 1024 * 1024 || end < 0 || bytes.readUInt32LE(end) !== 0x06054b50 ||
      bytes.readUInt16LE(end + 4) !== 0 || bytes.readUInt16LE(end + 6) !== 0 ||
      bytes.readUInt16LE(end + 8) !== bytes.readUInt16LE(end + 10) || bytes.readUInt16LE(end + 20) !== 0)
    throw new Error('Unsupported or invalid ZIP directory.');
  const directory = bytes.readUInt32LE(end + 16);
  let offset = directory, total = 0;
  if (offset + bytes.readUInt32LE(end + 12) !== end) throw new Error('Invalid ZIP directory size.');
  const names = new Set();
  for (let index = 0; index < bytes.readUInt16LE(end + 10); index++) {
    if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) throw new Error('Invalid ZIP entry.');
    const length = bytes.readUInt16LE(offset + 28);
    const next = offset + 46 + length + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
    if (next > end) throw new Error('Invalid ZIP entry length.');
    const name = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(offset + 46, offset + 46 + length));
    if (/[\\:\x00-\x1f\x7f]/.test(name) || name.split('/').some(part => ['', '.', '..'].includes(part)) ||
        name.split('/').includes('__MACOSX')) throw new Error(`Unsafe archive path: ${name}`);
    if (excluded.test(name) || !name.startsWith('node_modules/') && projectExcluded.test(name))
      throw new Error(`Excluded archive path: ${name}`);
    if (names.has(name.toLowerCase())) throw new Error(`Duplicate or colliding archive path: ${name}`);
    names.add(name.toLowerCase());
    const local = bytes.readUInt32LE(offset + 42);
    if (local + 30 > directory || bytes.readUInt32LE(local) !== 0x04034b50)
      throw new Error('Invalid ZIP local header.');
    const localLength = bytes.readUInt16LE(local + 26);
    const dataStart = local + 30 + localLength + bytes.readUInt16LE(local + 28);
    if (dataStart + bytes.readUInt32LE(offset + 20) > directory || localLength !== length ||
        !bytes.subarray(local + 30, local + 30 + localLength).equals(bytes.subarray(offset + 46, offset + 46 + length)))
      throw new Error('ZIP local-header name differs from its central-directory name or bounds.');
    const kind = (bytes.readUInt32LE(offset + 38) >>> 16) & 0o170000;
    if (![0, 0o100000].includes(kind) || bytes.readUInt16LE(offset + 8) & 1 ||
        ![0, 8].includes(bytes.readUInt16LE(offset + 10))) throw new Error('Unsupported ZIP entry type.');
    total += bytes.readUInt32LE(offset + 24);
    if (total > 256 * 1024 * 1024) throw new Error('Archive exceeds the unpacked size limit.');
    offset = next;
  }
  if (offset !== end) throw new Error('Invalid ZIP directory end.');
  return unzipSync(bytes);
}

export function chatGPTArchive(bundle, developer = false) {
  const files = readArchive(bundle);
  const { plugin, config } = createChatGPTDeclarations(JSON.parse(Buffer.from(files['manifest.json']).toString('utf8')), developer);
  files['.codex-plugin/plugin.json'] = Buffer.from(JSON.stringify(plugin, null, 2) + '\n');
  files['.mcp.json'] = Buffer.from(JSON.stringify(config, null, 2) + '\n');
  return writeArchive(files);
}
