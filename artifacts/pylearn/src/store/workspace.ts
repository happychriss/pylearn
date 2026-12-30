import { create } from 'zustand';
import { ProjectFile } from '@workspace/api-client-react';

interface WorkspaceState {
  activeFileId: number | null;
  openFiles: ProjectFile[];
  /**
   * The newest text of every file that was opened in the editor, including what others type
   * right now. Always prefer it over the file list: `liveText[file.id] ?? file.content`.
   * Only lib/shared-files.ts writes it.
   */
  liveText: Record<number, string>;
  /** Files with changes that are not in the database yet. */
  unsaved: Record<number, boolean>;
  isAiChatOpen: boolean;

  setActiveFile: (id: number | null) => void;
  setOpenFiles: (files: ProjectFile[]) => void;
  setLiveFile: (id: number, text: string, unsaved: boolean) => void;
  removeLiveFile: (id: number) => void;
  clearLiveFiles: () => void;
  toggleAiChat: () => void;
}

export const useWorkspaceStore = create<WorkspaceState>((set) => ({
  activeFileId: null,
  openFiles: [],
  liveText: {},
  unsaved: {},
  isAiChatOpen: true,

  setActiveFile: (id) => set({ activeFileId: id }),
  setOpenFiles: (files) => set({ openFiles: files }),
  setLiveFile: (id, text, unsaved) =>
    set((state) => (state.liveText[id] === text && state.unsaved[id] === unsaved
      ? state
      : { liveText: { ...state.liveText, [id]: text }, unsaved: { ...state.unsaved, [id]: unsaved } })),
  removeLiveFile: (id) =>
    set((state) => {
      const { [id]: _text, ...liveText } = state.liveText;
      const { [id]: _unsaved, ...unsaved } = state.unsaved;
      return { liveText, unsaved };
    }),
  clearLiveFiles: () => set({ liveText: {}, unsaved: {} }),
  toggleAiChat: () => set((state) => ({ isAiChatOpen: !state.isAiChatOpen })),
}));
