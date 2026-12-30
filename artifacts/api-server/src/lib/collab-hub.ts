/**
 * The shared text of every file that is open somewhere. All changes go through here, also
 * those that come over HTTP (AI suggestion, reset to the original), so nobody overwrites
 * anybody. No database and no WebSocket in this file: see collab.ts for the real ones.
 */
import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { fromBase64, toBase64 } from "lib0/buffer";
import { applyText, merge3, MAX_SHARED_CHARS, type ServerDocMessage } from "@workspace/collab";

/** The document with its history, so that a restarted server and the browsers still understand each other. */
export interface SyncState {
  epoch: string;
  /** base64 */
  state: string;
}

export interface DocStore {
  load(fileId: number): Promise<{ userId: string; content: string; sync?: SyncState | null } | null>;
  /** Text and history belong together: save both or none. False if the file does not exist any more. */
  save(fileId: number, content: string, sync: SyncState): Promise<boolean>;
  /** Remember a new history before the first browser builds on it. */
  saveSync(fileId: number, sync: SyncState): Promise<void>;
}

export interface DocClient {
  userId: string;
  role: string;
  send(msg: ServerDocMessage): void;
}

interface Entry {
  fileId: number;
  userId: string;
  epoch: string;
  doc: Y.Doc;
  ytext: Y.Text;
  /** Everyone who has the file open, and the number of the last update that arrived from them. */
  clients: Map<DocClient, number>;
  /** What the database has. */
  saved: string;
  /** Save even if the text is the same. */
  historyChanged: boolean;
  saving: Promise<void> | null;
  timer: ReturnType<typeof setTimeout> | null;
  dirtySince: number;
  failures: number;
  lastUsed: number;
}

export interface HubOptions {
  /** Save this long after the last edit … */
  saveDelayMs?: number;
  /** … but at least this often while someone keeps typing. */
  saveMaxMs?: number;
  /** Keep a document this long after the last browser left it, to save loading it again. */
  keepMs?: number;
  onSaved?: (file: { fileId: number; userId: string }) => void;
}

const normalize = (text: string) => text.replace(/\r\n?/g, "\n");

export class CollabHub {
  private entries = new Map<number, Entry>();
  private loading = new Map<number, Promise<Entry | null>>();
  /** Files each browser wants, so a close that overtakes a slow open still counts. */
  private wanted = new WeakMap<DocClient, Set<number>>();
  private readonly saveDelayMs: number;
  private readonly saveMaxMs: number;
  private readonly keepMs: number;

  constructor(private readonly store: DocStore, private readonly opts: HubOptions = {}) {
    this.saveDelayMs = opts.saveDelayMs ?? 800;
    this.saveMaxMs = opts.saveMaxMs ?? 2_500;
    this.keepMs = opts.keepMs ?? 30 * 60_000;
  }

  /** Current text if the file is open somewhere (it can be newer than the database). */
  liveText(fileId: number): string | undefined {
    return this.entries.get(fileId)?.ytext.toString();
  }

  // ── Messages from browsers ─────────────────────────────────────────────────

  async open(client: DocClient, msg: Record<string, unknown>): Promise<void> {
    const fileId = Number(msg.fileId);
    const req = Number(msg.req);
    if (!Number.isInteger(fileId) || !Number.isInteger(req)) return;
    const wanted = this.wanted.get(client) ?? new Set();
    this.wanted.set(client, wanted.add(fileId));

    let entry: Entry | null;
    try {
      entry = await this.entry(fileId);
    } catch (err) {
      console.error("[collab] could not load file", fileId, err);
      client.send({ type: "doc-error", fileId, reason: "retry" });
      return;
    }
    if (!wanted.has(fileId)) return;
    if (!entry || (client.role !== "admin" && entry.userId !== client.userId)) {
      wanted.delete(fileId);
      client.send({ type: "doc-error", fileId, reason: entry ? "forbidden" : "gone" });
      return;
    }

    const reset = msg.epoch !== entry.epoch;
    let sv: Uint8Array | undefined;
    if (!reset && typeof msg.sv === "string") {
      try { sv = fromBase64(msg.sv); } catch { /* send everything */ }
    }
    if (!entry.clients.has(client)) entry.clients.set(client, 0);
    entry.lastUsed = Date.now();
    client.send({
      type: "doc-state", fileId, req, epoch: entry.epoch, reset,
      update: toBase64(Y.encodeStateAsUpdate(entry.doc, sv)),
      sv: toBase64(Y.encodeStateVector(entry.doc)),
      saved: entry.saved,
    });
  }

