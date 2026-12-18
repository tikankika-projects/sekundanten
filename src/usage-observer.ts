import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { observeUsageEdits, type UsageEdit } from './usage-observation.js';
import { usageChoiceTool, usageExportTool, usageStatusTool, type openUsageLog, type UsageEnd } from './vendor/usage-log/src/usage-log.js';
import type { RequestId } from '@modelcontextprotocol/sdk/types.js';
import { BoxNoticeDelivery } from './box-notice-delivery.js';
import type { BoxUsageRecovery } from './box-usage-recovery.js';
import { shellUsageActions } from './shell-usage.js';

export type FamilyUsageLog = Awaited<ReturnType<typeof openUsageLog>>;
// Status and non-resuming choices may access private usage storage without a
// study folder. Ordinary recording, resuming and shutdown retain their checks.
const controlAccess = new AsyncLocalStorage<boolean>();
export const withUsageControlAccess = <T>(work: () => T): T => controlAccess.run(true, work);
export const hasUsageControlAccess = (): boolean => controlAccess.getStore() === true;
export type FamilyUsageSession = ReturnType<FamilyUsageLog['session']>;
export type UsageLogConnection = {
  log: FamilyUsageLog;
  ready: () => Promise<boolean>;
  session?: FamilyUsageSession;
  endReason: UsageEnd;
  box?: { setup: { sv: string; en: string }; beforeCall?: () => Promise<boolean>; recovery?: BoxUsageRecovery };
};

/** Install outside the credential guard; only the family's admission can stop a handler. */
export function installUsageLogging(protocol: Server, usage: UsageLogConnection,
  session: () => FamilyUsageSession, language: () => 'sv' | 'en', omitReply: (reply: unknown) => boolean = () => false, shell = false) {
  const original = protocol.setRequestHandler.bind(protocol);
  const pending = new Set<Promise<unknown>>();
  const notice = usage.box ? new BoxNoticeDelivery() : undefined;
  const settle = (current: FamilyUsageSession, ...facts: Parameters<FamilyUsageSession['settle']>) => {
    const work = current.settle(...facts);
    pending.add(work);
    return work.finally(() => { pending.delete(work); });
  };
  const controls = [usageChoiceTool('sek'), usageExportTool('sek'), usageStatusTool('sek')];
  const ready = async () => notice?.failed ? false : usage.ready().catch(() => false);
  protocol.setRequestHandler = (schema, handler) => original(schema, async (request, extra) => {
    if (request.method !== 'tools/call') return handler(request, extra);
    const tool = (request as { params?: { name?: string } }).params?.name ?? 'unknown_tool';
    const resumes = tool === usageChoiceTool('sek') &&
      (request as { params?: { arguments?: { action?: string } } }).params?.arguments?.action === 'continue_with_log';
    if (controls.includes(tool) && !resumes) return handler(request, extra);
    const delivery = await notice?.enter(extra.requestId as RequestId, extra.signal);
    try {
    // Resume can admit through recovery. Its handler needs the same transport
    // gate and failed-delivery readiness as ordinary calls; stop never waits here.
    if (resumes) return await handler(request, extra);
    if (usage.box?.beforeCall && !await usage.box.beforeCall()) return handler(request, extra);
    const current = session(), admission = await current.admit(await ready());
    if (admission.kind === 'stop') {
      const personTexts = admission.reply.question;
      return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false,
        code: admission.reply.code, message: personTexts[language()], personTexts, action: admission.reply.action,
        ...(shell ? { language: language(), actions: shellUsageActions } : {}) }) }] };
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
      durationMs: Math.max(0, performance.now() - started), resultBytes }, edits, !omitReply(supplied) && await ready());
    if (usage.box && settled.blocks.includes(usage.box.setup)) delivery?.offered();
    const blocks = [...(admission.blocks ?? []).map(personTexts => admission.action
      ? { type: 'text' as const, text: JSON.stringify({ personTexts, message: personTexts[language()], action: admission.action }) }
      : { type: 'text' as const, text: personTexts[language()] }),
    ...settled.blocks.map(words => ({ type: 'text' as const,
      text: words[language()] }))];
    if (!blocks.length) return supplied;
    return { ...supplied, content: [...('content' in supplied && Array.isArray(supplied.content) ? supplied.content : []), ...blocks] };
    } finally { delivery?.returned(); }
  });
  const connect = protocol.connect.bind(protocol);
  protocol.connect = async transport => {
    if (notice) {
      const send = transport.send.bind(transport);
      transport.send = async (...args) => {
        const message = args[0];
        const receipt = ('result' in message || 'error' in message) && message.id !== undefined ? notice.receipt(message.id) : undefined;
        try { await send(...args); receipt?.(!('error' in message)); }
        catch (error) { receipt?.(false); throw error; }
      };
    }
    const close = transport.close.bind(transport);
    let closing: Promise<void> | undefined;
    const finish = () => closing ??= (usage.session?.close(usage.endReason) ?? Promise.resolve());
    const onclose = transport.onclose;
    transport.onclose = () => { notice?.close(); onclose?.(); void finish(); };
    transport.close = async () => { notice?.close(); try { await close(); } finally { await finish(); } };
    await connect(transport);
  };
  return { ready, settle: async () => { await Promise.allSettled([...pending]); } };
}
