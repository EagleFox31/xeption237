/**
 * Règles pures de l'enrôlement de l'app Android staff (front).
 *
 * Parcours : splash → identité (nom + numéro) → code WhatsApp → boutique → tuto → app.
 * Aucun accès réseau ni natif ici : stockage, horloge et aléa sont injectés.
 * Le serveur a sa propre copie des règles de numéro (`supabase/functions/_shared/staffEnrollment.ts`) :
 * pas d'import croisé Vite ↔ Deno.
 */
import type { StaffLocale } from './staffI18n';

export const OTP_LENGTH = 6;
/** Doit rester aligné sur `OTP_RESEND_COOLDOWN_MS` côté Edge Function. */
export const RESEND_COOLDOWN_MS = 60_000;
/** Durée de l'animation du « X » au démarrage (raccourcie si mouvement réduit). */
export const SPLASH_DURATION_MS = 1_600;
export const SPLASH_REDUCED_MOTION_MS = 400;

/** Version envoyée au serveur : aligner sur `versionName` (android/app/build.gradle). */
export const STAFF_APP_VERSION = '1.0';

const STORAGE_PREFIX ='xeption.staffApp.';
/** Identifiant stable de l'installation (le WebView Capacitor persiste localStorage). */
export const DEVICE_ID_KEY = `${STORAGE_PREFIX}deviceId.v1`;
/** Posé à la fin du tuto : tant qu'il manque, l'enrôlement garde la main même si une session existe. */
export const ENROLLED_KEY = `${STORAGE_PREFIX}enrolled.v1`;

export type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const CAMEROON_PREFIX = '+237';
const CAMEROON_NATIONAL_RE = /^[26]\d{8}$/;

/** Numéro saisi librement → E.164 camerounais, sinon `null` (même règle que le serveur). */
export const normalizeCameroonPhone = (raw: string): string | null => {
  let digits = raw.replace(/[\s.\-()/]/g, '');
  if (digits.startsWith('+')) digits = digits.slice(1);
  else if (digits.startsWith('00')) digits = digits.slice(2);
  if (!/^\d+$/.test(digits)) return null;
  if (digits.length === 12 && digits.startsWith('237')) digits = digits.slice(3);
  return CAMEROON_NATIONAL_RE.test(digits) ? `${CAMEROON_PREFIX}${digits}` : null;
};

/** `+237690000001` → `+237 6 90 00 00 01` (affichage seulement). */
export const formatCameroonPhone = (e164: string): string => {
  const national = e164.startsWith(CAMEROON_PREFIX) ? e164.slice(CAMEROON_PREFIX.length) : e164;
  if (national.length !== 9) return e164;
  return `${CAMEROON_PREFIX} ${national[0]} ${national.slice(1, 3)} ${national.slice(3, 5)} ${national.slice(5, 7)} ${national.slice(7)}`;
};

export const isCompleteOtp = (code: string): boolean => new RegExp(`^\\d{${OTP_LENGTH}}$`).test(code);

/** Garde les chiffres seulement (collage d'un SMS/WhatsApp, autofill). */
export const sanitizeOtpInput = (raw: string): string => raw.replace(/\D/g, '').slice(0, OTP_LENGTH);

export const secondsUntilResend = (sentAt: number | null, now: number): number =>
  sentAt == null ? 0 : Math.max(0, Math.ceil((sentAt + RESEND_COOLDOWN_MS - now) / 1000));

export const getOrCreateDeviceId = (storage: KeyValueStorage, makeId: () => string): string => {
  const existing = storage.getItem(DEVICE_ID_KEY);
  if (existing && /^[A-Za-z0-9-]{8,64}$/.test(existing)) return existing;
  const id = makeId();
  storage.setItem(DEVICE_ID_KEY, id);
  return id;
};

export const isEnrolled = (storage: KeyValueStorage): boolean => storage.getItem(ENROLLED_KEY) === '1';
export const markEnrolled = (storage: KeyValueStorage): void => storage.setItem(ENROLLED_KEY, '1');
export const clearEnrolled = (storage: KeyValueStorage): void => storage.removeItem(ENROLLED_KEY);

