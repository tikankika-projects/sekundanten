import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

const courseLayoutSchema = z.strictObject({
  layout: z.literal('2'),
  folders: z.array(z.string()),
  reserved: z.array(z.string()),
  earlier: z.array(z.strictObject({ layout: z.literal('1'), folders: z.array(z.string()), reserved: z.array(z.string()) })),
  copies: z.array(z.strictObject({ template: z.string(), path: z.string(), optional: z.boolean().optional() })),
  record: z.string(),
});
export type CourseLayout = z.infer<typeof courseLayoutSchema>;

export async function loadCourseLayout(packageRoot: string): Promise<CourseLayout> {
  return courseLayoutSchema.parse(JSON.parse(await readFile(join(packageRoot, 'course-layout.json'), 'utf8')));
}
