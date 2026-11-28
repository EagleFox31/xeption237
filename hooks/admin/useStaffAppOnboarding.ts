import { useCallback, useEffect, useState } from 'react';
import { isNativeApp, isTelegramInstalled, openExternalUrl } from '../../services/nativeBridge';
import { createTelegramBotLinkUrl, fetchMyTelegramLinkStatus } from '../../services/telegramLinkService';
import {
  parseTelegramInviteLink,
  shouldShowUnlinkedBanner,
  shouldShowWelcome,
  welcomeStorageKey,
  type TelegramLinkStatus,
} from '../../utils/staffAppOnboarding';

const readWelcomeDone = (staffId: string): boolean => {
  try {
    return window.localStorage.getItem(welcomeStorageKey(staffId)) !== null;
  } catch {
    return false;
  }
};

/**
 * Orchestration de l'accueil de l'app Android staff : premier lancement, Telegram
 * installé, liaison au bot, groupe staff. Inactif (aucun appel réseau) dans le
 * navigateur : le site web ne change pas.
 */
export function useStaffAppOnboarding(staffId: string | null | undefined) {
  const [isNative] = useState(() => isNativeApp());
  const [welcomeDone, setWelcomeDone] = useState(true);
  const [linkStatus, setLinkStatus] = useState<TelegramLinkStatus>('unknown');
  const [telegramInstalled, setTelegramInstalled] = useState<boolean | null>(null);
  const [isLinking, setIsLinking] = useState(false);

  const staffGroupInviteLink = parseTelegramInviteLink(import.meta.env.VITE_TELEGRAM_STAFF_GROUP_INVITE_LINK);

  useEffect(() => {
    if (!isNative || !staffId) return;
    setWelcomeDone(readWelcomeDone(staffId));
  }, [isNative, staffId]);

  const refresh = useCallback(async () => {
    if (!isNative || !staffId) return;
    const [status, installed] = await Promise.all([fetchMyTelegramLinkStatus(), isTelegramInstalled()]);
    setLinkStatus(status);
    setTelegramInstalled(installed);
  }, [isNative, staffId]);

  useEffect(() => {
    void refresh();
    if (!isNative) return;
    // Retour depuis Telegram (liaison faite, app installée) : on revérifie.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [isNative, refresh]);

  /** Même mécanique que LinkTelegramButton (code à usage unique), ouverte hors WebView. */
  const joinBot = useCallback(async () => {
    setIsLinking(true);
    try {
      await openExternalUrl(await createTelegramBotLinkUrl());
    } finally {
      setIsLinking(false);
    }
  }, []);

  const completeWelcome = useCallback(() => {
    if (staffId) {
      try {
        window.localStorage.setItem(welcomeStorageKey(staffId), new Date().toISOString());
      } catch (error) {
        console.warn('Accueil : stockage local indisponible', error);
      }
    }
    setWelcomeDone(true);
  }, [staffId]);

  const welcomeVisible = shouldShowWelcome({ isNative, staffId, welcomeDone });

  return {
    isNative,
    welcomeVisible,
    bannerVisible: shouldShowUnlinkedBanner({ isNative, staffId, linkStatus, welcomeVisible }),
    linkStatus,
    telegramInstalled,
    staffGroupInviteLink,
    isLinking,
    joinBot,
    completeWelcome,
    reopenWelcome: () => setWelcomeDone(false),
  };
}
