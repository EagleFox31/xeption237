/**
 * Telegram Bot — Lock-Pay : génération d'un code de déblocage hors ligne pour un appareil
 * vendu à crédit. Surface réservée à la Direction (le gate de rang est fait côté routeur).
 *
 * Frontière de sécurité (moindre privilège) : ce module NE déchiffre JAMAIS le `device_secret`
 * et ne connaît PAS la clé AES `LOCK_PAY_SECRET_KEY`. La génération du code passe par l'Edge
 * Function `generate_unlock_code` (seule détentrice de la clé), appelée en HTTP avec le secret
 * opérateur partagé `LOCK_PAY_OPERATOR_SECRET`. Le listing des appareils est une simple lecture
 * service_role sur le schéma `lock_pay` (le bot a déjà ce client).
 *
 * Testable : toutes les dépendances (client Supabase, fetch, base d'URL, secret) sont injectées.
 * Le code en clair renvoyé par l'endpoint n'est JAMAIS journalisé — il n'est affiché qu'au staff
 * autorisé, dans sa discussion privée, pour être dicté/transmis au client.
 */
import { DEFAULT_ALLOWED_DURATIONS, DEFAULT_CODE_DIGITS } from "./lockPayCode.ts";
import { INSTALLMENT_STEP_DAYS, parseAmountXaf } from "./lockPayEnroll.ts";
import { prorateUnlockDays } from "./lockPayProration.ts";
import { LOCK_PAY_APP_DOWNLOAD_CB } from "./lockPayApp.ts";
import type { InlineButton, Screen, StaffMember } from "./telegramCashScreens.ts";

/** Canal d'émission du code tracé dans l'audit (doit rester dans la liste autorisée du schéma). */
export const LOCK_PAY_BOT_CHANNEL = "call" as const;

/** Statuts d'appareils pour lesquels émettre un code a du sens (pas 'settled' = crédit soldé). */
export const LOCK_PAY_OPENABLE_STATUSES = ["active", "locked"] as const;

/** Nombre max d'appareils listés dans le picker (lisibilité Telegram + budget de boutons). */
export const LOCK_PAY_DEVICE_LIMIT = 10;

export interface LockPayDeviceRow {
  id: string;
  customer_name: string | null;
  model: string | null;
  imei: string | null;
  status: string;
}

export interface LockPayInstallmentRow {
  id?: string;
  device_id?: string;
  due_date: string;
  amount_due_xaf: number | string | null;
  amount_paid_xaf?: number | string | null;
  paid_at: string | null;
}

/** Tag caché en fin de prompt force_reply pour router la saisie d'un montant d'encaissement. */
export const LPP_TAG_PREFIX = "#LPP:";

/**
 * Extrait l'id d'échéance d'une réponse à un prompt d'encaissement (`#LPP:<installmentId>`).
 * Renvoie null si le texte ne porte pas le tag (= réponse à un autre message du bot).
 */
