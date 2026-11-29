import React, { useEffect, useReducer, useRef, useState } from 'react';
import { ArrowLeft, Loader2, MessageCircle, Play, Store, Volume2, VolumeX } from 'lucide-react';
import { adminUi } from '../shared/adminUi';
import {
  OTP_LENGTH,
  TUTORIAL_SLIDES,
  formatCameroonPhone,
  isCompleteOtp,
  sanitizeOtpInput,
  secondsUntilResend,
  type EnrollStore,
} from '../../../utils/staffEnrollment';
import {
  STAFF_ONBOARDING_POSTER_PATH,
  STAFF_ONBOARDING_VIDEO_PATH,
  onboardingVideoReducer,
  publicAssetUrl,
} from '../../../utils/staffOnboardingVideo';

const ErrorLine: React.FC<{ error: string | null }> = ({ error }) =>
  error ? (
    <p role="alert" className="text-sm text-red-300">
      {error}
    </p>
  ) : null;

const SubmitButton: React.FC<{ busy: boolean; disabled?: boolean; children: React.ReactNode }> = ({
  busy,
  disabled,
  children,
}) => (
  <button type="submit" disabled={busy || disabled} className={`${adminUi.btnPrimary} w-full disabled:opacity-50`}>
    {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
    {children}
  </button>
);

/** Étape 1 : nom + numéro tels qu'enregistrés par la direction. */
export const IdentityStep: React.FC<{
  busy: boolean;
  error: string | null;
  onSubmit: (name: string, phone: string) => void;
}> = ({ busy, error, onSubmit }) => {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(name, phone);
      }}
    >
      <div>
        <h1 className="text-xl font-bold text-white">Connexion staff</h1>
        <p className={adminUi.muted}>Un code vous sera envoyé sur WhatsApp.</p>
      </div>
      <label className="block space-y-1">
        <span className={adminUi.label}>Votre nom</span>
        <input
          className={adminUi.input}
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoComplete="name"
          autoCapitalize="words"
          required
        />
      </label>
      <label className="block space-y-1">
        <span className={adminUi.label}>Numéro WhatsApp</span>
        <div className="flex items-center gap-2">
          <span className="text-sm text-white/60">+237</span>
          <input
            className={adminUi.input}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            inputMode="tel"
            autoComplete="tel-national"
            placeholder="6XX XX XX XX"
            required
          />
        </div>
      </label>
      <ErrorLine error={error} />
      <SubmitButton busy={busy}>
        <MessageCircle className="h-4 w-4" aria-hidden />
        Recevoir le code
      </SubmitButton>
    </form>
  );
};

/** Étape 2 : code à 6 chiffres reçu sur WhatsApp. */
export const OtpStep: React.FC<{
  phone: string;
  codeSentAt: number | null;
  busy: boolean;
  error: string | null;
  onSubmit: (code: string) => void;
  onResend: () => void;
  onChangeNumber: () => void;
}> = ({ phone, codeSentAt, busy, error, onSubmit, onResend, onChangeNumber }) => {
  const [code, setCode] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const wait = secondsUntilResend(codeSentAt, now);

  useEffect(() => {
    if (wait <= 0) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [wait]);

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(code);
      }}
    >
      <button type="button" onClick={onChangeNumber} className={`flex items-center gap-1 text-xs text-white/60 ${adminUi.focusRing}`}>
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> Changer de numéro
      </button>
      <div>
        <h1 className="text-xl font-bold text-white">Code WhatsApp</h1>
        <p className={adminUi.muted}>
          Si ce numéro est celui d’un membre du staff, un code a été envoyé au {formatCameroonPhone(phone)}.
        </p>
      </div>
      <input
        className={`${adminUi.input} text-center text-2xl tracking-[0.5em] font-mono`}
        value={code}
        onChange={(e) => setCode(sanitizeOtpInput(e.target.value))}
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={OTP_LENGTH}
        aria-label="Code à 6 chiffres"
        autoFocus
      />
      <ErrorLine error={error} />
      <SubmitButton busy={busy} disabled={!isCompleteOtp(code)}>
        Valider
      </SubmitButton>
      <button
        type="button"
        onClick={onResend}
        disabled={busy || wait > 0}
        className={`${adminUi.btnGhost} w-full disabled:opacity-50`}
      >
        {wait > 0 ? `Renvoyer le code dans ${wait} s` : 'Renvoyer le code'}
      </button>
    </form>
  );
};

/** Étape 3 : confirmer la boutique où l'on travaille. */
export const StoreStep: React.FC<{
  staffName: string;
  stores: EnrollStore[];
  selectedStoreId: string | null;
  busy: boolean;
  error: string | null;
  onSelect: (id: string) => void;
  onSubmit: () => void;
}> = ({ staffName, stores, selectedStoreId, busy, error, onSelect, onSubmit }) => (
  <form
    className="space-y-4"
    onSubmit={(e) => {
      e.preventDefault();
      onSubmit();
    }}
  >
    <div>
      <h1 className="text-xl font-bold text-white">Bonjour {staffName || 'et bienvenue'}</h1>
      <p className={adminUi.muted}>Dans quelle boutique travaillez-vous ?</p>
    </div>
    <div className="space-y-2" role="radiogroup" aria-label="Boutique">
      {stores.map((store) => {
        const active = store.id === selectedStoreId;
        return (
          <button
            key={store.id}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onSelect(store.id)}
            className={`flex w-full items-center gap-3 rounded-md border px-3 py-3 text-left ${adminUi.focusRing} ${
              active ? 'border-xeption-gold bg-xeption-gold/10' : 'border-white/15 bg-black/30'
            }`}
          >
            <Store className={`h-4 w-4 ${active ? 'text-xeption-gold' : 'text-white/50'}`} aria-hidden />
            <span className="text-sm text-white">{store.name}</span>
            {store.city && <span className="ml-auto text-xs text-white/50">{store.city}</span>}
          </button>
        );
      })}
      {stores.length === 0 && <p className={adminUi.muted}>Aucune boutique active : vous pourrez la choisir plus tard.</p>}
    </div>
    <ErrorLine error={error} />
    <SubmitButton busy={busy} disabled={stores.length > 0 && !selectedStoreId}>
      Confirmer
    </SubmitButton>
  </form>
);

