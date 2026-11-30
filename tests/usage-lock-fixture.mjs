import assert from 'node:assert/strict';

// macOS has no abstract sockets. This fixture exercises the Linux control flow,
// filesystem checks and deadlines; only native Linux tests prove kernel locking.
const held = new Set();
export const linuxLockOptions = process.platform === 'linux' ? { platform: 'linux' } : {
  platform: 'linux',
  linux: { bind: async name => {
    assert.match(name, /^\0sekundanten-usage-[a-f0-9]{64}$/);
    if (held.has(name)) throw Object.assign(Error('Fabricated socket contention'), { code: 'EADDRINUSE' });
    held.add(name);
    return {
      listening: true,
      close(callback) { this.listening = false; held.delete(name); queueMicrotask(callback); },
    };
  } },
};
