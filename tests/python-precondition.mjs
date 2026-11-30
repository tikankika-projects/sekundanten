import { spawn } from 'node:child_process';
import { discoverInterpreter, PythonNotFoundError } from '../dist/python-lock.js';

/** Native Python backend coverage is optional only on Windows. */
export async function requireNativePython(t, { platform = process.platform, discover = discoverInterpreter } = {}) {
  if (platform !== 'win32') return true;
  try {
    // Keep preflight discovery separate from the backend's cached probes under test.
    await discover(Date.now() + 5000, {
      override: process.env.SEKUNDANTEN_PYTHON,
      spawnProcess: (...args) => spawn(...args),
    });
    return true;
  } catch (error) {
    if (!(error instanceof PythonNotFoundError)) throw error;
    if (process.env.SEK_REQUIRE_PYTHON === '1') throw error;
    t.skip('A real Python 3 interpreter was not found; the native Python backend is optional on Windows (set SEK_REQUIRE_PYTHON=1 to require it)');
    return false;
  }
}