  update(client: DocClient, msg: Record<string, unknown>): void {
    const fileId = Number(msg.fileId);
    const entry = this.entries.get(fileId);
    const stale = () => client.send({ type: "doc-error", fileId, reason: "stale" });
    if (!entry || !entry.clients.has(client) || msg.epoch !== entry.epoch || typeof msg.update !== "string") {
      stale();
      return;
    }
    if (entry.ytext.length + msg.update.length * 0.75 > MAX_SHARED_CHARS * 2) {
      console.warn("[collab] file too big, edit refused", fileId);
      client.send({ type: "doc-error", fileId, reason: "too-big" });
      return;
    }
    try {
      Y.applyUpdate(entry.doc, fromBase64(msg.update), client);
    } catch (err) {
      console.error("[collab] bad update for file", fileId, (err as Error).message);
      stale();
      return;
    }
    entry.lastUsed = Date.now();
    // An earlier update of this browser got lost: ask it for a complete exchange. Do not keep the
    // piece that has to wait, or everyone else's edits would look incomplete too.
    const { store } = entry.doc;
    if (store.pendingStructs || store.pendingDs) {
      store.pendingStructs = null;
      store.pendingDs = null;
      stale();
      return;
    }
    const n = Number(msg.n);
    entry.clients.set(client, n);
    client.send({ type: "doc-ack", fileId, epoch: entry.epoch, n, saved: !entry.dirtySince && !entry.saving });
  }

  async saveNow(client: DocClient, msg: Record<string, unknown>): Promise<void> {
    const entry = this.entries.get(Number(msg.fileId));
    if (entry?.clients.has(client)) await this.save(entry);
  }

  close(client: DocClient, msg: Record<string, unknown>): void {
    const fileId = Number(msg.fileId);
    this.wanted.get(client)?.delete(fileId);
    this.entries.get(fileId)?.clients.delete(client);
  }

  /** The browser is gone. */
  drop(client: DocClient): void {
    this.wanted.get(client)?.clear();
    for (const entry of this.entries.values()) entry.clients.delete(client);
  }

  // ── Changes from the server itself ─────────────────────────────────────────

  /** Replace a file's text and save it. Everyone who has it open sees the change. False if there is no such file. */
  async write(fileId: number, content: string): Promise<boolean> {
    const entry = await this.entry(fileId);
    if (!entry) return false;
    applyText(entry.ytext, normalize(content), "server");
    await this.save(entry);
    if (entry.failures) throw new Error("could not save the file");
    return this.entries.get(fileId) === entry;
  }

  /** The file was deleted. */
  remove(fileId: number): void {
    const entry = this.entries.get(fileId);
    if (!entry) return;
    this.discard(entry);
    for (const client of entry.clients.keys()) {
      this.wanted.get(client)?.delete(fileId);
      client.send({ type: "doc-error", fileId, reason: "gone" });
    }
  }

  /** Someone changed this user's files directly in the database: take that over. */
  async refresh(userId: string): Promise<void> {
    await Promise.all([...this.entries.values()].filter((e) => e.userId === userId).map(async (entry) => {
      for (;;) {
        while (entry.saving) await entry.saving;
        const base = entry.saved;
        const row = await this.store.load(entry.fileId);
        if (this.entries.get(entry.fileId) !== entry) return;
        if (!row) { this.remove(entry.fileId); return; }
        // Saved meanwhile: what was read is already old, look again.
        if (entry.saving || entry.saved !== base) continue;
        const content = normalize(row.content);
        if (content === base) return;
        entry.saved = content;
        // The browsers get this change now. A restarted server must know it too, or it would add it again.
        entry.historyChanged = true;
        applyText(entry.ytext, merge3(base, entry.ytext.toString(), content), "server");
        await this.save(entry);
        return;
      }
    }));
  }

  /** Save everything that is not in the database yet (all files, or one user's). */
  async flush(userId?: string): Promise<void> {
    await Promise.all([...this.entries.values()]
      .filter((e) => userId === undefined || e.userId === userId)
      .map((e) => this.save(e)));
  }