/**
 * Garde de démarrage de l'app native : l'enrôlement s'affiche tant que l'appareil
 * n'est pas enrôlé OU qu'aucune session n'existe. Il reste affiché quand la
 * session apparaît en cours de route (après le code), jusqu'à la fin du tuto.
 */
export const shouldShowEnrollment = (input: { isNative: boolean; enrolled: boolean; hasSession: boolean }): boolean =>
  input.isNative && (!input.enrolled || !input.hasSession);

export type EnrollStore = { id: string; code: string | null; name: string; city: string | null };

export type EnrollmentStep = 'splash' | 'identity' | 'otp' | 'store' | 'tutorial' | 'done';

export type EnrollmentState = {
  step: EnrollmentStep;
  phone: string | null;
  codeSentAt: number | null;
  staffName: string | null;
  currentStoreId: string | null;
  stores: EnrollStore[];
  tutorialIndex: number;
};

export type EnrollmentAction =
  | { type: 'SPLASH_DONE' }
  | { type: 'CODE_SENT'; phone: string; at: number }
  | { type: 'CHANGE_NUMBER' }
  | { type: 'CODE_VERIFIED'; staffName: string; storeId: string | null; stores: EnrollStore[] }
  | { type: 'STORE_CONFIRMED' }
  | { type: 'TUTORIAL_NEXT' }
  | { type: 'TUTORIAL_PREV' }
  | { type: 'TUTORIAL_SKIP' };

export const initialEnrollmentState: EnrollmentState = {
  step: 'splash',
  phone: null,
  codeSentAt: null,
  staffName: null,
  currentStoreId: null,
  stores: [],
  tutorialIndex: 0,
};

export type TutorialSlide = { id: string; title: string; body: string };

/** Contenu du tuto. Le lien Telegram est géré ensuite par l'accueil existant (`StaffAppWelcome`). */
export const TUTORIAL_SLIDES: readonly TutorialSlide[] = [
  {
    id: 'welcome',
    title: 'Bienvenue dans Xeption Staff',
    body: "Ventes, caisse, troc et commandes : tout l'ERP de la boutique dans votre poche.",
  },
  {
    id: 'cash',
    title: 'Caisse et dettes',
    body: 'Enregistrez chaque encaissement et chaque dette au moment où ils arrivent. Le bilan du soir se fait tout seul.',
  },
  {
    id: 'unlock',
    title: 'Codes de déblocage',
    body: "Pour un téléphone vendu à crédit, le code de déblocage se demande depuis l'app. Jamais par message privé.",
  },
  {
    id: 'telegram',
    title: 'Restez prévenu',
    body: "Liez votre Telegram à l'écran suivant : alertes de commande, rappels et groupe de l'équipe.",
  },
];

const TUTORIAL_SLIDES_EN: readonly TutorialSlide[] = [
  {
    id: 'welcome',
    title: 'Welcome to Xeption Staff',
    body: 'Sales, cash desk, trade-ins and orders: the whole store ERP in your pocket.',
  },
  {
    id: 'cash',
    title: 'Cash desk and debts',
    body: 'Record every payment and every debt as it happens. The evening report builds itself.',
  },
  {
    id: 'unlock',
    title: 'Unlock codes',
    body: 'For a phone sold on credit, request the unlock code from the app. Never by private message.',
  },
  {
    id: 'telegram',
    title: 'Stay informed',
    body: 'Link your Telegram on the next screen: order alerts, reminders and the team group.',
  },
];

/** Écrans du tuto dans la langue choisie (mêmes ids et même nombre dans toutes les langues). */
export const tutorialSlides = (locale: StaffLocale = 'fr'): readonly TutorialSlide[] =>
  locale === 'en' ? TUTORIAL_SLIDES_EN : TUTORIAL_SLIDES;