export function parseLppTag(text: string): string | null {
  const match = String(text ?? "").match(/#LPP:([0-9a-fA-F-]{8,})\s*$/);
  return match ? match[1] : null;
}

export interface GenerateUnlockCodeResult {
  code: string;
  duration_days: number;
  covered_until_day: number;
  expires_on: string;
  digits: number;
}

export interface LockPayDeps {
  /** Client Supabase service_role (lecture du schéma lock_pay). */
  supabase: any;
  /** Base des Edge Functions, ex. `${SUPABASE_URL}/functions/v1` (sans slash final). */
  functionsBaseUrl: string;
  /** Secret opérateur partagé (header x-lock-pay-secret attendu par generate_unlock_code). */
  operatorSecret: string;
  /** Rangée « retour menu principal » réutilisée partout. */
  homeRow: InlineButton[];
  /** Garde la taille de callback_data sous la limite Telegram de 64 octets. */
  cbFits: (data: string) => boolean;
  /** Échappe le HTML pour l'affichage Telegram. */
  escapeHtml: (value: string) => string;
  /** Injection pour les tests ; défaut = fetch global. */
  fetchImpl?: typeof fetch;
  /**
   * Affiche le bouton « Enrôler (appairage) » (modèle A push, 1 QR d'appairage côté staff). Désactivé
   * par défaut au profit du modèle B (1 scan = QR d'install, auto-annonce) ; le handler `lp_enroll_push`
   * reste branché pour un accès direct éventuel. Piloté par `LOCK_PAY_ENABLE_PAIR_PUSH` côté routeur.
   */
  showPairPush?: boolean;
}

const STATUS_LABEL: Record<string, string> = {
  active: "actif",
  locked: "verrouillé",
  settled: "soldé",
};

/** Formate un montant XAF en français (« 45 000 FCFA »), tolérant aux null/strings. */
export function formatXaf(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return "—";
  return new Intl.NumberFormat("fr-FR").format(n) + " FCFA";
}

/** Normalise un montant XAF (number | string | null) en nombre fini (0 si inexploitable). */
export function toXafNumber(value: number | string | null | undefined): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** Masque un IMEI : ne montre que les 4 derniers chiffres (limite l'exposition en chat). */
export function maskImei(imei: string | null | undefined): string {
  const raw = (imei ?? "").replace(/\s/g, "");
  if (!raw) return "";
  if (raw.length <= 4) return raw;
  return "…" + raw.slice(-4);
}

/** Libellé court et lisible d'un appareil pour un bouton (tronqué pour tenir à l'écran). */
export function deviceButtonLabel(row: LockPayDeviceRow): string {
  const model = (row.model ?? "Appareil").trim() || "Appareil";
  const who = (row.customer_name ?? "").trim();
  const base = who ? `${model} · ${who}` : model;
  const trimmed = base.length > 38 ? base.slice(0, 37) + "…" : base;
  const lockMark = row.status === "locked" ? "🔒 " : "";
  return `${lockMark}${trimmed}`;
}

/**
 * Les durées proposées = source unique `DEFAULT_ALLOWED_DURATIONS` (jamais hardcodé).
 * `actionToken` route le clic : `lp_gen` = code hors ligne à dicter, `lp_push` = ordre poussé à l'appareil.
 */
export function durationButtons(
  deviceId: string,
  cbFits: (d: string) => boolean,
  actionToken: "lp_gen" | "lp_push" = "lp_gen",
): InlineButton[] {
  return (DEFAULT_ALLOWED_DURATIONS as readonly number[])
    .map((days) => ({ text: `${days} j`, callback_data: `nav:${actionToken}:${deviceId}:${days}` }))
    .filter((b) => cbFits(b.callback_data));
}

/**
 * Les 2 modes de déblocage proposés après un paiement (et sur la fiche) : en ligne (push à l'appareil)
 * ou code hors ligne à dicter. Chacun mène ensuite au choix de la durée.
 */
export function unlockActionRows(
  deviceId: string,
  cbFits: (d: string) => boolean,
): InlineButton[][] {
  const rows: InlineButton[][] = [];
  const remoteCb = `nav:lp_unlock:${deviceId}:r`;
  const codeCb = `nav:lp_unlock:${deviceId}:c`;
  if (cbFits(remoteCb)) rows.push([{ text: "📲 Débloquer à distance", callback_data: remoteCb }]);
  if (cbFits(codeCb)) rows.push([{ text: "🔢 Recevoir un code (hors ligne)", callback_data: codeCb }]);
  return rows;
}

/**
 * Variante des rangées de déblocage avec une durée DÉJÀ fixée (prorata post-paiement) : le clic
 * émet directement le code pour `durationDays` au lieu de repasser par le choix manuel 7/14/30.
 * La durée doit rester dans `DEFAULT_ALLOWED_DURATIONS` (validée côté endpoint + app hors ligne).
 */
export function unlockActionRowsForDuration(
  deviceId: string,
  durationDays: number,
  cbFits: (d: string) => boolean,
): InlineButton[][] {
  const rows: InlineButton[][] = [];
  const remoteCb = `nav:lp_push:${deviceId}:${durationDays}`;
  const codeCb = `nav:lp_gen:${deviceId}:${durationDays}`;
  if (cbFits(remoteCb)) {
    rows.push([{ text: `📲 Débloquer à distance (${durationDays} j)`, callback_data: remoteCb }]);
  }
  if (cbFits(codeCb)) {
    rows.push([{ text: `🔢 Code hors ligne (${durationDays} j)`, callback_data: codeCb }]);
  }
  return rows;
}

/** Traduit le code d'erreur de l'endpoint en message FR actionnable pour le staff. */
export function mapUnlockError(status: number, errorCode?: string): string {
  switch (errorCode) {
    case "device_not_found":
      return "❌ Appareil introuvable dans Lock-Pay.";
    case "device_settled":
      return "ℹ️ Ce crédit est déjà soldé : aucun code à émettre.";
    case "duration_not_allowed":
    case "duration_days_invalid":
      return "❌ Durée non autorisée.";
    case "unauthorized":
      return "🔒 Service de code indisponible (authentification opérateur refusée).";
    case "server_misconfigured":
      return "⚠️ Service de code mal configuré (secrets manquants). Prévenir la technique.";
    default:
      if (status === 401) return "🔒 Service de code indisponible (authentification refusée).";
      if (status >= 500) return "⚠️ Service de code indisponible. Réessayez dans un instant.";
      return "❌ Génération du code impossible.";
  }
}

function serviceUnavailable(homeRow: InlineButton[], context?: string, error?: unknown): Screen {
  // Garder la trace serveur : l'écran ne montre qu'un message générique, mais sans ce log
  // une erreur PostgREST (schéma non exposé, droits, etc.) reste invisible dans les logs.
  if (error !== undefined) console.error(`[lock_pay] ${context ?? "requête"} a échoué:`, error);
  return { text: "Service indisponible.", reply_markup: { inline_keyboard: [homeRow] } };
}

/** Écran 1 — liste des appareils Lock-Pay pour lesquels émettre un code. */
export async function screenLockPayDevices(
  _staff: StaffMember,
  deps: LockPayDeps,
): Promise<Screen> {
  const { supabase, homeRow, escapeHtml } = deps;
  if (!supabase) return serviceUnavailable(homeRow);

  const { data, error } = await supabase
    .schema("lock_pay")
    .from("device")
    .select("id, customer_name, model, imei, status")
    .in("status", LOCK_PAY_OPENABLE_STATUSES as unknown as string[])
    .order("created_at", { ascending: false })
    .limit(LOCK_PAY_DEVICE_LIMIT);

  if (error) return serviceUnavailable(homeRow, "requête lock_pay", error);

  // Enrôler un nouvel appareil à échéancier (crée device + QR de provisioning via l'edge enroll_device).
  // Appairage (push) : le téléphone scanne UN QR d'appairage puis se provisionne seul. Caché par défaut
  // (modèle B : 1 scan = QR d'install, auto-annonce) ; réactivable via `showPairPush` (env routeur).
  const enrollPushRow: InlineButton[] | null = deps.showPairPush
    ? [{ text: "➕ Enrôler (appairage)", callback_data: "nav:lp_enroll_push" }]
    : null;
  // 2 scans : voie classique (scan de l'identité du téléphone, puis QR de provisioning affiché à scanner).
  const enrollRow: InlineButton[] = [{ text: "➕ Enrôler", callback_data: "nav:lp_enroll" }];
  // Poster un QR pour installer l'app cliente sur le téléphone à équiper (QR géré par le routeur).
  const appRow: InlineButton[] = [{ text: "📲 Télécharger l'app Lock-Pay", callback_data: LOCK_PAY_APP_DOWNLOAD_CB }];
  // Rangées d'enrôlement affichées (appairage optionnel en tête).
  const enrollRows: InlineButton[][] = enrollPushRow ? [enrollPushRow, enrollRow] : [enrollRow];

  const rows = (data ?? []) as LockPayDeviceRow[];
  if (rows.length === 0) {
    return {
      text:
        "🔒 <b>Lock-Pay — Blocage/Déblocage</b>\n\n" +
        "<i>Aucun appareil actif à débloquer pour le moment.</i>",
      reply_markup: { inline_keyboard: [...enrollRows, appRow, homeRow] },
    };
  }

  const lines = rows.map((r, i) => {
    const model = escapeHtml((r.model ?? "Appareil").trim() || "Appareil");
    const who = r.customer_name ? ` — ${escapeHtml(r.customer_name)}` : "";
    const imei = r.imei ? ` · <code>${escapeHtml(maskImei(r.imei))}</code>` : "";
    const st = STATUS_LABEL[r.status] ?? r.status;
    return `${i + 1}. <b>${model}</b>${who}${imei} <i>(${st})</i>`;
  });

  const buttons: InlineButton[][] = rows
    .map((r) => [{ text: deviceButtonLabel(r), callback_data: `nav:lp_dev:${r.id}` }])
    .filter((row) => deps.cbFits(row[0].callback_data!));

  return {
    text:
      "🔒 <b>Lock-Pay — Blocage/Déblocage</b>\n\n" +
      "Choisissez l'appareil à débloquer après paiement :\n\n" +
      lines.join("\n"),
    reply_markup: { inline_keyboard: [...enrollRows, appRow, ...buttons, homeRow] },
  };
}

/** Écran 2 — fiche appareil + prochaine échéance + choix de la durée de déblocage. */
export async function screenLockPayDevice(
  _staff: StaffMember,
  deviceId: string,
  deps: LockPayDeps,
): Promise<Screen> {
  const { supabase, homeRow, escapeHtml } = deps;
  if (!supabase) return serviceUnavailable(homeRow);

  const back: InlineButton[] = [{ text: "↩️ Retour", callback_data: "nav:lockpay" }];

  const { data: device, error } = await supabase
    .schema("lock_pay")
    .from("device")
    .select("id, customer_name, model, imei, status")
    .eq("id", deviceId)
    .maybeSingle();

  if (error) return serviceUnavailable(homeRow, "requête lock_pay", error);
  if (!device) {
    return {
      text: "❌ Appareil introuvable.",
      reply_markup: { inline_keyboard: [back, homeRow] },
    };
  }

  const dev = device as LockPayDeviceRow;
  if (dev.status === "settled") {
    return {
      text:
        `🔒 <b>${escapeHtml(dev.model ?? "Appareil")}</b>\n\n` +
        "ℹ️ Crédit déjà soldé : aucun code à émettre.",
      reply_markup: { inline_keyboard: [back, homeRow] },
    };
  }

  // Prochaine échéance impayée (pour contexte ; l'endpoint reste la source de vérité du code).
  const { data: next } = await supabase
    .schema("lock_pay")
    .from("installment")
    .select("id, due_date, amount_due_xaf, paid_at")
    .eq("device_id", deviceId)
    .is("paid_at", null)
    .order("due_date", { ascending: true })
    .limit(1)
    .maybeSingle();

  const inst = (next ?? null) as LockPayInstallmentRow | null;
  const who = dev.customer_name ? `\n👤 ${escapeHtml(dev.customer_name)}` : "";
  const imei = dev.imei ? `\n📟 <code>${escapeHtml(maskImei(dev.imei))}</code>` : "";
  const dueLine = inst
    ? `\n📅 Prochaine échéance : <b>${escapeHtml(inst.due_date)}</b> — ${formatXaf(inst.amount_due_xaf)}`
    : "\n📅 Aucune échéance impayée enregistrée.";

  const unlockRows = unlockActionRows(deviceId, deps.cbFits);

  // Actions vendeur (gérer tout le parcours depuis Telegram) :
  //  - « Marquer payée » : disponible s'il reste une échéance impayée (passe par un écran de confirmation) ;
  //  - « Bloquer » : disponible seulement quand l'appareil est actif (un appareil déjà verrouillé n'a rien à bloquer).
  const opRows: InlineButton[][] = [];
  if (inst?.id) {
    const payCb = `nav:lp_pay:${inst.id}`;
    if (deps.cbFits(payCb)) {
      opRows.push([{ text: "💰 Marquer échéance payée", callback_data: payCb }]);
    }
  }
  if (dev.status === "active") {
    const blockCb = `nav:lp_block:${deviceId}`;
    if (deps.cbFits(blockCb)) {
      opRows.push([{ text: "🔒 Bloquer l'appareil", callback_data: blockCb }]);
    }
  }

  return {
    text:
      `🔒 <b>${escapeHtml(dev.model ?? "Appareil")}</b> <i>(${STATUS_LABEL[dev.status] ?? dev.status})</i>` +
      who +
      imei +
      dueLine +
      "\n\n🔓 Débloquer l'appareil — choisissez le mode :",
    reply_markup: { inline_keyboard: [...unlockRows, ...opRows, back, homeRow] },
  };
}

/**
 * Action — génère le code via l'Edge Function `generate_unlock_code` (HTTP + secret opérateur)
 * et renvoie l'écran qui affiche le code à transmettre. Ne journalise jamais le code.
 */
export async function actionGenerateUnlockCode(
  staff: StaffMember,
  deviceId: string,
  durationDays: number,
  deps: LockPayDeps,
): Promise<Screen> {
  const { homeRow, escapeHtml, functionsBaseUrl, operatorSecret } = deps;
  const back: InlineButton[] = [{ text: "↩️ Retour", callback_data: `nav:lp_dev:${deviceId}` }];
  const fail = (text: string): Screen => ({
    text,
    reply_markup: { inline_keyboard: [back, homeRow] },
  });

  if (!deviceId) return fail("❌ Appareil manquant.");
  if (!(DEFAULT_ALLOWED_DURATIONS as readonly number[]).includes(durationDays)) {
    return fail("❌ Durée non autorisée.");
  }
  if (!functionsBaseUrl || !operatorSecret) {
    return fail("⚠️ Service de code non configuré (secret opérateur absent). Prévenir la technique.");
  }

  const doFetch = deps.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch(`${functionsBaseUrl}/generate_unlock_code`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-lock-pay-secret": operatorSecret,
      },
      body: JSON.stringify({
        device_id: deviceId,
        duration_days: durationDays,
        issued_by: staff.id, // réf staff ERP, pas une donnée client
        channel: LOCK_PAY_BOT_CHANNEL,
        digits: DEFAULT_CODE_DIGITS,
      }),
    });
  } catch {
    // Pas de détail réseau dans le message staff ; jamais le secret.
    return fail("⚠️ Service de code injoignable. Vérifiez la connexion et réessayez.");
  }

  let body: Record<string, unknown> = {};
  try {
    body = await res.json();
  } catch {
    body = {};
  }

  if (!res.ok) {
    return fail(mapUnlockError(res.status, typeof body.error === "string" ? body.error : undefined));
  }

  const result = body as unknown as GenerateUnlockCodeResult;
  if (!result.code) return fail("❌ Réponse inattendue du service de code.");

  return {
    text:
      "✅ <b>Code de déblocage émis</b>\n\n" +
      `🔢 Code : <code>${escapeHtml(result.code)}</code>\n` +
      `⏳ Durée : <b>${result.duration_days} jours</b>\n` +
      `📆 Couvre jusqu'au : <b>${escapeHtml(result.expires_on)}</b>\n\n` +
      "Dictez ce code au client. Il le saisit dans l'app <b>sans connexion</b>. " +
      "Au-delà de la date, l'appareil se reverrouille automatiquement.",
    reply_markup: {
      inline_keyboard: [
        [{ text: "🔒 Autre appareil", callback_data: "nav:lockpay" }],
        homeRow,
      ],
    },
  };
}

