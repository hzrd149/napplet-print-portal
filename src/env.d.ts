/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Optional server address prefilled on first open. */
  readonly VITE_PRINT_SERVER?: string;
  /** Optional published napplet naddr or nevent named in Paja share links. */
  readonly VITE_NAPPLET_POINTER?: string;
}
