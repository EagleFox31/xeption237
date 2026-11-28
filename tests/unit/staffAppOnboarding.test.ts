import { describe, expect, it } from 'vitest';
import {
  STAFF_APP_HOME_PATH,
  buildPlayStoreUrls,
  parseTelegramInviteLink,
  resolveNativeStartPath,
  shouldShowUnlinkedBanner,
  shouldShowWelcome,
  toTelegramLinkStatus,
  welcomeStorageKey,
} from '../../utils/staffAppOnboarding';

describe('parseTelegramInviteLink', () => {
  it('accepte une invitation privée +code et joinchat', () => {
    expect(parseTelegramInviteLink('https://t.me/+AbCdEf12345')).toBe('https://t.me/+AbCdEf12345');
    expect(parseTelegramInviteLink(' https://t.me/joinchat/AbCdEf12345 ')).toBe('https://t.me/joinchat/AbCdEf12345');
  });

  it('accepte un groupe public', () => {
    expect(parseTelegramInviteLink('https://t.me/xeption_staff')).toBe('https://t.me/xeption_staff');
  });

  it.each([
    undefined,
    null,
    '',
    '   ',
    'pas une url',
    'http://t.me/+AbCdEf12345',
    'https://evil.example/+AbCdEf12345',
    'https://t.me.evil.example/+AbCdEf12345',
    'https://t.me/+AbCdEf12345?start=x',
    'https://t.me/+abc',
    'https://t.me/',
    'javascript:alert(1)',
  ])('refuse %s', (raw) => {
    expect(parseTelegramInviteLink(raw)).toBeNull();
  });
});

describe('buildPlayStoreUrls', () => {
  it('donne le lien Play Store natif et son repli web pour Telegram', () => {
    expect(buildPlayStoreUrls()).toEqual({
      market: 'market://details?id=org.telegram.messenger',
      web: 'https://play.google.com/store/apps/details?id=org.telegram.messenger',
    });
  });
});

describe('shouldShowWelcome', () => {
  it('Given app native, staff connecté, accueil jamais vu → affiché', () => {
    expect(shouldShowWelcome({ isNative: true, staffId: 's1', welcomeDone: false })).toBe(true);
  });

  it('Given accueil déjà terminé → masqué', () => {
    expect(shouldShowWelcome({ isNative: true, staffId: 's1', welcomeDone: true })).toBe(false);
  });

  it('Given navigateur web → jamais affiché (pas de régression du site)', () => {
    expect(shouldShowWelcome({ isNative: false, staffId: 's1', welcomeDone: false })).toBe(false);
  });

  it('Given session staff pas encore résolue → masqué', () => {
    expect(shouldShowWelcome({ isNative: true, staffId: null, welcomeDone: false })).toBe(false);
    expect(shouldShowWelcome({ isNative: true, staffId: undefined, welcomeDone: false })).toBe(false);
  });
});

describe('welcomeStorageKey', () => {
  it('est propre à chaque membre (téléphone partagé)', () => {
    expect(welcomeStorageKey('a')).not.toBe(welcomeStorageKey('b'));
    expect(welcomeStorageKey('a')).toMatch(/\.v1:a$/);
  });
});

describe('shouldShowUnlinkedBanner', () => {
  const base = { isNative: true, staffId: 's1', linkStatus: 'unlinked' as const, welcomeVisible: false };

  it('affiche le bandeau sur un statut non lié confirmé', () => {
    expect(shouldShowUnlinkedBanner(base)).toBe(true);
  });

  it.each([
    ['lié', { linkStatus: 'linked' as const }],
    ['statut inconnu', { linkStatus: 'unknown' as const }],
    ['accueil déjà à l’écran', { welcomeVisible: true }],
    ['navigateur web', { isNative: false }],
    ['sans staff', { staffId: null }],
  ])('masqué si %s', (_label, override) => {
    expect(shouldShowUnlinkedBanner({ ...base, ...override })).toBe(false);
  });
});

describe('toTelegramLinkStatus', () => {
  it('mappe la réponse de la RPC', () => {
    expect(toTelegramLinkStatus(true, null)).toBe('linked');
    expect(toTelegramLinkStatus(false, null)).toBe('unlinked');
  });

  it('erreur ou réponse inattendue → inconnu', () => {
    expect(toTelegramLinkStatus(null, { code: 'PGRST202' })).toBe('unknown');
    expect(toTelegramLinkStatus(true, new Error('x'))).toBe('unknown');
    expect(toTelegramLinkStatus(null, null)).toBe('unknown');
    expect(toTelegramLinkStatus('true', null)).toBe('unknown');
  });
});

describe('resolveNativeStartPath', () => {
  it('redirige la racine vers l’ERP en natif', () => {
    expect(resolveNativeStartPath(true, '/')).toBe(STAFF_APP_HOME_PATH);
    expect(resolveNativeStartPath(true, '')).toBe(STAFF_APP_HOME_PATH);
    expect(resolveNativeStartPath(true, '/index.html')).toBe(STAFF_APP_HOME_PATH);
  });

  it('respecte les autres chemins et ne touche jamais au web', () => {
    expect(resolveNativeStartPath(true, '/admin')).toBeNull();
    expect(resolveNativeStartPath(true, '/troc')).toBeNull();
    expect(resolveNativeStartPath(false, '/')).toBeNull();
  });
});
