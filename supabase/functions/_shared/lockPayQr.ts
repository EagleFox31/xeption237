/**
 * Lock-Pay — génération d'images QR (PNG) côté Edge/bot (Deno).
 *
 * Frontière d'exécution : ce module importe `qrcode` depuis esm.sh — il est donc réservé au runtime
 * Deno (Edge Functions / telegram-bot-entry) et NE doit PAS être importé par du code Node/Vitest.
 * La logique pure et testable reste dans les modules sans import distant (`lockPayApp.ts`, etc.).
 *
 * Réutilisé par l'enrôlement (QR de provisioning PROV1, secret dans les pixels) ET par le bouton de
 * téléchargement de l'app (QR d'une URL publique). Source unique → pas de `dataUrlToBytes` dupliqué.
 */
import { toDataURL as qrToDataURL } from "https://esm.sh/qrcode@1.5.4";

/** Décode une data-URL `data:image/png;base64,…` en octets. */
export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const base64 = (dataUrl.split(",")[1] ?? "");
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** Octets PNG d'un QR encodant `text`. EC niveau M, marge 2, 512 px (défauts du projet). */
export async function qrPngBytes(
  text: string,
  opts: { width?: number; margin?: number; errorCorrectionLevel?: "L" | "M" | "Q" | "H" } = {},
): Promise<Uint8Array> {
  const dataUrl: string = await qrToDataURL(text, {
    margin: opts.margin ?? 2,
    width: opts.width ?? 512,
    errorCorrectionLevel: opts.errorCorrectionLevel ?? "M",
  });
  return dataUrlToBytes(dataUrl);
}
