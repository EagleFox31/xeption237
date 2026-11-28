import { Capacitor } from '@capacitor/core';
import { AppLauncher } from '@capacitor/app-launcher';
import { Camera } from '@capacitor/camera';
import { TELEGRAM_ANDROID_PACKAGES, buildPlayStoreUrls } from '../utils/staffAppOnboarding';

/**
 * Adaptateur unique vers le natif (Capacitor). Le reste de l'app n'importe jamais
 * `@capacitor/*` directement : en navigateur, chaque fonction retombe sur le web.
 * Les dépendances sont injectables pour les tests.
 */
export type NativeDeps = {
  isNativePlatform: () => boolean;
  canOpenUrl: (url: string) => Promise<boolean>;
  openUrl: (url: string) => Promise<boolean>;
  openInWebView: (url: string) => void;
};

const defaultDeps: NativeDeps = {
  isNativePlatform: () => Capacitor.isNativePlatform(),
  canOpenUrl: async (url) => (await AppLauncher.canOpenUrl({ url })).value,
  openUrl: async (url) => (await AppLauncher.openUrl({ url })).completed,
  openInWebView: (url) => {
    window.location.href = url;
  },
};

export const isNativeApp = (deps: NativeDeps = defaultDeps): boolean => {
  try {
    return deps.isNativePlatform();
  } catch {
    return false;
  }
};

/** Plateforme Capacitor (`android`, `ios`, `web`) ; `null` si le pont natif répond mal. */
export const getNativePlatform = (): 'android' | 'ios' | 'web' | null => {
  try {
    const platform = Capacitor.getPlatform();
    return platform === 'android' || platform === 'ios' || platform === 'web' ? platform : null;
  } catch {
    return null;
  }
};

/**
 * Telegram installé ? `null` = indéterminable (web, ou erreur du pont natif) :
 * l'appelant propose alors les deux options plutôt que d'affirmer à tort.
 */
export const isTelegramInstalled = async (deps: NativeDeps = defaultDeps): Promise<boolean | null> => {
  if (!isNativeApp(deps)) return null;
  try {
    for (const pkg of TELEGRAM_ANDROID_PACKAGES) {
      if (await deps.canOpenUrl(pkg)) return true;
    }
    return false;
  } catch (error) {
    console.warn('Détection Telegram impossible', error);
    return null;
  }
};

/**
 * Ouvre une URL hors de la WebView (Telegram, Play Store). En natif, `window.open`
 * resterait dans la WebView ou serait ignoré : on passe par un Intent Android.
 */
export const openExternalUrl = async (url: string, deps: NativeDeps = defaultDeps): Promise<void> => {
  if (!isNativeApp(deps)) {
    if (!window.open(url, '_blank', 'noopener')) deps.openInWebView(url);
    return;
  }
  const completed = await deps.openUrl(url).catch((error: unknown) => {
    console.warn('Ouverture externe impossible', error);
    return false;
  });
  if (!completed) throw new Error("Impossible d'ouvrir le lien sur ce téléphone.");
};

/** Fiche Telegram du Play Store, repli sur le site du Play Store. */
export const openTelegramInPlayStore = async (deps: NativeDeps = defaultDeps): Promise<void> => {
  const { market, web } = buildPlayStoreUrls();
  try {
    await openExternalUrl(market, deps);
  } catch {
    await openExternalUrl(web, deps);
  }
};

const PHOTO_QUALITY = 80;
/** Largeur suffisante pour lire un IMEI ou une rayure, sans photo de 12 Mpx à téléverser. */
const PHOTO_MAX_WIDTH_PX = 1600;

/**
 * Prend une photo avec l'appareil du téléphone. Renvoie une URL affichable dans un
 * `<img>`, ou `null` si l'utilisateur annule. Non branché sur un flux staff pour
 * l'instant (aucune prise de photo staff dans le troc) : utilisé par l'accueil pour
 * vérifier la permission caméra.
 */
export const takeStaffPhoto = async (): Promise<string | null> => {
  try {
    const result = await Camera.takePhoto({
      quality: PHOTO_QUALITY,
      targetWidth: PHOTO_MAX_WIDTH_PX,
      correctOrientation: true,
    });
    if (result.webPath) return result.webPath;
    if (result.uri) return Capacitor.convertFileSrc(result.uri);
    return result.thumbnail ? `data:image/jpeg;base64,${result.thumbnail}` : null;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    if (/cancel/i.test(message)) return null;
    throw new Error("Appareil photo indisponible. Vérifiez l'autorisation dans les réglages Android.");
  }
};
