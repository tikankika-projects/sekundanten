// Bounded fabricated service evidence only; no reader or arrangement model.
import {isDeepStrictEqual as equal} from 'node:util';
import {declarationAtLeast} from './declaration-schema.mjs';
import {validPartBText,validDeclaredAction} from './declared-actions.mjs';
const object = value => Object.prototype.toString.call(value) === '[object Object]';
export function rowsEvidence(i) {
 const reading=structuredClone(i.reading);
 if(!object(reading.content)||!Object.hasOwn(reading.content,'entries'))return {reading,fault:null};
 const entries=reading.content.entries;
 const valid=reading.format==='json'&&Array.isArray(entries)&&entries.every(entry=>
  object(entry)&&
  (typeof entry.label==='string'&&entry.label.trim().length>0&&entry.label.isWellFormed()||validPartBText(entry.label,i.description.language))&&
  (!Object.hasOwn(entry,'actions')||Array.isArray(entry.actions)&&entry.actions.every(action=>validDeclaredAction(action,i.tools,i.description.language,i.description.declareAmendment))));
 return {reading,fault:valid?null:'service.rows'};
}
export const AMENDMENT022_ROWS=Object.freeze([Object.freeze({rule:'O1',element:'declare.rows',level:'required'})]);
export const AMENDMENT022_DEFINITIONS={
 'declare.rows':{group:'amendment022',cases:["rows-valid", "rows-empty", "rows-no-actions", "rows-empty-actions", "rows-part-b", "rows-plain-unknown-language", "rows-absent", "rows-null-content", "rows-text", "rows-table", "rows-wrong-format", "rows-not-array", "rows-null-entry", "rows-array-entry", "rows-string-entry", "rows-missing-label", "rows-blank-label", "rows-malformed-string", "rows-number-label", "rows-missing-language", "rows-actions-not-array", "rows-actions-null", "rows-action-no-label", "rows-action-no-schema", "rows-action-no-tool", "rows-action-bad-schema", "rows-later-invalid"],available:i=>object(i.description)&&declarationAtLeast(i.description.declareAmendment,'0.0.22')&&object(i.reading)&&Array.isArray(i.tools),check(i,o,calls,check){
  check(equal(o,rowsEvidence(i)));check(calls.length===0);
 }}
};
