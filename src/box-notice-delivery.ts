import type { RequestId } from '@modelcontextprotocol/sdk/types.js';

/** Hold the next ordinary admission until the actual notice response send resolves. */
export class BoxNoticeDelivery {
  failed = false;
  private delivered = false;
  private tail: Promise<void> = Promise.resolve();
  private readonly receipts = new Map<RequestId, (sent: boolean) => void>();
  private readonly active = new Set<(sent: boolean) => void>();
  receipt(id: RequestId) { return this.receipts.get(id); }
  close() {
    this.failed = true;
    for (const receipt of this.active) receipt(false);
  }
  async enter(id: RequestId, signal: AbortSignal) {
    if (this.delivered || this.failed) return undefined;
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>(resolve => { release = resolve; });
    await previous;
    if (this.delivered || this.failed) { release(); return undefined; }
    let offered = false, finished = false;
    const finish = (sent: boolean) => {
      if (finished) return;
      finished = true;
      if (offered) { this.delivered = sent && !signal?.aborted; this.failed ||= !this.delivered; }
      if (this.receipts.get(id) === finish) this.receipts.delete(id);
      this.active.delete(finish);
      signal?.removeEventListener('abort', abort);
      release();
    };
    const abort = () => { this.failed = true; finish(false); };
    this.active.add(finish);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    return {
      offered: () => { offered = true; if (!finished) this.receipts.set(id, finish); },
      returned: () => { if (!offered) finish(false); },
    };
  }
}
