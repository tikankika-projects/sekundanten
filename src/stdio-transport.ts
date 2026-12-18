import { isUtf8 } from 'node:buffer';
import { Transform } from 'node:stream';
import { ZodError } from 'zod/v4';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CancelledNotificationSchema, isJSONRPCNotification, isJSONRPCRequest } from '@modelcontextprotocol/sdk/types.js';
import type { JSONRPCMessage, RequestId } from '@modelcontextprotocol/sdk/types.js';
import { serializeMessage, STDIO_DEFAULT_MAX_BUFFER_SIZE } from '@modelcontextprotocol/sdk/shared/stdio.js';

const MAX_IN_FLIGHT_REQUESTS = 8;

// Allow bounded look-ahead beyond a waiting request, plus one current line.
const MAX_HELD_REQUEST_BYTES = 64 * 1024;

/** Keep the SDK's line-size bound and a byte-bounded FIFO of waiting requests. */
function framedInput(hasRequestCapacity: () => boolean, isRequestPending: (id: RequestId) => boolean): { input: Transform; resume: () => void } {
  let parts: Buffer[] = [], bytes = 0, discarding = false;
  const held: { line: Buffer; id: RequestId }[] = [];
  let heldBytes = 0;
  let consume: (() => void) | undefined;
  let continuation: NodeJS.Immediate | undefined;
  const wake = () => {
    process.stdout.off('drain', wake);
    if (input.destroyed || continuation) return;
    continuation = setImmediate(() => { continuation = undefined; proceed(); });
  };
  function proceed(): void {
    if (process.stdout.writableNeedDrain) {
      process.stdout.once('drain', wake);
      return;
    }
    const first = held[0];
    // A waiting id may now be a duplicate, or its original may have replied.
    if (first && (hasRequestCapacity() || isRequestPending(first.id))) {
      held.shift();
      heldBytes -= first.line.length;
      input.push(first.line);
      wake();
      return;
    }
    // Include at most one complete line beyond the budget; keep the current
    // stdin chunk suspended until a slot frees enough FIFO space.
    if (heldBytes < MAX_HELD_REQUEST_BYTES) consume?.();
  }
  const input = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      let start = 0;
      consume = () => {
        while (start < chunk.length) {
          let framed: Buffer | undefined;
          const newline = chunk.indexOf(0x0a, start);
          const end = newline === -1 ? chunk.length : newline + 1;
          if (!discarding) {
            const part = chunk.subarray(start, end);
            if (bytes + part.length > STDIO_DEFAULT_MAX_BUFFER_SIZE) {
              parts = []; bytes = 0; discarding = true;
              // An empty line invokes the SDK's parse-error hook without exposing the input.
              framed = Buffer.from('\n');
            } else {
              parts.push(part); bytes += part.length;
            }
          }
          if (newline !== -1) {
            if (!discarding) {
              const line = Buffer.concat(parts, bytes);
              framed = isUtf8(line) ? line : Buffer.from('\n');
            }
            parts = []; bytes = 0; discarding = false;
          }
          start = end;
          if (framed) {
            let requestId: RequestId | undefined;
            if (held.length || !hasRequestCapacity()) {
              try {
                const message: unknown = JSON.parse(framed.toString('utf8'));
                if (isJSONRPCRequest(message) && !isRequestPending(message.id)) requestId = message.id;
                else if (isJSONRPCNotification(message)) {
                  const cancellation = CancelledNotificationSchema.safeParse(message);
                  // Match the SDK's falsy-id guard; a pending id belongs to its live request.
                  if (cancellation.success && cancellation.data.params.requestId && !isRequestPending(cancellation.data.params.requestId)) {
                    // FIFO order selects only the oldest held entry with this id.
                    const index = held.findIndex(entry => entry.id === cancellation.data.params.requestId);
                    const cancelled = index !== -1 ? held.splice(index, 1)[0] : undefined;
                    if (cancelled) heldBytes -= cancelled.line.length;
                  }
                }
              } catch { /* The SDK retains responsibility for parse errors. */ }
            }
            if (requestId !== undefined) {
              held.push({ line: framed, id: requestId });
              heldBytes += framed.length;
            } else {
              // Notifications, responses, duplicates and rejected lines pass immediately.
              input.push(framed);
            }
            // Slots bound live handlers until cancellation; abort is advisory.
            wake();
            return;
          }
        }
        consume = undefined;
        done();
      };
      wake();
    },
    flush(done) {
      consume = () => {
        if (held.length) return;
        if (bytes) {
          input.push(Buffer.from('\n'));
          parts = []; bytes = 0;
          wake();
          return;
        }
        consume = undefined;
        done();
      };
      wake();
    },
    destroy(error, done) {
      process.stdout.off('drain', wake);
      if (continuation) clearImmediate(continuation);
      consume = undefined;
      parts = [];
      held.length = 0;
      heldBytes = 0;
      done(error);
    },
  });
  return { input, resume: wake };
}

