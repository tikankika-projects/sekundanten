import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { loadCourseLayout } from './course-layout.js';

const courseKindsSchema = z.strictObject({
  kinds: z.array(z.strictObject({
    id: z.string().regex(/^[a-z][a-z-]*$/),
    name: z.string().min(1).max(80),
    description: z.string().min(1).max(200).regex(/^[^\r\n\u2028\u2029]*$/),
    folder: z.string(),
    earlierFolder: z.string().optional(),
  })),
});
export type CourseKinds = z.infer<typeof courseKindsSchema>;

export async function loadCourseKinds(packageRoot: string): Promise<CourseKinds> {
  const layout = await loadCourseLayout(packageRoot);
  const folders = new Set(layout.folders.filter(folder => folder !== '_system' && !folder.startsWith('_system/')));
  const earlierFolders = new Set(layout.earlier.find(earlier => earlier.layout === '1')?.folders);
  return courseKindsSchema.superRefine(({ kinds }, context) => {
    const ids = new Set<string>(), usedFolders = new Set<string>(), usedEarlierFolders = new Set<string>();
    for (const [index, kind] of kinds.entries()) {
      const invalid = (field: string) => context.addIssue({ code: 'custom', path: ['kinds', index, field], message: 'Invalid course kind declaration.' });
      if (ids.has(kind.id)) invalid('id');
      if (!folders.has(kind.folder) || usedFolders.has(kind.folder)) invalid('folder');
      if (kind.earlierFolder !== undefined) {
        if (!earlierFolders.has(kind.earlierFolder) || usedEarlierFolders.has(kind.earlierFolder)) invalid('earlierFolder');
        usedEarlierFolders.add(kind.earlierFolder);
      }
      ids.add(kind.id); usedFolders.add(kind.folder);
    }
  }).parse(JSON.parse(await readFile(join(packageRoot, 'course-kinds.json'), 'utf8')));
}
