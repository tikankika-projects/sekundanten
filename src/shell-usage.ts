import { z } from 'zod';
import { actionForm } from './input-labels.js';
import { familyTexts, usageChoiceTool } from './vendor/usage-log/src/usage-log.js';

const labels = {
  stop_log: { sv: 'Stoppa användningsloggen', en: 'Stop usage logging' },
  continue_without_log: { sv: 'Fortsätt utan användningsloggen', en: 'Continue without the usage log' },
  continue_with_log: { sv: 'Slå på användningsloggen igen', en: 'Turn usage logging on again' },
};

/** Fixed choices have no person input or automatic invocation. */
export const shellUsageActions = (Object.keys(labels) as (keyof typeof labels)[]).map(action => ({
  name: `usage.${action}`, kind: 'operation' as const, label: labels[action], tool: usageChoiceTool('sek'),
  ...actionForm(z.strictObject({ action: z.enum([action]) }), { '/action': labels[action] }), args: { action },
}));

const notice = familyTexts('Sekundanten').start;
export const shellUsageSummary = (base: { sv: string; en: string }) => ({
  sv: `${base.sv} ${notice.sv}`, en: `${base.en} ${notice.en}`,
});