/** Transitions de l'enrôlement. Toute action hors de son étape est ignorée (double clic, retour tardif). */
export const enrollmentReducer = (state: EnrollmentState, action: EnrollmentAction): EnrollmentState => {
  switch (action.type) {
    case 'SPLASH_DONE':
      return state.step === 'splash' ? { ...state, step: 'identity' } : state;
    case 'CODE_SENT':
      return state.step === 'identity' || state.step === 'otp'
        ? { ...state, step: 'otp', phone: action.phone, codeSentAt: action.at }
        : state;
    case 'CHANGE_NUMBER':
      return state.step === 'otp' ? { ...state, step: 'identity', codeSentAt: null } : state;
    case 'CODE_VERIFIED':
      return state.step === 'otp'
        ? {
            ...state,
            step: 'store',
            staffName: action.staffName,
            currentStoreId: action.storeId,
            stores: action.stores,
          }
        : state;
    case 'STORE_CONFIRMED':
      return state.step === 'store' ? { ...state, step: 'tutorial', tutorialIndex: 0 } : state;
    case 'TUTORIAL_NEXT': {
      if (state.step !== 'tutorial') return state;
      const next = state.tutorialIndex + 1;
      return next >= TUTORIAL_SLIDES.length ? { ...state, step: 'done' } : { ...state, tutorialIndex: next };
    }
    case 'TUTORIAL_PREV':
      return state.step === 'tutorial' ? { ...state, tutorialIndex: Math.max(0, state.tutorialIndex - 1) } : state;
    case 'TUTORIAL_SKIP':
      return state.step === 'tutorial' ? { ...state, step: 'done' } : state;
    default:
      return state;
  }
};

/** Boutique proposée par défaut : celle du staff si elle est active, sinon la seule active, sinon aucune. */
export const defaultStoreSelection = (currentStoreId: string | null, stores: EnrollStore[]): string | null => {
  if (currentStoreId && stores.some((s) => s.id === currentStoreId)) return currentStoreId;
  return stores.length === 1 ? stores[0].id : null;
};

const ERROR_MESSAGES: Record<string, string> = {
  invalid_phone: 'Numéro invalide. Saisissez un numéro camerounais à 9 chiffres.',
  invalid_name: 'Saisissez votre nom tel que la direction l’a enregistré.',
  invalid_code: 'Le code contient 6 chiffres.',
  invalid_or_expired: 'Code incorrect ou expiré. Demandez un nouveau code.',
  account_disabled: 'Ce compte est désactivé. Voyez avec la direction.',
  device_revoked: 'Cet appareil a été retiré par la direction.',
  invalid_store: 'Cette boutique n’est plus disponible. Choisissez-en une autre.',
  rate_limited: 'Trop de tentatives. Réessayez dans quelques minutes.',
  staff_not_found: 'Profil staff introuvable. Voyez avec la direction.',
};

const ERROR_MESSAGES_EN: Record<string, string> = {
  invalid_phone: 'Invalid number. Enter a 9-digit Cameroon number.',
  invalid_name: 'Enter your name as management registered it.',
  invalid_code: 'The code has 6 digits.',
  invalid_or_expired: 'Wrong or expired code. Request a new code.',
  account_disabled: 'This account is disabled. Please check with management.',
  device_revoked: 'This device was removed by management.',
  invalid_store: 'This store is no longer available. Choose another one.',
  rate_limited: 'Too many attempts. Try again in a few minutes.',
  staff_not_found: 'Staff profile not found. Please check with management.',
};

export const DEFAULT_ERROR_MESSAGE = 'Connexion impossible pour l’instant. Vérifiez votre réseau et réessayez.';
const DEFAULT_ERROR_MESSAGE_EN = 'Cannot connect right now. Check your network and try again.';

export const enrollmentErrorMessage = (code: string | null | undefined, locale: StaffLocale = 'fr'): string => {
  const [messages, fallback] =
    locale === 'en' ? [ERROR_MESSAGES_EN, DEFAULT_ERROR_MESSAGE_EN] : [ERROR_MESSAGES, DEFAULT_ERROR_MESSAGE];
  return (code && messages[code]) || fallback;
};
