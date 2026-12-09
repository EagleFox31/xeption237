/**
 * Telegram Bot — Lock-Pay : enrôlement guidé d'un appareil vendu à crédit, 100 % in-chat.
 *
 * Parcours (réservé Direction, gate de rang fait côté routeur) :
 *   ➕ Enrôler → customer_name → model → imei → total → nb tranches (boutons)
 *   (la référence client `LPE-####` est désormais générée par la base, migration 20261208_001)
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
import { LOCK_PAY_APP_DOWNLOAD_CB } from "./lockPayApp.ts";
import { DEFAULT_ALLOWED_DURATIONS, DEFAULT_CODE_DIGITS } from "./lockPayCode.ts";
import type { InlineButton, Screen, StaffMember } from "./telegramCashScreens.ts";
import { formatXaf, maskImei } from "./telegramLockPay.ts";
import {
  generatePairCode,
  INSTALLMENT_COUNT_CHOICES,
  type InstallmentRow,
  PAIR_PAYLOAD_PREFIX,
  parseAmountXaf,
  parseCustomSchedule,
  parseDeviceIdentity,
  parseInstallmentCount,
  splitInstallments,
  validateImei,
  validateModel,
  validateName,
} from "./lockPayEnroll.ts";

/** Étapes de la saisie guidée. Les premières sont des réponses texte (force_reply + tag `#LPE:`). */
export type EnrollStep =
  | "identity"
  | "customer_name"
  | "model"
  | "imei"
  | "total"
  | "count"
  | "schedule"
  | "confirm";

/** Marqueur caché en fin de prompt force_reply → permet de router la réponse vers la bonne étape. */
const LPE_TAG_PREFIX = "#LPE:";

/** Étapes texte valides pour le tag (count/confirm passent par des boutons, pas par une réponse). */
const TEXT_STEPS: EnrollStep[] = ["identity", "customer_name", "model", "imei", "total", "schedule"];

/** Valeurs tapées par l'opérateur pour sauter le scan d'identité et saisir à la main. */
const SKIP_IDENTITY_TOKENS = new Set(["-", "skip", "passer", "manuel", "manuelle"]);

/**
 * Invite « nom du client », réutilisée après le scan d'identité comme en saisie manuelle.
 * La référence client n'est plus demandée : la base l'attribue automatiquement (séquence `LPE-####`,
 * migration 20261208_001). Le nom est donc la première information saisie par l'opérateur.
 */
const NAME_PROMPT =
  "<b>Nom du client</b>\n" +
  "Le nom affiché sur le dossier.";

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
  customer_name?: string;
  model?: string;
  imei?: string;
  total_price_xaf?: number;
  installment_count?: number;
  /**
   * Échéancier PERSONNALISÉ (optionnel) : dates + montants libres saisis par la Direction. Présent →
   * prime sur `installment_count` et est envoyé verbatim à l'edge `enroll_device`. Aucune donnée secrète.
   */
  installments?: InstallmentRow[];
  /** Enrôlement « 2 scans » : UUID d'identité proposé par le téléphone, repris VERBATIM. */
  device_id?: string;
  /** Informatif (support/dashboard), issu du QR d'identité (2 scans) ou de l'annonce (appairage-push). */
  android_release?: string;
  app_version?: string;
  /**
   * Flux « appairage-push » : code de la session d'appairage (lock_pay.pairing) qui a pré-rempli ce
   * brouillon. Présent → au confirm, le provisioning est livré au téléphone via cette session (polling
   * TLS) en plus du QR affiché. Absent → flux « 2 scans » classique (QR scanné à l'écran).
   */
  pair_code?: string;
  /**
   * Flux « modèle B » (1 scan = QR d'install app) : l'appareil s'est auto-annoncé et attend dans
   * `lock_pay.enrollment_request` (clé = device_id). Présent → au confirm, le provisioning PROV1 est
   * écrit sur cette file (status 'announced' → 'ready') ; le téléphone le récupère ensuite par polling
   * (`lockpay_provision_status` par deviceId). Mutuellement exclusif avec `pair_code`.
   */
  model_b?: boolean;
}