/**
 * Écran — après avoir choisi un mode de déblocage (`r` = à distance / push, `c` = code hors ligne),
 * propose les durées autorisées. Chaque durée route vers l'action correspondante (`lp_push`/`lp_gen`).
 */
export function screenLockPayUnlockMode(
  _staff: StaffMember,
  deviceId: string,
  mode: string,
  deps: LockPayDeps,
): Screen {
  const { homeRow } = deps;
  if (!deviceId) {
    return { text: "❌ Appareil manquant.", reply_markup: { inline_keyboard: [homeRow] } };
  }
  const back: InlineButton[] = [{ text: "↩️ Retour", callback_data: `nav:lp_dev:${deviceId}` }];
  const remote = mode === "r";
  const durationRow = durationButtons(deviceId, deps.cbFits, remote ? "lp_push" : "lp_gen");
  const text = remote
    ? "📲 <b>Déblocage à distance</b>\n\n" +
      "Choisissez la durée : l'ordre est poussé à l'appareil, qui se déverrouille automatiquement s'il est " +
      "en ligne. Le code reste affiché, à dicter si l'appareil est hors ligne."
    : "🔢 <b>Code hors ligne</b>\n\n" +
      "Choisissez la durée : un code à dicter au client, qu'il saisit dans l'app <b>sans connexion</b>.";
  return {
    text,
    reply_markup: { inline_keyboard: [durationRow, back, homeRow] },
  };
}

