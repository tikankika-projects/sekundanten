import { readFile } from 'node:fs/promises';

const { engines } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const floor = /^>=(\d+)(?:\.(\d+)(?:\.(\d+))?)?$/.exec(engines.node);
if (!floor) throw new Error('The minimum-runtime job needs a single inclusive Node floor in package.json.');
process.stdout.write(floor.slice(1).map(part => part ?? '0').join('.') + '\n');