/** TTL d'une session d'appairage : au-delà, le téléphone doit faire relancer l'appairage par le staff. */
const PAIRING_TTL_MS = 30 * 60 * 1000;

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
  const match = String(text ?? "").match(/#LPE:(identity|customer_name|model|imei|total|schedule)\s*$/);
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

// ── Flux « appairage-push » : ouverture de session + reprise après annonce ────

/**
 * Démarre un enrôlement par APPAIRAGE : ouvre une session `lock_pay.pairing` et affiche le QR
 * `LOCKPAY-PAIR1|{pairCode}`. Le téléphone le scanne pendant son onboarding, s'annonce à l'edge
 * `lockpay_announce` (qui pré-remplit le brouillon et notifie le staff), puis récupère son provisioning
 * par polling (`lockpay_provision_status`). Le staff ne saisit QUE le dossier + les échéances ensuite.
 *
 * Renvoie {screen, photo} comme la confirmation : le routeur envoie le QR en photo puis le texte.
 */
export async function screenEnrollStartPush(
  staff: StaffMember,
  deps: EnrollDeps,
): Promise<EnrollConfirmResult> {
  if (!deps.supabase) return { screen: serviceUnavailable(deps) };

  // Nouvelle session d'appairage : on repart propre (un éventuel brouillon en cours est abandonné).
  await deleteDraft(deps, staff.telegram_user_id);

  // pairCode UNIQUE : collision ~nulle (60 bits) mais on réessaie sur unique_violation (23505) par robustesse.
  let pairCode = "";
  let inserted = false;
  for (let attempt = 0; attempt < 3 && !inserted; attempt++) {
    pairCode = generatePairCode();
    const { error } = await deps.supabase
      .schema("lock_pay")
      .from("pairing")
      .insert({
        pair_code: pairCode,
        staff_telegram_id: staff.telegram_user_id,
        status: "pending",
        expires_at: new Date(Date.now() + PAIRING_TTL_MS).toISOString(),
      });
    if (!error) {
      inserted = true;
      break;
    }
    if ((error as { code?: string })?.code !== "23505") {
      console.error("[lock_pay] pairing insert failed", error.message);
      return confirmFail("⚠️ Impossible d'ouvrir l'appairage. Réessayez.", deps);
    }
  }
  if (!inserted) return confirmFail("⚠️ Impossible d'ouvrir l'appairage (collision). Réessayez.", deps);

  let bytes: Uint8Array;
  try {
    bytes = await qrPngBytes(`${PAIR_PAYLOAD_PREFIX}|${pairCode}`);
  } catch (error) {
    console.error("[lock_pay] pair qr generation failed", error);
    return confirmFail("⚠️ QR d'appairage non généré. Réessayez.", deps);
  }

  const screen: Screen = {
    text:
      "➕ <b>Enrôler un appareil (appairage)</b>\n\n" +
      "📷 <b>QR d'appairage ci-dessus</b> — sur le téléphone : ouvrez l'app Lock-Pay → « Appairer avec le vendeur » et scannez-le.\n\n" +
      "Dès que l'appareil s'annonce, vous recevrez un message pour saisir le dossier et les échéances.\n" +
      "⏱️ Valable 30 minutes.",
    reply_markup: { inline_keyboard: [[lpBack], deps.homeRow] },
  };
  return {
    screen,
    photo: { bytes, caption: "📷 QR d'appairage Lock-Pay — à scanner sur l'appareil neuf." },
  };
}

/**
 * Reprise après annonce (bouton « Configurer les échéances » du message envoyé par `lockpay_announce`).
 * Le brouillon a été pré-rempli (device_id/model + pair_code, étape `customer_name`) par l'edge ; on
 * (re)pose simplement l'invite « nom du client ». Pas d'appareil en attente → message neutre.
 */
export async function screenEnrollResume(staff: StaffMember, deps: EnrollDeps): Promise<Screen> {
  if (!deps.supabase) return serviceUnavailable(deps);
  const draft = await loadDraft(deps, staff.telegram_user_id);
  if (!draft || !draft.device_id) {
    return {
      text: "⏳ Aucun appareil en attente d'appairage. Touchez « ➕ Enrôler un appareil ».",
      reply_markup: { inline_keyboard: [[lpBack], deps.homeRow] },
    };
  }
  const modelLine = draft.model ? `✅ Appareil appairé : <b>${deps.escapeHtml(draft.model)}</b>\n\n` : "";
  return promptScreen("customer_name", `${modelLine}${NAME_PROMPT}`, "ex. Alain Mballa");
}

// ── Flux « modèle B » (1 scan = QR d'install) : rattachement depuis la notif Direction ───────

/**
 * Format d'UUID attendu pour un device_id (route `nav:lpb_attach:{deviceId}` / `:lpb_reject:`).
 * Garde-fou côté bot : évite une requête inutile si le callback_data est corrompu.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Bouton « Rattacher / échéancier » de la notif « appareil non rattaché » (émise par `lockpay_announce`).
 * L'appareil s'est auto-annoncé (modèle B) et attend dans `lock_pay.enrollment_request`. Le membre de
 * la Direction qui tape ce bouton DEVIENT le propriétaire du brouillon : on l'amorce avec le device_id
 * + le modèle issus de la file, marqué `model_b`, puis on (re)pose l'invite « nom du client ».
 *
 * États : `announced` → OK (rattachement) ; `ready`/`consumed` → déjà traité ; sinon → file expirée/absente.
 */
export async function screenEnrollAttach(
  staff: StaffMember,
  deviceId: string,
  deps: EnrollDeps,
): Promise<Screen> {
  if (!deps.supabase) return serviceUnavailable(deps);
  const id = String(deviceId ?? "").trim();
  if (!UUID_RE.test(id)) {
    return {
      text: "❌ Identifiant d'appareil invalide. Rouvrez la notification d'annonce.",
      reply_markup: { inline_keyboard: [[lpBack], deps.homeRow] },
    };
  }

  const { data: row, error } = await deps.supabase
    .schema("lock_pay")
    .from("enrollment_request")
    .select("status, model, android_release, app_version")
    .eq("device_id", id)
    .maybeSingle();
  if (error || !row) {
    return {
      text: "⏳ Cet appareil n'est plus en attente (file expirée ou introuvable). Demandez-lui de relancer l'app.",
      reply_markup: { inline_keyboard: [[lpBack], deps.homeRow] },
    };
  }

  const status = String(row.status);
  if (status === "ready" || status === "consumed") {
    return {
      text: "✅ Cet appareil a déjà été rattaché et provisionné.",
      reply_markup: { inline_keyboard: [[lpBack], deps.homeRow] },
    };
  }
  if (status !== "announced") {
    return {
      text: "⏳ Cet appareil n'est plus en attente (file expirée ou refusée). Demandez-lui de relancer l'app.",
      reply_markup: { inline_keyboard: [[lpBack], deps.homeRow] },
    };
  }

  const model = typeof row.model === "string" && row.model.trim() ? row.model.trim() : undefined;
  await saveDraft(deps, staff.telegram_user_id, "customer_name", {
    device_id: id,
    model,
    android_release: typeof row.android_release === "string" ? row.android_release : undefined,
    app_version: typeof row.app_version === "string" ? row.app_version : undefined,
    model_b: true,
  });

  const modelLine = model ? `✅ Appareil à rattacher : <b>${deps.escapeHtml(model)}</b>\n\n` : "";
  return promptScreen("customer_name", `${modelLine}${NAME_PROMPT}`, "ex. Alain Mballa");
}

/**
 * Bouton « Ignorer » de la notif « appareil non rattaché » : marque la file `rejected` (gardé sur
 * `announced`). Idempotent et sans effet de bord sur un appareil déjà traité. Aucune donnée client ici.
 */
export async function actionEnrollReject(
  staff: StaffMember,
  deviceId: string,
  deps: EnrollDeps,
): Promise<Screen> {
  if (!deps.supabase) return serviceUnavailable(deps);
  const id = String(deviceId ?? "").trim();
  if (!UUID_RE.test(id)) {
    return {
      text: "❌ Identifiant d'appareil invalide.",
      reply_markup: { inline_keyboard: [[lpBack], deps.homeRow] },
    };
  }

  try {
    await deps.supabase
      .schema("lock_pay")
      .from("enrollment_request")
      .update({ status: "rejected", config: null })
      .eq("device_id", id)
      .eq("status", "announced");
  } catch (error) {
    console.error("[lock_pay] enrollment_request reject failed", (error as Error)?.message);
  }

  return {
    text: "🚫 Appareil ignoré. Il ne sera pas provisionné tant qu'il ne relance pas l'app.",
    reply_markup: { inline_keyboard: [[lpBack], deps.homeRow] },
  };
}

// ── Device déjà enrôlé : re-scan → mise à jour de l'app (pas de ré-enrôlement) ──────────────

/** Statut d'un appareil déjà présent dans `lock_pay.device` (sous-ensemble utile au bot). */
export interface KnownDevice {
  status: string;
}

/**
 * Cherche un appareil DÉJÀ enrôlé par son deviceId (= `lock_pay.device.id`, UUID repris verbatim).
 * `null` si absent (ou id non-UUID, ou erreur réseau) → l'appelant poursuit l'enrôlement normal.
 * Lecture seule, service_role ; ne touche à aucun secret.
 */
async function findKnownDevice(deps: EnrollDeps, deviceId: string): Promise<KnownDevice | null> {
  const id = String(deviceId ?? "").trim();
  if (!UUID_RE.test(id)) return null;
  try {
    const { data, error } = await deps.supabase
      .schema("lock_pay")
      .from("device")
      .select("status")
      .eq("id", id)
      .maybeSingle();
    if (error || !data) return null;
    return { status: String(data.status ?? "") };
  } catch (error) {
    console.error("[lock_pay] device lookup failed", (error as Error)?.message);
    return null;
  }
}

/** Libellé court et neutre du statut d'un appareil connu (jamais de donnée client). */
function deviceStatusLabel(status: string): string {
  switch (status) {
    case "active":
      return "verrouillage actif (échéancier en cours)";
    case "settled":
      return "dossier soldé (appareil libéré)";
    case "pending":
      return "en attente de provisioning";
    default:
      return status ? `statut « ${status} »` : "déjà enrôlé";
  }
}

/**
 * Écran « appareil déjà enrôlé » : on refuse un second enrôlement du même deviceId et on oriente vers
 * la MISE À JOUR de l'app. La MàJ est portée par `device_heartbeat` (cible = release active) ; le bouton
 * « Télécharger l'app » (routeur `nav:lp_app`, QR de l'APK release) couvre la réinstallation manuelle
 * requise lors d'une transition de signature (debug → release).
 */
function screenDeviceAlreadyEnrolled(
  identity: { model?: string },
  known: KnownDevice,
  deps: EnrollDeps,
): Screen {
  const modelLine = identity.model
    ? `📱 Appareil : <b>${deps.escapeHtml(identity.model)}</b>\n`
    : "";
  return {
    text:
      "ℹ️ <b>Cet appareil est déjà enrôlé</b>\n\n" +
      modelLine +
      `État : ${deviceStatusLabel(known.status)}.\n\n` +
      "Pas de ré-enrôlement nécessaire. Pour <b>mettre à jour l'app</b>, faites réinstaller la dernière " +
      "version via le QR ci-dessous (la mise à jour se propage aussi automatiquement à l'ouverture de l'app).",
    reply_markup: {
      inline_keyboard: [
        [{ text: "📲 Télécharger / mettre à jour l'app", callback_data: LOCK_PAY_APP_DOWNLOAD_CB }],
        [lpBack],
        deps.homeRow,
      ],
    },
  };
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
        await saveDraft(deps, staff.telegram_user_id, "customer_name", draft);
        return promptScreen("customer_name", NAME_PROMPT, "ex. Alain Mballa");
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
      // Device DÉJÀ enrôlé (re-scan d'un appareil connu) → ne pas ré-enrôler : proposer la mise à jour
      // de l'app (réinstallation via le QR release). La MàJ in-app passe par device_heartbeat ;
      // le staff n'a plus qu'à faire réinstaller l'APK release en cas de transition de signature.
      const known = await findKnownDevice(deps, identity.deviceId);
      if (known) {
        await deleteDraft(deps, staff.telegram_user_id);
        return screenDeviceAlreadyEnrolled(identity, known, deps);
      }
      // deviceId repris VERBATIM : il est signé dans le HMAC des codes de déblocage (jamais reforgé).
      draft.device_id = identity.deviceId;
      draft.model = identity.model;
      draft.android_release = identity.androidRelease || undefined;
      draft.app_version = identity.appVersion || undefined;
      await saveDraft(deps, staff.telegram_user_id, "customer_name", draft);
      return promptScreen(
        "customer_name",
        `✅ Appareil reconnu : <b>${deps.escapeHtml(identity.model)}</b>\n\n${NAME_PROMPT}`,
        "ex. Alain Mballa",
      );
    }
    case "customer_name": {
      const res = validateName(value);
      if (!res.ok) {
        return promptScreen("customer_name", "❌ Nom trop court. Réessayez (Étape 1/5).", "ex. Alain Mballa");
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
        return promptScreen("model", "❌ Modèle trop court. Réessayez (Étape 2/5).", "ex. Samsung Galaxy A15");
      }
      draft.model = res.value;
      await saveDraft(deps, staff.telegram_user_id, "imei", draft);
      return promptScreen(
        "imei",
        "Étape 3/5 — <b>IMEI</b> (14 à 16 chiffres)\n" +
          "Facultatif : tapez <b>-</b> pour passer cette étape.",
        "ex. 352099001761481 ou -",
      );
    }
    case "imei": {
      const res = validateImei(value);
      if (!res.ok) {
        return promptScreen(
          "imei",
          "❌ IMEI invalide (14 à 16 chiffres) — ou tapez <b>-</b> pour passer. Réessayez (Étape 3/5).",
          "ex. 352099001761481 ou -",
        );
      }
      draft.imei = res.value ?? "";
      await saveDraft(deps, staff.telegram_user_id, "total", draft);
      return promptScreen(
        "total",
        "Étape 4/5 — <b>Prix total à crédit (FCFA)</b>",
        "ex. 135000 ou 135k",
      );
    }
    case "total": {
      const amount = parseAmountXaf(value);
      if (amount === null) {
        return promptScreen("total", "❌ Montant non reconnu (ex. 135000 ou 135k). Réessayez (Étape 4/5).", "ex. 135000");
      }
      draft.total_price_xaf = amount;
      await saveDraft(deps, staff.telegram_user_id, "count", draft);
      return screenCountPicker(amount, deps);
    }
    case "schedule": {
      if (typeof draft.total_price_xaf !== "number") {
        return serviceUnavailable(deps);
      }
      const parsed = parseCustomSchedule(value, draft.total_price_xaf, new Date());
      if (!parsed.ok || !parsed.rows) {
        return promptScreen(
          "schedule",
          scheduleErrorMessage(parsed.error, draft.total_price_xaf) +
            "\n\nRéessayez : <b>une tranche par ligne</b>, <code>montant date</code> (<code>AAAA-MM-JJ</code>).",
          "50000 2026-12-20",
        );
      }
      draft.installments = parsed.rows;
      draft.installment_count = parsed.rows.length;
      await saveDraft(deps, staff.telegram_user_id, "confirm", draft);
      return buildEnrollConfirmScreen(draft, deps);
    }
    default:
      return serviceUnavailable(deps);
  }
}

