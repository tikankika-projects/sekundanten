import {isDeepStrictEqual} from 'node:util';
import {presentService} from '../presentation.mjs';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string';
const count = value => Number.isSafeInteger(value) && value >= 0;
// These are the observed released read envelopes, not inferred write receipts.
function validData(tool, data, args) {
  if (!object(data)) return false;
  switch (tool) {
    case 'inspect_file': return data.success === true && text(data.content) && text(data.file_path) && count(data.line_count) && count(data.file_size) && text(data.encoding) && typeof data.truncated === 'boolean' && (!args?.file_path || data.file_path === args.file_path);
    case 'list_files': return data.success === true && text(data.directory) && count(data.count) && Array.isArray(data.files) && data.count === data.files.length && data.files.every(f => object(f) && text(f.name) && text(f.path) && ['file', 'directory'].includes(f.type)) && (!args?.directory_path || data.directory === args.directory_path);
    case 'init_assessment_workspace': return data.success === true && text(data.workspace) && object(data.methodology) && text(data.methodology.path) && text(data.marker);
    default: return data.ok === true && /^0\.0\.\d+(?:\.\d+)?$/.test(data.contractVersion) && text(data.componentId) && data.componentId.length > 0 && text(data.scopeRef) && data.scopeRef.length > 0 && (!args?.componentId || data.componentId === args.componentId) && (!args?.scopeRef || data.scopeRef === args.scopeRef) && text(data.format) && data.format.length > 0 && text(data.revision) && data.revision.length > 0 && Object.hasOwn(data, 'content');
  }
}

export function mapReply(tool, raw, args, options = {}) {
  const result = (kind, data) => ({kind, ...presentService(data ?? {}, options), ...(data === undefined ? {} : {data}), raw});
  if (!object(raw) || (raw.isError !== undefined && typeof raw.isError !== 'boolean') || !Array.isArray(raw.content) || raw.content.length !== 1 || raw.content[0]?.type !== 'text' || !text(raw.content[0].text)) return result('malformed');
  let data;
  try {data = JSON.parse(raw.content[0].text);}
  catch {return result(raw.isError === true ? 'tool_error' : 'malformed');}
  if (raw.structuredContent !== undefined && !isDeepStrictEqual(raw.structuredContent, data)) return result('malformed', data);
  if (raw.isError === true) return result('tool_error', data);
  if (object(data) && data.success === false) return result('refused', data);
  return result(validData(tool, data, args) ? 'success' : 'malformed', data);
}

export function mapFailure(error, connected, options = {}) {
  const diagnostic = {name: error.name, message: error.message, ...(error.code !== undefined ? {code: error.code} : {})};
  const kind = error.name === 'ZodError' || error.name === 'ValidationError' ? 'malformed'
    : !connected || error.code === -32000 ? 'disconnected'
    : [-32700, -32600, -32601, -32602, -32603].includes(error.code) ? 'protocol_error' : 'unavailable';
  return {kind, ...presentService({code: error.code}, options), diagnostic};
}
