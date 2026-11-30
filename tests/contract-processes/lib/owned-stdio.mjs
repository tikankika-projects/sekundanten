import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { finished } from 'node:stream/promises';

const waitFor = (promise, ms) => new Promise(resolve => {
  const timer = setTimeout(() => resolve(false), ms);
  promise.then(() => { clearTimeout(timer); resolve(true); });
});

// Owns exactly the ChildProcess returned by spawn. No PID discovery or group signals.
export class OwnedStdioTransport {
  #child;
  #terminal;
  #resolveTerminal;
  #shutdown;
  #reader;
  #serialise;
  #launch;
  #onExit;
  #stopped = false;
  #exitInfo;
  #graceMs;
  #killMs;
  #stderr;
  #stderrComplete;
  #stderrSample = Buffer.alloc(0);
  #stderrBytes = 0;
  #stderrLines = 0;
  #stderrLastByte;
  #onMalformed;

  constructor({ launch, ReadBuffer, serialise, onExit = () => {}, onMalformed = () => {}, graceMs = 250, killMs = 5000 }) {
    this.#launch = launch;
    // Do not turn a legitimate large read into a malformed reply or terminate its child.
    this.#reader = new ReadBuffer({ maxBufferSize: Infinity });
    this.#serialise = serialise;
    this.#onExit = onExit;
    this.#onMalformed = onMalformed;
    this.#graceMs = graceMs;
    this.#killMs = killMs;
    this.#terminal = new Promise(resolve => { this.#resolveTerminal = resolve; });
  }

  async start() {
    if (this.#child || this.#stopped) throw new Error('Owned transport cannot be started twice.');
    this.#stderr = createWriteStream(this.#launch.stderrPath, { flags: 'wx', mode: 0o600 });
    this.#stderrComplete = finished(this.#stderr);
    this.#stderrComplete.catch(error => this.onerror?.(error));
    await new Promise((resolve, reject) => { this.#stderr.once('open', resolve); this.#stderr.once('error', reject); });
    const child = spawn(this.#launch.command, this.#launch.args, {
      cwd: this.#launch.cwd, env: this.#launch.env, shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.#child = child;
    // Drain the entire stream, but retain at most 4 KiB in memory and on disk.
    child.stderr.on('data', chunk => {
      this.#stderrBytes = Math.min(Number.MAX_SAFE_INTEGER, this.#stderrBytes + chunk.length);
      for (const byte of chunk) if (byte === 10) this.#stderrLines = Math.min(Number.MAX_SAFE_INTEGER, this.#stderrLines + 1);
      this.#stderrLastByte = chunk.at(-1);
      const held = chunk.subarray(0, Math.max(0, 4096 - this.#stderrSample.length));
      if (held.length) {
        this.#stderrSample = Buffer.concat([this.#stderrSample, held]);
        this.#stderr.write(held);
      }
    });
    child.stderr.on('end', () => this.#stderr.end());
    child.stderr.on('error', error => {this.#stderr.end(); this.onerror?.(error);});
    child.stdin.on('error', error => this.onerror?.(error));
    child.stdout.on('error', error => this.onerror?.(error));
    child.stdout.on('data', chunk => {
      try {
        this.#reader.append(chunk);
        let message;
        while ((message = this.#reader.readMessage()) !== null) this.onmessage?.(message);
      } catch (error) { this.#onMalformed(error); this.onerror?.(error); void this.close().catch(() => {}); }
    });
    child.once('close', (code, signal) => {
      this.#stopped = true;
      this.#exitInfo = { code, signal, pid: child.pid ?? null, observedChildClose: true };
      this.#resolveTerminal(this.#exitInfo);
      this.onclose?.();
      this.#onExit(this.#exitInfo);
    });
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', error => { this.onerror?.(error); reject(error); });
    });
  }

  async send(message) {
    if (!this.#child || this.#stopped || this.#shutdown) throw new Error('Owned transport is closed.');
    await new Promise((resolve, reject) => {
      this.#child.stdin.write(this.#serialise(message), error => error ? reject(error) : resolve());
    });
  }

  close() {
    // A synchronous stored promise also covers SDK's fire-and-forget close call.
    if (!this.#shutdown) this.#shutdown = this.#stop();
    return this.#shutdown;
  }

  async #stop() {
    if (!this.#child) {
      this.#stderr?.end();
      await this.#stderrComplete;
      this.#stopped = true;
      this.#exitInfo = { notSpawned: true };
      return this.#exitInfo;
    }
    if (!this.#stopped) {
      this.#child.stdin.end();
      if (!(await waitFor(this.#terminal, this.#graceMs))) {
        this.#child.kill('SIGTERM');
        if (!(await waitFor(this.#terminal, this.#graceMs))) {
          this.#child.kill('SIGKILL');
          if (!(await waitFor(this.#terminal, this.#killMs))) {
            throw new Error('Owned child exit unconfirmed; diagnostic root retained.');
          }
        }
      }
    }
    await this.#terminal;
    await this.#stderrComplete;
    this.#reader.clear();
    return this.#exitInfo;
  }
  get processId() { return this.#child?.pid; }
  killOwned() { if (!this.#child || this.#stopped) throw new Error('Owned child is not running.'); this.#child.kill('SIGKILL'); }
  get exitInfo() { return this.#exitInfo && structuredClone(this.#exitInfo); }
  // Private diagnostic input for Session; never include this raw snapshot in a report.
  get stderrSnapshot() {
    return {text: this.#stderrSample.toString('utf8'), bytes: this.#stderrBytes,
      lines: this.#stderrLines + (this.#stderrBytes > 0 && this.#stderrLastByte !== 10 ? 1 : 0),
      capturedBytes: this.#stderrSample.length};
  }
}
