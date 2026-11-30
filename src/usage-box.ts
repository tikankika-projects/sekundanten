import { randomUUID } from 'node:crypto';
import { join, dirname, basename, isAbsolute } from 'node:path';
import { z } from 'zod';
import { canonical, openRegular, verifyRegular, withinPath } from './platform.js';
import { publishGuardedFile } from './publication.js';
import type { UsageStore } from './usage-log.js';
import { usageNoticeAcknowledgement, usageStopLabel, usageNoticeConfirmed, usageLoggingStopped,
  usageChoiceUnavailable, usageChoiceExpired, usageLoggingStopIncomplete, usageAlreadyStopped } from './person-texts.js';

const provisionSchema = z.strictObject({ format: z.literal(1), onePerson: z.literal(true), logParent: z.string() });
const stateSchema = z.strictObject({ format: z.literal(1), parent: z.string(), status: z.enum(['confirmed', 'refused']) });
export const usageChoiceInput = z.strictObject({ token: z.uuid() });
type Words = { sv: string; en: string };
export type BoxUsageStatus = 'pending' | 'confirmed' | 'refused' | 'unavailable';

/** Distinguish an established box refusal from missing or unreadable permission. */
export class BoxUsageRefused extends Error {}

/** An administrator-provisioned private slot, never inferred from client labels or account text. */
export class BoxUsage {
  private parent: string | undefined;
  private token: { value: string; expires: number } | undefined;
  constructor(private readonly stateDirectory: string, private readonly directory: string,
    private readonly checkParent: (parent: string) => Promise<void>, private readonly now = Date.now) {}
  private async json(path: string) {
    await canonical(path);
    const file = await openRegular(path, false, true);
    try {
      const stat = await verifyRegular(path, file);
      if (stat.size > 4096n || stat.nlink !== 1n || process.platform !== 'win32' &&
          (stat.uid !== BigInt(process.getuid!()) || stat.mode & 0o077n)) throw Error('Unsafe usage configuration');
      return JSON.parse(await file.readFile('utf8'));
    } finally { await file.close(); }
  }
  async logParent(): Promise<string | undefined> {
    try {
      const provision = provisionSchema.parse(await this.json(join(this.stateDirectory, 'usage-log-provision.json')));
      if (!isAbsolute(provision.logParent)) return undefined;
      const parent = await canonical(provision.logParent);
      if (parent !== provision.logParent || dirname(this.directory) !== parent ||
          !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(basename(this.directory)) || !withinPath(parent, this.directory)) return undefined;
      await this.checkParent(parent);
      if (this.parent && this.parent !== parent) return undefined;
      return this.parent = parent;
    } catch { return undefined; }
  }
  async status(): Promise<BoxUsageStatus> {
    const parent = await this.logParent();
    if (!parent) return 'unavailable';
    try {
      const state = stateSchema.parse(await this.json(join(this.stateDirectory, 'usage-log-choice.json')));
      return state.parent === parent ? state.status : 'unavailable';
    } catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'pending' : 'unavailable'; }
  }
  async permitted() {
    const status = await this.status();
    if (status === 'refused') throw new BoxUsageRefused('Box usage refused');
    return status === 'confirmed';
  }
  async actions() {
    const status = await this.status();
    if (status === 'refused' || status === 'unavailable') return [];
    if (!this.token || this.token.expires <= this.now()) this.token = { value: randomUUID(), expires: this.now() + 15 * 60_000 };
    const action = (stop: boolean) => ({ name: stop ? 'usage.stop' : 'usage.notice', kind: 'operation',
      label: stop ? usageStopLabel : usageNoticeAcknowledgement, tool: stop ? 'usage_logging_stop_sek' : 'usage_notice_acknowledge_sek',
      inputSchema: z.toJSONSchema(usageChoiceInput, { target: 'draft-7' }), args: { token: this.token!.value } });
    return status === 'pending' ? [action(false), action(true)] : [action(true)];
  }
  private async write(status: 'confirmed' | 'refused') {
    await publishGuardedFile(join(this.stateDirectory, 'usage-log-choice.json'),
      Buffer.from(JSON.stringify({ format: 1, parent: this.parent, status })), { replace: status === 'refused' });
  }
  async choose(stop: boolean, input: unknown, store: UsageStore): Promise<{ ok: boolean; code?: string; words: Words }> {
    const status = await this.status();
    if (status === 'refused') {
      try { await store.remove(); }
      catch { return { ok: false, code: 'USAGE_REMOVAL_UNCONFIRMED', words: usageLoggingStopIncomplete }; }
      return stop ? { ok: true, words: usageLoggingStopped } : { ok: false, code: 'USAGE_LOG_STOPPED', words: usageAlreadyStopped };
    }
    if (status === 'unavailable') return { ok: false, code: 'USAGE_UNAVAILABLE', words: usageChoiceUnavailable };
    const parsed = usageChoiceInput.safeParse(input);
    if (!parsed.success || parsed.data.token !== this.token?.value || this.token.expires <= this.now())
      return { ok: false, code: 'USAGE_CHOICE_EXPIRED', words: usageChoiceExpired };
    this.token = undefined;
    try {
      if (stop) {
        // A refusal is final and durable before waiting for any usage-maintenance lock.
        await this.write('refused');
        try { await store.remove(); }
        catch { return { ok: false, code: 'USAGE_REMOVAL_UNCONFIRMED', words: usageLoggingStopIncomplete }; }
        return { ok: true, words: usageLoggingStopped };
      }
      const changed = await store.control(async () => {
        const latest = await this.status();
        if (latest === 'refused' || latest === 'unavailable') return false;
        if (latest === 'confirmed') return true;
        // Exclusive publication cannot overwrite a refusal racing this acknowledgement.
        try { await this.write('confirmed'); return true; }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false; throw error; }
      });
      if (!changed) return { ok: false, code: 'USAGE_UNAVAILABLE', words: usageChoiceUnavailable };
      return { ok: true, words: usageNoticeConfirmed };
    } catch { return { ok: false, code: 'USAGE_UNAVAILABLE', words: usageChoiceUnavailable }; }
  }
}
