/**
 * Every file that is open in the editor, shared live with everyone else who has it open.
 * A SharedFile ties three things together: the DocSession (network and merging, see
 * lib/collab), a Monaco model (what is on the screen) and the workspace store (what the
 * rest of the page reads).
 */
import * as monaco from 'monaco-editor/esm/vs/editor/edcore.main.js';
import type { editor as MonacoEditor, IRange } from 'monaco-editor';
import { DocSession, MAX_SHARED_CHARS, textEdits, type ClientDocMessage, type Draft, type ServerDocMessage, type TextEdit } from '@workspace/collab';
import { useWorkspaceStore } from '@/store/workspace';
import { getSessionType } from '@/lib/session-type';
import '@/lib/monaco-setup';

type Send = (msg: ClientDocMessage) => boolean;

// ── Drafts: typing the server has not confirmed, in case the page is closed now ─────────

const DRAFT_PREFIX = 'pylearn-draft:';
const DRAFT_MAX_AGE_MS = 24 * 60 * 60_000;
// Teacher and student can be signed in side by side in the same browser.
const draftPrefix = () => `${DRAFT_PREFIX}${getSessionType()}:`;

function readDraft(key: string): Draft | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const { at, ...draft } = JSON.parse(raw) as Draft & { at: number };
    return Date.now() - at < DRAFT_MAX_AGE_MS && typeof draft.text === 'string' ? draft : null;
  } catch { return null; }
}

function writeDraft(key: string, draft: Draft | null): void {
  try {
    if (draft) localStorage.setItem(key, JSON.stringify({ ...draft, at: Date.now() }));
    else localStorage.removeItem(key);
  } catch { /* storage full or blocked: only the reload-while-offline case suffers */ }
}

/** On logout: nothing of this student stays on a shared laptop. */
export function forgetDrafts(): void {
  try {
    const mine = draftPrefix();
    Object.keys(localStorage).filter((k) => k.startsWith(mine)).forEach((k) => localStorage.removeItem(k));
    localStorage.removeItem('pylearn-unsaved'); // from before files were shared live
  } catch { /* storage blocked */ }
}

// ── One file ─────────────────────────────────────────────────────────────────

class SharedFile {
  readonly model: MonacoEditor.ITextModel;
  readonly session: DocSession;
  private editor: MonacoEditor.IStandaloneCodeEditor | null = null;
  private viewState: MonacoEditor.ICodeEditorViewState | null = null;
  private applying = false;
  private hasDraft = false;
  private cursor: { anchor: () => number; head: () => number }[] = [];

  constructor(readonly fileId: number, content: string, private readonly draftKey: string, send: Send, onGone: () => void) {
    const draft = readDraft(draftKey);
    this.hasDraft = !!draft;
    this.session = new DocSession({
      fileId, draft, send, onGone,
      content: content.replace(/\r\n?/g, '\n'),
      beforeEdits: () => this.rememberCursor(),
      onEdits: (edits) => this.show(edits),
      onChange: () => this.publish(),
    });
    this.model = monaco.editor.createModel(this.session.text, 'python') as unknown as MonacoEditor.ITextModel;
    // On Windows a new model would use CRLF, and every position after line 1 would be off.
    this.model.setEOL(monaco.editor.EndOfLineSequence.LF);
    this.model.onDidChangeContent((e) => {
      if (this.applying) return;
      if (this.model.getValueLength() > MAX_SHARED_CHARS) {
        this.replaceModelText(this.session.text); // refuse a gigantic paste
        return;
      }
      this.session.edit(e.changes.map((c) => ({ from: c.rangeOffset, to: c.rangeOffset + c.rangeLength, insert: c.text })));
      // Must never happen, but if it does, the screen wins and nobody loses text.
      const shown = this.model.getValue();
      if (shown !== this.session.text) this.session.setText(shown);
    });
    this.publish();
  }

  // Someone else's edits, or undo: show them without moving the own cursor away.
  private show(edits: TextEdit[]): void {
    this.applying = true;
    try {
      this.model.applyEdits(edits.map((e) => ({ range: this.range(e.from, e.to), text: e.insert })));
    } finally { this.applying = false; }
    const text = this.session.text;
    if (this.model.getValue() !== text) this.replaceModelText(text);
    const selections = this.takeCursor().map(({ anchor, head }) => {
      const a = this.model.getPositionAt(anchor);
      const h = this.model.getPositionAt(head);
      return new monaco.Selection(a.lineNumber, a.column, h.lineNumber, h.column);
    });
    if (selections.length) this.editor?.setSelections(selections);
  }

