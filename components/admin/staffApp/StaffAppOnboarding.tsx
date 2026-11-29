import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { adminUi } from '../shared/adminUi';
import { useStaffAppOnboarding } from '../../../hooks/admin/useStaffAppOnboarding';
import StaffAppWelcome from './StaffAppWelcome';
import { useStaffLocale } from '../../../hooks/useStaffLocale';

type StaffAppOnboardingProps = {
  staffId: string | null | undefined;
  displayName: string;
};

/**
 * Point de montage unique de l'accueil de l'app Android staff et du bandeau
 * « compte Telegram non lié ». Ne rend rien dans le navigateur.
 */
const StaffAppOnboarding: React.FC<StaffAppOnboardingProps> = ({ staffId, displayName }) => {
  const onboarding = useStaffAppOnboarding(staffId);
  const { t } = useStaffLocale();
  if (!onboarding.isNative) return null;

  return (
    <>
      {onboarding.welcomeVisible && (
        <StaffAppWelcome
          displayName={displayName}
          telegramInstalled={onboarding.telegramInstalled}
          linkStatus={onboarding.linkStatus}
          staffGroupInviteLink={onboarding.staffGroupInviteLink}
          isLinking={onboarding.isLinking}
          onJoinBot={onboarding.joinBot}
          onDone={onboarding.completeWelcome}
        />
      )}
      {onboarding.bannerVisible && (
        <button
          type="button"
          onClick={onboarding.reopenWelcome}
          className={`w-full mb-3 flex items-center gap-2 rounded-md border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-left text-sm text-amber-200 ${adminUi.focusRing}`}
        >
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>
            {t('banner.notLinked')} <u>{t('banner.linkNow')}</u>
          </span>
        </button>
      )}
    </>
  );
};

export default StaffAppOnboarding;
