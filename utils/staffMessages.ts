/**
 * Textes de l'app staff (enrôlement, tuto, accueil Telegram), FR et EN.
 * Le français définit les clés ; l'anglais est typé dessus : une clé oubliée ne compile pas.
 */
import { interpolate, type MessageParams, type StaffLocale } from './staffI18n';

const fr = {
  'login.classic': 'Se connecter avec email et mot de passe',

  'identity.title': 'Connexion staff',
  'identity.subtitle': 'Un code vous sera envoyé sur WhatsApp.',
  'identity.name': 'Votre nom',
  'identity.phone': 'Numéro WhatsApp',
  'identity.submit': 'Recevoir le code',

  'otp.changeNumber': 'Changer de numéro',
  'otp.title': 'Code WhatsApp',
  'otp.sentTo': 'Si ce numéro est celui d’un membre du staff, un code a été envoyé au {phone}.',
  'otp.inputLabel': 'Code à 6 chiffres',
  'otp.submit': 'Valider',
  'otp.resendIn': 'Renvoyer le code dans {seconds} s',
  'otp.resend': 'Renvoyer le code',

  'store.hello': 'Bonjour {name}',
  'store.helloAnonymous': 'Bonjour et bienvenue',
  'store.question': 'Dans quelle boutique travaillez-vous ?',
  'store.groupLabel': 'Boutique',
  'store.none': 'Aucune boutique active : vous pourrez la choisir plus tard.',
  'store.submit': 'Confirmer',
  'store.mismatchTitle': 'Boutique notée',
  'store.mismatchBody': 'La direction verra que vous travaillez dans une autre boutique que prévu.',

  'tutorial.readAsText': 'Lire en texte',
  'tutorial.skip': 'Passer',
  'tutorial.videoLabel': 'Vidéo de présentation de Xeption Staff',
  'tutorial.mute': 'Couper le son',
  'tutorial.unmute': 'Activer le son',
  'tutorial.continue': 'Continuer',
  'tutorial.resume': 'Reprendre',
  'tutorial.play': 'Lancer la vidéo',
  'tutorial.prev': 'Précédent',
  'tutorial.next': 'Suivant',
  'tutorial.start': 'Commencer',

  'welcome.title': 'Bienvenue {name}',
  'welcome.intro':
    "Le quotidien (ventes, caisse, stock, alertes) se fait sur le bot Telegram. Cette app sert pour la photo, l'impression et le terrain.",
  'welcome.installTelegram': '1. Installez Telegram sur ce téléphone.',
  'welcome.installTelegramCta': 'Installer Telegram',
  'welcome.linkBot': 'Liez votre compte au bot Xeption.',
  'welcome.linked': 'Compte Telegram lié',
  'welcome.opening': 'Ouverture…',
  'welcome.joinBot': 'Rejoindre le bot',
  'welcome.joinGroup': "Rejoignez le groupe de l'équipe.",
  'welcome.joinGroupCta': 'Rejoindre le groupe staff',
  'welcome.camera': "Vérifiez l'appareil photo (autorisation Android).",
  'welcome.cameraCta': "Tester l'appareil photo",
  'welcome.cameraPreview': 'Photo de test',
  'welcome.finish': 'Terminer',
  'welcome.later': 'Plus tard',
  'welcome.telegramOpenedTitle': 'Telegram ouvert',
  'welcome.telegramOpenedBody': 'Le lien est valable 10 minutes, une seule fois.',
  'welcome.errorLink': 'Association Telegram impossible.',
  'welcome.errorCamera': 'Appareil photo indisponible.',
  'welcome.errorPlayStore': 'Play Store indisponible.',
  'welcome.errorGroup': 'Lien du groupe indisponible.',

  'banner.notLinked': 'Compte Telegram non lié : les alertes et la caisse passent par le bot.',
  'banner.linkNow': 'Lier maintenant',
};

export type StaffMessageKey = keyof typeof fr;

const en: Record<StaffMessageKey, string> = {
  'login.classic': 'Sign in with email and password',

  'identity.title': 'Staff sign-in',
  'identity.subtitle': 'We will send you a code on WhatsApp.',
  'identity.name': 'Your name',
  'identity.phone': 'WhatsApp number',
  'identity.submit': 'Get the code',

  'otp.changeNumber': 'Change number',
  'otp.title': 'WhatsApp code',
  'otp.sentTo': 'If this number belongs to a staff member, a code was sent to {phone}.',
  'otp.inputLabel': '6-digit code',
  'otp.submit': 'Confirm',
  'otp.resendIn': 'Resend the code in {seconds} s',
  'otp.resend': 'Resend the code',

  'store.hello': 'Hello {name}',
  'store.helloAnonymous': 'Hello and welcome',
  'store.question': 'Which store do you work in?',
  'store.groupLabel': 'Store',
  'store.none': 'No active store: you can choose it later.',
  'store.submit': 'Confirm',
  'store.mismatchTitle': 'Store noted',
  'store.mismatchBody': 'Management will see that you work in a different store than planned.',

  'tutorial.readAsText': 'Read as text',
  'tutorial.skip': 'Skip',
  'tutorial.videoLabel': 'Xeption Staff introduction video',
  'tutorial.mute': 'Mute',
  'tutorial.unmute': 'Unmute',
  'tutorial.continue': 'Continue',
  'tutorial.resume': 'Resume',
  'tutorial.play': 'Play the video',
  'tutorial.prev': 'Back',
  'tutorial.next': 'Next',
  'tutorial.start': 'Get started',

  'welcome.title': 'Welcome {name}',
  'welcome.intro':
    'Day-to-day work (sales, cash desk, stock, alerts) happens in the Telegram bot. This app is for photos, printing and the field.',
  'welcome.installTelegram': '1. Install Telegram on this phone.',
  'welcome.installTelegramCta': 'Install Telegram',
  'welcome.linkBot': 'Link your account to the Xeption bot.',
  'welcome.linked': 'Telegram account linked',
  'welcome.opening': 'Opening…',
  'welcome.joinBot': 'Join the bot',
  'welcome.joinGroup': 'Join the team group.',
  'welcome.joinGroupCta': 'Join the staff group',
  'welcome.camera': 'Check the camera (Android permission).',
  'welcome.cameraCta': 'Test the camera',
  'welcome.cameraPreview': 'Test photo',
  'welcome.finish': 'Done',
  'welcome.later': 'Later',
  'welcome.telegramOpenedTitle': 'Telegram opened',
  'welcome.telegramOpenedBody': 'The link is valid for 10 minutes, once.',
  'welcome.errorLink': 'Could not link Telegram.',
  'welcome.errorCamera': 'Camera unavailable.',
  'welcome.errorPlayStore': 'Play Store unavailable.',
  'welcome.errorGroup': 'Group link unavailable.',

  'banner.notLinked': 'Telegram account not linked: alerts and the cash desk go through the bot.',
  'banner.linkNow': 'Link now',
};

export const STAFF_MESSAGES: Record<StaffLocale, Record<StaffMessageKey, string>> = { fr, en };

export const translateStaff = (locale: StaffLocale, key: StaffMessageKey, params?: MessageParams): string =>
  interpolate(STAFF_MESSAGES[locale][key] ?? fr[key], params);