/** Détail du résultat de push renvoyé par `notify_device` (le code est renvoyé à part). */
interface NotifyDevicePush {
  attempted?: boolean;
  ok?: boolean;
  no_token?: boolean;
  unconfigured?: boolean;
  error_code?: string;
  status?: number;
}

interface NotifyDeviceUnlockResult extends GenerateUnlockCodeResult {
  push?: NotifyDevicePush;
}

/** Décrit en FR le résultat du push (jamais de détail technique sensible exposé au staff). */
function describePush(push: NotifyDevicePush | undefined): string {
  if (push?.ok) {
    return "📲 Ordre de déblocage <b>envoyé</b> : l'appareil se déverrouille automatiquement (en ligne).";
  }
  if (push?.no_token) {
    return "ℹ️ Appareil sans canal en ligne (pas encore de jeton) : <b>dictez le code</b> ci-dessous.";
  }
  if (push?.unconfigured) {
    return "ℹ️ Push en ligne non configuré : <b>dictez le code</b> ci-dessous.";
  }
  return "⚠️ Appareil injoignable en ligne : <b>dictez le code</b> ci-dessous.";
}

/**
 * Action — déblocage à distance via l'Edge Function `notify_device` (action `unlock`) : émet le code
 * (source de vérité) ET le pousse à l'appareil en FCM. Le code est toujours réaffiché comme repli hors
 * ligne. Même frontière de sécurité que `generate_unlock_code` (secret opérateur) ; code jamais journalisé.
 */
