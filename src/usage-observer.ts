import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { observeUsageEdits, type UsageEdit } from './usage-observation.js';
import type { UsageSession } from './usage-log.js';

/** Install before the credential guard, so refusals are observed without changing admission. */
export function installUsageLogging(protocol: Server, session: UsageSession, reminder?: () => Promise<string | undefined>, openingNotice?: () => string | undefined) {
  const original = protocol.setRequestHandler.bind(protocol);
  let pending: Promise<unknown> = Promise.resolve(), active = 0, noticeSent = false;
  protocol.setRequestHandler = (schema, handler) => original(schema, async (request, extra) => {
    if (request.method !== 'tools/call') return handler(request, extra);
    active++;
    const started = performance.now(), edits: UsageEdit[] = [];
    const tool = (request as { params?: { name?: string } }).params?.name ?? 'unknown_tool';
    let outcome: 'ok' | 'error' = 'error', code = 'INTERNAL_ERROR', resultBytes = 0;
    try {
      const supplied = await observeUsageEdits(edits, () => handler(request, extra));
      let reply = supplied;
      if (supplied && typeof supplied === 'object' && 'content' in supplied && Array.isArray(supplied.content)) {
        let content = supplied.content;
        const notice = !noticeSent ? openingNotice?.() : undefined;
        if (notice) {
          noticeSent = true;
          content = [...content, { type: 'text', text: notice }];
          reply = { ...supplied, content };
        }
        if (reminder) await session.store.reminderControl(async () => {
          const message = await reminder();
          if (!message) return;
          if (!await session.store.markReminder()) return;
          reply = { ...supplied, content: [...content, { type: 'text', text: message }] };
        }).catch(() => undefined);
      }
      const result = reply as { isError?: boolean; structuredContent?: { ok?: boolean; code?: string }; content?: { type: string; text?: string }[] };
      let data = result.structuredContent;
      if (!data && result.content?.[0]?.type === 'text') try { data = JSON.parse(result.content[0].text!); } catch { /* Fixed fallback below. */ }
      outcome = result.isError || data?.ok === false ? 'error' : 'ok';
      code = typeof data?.code === 'string' ? data.code : outcome === 'ok' ? 'OK' : 'INTERNAL_ERROR';
      resultBytes = Buffer.byteLength(JSON.stringify(reply));
      return reply;
    } finally {
      const durationMs = Math.max(0, performance.now() - started);
      if (await session.store.canRecord().catch(() => false)) pending = pending.then(async () => {
        await session.call(tool, outcome, code, durationMs, resultBytes);
        for (const edit of edits) await session.edit(edit.act, edit.documentKind);
      }).catch(() => undefined);
      active--;
    }
  });
  async function flush(close = false) {
    const deadline = Date.now() + 2000;
    const drain = (async () => {
      while (active && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
      await pending;
      if (close) await session.close(session.endReason);
    })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([drain, new Promise<void>(resolve => { timer = setTimeout(resolve, 2000); timer.unref(); })]);
    } finally { clearTimeout(timer); }
  }
  const connect = protocol.connect.bind(protocol);
  protocol.connect = async transport => {
    const close = transport.close.bind(transport);
    let draining: Promise<void> | undefined;
    const finish = () => draining ??= flush(true);
    const onclose = transport.onclose;
    transport.onclose = () => { onclose?.(); void finish(); };
    transport.close = async () => { try { await close(); } finally { await finish(); } };
    await connect(transport);
  };
  return { flush, settle: async () => { await pending; await session.store.flush(); } };
}
