import React, { useEffect, useState } from 'react';
import { ArrowLeft, Loader2, MessageCircle, Store } from 'lucide-react';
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

/** Étape 4 : tutoriel en 4 écrans ; l'accueil Telegram existant prend ensuite le relais. */
export const TutorialStep: React.FC<{
  index: number;
  onNext: () => void;
  onPrev: () => void;
  onSkip: () => void;
}> = ({ index, onNext, onPrev, onSkip }) => {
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
