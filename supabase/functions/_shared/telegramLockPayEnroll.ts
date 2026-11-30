/**
 * Telegram Bot — Lock-Pay : enrôlement guidé d'un appareil vendu à crédit, 100 % in-chat.
 *
 * Parcours (réservé Direction, gate de rang fait côté routeur) :
 *   ➕ Enrôler → customer_ref → customer_name → model → imei → total → nb tranches (boutons)
 *   → écran de confirmation (récap + échéancier) → Confirmer → appel Edge `enroll_device`
 *   → le bot poste le QR de provisioning (Option A : QR affiché dans le chat).
 *
 * Frontière de sécurité (moindre privilège, identique au reste du module Lock-Pay) :
 *  - ce module NE génère PAS le `device_secret` et ne connaît PAS la clé AES `LOCK_PAY_SECRET_KEY` ;
 *    la génération + le chiffrement se font DANS l'Edge Function `enroll_device`.
 *  - le `device_secret` en clair n'existe QUE dans le `payload` renvoyé par l'edge, encodé dans les
 *    PIXELS du QR. Il n'est JAMAIS journalisé, ni mis en légende/texte, ni stocké dans enroll_draft.
 *  - l'état conversationnel (`lock_pay.enroll_draft`) ne contient que la saisie staff (aucun secret).
 *
 * Testable : toutes les dépendances (Supabase, fetch, base d'URL, secret) sont injectées. La logique
 * pure (validation, répartition, payload) vit dans `./lockPayEnroll.ts` (importable par Vitest).
 */
import { qrPngBytes } from "./lockPayQr.ts";
import { DEFAULT_ALLOWED_DURATIONS, DEFAULT_CODE_DIGITS } from "./lockPayCode.ts";
import type { InlineButton, Screen, StaffMember } from "./telegramCashScreens.ts";
import { formatXaf, maskImei } from "./telegramLockPay.ts";
import {
  INSTALLMENT_COUNT_CHOICES,
  parseAmountXaf,
  parseDeviceIdentity,
  parseInstallmentCount,
  splitInstallments,
  validateImei,
  validateModel,
  validateName,
} from "./lockPayEnroll.ts";

/** Étapes de la saisie guidée. Les 5 premières sont des réponses texte (force_reply + tag `#LPE:`). */
export type EnrollStep =
  | "identity"
  | "customer_ref"
  | "customer_name"
  | "model"
  | "imei"
  | "total"
  | "count"
  | "confirm";

/** Marqueur caché en fin de prompt force_reply → permet de router la réponse vers la bonne étape. */
const LPE_TAG_PREFIX = "#LPE:";

/** Étapes texte valides pour le tag (count/confirm passent par des boutons, pas par une réponse). */
const TEXT_STEPS: EnrollStep[] = ["identity", "customer_ref", "customer_name", "model", "imei", "total"];

/** Valeurs tapées par l'opérateur pour sauter le scan d'identité et saisir à la main. */
const SKIP_IDENTITY_TOKENS = new Set(["-", "skip", "passer", "manuel", "manuelle"]);

/** Invite « référence client », réutilisée après le scan d'identité comme en saisie manuelle. */
const REF_PROMPT =
  "<b>Référence client</b>\n" +
  "Un identifiant interne (numéro de dossier, téléphone, code vendeur…).";