export async function actionNotifyDeviceUnlock(
  staff: StaffMember,
  deviceId: string,
  durationDays: number,
  deps: LockPayDeps,
): Promise<Screen> {
  const { homeRow, escapeHtml, functionsBaseUrl, operatorSecret } = deps;
  const back: InlineButton[] = [{ text: "↩️ Retour", callback_data: `nav:lp_dev:${deviceId}` }];
  const fail = (text: string): Screen => ({
    text,
    reply_markup: { inline_keyboard: [back, homeRow] },
  });

  if (!deviceId) return fail("❌ Appareil manquant.");
  if (!(DEFAULT_ALLOWED_DURATIONS as readonly number[]).includes(durationDays)) {
    return fail("❌ Durée non autorisée.");
  }
  if (!functionsBaseUrl || !operatorSecret) {
    return fail("⚠️ Service de déblocage non configuré (secret opérateur absent). Prévenir la technique.");
  }

  const doFetch = deps.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch(`${functionsBaseUrl}/notify_device`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-lock-pay-secret": operatorSecret,
      },
      body: JSON.stringify({
        action: "unlock",
        device_id: deviceId,
        duration_days: durationDays,
        issued_by: staff.id, // réf staff ERP, pas une donnée client
        channel: LOCK_PAY_BOT_CHANNEL,
        digits: DEFAULT_CODE_DIGITS,
      }),
    });
  } catch {
    return fail("⚠️ Service de déblocage injoignable. Vérifiez la connexion et réessayez.");
  }

  let body: Record<string, unknown> = {};
  try {
    body = await res.json();
  } catch {
    body = {};
  }

  if (!res.ok) {
    return fail(mapUnlockError(res.status, typeof body.error === "string" ? body.error : undefined));
  }

  const result = body as unknown as NotifyDeviceUnlockResult;
  if (!result.code) return fail("❌ Réponse inattendue du service de déblocage.");

  return {
    text:
      "✅ <b>Déblocage à distance déclenché</b>\n\n" +
      describePush(result.push) +
      "\n\n" +
      `🔢 Code (repli) : <code>${escapeHtml(result.code)}</code>\n` +
      `⏳ Durée : <b>${result.duration_days} jours</b>\n` +
      `📆 Couvre jusqu'au : <b>${escapeHtml(result.expires_on)}</b>\n\n` +
      "Au-delà de la date, l'appareil se reverrouille automatiquement.",
    reply_markup: {
      inline_keyboard: [
        [{ text: "🔒 Autre appareil", callback_data: "nav:lockpay" }],
        homeRow,
      ],
    },
  };
}

// ─────────────────────── Blocage manuel & encaissement ───────────────────────
// Ces deux actions écrivent DIRECTEMENT dans le schéma `lock_pay` via le client service_role
// (contrairement à la génération de code, elles n'ont pas besoin de la clé AES `LOCK_PAY_SECRET_KEY`).
// Chaque transition de statut et chaque encaissement est consigné dans `lock_pay.device_audit`
// (acteur = staff ERP, jamais une donnée client).

/** Journalise une action opérateur. Best-effort : un échec d'audit ne doit pas masquer l'action. */
async function insertDeviceAudit(
  deps: LockPayDeps,
  staff: StaffMember,
  row: {
    device_id: string;
    action: "block" | "payment" | "reactivate" | "settle";
    previous_status?: string | null;
    new_status?: string | null;
    detail?: Record<string, unknown>;
  },
): Promise<void> {
  try {
    await deps.supabase.schema("lock_pay").from("device_audit").insert({
      device_id: row.device_id,
      action: row.action,
      actor_staff_id: staff.id ?? null,
      actor_name: staff.name ?? null,
      previous_status: row.previous_status ?? null,
      new_status: row.new_status ?? null,
      detail: row.detail ?? {},
    });
  } catch (error) {
    // Pas de secret ni de donnée client dans le log ; on garde l'objet erreur pour le diagnostic.
    console.error("[lock_pay] device_audit insert failed", error);
  }
}

