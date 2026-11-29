import React from 'react';
import { useStaffEnrollment } from '../../../hooks/admin/useStaffEnrollment';
import StaffEnrollmentSplash from './StaffEnrollmentSplash';
import { IdentityStep, OtpStep, StoreStep, TutorialStep } from './StaffEnrollmentSteps';
import StaffLocaleToggle from './StaffLocaleToggle';
import { useStaffLocale } from '../../../hooks/useStaffLocale';

type StaffEnrollmentProps = {
  /** Fin du tuto : l'appelant marque l'appareil enrôlé et affiche l'ERP. */
  onFinished: () => void;
  /** Repli vers la connexion email + mot de passe (direction, dépannage). */
  onUseClassicLogin: () => void;
};

/** Enrôlement de l'app Android staff : splash, nom + numéro, code WhatsApp, boutique, tuto. */
const StaffEnrollment: React.FC<StaffEnrollmentProps> = ({ onFinished, onUseClassicLogin }) => {
  const e = useStaffEnrollment(onFinished);
  const { t } = useStaffLocale();
  const { step } = e.state;
  const showClassicLogin = step === 'identity' || step === 'otp';

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-black px-5 pb-6 pt-[max(1.5rem,env(safe-area-inset-top))] text-white">
      <div className="mx-auto flex w-full max-w-sm flex-1 flex-col">
        {step === 'splash' && <StaffEnrollmentSplash onDone={e.finishSplash} />}
        {step !== 'splash' && (
          <div className="mb-2 flex justify-end">
            <StaffLocaleToggle />
          </div>
        )}
        {step !== 'splash' && step !== 'tutorial' && (
          <div className="flex flex-1 flex-col justify-center">
            {step === 'identity' && <IdentityStep busy={e.busy} error={e.error} onSubmit={e.sendCode} />}
            {step === 'otp' && e.state.phone && (
              <OtpStep
                phone={e.state.phone}
                codeSentAt={e.state.codeSentAt}
                busy={e.busy}
                error={e.error}
                onSubmit={e.verifyCode}
                onResend={e.resendCode}
                onChangeNumber={e.changeNumber}
              />
            )}
            {step === 'store' && (
              <StoreStep
                staffName={e.state.staffName ?? ''}
                stores={e.state.stores}
                selectedStoreId={e.selectedStoreId}
                busy={e.busy}
                error={e.error}
                onSelect={e.setSelectedStoreId}
                onSubmit={e.confirmStore}
              />
            )}
          </div>
        )}
        {step === 'tutorial' && (
          <TutorialStep
            index={e.state.tutorialIndex}
            onNext={e.nextSlide}
            onPrev={e.prevSlide}
            onSkip={e.skipTutorial}
          />
        )}
        {showClassicLogin && (
          <button type="button" onClick={onUseClassicLogin} className="mt-6 text-center text-xs text-white/45 underline">
            {t('login.classic')}
          </button>
        )}
      </div>
    </div>
  );
};

export default StaffEnrollment;