/** The SDK parses requests; its error hook emits only a fixed JSON-RPC parse error. */
export class StdioTransport extends StdioServerTransport {
  private readonly input: Transform;
  private readonly resumeInput: () => void;
  private readonly pending = new Map<RequestId, symbol>();
  private parsing = false;
  private closed = false;
  private drain: { promise: Promise<void>; finish: () => void } | undefined;

  constructor() {
    // A slot lasts until its response is written or the SDK accepts cancellation.
    const framing = framedInput(() => this.pending.size < MAX_IN_FLIGHT_REQUESTS, id => this.pending.has(id));
    super(framing.input);
    this.input = framing.input;
    this.resumeInput = framing.resume;
    // Each frame contains one line. A successful SDK parse reaches onmessage
    // before application callbacks can fail; only parser exceptions get a reply.
    const ondata = this._ondata;
    this._ondata = chunk => {
      this.parsing = true;
      try { ondata(chunk); } finally { this.parsing = false; }
    };
    this.onerror = error => {
      // Stream/framing errors and send failures are not parse failures.
      if (!this.parsing || !(error instanceof SyntaxError || error instanceof ZodError)) return;
      // The SDK's send type excludes the null id required for an unparseable request.
      process.stdout.write('{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}\n');
    };
  }

  override async start(): Promise<void> {
    await super.start();
    const onmessage = this.onmessage;
    this.onmessage = message => {
      this.parsing = false;
      if ('method' in message && 'id' in message) {
        // Keep one SDK abort controller per pending id. A duplicate reply must
        // use the same output path without releasing the original request's slot.
        if (this.pending.has(message.id)) {
          void this.sendMessage({ jsonrpc: '2.0', id: message.id, error: { code: -32600, message: 'Invalid Request' } })
            .catch(() => {});
          return;
        }
        this.pending.set(message.id, Symbol());
      } else if ('method' in message && message.method === 'notifications/cancelled') {
        const cancellation = CancelledNotificationSchema.safeParse(message);
        // Match the pinned SDK's _oncancel guard, including ignored falsy ids.
        if (cancellation.success && cancellation.data.params.requestId) {
          this.releaseRequest(cancellation.data.params.requestId);
        }
      }
      onmessage?.(message);
    };
    process.stdin.pipe(this.input);
    process.stdin.on('error', this._onerror);
  }

  private releaseRequest(id: RequestId, token?: symbol): void {
    if (token !== undefined && this.pending.get(id) !== token) return;
    if (!this.pending.delete(id)) return;
    this.resumeInput();
  }

  private waitForDrain(): Promise<void> {
    if (!this.drain) {
      let finish!: () => void;
      const promise = new Promise<void>(resolve => {
        finish = () => {
          process.stdout.off('drain', finish);
          this.drain = undefined;
          resolve();
        };
        process.stdout.once('drain', finish);
      });
      this.drain = { promise, finish };
    }
    return this.drain.promise;
  }

  override async send(message: JSONRPCMessage): Promise<void> {
    // Capture ownership before waiting for stdout: cancellation may free and
    // reuse the id while this reply waits for a drain.
    const token = ('result' in message || 'error' in message) && message.id !== undefined
      ? this.pending.get(message.id) : undefined;
    await this.sendMessage(message, token);
  }

  private async sendMessage(message: JSONRPCMessage, token?: symbol): Promise<void> {
    // Recheck after every shared wake: another sender may have filled stdout first.
    while (!this.closed && process.stdout.writableNeedDrain) await this.waitForDrain();
    if (this.closed) throw new Error('Stdio transport is closed');
    const written = new Promise<void>((resolve, reject) => {
      process.stdout.write(serializeMessage(message), error => error ? reject(error) : resolve());
    });
    if (token !== undefined && ('result' in message || 'error' in message) && message.id !== undefined) {
      this.releaseRequest(message.id, token);
    }
    await Promise.all([written, process.stdout.writableNeedDrain ? this.waitForDrain() : Promise.resolve()]);
  }

  override async close(): Promise<void> {
    this.closed = true;
    this.drain?.finish();
    this.pending.clear();
    process.stdin.unpipe(this.input);
    process.stdin.off('error', this._onerror);
    process.stdin.pause();
    await super.close();
    this.input.destroy();
  }
}