/** Message FR actionnable pour un code d'erreur d'échéancier custom (parseCustomSchedule). */
function scheduleErrorMessage(code: string | undefined, total: number): string {
  switch (code) {
    case "schedule_empty":
      return "❌ Aucune tranche lue. Saisissez au moins une ligne.";
    case "schedule_too_many":
      return "❌ Trop de tranches (24 maximum).";
    case "schedule_line_invalid":
      return "❌ Ligne illisible : chaque ligne doit contenir une date <code>AAAA-MM-JJ</code>.";
    case "schedule_date_invalid":
      return "❌ Date invalide. Format attendu : <code>AAAA-MM-JJ</code> (ex. 2026-12-20).";
    case "schedule_date_past":
      return "❌ Une date est antérieure à aujourd'hui.";
    case "schedule_date_order":
      return "❌ Les dates doivent être strictement croissantes (pas deux fois la même).";
    case "schedule_amount_invalid":
      return "❌ Montant invalide : un entier &gt; 0 par tranche (ex. 50000 ou 50k).";
    case "schedule_sum_mismatch":
      return `❌ La somme des tranches doit faire exactement le total (<b>${formatXaf(total)}</b>).`;
    default:
      return "❌ Échéancier non reconnu.";
  }
}

/** Étape 5 : choix du nombre de tranches (boutons inline). */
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

  const customCb = "nav:lpe_custom";
  const customRow = deps.cbFits(customCb)
    ? [[{ text: "✍️ Personnaliser l'échéancier", callback_data: customCb }]]
    : [];

  return {
    text:
      "Étape 5/5 — <b>Nombre de tranches</b>\n\n" +
      `Prix total : <b>${formatXaf(total)}</b>\n` +
      "Les échéances tombent tous les 30 jours (1ʳᵉ à +30 j). La dernière ajuste l'arrondi.\n\n" +
      "Ou touchez <b>✍️ Personnaliser l'échéancier</b> pour fixer vos propres dates et montants.",
    reply_markup: { inline_keyboard: [...buttons, ...customRow, [lpBack], deps.homeRow] },
  };
}