export interface EnrollDeps {
  /** Client Supabase service_role (lecture/écriture du schéma lock_pay). */
  supabase: any;
  /** Base des Edge Functions, ex. `${SUPABASE_URL}/functions/v1` (sans slash final). */
  functionsBaseUrl: string;
  /** Secret opérateur partagé (header x-lock-pay-secret attendu par enroll_device). */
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

/** Brouillon accumulé étape par étape (aucune donnée secrète). */
interface EnrollDraft {
  customer_ref?: string;
  customer_name?: string;
  model?: string;
  imei?: string;
  total_price_xaf?: number;
  installment_count?: number;
  /** Enrôlement « 2 scans » : UUID d'identité proposé par le téléphone, repris VERBATIM. */
  device_id?: string;
  /** Informatif (support/dashboard), issu du QR d'identité. */
  android_release?: string;
  app_version?: string;
}

/** Résultat d'une confirmation : écran de synthèse + (si succès) le QR à poster en photo. */
export interface EnrollConfirmResult {
  screen: Screen;
  /** Présent uniquement en cas de succès : image QR (PROV1) à envoyer via sendPhoto. */
  photo?: {
    /** Octets PNG du QR (le secret vit dans les pixels, jamais en clair ailleurs). */
    bytes: Uint8Array;
    /** Légende neutre — NE contient jamais le payload ni le secret. */
    caption: string;
  };
}

const lpBack: InlineButton = { text: "🔒 Lock-Pay", callback_data: "nav:lockpay" };

function serviceUnavailable(deps: EnrollDeps): Screen {
  return { text: "Service indisponible.", reply_markup: { inline_keyboard: [deps.homeRow] } };
}

/** Détecte une réponse à un prompt d'enrôlement et renvoie l'étape concernée (ou null). */
export function parseLpeTag(text: string): EnrollStep | null {
  const match = String(text ?? "").match(/#LPE:(identity|customer_ref|customer_name|model|imei|total)\s*$/);
  return match ? (match[1] as EnrollStep) : null;
}

/** Construit un prompt force_reply avec le marqueur d'étape en fin de texte. */
function promptScreen(step: EnrollStep, instructions: string, placeholder: string): Screen {
  return {
    text: `${instructions}\n\n${LPE_TAG_PREFIX}${step}`,
    reply_markup: { force_reply: true, input_field_placeholder: placeholder },
  };
}

// ── Accès au brouillon (lock_pay.enroll_draft) ───────────────────────────────

async function loadDraft(deps: EnrollDeps, telegramUserId: string): Promise<EnrollDraft | null> {
  const { data, error } = await deps.supabase
    .schema("lock_pay")
    .from("enroll_draft")
    .select("draft")
    .eq("telegram_user_id", telegramUserId)
    .maybeSingle();
  if (error || !data) return null;
  return (data.draft ?? {}) as EnrollDraft;
}

async function saveDraft(
  deps: EnrollDeps,
  telegramUserId: string,
  step: EnrollStep,
  draft: EnrollDraft,
): Promise<void> {
  await deps.supabase
    .schema("lock_pay")
    .from("enroll_draft")
    .upsert(
      { telegram_user_id: telegramUserId, step, draft, updated_at: new Date().toISOString() },
      { onConflict: "telegram_user_id" },
    );
}

async function deleteDraft(deps: EnrollDeps, telegramUserId: string): Promise<void> {
  try {
    await deps.supabase
      .schema("lock_pay")
      .from("enroll_draft")
      .delete()
      .eq("telegram_user_id", telegramUserId);
  } catch (error) {
    console.error("[lock_pay] enroll_draft delete failed", error);
  }
}

// ── Écran 1 : démarrage ──────────────────────────────────────────────────────

/**
 * Démarre un nouvel enrôlement : réinitialise le brouillon et demande le QR d'identité de l'appareil.
 *
 * Enrôlement « 2 scans » : l'app du téléphone neuf AFFICHE un QR `LOCKPAY-DEVID1|…`. L'opérateur le
 * scanne (ou colle le texte) → le modèle et l'UUID d'appareil sont pré-remplis, ce qui réduit la saisie
 * et garantit que le deviceId signé dans les codes de déblocage est bien celui du téléphone. L'opérateur
 * peut taper « - » pour saisir à la main (ancien flux à 6 étapes).
 */
export async function screenEnrollStart(staff: StaffMember, deps: EnrollDeps): Promise<Screen> {
  if (!deps.supabase) return serviceUnavailable(deps);
  await saveDraft(deps, staff.telegram_user_id, "identity", {});
  return promptScreen(
    "identity",
    "➕ <b>Enrôler un appareil à échéancier</b>\n\n" +
      "Étape 1 — <b>Identité de l'appareil</b>\n" +
      "Sur le téléphone : ouvrez l'app Lock-Pay → « Identité de l'appareil » et scannez (ou collez) le QR " +
      "<code>LOCKPAY-DEVID1|…</code> affiché.\n" +
      "Cela pré-remplit le modèle et l'identifiant.\n\n" +
      "Pas de QR ? Tapez <b>-</b> pour saisir à la main.",
    "Collez LOCKPAY-DEVID1|… ou -",
  );
}

// ── Réponses texte (étapes 1→5) ──────────────────────────────────────────────

/** Traite une réponse texte pour l'étape `step`, persiste, et renvoie l'écran suivant. */
export async function handleEnrollReply(
  staff: StaffMember,
  step: EnrollStep,
  text: string,
  deps: EnrollDeps,
): Promise<Screen> {
  if (!deps.supabase) return serviceUnavailable(deps);
  if (!TEXT_STEPS.includes(step)) return serviceUnavailable(deps);

  const draft = await loadDraft(deps, staff.telegram_user_id);
  if (!draft) {
    return {
      text: "⏳ Session d'enrôlement expirée. Touchez à nouveau « ➕ Enrôler un appareil ».",
      reply_markup: { inline_keyboard: [[lpBack], deps.homeRow] },
    };
  }

  const value = String(text ?? "").trim();

  switch (step) {
    case "identity": {
      // Saisie manuelle demandée → on bascule vers l'ancien flux (modèle tapé à l'étape dédiée).
      if (SKIP_IDENTITY_TOKENS.has(value.toLowerCase())) {
        await saveDraft(deps, staff.telegram_user_id, "customer_ref", draft);
        return promptScreen("customer_ref", REF_PROMPT, "ex. DOSSIER-204 ou 699123456");
      }
      const identity = parseDeviceIdentity(value);
      if (!identity) {
        return promptScreen(
          "identity",
          "❌ QR d'identité non reconnu. Attendu : <code>LOCKPAY-DEVID1|…</code> (5 champs).\n" +
            "Réessayez, ou tapez <b>-</b> pour saisir à la main.",
          "Collez LOCKPAY-DEVID1|… ou -",
        );
      }
      // deviceId repris VERBATIM : il est signé dans le HMAC des codes de déblocage (jamais reforgé).
      draft.device_id = identity.deviceId;
      draft.model = identity.model;
      draft.android_release = identity.androidRelease || undefined;
      draft.app_version = identity.appVersion || undefined;
      await saveDraft(deps, staff.telegram_user_id, "customer_ref", draft);
      return promptScreen(
        "customer_ref",
        `✅ Appareil reconnu : <b>${deps.escapeHtml(identity.model)}</b>\n\n${REF_PROMPT}`,
        "ex. DOSSIER-204 ou 699123456",
      );
    }
    case "customer_ref": {
      const res = validateName(value);
      if (!res.ok) {
        return promptScreen("customer_ref", "❌ Référence trop courte. Réessayez (Étape 1/6).", "ex. DOSSIER-204");
      }
      draft.customer_ref = res.value;
      await saveDraft(deps, staff.telegram_user_id, "customer_name", draft);
      return promptScreen(
        "customer_name",
        "Étape 2/6 — <b>Nom du client</b>\nLe nom affiché sur le dossier.",
        "ex. Alain Mballa",
      );
    }
    case "customer_name": {
      const res = validateName(value);
      if (!res.ok) {
        return promptScreen("customer_name", "❌ Nom trop court. Réessayez (Étape 2/6).", "ex. Alain Mballa");
      }
      draft.customer_name = res.value;
      // Modèle déjà connu via le scan d'identité → on saute l'étape modèle et on passe à l'IMEI.
      if (draft.model) {
        await saveDraft(deps, staff.telegram_user_id, "imei", draft);
        return promptScreen(
          "imei",
          "<b>IMEI</b> (14 à 16 chiffres)\n" +
            "Facultatif : tapez <b>-</b> pour passer cette étape.",
          "ex. 352099001761481 ou -",
        );
      }
      await saveDraft(deps, staff.telegram_user_id, "model", draft);
      return promptScreen(
        "model",
        "<b>Modèle de l'appareil</b>",
        "ex. Samsung Galaxy A15",
      );
    }
    case "model": {
      const res = validateModel(value);
      if (!res.ok) {
        return promptScreen("model", "❌ Modèle trop court. Réessayez (Étape 3/6).", "ex. Samsung Galaxy A15");
      }
      draft.model = res.value;
      await saveDraft(deps, staff.telegram_user_id, "imei", draft);
      return promptScreen(
        "imei",
        "Étape 4/6 — <b>IMEI</b> (14 à 16 chiffres)\n" +
          "Facultatif : tapez <b>-</b> pour passer cette étape.",
        "ex. 352099001761481 ou -",
      );
    }
    case "imei": {
      const res = validateImei(value);
      if (!res.ok) {
        return promptScreen(
          "imei",
          "❌ IMEI invalide (14 à 16 chiffres) — ou tapez <b>-</b> pour passer. Réessayez (Étape 4/6).",
          "ex. 352099001761481 ou -",
        );
      }
      draft.imei = res.value ?? "";
      await saveDraft(deps, staff.telegram_user_id, "total", draft);
      return promptScreen(
        "total",
        "Étape 5/6 — <b>Prix total à crédit (FCFA)</b>",
        "ex. 135000 ou 135k",
      );
    }
    case "total": {
      const amount = parseAmountXaf(value);
      if (amount === null) {
        return promptScreen("total", "❌ Montant non reconnu (ex. 135000 ou 135k). Réessayez (Étape 5/6).", "ex. 135000");
      }
      draft.total_price_xaf = amount;
      await saveDraft(deps, staff.telegram_user_id, "count", draft);
      return screenCountPicker(amount, deps);
    }
    default:
      return serviceUnavailable(deps);
  }
}

/** Étape 6 : choix du nombre de tranches (boutons inline). */
function screenCountPicker(total: number, deps: EnrollDeps): Screen {
  const buttons: InlineButton[][] = [];
  let rowBuf: InlineButton[] = [];
  for (const n of INSTALLMENT_COUNT_CHOICES) {
    const cb = `nav:lpe_n:${n}`;
    if (!deps.cbFits(cb)) continue;
    rowBuf.push({ text: n === 1 ? "1 (comptant)" : `${n} tranches`, callback_data: cb });
    if (rowBuf.length === 3) {
      buttons.push(rowBuf);
      rowBuf = [];
    }
  }
  if (rowBuf.length > 0) buttons.push(rowBuf);

  return {
    text:
      "Étape 6/6 — <b>Nombre de tranches</b>\n\n" +
      `Prix total : <b>${formatXaf(total)}</b>\n` +
      "Les échéances tombent tous les 30 jours (1ʳᵉ à +30 j). La dernière ajuste l'arrondi.",
    reply_markup: { inline_keyboard: [...buttons, [lpBack], deps.homeRow] },
  };
}

// ── Écran de confirmation (après choix du nombre de tranches) ─────────────────

/** Persiste le nombre de tranches et affiche le récapitulatif avec bouton Confirmer. */
export async function screenEnrollConfirm(
  staff: StaffMember,
  countRaw: string,
  deps: EnrollDeps,
): Promise<Screen> {
  if (!deps.supabase) return serviceUnavailable(deps);

  const count = parseInstallmentCount(Number(countRaw));
  const draft = await loadDraft(deps, staff.telegram_user_id);
  if (!draft || count === null) {
    return {
      text: "⏳ Session d'enrôlement expirée. Touchez à nouveau « ➕ Enrôler un appareil ».",
      reply_markup: { inline_keyboard: [[lpBack], deps.homeRow] },
    };
  }

  if (!draft.customer_ref || !draft.customer_name || !draft.model || typeof draft.total_price_xaf !== "number") {
    return {
      text: "❌ Données incomplètes. Recommencez l'enrôlement.",
      reply_markup: { inline_keyboard: [[lpBack], deps.homeRow] },
    };
  }

  draft.installment_count = count;
  await saveDraft(deps, staff.telegram_user_id, "confirm", draft);

  const esc = deps.escapeHtml;
  const schedule = splitInstallments(draft.total_price_xaf, count, new Date());
  const scheduleLines = schedule
    .map((row, i) => `  ${i + 1}. ${esc(row.due_date)} — <b>${formatXaf(row.amount_due_xaf)}</b>`)
    .join("\n");
  const imeiLine = draft.imei ? `\n📟 IMEI : <code>${esc(maskImei(draft.imei))}</code>` : "\n📟 IMEI : —";

  const confirmCb = "nav:lpe_go";
  const confirmRow = deps.cbFits(confirmCb)
    ? [{ text: "✅ Confirmer l'enrôlement", callback_data: confirmCb }]
    : null;

  return {
    text:
      "🧾 <b>Confirmer l'enrôlement</b>\n\n" +
      `👤 Client : <b>${esc(draft.customer_name)}</b>\n` +
      `🏷️ Réf : <code>${esc(draft.customer_ref)}</code>\n` +
      `📱 Modèle : <b>${esc(draft.model)}</b>` +
      imeiLine +
      `\n💰 Total : <b>${formatXaf(draft.total_price_xaf)}</b>\n` +
      `📆 Tranches : <b>${count}</b> · durées de déblocage ${(DEFAULT_ALLOWED_DURATIONS as readonly number[]).join("/")} j · code ${DEFAULT_CODE_DIGITS} chiffres\n\n` +
      "<b>Échéancier :</b>\n" +
      scheduleLines +
      "\n\nUn QR de provisioning sera affiché — à faire scanner par l'app sur l'appareil.",
    reply_markup: {
      inline_keyboard: confirmRow ? [confirmRow, [lpBack], deps.homeRow] : [[lpBack], deps.homeRow],
    },
  };
}

// ── Confirmation : appel de l'edge + QR ──────────────────────────────────────

function confirmFail(text: string, deps: EnrollDeps): EnrollConfirmResult {
  return { screen: { text, reply_markup: { inline_keyboard: [[lpBack], deps.homeRow] } } };
}

/**
 * Appelle `enroll_device` (POST + x-lock-pay-secret), puis prépare le QR PROV1.
 * En cas de succès : supprime le brouillon et renvoie {screen récap, photo QR}.
 * Le payload (secret en clair) n'est JAMAIS journalisé ni mis en légende — uniquement dans le QR.
 */
export async function actionEnrollConfirm(
  staff: StaffMember,
  deps: EnrollDeps,
): Promise<EnrollConfirmResult> {
  if (!deps.supabase) return { screen: serviceUnavailable(deps) };
  if (!deps.functionsBaseUrl || !deps.operatorSecret) {
    return confirmFail("⚠️ Service d'enrôlement non configuré (secret opérateur absent). Prévenir la technique.", deps);
  }

  const draft = await loadDraft(deps, staff.telegram_user_id);
  if (
    !draft ||
    !draft.customer_ref ||
    !draft.customer_name ||
    !draft.model ||
    typeof draft.total_price_xaf !== "number" ||
    typeof draft.installment_count !== "number"
  ) {
    return confirmFail("⏳ Session d'enrôlement expirée ou incomplète. Recommencez.", deps);
  }

  const doFetch = deps.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch(`${deps.functionsBaseUrl}/enroll_device`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-lock-pay-secret": deps.operatorSecret },
      body: JSON.stringify({
        customer_ref: draft.customer_ref,
        customer_name: draft.customer_name,
        model: draft.model,
        imei: draft.imei ?? "",
        total_price_xaf: draft.total_price_xaf,
        installment_count: draft.installment_count,
        // Enrôlement « 2 scans » : deviceId repris verbatim (absent → l'edge en génère un).
        device_id: draft.device_id ?? undefined,
        android_release: draft.android_release ?? undefined,
        app_version: draft.app_version ?? undefined,
        actor_staff_id: staff.id ?? null, // réf staff ERP, jamais une donnée client
        actor_name: staff.name ?? null,
      }),
    });
  } catch {
    return confirmFail("⚠️ Service d'enrôlement injoignable. Vérifiez la connexion et réessayez.", deps);
  }

