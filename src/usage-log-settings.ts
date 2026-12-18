import { clients, codes, documentKinds, documentWritingTools } from './usage-log.js';
import { loggedTools } from './workspace-logs.js';
import { familyTexts, type UsageSettings } from './vendor/usage-log/src/usage-log.js';

/** Trusted box launch settings; local defaults and legacy box callers stay unchanged. */
export function boxUsageLogSettings({ serviceMode, permission, check, ...locations }: {
  version: string; stateDirectory: string; logDirectory: string; serviceMode: 'ordinary' | 'developer';
  check: NonNullable<UsageSettings['check']>; permission: NonNullable<UsageSettings['permission']>;
}) {
  return {
    ...usageLogSettings({ ...locations, mode: 'box', developerMode: undefined, check }),
    box: true, explicit: true, enabled: serviceMode === 'developer', permission, texts: familyTexts('Sekundanten'),
    writingTools: [...documentWritingTools, 'ai_request_add_sek', 'ai_request_add_workspace_sek'],
  };
}

/** Construct family settings without opening the log or initialising workspace state. */
export function usageLogSettings({ version, stateDirectory, logDirectory, developerMode, mode, check }: {
  version: string;
  stateDirectory: string;
  logDirectory?: string;
  developerMode: string | undefined;
  mode: 'local' | 'box';
  check?: UsageSettings['check'];
}): UsageSettings {
  return {
    serviceName: 'Sekundanten',
    serviceVersion: version,
    toolSuffix: 'sek',
    usageFolderName: 'sekundanten',
    tools: loggedTools.filter(tool => !['usage_log_choice_sek', 'usage_log_status_sek', 'usage_export_sek', 'usage_notice_acknowledge_sek', 'usage_logging_stop_sek', 'unknown_tool'].includes(tool)),
    writingTools: documentWritingTools,
    documentKinds,
    clients,
    outcomes: ['ok', 'error'],
    codes: [...codes],
    fallbackCode: 'INTERNAL_ERROR',
    stateDirectory,
    ...(logDirectory !== undefined ? { logDirectory } : {}),
    sharing: 'per-process',
    capacityBytes: 2 * 1024 * 1024,
    ...(check ? { check } : {}),
    texts: familyTexts('Sekundanten'),
    enabled: developerMode === 'true' && mode === 'local',
    explicit: developerMode !== undefined,
  };
}
