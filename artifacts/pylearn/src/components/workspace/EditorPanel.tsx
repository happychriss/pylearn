import React, { useEffect, useState } from 'react';
import Editor, { type Monaco } from '@monaco-editor/react';
import { KeyCode, KeyMod } from 'monaco-editor/esm/vs/editor/edcore.main.js';
import '@/lib/monaco-setup';
import type { SharedFiles } from '@/lib/shared-files';
import { useWorkspaceStore } from '@/store/workspace';
import { t } from '@/lib/i18n';
import { fitFontSize } from '@/lib/fit-font';
import type { editor as MonacoEditor } from 'monaco-editor';

const FONT_SIZE = 14;

/** Keeps the font just small enough that the program's lines fit the panel (small laptop screens). */
function autoFitFont(editor: MonacoEditor.IStandaloneCodeEditor, monaco: Monaco) {
  const { EditorOption } = monaco.editor;
  let typingTimer: ReturnType<typeof setTimeout> | undefined;

  const fit = (shrinkOnly = false) => {
    const model = editor.getModel();
    if (!model) return;
    const { fontSize, typicalHalfwidthCharacterWidth } = editor.getOption(EditorOption.fontInfo);
    const { contentWidth, verticalScrollbarWidth } = editor.getOption(EditorOption.layoutInfo);
    const lengths = Array.from({ length: model.getLineCount() }, (_, i) => model.getLineLength(i + 1));
    // The spare pixels leave room for the cursor behind the last character.
    const size = fitFontSize(lengths, contentWidth - verticalScrollbarWidth - 4, typicalHalfwidthCharacterWidth / fontSize, FONT_SIZE);
    if (shrinkOnly ? size < fontSize : size !== fontSize) editor.updateOptions({ fontSize: size });
  };

  let layoutWidth = editor.getLayoutInfo().width;
  const listeners = [
    editor.onDidChangeModel(() => fit()),
    editor.onDidLayoutChange(({ width }) => {
      // The layout also changes with the font size itself; only a new panel width matters.
      if (width === layoutWidth) return;
      layoutWidth = width;
      fit();
    }),
    // While typing, wait for a pause and never grow, so the text does not jump around.
    editor.onDidChangeModelContent(() => {
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => fit(true), 400);
    }),
  ];
  let disposed = false;
  editor.onDidDispose(() => {
    disposed = true;
    clearTimeout(typingTimer);
    listeners.forEach(l => l.dispose());
  });
  fit();
  // The web font can arrive after the editor has measured the fallback font.
  document.fonts?.ready.then(() => {
    if (disposed) return;
    monaco.editor.remeasureFonts();
    fit();
  });
}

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
          // Narrow margins: on a small laptop every column counts.
          lineNumbersMinChars: 3,
          lineDecorationsWidth: 8,
          glyphMargin: false,
          folding: false,
          overviewRulerLanes: 0,
          scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8 },
          // Lines too long even for the smallest font continue below, clearly indented,
          // instead of disappearing behind the edge.
          wordWrap: 'on',
          wrappingIndent: 'deepIndent',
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
        onMount={(instance, monaco) => {
          autoFitFont(instance, monaco);
          instance.getModel()?.dispose(); // the empty model @monaco-editor/react starts with
          instance.onDidDispose(() => setEditor((current) => (current === instance ? null : current)));
          setEditor(instance);
        }}
      />
    </div>
  );
}
