/** Decides how the teacher's workspace follows the library. Pure, so it can be tested without a database. */

export interface LibraryItem { filename: string; content: string; teacherOnly: boolean }
export interface WorkspaceFile { id: number; filename: string; content: string }
export interface LibraryCopy { fileId: number; filename: string; sourceContent: string }

export interface LibrarySyncPlan {
  /** Library items the workspace does not have yet. */
  create: LibraryItem[];
  /** Untouched copies whose library text changed. */
  update: { fileId: number; content: string }[];
  /** Untouched copies whose library item is gone. */
  remove: number[];
  /** Files that already have exactly the library text: remember them as copies. */
  track: LibraryCopy[];
  /** Copies that became the teacher's own file (renamed, or edited and no longer in the library). */
  untrack: number[];
}

/** File name a prompt gets in a workspace. Slashes in the title would turn into odd paths. */
export function promptFilename(title: string): string {
  return `${title.replace(/[\\/]/g, "-")}.prompt`;
}

/** Keeps the first item per file name, because a workspace holds each name once. */
export function uniqueByFilename(items: LibraryItem[]): LibraryItem[] {
  const seen = new Set<string>();
  return items.filter(({ filename }) => !seen.has(filename) && !!seen.add(filename));
}

export function planLibrarySync(library: LibraryItem[], files: WorkspaceFile[], copies: LibraryCopy[]): LibrarySyncPlan {
  const plan: LibrarySyncPlan = { create: [], update: [], remove: [], track: [], untrack: [] };
  const libraryByName = new Map(library.map((item) => [item.filename, item]));
  const copyByFile = new Map(copies.map((copy) => [copy.fileId, copy]));
  const usedNames = new Set(files.map((file) => file.filename));

  for (const file of files) {
    const item = libraryByName.get(file.filename);
    const copy = copyByFile.get(file.id);
    const renamed = copy !== undefined && copy.filename !== file.filename;
    const untouched = copy !== undefined && !renamed && copy.sourceContent === file.content;

    if (item && item.content === file.content) {
      if (!untouched) plan.track.push({ fileId: file.id, filename: file.filename, sourceContent: file.content });
    } else if (item && untouched) {
      plan.update.push({ fileId: file.id, content: item.content });
    } else if (!item && untouched) {
      plan.remove.push(file.id);
    } else if (renamed || (copy && !item)) {
      plan.untrack.push(file.id);
    }
  }

  plan.create = library.filter((item) => !usedNames.has(item.filename));
  return plan;
}
