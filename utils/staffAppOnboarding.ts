/**
 * Règles pures de l'accueil de l'app Android staff (Capacitor) : aucun accès au
 * natif, au stockage ni au réseau ici — tout est injecté pour rester testable.
 * Les effets (Capacitor, Supabase, localStorage) vivent dans `services/nativeBridge.ts`
 * et `hooks/admin/useStaffAppOnboarding.ts`.
 */

/** Paquets Android de Telegram reconnus comme « installé » (officiel, Play, Telegram X). */
export const TELEGRAM_ANDROID_PACKAGES = [
  'org.telegram.messenger',
  'org.telegram.messenger.web',
  'org.thunderdog.challegram',
] as const;

export const TELEGRAM_PLAY_STORE_PACKAGE = 'org.telegram.messenger';

/** Route d'atterrissage de l'app staff : l'ERP, jamais la boutique publique. */
export const STAFF_APP_HOME_PATH = '/admin';

/**
 * Clé versionnée : incrémenter `v1` ré-affiche l'accueil à tout le monde si son
 * contenu change. Indexée par membre pour un téléphone partagé entre vendeurs.
 */
export const WELCOME_STORAGE_PREFIX = 'xeption.staffApp.welcomeDone.v1:';

export type TelegramLinkStatus = 'linked' | 'unlinked' | 'unknown';

const TELEGRAM_HOST = 't.me';
/** Invitation privée (`+code` ou `joinchat/code`) ou groupe public (`nom`). */
const INVITE_PATH_RE = /^\/(\+[A-Za-z0-9_-]{8,64}|joinchat\/[A-Za-z0-9_-]{8,64}|[A-Za-z][A-Za-z0-9_]{4,31})\/?$/;

/**
 * Valide le lien d'invitation du groupe staff lu depuis la config. Toute valeur
 * absente ou douteuse donne `null` : l'étape est alors masquée plutôt que d'ouvrir
 * une URL arbitraire.
 */
export const parseTelegramInviteLink = (raw: string | undefined | null): string | null => {
  const value = raw?.trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname !== TELEGRAM_HOST) return null;
  if (url.search || url.hash || !INVITE_PATH_RE.test(url.pathname)) return null;
  return url.href;
};

export const buildPlayStoreUrls = (packageId: string = TELEGRAM_PLAY_STORE_PACKAGE) => ({
  /** Ouvre l'app Play Store. */
  market: `market://details?id=${encodeURIComponent(packageId)}`,
  /** Repli navigateur si le Play Store est absent. */
  web: `https://play.google.com/store/apps/details?id=${encodeURIComponent(packageId)}`,
});

export const welcomeStorageKey = (staffId: string): string => `${WELCOME_STORAGE_PREFIX}${staffId}`;

type WelcomeInput = {
  isNative: boolean;
  /** Identifiant du membre du staff connecté ; `null` tant que la session n'est pas résolue. */
  staffId: string | null | undefined;
  welcomeDone: boolean;
};

/** L'accueil ne s'affiche qu'en natif, après connexion staff, une seule fois par membre. */
export const shouldShowWelcome = ({ isNative, staffId, welcomeDone }: WelcomeInput): boolean =>
  isNative && Boolean(staffId) && !welcomeDone;

type BannerInput = {
  isNative: boolean;
  staffId: string | null | undefined;
  linkStatus: TelegramLinkStatus;
  /** Accueil affiché : il porte déjà l'appel à l'action, inutile de doubler. */
  welcomeVisible: boolean;
};

/**
 * Bandeau « compte Telegram non lié » : uniquement sur un statut **confirmé** non lié.
 * Un statut inconnu (RPC absente, hors ligne) ne harcèle pas le vendeur.
 */
export const shouldShowUnlinkedBanner = ({ isNative, staffId, linkStatus, welcomeVisible }: BannerInput): boolean =>
  isNative && Boolean(staffId) && !welcomeVisible && linkStatus === 'unlinked';

/** Interprète la réponse de la RPC `my_telegram_link_status`. */
export const toTelegramLinkStatus = (data: unknown, error: unknown): TelegramLinkStatus => {
  if (error) return 'unknown';
  if (data === true) return 'linked';
  if (data === false) return 'unlinked';
  return 'unknown';
};

/** En natif, la racine `/` (boutique) renvoie vers l'ERP ; tout autre chemin est respecté. */
export const resolveNativeStartPath = (isNative: boolean, pathname: string): string | null =>
  isNative && (pathname === '' || pathname === '/' || pathname === '/index.html') ? STAFF_APP_HOME_PATH : null;
