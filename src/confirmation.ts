import type { ElicitRequestFormParams, ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import type { RequestOptions } from '@modelcontextprotocol/sdk/shared/protocol.js';
import { DeliveryError } from './errors.js';
import { hostConfirmationUnanswered } from './person-texts.js';

type Elicit = (params: ElicitRequestFormParams, options: RequestOptions) => Promise<ElicitResult>;
type HostAnswer = 'accept' | 'decline' | 'cancel';
type HostQuestion<Args extends unknown[]> = (...args: Args) => Promise<HostAnswer>;

/** An unanswered host question retries only the read-only proposal path, with no host callback. */
export async function withHostConfirmationFallback<Args extends unknown[], Reply>(
  run: (askHost?: HostQuestion<Args>) => Promise<Reply>, askHost?: HostQuestion<Args>, confirm?: unknown,
): Promise<Reply> {
  if (confirm === false) return run(async () => 'decline');
  if (!askHost) return run();
  let unanswered = false;
  const result = await run(async (...args) => {
    try {
      const answer = await askHost(...args);
      if (answer === 'accept') return answer;
    } catch (error) {
      if (error instanceof DeliveryError) throw error;
      // A host failure supplies no person's answer.
    }
    unanswered = true;
    return 'cancel';
  });
  if (!unanswered) return result;
  const fallback = await run();
  const proposal = fallback as { confirmation?: { token?: unknown }; language?: unknown };
  return proposal.confirmation?.token ? { ...fallback,
    message: proposal.language === 'en' ? hostConfirmationUnanswered.en : hostConfirmationUnanswered.sv,
    personTexts: hostConfirmationUnanswered } : fallback;
}

/** Bound the host request and never turn a dismissal, missing true or error into a person's no. */
export class Confirmation {
  constructor(private readonly signal: AbortSignal) {}
  asker(elicit: Elicit) {
    return async (message: string, title: string): Promise<HostAnswer> => {
      try {
        this.signal.throwIfAborted();
        const response = await elicit({ mode: 'form', message,
          requestedSchema: { type: 'object', properties: { confirm: { type: 'boolean', title } }, required: ['confirm'] },
        }, { signal: this.signal, timeout: 300000, maxTotalTimeout: 300000, resetTimeoutOnProgress: false });
        this.signal.throwIfAborted();
        return response.action === 'accept' && response.content?.confirm === true ? 'accept' : 'cancel';
      } catch { return 'cancel'; }
    };
  }
}
