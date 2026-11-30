// reference types="vite/client" removed to fix resolution error

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL: string;
  readonly VITE_SUPABASE_ANON_KEY: string;
  readonly VITE_ENABLE_TROC_AI: string;
  readonly VITE_GTM_ID?: string;
  readonly VITE_TELEGRAM_MINIAPP_LINK?: string;
  /** Lien d'invitation du groupe Telegram staff (app Android). Absent = étape masquée. */
  readonly VITE_TELEGRAM_STAFF_GROUP_INVITE_LINK?: string;
  readonly VITE_GOOGLE_REVIEW_URL?: string;
  readonly DEV?: boolean;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
