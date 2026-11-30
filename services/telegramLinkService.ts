import { supabase } from './supabaseClient';
import { TELEGRAM_MINIAPP_LINK } from '../constants/telegram';
import { buildTelegramLinkUrl } from '../utils/telegramLink';
import { toTelegramLinkStatus, type TelegramLinkStatus } from '../utils/staffAppOnboarding';

/**
 * Liaison Telegram du staff connecté (RPC `my_telegram_link_status`, source :
 * `telegram_staff_links`). Ne lève jamais : un échec vaut `unknown`.
 */
export const fetchMyTelegramLinkStatus = async (): Promise<TelegramLinkStatus> => {
  const { data, error } = await supabase.rpc('my_telegram_link_status');
  if (error) console.warn('my_telegram_link_status:', error);
  return toTelegramLinkStatus(data, error);
};

export type TelegramLinkCode = { code: string; expiresAt: string };

/**
 * Demande un code d'association Telegram pour le membre du staff connecté.
 * La RPC vérifie la session et l'appartenance au staff ; le code vaut 10 min,
 * une seule fois, et un nouveau code annule le précédent.
 */
export const createTelegramLinkCode = async (): Promise<TelegramLinkCode> => {
  const { data, error } = await supabase.rpc('create_telegram_link_code');
  if (error) {
    console.error('create_telegram_link_code:', error);
    throw new Error('Impossible de générer le code Telegram pour le moment.');
  }
  const row = Array.isArray(data) ? data[0] : data;
  if (!row?.code) throw new Error('Impossible de générer le code Telegram pour le moment.');
  return { code: String(row.code), expiresAt: String(row.expires_at) };
};

/** URL d'ouverture de la Mini App avec un code d'association neuf (10 min, usage unique). */
export const createTelegramBotLinkUrl = async (): Promise<string> => {
  const { code } = await createTelegramLinkCode();
  const url = buildTelegramLinkUrl(TELEGRAM_MINIAPP_LINK, code);
  if (!url) throw new Error('Lien de la Mini App Telegram mal configuré.');
  return url;
};
