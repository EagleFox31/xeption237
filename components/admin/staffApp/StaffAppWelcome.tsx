import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { Camera, CheckCircle2, Download, Send, Users } from 'lucide-react';
import { adminUi } from '../shared/adminUi';
import { openExternalUrl, openTelegramInPlayStore, takeStaffPhoto } from '../../../services/nativeBridge';
import { notifyError, notifyInfo } from '../../../utils/notify';
import type { TelegramLinkStatus } from '../../../utils/staffAppOnboarding';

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

  const run = (action: () => Promise<void>, fallback: string) => () => {
    action().catch((error: unknown) => notifyError(errorMessage(error, fallback)));
  };

  const joinBot = run(async () => {
    await onJoinBot();
    notifyInfo('Telegram ouvert', 'Le lien est valable 10 minutes, une seule fois.');
  }, 'Association Telegram impossible.');

  const testCamera = run(async () => {
    const preview = await takeStaffPhoto();
    if (preview) setPhotoPreview(preview);
  }, 'Appareil photo indisponible.');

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
          <h2 id="staff-app-welcome-title" className="text-lg font-bold text-white">
            Bienvenue {displayName}
          </h2>
          <p className={adminUi.muted}>
            Le quotidien (ventes, caisse, stock, alertes) se fait sur le bot Telegram. Cette app sert pour la
            photo, l'impression et le terrain.
          </p>
        </div>

        <ol className="space-y-3">
          {telegramInstalled === false && (
            <li className={adminUi.hintCard}>
              <p className={adminUi.body}>1. Installez Telegram sur ce téléphone.</p>
              <button type="button" className={`${adminUi.btnGhost} mt-2 w-full`} onClick={run(openTelegramInPlayStore, 'Play Store indisponible.')}>
                <Download className="w-4 h-4" /> Installer Telegram
              </button>
            </li>
          )}

          <li className={adminUi.hintCard}>
            <p className={adminUi.body}>Liez votre compte au bot Xeption.</p>
            {isLinked ? (
              <p className="mt-2 flex items-center gap-2 text-sm text-emerald-400">
                <CheckCircle2 className="w-4 h-4" /> Compte Telegram lié
              </p>
            ) : (
              <button type="button" className={`${adminUi.btnPrimary} mt-2 w-full`} onClick={joinBot} disabled={isLinking}>
                <Send className="w-4 h-4" /> {isLinking ? 'Ouverture…' : 'Rejoindre le bot'}
              </button>
            )}
          </li>

          {staffGroupInviteLink && (
            <li className={adminUi.hintCard}>
              <p className={adminUi.body}>Rejoignez le groupe de l'équipe.</p>
              <button
                type="button"
                className={`${adminUi.btnGhost} mt-2 w-full`}
                onClick={run(() => openExternalUrl(staffGroupInviteLink), 'Lien du groupe indisponible.')}
              >
                <Users className="w-4 h-4" /> Rejoindre le groupe staff
              </button>
            </li>
          )}

          <li className={adminUi.hintCard}>
            <p className={adminUi.body}>Vérifiez l'appareil photo (autorisation Android).</p>
            <button type="button" className={`${adminUi.btnGhost} mt-2 w-full`} onClick={testCamera}>
              <Camera className="w-4 h-4" /> Tester l'appareil photo
            </button>
            {photoPreview && (
              <img src={photoPreview} alt="Photo de test" className="mt-2 w-24 h-24 object-cover rounded-md border border-white/15" />
            )}
          </li>
        </ol>

        <button type="button" className={`${adminUi.btnGhost} w-full`} onClick={onDone}>
          {isLinked ? 'Terminer' : 'Plus tard'}
        </button>
      </div>
    </div>,
    document.body,
  );
};

export default StaffAppWelcome;