type TutorialProps = {
  index: number;
  onNext: () => void;
  onPrev: () => void;
  onSkip: () => void;
};

/**
 * Étape 4 : vidéo d'onboarding (38 s, voix off). Lancée par un appui (Android bloque
 * l'autoplay avec son) ; à la fin, l'accueil Telegram existant prend le relais.
 * Vidéo illisible ou choix « Lire en texte » → écrans texte `TutorialSlides`.
 */
export const TutorialStep: React.FC<TutorialProps> = (props) => {
  const { onSkip } = props;
  const [mode, dispatch] = useReducer(onboardingVideoReducer, 'ready');
  const [muted, setMuted] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const base = import.meta.env.BASE_URL;

  if (mode === 'slides') return <TutorialSlides {...props} />;

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void video.play().catch(() => dispatch({ type: 'FAILED' }));
    else video.pause();
  };

  return (
    <div className="flex flex-1 flex-col">
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={() => dispatch({ type: 'SHOW_SLIDES' })}
          className={`text-xs text-white/60 underline ${adminUi.focusRing}`}
        >
          Lire en texte
        </button>
        <button type="button" onClick={onSkip} className={`text-xs text-white/60 ${adminUi.focusRing}`}>
          Passer
        </button>
      </div>
      <div className="relative mx-auto my-4 flex min-h-0 flex-1 items-center justify-center">
        <video
          ref={videoRef}
          src={publicAssetUrl(STAFF_ONBOARDING_VIDEO_PATH, base)}
          poster={publicAssetUrl(STAFF_ONBOARDING_POSTER_PATH, base)}
          playsInline
          preload="metadata"
          muted={muted}
          onClick={togglePlay}
          onPlay={() => dispatch({ type: 'PLAY' })}
          onPause={() => dispatch({ type: 'PAUSE' })}
          onEnded={onSkip}
          onError={() => dispatch({ type: 'FAILED' })}
          aria-label="Vidéo de présentation de Xeption Staff"
          className="max-h-[70vh] w-auto rounded-2xl bg-black"
        />
        {mode !== 'playing' && (
          <button
            type="button"
            onClick={togglePlay}
            tabIndex={-1}
            aria-hidden
            className="absolute inset-0 flex items-center justify-center rounded-2xl bg-black/40"
          >
            <span className="flex h-16 w-16 items-center justify-center rounded-full bg-xeption-gold text-black">
              <Play className="h-7 w-7" aria-hidden />
            </span>
          </button>
        )}
        <button
          type="button"
          onClick={() => setMuted((m) => !m)}
          aria-label={muted ? 'Activer le son' : 'Couper le son'}
          className={`absolute bottom-3 right-3 rounded-full bg-black/60 p-2 text-white ${adminUi.focusRing}`}
        >
          {muted ? <VolumeX className="h-5 w-5" aria-hidden /> : <Volume2 className="h-5 w-5" aria-hidden />}
        </button>
      </div>
      <button type="button" onClick={mode === 'playing' ? onSkip : togglePlay} className={`${adminUi.btnPrimary} w-full`}>
        {mode === 'playing' ? 'Continuer' : mode === 'paused' ? 'Reprendre' : 'Lancer la vidéo'}
      </button>
    </div>
  );
};

/** Repli texte : 4 écrans, même contenu que la vidéo. */
const TutorialSlides: React.FC<TutorialProps> = ({ index, onNext, onPrev, onSkip }) => {
  const slide = TUTORIAL_SLIDES[index];
  const isLast = index === TUTORIAL_SLIDES.length - 1;
  return (
    <div className="flex flex-1 flex-col">
      <div className="flex justify-end">
        <button type="button" onClick={onSkip} className={`text-xs text-white/60 ${adminUi.focusRing}`}>
          Passer
        </button>
      </div>
      <div className="flex flex-1 flex-col justify-center space-y-3" aria-live="polite">
        <p className={adminUi.label}>
          {index + 1} / {TUTORIAL_SLIDES.length}
        </p>
        <h1 className="text-2xl font-bold text-white">{slide.title}</h1>
        <p className={adminUi.body}>{slide.body}</p>
      </div>
      <div className="mb-4 flex justify-center gap-1.5" aria-hidden>
        {TUTORIAL_SLIDES.map((s, i) => (
          <span key={s.id} className={`h-1.5 rounded-full ${i === index ? 'w-6 bg-xeption-gold' : 'w-1.5 bg-white/25'}`} />
        ))}
      </div>
      <div className="flex gap-2">
        {index > 0 && (
          <button type="button" onClick={onPrev} className={`${adminUi.btnGhost} flex-1`}>
            Précédent
          </button>
        )}
        <button type="button" onClick={onNext} className={`${adminUi.btnPrimary} flex-1`}>
          {isLast ? 'Commencer' : 'Suivant'}
        </button>
      </div>
    </div>
  );
};
