import * as Y from "yjs";
import { fromBase64, toBase64 } from "lib0/buffer";
import { applyText, merge3, textEdits, type TextEdit } from "./text";
import { MAX_UPDATE_CHARS, type ClientDocMessage, type ServerDocMessage } from "./protocol";

const REMOTE = "remote";
const LOCAL = "local";
/** A character that no program contains (private use area). */
const MARK = "\uE0FF";
/** Typing is sent at most this often. */
const FLUSH_MS = 50;
/** Something is wrong if the server has not confirmed an edit after this time. */
const ACK_TIMEOUT_MS = 5_000;
const RETRY_MS = 1_500;

/** Everything needed to go on after the page was closed before all edits were in the database. */
export interface Draft {
  epoch: string | null;
  state: string;
  /** Only used if the epoch has ended: the text and what it was changed from. */
  base: string;
  text: string;
}

export interface SessionOptions {
  fileId: number;
  /** The text as the file list knows it. */
  content: string;
  /** Typing that never reached the server (page closed while offline). */
  draft?: Draft | null;
  /** Returns false if there is no connection. */
  send: (msg: ClientDocMessage) => boolean;
  /** Somebody else's change (or undo): apply these edits to the editor. */
  onEdits?: (edits: TextEdit[]) => void;
  /** Runs before foreign edits are applied, while positions are still the old ones. */
  beforeEdits?: () => void;
  /** Text, saved state or connection changed. */
  onChange?: () => void;
  onGone?: () => void;
  /** The file got too big: what the server does not have yet is taken back. */
  onTooBig?: () => void;
}

/**
 * One file in one browser. It works offline: edits are kept and merged when the
 * connection is back, whatever was lost, repeated or restarted in between.
 */
export class DocSession {
  readonly fileId: number;
  private doc!: Y.Doc;
  private ytext!: Y.Text;
  private undoManager!: Y.UndoManager;
  private epoch: string | null = null;
  private synced = false;
  private closed = false;
  private req = 0;
  private openedAt = 0;
  private savedText: string;
  /** True while there are edits the server has not confirmed. */
  private undelivered = false;
  /** True while there are edits that are not in the database: if the server crashes now, only this browser has them. */
  private atRisk = false;
  /** Take the server's text as it is with the next answer. */
  private discardMine = false;
  private marks = new Set<{ pos: Y.RelativePosition }>();
  private sent = 0;
  private acked = 0;
  private savedUpTo = 0;
  private outbox: Uint8Array[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private ackTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly opts: SessionOptions) {
    this.fileId = opts.fileId;
    let { draft } = opts;
    this.savedText = draft?.base ?? opts.content;
    this.undelivered = this.atRisk = !!draft;
    let doc = new Y.Doc();
    if (draft?.epoch) {
      try {
        Y.applyUpdate(doc, fromBase64(draft.state));
      } catch {
        // Damaged: its plain text is still good and gets merged like that of an old draft.
        doc = new Y.Doc();
        draft = { ...draft, epoch: null };
      }
    }
    if (draft?.epoch) {
      this.epoch = draft.epoch;
    } else {
      doc.getText("t").insert(0, draft?.text ?? opts.content);
    }
    this.useDoc(doc);
  }

  get text(): string { return this.ytext.toString(); }
  /** True once the server has this text in the database. */
  get isSaved(): boolean { return this.synced && this.savedText === this.text; }
  get isSynced(): boolean { return this.synced; }
  /** True once the server knows everything typed here. */
  get isDelivered(): boolean { return !this.undelivered; }
  /** What to keep if this page is closed now, or null if the database has everything. */
  get draft(): Draft | null {
    if (!this.atRisk) return null;
    return { epoch: this.epoch, state: toBase64(Y.encodeStateAsUpdate(this.doc)), base: this.savedText, text: this.text };
  }

