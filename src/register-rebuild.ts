import { Worker } from 'node:worker_threads';
import type { Caller, LogDestination } from './workspace-logs.js';

export const registerTimeLimit = 10_000;
export interface RegisterReading { revision: string; modifiedAt: string; parsed?: 'json' | 'ps'; json?: unknown; ps?: unknown }
export interface RegisterCacheEntry {
  dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint; recordedAt: number; reading: RegisterReading;
}
export type RegisterCache = Map<string, RegisterCacheEntry>;
export interface RegisterRequest { destination: LogDestination; paths: string[]; caller: Caller; readings: RegisterCache }
export interface RegisterResponse { result: RegisterResult; readings: RegisterCache }
let readings: RegisterCache = new Map();
export type RegisterResult = 'complete' | 'REGISTER_LIMIT' | 'REGISTER_TIMEOUT' | 'REGISTER_UNAVAILABLE' | 'REGISTER_LOG_UNAVAILABLE';
/** A terminated worker cannot keep scanning or publish later. Neither failure nor a slow filesystem changes a saved reply. */
export function rebuildRegister(destination: LogDestination, paths: string[], caller: Caller): Promise<RegisterResult> {
  return new Promise(resolve => {
    let worker: Worker | undefined, settled = false;
    const finish = (result: RegisterResult) => {
      if (settled) return;
      settled = true; clearTimeout(timer); resolve(result);
    };
    const timer = setTimeout(() => {
      void worker?.terminate().catch(() => undefined);
      finish('REGISTER_TIMEOUT');
    }, registerTimeLimit);
    try {
      worker = new Worker(new URL('./register-worker.js', import.meta.url), { workerData: { destination, paths, caller, readings } satisfies RegisterRequest,
        resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 } });
      worker.on('message', (response: RegisterResponse) => {
        if (!settled) readings = response.readings;
        finish(response.result);
      });
      worker.on('error', () => finish('REGISTER_UNAVAILABLE'));
      worker.on('exit', () => finish('REGISTER_UNAVAILABLE'));
      worker.unref();
    } catch { finish('REGISTER_UNAVAILABLE'); }
  });
}
