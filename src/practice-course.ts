import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { regularBytes } from './library.js';
import { CourseInit } from './init-course.js';
import type { InitConfig, InitReply } from './init-workspace.js';
import { personLanguage } from './person-texts.js';

const personTexts = z.object({ sv: z.string(), en: z.string() });
export const practiceCourseSchema = z.object({
  state: z.enum(['added', 'existing', 'unavailable']), label: personTexts.optional(), personTexts: personTexts.optional(),
});
const practiceCourseAdded = {
  sv: 'En övningskurs med påhittat innehåll har lagts till. Du kan ta bort den genom att radera dess mapp i din filhanterare.',
  en: 'A practice course with made-up content has been added. You can remove it by deleting its folder in your file manager.',
};
const practiceCourseUnavailable = {
  sv: 'Studiemappen är klar, men övningskursen kunde inte läggas till.',
  en: 'Your study folder is ready, but the practice course could not be added.',
};
export const practiceCourseBox = {
  sv: 'Övningskursen kan bara läsas här.', en: 'The practice course can only be read here.',
};
const course = z.strictObject({ name: z.string(), files: z.array(z.string().regex(/^(?:notes|texts|saved|anteckningar|texter|sparat)\/[^/]+\.md$/)).length(4) });
const manifestSchema = z.strictObject({ label: personTexts, courses: z.strictObject({ sv: course, en: course }) });

/** The box describes the optional course only while a completed, approved course is present. */
export async function hasPracticeCourse(root: string, workspaceRef: string | undefined): Promise<boolean> {
  if (!workspaceRef) return false;
  try {
    const manifest = manifestSchema.parse(JSON.parse(await readFile(new URL('../assets/practice-course/manifest.json', import.meta.url), 'utf8')));
    const courses = join(root, 'kurser');
    if (!(await lstat(courses)).isDirectory()) return false;
    for (const { name } of Object.values(manifest.courses)) {
      try {
        const folder = join(courses, name);
        if (!(await lstat(folder)).isDirectory()) continue;
        const record = JSON.parse((await regularBytes(join(folder, '_system/kurs.json'))).toString('utf8'));
        if (record?.format === 'sek-course-1' && record.name === name && record.workspace === workspaceRef) return true;
      } catch { /* Failed additions can leave an unfinished folder; check the other approved name too. */ }
    }
  } catch { /* An unavailable optional folder supplies no presence claim. */ }
  return false;
}

/** Only the invocation which first completed the study folder attempts this optional addition. No retained marker or retry. */
export async function addPracticeCourse(packageRoot: string, config: InitConfig, reply: InitReply): Promise<z.infer<typeof practiceCourseSchema> | undefined> {
  const root = reply.workspace.path ?? (config.mode === 'box' ? config.boxRoot : undefined);
  if (!reply.ok || reply.alreadyInitialised || reply.legacy || !root || !reply.workspace.ref) return undefined;
  try {
    const base = join(packageRoot, 'assets/practice-course');
    const manifest = manifestSchema.parse(JSON.parse(await readFile(join(base, 'manifest.json'), 'utf8')));
    const language = personLanguage(config.personLanguage), selected = manifest.courses[language];
    const files = await Promise.all(selected.files.map(async path => ({ path, bytes: await readFile(join(base, language, path)) })));
    const courses = await CourseInit.configure(packageRoot, config);
    const made = await courses.createForSetup(root, reply.workspace.ref, selected.name, { label: manifest.label, files });
    if (made.course?.state === 'existing' || made.code === 'COURSE_FOLDER_TAKEN') return { state: 'existing', label: manifest.label };
    if (!made.ok || made.course?.state !== 'created') throw new Error('Practice course unavailable');
    reply.created.push(...made.created);
    return { state: 'added', label: manifest.label, personTexts: practiceCourseAdded };
  } catch {
    return { state: 'unavailable', personTexts: practiceCourseUnavailable };
  }
}