/** Index de jour local (YYYY-MM-DD) pour comparer les échéances « en retard ». */
function todayIso(nowMs: number = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/** Écran de confirmation avant de verrouiller manuellement un appareil (action sensible). */
export async function screenLockPayBlockConfirm(
  _staff: StaffMember,
  deviceId: string,
  deps: LockPayDeps,
): Promise<Screen> {
  const { supabase, homeRow, escapeHtml } = deps;
  if (!supabase) return serviceUnavailable(homeRow);
  const back: InlineButton[] = [{ text: "↩️ Retour", callback_data: `nav:lp_dev:${deviceId}` }];

  const { data: device, error } = await supabase
    .schema("lock_pay")
    .from("device")
    .select("id, customer_name, model, status")
    .eq("id", deviceId)
    .maybeSingle();

  if (error) return serviceUnavailable(homeRow, "requête lock_pay", error);
  if (!device) {
    return { text: "❌ Appareil introuvable.", reply_markup: { inline_keyboard: [back, homeRow] } };
  }
  const dev = device as LockPayDeviceRow;
  if (dev.status === "settled") {
    return {
      text: `ℹ️ <b>${escapeHtml(dev.model ?? "Appareil")}</b> — crédit soldé : pas de blocage.`,
      reply_markup: { inline_keyboard: [back, homeRow] },
    };
  }
  if (dev.status === "locked") {
    return {
      text: `🔒 <b>${escapeHtml(dev.model ?? "Appareil")}</b> est déjà verrouillé.`,
      reply_markup: { inline_keyboard: [back, homeRow] },
    };
  }

  const confirmCb = `nav:lp_blockc:${deviceId}`;
  const confirmRow = deps.cbFits(confirmCb)
    ? [{ text: "🔒 Confirmer le blocage", callback_data: confirmCb }]
    : null;

  return {
    text:
      `⚠️ <b>Bloquer l'appareil ?</b>\n\n` +
      `🔒 <b>${escapeHtml(dev.model ?? "Appareil")}</b>` +
      (dev.customer_name ? `\n👤 ${escapeHtml(dev.customer_name)}` : "") +
      "\n\nL'appareil sera <b>verrouillé</b> au prochain contrôle hors ligne. " +
      "Un code de déblocage reste nécessaire pour le rouvrir.",
    reply_markup: { inline_keyboard: confirmRow ? [confirmRow, back, homeRow] : [back, homeRow] },
  };
}

/** Action — verrouille un appareil (active→locked). Idempotent : déjà verrouillé = no-op. */
export async function actionLockPayBlock(
  staff: StaffMember,
  deviceId: string,
  deps: LockPayDeps,
): Promise<Screen> {
  const { supabase, homeRow, escapeHtml } = deps;
  if (!supabase) return serviceUnavailable(homeRow);
  const back: InlineButton[] = [{ text: "↩️ Retour", callback_data: `nav:lp_dev:${deviceId}` }];
  const done: InlineButton[] = [{ text: "🔒 Lock-Pay", callback_data: "nav:lockpay" }];

  if (!deviceId) {
    return { text: "❌ Appareil manquant.", reply_markup: { inline_keyboard: [homeRow] } };
  }

  const { data: device, error } = await supabase
    .schema("lock_pay")
    .from("device")
    .select("id, customer_name, model, status")
    .eq("id", deviceId)
    .maybeSingle();

  if (error) return serviceUnavailable(homeRow, "requête lock_pay", error);
  if (!device) {
    return { text: "❌ Appareil introuvable.", reply_markup: { inline_keyboard: [done, homeRow] } };
  }
  const dev = device as LockPayDeviceRow;
  const label = escapeHtml(dev.model ?? "Appareil");

  if (dev.status === "settled") {
    return {
      text: `ℹ️ <b>${label}</b> — crédit soldé : aucun blocage appliqué.`,
      reply_markup: { inline_keyboard: [done, homeRow] },
    };
  }
  if (dev.status === "locked") {
    return {
      text: `🔒 <b>${label}</b> était déjà verrouillé — rien à faire.`,
      reply_markup: { inline_keyboard: [done, homeRow] },
    };
  }

  const { error: upErr } = await supabase
    .schema("lock_pay")
    .from("device")
    .update({ status: "locked", updated_at: new Date().toISOString() })
    .eq("id", deviceId)
    .eq("status", "active"); // garde anti-course : ne bloque que si encore actif

  if (upErr) {
    return {
      text: "⚠️ Blocage impossible pour le moment. Réessayez.",
      reply_markup: { inline_keyboard: [back, homeRow] },
    };
  }

  await insertDeviceAudit(deps, staff, {
    device_id: deviceId,
    action: "block",
    previous_status: "active",
    new_status: "locked",
  });

  return {
    text:
      `🔒 <b>${label}</b> verrouillé.\n\n` +
      "Le client devra régler puis obtenir un code de déblocage pour le rouvrir.",
    reply_markup: { inline_keyboard: [done, homeRow] },
  };
}

/** Écran de confirmation avant d'enregistrer le paiement d'une échéance. */
export async function screenLockPayMarkPaidConfirm(
  _staff: StaffMember,
  installmentId: string,
  deps: LockPayDeps,
): Promise<Screen> {
  const { supabase, homeRow, escapeHtml } = deps;
  if (!supabase) return serviceUnavailable(homeRow);

  const { data: inst, error } = await supabase
    .schema("lock_pay")
    .from("installment")
    .select("id, device_id, due_date, amount_due_xaf, amount_paid_xaf, paid_at")
    .eq("id", installmentId)
    .maybeSingle();

  if (error) return serviceUnavailable(homeRow, "requête lock_pay", error);
  if (!inst) {
    return { text: "❌ Échéance introuvable.", reply_markup: { inline_keyboard: [homeRow] } };
  }
  const row = inst as LockPayInstallmentRow;
  const back: InlineButton[] = [{ text: "↩️ Retour", callback_data: `nav:lp_dev:${row.device_id ?? ""}` }];

  if (row.paid_at) {
    return {
      text: `ℹ️ Cette échéance (${escapeHtml(row.due_date)}) est <b>déjà encaissée</b>.`,
      reply_markup: { inline_keyboard: [back, homeRow] },
    };
  }

  // Un acompte a pu déjà être encaissé sur cette échéance : le bouton « plein » règle le RESTE.
  const dueXaf = toXafNumber(row.amount_due_xaf);
  const paidXaf = toXafNumber(row.amount_paid_xaf);
  const remainingXaf = Math.max(0, dueXaf - paidXaf);
  const partial = paidXaf > 0;

  const rows: InlineButton[][] = [];
  const confirmCb = `nav:lp_payc:${installmentId}`;
  if (deps.cbFits(confirmCb)) {
    rows.push([{
      text: partial ? `💰 Régler le reste (${formatXaf(remainingXaf)})` : "💰 Confirmer l'encaissement",
      callback_data: confirmCb,
    }]);
  }
  const customCb = `nav:lp_payx:${installmentId}`;
  if (deps.cbFits(customCb)) {
    rows.push([{ text: "✍️ Saisir un autre montant", callback_data: customCb }]);
  }

  return {
    text:
      `💰 <b>Encaisser l'échéance</b>\n\n` +
      `📅 Échéance : <b>${escapeHtml(row.due_date)}</b>\n` +
      `Montant dû : <b>${formatXaf(dueXaf)}</b>` +
      (partial ? `\nDéjà réglé : <b>${formatXaf(paidXaf)}</b> → reste <b>${formatXaf(remainingXaf)}</b>` : "") +
      `\n\nRéglez le total, ou saisissez un montant libre (acompte). ` +
      "Les jours de déblocage sont calculés au prorata du montant encaissé.",
    reply_markup: { inline_keyboard: [...rows, back, homeRow] },
  };
}

/**
 * Prompt force_reply pour saisir un montant d'encaissement libre. Doit être envoyé en NOUVEAU
 * message (ForceReply ne survit pas à editMessageText) — le routeur ne passe donc pas par renderScreen.
 * Le tag caché `#LPP:<installmentId>` en fin de texte permet au routeur de rattacher la réponse.
 */
export function screenLockPayMarkPaidAmountPrompt(installmentId: string): Screen {
  return {
    text:
      "✍️ <b>Montant encaissé</b>\n\n" +
      "Répondez à ce message avec le montant reçu (ex: <code>50000</code> ou <code>50k</code>).\n\n" +
      `${LPP_TAG_PREFIX}${installmentId}`,
    reply_markup: { force_reply: true, input_field_placeholder: "Montant en FCFA (ex: 50000)" },
  };
}

/**
 * Action — enregistre l'encaissement d'une échéance : insert `payment`, marque l'échéance payée,
 * puis RECALCULE le statut de l'appareil :
 *  - plus aucune échéance impayée → `settled` (crédit soldé) ;
 *  - appareil `locked` dont il ne reste plus d'échéance EN RETARD → `active` (réactivé).
 * Idempotent : une échéance déjà payée n'est pas ré-encaissée.
 */
export async function actionLockPayMarkPaid(
  staff: StaffMember,
  installmentId: string,
  deps: LockPayDeps,
): Promise<Screen> {
  // Bouton « plein » : règle le reste dû de l'échéance.
  return recordInstallmentPayment(staff, installmentId, "remaining", deps);
}

/**
 * Réponse à un prompt force_reply d'encaissement (`#LPP:<installmentId>`) : parse le montant saisi
 * puis enregistre l'encaissement. Montant invalide → redemande (le prompt force_reply est renvoyé).
 */
export async function handleLockPayAmountReply(
  staff: StaffMember,
  installmentId: string,
  rawText: string,
  deps: LockPayDeps,
): Promise<Screen> {
  const amount = parseAmountXaf(rawText);
  if (amount === null || amount <= 0) {
    return {
      text:
        "⚠️ Montant invalide. Indiquez un nombre positif en FCFA (ex: <code>50000</code> ou <code>50k</code>).\n\n" +
        `${LPP_TAG_PREFIX}${installmentId}`,
      reply_markup: { force_reply: true, input_field_placeholder: "Montant en FCFA (ex: 50000)" },
    };
  }
  return recordInstallmentPayment(staff, installmentId, amount, deps);
}

/**
 * Cœur de l'encaissement d'une échéance. `amountSpec` :
 *  - "remaining" : règle le reste dû (montant dû − déjà encaissé) — bouton « plein » ;
 *  - number : montant libre encaissé ce coup-ci (acompte possible).
 *
 * Sémantique acompte : le montant reçu est TOUJOURS tracé (ligne `payment`) et cumulé dans
 * `installment.amount_paid_xaf` ; l'échéance n'est marquée `paid_at` que si le cumul couvre le
 * montant dû (un acompte partiel laisse l'échéance ouverte). Puis RECALCULE le statut de l'appareil :
 *  - plus aucune échéance impayée → `settled` (crédit soldé) ;
 *  - appareil `locked` dont il ne reste plus d'échéance EN RETARD → `active` (réactivé).
 * Les jours de déblocage sont DÉRIVÉS au prorata du montant encaissé CE COUP-CI.
 * Idempotent : une échéance déjà soldée n'est pas ré-encaissée.
 */
async function recordInstallmentPayment(
  staff: StaffMember,
  installmentId: string,
  amountSpec: number | "remaining",
  deps: LockPayDeps,
): Promise<Screen> {
  const { supabase, homeRow, escapeHtml } = deps;
  if (!supabase) return serviceUnavailable(homeRow);
  const done: InlineButton[] = [{ text: "🔒 Lock-Pay", callback_data: "nav:lockpay" }];

  if (!installmentId) {
    return { text: "❌ Échéance manquante.", reply_markup: { inline_keyboard: [homeRow] } };
  }

  const { data: inst, error } = await supabase
    .schema("lock_pay")
    .from("installment")
    .select("id, device_id, due_date, amount_due_xaf, amount_paid_xaf, paid_at")
    .eq("id", installmentId)
    .maybeSingle();

  if (error) return serviceUnavailable(homeRow, "requête lock_pay", error);
  if (!inst) {
    return { text: "❌ Échéance introuvable.", reply_markup: { inline_keyboard: [done, homeRow] } };
  }
  const row = inst as LockPayInstallmentRow;
  const deviceId = row.device_id ?? "";
  const back: InlineButton[] = [{ text: "↩️ Retour", callback_data: `nav:lp_dev:${deviceId}` }];

  if (row.paid_at) {
    return {
      text: `ℹ️ Échéance du ${escapeHtml(row.due_date)} <b>déjà encaissée</b> — rien à faire.`,
      reply_markup: { inline_keyboard: [back, homeRow] },
    };
  }

  const nowIso = new Date().toISOString();
  const dueXaf = toXafNumber(row.amount_due_xaf);
  const alreadyPaidXaf = toXafNumber(row.amount_paid_xaf);
  // Montant encaissé CE COUP-CI : le reste dû pour le bouton plein, sinon le montant saisi.
  const increment = amountSpec === "remaining" ? Math.max(0, dueXaf - alreadyPaidXaf) : amountSpec;

  if (!(increment > 0)) {
    return {
      text: "ℹ️ Rien à encaisser (montant nul).",
      reply_markup: { inline_keyboard: [back, homeRow] },
    };
  }

  const newCumulative = alreadyPaidXaf + increment;
  const fullyPaid = newCumulative >= dueXaf;

  // 1) Met à jour l'échéance (garde anti-course : seulement si encore impayée). `paid_at` n'est posé
  //    que si le cumul couvre le montant dû — un acompte partiel laisse l'échéance ouverte.
  const { data: upRows, error: upErr } = await supabase
    .schema("lock_pay")
    .from("installment")
    .update({ paid_at: fullyPaid ? nowIso : null, amount_paid_xaf: newCumulative })
    .eq("id", installmentId)
    .is("paid_at", null)
    .select("id");

  if (upErr) {
    return {
      text: "⚠️ Encaissement impossible pour le moment. Réessayez.",
      reply_markup: { inline_keyboard: [back, homeRow] },
    };
  }
  if (!upRows || upRows.length === 0) {
    // Déjà encaissée entre-temps (double clic) : idempotent.
    return {
      text: `ℹ️ Échéance du ${escapeHtml(row.due_date)} déjà encaissée.`,
      reply_markup: { inline_keyboard: [back, homeRow] },
    };
  }

  // 2) Trace le paiement (source de vérité comptable) : le montant reçu CE COUP-CI.
  await supabase.schema("lock_pay").from("payment").insert({
    device_id: deviceId,
    installment_id: installmentId,
    amount_xaf: increment,
    received_at: nowIso,
  });

  await insertDeviceAudit(deps, staff, {
    device_id: deviceId,
    action: "payment",
    detail: { installment_id: installmentId, amount_xaf: increment, due_date: row.due_date, partial: !fullyPaid },
  });

  // 3) Recalcule le statut de l'appareil à partir de TOUTES ses échéances.
  const { data: allInst } = await supabase
    .schema("lock_pay")
    .from("installment")
    .select("due_date, amount_due_xaf, paid_at")
    .eq("device_id", deviceId);

  const { data: devRow } = await supabase
    .schema("lock_pay")
    .from("device")
    .select("status, model")
    .eq("id", deviceId)
    .maybeSingle();

  const today = todayIso();
  const insts = (allInst ?? []) as LockPayInstallmentRow[];
  const unpaid = insts.filter((i) => !i.paid_at);
  const overdueUnpaid = unpaid.filter((i) => i.due_date && i.due_date < today);
  const currentStatus = (devRow?.status as string | undefined) ?? "active";
  const label = escapeHtml((devRow?.model as string | undefined) ?? "Appareil");

  let newStatus: string | null = null;
  if (unpaid.length === 0 && currentStatus !== "settled") {
    newStatus = "settled";
  } else if (unpaid.length > 0 && currentStatus === "locked" && overdueUnpaid.length === 0) {
    newStatus = "active";
  }

  let statusLine = "";
  if (newStatus && newStatus !== currentStatus) {
    const { error: devErr } = await supabase
      .schema("lock_pay")
      .from("device")
      .update({ status: newStatus, updated_at: nowIso })
      .eq("id", deviceId)
      .eq("status", currentStatus);
    if (!devErr) {
      await insertDeviceAudit(deps, staff, {
        device_id: deviceId,
        action: newStatus === "settled" ? "settle" : "reactivate",
        previous_status: currentStatus,
        new_status: newStatus,
        detail: { installment_id: installmentId },
      });
      statusLine =
        newStatus === "settled"
          ? `\n\n✅ Crédit <b>soldé</b> : toutes les échéances sont réglées.`
          : `\n\n🔓 Appareil <b>réactivé</b> (plus d'échéance en retard).`;
    }
  }

  // Après un paiement, l'appareil est redevenu ouvrable → proposer directement les 2 déblocages.
  // Inutile si le crédit est soldé (l'app ne bloque plus) : on ne montre alors que le retour menu.
  const settled = (newStatus ?? currentStatus) === "settled";

  // Prorata : les jours de déblocage sont DÉRIVÉS du montant encaissé CE COUP-CI (pas choisis à la main).
  // prix total = somme des montants dus ; durée totale = nb d'échéances × pas mensuel.
  const totalCreditXaf = insts.reduce((sum, i) => sum + toXafNumber(i.amount_due_xaf), 0);
  const proration = prorateUnlockDays({
    amountPaidXaf: increment,
    totalCreditXaf,
    totalCreditDays: insts.length * INSTALLMENT_STEP_DAYS,
  });

  let unlockRows: InlineButton[][] = [];
  let unlockHint = "";
  if (!settled) {
    unlockRows = unlockActionRowsForDuration(deviceId, proration.durationDays, deps.cbFits);
    // Repli / ajustement manuel : la fiche appareil garde le choix libre de durée.
    const otherCb = `nav:lp_dev:${deviceId}`;
    if (deps.cbFits(otherCb)) {
      unlockRows.push([{ text: "🔧 Autre durée…", callback_data: otherCb }]);
    }
    const verb = proration.fallback ? "proposé" : "calculé sur le montant payé";
    unlockHint =
      `\n\n🔓 Déblocage ${verb} : <b>${proration.durationDays} j</b>` +
      `\nChoisissez le canal (« Autre durée » pour ajuster) :`;
  }

  // Acompte partiel : l'échéance reste ouverte, on l'indique clairement.
  const remainingAfter = Math.max(0, dueXaf - newCumulative);
  const partialLine = !fullyPaid
    ? `\n⏳ Acompte — reste <b>${formatXaf(remainingAfter)}</b> sur cette échéance.`
    : "";

  return {
    text:
      `💰 Paiement enregistré — <b>${label}</b>\n` +
      `📅 Échéance du ${escapeHtml(row.due_date)} : <b>${formatXaf(increment)}</b>` +
      partialLine +
      statusLine +
      unlockHint,
    reply_markup: { inline_keyboard: [...unlockRows, done, homeRow] },
  };
}
