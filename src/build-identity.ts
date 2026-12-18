import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { ownWorkLockHelperPath } from './own-work-lock-helper.js';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const identitySchema = z.strictObject({ name: z.literal('sekundanten'), version: z.string(), build: z.string().regex(/^[a-f0-9]{64}$/) });
type BuildIdentity = z.infer<typeof identitySchema>;

/** One calculation for normal builds and complete tsc-only source checkouts. */
export function calculateBuildIdentity(): BuildIdentity {
  const digest = createHash('sha256');
  const compiled = new Map(readdirSync(join(packageRoot, 'dist'), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => relative(join(packageRoot, 'dist'), join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
    .filter(name => name.endsWith('.js') || name.endsWith('.py'))
    .map(name => [`dist/${name}`, join(packageRoot, 'dist', name)]));
  // The helper has one logical identity whether tsc left it in src or a build copied it.
  compiled.set('dist/own-work-lock.py', ownWorkLockHelperPath());
  const practiceManifest = 'assets/practice-course/manifest.json';
  const practice: { courses: Record<string, { files: string[] }> } = JSON.parse(readFileSync(join(packageRoot, practiceManifest), 'utf8'));
  const inputs = [
    "package.json",
    "sekundanten.mjs",
    "ps-launch.json",
    "package-lock.json",
    "method-manifest.json",
    "experiment-manifest.json",
    "reviewing-text-experiment-manifest.json",
    "workspace-init-experiment-manifest.json",
    "workspace-layout.json",
    "context-declaration.json",
    "course-layout.json",
    "course-kinds.json",
    "templates/kontext.md",
    "templates/manifest.md",
    "vendor/init-basis/basis.mjs",
    "vendor/init-basis/context.mjs",
    "vendor/init-basis/examples/markers.json",
    "vendor/ps-metadata-001/metadata.mjs",
    "method-library-inventory.json",
    "tools/verify-method-library.mjs",
    "methodology/components/reviewing-and-reworking-text.md",
    "tools/build-id.mjs",
    ...[practiceManifest, ...Object.entries(practice.courses).flatMap(([language, course]) =>
      course.files.map(path => `assets/practice-course/${language}/${path}`))].sort(),
  ];
  for (const [name, path] of [...inputs.map(name => [name, join(packageRoot, name)] as const),
    ...[...compiled].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)])
    digest.update(name + '\0').update(readFileSync(path)).update('\0');
  const { name, version } = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  return identitySchema.parse({ name, version, build: digest.digest('hex') });
}

function checkSourceBuild() {
  const sourceRoot = join(packageRoot, 'src');
  const sources = readdirSync(sourceRoot, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts'));
  if (!sources.length) throw new Error('Incomplete source build: no TypeScript inputs');
  for (const entry of sources) {
    const name = relative(sourceRoot, join(entry.parentPath, entry.name)).replace(/\.ts$/, '.js');
    if (!lstatSync(join(packageRoot, 'dist', name), { throwIfNoEntry: false })?.isFile()) throw new Error(`Incomplete source build: ${name}`);
  }
  if (!lstatSync(join(sourceRoot, 'own-work-lock.py'), { throwIfNoEntry: false })?.isFile()) throw new Error('Incomplete source build: own-work-lock.py');
}

let resolvedIdentity: BuildIdentity | undefined;

/** Resolve once, so later metadata writes retain the identity reported at start. */
export function buildIdentity(): BuildIdentity {
  return resolvedIdentity ??= resolveBuildIdentity();
}

/** Missing metadata permits source calculation; unreadable or corrupt metadata is an error. */
function resolveBuildIdentity(): BuildIdentity {
  let bytes: string;
  try { bytes = readFileSync(new URL('./build.json', import.meta.url), 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    checkSourceBuild();
    return calculateBuildIdentity();
  }
  return identitySchema.parse(JSON.parse(bytes));
}
