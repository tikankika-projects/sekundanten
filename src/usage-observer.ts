import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { observeUsageEdits, type UsageEdit } from './usage-observation.js';
import { usageChoiceTool, usageExportTool, usageStatusTool, type openUsageLog, type UsageEnd } from './vendor/usage-log/src/usage-log.js';

export type FamilyUsageLog = Awaited<ReturnType<typeof openUsageLog>>;
export type FamilyUsageSession = ReturnType<FamilyUsageLog['session']>;
export type UsageLogConnection = {
  log: FamilyUsageLog;
  ready: () => Promise<boolean>;
  session?: FamilyUsageSession;
  endReason: UsageEnd;
};

/** Install outside the credential guard; only the family's admission can stop a handler. */
export function installUsageLogging(protocol: Server, usage: UsageLogConnection,
  session: () => FamilyUsageSession, language: () => 'sv' | 'en') {
  const original = protocol.setRequestHandler.bind(protocol);
  const pending = new Set<Promise<unknown>>();
  const settle = (current: FamilyUsageSession, ...facts: Parameters<FamilyUsageSession['settle']>) => {
    const work = current.settle(...facts);
    pending.add(work);
    return work.finally(() => { pending.delete(work); });
  };
  const controls = [usageChoiceTool('sek'), usageExportTool('sek'), usageStatusTool('sek')];
  const ready = () => usage.ready().catch(() => false);
  protocol.setRequestHandler = (schema, handler) => original(schema, async (request, extra) => {
    if (request.method !== 'tools/call') return handler(request, extra);
    const tool = (request as { params?: { name?: string } }).params?.name ?? 'unknown_tool';
    if (controls.includes(tool)) return handler(request, extra);
    const current = session(), admission = await current.admit(await ready());
    if (admission.kind === 'stop') {
      const personTexts = admission.reply.question;
      return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false,
        code: admission.reply.code, message: personTexts[language()], personTexts, action: admission.reply.action }) }] };
    }
    const started = performance.now(), edits: UsageEdit[] = [];
    let outcome: 'ok' | 'error' = 'error', code = 'INTERNAL_ERROR', resultBytes = 0;
    let supplied;
    try {
      supplied = await observeUsageEdits(edits, () => handler(request, extra));
      const result = supplied as { isError?: boolean; structuredContent?: { ok?: boolean; code?: string }; content?: { type: string; text?: string }[] };
      let data = result.structuredContent;
      if (!data && result.content?.[0]?.type === 'text') try { data = JSON.parse(result.content[0].text!); } catch { /* Fixed fallback below. */ }
      outcome = result.isError || data?.ok === false ? 'error' : 'ok';
      code = typeof data?.code === 'string' ? data.code : outcome === 'ok' ? 'OK' : 'INTERNAL_ERROR';
      resultBytes = Buffer.byteLength(JSON.stringify(supplied));
    } catch (error) {
      await settle(current, { tool, outcome: 'error', code: 'INTERNAL_ERROR',
        durationMs: Math.max(0, performance.now() - started), resultBytes: 0 }, edits, await ready());
      throw error;
    }
    const settled = await settle(current, { tool, outcome, code,
      durationMs: Math.max(0, performance.now() - started), resultBytes }, edits, await ready());
    const blocks = [...(admission.blocks ?? []).map(personTexts => admission.action
      ? { type: 'text' as const, text: JSON.stringify({ personTexts, message: personTexts[language()], action: admission.action }) }
      : { type: 'text' as const, text: personTexts[language()] }),
    ...settled.blocks.map(words => ({ type: 'text' as const,
      text: words[language()] }))];
    if (!blocks.length) return supplied;
    return { ...supplied, content: [...('content' in supplied && Array.isArray(supplied.content) ? supplied.content : []), ...blocks] };
  });
  const connect = protocol.connect.bind(protocol);
  protocol.connect = async transport => {
    const close = transport.close.bind(transport);
    let closing: Promise<void> | undefined;
    const finish = () => closing ??= (usage.session?.close(usage.endReason) ?? Promise.resolve());
    const onclose = transport.onclose;
    transport.onclose = () => { onclose?.(); void finish(); };
    transport.close = async () => { try { await close(); } finally { await finish(); } };
    await connect(transport);
  };
  return { settle: async () => { await Promise.allSettled([...pending]); } };
}
