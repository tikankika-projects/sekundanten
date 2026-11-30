import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstat, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const lockOpenErrorsByTest = new WeakMap();
function lockOpenErrorsFor(t) {
  let counts = lockOpenErrorsByTest.get(t);
  if (!counts) {
    counts = { EBUSY: 0, EPERM: 0, EACCES: 0 };
    lockOpenErrorsByTest.set(t, counts);
    t.after(() => t.diagnostic(JSON.stringify({ lockOpenErrors: counts })));
  }
  return counts;
}

/** Native Windows services must actually save without discovering or spawning Python. */
export async function windowsWriterLaunch(parent, environment, { platform = process.platform } = {}) {
  if (platform !== 'win32') return { args: [], env: environment, assertNoSpawn: async () => {}, reportHolds: async () => [] };
  const guard = join(parent, `writer-no-spawn-${randomUUID()}.mjs`), marker = guard + '.attempted', timings = guard + '.holds', errors = guard + '.open-errors';
  await writeFile(guard, `
    import { createRequire, syncBuiltinESMExports } from 'node:module';
    import { AsyncLocalStorage } from 'node:async_hooks';
    import { McpServer } from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/server/mcp.js'))};
    const require = createRequire(import.meta.url), cp = require('node:child_process'), fs = require('node:fs/promises');
    if (process.env.PATH !== '' || Object.keys(process.env).some(key => key.toLowerCase() === 'sekundanten_python'))
      throw Error('Fabricated Windows service must have empty PATH and no Python override');
    cp.spawn = () => { require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'attempted'); throw Error('Unexpected process spawn in Windows Node writer'); };
    const active = new AsyncLocalStorage(), register = McpServer.prototype.registerTool;
    McpServer.prototype.registerTool = function(name, config, callback) {
      return register.call(this, name, config, (...args) => active.run(name, () => callback(...args)));
    };
    const open = fs.open;
    fs.open = async function(path, flags, ...args) {
      let handle;
      try { handle = await open.call(this, path, flags, ...args); }
      catch (error) {
        if (typeof flags === 'number' && (flags & 0x10000000)) {
          const code = typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code) ? error.code : 'UNKNOWN';
          require('node:fs').appendFileSync(${JSON.stringify(errors)}, JSON.stringify({ code }) + '\\n');
        }
        throw error;
      }
      if (typeof flags === 'number' && (flags & 0x10000000)) {
        // Measure the observable handle lifetime, excluding acquisition waiting.
        const start = performance.now(), operation = active.getStore() ?? 'outside_tool', close = handle.close.bind(handle);
        let reported = false;
        handle.close = async () => {
          try { return await close(); }
          finally { if (!reported) {
            reported = true;
            require('node:fs').appendFileSync(${JSON.stringify(timings)}, JSON.stringify({ operation,
              holdMilliseconds: Number((performance.now() - start).toFixed(3)) }) + '\\n');
          }}
        };
      }
      return handle;
    };
    syncBuiltinESMExports();
  `, { flag: 'wx', mode: 0o600 });
  const env = Object.fromEntries(Object.entries(environment).filter(([key]) => !['path', 'sekundanten_python'].includes(key.toLowerCase())));
  env.PATH = '';
  let reported = 0, reportedErrors = 0;
  return { args: ['--import', pathToFileURL(guard).href], env, assertNoSpawn: () => assert.rejects(lstat(marker), { code: 'ENOENT' }),
    async reportHolds(t) {
      const counts = lockOpenErrorsFor(t);
      const errorsText = await readFile(errors, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
      const errorRows = errorsText.slice(0, errorsText.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map(JSON.parse);
      if (errorRows.length > reportedErrors) {
        for (const row of errorRows.slice(reportedErrors)) {
          assert.deepEqual(Object.keys(row), ['code']); assert.match(row.code, /^[A-Z][A-Z0-9_]{0,63}$/);
          counts[row.code] = (counts[row.code] ?? 0) + 1;
        }
        reportedErrors = errorRows.length;
      }
      const text = await readFile(timings, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
      const rows = text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map(JSON.parse), fresh = rows.slice(reported);
      for (const row of fresh) {
        assert.deepEqual(Object.keys(row).sort(), ['holdMilliseconds', 'operation']);
        assert.match(row.operation, /^[a-z_]+$/);
        assert.ok(Number.isFinite(row.holdMilliseconds) && row.holdMilliseconds >= 0);
        t.diagnostic(JSON.stringify({ event: 'writer-lock-hold', ...row }));
      }
      reported = rows.length;
      return fresh;
    },
  };
}
