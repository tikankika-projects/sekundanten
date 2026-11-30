import { hasSetupProposal } from './setup-proposal.js';
import { resolvedReadPath } from './resolved-read.js';
import { observeConfirmedWrites, type ConfirmedWrites } from './register-observation.js';
import { rebuildRegister } from './register-rebuild.js';
import { randomUUID } from 'node:crypto';
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { appendLog, callLineSchema, loggedTools, methodTools, stdioCaller, type Caller, type CallLine, type LogDestination } from './workspace-logs.js';

type Sink = (destination: LogDestination, row: CallLine) => Promise<unknown>;
/** Install before registerTool. The SDK parses the envelope first; its tool validation and dispatch run inside this wrapper. */
export function installCallLogging(protocol: Server, destination: (reply?: object) => LogDestination | undefined, methodologyVersion: string,
  sink: Sink = (target, row) => appendLog(target, 'calls.jsonl', row), caller: Caller = stdioCaller) {
  const original = protocol.setRequestHandler.bind(protocol);
  let pending: Promise<unknown> = Promise.resolve();
  let active = 0, queued = 0;
  const waiters = new Set<() => void>();
  const settled = () => { if (active === 0 && queued === 0) for (const finish of waiters) finish(); };
  const flush = () => new Promise<void>(resolve => {
    const finish = () => { clearTimeout(timer); waiters.delete(finish); resolve(); };
    // A failed or hung log must not hold shutdown open indefinitely.
    const timer = setTimeout(finish, 2000); timer.unref();
    waiters.add(finish);
    // Let SDK dispatch and abort continuations enter the wrapper before checking idle.
    setImmediate(settled);
  });
  const connect = protocol.connect.bind(protocol);
  protocol.connect = async transport => {
    let draining: Promise<void> | undefined;
    const onclose = transport.onclose;
    transport.onclose = () => { try { onclose?.(); } finally { draining ??= flush(); } };
    const close = transport.close.bind(transport);
    transport.close = async () => { try { await close(); } finally { await (draining ??= flush()); } };
    await connect(transport);
  };
  protocol.setRequestHandler = (schema, handler) => original(schema, async (request, extra) => {
    if (request.method !== 'tools/call') return handler(request, extra);
    active++;
    const started = performance.now(), callId = randomUUID();
    let target: LogDestination | undefined;
    try { target = destination(); } catch { /* A missing binding has no log. */ }
    const name = (request as { params?: { name?: string } }).params?.name;
    const tool = loggedTools.find(tool => tool === name) ?? 'unknown_tool';
    let path: string | undefined;
    let outcome: CallLine['outcome'] = 'error', code: string | null = 'INTERNAL_ERROR', resultBytes = 0;
    try {
      const writes: ConfirmedWrites = new Map();
      const reply = await observeConfirmedWrites(writes, () => handler(request, extra));
      const result = reply as { isError?: boolean; structuredContent?: { ok?: boolean; code?: string; proposal?: unknown; confirmation?: unknown; metadataWarning?: string; reason?: { code?: string }; document?: unknown }; content?: { type: string; text?: string }[] };
      let data = result.structuredContent;
      const text = result.content?.length === 1 ? result.content[0] : undefined;
      if (data === undefined && methodTools.some(method => method === tool) &&
        text?.type === 'text') {
        try { data = JSON.parse(text.text!); } catch { /* SDK validation errors are plain text. */ }
      }
      const receivedCode = data?.code;
      if (receivedCode === 'DRIVE_UNSUPPORTED' || data?.reason?.code === 'DRIVE_UNSUPPORTED') target = undefined;
      const proposed = tool === 'init_workspace_sek' ? hasSetupProposal(data) : receivedCode === 'NEEDS_CONFIRMATION';
      outcome = proposed ? 'ok' : result.isError || data?.ok === false ? 'error' : 'ok';
      const invalidParams = `MCP error ${ErrorCode.InvalidParams}:`;
      const argumentFailure = result.isError && result.content?.some(item => item.type === 'text' &&
        (item.text?.startsWith(`${invalidParams} Input validation error:`) || item.text?.startsWith(`${invalidParams} Invalid arguments for tool `)));
      code = receivedCode && callLineSchema.shape.code.safeParse(receivedCode).success ? receivedCode
        : tool === 'unknown_tool' ? 'unknown_tool' : argumentFailure ? 'INVALID_INPUT' : outcome === 'error' ? 'INTERNAL_ERROR'
          : data?.metadataWarning === 'METHOD_MANIFEST_UNAVAILABLE' ? data.metadataWarning : null;
      if (outcome === 'ok' && ['file_read_sek', 'workspace_file_sek', 'own_work_read', 'workspace_tree_sek'].includes(tool)) {
        const parsed = callLineSchema.shape.path.safeParse(resolvedReadPath(tool === 'own_work_read' ? result.structuredContent?.document : result.structuredContent));
        if (parsed.success) path = parsed.data;
      }
      if (tool === 'init_workspace_sek' && result.structuredContent?.ok === true)
        try { target = destination(reply as object); } catch { /* A completed reply is unchanged. */ }
      if (target && outcome === 'ok' && ['own_work_create', 'own_work_commit', 'own_work_operation_recover', 'material_add_sek', 'init_course', 'init_workspace_sek', 'upgrade_workspace_sek'].includes(tool)) {
        const paths = writes.get(target.path);
        if (paths?.size) {
          const rebuilt = await rebuildRegister(target, [...paths], caller);
          if (rebuilt !== 'complete') code = rebuilt;
        }
      }
      if (target) try { resultBytes = Buffer.byteLength(JSON.stringify(reply)); } catch { /* A size failure never changes the reply. */ }
      return reply;
    } finally {
      if (target) {
        const captured = target;
        const row: CallLine = { at: new Date().toISOString(), callId, tool, caller, outcome, code,
          ...(path ? { path } : {}), durationMs: Math.max(0, performance.now() - started), resultBytes, methodologyVersion };
        // Deliberately not awaited by the call. Serialisation avoids competing rotation within this instance.
        queued++;
        pending = pending.then(() => sink(captured, row)).catch(() => undefined).finally(() => { queued--; settled(); });
      }
      active--; settled();
    }
  });
  return { flush };
}
