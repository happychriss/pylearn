/**
 * WebSocket messages for editing one file together. The server holds the shared text
 * (a Yjs document) of every open file; `epoch` names one life of that document. A server
 * restart goes on with the same epoch, because the document is saved with its history.
 * Only after a long time the epoch is new; then the texts are merged instead.
 */

/** Largest file that can be edited together (characters). */
export const MAX_SHARED_CHARS = 512 * 1024;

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
  | { type: "doc-ack"; fileId: number; epoch: string; n: number }
  /** `text` is now in the database. */
  | { type: "doc-saved"; fileId: number; epoch: string; text: string }
  /** `stale`: open again. `retry`: open again later. `gone`: deleted. `forbidden`: not yours. */
  | { type: "doc-error"; fileId: number; reason: "stale" | "retry" | "gone" | "forbidden" };
