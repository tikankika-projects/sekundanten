import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { DeliveryError } from './errors.js';
import { OwnWorkError } from './own-work-document.js';
import { personLanguage, refusalTexts, withSetupFailureTexts } from './person-texts.js';
import { withPersonView } from './person-view.js';
import { methodTools } from './workspace-logs.js';
import { withLiveWriterCall } from './writer-calls.js';

/** Render only fixed service wording, never a filesystem or upstream exception message. */
export function toolFailureResult(error: unknown, options: { read: boolean; structured: boolean; language?: string | null | undefined; effect?: 'none' | 'unknown'; setup?: boolean }): CallToolResult {
  const known = (error instanceof OwnWorkError || error instanceof DeliveryError) && Object.hasOwn(refusalTexts, error.code);
  const code = known ? error.code : options.read ? 'READ_UNAVAILABLE' : 'IO_ERROR';
  const effect = options.effect ?? (error instanceof OwnWorkError ? error.effect : options.read ? 'none' : 'unknown');
  const personTexts = refusalTexts[code]!;
  const failure = { ok: false, code, effect, message: personTexts[personLanguage(options.language)], personTexts };
  const reply = withPersonView(options.setup ? withSetupFailureTexts(failure, options.language) : failure);
  return { isError: true, ...(options.structured ? { structuredContent: reply } : {}), content: [{ type: 'text', text: JSON.stringify(reply) }] };
}

/** Catch before the SDK converts a thrown message into client-visible tool text. */
export function installToolFailureBoundary(server: McpServer, language: () => string | null | undefined = () => undefined) {
  const register = server.registerTool.bind(server);
  server.registerTool = (name, config, callback) => {
    const contained = async (...args: unknown[]): Promise<CallToolResult> => withLiveWriterCall(name, args[0], async () => {
      try {
        const result: CallToolResult = await Reflect.apply(callback, undefined, args);
        return result;
      } catch (error) {
        const method = methodTools.some(tool => tool === name);
        // The SDK still validates supplied structured error data against a tool's success schema.
        return toolFailureResult(error, { read: method || config.annotations?.readOnlyHint === true, language: language(), structured: !method && !config.outputSchema,
          setup: ['init_workspace_sek', 'upgrade_workspace_sek', 'init_context_sek', 'init_course'].includes(name) });
      }
    });
    // Preserve the SDK's conditional input signature; its validated arguments pass through unchanged.
    return register(name, config, contained as typeof callback);
  };
}