  private useDoc(doc: Y.Doc): void {
    this.undoManager?.destroy();
    this.doc?.destroy();
    this.doc = doc;
    this.ytext = doc.getText("t");
    this.undoManager = new Y.UndoManager(this.ytext, { trackedOrigins: new Set([LOCAL]) });
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === REMOTE) return;
      this.undelivered = this.atRisk = true;
      // Not synced: the edit is in the document and goes out with the next doc-state answer.
      if (this.synced) {
        this.outbox.push(update);
        this.flushTimer ??= setTimeout(() => this.flush(), FLUSH_MS);
      }
    });
    this.ytext.observe((event, tx) => {
      if (tx.origin === LOCAL) return;
      const edits: TextEdit[] = [];
      let at = 0; // position in the text before the change
      for (const d of event.delta) {
        const last = edits[edits.length - 1];
        const joins = last && last.to === at;
        if (d.retain !== undefined) at += d.retain;
        else if (d.delete !== undefined) {
          if (joins) last.to += d.delete; else edits.push({ from: at, to: at + d.delete, insert: "" });
          at += d.delete;
        } else if (typeof d.insert === "string") {
          if (joins) last.insert += d.insert; else edits.push({ from: at, to: at, insert: d.insert });
        }
      }
      if (edits.length) this.opts.onEdits?.(edits);
    });
  }

  /** (Re)connect. Safe to call at any time and as often as you like. */
  open(): void {
    if (this.closed) return;
    this.clearTimers();
    this.synced = false;
    this.openedAt = Date.now();
    this.outbox = []; // the document holds these edits; the server tells us what it misses
    this.opts.send({
      type: "doc-open", fileId: this.fileId, req: ++this.req, epoch: this.epoch,
      sv: toBase64(Y.encodeStateVector(this.doc)),
    });
    // The answer can get lost too (busy server, rate limit).
    this.retryTimer = setTimeout(() => this.open(), ACK_TIMEOUT_MS * 2);
    this.opts.onChange?.();
  }

  /** The connection is gone. open() again when it is back. */
  disconnected(): void {
    this.clearTimers();
    this.synced = false;
    this.outbox = [];
    this.opts.onChange?.();
  }

  close(): void {
    if (this.closed) return;
    this.flush();
    this.closed = true;
    this.clearTimers();
    this.opts.send({ type: "doc-close", fileId: this.fileId });
    this.undoManager.destroy();
    this.doc.destroy();
  }

  /** Edits typed into this editor, as positions in the text before them. */
  edit(edits: TextEdit[]): void {
    this.doc.transact(() => {
      for (const e of [...edits].sort((a, b) => b.from - a.from)) {
        if (e.to > e.from) this.ytext.delete(e.from, e.to - e.from);
        if (e.insert) this.ytext.insert(e.from, e.insert);
      }
    }, LOCAL);
    this.opts.onChange?.();
  }

  /** Safety net: make the shared text equal to what the editor shows. */
  setText(text: string): void {
    applyText(this.ytext, text, LOCAL);
    this.opts.onChange?.();
  }

  /** Replace the text in one step that undo takes back on its own (an accepted AI suggestion). */
  replace(text: string): void {
    this.opts.beforeEdits?.();
    this.undoManager.stopCapturing();
    const edits = textEdits(this.text, text);
    applyText(this.ytext, text, LOCAL);
    this.undoManager.stopCapturing();
    if (edits.length) this.opts.onEdits?.(edits);
    this.opts.onChange?.();
  }

  undo(): void { this.opts.beforeEdits?.(); this.undoManager.undo(); this.opts.onChange?.(); }
  redo(): void { this.opts.beforeEdits?.(); this.undoManager.redo(); this.opts.onChange?.(); }

  save(): void {
    this.flush();
    this.opts.send({ type: "doc-save", fileId: this.fileId });
  }

  /** Remember a place in the text; it moves along with other people's edits. Call the result once to get it. */
  mark(offset: number): () => number {
    const mark = { pos: this.relative(offset) };
    this.marks.add(mark);
    return () => {
      this.marks.delete(mark);
      return this.absolute(mark.pos);
    };
  }

  private relative(offset: number): Y.RelativePosition {
    return Y.createRelativePositionFromTypeIndex(this.ytext, offset, -1);
  }
  private absolute(pos: Y.RelativePosition): number {
    return Y.createAbsolutePositionFromRelativePosition(pos, this.doc)?.index ?? this.ytext.length;
  }

  /** Send now instead of in a few milliseconds. */
  flush(): void {
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null; }
    if (!this.synced || !this.epoch || !this.outbox.length) return;
    const update = this.outbox.length === 1 ? this.outbox[0] : Y.mergeUpdates(this.outbox);
    this.outbox = [];
    this.sendUpdate(update);
  }

  private sendUpdate(update: Uint8Array): void {
    const encoded = toBase64(update);
    if (encoded.length > MAX_UPDATE_CHARS) { this.tooBig(); return; }
    const ok = this.opts.send({ type: "doc-update", fileId: this.fileId, epoch: this.epoch!, n: ++this.sent, update: encoded });
    if (!ok) { this.disconnected(); return; }
    this.ackTimer ??= setTimeout(() => this.open(), ACK_TIMEOUT_MS);
  }

  /** Sending it again and again would never work: go back to what the server has. */
  private tooBig(): void {
    this.disconnected();
    this.epoch = null;
    this.discardMine = true;
    this.opts.onTooBig?.();
    this.retryTimer = setTimeout(() => this.open(), 0);
  }

  receive(msg: ServerDocMessage): void {
    if (this.closed) return;
    switch (msg.type) {
      case "doc-state":
        if (msg.req === this.req) this.receiveState(msg);
        break;
      case "doc-update":
        // Before doc-state arrives nothing is applied: doc-state contains it.
        if (!this.synced || msg.epoch !== this.epoch) return;
        this.applyRemote(msg.update);
        break;
      case "doc-ack":
        if (msg.epoch !== this.epoch || msg.n <= this.acked) return;
        this.acked = msg.n;
        if (this.ackTimer) { clearTimeout(this.ackTimer); this.ackTimer = null; }
        if (this.acked < this.sent) this.ackTimer = setTimeout(() => this.open(), ACK_TIMEOUT_MS);
        if (msg.saved) this.savedUpTo = msg.n;
        this.checkDelivered();
        break;
      case "doc-saved":
        if (msg.epoch !== this.epoch) return;
        this.savedText = msg.text;
        this.savedUpTo = Math.max(this.savedUpTo, msg.n);
        this.checkDelivered();
        break;
      case "doc-error":
        if (msg.reason === "gone") this.opts.onGone?.();
        else if (msg.reason === "too-big") { if (!this.discardMine) this.tooBig(); }
        else if (msg.reason === "stale" || msg.reason === "retry") {
          // Straight away the first time, but never in a tight loop.
          const wait = msg.reason === "stale" && Date.now() - this.openedAt > RETRY_MS ? 0 : RETRY_MS;
          this.disconnected();
          this.retryTimer = setTimeout(() => this.open(), wait);
        } else this.disconnected();
        break;
    }
    this.opts.onChange?.();
  }

  private applyRemote(update: string): void {
    this.opts.beforeEdits?.();
    Y.applyUpdate(this.doc, fromBase64(update), REMOTE);
  }

  private receiveState(msg: Extract<ServerDocMessage, { type: "doc-state" }>): void {
    this.clearTimers();
    // Keep counting up: a late confirmation from before must not count for a new edit.
    this.acked = this.sent;
    if (msg.reset) {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, fromBase64(msg.update), REMOTE);
      const before = this.text;
      const theirs = doc.getText("t").toString();
      // Without an epoch nothing was ever sent, so the server cannot have any of it.
      const merge = (mine: string) => this.discardMine ? theirs : merge3(this.savedText, mine, theirs, this.epoch !== null);
      const merged = merge(before);
      this.opts.beforeEdits?.();
      // Merge once more with a character at each marked place and see where it ends up.
      const places = [...this.marks].map((mark) => {
        const at = this.absolute(mark.pos);
        if (this.discardMine) return { mark, at };
        return { mark, at: merge(before.slice(0, at) + MARK + before.slice(at)).indexOf(MARK) };
      });
      this.discardMine = false;
      this.epoch = msg.epoch;
      this.useDoc(doc);
      this.synced = true;
      this.undelivered = this.atRisk = false;
      applyText(this.ytext, merged, LOCAL);
      for (const { mark, at } of places) mark.pos = this.relative(Math.min(Math.max(at, 0), this.ytext.length));
      const edits = textEdits(before, merged);
      if (edits.length) this.opts.onEdits?.(edits);
    } else {
      this.applyRemote(msg.update);
      this.synced = true;
      // Always, not only for unconfirmed edits: a crashed server can lose what it had confirmed.
      this.sendUpdate(Y.encodeStateAsUpdate(this.doc, fromBase64(msg.sv)));
    }
    this.savedText = msg.saved;
    this.flush();
    this.checkDelivered();
  }

  private checkDelivered(): void {
    if (!this.synced || this.outbox.length) return;
    if (this.sent === this.acked) this.undelivered = false;
    if (this.sent === this.savedUpTo) this.atRisk = false;
  }

  private clearTimers(): void {
    for (const t of [this.flushTimer, this.ackTimer, this.retryTimer]) if (t) clearTimeout(t);
    this.flushTimer = this.ackTimer = this.retryTimer = null;
  }
}
