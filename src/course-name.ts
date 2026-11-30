import { osMetadata } from './os-metadata.js';
import { validStoredSegment } from './platform.js';

/** The course name admitted by both initialisation and later course operations. */
export const validCourseName = (name: string) => !osMetadata(name) && validStoredSegment(name) && name.length > 0 &&
  [...name].length <= 64 && name === name.trim() && !/[\/\\:\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(name) && !/^[._~]/.test(name);
