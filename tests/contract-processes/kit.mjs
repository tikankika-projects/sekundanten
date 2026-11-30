import {DECLARATION_ROWS} from './declarations.mjs';
import {CLEANUP_ELEMENTS} from './cleanup.mjs';
import {PERSON_TEXT_ELEMENTS} from './person-texts.mjs';
import {INIT_ELEMENTS} from './init-elements.mjs';
import {READ_ELEMENTS} from './read-elements.mjs';
import {ELEMENTS_006} from './v006.mjs';
import {isDeepStrictEqual} from 'node:util';
import {mapFailure} from './lib/outcome.mjs';

export const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const nonBlank=value=>typeof value==='string'&&value.trim().length>0&&value.isWellFormed();
export const text = value => typeof value === 'string' && value.length > 0;
// INIT-SPEC v0.3.8: a three-part extension or its four-part precision.
export const validVersionForm = value => typeof value === 'string' && /^0\.0\.\d+(\.\d+)?$/.test(value);
export function classify(element, observation = {}) {
  const status = observation.present === false ? 'missing' : observation.valid === true ? 'pass' : observation.valid === false ? 'fail' : 'not testable';
  return {element, status, evidence: observation.evidence ?? observation.reason ?? 'No observation.'};
}

export function decode(raw) {
  if (!object(raw) || raw.isError !== undefined && typeof raw.isError !== 'boolean' || !Array.isArray(raw.content) || raw.content.length !== 1 || raw.content[0]?.type !== 'text') throw new Error('Malformed MCP envelope');
  let data;
  try { data = JSON.parse(raw.content[0].text); } catch { throw new Error('Malformed JSON reply'); }
  if (!object(data)) throw new Error('Malformed result object');
  if (raw.structuredContent !== undefined && !isDeepStrictEqual(raw.structuredContent, data)) throw new Error('Malformed conflicting structured/text reply');
  return data;
}

export async function probe(element, call, validate, {write = false} = {}) {
  let raw;
  try { raw = await call(); }
  catch (error) {
    const failure = mapFailure(error, error.code !== -32000);
    if (failure.kind === 'malformed') return classify(element, {valid: false, evidence: `Malformed reply; ${write ? 'persistence unknown; ' : ''}${error.message}`});
    if (failure.kind === 'protocol_error') return classify(element, {valid: false, evidence: `Explicit protocol rejection: ${error.message}`});
    return classify(element, {reason: `${write ? 'Persistence unknown' : failure.kind}: ${error.message}`});
  }
  try {
    const data = decode(raw);
    const verdict = validate(data, raw);
    return {...classify(element, {valid: verdict === true, evidence: typeof verdict === 'string' ? verdict : 'Observed reply satisfies the predicate.'}), data, raw};
  } catch (error) {
    return classify(element, {valid: false, evidence: `Malformed reply; ${write ? 'persistence unknown; ' : ''}${error.message}`});
  }
}

export const ELEMENTS = [
  ...DECLARATION_ROWS.map(({element, level}) => [element, level]),
  ['processes.shared_state','required'],
  ...INIT_ELEMENTS.map(element => [element, 'required']),
  ['init.name', 'required'], ['init.created', 'required'], ['init.repeat_preserves', 'required'],
  ['describe.identity', 'required'], ['describe.object_kinds', 'required'],
  ['reply.contract_version', 'required'], ['describe.capabilities', 'required'], ['describe.scopes', 'required'],
  ['describe.extension', 'required'],
  ['describe.components', 'required'], ['components.no_required_order', 'required'],
  ['components.stable_ids', 'required'], ['connection.shared_instance', 'required'], ['write.exclusion', 'required'],
  ['list.tree', 'required'], ['list.relative_refs', 'required'], ['list.empty_folders', 'required'], ['list.stable_refs', 'required'],
  ['component.read', 'required'], ['presentation.local', 'required'],
  ['list.objects', 'required'], ['list.revisions', 'required'], ['list.declared_kinds', 'required'],
  ['read.content', 'required'], ['read.revision', 'required'], ['read.no_absolute_paths', 'required'],
  ['write.expected_revision', 'required'], ['write.operation_id', 'required'],
  ['write.confirmed', 'required'], ['write.conflict', 'required'], ['write.refused', 'required'], ['write.unknown', 'required'], ['write.idempotency', 'required'],
  ['receipt.binding', 'required'], ['receipt.durable', 'required'], ['lookup.selector', 'required'], ['lookup.lost_reply', 'required'],
  ['workspace.scope', 'required'], ['box.isolation', 'required'], ['mode.single_user', 'required'], ['mode.admin_prepared', 'required'],
  ['display.scope', 'required'], ['ownership.d1', 'required'], ['input.trim', 'required'], ['reply.encoding', 'required'], ['error.reply', 'required'], ['error.visible_language', 'required'],
  ['recover', 'optional'], ['output_schema', 'optional'], ['write.no_change', 'optional'], ['developer_plus', 'optional'],
  ...ELEMENTS_006,
  ...READ_ELEMENTS.map(element => [element, 'required']),
  ...CLEANUP_ELEMENTS.filter(element => !READ_ELEMENTS.includes(element)).map(element => [element, 'required']),
  ...PERSON_TEXT_ELEMENTS.filter(element => !DECLARATION_ROWS.some(row => row.element === element)).map(element => [element, 'required']),
];

export function table(rows) {
  const escape = value => String(value).replaceAll('|', '\\|').replaceAll('\n', ' ');
  return ['| Element | Level | Result | Evidence |', '| --- | --- | --- | --- |', ...rows.map(row => `| ${row.element} | ${row.level} | ${row.status} | ${escape(row.evidence)} |`)].join('\n');
}
