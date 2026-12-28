import type { LibraryFile, ProjectFile } from '@workspace/api-client-react';

// Demonstration files of the teacher carry this prefix in their name.
export const SHOW_PREFIX = /^(zeigen|show)_/i;

export type TeacherFileSection = 'own' | 'show' | 'library';

/** Splits the teacher's files into own files, files to show, and library files. Empty sections are left out. */
export function teacherFileSections(files: ProjectFile[], library: LibraryFile[]) {
  const libraryNames = new Set(library.map(item => item.filename));
  const sectionOf = (file: ProjectFile): TeacherFileSection =>
    libraryNames.has(file.filename) ? 'library' : SHOW_PREFIX.test(file.filename) ? 'show' : 'own';
  return (['own', 'show', 'library'] as const)
    .map(section => ({ section, files: files.filter(file => sectionOf(file) === section) }))
    .filter(({ files }) => files.length > 0);
}