  let body: Record<string, unknown> = {};
  try {
    body = await res.json();
  } catch {
    body = {};
  }

  if (!res.ok) {
    const code = typeof body.error === "string" ? body.error : undefined;
    return confirmFail(mapEnrollError(res.status, code), deps);
  }

  const payload = typeof body.payload === "string" ? body.payload : "";
  const deviceId = typeof body.device_id === "string" ? body.device_id : "";
  if (!payload || !deviceId) {
    return confirmFail("❌ Réponse inattendue du service d'enrôlement.", deps);
  }

  // Génère le QR (le payload — donc le secret — vit UNIQUEMENT dans les pixels de l'image).
  let bytes: Uint8Array;
  try {
    bytes = await qrPngBytes(payload);
  } catch (error) {
    console.error("[lock_pay] qr generation failed", error);
    // L'appareil est bien créé côté serveur ; on évite de laisser un brouillon fantôme.
    await deleteDraft(deps, staff.telegram_user_id);
    return confirmFail(
      "⚠️ Appareil enrôlé, mais le QR n'a pas pu être généré. Re-provisionnez via le script technique.",
      deps,
    );
  }

  await deleteDraft(deps, staff.telegram_user_id);

  const esc = deps.escapeHtml;
  const screen: Screen = {
    text:
      "✅ <b>Appareil enrôlé</b>\n\n" +
      `📱 <b>${esc(draft.model)}</b> — ${esc(draft.customer_name)}\n` +
      `💰 ${formatXaf(draft.total_price_xaf)} · ${draft.installment_count} tranche(s)\n\n` +
      "📷 <b>QR de provisioning ci-dessus</b> : faites-le scanner par l'app sur l'appareil. " +
      "Il ne sera pas réaffiché — relancez un enrôlement si besoin.",
    reply_markup: {
      inline_keyboard: [[{ text: "➕ Enrôler un autre", callback_data: "nav:lp_enroll" }], [lpBack], deps.homeRow],
    },
  };

