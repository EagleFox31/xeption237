import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { Camera, CheckCircle2, Download, Send, Users } from 'lucide-react';
import { adminUi } from '../shared/adminUi';
import { openExternalUrl, openTelegramInPlayStore, takeStaffPhoto } from '../../../services/nativeBridge';
import { notifyError, notifyInfo } from '../../../utils/notify';
import type { TelegramLinkStatus } from '../../../utils/staffAppOnboarding';
import { useStaffLocale } from '../../../hooks/useStaffLocale';
import StaffLocaleToggle from './StaffLocaleToggle';

type StaffAppWelcomeProps = {
  displayName: string;
  telegramInstalled: boolean | null;
  linkStatus: TelegramLinkStatus;
  staffGroupInviteLink: string | null;
  isLinking: boolean;
  onJoinBot: () => Promise<void>;
  onDone: () => void;
};

const errorMessage = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

/**
 * Accueil du premier lancement de l'app Android : l'app complète le bot Telegram,
 * elle ne le remplace pas. Trois étapes : installer Telegram, lier son compte au
 * bot, rejoindre le groupe staff ; plus un test de l'appareil photo.
 */
const StaffAppWelcome: React.FC<StaffAppWelcomeProps> = ({
  displayName,
  telegramInstalled,
  linkStatus,
  staffGroupInviteLink,
  isLinking,
  onJoinBot,
  onDone,
}) => {
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const { t } = useStaffLocale();

  const run = (action: () => Promise<void>, fallback: string) => () => {
    action().catch((error: unknown) => notifyError(errorMessage(error, fallback)));
  };

  const joinBot = run(async () => {
    await onJoinBot();
    notifyInfo(t('welcome.telegramOpenedTitle'), t('welcome.telegramOpenedBody'));
  }, t('welcome.errorLink'));

  const testCamera = run(async () => {
    const preview = await takeStaffPhoto();
    if (preview) setPhotoPreview(preview);
  }, t('welcome.errorCamera'));

  const isLinked = linkStatus === 'linked';

  // Portail vers body : <main> (relative z-10) piégerait le z-index sous la barre du bas mobile.
  return createPortal(
    <div
      className="fixed inset-0 z-[70] bg-black/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-3"
      role="dialog"
      aria-modal="true"
      aria-labelledby="staff-app-welcome-title"
    >
      <div className={`${adminUi.surface} w-full max-w-md max-h-[92dvh] overflow-y-auto p-5 space-y-4`}>
        <div>
          <div className="flex items-start justify-between gap-3">
            <h2 id="staff-app-welcome-title" className="text-lg font-bold text-white">
              {t('welcome.title', { name: displayName })}
            </h2>
            <StaffLocaleToggle className="shrink-0" />
          </div>
          <p className={adminUi.muted}>{t('welcome.intro')}</p>
        </div>

        <ol className="space-y-3">
          {telegramInstalled === false && (
            <li className={adminUi.hintCard}>
              <p className={adminUi.body}>{t('welcome.installTelegram')}</p>
              <button type="button" className={`${adminUi.btnGhost} mt-2 w-full`} onClick={run(openTelegramInPlayStore, t('welcome.errorPlayStore'))}>
                <Download className="w-4 h-4" /> {t('welcome.installTelegramCta')}
              </button>
            </li>
          )}

          <li className={adminUi.hintCard}>
            <p className={adminUi.body}>{t('welcome.linkBot')}</p>
            {isLinked ? (
              <p className="mt-2 flex items-center gap-2 text-sm text-emerald-400">
                <CheckCircle2 className="w-4 h-4" /> {t('welcome.linked')}
              </p>
            ) : (
              <button type="button" className={`${adminUi.btnPrimary} mt-2 w-full`} onClick={joinBot} disabled={isLinking}>
                <Send className="w-4 h-4" /> {isLinking ? t('welcome.opening') : t('welcome.joinBot')}
              </button>
            )}
          </li>

          {staffGroupInviteLink && (
            <li className={adminUi.hintCard}>
              <p className={adminUi.body}>{t('welcome.joinGroup')}</p>
              <button
                type="button"
                className={`${adminUi.btnGhost} mt-2 w-full`}
                onClick={run(() => openExternalUrl(staffGroupInviteLink), t('welcome.errorGroup'))}
              >
                <Users className="w-4 h-4" /> {t('welcome.joinGroupCta')}
              </button>
            </li>
          )}

          <li className={adminUi.hintCard}>
            <p className={adminUi.body}>{t('welcome.camera')}</p>
            <button type="button" className={`${adminUi.btnGhost} mt-2 w-full`} onClick={testCamera}>
              <Camera className="w-4 h-4" /> {t('welcome.cameraCta')}
            </button>
            {photoPreview && (
              <img src={photoPreview} alt={t('welcome.cameraPreview')} className="mt-2 w-24 h-24 object-cover rounded-md border border-white/15" />
            )}
          </li>
        </ol>

        <button type="button" className={`${adminUi.btnGhost} w-full`} onClick={onDone}>
          {isLinked ? t('welcome.finish') : t('welcome.later')}
        </button>
      </div>
    </div>,
    document.body,
  );
};

export default StaffAppWelcome;
