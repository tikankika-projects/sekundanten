import {createRequire} from 'node:module';
import {dirname} from 'node:path';
import {configuredPath} from '../config.mjs';
function resolveSdk() {
  if (process.env.NOVA_MCP_SDK_ROOT) return configuredPath('NOVA_MCP_SDK_ROOT');
  try { return dirname(dirname(dirname(dirname(createRequire(import.meta.url).resolve('@modelcontextprotocol/sdk/client/index.js'))))); }
  catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
}
// Pure checking models import this module too. Defer a configuration refusal
// until an SDK consumer actually asks for the dependency.
export let SDK_ROOT;
try {SDK_ROOT = resolveSdk();}
catch (error) {if (error.code !== 'PS_CONFIG_REQUIRED') throw error;}
export function requireSdk() {
  const root = SDK_ROOT ?? resolveSdk();
  if (!root) throw Object.assign(new Error("PS_SDK_REQUIRED: Install the kit's MCP dependency or set NOVA_MCP_SDK_ROOT."), {code:'PS_SDK_REQUIRED'});
  return root;
}
