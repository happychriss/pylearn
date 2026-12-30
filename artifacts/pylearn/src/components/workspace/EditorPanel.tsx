import React, { useEffect, useState } from 'react';
import Editor from '@monaco-editor/react';
import { KeyCode, KeyMod } from 'monaco-editor/esm/vs/editor/edcore.main.js';
import '@/lib/monaco-setup';
import type { SharedFiles } from '@/lib/shared-files';
import { useWorkspaceStore } from '@/store/workspace';
import { t } from '@/lib/i18n';
import type { editor as MonacoEditor } from 'monaco-editor';

interface EditorPanelProps {
  shared: SharedFiles | null;
  readOnly?: boolean;
}

/** Undo or redo the own typing in the file on the screen, never somebody else's. */
export function undoInActiveFile(shared: SharedFiles | null, what: 'undo' | 'redo'): void {
  const id = useWorkspaceStore.getState().activeFileId;
  if (id !== null) shared?.get(id)?.session[what]();
}

export function EditorPanel({ shared, readOnly = false }: EditorPanelProps) {
  const activeFileId = useWorkspaceStore((s) => s.activeFileId);
  const activeFile = useWorkspaceStore((s) => s.openFiles.find(f => f.id === s.activeFileId));
  const [editor, setEditor] = useState<MonacoEditor.IStandaloneCodeEditor | null>(null);

  // Put the shared text of the active file into the editor. Its Monaco model belongs to
  // that file alone, so typing can never end up in another file, however fast the clicks are.
  const fileId = activeFile?.id;
  useEffect(() => {
    if (!editor || !shared) return;
    if (fileId === undefined) {
      editor.setModel(null);
      return;
    }
    const file = shared.open(fileId, activeFile!.content);
    file.attach(editor);
    return () => file.detach();
    // The content is only the starting text; from then on the shared file has the newest one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, shared, fileId]);

  // Monaco's own undo would also take back what the other person typed.
  useEffect(() => {
    if (!editor) return;
    const own = (id: string, keybindings: number[], what: 'undo' | 'redo') => editor.addAction({
      id, label: id, keybindings, keybindingContext: 'editorTextFocus && !editorReadonly',
      run: () => undoInActiveFile(shared, what),
    });
    const actions = [
      own('pylearn.undo', [KeyMod.CtrlCmd | KeyCode.KeyZ], 'undo'),
      own('pylearn.redo', [KeyMod.CtrlCmd | KeyCode.KeyY, KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyZ], 'redo'),
    ];
    return () => actions.forEach((a) => a.dispose());
  }, [editor, shared]);

  if (!activeFileId) {
    return (
      <div className="h-full flex items-center justify-center bg-background text-muted-foreground">
        {t('ui.pick_file')}
      </div>
    );
  }

  return (
    <div className="h-full w-full overflow-hidden bg-white">
      <Editor
        height="100%"
        language="python"
        theme="vs"
        // No `value` or `path`: SharedFile owns the text and the model.
        keepCurrentModel
        options={{
          minimap: { enabled: false },
          fontSize: 14,
          fontFamily: 'Fira Code',
          padding: { top: 16, bottom: 8 },
          readOnly,
          roundedSelection: true,
          scrollBeyondLastLine: false,
          smoothScrolling: true,
          cursorBlinking: "smooth",
          cursorSmoothCaretAnimation: "on",
          formatOnPaste: true,
          // The "paste as" feature works in the background and drops the paste if the text
          // changes meanwhile, which happens all the time when someone else is typing.
          pasteAs: { enabled: false },
        }}
        onMount={(instance) => {
          instance.getModel()?.dispose(); // the empty model @monaco-editor/react starts with
          instance.onDidDispose(() => setEditor((current) => (current === instance ? null : current)));
          setEditor(instance);
        }}
      />
    </div>
  );
}
