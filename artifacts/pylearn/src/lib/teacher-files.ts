import type { LibraryFile, ProjectFile } from '@workspace/api-client-react';

// Demonstration files that are not in the library are recognised by this prefix.
export const SHOW_PREFIX = /^(zeigen|show)_/i;

export type TeacherFileSection = 'own' | 'show' | 'library';

/** Splits the teacher's files into own files, files to show, and assignable library files. Empty sections are left out. */
export function teacherFileSections(files: ProjectFile[], library: LibraryFile[]) {
  const libraryByName = new Map(library.map(item => [item.filename, item]));
  const sectionOf = (file: ProjectFile): TeacherFileSection => {
    const item = libraryByName.get(file.filename);
    if (item) return item.teacherOnly ? 'show' : 'library';
    return SHOW_PREFIX.test(file.filename) ? 'show' : 'own';
  };
  return (['own', 'show', 'library'] as const)
    .map(section => ({ section, files: files.filter(file => sectionOf(file) === section) }))
    .filter(({ files }) => files.length > 0);
}
