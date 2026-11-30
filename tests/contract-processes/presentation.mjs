import {readPersonText} from './person-texts.mjs';

// Pure reference consumer: inputs are service observations and local preferences.
// No filesystem, transport, service mutation or domain-state inference.
export const availableViews = description => {
  const capabilities = new Set(Array.isArray(description.capabilities) ? description.capabilities : []);
  return {tree: capabilities.has('list.tree'), components: capabilities.has('read.component'), revisionedWrite: capabilities.has('write.revisioned'), receipts: capabilities.has('receipts')};
};

export function presentComponent(component, reading) {
  const known = new Set(['tree', 'document', 'table', 'checklist', 'calendar', 'cards']);
  const hint = component.presentation?.find(value => known.has(value));
  const view = hint ?? (typeof reading.content === 'string' ? 'document' : 'tree');
  return {view, label: component.label, fallback: !hint, format: reading.format, content: reading.content};
}

export function composeScope(components, scopeRef, {hidden = [], order = []} = {}) {
  const rank = new Map(order.map((id, index) => [id, index]));
  return components.filter(component => component.scope.ref === scopeRef && !hidden.includes(component.id))
    .sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
}

const selectedText = (value, {description = {}, language} = {}) => readPersonText({...description, personTexts: {selected: value}}, ['selected'], language);

export function aggregateTable(reading, options) {
  const table = reading.content;
  if (reading.format !== 'table' || typeof reading.revision !== 'string' || !reading.revision || !Array.isArray(table?.columns) || !Array.isArray(table?.rows)) return undefined;
  if (!table.columns.every(column => typeof column === 'string' && column.trim()) ||
      !table.rows.every(row => Array.isArray(row) && row.length === table.columns.length)) return undefined;
  return {columns: [...table.columns], rows: table.rows.map(row => [...row]), revision: reading.revision, coverage: selectedText(table.coverage, options)};
}

export function renderComponent(component, reading, options) {
  const visibility = [component.visibility, reading.visibility];
  if (visibility.includes('hidden')) return '';
  const presentation = presentComponent(component, reading);
  const label = selectedText(presentation.label, options);
  const escape = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  if (visibility.includes('count_only')) {
    const table = aggregateTable(reading, options);
    const cells = table?.rows.map(row => `<tr>${table.columns.map((column, index) => `<td>${escape(row[index])}</td>`).join('')}</tr>`).join('') ?? '';
    return `<section data-view="count_only"><h2>${escape(label)}</h2><p data-unknown="${!table}"></p>${table ? `<table><thead><tr>${table.columns.map(column => `<th>${escape(column)}</th>`).join('')}</tr></thead><tbody>${cells}</tbody></table><p>${escape(table.coverage)}</p>` : ''}</section>`;
  }
  const body = typeof presentation.content === 'string' ? presentation.content : JSON.stringify(presentation.content, null, 2);
  const state = displayState(component.state, selectedText(component.stateLabel, options) ?? undefined);
  const stateAttribute = typeof state.state !== 'string' ? 'data-unknown="true"' : `data-state="${escape(state.state)}"`;
  return `<section data-view="${presentation.view}" data-fallback="${presentation.fallback}"><h2>${escape(label)}</h2><p ${stateAttribute}>${state.label === undefined ? '' : escape(state.label)}</p><pre>${escape(body)}</pre></section>`;
}

export function compatibleExtension(version, current = '0.0.4') {
  const parse = value => typeof value === 'string' && /^(\d+)\.(\d+)\.(\d+)$/.test(value) ? value.split('.').map(Number) : undefined;
  const offered = parse(version), supported = parse(current);
  return Boolean(offered && supported && offered[0] === supported[0] && offered[1] <= supported[1] && offered[1] >= Math.max(0, supported[1] - 1));
}

export function resolveSavedComponent(components, scopeRef, id) {
  const component = components.find(value => value.scope.ref === scopeRef && (value.id === id || value.aliases?.includes(id)));
  return component ? {status: 'present', component} : {status: 'missing'};
}

export function displayState(state, stateLabel) {
  return {state, label: stateLabel};
}

// Copy service fields only. Missing values remain absent; no flow, feed or inbox
// vocabulary is owned by this consumer. The fallback is structured identifiers.
export function presentService(reply, {description = reply, language, service = description.service} = {}) {
  const code = reply.code ?? reply.error?.type;
  const key = reply.reason?.code ? `${code}/${reply.reason.code}` : code;
  const selected = readPersonText(description, ['codes', key], language);
  const nativeText = typeof reply.message === 'string' ? reply.message
    : typeof reply.error === 'string' ? reply.error : reply.error?.message;
  const message = selected ?? (typeof nativeText === 'string' ? nativeText : {code, service});
  const fields = ['inbox', 'flowLabel', 'feedKind', 'emptyText', 'state', 'stateLabel'];
  return {message, ...Object.fromEntries(fields.filter(key => Object.hasOwn(reply, key)).map(key => [key, reply[key]]))};
}

// This function generates nothing and performs no I/O. Only explicit caller
// choices may replace an operation id or add the addAgain field.
export function chooseOperation(request, choice) {
  if (choice && Object.hasOwn(choice, 'operationId') && (typeof choice.operationId !== 'string' || !choice.operationId || !choice.operationId.isWellFormed())) throw new TypeError('Invalid caller operation id');
  if (choice && Object.hasOwn(choice, 'addAgain') && typeof choice.addAgain !== 'boolean') throw new TypeError('Invalid caller addAgain choice');
  const selected = choice ? Object.fromEntries(['operationId', 'addAgain']
    .filter(key => Object.hasOwn(choice, key)).map(key => [key, choice[key]])) : {};
  return structuredClone({...request, ...selected});
}

export const diagnosticPolicy = description => ({testMode: description.dataClass === 'fabricated', imageHistory: description.dataClass === 'fabricated', freeTextDiagnostics: description.dataClass === 'fabricated'});
