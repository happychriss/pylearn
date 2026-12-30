import React from 'react';
import Editor, { type Monaco, type OnMount } from '@monaco-editor/react';
import '@/lib/monaco-setup';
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
  readOnly?: boolean;
  onContentChange?: (content: string) => void;
  onEditorMount?: (editor: MonacoEditor.IStandaloneCodeEditor) => void;
}

export function EditorPanel({ readOnly = false, onContentChange, onEditorMount }: EditorPanelProps) {
  const { activeFileId, openFiles, unsavedChanges, updateUnsavedContent } = useWorkspaceStore();

  const activeFile = openFiles.find(f => f.id === activeFileId);
  const content = activeFileId !== null ? (unsavedChanges[activeFileId] ?? activeFile?.content ?? '') : '';

  if (!activeFileId) {
    return (
      <div className="h-full flex items-center justify-center bg-background text-muted-foreground">
        {t('ui.pick_file')}
      </div>
    );
  }

  const handleMount: OnMount = (editorInstance, monaco) => {
    autoFitFont(editorInstance, monaco);
    onEditorMount?.(editorInstance);
  };

  return (
    <div className="h-full w-full overflow-hidden bg-white">
      <Editor
        height="100%"
        language="python"
        theme="vs"
        // path gives each file its own Monaco model and its own isolated undo stack.
        // Switching files no longer bleeds undo history across files.
        path={`file-${activeFileId}`}
        value={content}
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
        }}
        onMount={handleMount}
        onChange={(value) => {
          if (!readOnly && value !== undefined) {
            updateUnsavedContent(activeFileId, value);
            onContentChange?.(value);
          }
        }}
      />
    </div>
  );
}
