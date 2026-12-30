/**
 * WebSocket messages for editing one file together. The server holds the shared text
 * (a Yjs document) of every open file; `epoch` names one life of that document. A server
 * restart goes on with the same epoch, because the document is saved with its history.
 * Only after a long time the epoch is new; then the texts are merged instead.
 */

/** Largest file that can be edited together (characters). */
export const MAX_SHARED_CHARS = 512 * 1024;
/** Largest single edit as base64. Stays below the server's WebSocket limit, which would cut the connection. */
export const MAX_UPDATE_CHARS = 1536 * 1024;

/** The history of a file is only needed while a lesson runs. After a longer break it starts fresh, so it cannot grow forever. */
export const HISTORY_MAX_AGE_MS = 12 * 60 * 60_000;
/**
 * Undelivered typing kept in the browser must expire before the history: as long as the history
 * lives, edits that did arrive are recognized. Later they would come back as new text.
 */
export const DRAFT_MAX_AGE_MS = 10 * 60 * 60_000;

export type ClientDocMessage =
  /** Start or resume. `sv` says which edits this browser already has. */
  | { type: "doc-open"; fileId: number; req: number; epoch: string | null; sv: string }
  | { type: "doc-update"; fileId: number; epoch: string; n: number; update: string }
  | { type: "doc-save"; fileId: number }
  | { type: "doc-close"; fileId: number };

export type ServerDocMessage =
  /**
   * `reset`: the update is the whole document and replaces the browser's own one.
   * `saved`: the text in the database.
   */
  | { type: "doc-state"; fileId: number; req: number; epoch: string; reset: boolean; update: string; sv: string; saved: string }
  | { type: "doc-update"; fileId: number; epoch: string; update: string }
  /** Update `n` arrived. `saved`: it is in the database too. */
  | { type: "doc-ack"; fileId: number; epoch: string; n: number; saved: boolean }
  /** `text` is now in the database, with this browser's updates up to `n`. */
  | { type: "doc-saved"; fileId: number; epoch: string; text: string; n: number }
  /** `stale`: open again. `retry`: open again later. `gone`: deleted. `forbidden`: not yours. `too-big`: edit refused. */
  | { type: "doc-error"; fileId: number; reason: "stale" | "retry" | "gone" | "forbidden" | "too-big" };