/**
 * Invite à saisir un échéancier PERSONNALISÉ : une tranche par ligne, « montant date » (date ISO).
 * force_reply + tag `#LPE:schedule`. La réponse est parsée par `parseCustomSchedule` et doit sommer au total.
 */
export async function screenCustomSchedulePrompt(
  staff: StaffMember,
  deps: EnrollDeps,
): Promise<Screen> {
  if (!deps.supabase) return serviceUnavailable(deps);
  const draft = await loadDraft(deps, staff.telegram_user_id);
  if (!draft || typeof draft.total_price_xaf !== "number") {
    return {
      text: "⏳ Session d'enrôlement expirée. Touchez à nouveau « ➕ Enrôler un appareil ».",
      reply_markup: { inline_keyboard: [[lpBack], deps.homeRow] },
    };
  }
  await saveDraft(deps, staff.telegram_user_id, "schedule", draft);
  return promptScreen(
    "schedule",
    "✍️ <b>Échéancier personnalisé</b>\n\n" +
      `Prix total à répartir : <b>${formatXaf(draft.total_price_xaf)}</b>\n\n` +
      "Saisissez <b>une tranche par ligne</b>, au format <code>montant date</code> " +
      "(date en <code>AAAA-MM-JJ</code>), par exemple :\n" +
      "<code>50000 2026-12-20\n45000 2027-01-20\n40000 2027-02-20</code>\n\n" +
      "Dates croissantes, montants entiers &gt; 0, et la <b>somme doit faire le total</b>.",
    "50000 2026-12-20",
  );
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

  if (!draft.customer_name || !draft.model || typeof draft.total_price_xaf !== "number") {
    return {
      text: "❌ Données incomplètes. Recommencez l'enrôlement.",
      reply_markup: { inline_keyboard: [[lpBack], deps.homeRow] },
    };
  }

  // Choix d'un nombre de tranches → split auto : on efface tout échéancier custom précédemment saisi.
  draft.installment_count = count;
  draft.installments = undefined;
  await saveDraft(deps, staff.telegram_user_id, "confirm", draft);

  return buildEnrollConfirmScreen(draft, deps);
}

