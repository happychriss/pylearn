/**
 * Serve the Monaco editor from our own server instead of cdn.jsdelivr.net.
 *
 * @monaco-editor/react downloads Monaco from a public CDN by default. On school
 * networks that block or throttle that CDN the editor stays on "Loading..." and the
 * lesson cannot start. Bundling it means: if PyLearn loads, the editor loads.
 *
 * Only the core editor and the Python syntax highlighting are bundled (no
 * TypeScript/JSON/CSS language services), which keeps the download small.
 */
import { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor/esm/vs/editor/edcore.main.js';
import 'monaco-editor/esm/vs/basic-languages/python/python.contribution.js';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker.js?worker';

(self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};

loader.config({ monaco: monaco as unknown as typeof import('monaco-editor') });
