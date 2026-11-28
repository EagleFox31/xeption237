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
  due_date: string;
  amount_due_xaf: number | string | null;
  paid_at: string | null;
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

/** Les durées proposées = source unique `DEFAULT_ALLOWED_DURATIONS` (jamais hardcodé). */
export function durationButtons(
  deviceId: string,
  cbFits: (d: string) => boolean,
): InlineButton[] {
  return (DEFAULT_ALLOWED_DURATIONS as readonly number[])
    .map((days) => ({ text: `${days} j`, callback_data: `nav:lp_gen:${deviceId}:${days}` }))
    .filter((b) => cbFits(b.callback_data));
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

function serviceUnavailable(homeRow: InlineButton[]): Screen {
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

  if (error) return serviceUnavailable(homeRow);

  const rows = (data ?? []) as LockPayDeviceRow[];
  if (rows.length === 0) {
    return {
      text:
        "🔒 <b>Lock-Pay — Déblocage</b>\n\n" +
        "<i>Aucun appareil actif à débloquer pour le moment.</i>",
      reply_markup: { inline_keyboard: [homeRow] },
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
      "🔒 <b>Lock-Pay — Déblocage</b>\n\n" +
      "Choisissez l'appareil à débloquer après paiement :\n\n" +
      lines.join("\n"),
    reply_markup: { inline_keyboard: [...buttons, homeRow] },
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

  if (error) return serviceUnavailable(homeRow);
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
    .select("due_date, amount_due_xaf, paid_at")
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

  const durationRow = durationButtons(deviceId, deps.cbFits);

  return {
    text:
      `🔒 <b>${escapeHtml(dev.model ?? "Appareil")}</b> <i>(${STATUS_LABEL[dev.status] ?? dev.status})</i>` +
      who +
      imei +
      dueLine +
      "\n\nDurée de déblocage à accorder (le client saisit le code <b>hors ligne</b>) :",
    reply_markup: { inline_keyboard: [durationRow, back, homeRow] },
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