/**
 * Construit l'écran de confirmation à partir du brouillon (récap + échéancier + bouton Confirmer).
 * Échéancier affiché = `draft.installments` (custom) s'il existe, sinon le split auto par `installment_count`.
 * Suppose le brouillon déjà validé (client, modèle, total, échéancier) et persisté à l'étape `confirm`.
 */
function buildEnrollConfirmScreen(draft: EnrollDraft, deps: EnrollDeps): Screen {
  const esc = deps.escapeHtml;
  const total = draft.total_price_xaf as number;
  const schedule = draft.installments && draft.installments.length > 0
    ? draft.installments
    : splitInstallments(total, draft.installment_count as number, new Date());
  const count = schedule.length;
  const custom = !!(draft.installments && draft.installments.length > 0);
  const scheduleLines = schedule
    .map((row, i) => `  ${i + 1}. ${esc(row.due_date)} — <b>${formatXaf(row.amount_due_xaf)}</b>`)
    .join("\n");
  const imeiLine = draft.imei ? `\n📟 IMEI : <code>${esc(maskImei(draft.imei))}</code>` : "\n📟 IMEI : —";
  const trancheLine = custom
    ? `📆 Tranches : <b>${count}</b> (échéancier personnalisé)`
    : `📆 Tranches : <b>${count}</b> · échéances tous les 30 j`;

  const confirmCb = "nav:lpe_go";
  const confirmRow = deps.cbFits(confirmCb)
    ? [{ text: "✅ Confirmer l'enrôlement", callback_data: confirmCb }]
    : null;

  return {
    text:
      "🧾 <b>Confirmer l'enrôlement</b>\n\n" +
      `👤 Client : <b>${esc(draft.customer_name as string)}</b>\n` +
      `📱 Modèle : <b>${esc(draft.model as string)}</b>` +
      imeiLine +
      `\n💰 Total : <b>${formatXaf(total)}</b>\n` +
      trancheLine +
      ` · durées de déblocage ${(DEFAULT_ALLOWED_DURATIONS as readonly number[]).join("/")} j · code ${DEFAULT_CODE_DIGITS} chiffres\n\n` +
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
        customer_name: draft.customer_name,
        model: draft.model,
        imei: draft.imei ?? "",
        total_price_xaf: draft.total_price_xaf,
        installment_count: draft.installment_count,
        // Échéancier personnalisé (si saisi) : prime sur installment_count, revalidé par l'edge.
        installments: draft.installments ?? undefined,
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

  // Flux « appairage-push » : livrer le provisioning au téléphone via la session d'appairage (polling TLS).
  // On écrit le payload PROV1 sur la session (status 'ready') AVANT la génération du QR, pour que le
  // téléphone soit provisionné même si l'image QR échoue. Transition gardée sur status='announced'
  // (le téléphone s'est bien annoncé) ; best-effort : le QR affiché reste le filet de secours.
  if (draft.pair_code) {
    try {
      const { error: pairErr } = await deps.supabase
        .schema("lock_pay")
        .from("pairing")
        .update({ status: "ready", config: payload, ready_at: new Date().toISOString() })
        .eq("pair_code", draft.pair_code)
        .eq("status", "announced");
      if (pairErr) console.error("[lock_pay] pairing ready update failed", pairErr.message);
    } catch (error) {
      console.error("[lock_pay] pairing ready update threw", (error as Error)?.message);
    }
  }

  // Flux « modèle B » (1 scan = QR d'install) : livrer le provisioning via la file `enrollment_request`
  // (polling TLS par deviceId). Même principe que l'appairage : on écrit PROV1 sur la file (status 'ready')
  // AVANT le QR, transition gardée sur status='announced'. Le deviceId de la file EST celui qu'`enroll_device`
  // a matérialisé en `device.id` — on cible par `draft.device_id`. Best-effort : le QR reste le filet.
  if (draft.model_b && draft.device_id) {
    try {
      const { error: reqErr } = await deps.supabase
        .schema("lock_pay")
        .from("enrollment_request")
        .update({ status: "ready", config: payload, ready_at: new Date().toISOString() })
        .eq("device_id", draft.device_id)
        .eq("status", "announced");
      if (reqErr) console.error("[lock_pay] enrollment_request ready update failed", reqErr.message);
    } catch (error) {
      console.error("[lock_pay] enrollment_request ready update threw", (error as Error)?.message);
    }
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
  // Push : le téléphone récupère son provisioning tout seul (polling) ; le QR reste un filet de secours.
  const provisioningLine = (draft.pair_code || draft.model_b)
    ? "📲 <b>L'appareil se configure automatiquement</b> (il a récupéré son provisioning). " +
      "Un QR de secours est affiché ci-dessus si besoin de le scanner manuellement."
    : "📷 <b>QR de provisioning ci-dessus</b> : faites-le scanner par l'app sur l'appareil. " +
      "Il ne sera pas réaffiché — relancez un enrôlement si besoin.";
  const screen: Screen = {
    text:
      "✅ <b>Appareil enrôlé</b>\n\n" +
      `📱 <b>${esc(draft.model)}</b> — ${esc(draft.customer_name)}\n` +
      `💰 ${formatXaf(draft.total_price_xaf)} · ${draft.installment_count} tranche(s)\n\n` +
      provisioningLine,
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
    case "schedule_empty":
    case "schedule_too_many":
    case "schedule_line_invalid":
    case "schedule_date_invalid":
    case "schedule_date_past":
    case "schedule_date_order":
    case "schedule_amount_invalid":
    case "schedule_sum_mismatch":
      return "❌ Échéancier personnalisé invalide. Recommencez la saisie des tranches.";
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
