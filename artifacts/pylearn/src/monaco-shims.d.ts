// The core-only Monaco entry has no .d.ts of its own; it exports the same API.
declare module 'monaco-editor/esm/vs/editor/edcore.main.js' {
  export * from 'monaco-editor';
}
