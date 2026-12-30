/**
 * Every file that is open in the editor, shared live with everyone else who has it open.
 * A SharedFile ties three things together: the DocSession (network and merging, see
 * lib/collab), a Monaco model (what is on the screen) and the workspace store (what the
 * rest of the page reads).
 */
import * as monaco from 'monaco-editor/esm/vs/editor/edcore.main.js';
import type { editor as MonacoEditor, IRange } from 'monaco-editor';
import { DocSession, DRAFT_MAX_AGE_MS, MAX_SHARED_CHARS, textEdits, type ClientDocMessage, type Draft, type ServerDocMessage, type TextEdit } from '@workspace/collab';
import { useWorkspaceStore } from '@/store/workspace';
import { getSessionType } from '@/lib/session-type';
import { toast } from '@/hooks/use-toast';
import { t } from '@/lib/i18n';
import '@/lib/monaco-setup';

type Send = (msg: ClientDocMessage) => boolean;

// ── Drafts: typing the server has not confirmed, in case the page is closed now ─────────

const DRAFT_PREFIX = 'pylearn-draft:';
// Teacher and student can be signed in side by side in the same browser.
const draftPrefix = () => `${DRAFT_PREFIX}${getSessionType()}:`;

/** `at`: since when there has been typing that the server has not confirmed. */
type StoredDraft = Draft & { at: number };

function readDraft(key: string): StoredDraft | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const draft = JSON.parse(raw) as StoredDraft;
    if (Date.now() - draft.at < DRAFT_MAX_AGE_MS && typeof draft.text === 'string') return draft;
    localStorage.removeItem(key);
  } catch { /* storage blocked or unreadable */ }
  return null;
}

function writeDraft(key: string, draft: StoredDraft | null): void {
  try {
    if (draft) localStorage.setItem(key, JSON.stringify(draft));
    else localStorage.removeItem(key);
  } catch { /* storage full or blocked: only the reload-while-offline case suffers */ }
}

function tooBig(): void {
  toast({ title: t('ui.file_too_big'), description: t('ui.file_too_big_desc'), variant: 'destructive' });
}

/** On logout: nothing of this student stays on a shared laptop. The page writes no more drafts from now on. */
export function forgetDrafts(shared: SharedFiles | null): void {
  shared?.stopDrafts();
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
  private draftSince: number | null;
  private cursor: { anchor: () => number; head: () => number }[] = [];

  constructor(readonly fileId: number, content: string, private readonly draftKey: string, send: Send, onGone: () => void) {
    const draft = readDraft(draftKey);
    this.draftSince = draft?.at ?? null;
    this.session = new DocSession({
      fileId, draft, send, onGone, onTooBig: tooBig,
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
        tooBig();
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
    if (!draft && this.draftSince === null) return;
    this.draftSince = draft ? this.draftSince ?? Date.now() : null;
    writeDraft(this.draftKey, draft && { ...draft, at: this.draftSince! });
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
  private draftsStopped = false;
  private readonly draftsChecked = new Set<number>();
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

  /** Deliver what was typed before a reload also for files that are not on the screen now. */
  recover(files: { id: number; content: string }[]): void {
    for (const { id, content } of files) {
      if (this.draftsChecked.has(id)) continue;
      this.draftsChecked.add(id);
      if (readDraft(`${this.draftPrefix}${id}`)) this.open(id, content);
    }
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

  /** Wait until the server has everything that was typed (in one file or in all). False if it takes too long. */
  async deliver(fileId?: number, timeoutMs = 2_000): Promise<boolean> {
    const waiting = () => [...this.files.values()].some((f) => (fileId ?? f.fileId) === f.fileId && !f.session.isDelivered);
    this.files.forEach((f) => f.session.flush());
    const end = Date.now() + timeoutMs;
    while (waiting()) {
      if (Date.now() > end) return false;
      await new Promise((r) => setTimeout(r, 50));
    }
    return true;
  }

  stopDrafts(): void { this.draftsStopped = true; }
  private storeDrafts(): void { if (!this.draftsStopped) this.files.forEach((f) => f.storeDraft()); }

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