  return {
    screen,
    photo: {
      bytes,
      // Légende neutre : aucun secret, aucun payload ici.
      caption: "📷 QR de provisioning Lock-Pay — à scanner avec l'app sur l'appareil.",
    },
  };
}

/** Traduit le code d'erreur de `enroll_device` en message FR actionnable. */
export function mapEnrollError(status: number, errorCode?: string): string {
  switch (errorCode) {
    case "customer_ref_invalid":
    case "customer_name_invalid":
    case "model_invalid":
    case "imei_invalid":
    case "total_invalid":
    case "installment_count_invalid":
      return "❌ Donnée invalide. Recommencez l'enrôlement.";
    case "device_id_invalid":
      return "❌ Identifiant d'appareil invalide. Rescannez le QR d'identité (LOCKPAY-DEVID1).";
    case "unauthorized":
      return "🔒 Service d'enrôlement indisponible (authentification opérateur refusée).";
    case "server_misconfigured":
      return "⚠️ Service d'enrôlement mal configuré (secrets manquants). Prévenir la technique.";
    case "encrypt_failed":
    case "device_insert_failed":
    case "installment_insert_failed":
      return "⚠️ Enregistrement impossible pour le moment. Réessayez.";
    default:
      if (status === 401) return "🔒 Service d'enrôlement indisponible (authentification refusée).";
      if (status >= 500) return "⚠️ Service d'enrôlement indisponible. Réessayez dans un instant.";
      return "❌ Enrôlement impossible.";
  }
}
