// Minimal typing for the Vite-provided import.meta.env used by this library.
// The consuming app (artifacts/pylearn) gets the full set from "vite/client".
interface ImportMetaEnv {
  readonly BASE_URL: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
