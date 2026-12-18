import { isUuid } from './own-work-document.js';

const writers = new Set(['own_work_create', 'own_work_commit', 'own_work_operation_recover', 'material_add_sek', 'course_folder_create',
  'ai_request_add_sek', 'ai_request_add_workspace_sek', 'memo_add_sek', 'ai_request_done_sek', 'ai_request_drop_sek']);
const liveCalls = new Map<string, number>();

/** Only ids are retained; simultaneous calls using one id remain live until the last handler settles. */
export function writerCallAlive(operationId: unknown): boolean {
  return typeof operationId === 'string' && liveCalls.has(operationId);
}

/** The shared validated tool callback boundary owns the full admitted, queued and running lifetime. */
export async function withLiveWriterCall<T>(name: string, request: unknown, action: () => Promise<T>): Promise<T> {
  if (!writers.has(name)) return action();
  const operationId = request && typeof request === 'object' ? (request as { operationId?: unknown }).operationId : undefined;
  if (!isUuid(operationId)) return action();
  liveCalls.set(operationId, (liveCalls.get(operationId) ?? 0) + 1);
  try { return await action(); }
  finally {
    const remaining = liveCalls.get(operationId)! - 1;
    if (remaining) liveCalls.set(operationId, remaining);
    else liveCalls.delete(operationId);
  }
}
