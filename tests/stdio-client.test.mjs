import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { cleanupAfterTest, drainStdioStderr } from './helpers.mjs';

test('draining SDK stderr releases a stalled server while retaining only a bounded sample', { timeout: testTime(10_000) }, async t => {
  const source = `
    process.stdin.resume(); process.stdin.on('end', () => process.exit(0));
    process.stderr.write('x'.repeat(4 * 1024 * 1024), () => {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'fixture/ready' }) + '\\n');
    });
    setInterval(() => {}, 1000);
  `;
  const transport = new StdioClientTransport({ command: process.execPath, args: ['-e', source], stderr: 'pipe' });
  let ready = false, pid;
  transport.onmessage = () => { ready = true; };
  cleanupAfterTest(t, async () => {
    await transport.close();
    if (!pid) return;
    const until = Date.now() + testTime(2000);
    while (Date.now() < until) {
      try { process.kill(pid, 0); }
      catch (error) { if (error.code === 'ESRCH') return; throw error; }
      await pause(10);
    }
    process.kill(pid, 'SIGKILL');
    assert.fail('Fabricated stderr server survived SDK close');
  }, 'close');
  await transport.start(); pid = transport.pid;
  const until = Date.now() + testTime(5000), stream = transport.stderr;
  while (stream.readableLength < stream.readableHighWaterMark && Date.now() < until) await pause(10);
  assert.ok(stream.readableLength >= stream.readableHighWaterMark, 'Observe a full unread stderr buffer before attaching its reader');
  assert.equal(ready, false, 'The unread stderr pipe must first stall this same server');
  const stderr = drainStdioStderr(transport);
  while ((!ready || stderr().bytes < 4 * 1024 * 1024) && Date.now() < until) await pause(10);
  assert.equal(ready, true, 'Draining stderr must resume protocol output without restarting the server');
  assert.deepEqual(stderr(), { bytes: 4 * 1024 * 1024, capturedBytes: 4096, truncated: true, text: 'x'.repeat(4096) });
});
