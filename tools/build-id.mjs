import { copyFile, writeFile } from 'node:fs/promises';
import { calculateBuildIdentity } from '../dist/build-identity.js';

await copyFile(new URL('../src/own-work-lock.py', import.meta.url), new URL('../dist/own-work-lock.py', import.meta.url));
await writeFile(new URL('../dist/build.json', import.meta.url), JSON.stringify(calculateBuildIdentity()) + '\n');
