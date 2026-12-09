/**
 * Lock-Pay — téléchargement de l'app cliente (APK) via QR dans le bot Telegram.
 *
 * Logique PURE et testable (aucun import runtime Deno/esm, à l'image de `lockPayEnroll.ts`) :
 * l'URL par défaut de l'APK et la légende neutre postée sous le QR. La génération de l'image
 * QR (dépend de `qrcode` esm.sh) vit dans `./lockPayQr.ts` ; l'envoi Telegram vit dans le routeur.
 *
 * Config (Agnostic/Reusable) : l'URL est surchargeable par l'env `LOCK_PAY_APK_URL` côté bot — on
 * pourra ainsi basculer du build DEBUG vers l'APK release SIGNÉ à la même place, sans toucher au code.
 */

/**
 * URL stable, publique, HTTPS de l'APK Lock-Pay.
 *
 * Build RELEASE signé 0.2.9 (versionCode 12) — aligné sur la release active `lock_pay.app_release`
 * annoncée par `device_heartbeat`. Transition depuis un ancien build DEBUG = désinstallation manuelle
 * unique (signatures différentes), pré-prod. Pour changer d'URL sans redéploiement : env `LOCK_PAY_APK_URL`.
 */
export const LOCK_PAY_APK_URL_DEFAULT =
  "https://sync.flux.trigenys.com/releases/lockpay/lockpay-release.apk";

/** Callback inline du bouton « Télécharger l'app » (routé dans telegram-bot-entry). */
export const LOCK_PAY_APP_DOWNLOAD_CB = "nav:lp_app";

/**
 * Libellé de version lisible à afficher sous le QR, dérivé de la release active
 * `lock_pay.app_release` (même source que `device_heartbeat`). Les deux champs sont optionnels :
 * - version_name + version_code → « 0.2.9 (build 12) »
 * - version_name seul           → « 0.2.9 »
 * - version_code seul           → « build 12 »
 * - aucun des deux              → null (la légende omet alors la ligne version)
 */
export function formatReleaseVersionLabel(
  versionName?: string | null,
  versionCode?: number | null,
): string | null {
  const name = (versionName ?? "").trim();
  const code =
    typeof versionCode === "number" && Number.isFinite(versionCode) ? versionCode : null;
  if (name && code !== null) return `${name} (build ${code})`;
  if (name) return name;
  if (code !== null) return `build ${code}`;
  return null;
}

/**
 * Légende postée sous le QR : version publiée + étapes d'installation + rappel « sources inconnues »
 * + URL cliquable. Ne contient aucune donnée sensible (l'URL est publique par conception).
 * `escapeHtml` est injecté pour neutraliser URL/version mal formées avant affichage HTML Telegram.
 * `versionLabel` null/vide → ligne version omise (la légende reste correcte).
 */
export function buildAppDownloadCaption(
  url: string,
  escapeHtml: (value: string) => string = (v) => v,
  versionLabel?: string | null,
): string {
  const version = (versionLabel ?? "").trim();
  const versionLine = version ? `🏷️ <b>Version ${escapeHtml(version)}</b>\n\n` : "";
  return (
    "📲 <b>Installer l'app Lock-Pay</b>\n\n" +
    versionLine +
    "1. Sur le téléphone à équiper, scannez ce QR (ou ouvrez le lien ci-dessous).\n" +
    "2. À l'installation, autorisez les <b>sources inconnues</b> si Android le demande.\n\n" +
    `🔗 ${escapeHtml(url)}`
  );
}