  /** Forget documents nobody has used for a while. */
  sweep(now = Date.now()): void {
    for (const e of this.entries.values()) {
      if (!e.clients.size && !e.saving && !e.timer && now - e.lastUsed > this.keepMs) this.discard(e);
    }
  }

  // ── Loading and saving ─────────────────────────────────────────────────────

  private entry(fileId: number): Promise<Entry | null> {
    const existing = this.entries.get(fileId);
    if (existing) return Promise.resolve(existing);
    let loading = this.loading.get(fileId);
    if (!loading) {
      loading = this.store.load(fileId)
        .then(async (row) => {
          if (!row) return null;
          const entry = this.create(fileId, row.userId, normalize(row.content), row.sync);
          // New history, or one that just took over a change made directly in the database.
          const sync = this.syncState(entry);
          if (sync.epoch !== row.sync?.epoch || sync.state !== row.sync.state) await this.store.saveSync(fileId, sync);
          this.entries.set(fileId, entry);
          return entry;
        })
        .finally(() => this.loading.delete(fileId));
      this.loading.set(fileId, loading);
    }
    return loading;
  }

  private create(fileId: number, userId: string, content: string, sync?: SyncState | null): Entry {
    const doc = new Y.Doc();
    const ytext = doc.getText("t");
    let epoch: string = randomUUID();
    if (sync) {
      try {
        Y.applyUpdate(doc, fromBase64(sync.state));
        epoch = sync.epoch;
      } catch (err) {
        console.error("[collab] unreadable history of file", fileId, (err as Error).message);
      }
    }
    // A new document, or the file was changed directly in the database.
    applyText(ytext, content);
    const entry: Entry = {
      fileId, userId, epoch, doc, ytext, clients: new Map(),
      saved: content, historyChanged: false, saving: null, timer: null, dirtySince: 0, failures: 0, lastUsed: Date.now(),
    };
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      const msg: ServerDocMessage = { type: "doc-update", fileId, epoch: entry.epoch, update: toBase64(update) };
      for (const client of entry.clients.keys()) if (client !== origin) client.send(msg);
      this.scheduleSave(entry);
    });
    return entry;
  }

  private syncState(entry: Entry): SyncState {
    return { epoch: entry.epoch, state: toBase64(Y.encodeStateAsUpdate(entry.doc)) };
  }

  private discard(entry: Entry): void {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
    if (this.entries.get(entry.fileId) === entry) this.entries.delete(entry.fileId);
  }

  private scheduleSave(entry: Entry, delay?: number): void {
    const now = Date.now();
    entry.dirtySince ||= now;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(
      () => void this.save(entry),
      delay ?? Math.max(0, Math.min(this.saveDelayMs, entry.dirtySince + this.saveMaxMs - now)),
    );
  }

  /** Saves of one file never overlap, so an older text cannot win over a newer one. */
  private async save(entry: Entry): Promise<void> {
    if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
    while (entry.saving) await entry.saving;
    if (this.entries.get(entry.fileId) !== entry) return;
    const text = entry.ytext.toString();
    entry.dirtySince = 0;
    const arrived = new Map(entry.clients);
    const tell = () => {
      for (const client of entry.clients.keys()) {
        client.send({ type: "doc-saved", fileId: entry.fileId, epoch: entry.epoch, text, n: arrived.get(client) ?? 0 });
      }
    };
    if (text === entry.saved && !entry.historyChanged) { tell(); return; }
    entry.historyChanged = false;
    entry.saving = (async () => {
      try {
        // Postgres cannot store NUL characters; one pasted by accident must not block saving forever.
        const exists = await this.store.save(entry.fileId, text.replaceAll("\0", ""), this.syncState(entry));
        entry.failures = 0;
        if (!exists) { this.remove(entry.fileId); return; }
        entry.saved = text;
        tell();
        this.opts.onSaved?.({ fileId: entry.fileId, userId: entry.userId });
      } catch (err) {
        entry.failures++;
        entry.historyChanged = true;
        console.error("[collab] saving file", entry.fileId, "failed:", err instanceof Error ? err.message : err);
        if (this.entries.get(entry.fileId) === entry) this.scheduleSave(entry, Math.min(1_000 * 2 ** entry.failures, 15_000));
      }
    })().finally(() => { entry.saving = null; });
    await entry.saving;
  }
}
