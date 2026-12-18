import { access, lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { 'workspace-parent': { type: 'string' },
  'developer-mode': { type: 'string', default: 'true' } }, strict: true });
if (!['true', 'false'].includes(values['developer-mode']))
  throw new Error('Choose --developer-mode true or false.');
const permitted = values['workspace-parent'];
if (permitted !== undefined && (!isAbsolute(permitted) || resolve(permitted) !== permitted ||
    !(await lstat(permitted)).isDirectory() || await realpath(permitted) !== permitted)
  ) throw new Error('When preset, --workspace-parent must be the full canonical path of an existing folder.');
const checkout = resolve(fileURLToPath(new URL('../', import.meta.url)));
await access(join(checkout, 'dist/index.js'));
if (values['developer-mode'] === 'true') {
  const defaultEnglish = ' (on by default in this test version)';
  const defaultSwedish = ' (på som standard i den här testversionen)';
  process.stderr.write(`Developer mode${defaultEnglish}. Sekundanten keeps a usage log on this computer: which tools are called, how they go and which kinds of document change; never what you write, no file names, no names. Entries older than 30 days are removed, and nothing is sent by itself; you are reminded to send it to those who build Sekundanten. If the log cannot be written, the work stops until you choose to continue without it. Choose --developer-mode false to turn it off.\n`);
  process.stderr.write(`Utvecklarläge${defaultSwedish}. Sekundanten för en användningslogg på den här datorn: vilka verktyg som anropas, hur det går och vilka slags dokument som ändras; aldrig vad du skriver, inga filnamn, inga namn. Poster äldre än 30 dagar tas bort och inget skickas av sig självt; du påminns om att skicka den till dem som bygger Sekundanten. Om loggen inte kan skrivas stannar arbetet tills du väljer att fortsätta utan den. Välj --developer-mode false för att stänga av.\n`);
}
process.stdout.write(JSON.stringify({ mcpServers: { Sekundanten: {
  command: process.execPath,
  args: [join(checkout, 'dist/index.js'), '--bundle', join(checkout, 'method-manifest.json'), '--developer-mode', values['developer-mode'],
    ...(permitted ? ['--workspace-parent', permitted] : [])],
} } }, null, 2) + '\n');