  private replaceModelText(text: string): void {
    this.applying = true;
    try {
      this.model.applyEdits(textEdits(this.model.getValue(), text).map((e) => ({ range: this.range(e.from, e.to), text: e.insert })));
    } finally { this.applying = false; }
  }

  private range(from: number, to: number): IRange {
    return monaco.Range.fromPositions(this.model.getPositionAt(from), this.model.getPositionAt(to));
  }

  private rememberCursor(): void {
    this.takeCursor(); // the last ones, if no edit followed
    const { session, model } = this;
    this.cursor = (this.editor?.getSelections() ?? []).map((s) => ({
      anchor: session.mark(model.getOffsetAt({ lineNumber: s.selectionStartLineNumber, column: s.selectionStartColumn })),
      head: session.mark(model.getOffsetAt({ lineNumber: s.positionLineNumber, column: s.positionColumn })),
    }));
  }

  private takeCursor(): { anchor: number; head: number }[] {
    const places = this.cursor.map((c) => ({ anchor: c.anchor(), head: c.head() }));
    this.cursor = [];
    return places;
  }

  attach(editor: MonacoEditor.IStandaloneCodeEditor): void {
    this.editor = editor;
    editor.setModel(this.model);
    if (this.viewState) editor.restoreViewState(this.viewState);
  }

  detach(): void {
    this.takeCursor();
    this.viewState = this.editor?.saveViewState() ?? null;
    this.editor = null;
  }

  private publish(): void {
    // The constructor of DocSession may call back before it is assigned.
    if (!this.session) return;
    useWorkspaceStore.getState().setLiveFile(this.fileId, this.session.text, !this.session.isSaved);
  }

  storeDraft(): void {
    const { draft } = this.session;
    if (!draft && !this.hasDraft) return;
    this.hasDraft = !!draft;
    writeDraft(this.draftKey, draft);
  }

  /** The file was deleted: its draft is of no use. */
  forget(): void { writeDraft(this.draftKey, null); }

  dispose(): void {
    this.session.close();
    this.editor = null;
    this.model.dispose();
  }
}

// ── All files of the workspace on the screen ─────────────────────────────────

export class SharedFiles {
  private files = new Map<number, SharedFile>();
  // Fixed now: while this page is being left, the session type is already the next one's.
  private readonly draftPrefix = draftPrefix();
  private readonly draftTimer = setInterval(() => this.storeDrafts(), 500);

  constructor(private readonly send: Send) {
    window.addEventListener('pagehide', this.leave);
    document.addEventListener('visibilitychange', this.leave);
  }

  /** Get the file ready for the editor. `content` is what the file list has; the live text follows at once. */
  open(fileId: number, content: string): SharedFile {
    let file = this.files.get(fileId);
    if (!file) {
      file = new SharedFile(fileId, content, `${this.draftPrefix}${fileId}`, this.send, () => this.close(fileId));
      this.files.set(fileId, file);
      file.session.open();
    }
    return file;
  }

  get(fileId: number): SharedFile | undefined { return this.files.get(fileId); }

  close(fileId: number): void {
    const file = this.files.get(fileId);
    if (!file) return;
    this.files.delete(fileId);
    file.forget();
    file.dispose();
    useWorkspaceStore.getState().removeLiveFile(fileId);
  }

  connected(): void { this.files.forEach((f) => f.session.open()); }
  receive(msg: ServerDocMessage): void { this.files.get(msg.fileId)?.session.receive(msg); }

  /** Wait until the server has everything that was typed (or give up). */
  async deliver(timeoutMs = 2_000): Promise<void> {
    this.files.forEach((f) => f.session.flush());
    const end = Date.now() + timeoutMs;
    while (Date.now() < end && [...this.files.values()].some((f) => !f.session.isDelivered)) {
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  private storeDrafts(): void { this.files.forEach((f) => f.storeDraft()); }

  private leave = () => {
    this.files.forEach((f) => f.session.flush());
    this.storeDrafts();
  };

  dispose(): void {
    clearInterval(this.draftTimer);
    window.removeEventListener('pagehide', this.leave);
    document.removeEventListener('visibilitychange', this.leave);
    this.leave();
    this.files.forEach((f) => f.dispose());
    this.files.clear();
    useWorkspaceStore.getState().clearLiveFiles();
  }
}
