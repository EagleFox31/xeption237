/**
 * Vidéo d'onboarding de l'app staff (source : `docs/media/onboarding-video/`).
 *
 * Android WebView refuse la lecture automatique avec le son : la vidéo démarre
 * sur un appui explicite. Si elle ne se lit pas (fichier absent, codec), on
 * retombe sur les écrans texte `TUTORIAL_SLIDES`, qui restent la référence.
 */
import type { StaffLocale } from './staffI18n';

export const STAFF_ONBOARDING_VIDEO_PATH = 'media/staff-onboarding.mp4';
export const STAFF_ONBOARDING_POSTER_PATH = 'media/staff-onboarding-poster.jpg';

/** Une vidéo par langue (voix et textes à l'écran traduits) ; le français reste la référence. */
const ONBOARDING_MEDIA: Record<StaffLocale, { video: string; poster: string }> = {
  fr: { video: STAFF_ONBOARDING_VIDEO_PATH, poster: STAFF_ONBOARDING_POSTER_PATH },
  en: { video: 'media/staff-onboarding-en.mp4', poster: 'media/staff-onboarding-poster-en.jpg' },
};

export const onboardingMedia = (locale: StaffLocale = 'fr') => ONBOARDING_MEDIA[locale] ?? ONBOARDING_MEDIA.fr;

/** Préfixe un chemin de `public/` avec la base Vite (`/` en web, `./` possible en Capacitor). */
export const publicAssetUrl = (path: string, base = '/'): string =>
  `${base.endsWith('/') ? base : `${base}/`}${path.replace(/^\/+/, '')}`;

export type OnboardingVideoMode = 'ready' | 'playing' | 'paused' | 'slides';

export type OnboardingVideoEvent =
  | { type: 'PLAY' }
  | { type: 'PAUSE' }
  | { type: 'FAILED' }
  | { type: 'SHOW_SLIDES' };

/** Transitions du lecteur. Une fois sur les écrans texte, on y reste (pas de va-et-vient). */
export const onboardingVideoReducer = (
  mode: OnboardingVideoMode,
  event: OnboardingVideoEvent,
): OnboardingVideoMode => {
  if (mode === 'slides') return mode;
  switch (event.type) {
    case 'PLAY':
      return 'playing';
    case 'PAUSE':
      return mode === 'playing' ? 'paused' : mode;
    case 'FAILED':
    case 'SHOW_SLIDES':
      return 'slides';
    default:
      return mode;
  }
};
