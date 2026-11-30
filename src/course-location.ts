import { z } from 'zod';
import { OwnWorkError } from './own-work-document.js';
import { osMetadata } from './os-metadata.js';
import { validStoredSegment } from './platform.js';
import { courseDestinationRefused, courseFolderNameInvalid } from './person-texts.js';
import { temporaryName } from './publication-temporary.js';
import { validCourseName } from './course-name.js';

export interface CourseLocation { course?: string | undefined; folder?: string | undefined }
export const courseLocationFields = {
  course: z.string().max(4096).optional().describe('The existing course name or folder relative to the workspace, for example Biologi 1 or kurser/Biologi 1. Omit course and folder to use Eget material.'),
  folder: z.string().max(4096).optional().describe('An existing folder relative to the course, for example saved/intentions. Omit or use an empty string for the course itself.'),
};
export const coursePath = (path: string) => path === path.normalize('NFC') && path.startsWith('kurser/') &&
  path.split('/').length === 2 && validCourseName(path.slice('kurser/'.length));
export const courseSegments = (path: string) => path === path.normalize('NFC') && path.length > 0 &&
  path.split('/').every(part => validStoredSegment(part) && !osMetadata(part) && !temporaryName(part) && !/^[._~]/.test(part) &&
    !/[\\:\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(part));
export const courseFolderPath = (path: string) => path === '' || courseSegments(path) && path.split('/').length <= 8;

export function refuseCourseFolderName(): never {
  const personTexts = courseFolderNameInvalid;
  throw Object.assign(new OwnWorkError('COURSE_FOLDER_NAME_INVALID'), { message: personTexts.sv, personTexts });
}

export function refuseCourse(): never {
  const personTexts = courseDestinationRefused;
  throw Object.assign(new OwnWorkError('COURSE_DESTINATION_REFUSED'), { message: personTexts.sv, personTexts });
}
