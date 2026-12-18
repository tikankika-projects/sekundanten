import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { firstSentenceView } from './person-view.js';
import { fixedReadForm, form } from './input-labels.js';

const binding = { scopeRef: 'scope:workspace', componentId: 'service-course' };
export const serviceCourseLabel = { sv: 'Om Sekundanten', en: 'About Sekundanten' };
export const serviceCourseFault = {
  sv: 'Kursen om Sekundanten kunde inte läsas. Be den som sköter lådan att kontrollera kursfilen.',
  en: 'The course about Sekundanten could not be read. Ask whoever manages the box to check the course file.',
};
const missingLesson = {
  sv: 'Den begärda delen av kursen om Sekundanten finns inte.',
  en: 'The requested section of the course about Sekundanten was not found.',
};
export const serviceCourseCodes = { SERVICE_COURSE_UNAVAILABLE: serviceCourseFault, SERVICE_COURSE_NOT_FOUND: missingLesson };
const labels = {
  '/scopeRef': { sv: 'Studiemappens referens', en: 'Study folder reference' },
  '/componentId': { sv: 'Kursens referens', en: 'Course reference' },
  '/itemRef': { sv: 'Kursavsnitt', en: 'Course section' },
};
const readInput = z.strictObject({ scopeRef: z.string(), componentId: z.string(), itemRef: z.string().optional() });
const input = readInput.meta({ ...form(readInput, labels), $schema: 'https://json-schema.org/draft/2020-12/schema' });
const revision = (content: string) => createHash('sha256').update(content).digest('hex');

/** Load the person's editable text once at start; later reads share that observation. */
function lessons(path: string | URL) {
  if (!lstatSync(path).isFile()) throw new Error('Course file not regular');
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const limit = 128 * 1024;
  let text: string;
  try {
    if (!fstatSync(file).isFile()) throw new Error('Course file not regular');
    const bytes = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(file, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length > limit) throw new Error('Course file too large');
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
  } finally { closeSync(file); }
  const headings = [...text.matchAll(/^## ([^\r\n]+)\r?$/gm)];
  if (!headings.length || headings.length > 32 || !/^# [^\r\n]+\r?\n(?:\r?\n)*$/.test(text.slice(0, headings[0]!.index)))
    throw new Error('Course headings missing');
  return headings.map((heading, index) => {
    const content = text.slice(heading.index, headings[index + 1]?.index ?? text.length);
    const body = content.slice(heading[0].length).replace(/^\r?\n\r?\n/, '');
    if (!heading[1]!.trim() || !body.trim() || !/^\r?\n\r?\n/.test(content.slice(heading[0].length)))
      throw new Error('Course section empty');
    return { ref: `lesson:${index + 1}`, title: heading[1]!, body, content };
  });
}

/** Only the box shell calls this; it adds no learner-workspace file or editing action. */
export function registerServiceCourse(server: McpServer,
  path: string | URL = new URL('../assets/service-course/about-sekundanten.md', import.meta.url),
  envelope?: () => Promise<{ instance: string; workspace: { ref: string } | null }>) {
  let sections: ReturnType<typeof lessons> | undefined;
  try { sections = lessons(path); } catch { /* A damaged optional course must not prevent service start. */ }
  const action = (itemRef?: string) => {
    const args = { ...binding, ...(itemRef ? { itemRef } : {}) };
    return { name: itemRef ? 'read-service-course-lesson' : 'read-service-course', kind: 'read',
      label: itemRef ? { sv: 'Läs avsnittet', en: 'Read section' } : serviceCourseLabel,
      tool: 'service_course_read_sek', ...fixedReadForm(input, args, labels), args };
  };
  const content = { entries: (sections ?? []).map(section => ({ ref: section.ref, label: section.title, actions: [action(section.ref)] })) };
  const listRevision = revision(JSON.stringify(content));
  const fault = (unavailable: boolean) => ({ ok: false, ...binding, effect: 'none', actions: [],
    code: unavailable ? 'SERVICE_COURSE_UNAVAILABLE' : 'SERVICE_COURSE_NOT_FOUND',
    message: unavailable ? serviceCourseFault : missingLesson, personView: firstSentenceView('/message') });
  server.registerTool('service_course_read_sek', {
    description: 'Read the sections of the course about Sekundanten, or one section by its supplied reference. Changes no content.',
    inputSchema: input,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async request => {
    const section = sections?.find(section => section.ref === request.itemRef);
    const body = request.scopeRef !== binding.scopeRef || request.componentId !== binding.componentId ? fault(false)
      : !sections ? fault(true)
      : request.itemRef === undefined ? { ok: true, ...binding, format: 'json', content, revision: listRevision,
        presentationHint: { view: 'list' }, actions: [] }
      : !section ? fault(false)
      : { ok: true, ...binding, itemRef: section.ref, format: 'markdown', title: section.title,
        content: section.content, body: section.body, revision: revision(section.content), actions: [],
        personView: { textFields: [], initialView: 'document', document: {
          field: '/content', format: 'markdown', view: 'rendered', titleField: '/title', bodyField: '/body',
        } } };
    const reply = { ...await envelope?.(), ...body };
    return { ...(reply.ok ? {} : { isError: true }), structuredContent: reply,
      content: [{ type: 'text', text: JSON.stringify(reply) }] };
  });
  return { id: binding.componentId, kind: 'lessons', label: serviceCourseLabel,
    scope: { ref: binding.scopeRef, kind: 'workspace' }, presentation: ['list'], operations: [],
    state: sections ? 'available' : 'unavailable',
    stateLabel: sections ? { sv: 'Kursen är tillgänglig', en: 'The course is available' } : serviceCourseFault,
    actions: [action()] };
}
