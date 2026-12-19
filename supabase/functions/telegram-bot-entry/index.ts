/**
 * Xeption Bot — interactive private-chat entry point with menu-driven navigation.
 *
 * Staff identity comes only from telegram_staff_links (ERP link code or shared phone via
 * telegram_staff_link_by_phone). callback_data is not signed by Telegram: every screen
 * re-resolves the sender and checks its role server-side; state changes go through RPCs.
 *
 * /configure is protected by CRON_SECRET.
 * / receives Telegram updates signed by setWebhook(secret_token).
 */
// @ts-ignore — Deno npm specifier for Supabase Edge Functions runtime
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  HR_PERIODS, HR_TARGET_PRESETS_K, NO_STORE, ROLE_LABEL, UUID_RE,
  isHrPeriod, memberLine, objectivePrompt, parseObjectiveTag, parseTargetAmount,
  type HrMember, type HrPending, type HrPeriodKey
} from "../_shared/telegramHr.ts";
import {
  PAY_CODES, SALE_REASON_TEXT, isPayCode, parseCustomerReply, parseSaleTag, payLabel,
  saleCancelCb, saleConfirmCb, salePayCb, salePrompt, saleRecap, saleStartCb, type SaleLine,
  type PaymentSplitItem, saleMixedPromptCb, saleMixedChoiceCb, parseSaleMixedChoiceCb,
  saleMixedCashPrompt, parseMixedCashTag, saleTrocPromptCb, parseSaleTrocChoiceCb,
  parseSaleTrocMixedChoiceCb, parseTrocTag, parseTrocMixedCashTag
} from "../_shared/telegramSale.ts";
import {
  actionSaleTrocPrompt, actionSaleTrocRefReply, actionSaleTrocOpen,
  actionSaleTrocMixedCashReply, actionSaleTrocMixedOpen, type TelegramSaleTrocDeps
} from "../_shared/telegramSaleTrocScreens.ts";
import { buildSaleReceiptButton } from "../_shared/saleReceipt.ts";
import {
  SALE_BACK_FLAG, SALE_CANCEL_BACK, baseToken, isSaleToken, parseSaleSearchTag, saleBackCb, saleSearchCb,
  saleSearchPrompt, withSaleMode
} from "../_shared/telegramSaleMode.ts";
import {
  STOCK_REASON_TEXT, calculateProductPreset, parseCorrectionReply, parseManualSplitReply,
  parseReceiveReply, parseSplitTag, parseStockTag, presetRatios, splitTag, stockBulkBrandListCb,
  stockBulkCatListCb, stockBulkExecCb, stockBulkMenuCb, stockBulkPreviewCb, stockCorrectCb,
  stockReceiveCb, stockSplitManualCb, stockSplitPresetCb, stockSplitScreenCb, stockTag, type StockOp
} from "../_shared/telegramStock.ts";
import {
  CONDITION_OPTIONS, PC_TAG_NAME, PC_TAG_PRICE, PC_TAG_PUB_PRICE_PREFIX, PC_TAG_STOCK,
  PRODUCT_CATEGORIES, RAM_OPTIONS, STORAGE_OPTIONS, parsePcPubPriceTag, parsePcTag,
  parseProductPrice, parseProductStock, prodAiEnrichCb, prodChangePriceCb,
  prodCreateBrandAllCb, prodCreateBrandCb, prodCreateCancelCb, prodCreateCatCb, prodCreateCondCb,
  prodCreateConfirmCb, prodCreateDupCb, prodCreateRamCb, prodCreateSkipPhotosCb,
  prodCreateStartCb, prodCreateStorageCb, prodCreateStoreCb, prodPendingListCb,
  prodPublishCb, prodRejectCb, prodRejectConfirmCb, prodReviewCb, prodUnpublishCb, type ProductDraft,
  dedupeBrandOptions, filterBrandsForCategory, normalizeProductName
} from "../_shared/telegramProductCreate.ts";
import { deepseekChatJson } from "../_shared/deepseekTextJson.ts";
import { buildProductEnricherPrompt, parseProductEnricherOutput } from "../_shared/personas/productEnricher.ts";
import { parseStartPayload } from "../_shared/telegramStartPayload.ts";
import {
  type CashReportData,
  type InflowItem,
  type OutflowItem,
  type DebtItem,
  type StaffProgressItem,
  formatDateFr,
  formatMoney,
  parseAmount,
  parseExpenseLine,
  parseExpensesText,
  parseDebtsText,
  parseCustomerNameAndPhone,
  isLikelyAmount,
  isValidCustomerName,
  formatCustomerName,
  formatDailyCashReport,
  parseCrTag,
  crPrompt,
  type CrTag
} from "../_shared/telegramCashReport.ts";
import {
  screenCashReportChooseStore as screenCashReportChooseStoreExt,
  screenCashReportHub as screenCashReportHubExt,
  screenCashReportExpenses as screenCashReportExpensesExt,
  screenCashReportPreview as screenCashReportPreviewExt,
  actionCashReportSubmit as actionCashReportSubmitExt,
  handleCashReportActionReply,
  EXPENSE_PRESETS
} from "../_shared/telegramCashScreens.ts";
import {
  screenCashReportDebts as screenCashReportDebtsExt,
  handleDebtReply,
  type TelegramDebtDeps
} from "../_shared/telegramDebtScreens.ts";
import {
  screenLockPayDevices as screenLockPayDevicesExt,
  screenLockPayDevice as screenLockPayDeviceExt,
  screenLockPayUnlockMode as screenLockPayUnlockModeExt,
  actionGenerateUnlockCode as actionGenerateUnlockCodeExt,
  actionNotifyDeviceUnlock as actionNotifyDeviceUnlockExt,
  screenLockPayBlockConfirm as screenLockPayBlockConfirmExt,
  actionLockPayBlock as actionLockPayBlockExt,
  screenLockPayMarkPaidConfirm as screenLockPayMarkPaidConfirmExt,
  actionLockPayMarkPaid as actionLockPayMarkPaidExt,
  screenLockPayMarkPaidAmountPrompt,
  handleLockPayAmountReply as handleLockPayAmountReplyExt,
  parseLppTag,
  type LockPayDeps
} from "../_shared/telegramLockPay.ts";
import {
  screenEnrollStart as screenEnrollStartExt,
  screenEnrollStartPush as screenEnrollStartPushExt,
  screenEnrollResume as screenEnrollResumeExt,
  handleEnrollReply as handleEnrollReplyExt,
  screenEnrollConfirm as screenEnrollConfirmExt,
  screenCustomSchedulePrompt as screenCustomSchedulePromptExt,
  actionEnrollConfirm as actionEnrollConfirmExt,
  screenEnrollAttach as screenEnrollAttachExt,
  actionEnrollReject as actionEnrollRejectExt,
  parseLpeTag,
  type EnrollDeps,
  type EnrollStep
} from "../_shared/telegramLockPayEnroll.ts";
import { qrPngBytes } from "../_shared/lockPayQr.ts";
import { LOCK_PAY_APK_URL_DEFAULT, buildAppDownloadCaption, formatReleaseVersionLabel } from "../_shared/lockPayApp.ts";
import { handleDigestAckCallback } from "../_shared/telegramDigestAck.ts";
import { handleOrderActionCallback, type OrderRpcAction } from "../_shared/telegramOrderActions.ts";


declare const Deno: {
  env: { get(key: string): string | undefined };
  serve(handler: (request: Request) => Promise<Response> | Response): void;
};

const token = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
const adminSecret = Deno.env.get("CRON_SECRET") ?? "";
// Served through the main domain (vercel.json proxy): some mobile carriers reset *.workers.dev.
const miniApp = "https://www.xeptionetwork.shop/staff";
const webhookUrl = "https://tawnusmfyvugqczaydat.supabase.co/functions/v1/telegram-bot-entry";
const encoder = new TextEncoder();

type Obj = Record<string, unknown>;

interface Store {
  id: string;
  name: string;
  code: string;
  is_default?: boolean;
}

interface StaffMember {
  telegram_user_id: string;
  auth_user_id: string;
  id: string;
  name: string;
  role: string;
  rank: number;
  store: Store | null;
  /** Store last opened by direction in the bot; scopes free-text search. */
  scope_store_code: string | null;
}

interface InlineButton {
  text: string;
  callback_data?: string;
  web_app?: { url: string };
  url?: string;
}

interface Screen {
  text: string;
  reply_markup: {
    inline_keyboard?: InlineButton[][];
    force_reply?: boolean;
    input_field_placeholder?: string;
  };
}

/** Same ranks as the Mini App API and the SQL RPCs. Unknown roles have no access. */
const ROLE_RANK: Record<string, number> = {
  vendeur: 0, editor: 0,
  responsable: 1, manager: 1, manager_vente: 1,
  direction: 2, admin: 2,
  super_admin: 3
};
const RANK_RESPONSABLE = 1;
const RANK_DIRECTION = 2;

function constantTimeEqual(actual: string, expected: string): boolean {
  const a = encoder.encode(actual);
  const b = encoder.encode(expected);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function webhookSecret(): Promise<string> {
  const raw = encoder.encode("xeption-telegram-bot-entry:" + adminSecret);
  const hash = await crypto.subtle.digest("SHA-256", raw);
  return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, "0")).join("");
}

function json(status: number, value: object): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" }
  });
}

async function telegram(method: string, body?: Obj): Promise<Obj> {
  if (!token) throw new Error("Missing Telegram token");
  const res = await fetch("https://api.telegram.org/bot" + token + "/" + method, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(10000)
  });
  const result = (await res.json()) as Obj;
  if (!res.ok || result.ok !== true) throw new Error("Telegram operation failed: " + method);
  return result;
}

/**
 * Envoie une image (upload multipart) — `telegram()` ne poste que du JSON. Utilisé pour le QR de
 * provisioning Lock-Pay (Option A). La légende est du texte neutre : jamais le payload ni le secret.
 */
async function sendPhoto(chatId: number | string, bytes: Uint8Array, caption: string): Promise<void> {
  if (!token) throw new Error("Missing Telegram token");
  const form = new FormData();
  form.append("chat_id", String(chatId));
  form.append("caption", caption);
  // Les légendes sont rédigées en HTML (ex. buildAppDownloadCaption) : sans parse_mode, Telegram
  // affiche les balises <b>…</b> en clair. Toutes les légendes appelantes sont du HTML sûr (texte
  // neutre ou URL échappée via escapeHtml).
  form.append("parse_mode", "HTML");
  form.append("photo", new Blob([bytes as BlobPart], { type: "image/png" }), "provisioning.png");
  const res = await fetch("https://api.telegram.org/bot" + token + "/sendPhoto", {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(15000)
  });
  const result = (await res.json()) as Obj;
  if (!res.ok || result.ok !== true) throw new Error("Telegram operation failed: sendPhoto");
}

function db() {
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  return url && key ? createClient(url, key, { auth: { persistSession: false } }) : null;
}

const escapeHtml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const money = (value: unknown) =>
  value === null || value === undefined
    ? "—"
    : new Intl.NumberFormat("fr-FR").format(Number(value)) + " FCFA";

/** Telegram rejects the whole keyboard when one callback_data exceeds 64 bytes. */
const cbFits = (data: string) => encoder.encode(data).length <= 64;

const homeRow: InlineButton[] = [{ text: "🏠 Menu Principal", callback_data: "nav:main" }];

function deniedScreen(): Screen {
  return {
    text: "🔒 Cette section est réservée aux responsables et à la direction.",
    reply_markup: { inline_keyboard: [homeRow] }
  };
}

// ── Identification Staff ──────────────────────────────────────────────────────

const SHARE_PHONE_TEXT = "📱 Partager mon numéro";
const shareKeyboard = {
  keyboard: [[{ text: SHARE_PHONE_TEXT, request_contact: true }]],
  resize_keyboard: true,
  one_time_keyboard: true
};
const linkHint = "🔐 Associez d'abord votre compte : touchez « " + SHARE_PHONE_TEXT + " » (tapez /start s'il n'apparaît pas).";

async function staffByAuthUser(authUserId: string): Promise<Omit<StaffMember, "telegram_user_id" | "scope_store_code"> | null> {
  const supabase = db();
  if (!supabase) return null;
  const { data: auth, error: authError } = await supabase.auth.admin.getUserById(authUserId);
  const user = auth?.user;
  if (authError || !user?.email) return null;
  if (user.banned_until && Date.parse(user.banned_until) > Date.now()) return null;

  const email = String(user.email).trim().toLowerCase();
  const { data } = await supabase
    .from("staff")
    .select("id, name, email, role, stores(id, name, code)")
    .ilike("email", email)
    .limit(50);
  const row = (data ?? []).find((item: Obj) =>
    typeof item.email === "string" && item.email.trim().toLowerCase() === email) as Obj | undefined;
  if (!row) return null;
  const role = String(row.role ?? "").toLowerCase();
  const rank = ROLE_RANK[role];
  if (rank === undefined) return null;
  return {
    auth_user_id: authUserId,
    id: String(row.id),
    name: String(row.name ?? ""),
    role,
    rank,
    store: (row.stores as Store | null) ?? null
  };
}

async function getStaff(telegramUserId: string): Promise<StaffMember | null> {
  const supabase = db();
  if (!supabase || !/^\d{1,20}$/.test(telegramUserId)) return null;
  const { data: links } = await supabase
    .from("telegram_staff_links")
    .select("auth_user_id, scope_store_code")
    .eq("telegram_user_id", telegramUserId)
    .is("revoked_at", null)
    .limit(1);
  const authUserId = links?.[0]?.auth_user_id;
  if (typeof authUserId !== "string") return null;
  const staff = await staffByAuthUser(authUserId);
  if (!staff) return null;
  const scope = typeof links?.[0]?.scope_store_code === "string" ? links[0].scope_store_code : null;

  // Pour la Direction (Super Admin multi-boutiques sans boutique fixe), attribuer dynamiquement le scope ou le siège
  let resolvedStore = staff.store;
  if (!resolvedStore && staff.rank >= RANK_DIRECTION) {
    const stores = await listStores();
    resolvedStore = (scope ? stores.find(s => s.code === scope) : undefined)
      ?? stores.find(s => s.is_default) ?? stores[0] ?? null;
  }

  return {
    telegram_user_id: telegramUserId,
    ...staff,
    store: resolvedStore,
    scope_store_code: scope
  };
}

/** Remembers the store direction is browsing (null = network view). Writes only on change. */
async function rememberScope(staff: StaffMember, storeCode: string | null): Promise<void> {
  const supabase = db();
  if (!supabase || staff.rank < RANK_DIRECTION || staff.scope_store_code === storeCode) return;
  const { error } = await supabase
    .from("telegram_staff_links")
    .update({ scope_store_code: storeCode })
    .eq("telegram_user_id", staff.telegram_user_id);
  if (error) console.error("telegram-bot-entry: scope update failed", error);
  else staff.scope_store_code = storeCode;
}

/** Telegram ids of linked responsables / direction, sender excluded. */
async function managerTelegramIds(exclude: string): Promise<string[]> {
  const supabase = db();
  if (!supabase) return [];
  const { data } = await supabase
    .from("telegram_staff_links")
    .select("telegram_user_id, auth_user_id")
    .is("revoked_at", null)
    .limit(100);
  const ids: string[] = [];
  for (const link of (data ?? []) as { telegram_user_id: string; auth_user_id: string }[]) {
    if (link.telegram_user_id === exclude) continue;
    const staff = await staffByAuthUser(link.auth_user_id);
    if (staff && staff.rank >= RANK_RESPONSABLE) ids.push(link.telegram_user_id);
  }
  return ids;
}

async function listStores(): Promise<Store[]> {
  const supabase = db();
  if (!supabase) return [];
  const { data } = await supabase
    .from("stores")
    .select("id, name, code, is_default")
    .eq("active", true)
    .order("name");
  return (data ?? []) as Store[];
}

/** Code du magasin par défaut (is_default), à défaut le premier actif. */
async function defaultStoreCode(): Promise<string | undefined> {
  const stores = await listStores();
  return (stores.find(s => s.is_default) ?? stores[0])?.code;
}

/**
 * Store whose stock/sales a screen shows. Below direction the sender's own store always
 * wins, whatever the callback_data says; direction may pick one (or none = all stores).
 */
async function scopedStore(staff: StaffMember, storeCode?: string): Promise<Store | null> {
  if (staff.rank < RANK_DIRECTION) return staff.store;
  if (!storeCode) return null;
  return (await listStores()).find(s => s.code === storeCode) ?? null;
}

const scopeSuffix = (store: Store | null) => (store ? ":" + store.code : "");
const scopeLabel = (store: Store | null) => (store ? store.name : "Toutes boutiques");

const LINK_REFUSALS: Record<string, string> = {
  phone_not_found: "Ce numéro n'est enregistré pour aucun membre du staff. Demandez à la direction de l'ajouter dans l'ERP (écran Équipe).",
  phone_ambiguous: "Ce numéro est enregistré sur plusieurs fiches staff. La direction doit corriger l'ERP.",
  use_erp_code: "Votre rôle dans l'ERP ne donne pas accès à l'espace staff Telegram. Contactez la direction.",
  no_account: "Votre compte Xeption n'est pas encore activé et aucun membre de la direction n'est joignable sur Telegram. Demandez-lui de l'activer dans l'ERP (🔑, écran Équipe).",
  telegram_already_linked: "Ce compte Telegram est déjà associé à un autre membre du staff.",
  staff_already_linked: "Ce membre du staff est déjà associé à un autre compte Telegram. Contactez la direction."
};

/** Contact shared via request_contact. Only the sender's own number is accepted. */
async function handleContact(message: Obj, chatId: number | string): Promise<void> {
  const contact = message.contact as Obj;
  const fromId = (message.from as Obj | undefined)?.id;
  if (typeof fromId !== "number" || contact.user_id !== fromId || typeof contact.phone_number !== "string") {
    await telegram("sendMessage", {
      chat_id: chatId, reply_markup: shareKeyboard,
      text: "Pour des raisons de sécurité, seul votre propre numéro est accepté : utilisez le bouton « " + SHARE_PHONE_TEXT + " »."
    });
    return;
  }
  const supabase = db();
  if (!supabase) {
    await telegram("sendMessage", { chat_id: chatId, text: "Association indisponible pour le moment." });
    return;
  }
  const { data, error } = await supabase.rpc("telegram_staff_link_by_phone", {
    p_telegram_user_id: String(fromId), p_phone: contact.phone_number.slice(0, 32)
  });
  if (error || !data) {
    console.error("telegram-bot-entry: phone link failed", { code: error?.code });
    await telegram("sendMessage", { chat_id: chatId, text: "Association indisponible pour le moment." });
    return;
  }
  const result = data as LinkResult;
  if (!result.linked && result.reason === "no_account" && result.request_id) {
    await requestActivation(chatId, result);
    return;
  }
  if (!result.linked) {
    await telegram("sendMessage", {
      chat_id: chatId, reply_markup: { remove_keyboard: true },
      text: LINK_REFUSALS[result.reason ?? ""] ?? "Association refusée."
    });
    return;
  }
  await announceLink(chatId, String(fromId), result);
}

interface LinkResult {
  linked: boolean; changed?: boolean; reason?: string; name?: string;
  store?: string | null; notify_telegram_ids?: string[];
  request_id?: string; throttled?: boolean;
}

const staffLabel = (result: { name?: string; store?: string | null }) =>
  "<b>" + escapeHtml(result.name ?? "") + "</b>" + (result.store ? " · " + escapeHtml(result.store) : "");

/** Welcome the newly linked member, open their menu and alert the direction. */
async function announceLink(chatId: number | string, telegramUserId: string, result: LinkResult, skipAlertFor = ""): Promise<void> {
  await telegram("sendMessage", {
    chat_id: chatId, parse_mode: "HTML", reply_markup: { remove_keyboard: true },
    text: "✅ Compte associé : " + staffLabel(result) +
      "\n\nTapez <code>/stock iPhone 13</code> devant un client ou utilisez le menu ci-dessous."
  });
  const staff = await getStaff(telegramUserId);
  if (staff) await renderScreen(chatId, undefined, await screenMain(staff));
  if (!result.changed) return;
  for (const id of result.notify_telegram_ids ?? []) {
    if (id === skipAlertFor) continue;
    // A failed alert to one manager must not undo the link nor block the others.
    await telegram("sendMessage", {
      chat_id: id, parse_mode: "HTML",
      text: "🔗 " + staffLabel(result) + " a associé son Telegram à l'espace staff Xeption."
    }).catch(() => console.error("telegram-bot-entry: manager alert failed"));
  }
}

/** No Auth account yet: ask the linked direction to approve (✅ / ❌) from Telegram. */
async function requestActivation(chatId: number | string, result: LinkResult): Promise<void> {
  const removeKeyboard = { remove_keyboard: true };
  const keyboard = [[
    { text: "✅ Activer", callback_data: "nav:act:ok:" + result.request_id },
    { text: "❌ Refuser", callback_data: "nav:act:no:" + result.request_id }
  ]];
  let delivered = 0;
  for (const id of result.notify_telegram_ids ?? []) {
    await telegram("sendMessage", {
      chat_id: id, parse_mode: "HTML", reply_markup: { inline_keyboard: keyboard },
      text: "🆕 " + staffLabel(result) + " demande l'accès à l'espace staff Xeption " +
        "(numéro vérifié par Telegram).\n\nActiver crée son compte et l'associe à ce Telegram."
    }).then(() => delivered++)
      .catch(() => console.error("telegram-bot-entry: activation request alert failed"));
  }
  const text = delivered > 0 || result.throttled
    ? "⏳ Votre compte n'est pas encore activé. La direction a reçu votre demande : vous serez prévenu ici dès sa validation."
    : LINK_REFUSALS.no_account;
  await telegram("sendMessage", { chat_id: chatId, reply_markup: removeKeyboard, text });
}

/** A random password nobody sees: Telegram needs the account, not a login. */
function unusablePassword(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, x => x.toString(16).padStart(2, "0")).join("");
}

/** Direction decision on an activation request. Rank and single decision live in SQL. */
async function actionActivation(staff: StaffMember, decision: string, requestId: string): Promise<Screen> {
  const done: InlineButton[][] = [homeRow];
  if (staff.rank < RANK_DIRECTION) {
    return { text: "🔒 Activation réservée à la direction.", reply_markup: { inline_keyboard: done } };
  }
  const supabase = db();
  if (!supabase || (decision !== "ok" && decision !== "no") || !/^[0-9a-f-]{36}$/.test(requestId)) {
    return { text: "Action invalide.", reply_markup: { inline_keyboard: done } };
  }
  const { data, error } = await supabase.rpc("telegram_staff_activation_decide", {
    p_request_id: requestId, p_telegram_user_id: staff.telegram_user_id,
    p_decision: decision === "ok" ? "approve" : "reject"
  });
  if (error || !data) {
    if (error?.code !== "42501") console.error("telegram-bot-entry: activation decision failed", { code: error?.code });
    const text = error?.code === "42501" ? "🔒 Activation réservée à la direction." : "Activation indisponible pour le moment.";
    return { text, reply_markup: { inline_keyboard: done } };
  }
  const result = data as {
    changed: boolean; status?: string; reason?: string; telegram_user_id?: string;
    phone_digits?: string; email?: string; name?: string; store?: string | null;
  };
  const who = staffLabel(result);
  if (result.reason === "not_found") return { text: "❌ Demande introuvable.", reply_markup: { inline_keyboard: done } };
  if (result.reason === "stale") {
    return { text: "⚠️ Le numéro de " + who + " a changé dans l'ERP depuis la demande : demande annulée. Il doit repartager son numéro.", reply_markup: { inline_keyboard: done } };
  }
  if (!result.changed) {
    const state = result.status === "approved" ? "déjà activée" : "déjà refusée";
    return { text: "ℹ️ Demande de " + who + " " + state + ".", reply_markup: { inline_keyboard: done } };
  }
  const requester = result.telegram_user_id ?? "";

  if (result.status === "rejected") {
    await telegram("sendMessage", {
      chat_id: requester, text: "❌ Votre demande d'accès à l'espace staff a été refusée. Rapprochez-vous de la direction."
    }).catch(() => console.error("telegram-bot-entry: rejection notice failed"));
    return { text: "❌ Demande de " + who + " refusée par <b>" + escapeHtml(staff.name) + "</b>.", reply_markup: { inline_keyboard: done } };
  }

  // Approved: create the Auth account (already existing = fine), then link with the verified number.
  const displayName = (result.name ?? "").trim() || (result.email ?? "").split("@")[0];
  const { error: createError } = await supabase.auth.admin.createUser({
    email: result.email ?? "", password: unusablePassword(), email_confirm: true,
    user_metadata: { full_name: displayName, name: displayName, display_name: displayName, staff_name: displayName }
  });
  if (createError && !/already|exists|registered/i.test(createError.message ?? "")) {
    console.error("telegram-bot-entry: auth account creation failed", { status: createError.status });
    return { text: "⚠️ Compte de " + who + " non créé (email invalide ?). Vérifiez sa fiche dans l'ERP ; il pourra repartager son numéro.", reply_markup: { inline_keyboard: done } };
  }
  const { error: syncError } = await supabase.rpc("sync_staff_auth_display_name", { p_email: result.email, p_name: displayName });
  if (syncError) console.error("telegram-bot-entry: display name sync failed", { code: syncError.code });

  const { data: linkData, error: linkError } = await supabase.rpc("telegram_staff_link_by_phone", {
    p_telegram_user_id: requester, p_phone: result.phone_digits ?? ""
  });
  const link = linkData as LinkResult | null;
  if (linkError || !link?.linked) {
    console.error("telegram-bot-entry: link after activation failed", { code: linkError?.code, reason: link?.reason });
    return { text: "⚠️ Compte de " + who + " créé, mais l'association a échoué (" + escapeHtml(link?.reason ?? "erreur") + "). Il peut repartager son numéro.", reply_markup: { inline_keyboard: done } };
  }
  await announceLink(requester, requester, link, staff.telegram_user_id)
    .catch(() => console.error("telegram-bot-entry: welcome after activation failed"));
  return {
    text: "✅ " + who + " activé et associé par <b>" + escapeHtml(staff.name) + "</b>." +
      "\n\n<i>Pour l'ERP web, générez-lui un mot de passe (🔑, écran Équipe).</i>",
    reply_markup: { inline_keyboard: done }
  };
}

// ── Gestion RH (direction) ────────────────────────────────────────────────────
// Reads and writes go through telegram_staff_hr_* RPCs, which re-check the sender's rank.

const HR_MAX_MEMBER_BUTTONS = 30;
const HR_MAX_TEXT = 3500;
const hrBack: InlineButton[] = [{ text: "⬅️ Retour RH", callback_data: "nav:rh" }];

function hrDenied(): Screen {
  return { text: "🔒 Gestion RH réservée à la direction.", reply_markup: { inline_keyboard: [homeRow] } };
}

function hrMessage(text: string, back: InlineButton[] = hrBack): Screen {
  return { text, reply_markup: { inline_keyboard: [back, homeRow] } };
}

async function hrOverview(staff: StaffMember): Promise<{ members: HrMember[]; pending: HrPending[] } | Screen> {
  const supabase = db();
  if (!supabase) return hrMessage("Gestion RH indisponible pour le moment.", homeRow);
  const { data, error } = await supabase.rpc("telegram_staff_hr_overview", { p_telegram_user_id: staff.telegram_user_id });
  if (error || !data) {
    if (error?.code === "42501") return hrDenied();
    console.error("telegram-bot-entry: hr overview failed", { code: error?.code });
    return hrMessage("Gestion RH indisponible pour le moment.", homeRow);
  }
  return data as { members: HrMember[]; pending: HrPending[] };
}

const hrStoreKey = (m: HrMember) => m.store_code ?? NO_STORE;

async function screenHr(staff: StaffMember): Promise<Screen> {
  if (staff.rank < RANK_DIRECTION) return hrDenied();
  const hr = await hrOverview(staff);
  if ("text" in hr) return hr;

  const groups = new Map<string, { name: string; count: number }>();
  for (const m of hr.members) {
    const key = hrStoreKey(m);
    const group = groups.get(key) ?? { name: m.store_name ?? "Sans boutique", count: 0 };
    group.count++;
    groups.set(key, group);
  }
  const noAccount = hr.members.filter(m => !m.has_account).length;
  const rows: InlineButton[][] = [...groups]
    .filter(([key]) => cbFits("nav:rh_s:" + key))
    .map(([key, g]) => [{ text: `🏪 ${g.name} (${g.count})`, callback_data: "nav:rh_s:" + key }]);
  rows.push([
    { text: `⏳ Demandes (${hr.pending.length})`, callback_data: "nav:rh_p" },
    { text: `👻 Sans compte (${noAccount})`, callback_data: "nav:rh_na" }
  ]);
  rows.push(homeRow);
  return {
    text:
      `👥 <b>Gestion RH</b>\n\n` +
      `• Membres : <b>${hr.members.length}</b>\n` +
      `• Demandes d'activation : <b>${hr.pending.length}</b>\n` +
      `• Sans compte : <b>${noAccount}</b>\n\n` +
      `Choisissez une boutique :`,
    reply_markup: { inline_keyboard: rows }
  };
}

/** Lines joined under the Telegram message limit, with "… +N" for the rest. */
function hrLines(lines: string[]): string {
  let text = "";
  for (let i = 0; i < lines.length; i++) {
    if (text.length + lines[i].length > HR_MAX_TEXT) return text + `… +${lines.length - i}`;
    text += lines[i] + "\n";
  }
  return text;
}

async function screenHrStore(staff: StaffMember, storeKey: string): Promise<Screen> {
  if (staff.rank < RANK_DIRECTION) return hrDenied();
  const hr = await hrOverview(staff);
  if ("text" in hr) return hr;
  const members = hr.members.filter(m => hrStoreKey(m) === storeKey);
  if (!members.length) return hrMessage("Aucun membre dans cette boutique.");

  const buttons = members.slice(0, HR_MAX_MEMBER_BUTTONS).map(m => ({
    text: (m.has_account && !m.active ? "⛔ " : "") + m.name, callback_data: "nav:rh_m:" + m.id
  }));
  const rows: InlineButton[][] = [];
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
  rows.push(hrBack, homeRow);
  return {
    text:
      `🏪 <b>${escapeHtml(members[0].store_name ?? "Sans boutique")}</b> — ${members.length} membre(s)\n\n` +
      hrLines(members.map(memberLine)),
    reply_markup: { inline_keyboard: rows }
  };
}

async function screenHrPending(staff: StaffMember): Promise<Screen> {
  if (staff.rank < RANK_DIRECTION) return hrDenied();
  const hr = await hrOverview(staff);
  if ("text" in hr) return hr;
  if (!hr.pending.length) return hrMessage("✅ Aucune demande d'activation en attente.");
  const rows: InlineButton[][] = hr.pending.map(r => [
    { text: "✅ " + r.name, callback_data: "nav:act:ok:" + r.request_id },
    { text: "❌ Refuser", callback_data: "nav:act:no:" + r.request_id }
  ]);
  rows.push(hrBack, homeRow);
  return {
    text: `⏳ <b>Demandes d'activation</b>\n\n` + hrLines(hr.pending.map(r =>
      `• <b>${escapeHtml(r.name)}</b>${r.store_name ? " — " + escapeHtml(r.store_name) : ""}`)),
    reply_markup: { inline_keyboard: rows }
  };
}

async function screenHrNoAccount(staff: StaffMember): Promise<Screen> {
  if (staff.rank < RANK_DIRECTION) return hrDenied();
  const hr = await hrOverview(staff);
  if ("text" in hr) return hr;
  const members = hr.members.filter(m => !m.has_account);
  if (!members.length) return hrMessage("✅ Tous les membres ont un compte.");
  return hrMessage(
    `👻 <b>Membres sans compte</b>\n\n` + hrLines(members.map(m =>
      `• <b>${escapeHtml(m.name)}</b>${m.store_name ? " — " + escapeHtml(m.store_name) : ""}`)) +
    `\n<i>Le membre tape /start puis « ${SHARE_PHONE_TEXT} » : sa demande apparaît dans ⏳ Demandes. ` +
    `Son numéro doit être renseigné dans sa fiche ERP.</i>`
  );
}

async function hrMember(staff: StaffMember, staffId: string): Promise<HrMember | Screen> {
  if (staff.rank < RANK_DIRECTION) return hrDenied();
  if (!UUID_RE.test(staffId)) return hrMessage("Action invalide.");
  const hr = await hrOverview(staff);
  if ("text" in hr) return hr;
  return hr.members.find(m => m.id === staffId) ?? hrMessage("❌ Membre introuvable.");
}

const hrMemberBack = (staffId: string): InlineButton[] => [{ text: "⬅️ Retour fiche", callback_data: "nav:rh_m:" + staffId }];

async function screenHrMember(staff: StaffMember, staffId: string): Promise<Screen> {
  const m = await hrMember(staff, staffId);
  if ("text" in m) return m;
  const account = !m.has_account ? "👻 aucun" : m.active ? "✅ actif" : "⛔ désactivé";
  const targets = (Object.keys(HR_PERIODS) as HrPeriodKey[])
    .map(p => `   ${HR_PERIODS[p].label} : ${money(m.targets?.[HR_PERIODS[p].kind])}`).join("\n");
  const rows: InlineButton[][] = [];
  if ((ROLE_RANK[m.role] ?? 99) <= RANK_RESPONSABLE) rows.push([{ text: "🎯 Objectifs", callback_data: "nav:rh_o:" + m.id }]);
  if (m.has_account && m.id !== staff.id) {
    rows.push([m.active
      ? { text: "⛔ Désactiver", callback_data: "nav:rh_xc:" + m.id }
      : { text: "✅ Réactiver", callback_data: "nav:rh_x:1:" + m.id }]);
  }
  rows.push([{ text: "⬅️ Retour boutique", callback_data: "nav:rh_s:" + hrStoreKey(m) }], homeRow);
  return {
    text:
      `👤 <b>${escapeHtml(m.name)}</b>\n\n` +
      `• Rôle : ${escapeHtml(ROLE_LABEL[m.role] ?? m.role)}\n` +
      `• Boutique : ${escapeHtml(m.store_name ?? "—")}\n` +
      `• Téléphone : ${escapeHtml(m.phone ?? "—")}\n` +
      `• Compte : ${account}\n` +
      `• Telegram : ${m.telegram_linked ? "✅ relié" : "❌ non relié"}\n` +
      `• Objectifs :\n${targets}`,
    reply_markup: { inline_keyboard: rows }
  };
}

async function screenHrDeactivateConfirm(staff: StaffMember, staffId: string): Promise<Screen> {
  const m = await hrMember(staff, staffId);
  if ("text" in m) return m;
  return {
    text: `⛔ Désactiver <b>${escapeHtml(m.name)}</b> ?\n\nCela coupe son accès à l'ERP, au bot Telegram et à la Mini App.`,
    reply_markup: {
      inline_keyboard: [[
        { text: "⛔ Confirmer", callback_data: "nav:rh_x:0:" + m.id },
        { text: "Annuler", callback_data: "nav:rh_m:" + m.id }
      ]]
    }
  };
}

const HR_ACTIVE_REFUSALS: Record<string, string> = {
  not_found: "❌ Membre introuvable.",
  self: "🔒 Vous ne pouvez pas modifier votre propre accès.",
  rank: "🔒 Réservé à un rang supérieur.",
  no_account: "👻 Ce membre n'a pas encore de compte."
};

async function actionHrActive(staff: StaffMember, flag: string, staffId: string): Promise<Screen> {
  if (staff.rank < RANK_DIRECTION) return hrDenied();
  const supabase = db();
  if (!supabase || (flag !== "0" && flag !== "1") || !UUID_RE.test(staffId)) return hrMessage("Action invalide.");
  const { data, error } = await supabase.rpc("telegram_staff_set_member_active", {
    p_telegram_user_id: staff.telegram_user_id, p_staff_id: staffId, p_active: flag === "1"
  });
  if (error || !data) {
    if (error?.code === "42501") return hrDenied();
    console.error("telegram-bot-entry: hr member active failed", { code: error?.code });
    return hrMessage("Action indisponible pour le moment.", hrMemberBack(staffId));
  }
  const result = data as { changed: boolean; active?: boolean; reason?: string; name?: string };
  const back = hrMemberBack(staffId);
  if (result.reason) return hrMessage(HR_ACTIVE_REFUSALS[result.reason] ?? "Action refusée.", back);
  const who = "<b>" + escapeHtml(result.name ?? "") + "</b>";
  if (!result.changed) return hrMessage(`ℹ️ ${who} est déjà ${result.active ? "actif" : "désactivé"}.`, back);
  return hrMessage(
    (result.active
      ? `✅ ${who} réactivé. Il devra repartager son numéro pour retrouver le bot Telegram.`
      : `⛔ ${who} désactivé : accès ERP, Telegram et Mini App coupés.`) +
    `\n\nOpération par <b>${escapeHtml(staff.name)}</b>.`,
    back
  );
}

async function screenHrTargetPeriod(staff: StaffMember, staffId: string): Promise<Screen> {
  const m = await hrMember(staff, staffId);
  if ("text" in m) return m;
  return {
    text: `🎯 Objectif de <b>${escapeHtml(m.name)}</b> : choisissez la période.`,
    reply_markup: {
      inline_keyboard: [
        (Object.keys(HR_PERIODS) as HrPeriodKey[]).map(p => ({
          text: HR_PERIODS[p].label, callback_data: `nav:rh_op:${p}:${m.id}`
        })),
        hrMemberBack(m.id)
      ]
    }
  };
}

async function screenHrTargetAmount(staff: StaffMember, period: string, staffId: string): Promise<Screen> {
  if (!isHrPeriod(period)) return hrMessage("Action invalide.");
  const m = await hrMember(staff, staffId);
  if ("text" in m) return m;
  const presets = HR_TARGET_PRESETS_K[period].map(k => ({
    text: money(k * 1000), callback_data: `nav:rh_ov:${period}:${k}:${m.id}`
  }));
  const rows: InlineButton[][] = [];
  for (let i = 0; i < presets.length; i += 2) rows.push(presets.slice(i, i + 2));
  rows.push([
    { text: "✏️ Autre montant", callback_data: `nav:rh_oc:${period}:${m.id}` },
    { text: "🗑 Retirer", callback_data: `nav:rh_ov:${period}:0:${m.id}` }
  ]);
  rows.push(hrMemberBack(m.id));
  return {
    text:
      `🎯 Objectif ${HR_PERIODS[period].label.toLowerCase()} de <b>${escapeHtml(m.name)}</b>\n` +
      `Actuel : <b>${money(m.targets?.[HR_PERIODS[period].kind])}</b>`,
    reply_markup: { inline_keyboard: rows }
  };
}

async function actionHrTarget(staff: StaffMember, period: string, amountXaf: number, staffId: string): Promise<Screen> {
  if (staff.rank < RANK_DIRECTION) return hrDenied();
  const supabase = db();
  if (!supabase || !isHrPeriod(period) || !Number.isInteger(amountXaf) || amountXaf < 0 || !UUID_RE.test(staffId)) {
    return hrMessage("Action invalide.");
  }
  const back = hrMemberBack(staffId);
  const { data, error } = await supabase.rpc("telegram_staff_set_sales_target", {
    p_telegram_user_id: staff.telegram_user_id, p_staff_id: staffId,
    p_period_kind: HR_PERIODS[period].kind, p_target_amount: amountXaf
  });
  if (error || !data) {
    if (error?.code === "42501") return hrDenied();
    if (error?.code === "22023") return hrMessage("Montant invalide.", back);
    console.error("telegram-bot-entry: hr target failed", { code: error?.code });
    return hrMessage("Objectif non enregistré, réessayez.", back);
  }
  const result = data as { changed: boolean; reason?: string; name?: string };
  const who = "<b>" + escapeHtml(result.name ?? "") + "</b>";
  const label = HR_PERIODS[period].label.toLowerCase();
  if (result.reason === "not_found") return hrMessage("❌ Membre introuvable.");
  if (result.reason === "not_seller") return hrMessage("🔒 Objectifs réservés aux vendeurs et responsables.", back);
  if (result.reason === "none") return hrMessage(`ℹ️ ${who} n'a pas d'objectif ${label}.`, back);
  const done = amountXaf === 0
    ? `🗑 Objectif ${label} de ${who} retiré.`
    : `🎯 Objectif ${label} de ${who} : <b>${money(amountXaf)}</b>.`;
  return hrMessage(
    done + (result.changed ? "" : "\n\n<i>Déjà dans cet état : aucune modification.</i>") +
    `\n\nOpération par <b>${escapeHtml(staff.name)}</b>.`,
    back
  );
}

async function productLookupReply(query: string, telegramUserId: string): Promise<string> {
  if (!query) return "Précisez un produit, par exemple : <code>/stock iPhone 13</code>";
  if (!/^\d{1,20}$/.test(telegramUserId)) return "Commande indisponible.";
  const supabase = db();
  if (!supabase) return "Recherche indisponible pour le moment.";
  const { data, error } = await supabase.rpc("telegram_staff_product_lookup", {
    p_query: query.slice(0, 80), p_telegram_user_id: telegramUserId
  });
  if (error) {
    return error.code === "42501"
      ? linkHint
      : "Recherche indisponible pour le moment.";
  }
  const rows = (data ?? []) as { name: string; stock: number; price: number | string | null }[];
  if (!rows.length) return "Aucun produit trouvé pour « " + escapeHtml(query) + " ».";
  return "🔎 <b>" + escapeHtml(query) + "</b>\n\n" + rows.map(row =>
    (row.stock > 0 ? "✅" : "❌") + " <b>" + escapeHtml(row.name) + "</b>\n" +
    "    Stock : " + row.stock + " · Prix : " + money(row.price)
  ).join("\n");
}

// ── Rendu des Écrans (Menu au pouce avec Avancer / Reculer) ───────────────────

async function screenMain(staff: StaffMember): Promise<Screen> {
  const greeting = `Bonjour <b>${escapeHtml(staff.name)}</b> 👋\n`;
  if (staff.rank >= RANK_DIRECTION) {
    const stores = await listStores();
    const storeRows: InlineButton[][] = [];
    for (let i = 0; i < stores.length; i += 2) {
      storeRows.push(stores.slice(i, i + 2)
        .filter(s => cbFits("nav:sales:" + s.code))
        .map(s => ({ text: "🏪 " + s.name, callback_data: "nav:store:" + s.code })));
    }
    return {
      text:
        `⚡ <b>XEPTION | Console Direction</b>\n\n` + greeting +
        `Sélectionnez une boutique ou une section :`,
      reply_markup: {
        inline_keyboard: [
          ...storeRows,
          [
            { text: "📦 Stocks & Prix", callback_data: "nav:stocks" },
            { text: "🔄 Dossiers Trocs", callback_data: "nav:troc" }
          ],
          [
            { text: "📊 Ventes du Jour", callback_data: "nav:sales" },
            { text: "📊 Clôture de Caisse", callback_data: "nav:cr_choose" }
          ],
          [
            { text: "⚠️ Stocks Faibles", callback_data: "nav:stock_low" },
            { text: "👥 Gestion RH", callback_data: "nav:rh" }
          ],
          [{ text: "🔒 Lock-Pay (blocage/déblocage)", callback_data: "nav:lockpay" }],
          [{ text: "📲 Ouvrir Xeption App", web_app: { url: miniApp } }]
        ]
      }
    };
  }

  const rows: InlineButton[][] = [[
    { text: "📦 Stocks & Prix", callback_data: "nav:stocks" },
    { text: "⚠️ Stocks Faibles", callback_data: "nav:stock_low" }
  ]];
  // A sale starts from a product sheet: the entry point is the store catalogue.
  if (staff.store) {
    rows.push([
      { text: "🛒 Enregistrer une vente", callback_data: "nav:sell" },
      { text: "📊 Rapport de caisse (Clôture)", callback_data: "nav:cr_start" }
    ]);
  }
  if (staff.rank >= RANK_RESPONSABLE) {
    rows.push([
      { text: "🔄 Smart Troc", callback_data: "nav:troc" },
      { text: "📊 Ventes du Jour", callback_data: "nav:sales" }
    ]);
  }
  rows.push([{ text: "📲 Ouvrir Xeption App", web_app: { url: miniApp } }]);
  return {
    text:
      `🏪 <b>${escapeHtml(staff.store?.name ?? "Xeption")}</b>\n\n` + greeting +
      `Que souhaitez-vous faire ?\n<i>Astuce : /stock iPhone 13 ou /prix S24</i>`,
    reply_markup: { inline_keyboard: rows }
  };
}

async function screenStore(staff: StaffMember, storeCode: string): Promise<Screen> {
  const store = await scopedStore(staff, storeCode);
  if (staff.rank < RANK_DIRECTION || !store) return screenMain(staff);
  return {
    text:
      `🏪 <b>Espace ${escapeHtml(store.name)}</b>\n\n` +
      `Que souhaitez-vous consulter pour cette boutique ?`,
    reply_markup: {
      inline_keyboard: [
        [
          { text: "📦 Stocks", callback_data: "nav:stocks:" + store.code },
          { text: "📊 Ventes", callback_data: "nav:sales:" + store.code }
        ],
        // Same entry as the store staff menu: browsing this store's stock scopes the sale to it.
        [{ text: "🛒 Enregistrer une vente", callback_data: "nav:sell:" + store.code }],
        [
          { text: "📊 Rapport de Caisse & Clôture", callback_data: "nav:cr_start:" + store.code }
        ],
        [{ text: "⬅️ Retour Vue Direction", callback_data: "nav:main" }]
      ]
    }
  };
}

const CATEGORIES: Record<string, { label: string; names: string[] }> = {
  apple: { label: "Apple / iPhone", names: ["iPhone"] },
  android: { label: "Samsung & Android", names: ["Samsung", "Redmi", "Pixel", "Infinix"] },
  pc: { label: "PC & Tablettes", names: ["Surface", "MacBook", "Dell", "HP"] }
};

const categoryButtons = (suffix: string, sale = false): InlineButton[] => [
  { text: "🍏 Apple / iPhone", callback_data: "nav:cat:" + withSaleMode("apple", sale) + suffix },
  { text: "🤖 Samsung & Android", callback_data: "nav:cat:" + withSaleMode("android", sale) + suffix },
  { text: "💻 PC & Tablettes", callback_data: "nav:cat:" + withSaleMode("pc", sale) + suffix }
];

/** Sale entry: same catalogue as the stock screen, in sale mode (no stock management tools). */
async function screenSaleStart(staff: StaffMember, storeCode?: string): Promise<Screen> {
  const store = await scopedStore(staff, storeCode);
  // A sale needs a store whose stock is debited (direction picks it from the store space;
  // the product sheet and the RPC re-check it against the remembered scope).
  if (!store) return screenMain(staff);
  const [apple, android, pc] = categoryButtons(scopeSuffix(store), true);
  const back = staff.rank >= RANK_DIRECTION ? "nav:store:" + store.code : "nav:main";
  return {
    text:
      `🛒 <b>Nouvelle vente</b> — ${escapeHtml(store.name)}\n\n` +
      `🔍 <i>Répondez au message ci-dessous avec le nom du produit vendu (ex: <b>s24</b>, <b>iphone 13</b>), ` +
      `ou touchez une catégorie, puis « Vendre ce produit » sur sa fiche.</i>`,
    reply_markup: {
      inline_keyboard: [
        [apple, android],
        [pc],
        [{ text: "🔍 Rechercher le produit", callback_data: saleSearchCb(store.code) }],
        [{ text: "⬅️ Retour", callback_data: back }]
      ]
    }
  };
}

/** ForceReply prompt: the reply searches the catalogue in sale mode (plain chat text cannot carry the mode). */
async function actionSaleSearchPrompt(staff: StaffMember, storeCode: string, chatId: string | number): Promise<void> {
  const store = await scopedStore(staff, storeCode);
  if (!store) return;
  await telegram("sendMessage", {
    chat_id: chatId,
    text: saleSearchPrompt(store.name, store.code),
    reply_markup: { force_reply: true, input_field_placeholder: "ex. iPhone 13" }
  });
}

async function screenStocksCategories(staff: StaffMember, storeCode?: string): Promise<Screen> {
  const store = await scopedStore(staff, storeCode);
  const suffix = scopeSuffix(store);
  const [apple, android, pc] = categoryButtons(suffix);
  const rows: InlineButton[][] = [
    [apple, android],
    [pc, { text: "⚠️ Stocks Faibles", callback_data: "nav:stock_low" + suffix }]
  ];
  if (staff.rank >= RANK_DIRECTION) {
    rows.push([{ text: "🔀 Ventilation en masse (Réseau)", callback_data: stockBulkMenuCb() }]);
    const supabase = db();
    if (supabase) {
      const { data: countData } = await supabase.rpc("telegram_staff_pending_products_count", {
        p_telegram_user_id: staff.telegram_user_id
      });
      const pendingCount = typeof countData === "number" ? countData : 0;
      if (pendingCount > 0) {
        rows.push([{ text: `📝 Produits en attente (${pendingCount})`, callback_data: prodPendingListCb() }]);
      }
    }
  }
  if (staff.rank >= RANK_RESPONSABLE) {
    rows.push([{ text: "➕ Ajouter un produit (Magasin)", callback_data: prodCreateStartCb(store?.code ?? "") }]);
  }
  rows.push([{ text: "🏠 Menu Principal", callback_data: "nav:main" }]);
  return {
    text:
      `📦 <b>Gestion des Stocks & Prix</b> — ${escapeHtml(scopeLabel(store))}\n\n` +
      `🔍 <i>Astuce : tapez directement un nom dans le chat (ex: <b>redmi</b>, <b>a3 pro</b>, <b>s24</b>) pour trouver le stock direct.</i>\n\n` +
      `Ou touchez une catégorie pour voir les modèles disponibles :`,
    reply_markup: {
      inline_keyboard: rows
    }
  };
}

async function screenSearchResults(staff: StaffMember, query: string, storeCode?: string, sale = false): Promise<Screen> {
  const store = await scopedStore(staff, storeCode);
  const suffix = scopeSuffix(store);
  // Sale mode needs a store: without one the search falls back to the stock view.
  const saleMode = sale && store !== null;
  const searchToken = withSaleMode("search", saleMode);
  const supabase = db();
  if (!supabase) {
    return {
      text: "❌ Service de recherche temporairement indisponible.",
      reply_markup: { inline_keyboard: [homeRow] }
    };
  }

  const { data, error } = await supabase.rpc("telegram_search_products_fuzzy", {
    p_query: query.slice(0, 80),
    p_store_code: store?.code ?? null,
    p_telegram_user_id: staff.telegram_user_id,
    p_limit: 6
  });

  if (error) {
    console.error("telegram-bot-entry: fuzzy search failed", { code: error?.code, message: error?.message });
    return {
      text: "❌ Erreur lors de la recherche.",
      reply_markup: { inline_keyboard: [homeRow] }
    };
  }

  const products = (data ?? []) as {
    id: string;
    name: string;
    price: number | string | null;
    stock: number;
    store_stock: number;
  }[];

  const buttons: InlineButton[][] = [];
  for (const p of products) {
    if (!cbFits(`nav:p:${p.id}:${searchToken}${suffix}`)) continue;
    const shortName = p.name.length > 28 ? p.name.slice(0, 26) + "…" : p.name;
    const effectiveStock = store ? p.store_stock : p.stock;
    const stockInfo = store && p.store_stock !== p.stock
      ? `${p.store_stock} ici · ${p.stock} réseau`
      : `${effectiveStock} dispo`;
    buttons.push([{
      text: `${shortName} (${stockInfo})`,
      callback_data: `nav:p:${p.id}:${searchToken}${suffix}`
    }]);
  }

  if (saleMode && store) {
    buttons.push([{ text: "🔍 Nouvelle recherche", callback_data: saleSearchCb(store.code) }]);
    buttons.push([
      { text: "📂 Voir Catégories", callback_data: saleBackCb(store.code) },
      { text: "🏠 Accueil", callback_data: "nav:main" }
    ]);
  } else {
    buttons.push([
      { text: "📦 Voir Catégories", callback_data: "nav:stocks" + suffix },
      { text: "🏠 Accueil", callback_data: "nav:main" }
    ]);
  }
  const heading = saleMode ? "🛒 Vente — " : "";

  if (products.length === 0) {
    return {
      text:
        `${heading}🔍 <b>Recherche : « ${escapeHtml(query)} »</b> — ${escapeHtml(scopeLabel(store))}\n\n` +
        `Aucun modèle correspondant trouvé à 2-3 caractères près.\n\n` +
        `💡 <i>Vérifiez l'orthographe ou parcourez directement par catégories ci-dessous :</i>`,
      reply_markup: { inline_keyboard: buttons }
    };
  }

  return {
    text:
      `${heading}🔍 <b>Résultats pour « ${escapeHtml(query)} »</b> — ${escapeHtml(scopeLabel(store))}\n\n` +
      (saleMode
        ? `Sélectionnez le modèle vendu :`
        : `Sélectionnez un modèle pour voir son stock, son prix ou vendre :`),
    reply_markup: { inline_keyboard: buttons }
  };
}

interface StockRow { id: string; name: string; price: number | string | null; stock: number }

/** Products with the stock of the scoped store (store_stock) or the global stock. */
async function stockRows(store: Store | null, opts: { names?: string[]; max?: number; productId?: string; limit: number; offset?: number; ascending: boolean }): Promise<StockRow[]> {
  const supabase = db();
  if (!supabase) return [];
  const nameFilter = opts.names?.map(n => `name.ilike.%${n}%`).join(",");
  const from = opts.offset ?? 0;
  const to = from + opts.limit - 1;
  if (store) {
    let query = supabase.from("store_stock")
      .select("quantity, products!inner(id, name, price)")
      .eq("store_id", store.id);
    if (nameFilter) query = query.or(nameFilter, { referencedTable: "products" });
    if (opts.productId) query = query.eq("product_id", opts.productId);
    if (opts.max !== undefined) query = query.lte("quantity", opts.max);
    // Tie-break on the product id so pages never overlap or skip a product.
    const { data } = await query.order("quantity", { ascending: opts.ascending }).order("product_id").range(from, to);
    return ((data ?? []) as unknown as { quantity: number; products: { id: string; name: string; price: number | string | null } }[])
      .map(r => ({ id: r.products.id, name: r.products.name, price: r.products.price, stock: r.quantity }));
  }
  let query = supabase.from("products").select("id, name, price, stock");
  if (nameFilter) query = query.or(nameFilter);
  if (opts.productId) query = query.eq("id", opts.productId);
  if (opts.max !== undefined) query = query.lte("stock", opts.max);
  const { data } = await query.order("stock", { ascending: opts.ascending }).order("id").range(from, to);
  return (data ?? []) as StockRow[];
}

const CATEGORY_PAGE_SIZE = 6;

/** "android.3" → page 3 of android; the page rides in backCat so "Précédent" from a product keeps it. */
function parseCategoryToken(token: string): { cat: string; page: number } {
  const [name, rawPage] = token.split(".");
  const cat = CATEGORIES[name] ? name : "apple";
  const page = Math.max(1, Math.min(Number.parseInt(rawPage ?? "1", 10) || 1, 99));
  return { cat, page };
}

const categoryToken = (cat: string, page: number) => page > 1 ? `${cat}.${page}` : cat;

async function screenCategory(staff: StaffMember, token: string, storeCode?: string): Promise<Screen> {
  const { cat, page } = parseCategoryToken(baseToken(token));
  const category = CATEGORIES[cat];
  const store = await scopedStore(staff, storeCode);
  const sale = isSaleToken(token) && store !== null;
  const pageKey = (p: number) => withSaleMode(categoryToken(cat, p), sale);
  const catKey = pageKey(page);
  const suffix = scopeSuffix(store);
  // One extra row tells whether a next page exists.
  const rows = await stockRows(store, {
    names: category.names, limit: CATEGORY_PAGE_SIZE + 1, offset: (page - 1) * CATEGORY_PAGE_SIZE, ascending: false
  });
  const hasNext = rows.length > CATEGORY_PAGE_SIZE;
  const products = rows.slice(0, CATEGORY_PAGE_SIZE);

  const buttons: InlineButton[][] = [];
  for (const p of products) {
    if (!cbFits(`nav:trans:${p.id}:${catKey}${suffix}`)) continue;
    const shortName = p.name.length > 28 ? p.name.slice(0, 26) + "…" : p.name;
    buttons.push([{ text: `${shortName} (${p.stock} dispo)`, callback_data: `nav:p:${p.id}:${catKey}${suffix}` }]);
  }
  const pager: InlineButton[] = [];
  if (page > 1) pager.push({ text: "◀️ Page précédente", callback_data: `nav:cat:${pageKey(page - 1)}${suffix}` });
  if (hasNext) pager.push({ text: "Page suivante ▶️", callback_data: `nav:cat:${pageKey(page + 1)}${suffix}` });
  if (pager.length) buttons.push(pager);
  buttons.push([
    { text: "⬅️ Précédent (Catégories)", callback_data: sale && store ? saleBackCb(store.code) : "nav:stocks" + suffix },
    { text: "🏠 Accueil", callback_data: "nav:main" }
  ]);

  return {
    text:
      (sale ? "🛒 Vente — " : "") +
      `📂 <b>${escapeHtml(category.label)}</b> — ${escapeHtml(scopeLabel(store))}` +
      (page > 1 || hasNext ? ` · page ${page}` : "") + `\n\n` +
      (products.length === 0
        ? "Aucun produit trouvé dans cette catégorie."
        : sale ? "Sélectionnez le modèle vendu :" : "Sélectionnez un modèle pour voir son détail :"),
    reply_markup: { inline_keyboard: buttons }
  };
}

async function screenProductDetail(staff: StaffMember, productId: string, backCat: string, storeCode?: string): Promise<Screen> {
  const store = await scopedStore(staff, storeCode);
  const suffix = scopeSuffix(store);
  const [product] = await stockRows(store, { productId, limit: 1, ascending: false });
  const sale = isSaleToken(backCat) && store !== null;
  const base = baseToken(backCat);
  const back = base === "search" || base === "stocks"
    ? (sale && store ? saleBackCb(store.code) : `nav:stocks${suffix}`)
    : `nav:cat:${withSaleMode(base, sale)}${suffix}`;

  if (!product) {
    return {
      text: "❌ Produit introuvable" + (store ? " dans " + escapeHtml(store.name) : "") + ".",
      reply_markup: { inline_keyboard: [[{ text: "⬅️ Retour Catégories", callback_data: back }]] }
    };
  }

  const rows: InlineButton[][] = [];
  // Selling only from one's own store; the RPC re-checks store and stock.
  const canSell = Boolean(staff.store && store?.id === staff.store.id && product.stock > 0 && cbFits(salePayCb("C", product.id)) &&
    cbFits(saleStartCb(product.id, backCat)));
  if (canSell) {
    rows.push([{ text: "🛒 Vendre ce produit", callback_data: saleStartCb(product.id, backCat) }]);
  }
  const head =
    `📱 <b>${escapeHtml(product.name)}</b>\n\n` +
    `• Prix boutique : <b>${money(product.price)}</b>\n` +
    `• Stock ${escapeHtml(scopeLabel(store))} : <b>${product.stock} unité(s)</b>`;
  // Sale mode: the seller only needs to sell — stock tools stay on the Stock screens.
  if (sale) {
    const why = canSell ? ""
      : product.stock <= 0 ? "\n\n⚠️ <i>Rupture dans cette boutique : vente impossible.</i>"
      : "\n\n⚠️ <i>Vente possible uniquement dans votre boutique" +
        (staff.store ? ` (${escapeHtml(staff.store.name)})` : "") + ".</i>";
    rows.push([
      { text: base === "search" ? "⬅️ Précédent (Vente)" : "⬅️ Précédent", callback_data: back },
      { text: "🏠 Accueil", callback_data: "nav:main" }
    ]);
    return { text: "🛒 Vente — " + head + why, reply_markup: { inline_keyboard: rows } };
  }
  // A transfer request only makes sense for someone attached to a store.
  if (staff.store) rows.push([{ text: "🚚 Demander transfert", callback_data: `nav:trans:${product.id}:${backCat}${suffix}` }]);
  // Stock edits target one store: responsable on their own, direction on the scoped one. The RPC re-checks.
  if (store && staff.rank >= RANK_RESPONSABLE && (staff.rank >= RANK_DIRECTION || staff.store?.id === store.id) &&
    cbFits(stockReceiveCb(product.id, store.code)) && cbFits(stockCorrectCb(product.id, store.code))) {
    rows.push([
      { text: "➕ Réception", callback_data: stockReceiveCb(product.id, store.code) },
      { text: "✏️ Corriger le stock", callback_data: stockCorrectCb(product.id, store.code) }
    ]);
  }
  if (staff.rank >= RANK_DIRECTION && product.stock > 0 && cbFits(stockSplitScreenCb(product.id, backCat))) {
    rows.push([{ text: "🔀 Répartir ce modèle", callback_data: stockSplitScreenCb(product.id, backCat) }]);
  }
  if (staff.rank >= RANK_DIRECTION && cbFits(prodReviewCb(product.id))) {
    rows.push([{ text: "👁️ Examiner / Gérer publication", callback_data: prodReviewCb(product.id) }]);
  }
  rows.push([
    { text: backCat === "search" ? "⬅️ Précédent (Catégories)" : "⬅️ Précédent", callback_data: back },
    { text: "🏠 Accueil", callback_data: "nav:main" }
  ]);
  return { text: head, reply_markup: { inline_keyboard: rows } };
}

// ── Stock : réception (+N) et correction d'inventaire (chiffre compté + motif) ──
// Fiche produit → invite ForceReply (#STK:) → RPC. Clé d'idempotence = chat:message_id de l'invite.

function stockResult(text: string, productId: string, storeCode: string): Screen {
  return {
    text,
    reply_markup: {
      inline_keyboard: [[
        { text: "⬅️ Retour au produit", callback_data: `nav:p:${productId}:stocks:${storeCode}` },
        { text: "🏠 Accueil", callback_data: "nav:main" }
      ]]
    }
  };
}

async function actionStockPrompt(staff: StaffMember, op: StockOp, productId: string, storeCode: string, chatId: string | number): Promise<Screen | null> {
  if (staff.rank < RANK_RESPONSABLE) return deniedScreen();
  const store = await scopedStore(staff, storeCode);
  if (!store || store.code !== storeCode) return deniedScreen();
  const [product] = await stockRows(store, { productId, limit: 1, ascending: false });
  if (!product) return stockResult("❌ " + STOCK_REASON_TEXT.not_found, productId, storeCode);
  const head = `${product.name} — ${store.name}\nStock actuel : ${product.stock}\n`;
  const text = op === "R"
    ? "➕ Réception : " + head + "Répondez à ce message avec la quantité reçue (ex. 5).\n"
    : "✏️ Correction : " + head +
      "Répondez à ce message avec le nombre compté et le motif (ex. 8 casse).\n";
  await telegram("sendMessage", {
    chat_id: chatId,
    text: text + stockTag(op, product.id, store.code),
    reply_markup: { force_reply: true, input_field_placeholder: op === "R" ? "5" : "8 casse" }
  });
  return null;
}

async function actionStockReply(
  staff: StaffMember, tag: { op: StockOp; productId: string; storeCode: string }, rawText: string, requestKey: string
): Promise<Screen> {
  const { op, productId, storeCode } = tag;
  const supabase = db();
  if (!supabase) return stockResult("Service indisponible, réessayez.", productId, storeCode);
  const receive = op === "R" ? parseReceiveReply(rawText) : null;
  const correction = op === "C" ? parseCorrectionReply(rawText) : null;
  if (receive === null && correction === null) {
    return stockResult(op === "R"
      ? "Quantité non reconnue (nombre entre 1 et 500). Touchez à nouveau « ➕ Réception »."
      : "Format non reconnu. Exemple : <b>8 casse</b> (nombre compté puis motif). Touchez à nouveau « ✏️ Corriger le stock ».",
    productId, storeCode);
  }
  const { data, error } = receive !== null
    ? await supabase.rpc("telegram_staff_stock_receive", {
      p_telegram_user_id: staff.telegram_user_id, p_product_id: productId, p_store_code: storeCode,
      p_quantity: receive, p_request_key: requestKey
    })
    : await supabase.rpc("telegram_staff_stock_correct", {
      p_telegram_user_id: staff.telegram_user_id, p_product_id: productId, p_store_code: storeCode,
      p_counted: correction!.counted, p_reason: correction!.reason, p_request_key: requestKey
    });
  if (error || !data) {
    console.error("telegram-bot-entry: stock update failed", { code: error?.code });
    return stockResult(error?.code === "42501"
      ? "⛔ Action réservée aux responsables, sur leur boutique."
      : "❌ Stock non modifié, réessayez.", productId, storeCode);
  }
  const result = data as { changed: boolean; reason?: string; before?: number; after?: number; delta?: number };
  if (!result.changed) {
    return stockResult("ℹ️ " + (STOCK_REASON_TEXT[result.reason ?? ""] ?? "Stock non modifié."), productId, storeCode);
  }
  return stockResult(receive !== null
    ? `✅ Réception enregistrée : +${receive}\nStock : ${result.before} → <b>${result.after}</b>`
    : `✅ Stock corrigé : ${result.before} → <b>${result.after}</b> (${(result.delta ?? 0) > 0 ? "+" : ""}${result.delta})\n` +
      `Motif : ${escapeHtml(correction!.reason)}\nLe groupe staff est prévenu.`,
  productId, storeCode);
}

// ── Ventilation / Répartition de stock (Direction : Jordan & Jennifer) ────────
// Par modèle précis (fiche produit) ou en masse (par catégorie / marque).

function splitResult(text: string, productId?: string, backCat = "apple"): Screen {
  const rows: InlineButton[][] = [];
  if (productId) {
    rows.push([{ text: "⬅️ Retour au produit", callback_data: `nav:p:${productId}:${backCat}` }]);
  }
  rows.push([{ text: "📦 Retour aux stocks", callback_data: "nav:stocks" }, { text: "🏠 Accueil", callback_data: "nav:main" }]);
  return { text, reply_markup: { inline_keyboard: rows } };
}

async function screenProductSplit(staff: StaffMember, productId: string, backCat: string): Promise<Screen> {
  if (staff.rank < RANK_DIRECTION) return deniedScreen();
  const supabase = db();
  if (!supabase) return splitResult("Service indisponible.");
  const { data: prod } = await supabase.from("products").select("id, name, stock, price").eq("id", productId).single();
  if (!prod) return splitResult("❌ Produit introuvable.");

  const { data: stocks } = await supabase.from("store_stock").select("quantity, stores(code, name)").eq("product_id", productId);
  let siegeQty = 0;
  let mfoundiQty = 0;
  let olembeQty = 0;
  for (const s of (stocks ?? []) as any[]) {
    const code = s.stores?.code;
    if (code === "siege") siegeQty = s.quantity ?? 0;
    else if (code === "MFOUNDI") mfoundiQty = s.quantity ?? 0;
    else if (code === "OLEMBE") olembeQty = s.quantity ?? 0;
  }

  const rows: InlineButton[][] = [
    [
      { text: "⚖️ 50% Mfoundi / 50% Olembé", callback_data: stockSplitPresetCb("5050", productId, backCat) }
    ],
    [
      { text: "🏢 100% Mfoundi", callback_data: stockSplitPresetCb("100m", productId, backCat) },
      { text: "🏬 100% Olembé", callback_data: stockSplitPresetCb("100o", productId, backCat) }
    ],
    [
      { text: "📦 Rapatrier au Siège (100%)", callback_data: stockSplitPresetCb("100s", productId, backCat) },
      { text: "✏️ Saisie manuelle", callback_data: stockSplitManualCb(productId, backCat) }
    ],
    [
      { text: "⬅️ Retour au produit", callback_data: `nav:p:${productId}:${backCat}` },
      { text: "🏠 Accueil", callback_data: "nav:main" }
    ]
  ];

  return {
    text:
      `🔀 <b>Ventilation de stock</b>\n` +
      `📱 <b>${escapeHtml(prod.name)}</b>\n\n` +
      `• Stock Total Catalogue : <b>${prod.stock} unité(s)</b>\n\n` +
      `<b>Répartition actuelle :</b>\n` +
      `• Xeption Siège (Entrepôt) : <b>${siegeQty}</b>\n` +
      `• Mfoundi Mall : <b>${mfoundiQty}</b>\n` +
      `• Olembé : <b>${olembeQty}</b>\n\n` +
      `<i>Touchez une option pour appliquer la nouvelle répartition :</i>`,
    reply_markup: { inline_keyboard: rows }
  };
}

async function actionSplitPreset(
  staff: StaffMember, preset: "5050" | "100m" | "100o" | "100s", productId: string, backCat: string
): Promise<Screen> {
  if (staff.rank < RANK_DIRECTION) return deniedScreen();
  const supabase = db();
  if (!supabase) return splitResult("Service indisponible.", productId, backCat);
  const { data: prod } = await supabase.from("products").select("id, name, stock").eq("id", productId).single();
  if (!prod) return splitResult("❌ Produit introuvable.", productId, backCat);

  const target = calculateProductPreset(prod.stock, preset);
  const { data, error } = await supabase.rpc("telegram_staff_redistribute_product", {
    p_telegram_user_id: staff.telegram_user_id,
    p_product_id: productId,
    p_mfoundi_qty: target.mfoundi,
    p_olembe_qty: target.olembe,
    p_siege_qty: target.siege
  });

  if (error || !data) {
    console.error("actionSplitPreset error:", error);
    return splitResult("❌ Erreur lors de la ventilation du stock.", productId, backCat);
  }

  const res = data as { success: boolean; reason?: string; mfoundi: number; olembe: number; siege: number };
  if (!res.success) {
    return splitResult("❌ " + (STOCK_REASON_TEXT[res.reason ?? ""] ?? "Impossible d'effectuer la ventilation."), productId, backCat);
  }

  return splitResult(
    `✅ <b>Stock ventilé avec succès !</b>\n` +
    `📱 <b>${escapeHtml(prod.name)}</b> (Total: ${prod.stock})\n\n` +
    `<b>Nouvelle répartition :</b>\n` +
    `• Mfoundi Mall : <b>${res.mfoundi} unité(s)</b>\n` +
    `• Olembé : <b>${res.olembe} unité(s)</b>\n` +
    `• Siège : <b>${res.siege} unité(s)</b>`,
    productId, backCat
  );
}

async function actionSplitManualPrompt(staff: StaffMember, productId: string, backCat: string, chatId: number | string): Promise<void> {
  if (staff.rank < RANK_DIRECTION) return;
  const supabase = db();
  if (!supabase) return;
  const { data: prod } = await supabase.from("products").select("name, stock").eq("id", productId).single();
  if (!prod) return;

  await telegram("sendMessage", {
    chat_id: chatId,
    text:
      `✏️ Répartition manuelle : ${prod.name}\n` +
      `Stock total : ${prod.stock} unité(s)\n\n` +
      `Répondez avec les quantités (Mfoundi Olembe Siège) :\n` +
      `Exemple : 5 5 0 ou simplement 5 5 (le reste va au Siège).\n` +
      splitTag(productId),
    reply_markup: { force_reply: true, input_field_placeholder: "5 5 0" }
  });
}

async function actionSplitReply(staff: StaffMember, productId: string, rawText: string): Promise<Screen> {
  if (staff.rank < RANK_DIRECTION) return deniedScreen();
  const supabase = db();
  if (!supabase) return splitResult("Service indisponible.", productId);
  const { data: prod } = await supabase.from("products").select("name, stock").eq("id", productId).single();
  if (!prod) return splitResult("❌ Produit introuvable.", productId);

  const parsed = parseManualSplitReply(rawText, prod.stock);
  if (!parsed) {
    return splitResult(
      `❌ <b>Répartition invalide.</b>\n\n` +
      `La somme doit faire exactement <b>${prod.stock}</b> unités.\n` +
      `Format attendu : <code>Mfoundi Olembé Siège</code> (ex: <code>3 2 0</code>).`,
      productId
    );
  }

  const { data, error } = await supabase.rpc("telegram_staff_redistribute_product", {
    p_telegram_user_id: staff.telegram_user_id,
    p_product_id: productId,
    p_mfoundi_qty: parsed.mfoundi,
    p_olembe_qty: parsed.olembe,
    p_siege_qty: parsed.siege
  });

  if (error || !data) {
    return splitResult("❌ Erreur lors de la ventilation.", productId);
  }

  const res = data as { success: boolean; reason?: string; mfoundi: number; olembe: number; siege: number };
  if (!res.success) {
    return splitResult("❌ " + (STOCK_REASON_TEXT[res.reason ?? ""] ?? "Erreur de ventilation."), productId);
  }

  return splitResult(
    `✅ <b>Répartition manuelle enregistrée !</b>\n` +
    `📱 <b>${escapeHtml(prod.name)}</b> (Total: ${prod.stock})\n\n` +
    `• Mfoundi Mall : <b>${res.mfoundi}</b>\n` +
    `• Olembé : <b>${res.olembe}</b>\n` +
    `• Siège : <b>${res.siege}</b>`,
    productId
  );
}

// ── Ventilation en masse (Réseau) ─────────────────────────────────────────────

async function screenBulkMenu(staff: StaffMember): Promise<Screen> {
  if (staff.rank < RANK_DIRECTION) return deniedScreen();
  return {
    text:
      `🔀 <b>Ventilation des Stocks en Masse</b>\n\n` +
      `Permet à la Direction de répartir des lots de stock depuis l'entrepôt Siège vers les boutiques physiques (Mfoundi & Olembé).\n\n` +
      `Choisissez le mode de ventilation :`,
    reply_markup: {
      inline_keyboard: [
        [{ text: "📱 Par Catégorie (Smartphones, PC...)", callback_data: stockBulkCatListCb() }],
        [{ text: "🏷️ Par Marque (Apple, Samsung, Xiaomi...)", callback_data: stockBulkBrandListCb() }],
        [{ text: "🌐 Tout le Stock du Réseau (Global)", callback_data: stockBulkPreviewCb("a", "all", "5050") }],
        [{ text: "⬅️ Retour aux Stocks", callback_data: "nav:stocks" }, { text: "🏠 Accueil", callback_data: "nav:main" }]
      ]
    }
  };
}

async function screenBulkCategories(staff: StaffMember): Promise<Screen> {
  if (staff.rank < RANK_DIRECTION) return deniedScreen();
  return {
    text: `🔀 <b>Ventilation par Catégorie</b>\n\nChoisissez la catégorie à répartir sur le réseau :`,
    reply_markup: {
      inline_keyboard: [
        [{ text: "📱 Smartphones", callback_data: stockBulkPreviewCb("c", "phones", "5050") }],
        [{ text: "💻 Ordinateurs", callback_data: stockBulkPreviewCb("c", "computer", "5050") }],
        [{ text: "🎧 Accessoires", callback_data: stockBulkPreviewCb("c", "accessories", "5050") }],
        [{ text: "📲 Tablettes", callback_data: stockBulkPreviewCb("c", "tablettes", "5050") }],
        [{ text: "⬅️ Précédent", callback_data: stockBulkMenuCb() }, { text: "🏠 Accueil", callback_data: "nav:main" }]
      ]
    }
  };
}

async function screenBulkBrands(staff: StaffMember): Promise<Screen> {
  if (staff.rank < RANK_DIRECTION) return deniedScreen();
  return {
    text: `🔀 <b>Ventilation par Marque</b>\n\nChoisissez la marque à répartir :`,
    reply_markup: {
      inline_keyboard: [
        [
          { text: "🍏 Apple", callback_data: stockBulkPreviewCb("b", "Apple", "5050") },
          { text: "🤖 Samsung", callback_data: stockBulkPreviewCb("b", "Samsung", "5050") }
        ],
        [
          { text: "🟠 Xiaomi", callback_data: stockBulkPreviewCb("b", "Xiaomi", "5050") },
          { text: "💻 HP", callback_data: stockBulkPreviewCb("b", "HP", "5050") }
        ],
        [
          { text: "🌐 Google Pixel", callback_data: stockBulkPreviewCb("b", "Google Pixel", "5050") },
          { text: "🖥️ Dell", callback_data: stockBulkPreviewCb("b", "Dell", "5050") }
        ],
        [
          { text: "⚡ Tecno", callback_data: stockBulkPreviewCb("b", "Tecno", "5050") },
          { text: "🚀 Infinix", callback_data: stockBulkPreviewCb("b", "Infinix", "5050") }
        ],
        [{ text: "⬅️ Précédent", callback_data: stockBulkMenuCb() }, { text: "🏠 Accueil", callback_data: "nav:main" }]
      ]
    }
  };
}

async function screenBulkPreview(
  staff: StaffMember, type: "c" | "b" | "a", val: string, preset: "5050" | "100m" | "100o" | "7030"
): Promise<Screen> {
  if (staff.rank < RANK_DIRECTION) return deniedScreen();
  const supabase = db();
  if (!supabase) return splitResult("Service indisponible.");

  const filterType = type === "c" ? "category" : type === "b" ? "brand" : "all";
  const { m, o, s } = presetRatios(preset);

  const { data, error } = await supabase.rpc("telegram_staff_redistribute_preview", {
    p_telegram_user_id: staff.telegram_user_id,
    p_filter_type: filterType,
    p_filter_value: val,
    p_mfoundi_pct: m,
    p_olembe_pct: o,
    p_siege_pct: s
  });

  if (error || !data) {
    return splitResult("❌ Erreur lors du calcul de prévision.");
  }

  const p = data as { count_products: number; total_units: number; mfoundi: number; olembe: number; siege: number };
  const filterLabel = type === "c"
    ? `Catégorie : ${val}`
    : type === "b"
      ? `Marque : ${val}`
      : "Tout le stock catalogue";

  const presetLabel = preset === "5050"
    ? "50% Mfoundi / 50% Olembé"
    : preset === "7030"
      ? "70% Mfoundi / 30% Olembé"
      : preset === "100m"
        ? "100% Mfoundi Mall"
        : "100% Olembé";

  const rows: InlineButton[][] = [
    [
      { text: preset === "5050" ? "🔘 50/50" : "50/50", callback_data: stockBulkPreviewCb(type, val, "5050") },
      { text: preset === "7030" ? "🔘 70/30" : "70/30", callback_data: stockBulkPreviewCb(type, val, "7030") },
      { text: preset === "100m" ? "🔘 100% M" : "100% M", callback_data: stockBulkPreviewCb(type, val, "100m") },
      { text: preset === "100o" ? "🔘 100% O" : "100% O", callback_data: stockBulkPreviewCb(type, val, "100o") }
    ],
    [
      { text: "✅ Confirmer et ventiler", callback_data: stockBulkExecCb(type, val, preset) }
    ],
    [
      { text: "❌ Annuler", callback_data: stockBulkMenuCb() },
      { text: "🏠 Accueil", callback_data: "nav:main" }
    ]
  ];

  return {
    text:
      `🔀 <b>Aperçu avant ventilation</b>\n\n` +
      `• Cible : <b>${escapeHtml(filterLabel)}</b>\n` +
      `• Règle : <b>${escapeHtml(presetLabel)}</b>\n\n` +
      `📊 <b>Statistiques :</b>\n` +
      `• Modèles concernés : <b>${p.count_products} modèles</b>\n` +
      `• Total unités : <b>${p.total_units} unités</b>\n\n` +
      `<b>Répartition résultante :</b>\n` +
      `• Mfoundi Mall : <b>${p.mfoundi} unités</b>\n` +
      `• Olembé : <b>${p.olembe} unités</b>\n` +
      `• Siège (reliquat) : <b>${p.siege} unités</b>\n\n` +
      `<i>Touchez « ✅ Confirmer » pour appliquer cette ventilation en base de données.</i>`,
    reply_markup: { inline_keyboard: rows }
  };
}

async function actionBulkExecute(
  staff: StaffMember, type: "c" | "b" | "a", val: string, preset: "5050" | "100m" | "100o" | "7030"
): Promise<Screen> {
  if (staff.rank < RANK_DIRECTION) return deniedScreen();
  const supabase = db();
  if (!supabase) return splitResult("Service indisponible.");

  const filterType = type === "c" ? "category" : type === "b" ? "brand" : "all";
  const { m, o, s } = presetRatios(preset);

  const { data, error } = await supabase.rpc("telegram_staff_redistribute_bulk", {
    p_telegram_user_id: staff.telegram_user_id,
    p_filter_type: filterType,
    p_filter_value: val,
    p_mfoundi_pct: m,
    p_olembe_pct: o,
    p_siege_pct: s
  });

  if (error || !data) {
    console.error("actionBulkExecute error:", error);
    return splitResult("❌ Erreur lors de l'exécution de la ventilation en masse.");
  }

  const res = data as {
    success: boolean;
    products_updated: number;
    total_units: number;
    allocated_mfoundi: number;
    allocated_olembe: number;
    allocated_siege: number;
  };

  return {
    text:
      `🎉 <b>Ventilation en masse terminée avec succès !</b>\n\n` +
      `• Modèles mis à jour : <b>${res.products_updated}</b>\n` +
      `• Total unités distribuées : <b>${res.total_units}</b>\n\n` +
      `<b>Nouveaux stocks du réseau :</b>\n` +
      `• Mfoundi Mall : <b>${res.allocated_mfoundi} unités</b>\n` +
      `• Olembé : <b>${res.allocated_olembe} unités</b>\n` +
      `• Siège : <b>${res.allocated_siege} unités</b>\n\n` +
      `Tous les vendeurs de Mfoundi et d'Olembé ont désormais accès à ces stocks sur Telegram et dans l'ERP.`,
    reply_markup: {
      inline_keyboard: [
        [{ text: "📦 Retour aux stocks", callback_data: "nav:stocks" }],
        [{ text: "🏠 Accueil", callback_data: "nav:main" }]
      ]
    }
  };
}

// ── Ajout de produit en magasin (Responsables & Direction) ───────────────────
// Parcours conversationnel : nom -> fuzzy duplicate check -> catégorie -> marque -> specs -> prix -> stock -> photos facultatives -> commit masqué.

async function downloadTelegramFile(fileId: string): Promise<{ data: Uint8Array; mime: string } | null> {
  try {
    const fileInfo = await telegram("getFile", { file_id: fileId });
    const filePath = (fileInfo.result as Obj)?.file_path;
    if (typeof filePath !== "string") return null;
    const url = `https://api.telegram.org/file/bot${token}/${filePath}`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const arrayBuffer = await res.arrayBuffer();
    const mime = res.headers.get("content-type") || "image/jpeg";
    return { data: new Uint8Array(arrayBuffer), mime };
  } catch (err) {
    console.error("downloadTelegramFile error:", err);
    return null;
  }
}

async function uploadProductPhoto(telegramUserId: string, fileData: Uint8Array, mime: string): Promise<string | null> {
  const supabase = db();
  if (!supabase) return null;
  const ext = mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : "jpg";
  const uniqueId = crypto.randomUUID().slice(0, 8);
  const path = `products/tg_${telegramUserId}_${Date.now()}_${uniqueId}.${ext}`;
  const { error } = await supabase.storage.from("xeption237").upload(path, fileData, {
    contentType: mime,
    upsert: true
  });
  if (error) {
    console.error("Storage upload error:", error);
    return null;
  }
  const { data: pubUrl } = supabase.storage.from("xeption237").getPublicUrl(path);
  return pubUrl?.publicUrl ?? null;
}

async function getProductDraft(telegramUserId: string): Promise<ProductDraft | null> {
  const supabase = db();
  if (!supabase) return null;
  const { data } = await supabase.from("telegram_product_drafts").select("*").eq("telegram_user_id", telegramUserId).maybeSingle();
  return (data as ProductDraft | null) ?? null;
}

async function handleProdCreateStart(staff: StaffMember, storeCode?: string): Promise<Screen> {
  if (staff.rank < RANK_RESPONSABLE) return deniedScreen();
  if (staff.rank >= RANK_DIRECTION && !storeCode) {
    const stores = await listStores();
    const rows = stores.map(s => [{ text: `🏬 ${s.name}`, callback_data: prodCreateStoreCb(s.code) }]);
    rows.push([{ text: "⬅️ Annuler", callback_data: "nav:stocks" }]);
    return {
      text: "🏬 <b>Dans quelle boutique ce produit sera-t-il enregistré ?</b>\n\nChoisissez la boutique cible :",
      reply_markup: { inline_keyboard: rows }
    };
  }
  const resolvedCode = storeCode || staff.store?.code || (await defaultStoreCode());
  if (!resolvedCode) return { text: "Aucune boutique active configurée.", reply_markup: { inline_keyboard: [[{ text: "🏠 Accueil", callback_data: "nav:main" }]] } };
  return await promptProductName(staff, resolvedCode);
}

async function handleProdCreateStore(staff: StaffMember, storeCode: string): Promise<Screen> {
  if (staff.rank < RANK_RESPONSABLE) return deniedScreen();
  await rememberScope(staff, storeCode);
  return await promptProductName(staff, storeCode);
}

async function promptProductName(staff: StaffMember, storeCode: string): Promise<Screen> {
  const supabase = db();
  if (!supabase) return { text: "Service indisponible.", reply_markup: { inline_keyboard: [[{ text: "🏠 Accueil", callback_data: "nav:main" }]] } };
  await supabase.rpc("telegram_staff_product_draft_upsert", {
    p_telegram_user_id: staff.telegram_user_id,
    p_store_code: storeCode,
    p_patch: { step: "name", images: [] }
  });
  await telegram("sendMessage", {
    chat_id: staff.telegram_user_id,
    parse_mode: "HTML",
    text:
      "📱 <b>Nouveau produit en boutique</b>\n\n" +
      "Entrez le nom complet de l'appareil (ex: <i>iPhone 15 Pro 128Go</i> ou <i>HP EliteBook 840 G8</i>) :\n\n" +
      PC_TAG_NAME,
    reply_markup: { force_reply: true, input_field_placeholder: "iPhone 15 Pro 128Go" }
  });
  return {
    text: "⏳ <i>Répondez au message ci-dessus pour entrer le nom de l'appareil...</i>",
    reply_markup: { inline_keyboard: [[{ text: "❌ Annuler la création", callback_data: prodCreateCancelCb() }]] }
  };
}

async function handleProdCreateNameReply(staff: StaffMember, rawName: string): Promise<Screen> {
  const name = normalizeProductName(rawName);
  if (name.length < 3) {
    return {
      text: "❌ Nom trop court. Tapez un nom valide d'au moins 3 caractères.",
      reply_markup: { inline_keyboard: [[{ text: "❌ Annuler", callback_data: prodCreateCancelCb() }]] }
    };
  }
  const supabase = db();
  if (!supabase) return { text: "Service indisponible.", reply_markup: { inline_keyboard: [[{ text: "🏠 Accueil", callback_data: "nav:main" }]] } };

  // Détection de doublon tolérante aux fautes (cherche jusqu'à 4 modèles similaires)
  const { data: fuzzyMatches } = await supabase.rpc("telegram_search_products_fuzzy", {
    p_query: name.slice(0, 80),
    p_store_code: null,
    p_telegram_user_id: staff.telegram_user_id,
    p_limit: 4
  });

  const matches = (fuzzyMatches ?? []) as { id: string; name: string; stock: number; price: number }[];

  // Si des modèles proches existent en base
  if (matches.length > 0) {
    await supabase.rpc("telegram_staff_product_draft_upsert", {
      p_telegram_user_id: staff.telegram_user_id,
      p_store_code: null,
      p_patch: { name, step: "duplicate_check", fuzzy_match_id: matches[0].id }
    });

    const lines = matches.map(m => `👉 <b>${escapeHtml(m.name)}</b> (Stock : ${m.stock} | ${money(m.price)})`);
    const rows: InlineButton[][] = matches.map(m => [
      { text: `📱 ${m.name.slice(0, 32)}`, callback_data: prodCreateDupCb("p:" + m.id) }
    ]);
    rows.push([{ text: "➕ Non, c'est un nouveau modèle différent", callback_data: prodCreateDupCb("no") }]);
    rows.push([{ text: "🚫 Annuler la création", callback_data: prodCreateCancelCb() }]);

    return {
      text:
        `⚠️ <b>Des modèles similaires existent déjà dans le catalogue :</b>\n\n` +
        lines.join("\n") +
        `\n\nS'agit-il d'un de ces modèles (pour arrivage / vente) ou d'un nouveau modèle différent ?`,
      reply_markup: { inline_keyboard: rows }
    };
  }

  await supabase.rpc("telegram_staff_product_draft_upsert", {
    p_telegram_user_id: staff.telegram_user_id,
    p_store_code: null,
    p_patch: { name, step: "category" }
  });
  return screenProdCreateCategory(name);
}

async function handleProdCreateDupAnswer(staff: StaffMember, choice: string): Promise<Screen> {
  const draft = await getProductDraft(staff.telegram_user_id);
  if (!draft) return { text: "Brouillon introuvable.", reply_markup: { inline_keyboard: [[{ text: "🏠 Accueil", callback_data: "nav:main" }]] } };

  // L'utilisateur a sélectionné l'un des modèles existants proposés
  if (choice.startsWith("p:")) {
    const existingProductId = choice.slice(2);
    const supabase = db();
    if (supabase) await supabase.rpc("telegram_staff_product_draft_cancel", { p_telegram_user_id: staff.telegram_user_id });
    return await screenProductDetail(staff, existingProductId, "stocks");
  }

  if (choice === "yes" && draft.fuzzy_match_id) {
    const supabase = db();
    if (supabase) await supabase.rpc("telegram_staff_product_draft_cancel", { p_telegram_user_id: staff.telegram_user_id });
    return await screenProductDetail(staff, draft.fuzzy_match_id, "stocks");
  }

  // L'utilisateur a confirmé que c'est un nouveau modèle
  const supabase = db();
  if (supabase) {
    await supabase.rpc("telegram_staff_product_draft_upsert", {
      p_telegram_user_id: staff.telegram_user_id,
      p_store_code: null,
      p_patch: { step: "category" }
    });
  }
  return screenProdCreateCategory(draft.name ?? "");
}

function screenProdCreateCategory(name: string): Screen {
  const rows = PRODUCT_CATEGORIES.map(c => [
    { text: `${c.icon} ${c.label}`, callback_data: prodCreateCatCb(c.slug) }
  ]);
  rows.push([{ text: "❌ Annuler", callback_data: prodCreateCancelCb() }]);
  return {
    text:
      `📱 <b>Catégorie du produit</b>\n` +
      `Modèle : <b>${escapeHtml(name)}</b>\n\n` +
      `Choisissez le type d'appareil :`,
    reply_markup: { inline_keyboard: rows }
  };
}

async function handleProdCreateCat(staff: StaffMember, category: string, showAll = false): Promise<Screen> {
  const supabase = db();
  if (!supabase) return { text: "Service indisponible.", reply_markup: { inline_keyboard: [[{ text: "🏠 Accueil", callback_data: "nav:main" }]] } };
  await supabase.rpc("telegram_staff_product_draft_upsert", {
    p_telegram_user_id: staff.telegram_user_id,
    p_store_code: null,
    p_patch: { category, step: "brand" }
  });

  const { data: brands } = await supabase.from("brands").select("id, name, slug").order("name");
  const rawList = (brands ?? []) as { id: string; name: string; slug: string | null }[];
  const brandList = showAll
    ? dedupeBrandOptions(rawList)
    : filterBrandsForCategory(rawList, category);

  const rows: InlineButton[][] = [];
  let curRow: InlineButton[] = [];
  for (const b of brandList) {
    curRow.push({ text: b.name, callback_data: prodCreateBrandCb(b.id) });
    if (curRow.length === 2) {
      rows.push(curRow);
      curRow = [];
    }
  }
  if (curRow.length > 0) rows.push(curRow);
  if (!showAll && brandList.length < rawList.length) {
    rows.push([{ text: "🌐 Voir toutes les marques", callback_data: prodCreateBrandAllCb() }]);
  }
  rows.push([{ text: "❌ Annuler", callback_data: prodCreateCancelCb() }]);

  const catObj = PRODUCT_CATEGORIES.find(c => c.slug === category);
  const catLabel = catObj ? `${catObj.icon} ${catObj.label}` : category;

  return {
    text: `🏷️ <b>Marque du produit</b> (${catLabel})\n\nChoisissez la marque :`,
    reply_markup: { inline_keyboard: rows }
  };
}

async function handleProdCreateBrand(staff: StaffMember, brandId: string): Promise<Screen> {
  const supabase = db();
  if (!supabase) return { text: "Service indisponible.", reply_markup: { inline_keyboard: [[{ text: "🏠 Accueil", callback_data: "nav:main" }]] } };

  const { data: draftData } = await supabase.rpc("telegram_staff_product_draft_upsert", {
    p_telegram_user_id: staff.telegram_user_id,
    p_store_code: null,
    p_patch: { brand_id: brandId, step: "specs_storage" }
  });
  const draft = draftData as ProductDraft;

  // Si accessoires : pas de stockage ni RAM, direct état
  if (draft.category === "accessories") {
    return screenProdCreateCondition();
  }

  // Téléphones, PC, tablettes : choix stockage
  const rows = STORAGE_OPTIONS.map(s => [{ text: `💾 ${s}`, callback_data: prodCreateStorageCb(s) }]);
  rows.push([{ text: "❌ Annuler", callback_data: prodCreateCancelCb() }]);
  return {
    text: `💾 <b>Capacité de stockage</b>\n\nChoisissez le stockage de l'appareil :`,
    reply_markup: { inline_keyboard: rows }
  };
}

async function handleProdCreateStorage(staff: StaffMember, storage: string): Promise<Screen> {
  const supabase = db();
  if (!supabase) return { text: "Service indisponible.", reply_markup: { inline_keyboard: [[{ text: "🏠 Accueil", callback_data: "nav:main" }]] } };
  await supabase.rpc("telegram_staff_product_draft_upsert", {
    p_telegram_user_id: staff.telegram_user_id,
    p_store_code: null,
    p_patch: { storage, step: "specs_ram" }
  });

  const rows = RAM_OPTIONS.map(r => [{ text: `⚡ ${r}`, callback_data: prodCreateRamCb(r) }]);
  rows.push([{ text: "❌ Annuler", callback_data: prodCreateCancelCb() }]);
  return {
    text: `⚡ <b>Mémoire RAM</b>\n\nChoisissez la RAM de l'appareil :`,
    reply_markup: { inline_keyboard: rows }
  };
}

async function handleProdCreateRam(staff: StaffMember, ram: string): Promise<Screen> {
  const supabase = db();
  if (!supabase) return { text: "Service indisponible.", reply_markup: { inline_keyboard: [[{ text: "🏠 Accueil", callback_data: "nav:main" }]] } };
  await supabase.rpc("telegram_staff_product_draft_upsert", {
    p_telegram_user_id: staff.telegram_user_id,
    p_store_code: null,
    p_patch: { ram, step: "condition" }
  });
  return screenProdCreateCondition();
}

function screenProdCreateCondition(): Screen {
  const rows: InlineButton[][] = CONDITION_OPTIONS.map(c => [{ text: c.label, callback_data: prodCreateCondCb(c.value) }]);
  rows.push([{ text: "❌ Annuler", callback_data: prodCreateCancelCb() }]);
  return {
    text: `✨ <b>État de l'appareil</b>\n\nChoisissez l'état :`,
    reply_markup: { inline_keyboard: rows }
  };
}

async function handleProdCreateCond(staff: StaffMember, condition: "refurbished" | "new"): Promise<Screen> {
  const supabase = db();
  if (!supabase) return { text: "Service indisponible.", reply_markup: { inline_keyboard: [[{ text: "🏠 Accueil", callback_data: "nav:main" }]] } };
  await supabase.rpc("telegram_staff_product_draft_upsert", {
    p_telegram_user_id: staff.telegram_user_id,
    p_store_code: null,
    p_patch: { condition, step: "price" }
  });

  await telegram("sendMessage", {
    chat_id: staff.telegram_user_id,
    parse_mode: "HTML",
    text:
      "💰 <b>Prix de vente en boutique (FCFA)</b>\n\n" +
      "Entrez le montant en FCFA (ex: <i>450 000</i> ou <i>450k</i>) :\n\n" +
      PC_TAG_PRICE,
    reply_markup: { force_reply: true, input_field_placeholder: "450 000" }
  });

  return {
    text: "⏳ <i>Répondez avec le prix boutique...</i>",
    reply_markup: { inline_keyboard: [[{ text: "❌ Annuler", callback_data: prodCreateCancelCb() }]] }
  };
}

async function handleProdCreatePriceReply(staff: StaffMember, rawPrice: string): Promise<Screen> {
  const price = parseProductPrice(rawPrice);
  if (!price) {
    return {
      text: "❌ Prix invalide (minimum 500 FCFA). Exemple : 450 000 ou 450k.",
      reply_markup: { inline_keyboard: [[{ text: "❌ Annuler", callback_data: prodCreateCancelCb() }]] }
    };
  }
  const supabase = db();
  if (!supabase) return { text: "Service indisponible.", reply_markup: { inline_keyboard: [[{ text: "🏠 Accueil", callback_data: "nav:main" }]] } };
  await supabase.rpc("telegram_staff_product_draft_upsert", {
    p_telegram_user_id: staff.telegram_user_id,
    p_store_code: null,
    p_patch: { price, step: "stock" }
  });

  await telegram("sendMessage", {
    chat_id: staff.telegram_user_id,
    parse_mode: "HTML",
    text:
      "📦 <b>Quantité initiale reçue en boutique</b>\n\n" +
      "Combien d'unités avez-vous en magasin ? (ex: <i>1</i> ou <i>2</i>) :\n\n" +
      PC_TAG_STOCK,
    reply_markup: { force_reply: true, input_field_placeholder: "1" }
  });

  return {
    text: "⏳ <i>Répondez avec la quantité reçue en stock...</i>",
    reply_markup: { inline_keyboard: [[{ text: "❌ Annuler", callback_data: prodCreateCancelCb() }]] }
  };
}

async function handleProdCreateStockReply(staff: StaffMember, rawStock: string): Promise<Screen> {
  const stock = parseProductStock(rawStock);
  if (!stock) {
    return {
      text: "❌ Quantité invalide (doit être comprise entre 1 et 500).",
      reply_markup: { inline_keyboard: [[{ text: "❌ Annuler", callback_data: prodCreateCancelCb() }]] }
    };
  }
  const supabase = db();
  if (!supabase) return { text: "Service indisponible.", reply_markup: { inline_keyboard: [[{ text: "🏠 Accueil", callback_data: "nav:main" }]] } };
  const { data: draftData } = await supabase.rpc("telegram_staff_product_draft_upsert", {
    p_telegram_user_id: staff.telegram_user_id,
    p_store_code: null,
    p_patch: { stock, step: "photos" }
  });
  return screenProdCreatePhotos(draftData as ProductDraft);
}

function screenProdCreatePhotos(draft: ProductDraft): Screen {
  const photoCount = draft.images?.length ?? 0;
  return {
    text:
      `📸 <b>Photos de l'appareil (Facultatif)</b>\n\n` +
      `📱 <b>${escapeHtml(draft.name ?? "")}</b>\n` +
      `• Prix : <b>${money(draft.price)}</b> | Stock : <b>${draft.stock} unité(s)</b>\n\n` +
      `<i>Photos enregistrées : <b>${photoCount} photo(s)</b></i>\n\n` +
      `Envoyez des photos directement dans cette discussion (face avant, arrière, tranche).\n` +
      `💡 <i>Vous pouvez aussi valider dès maintenant sans photo pour pouvoir vendre immédiatement au comptoir. Le produit restera masqué du site web tant que la direction ne l'a pas validé.</i>`,
    reply_markup: {
      inline_keyboard: [
        [{ text: "🚀 Terminer et Enregistrer le produit", callback_data: prodCreateConfirmCb() }],
        [{ text: "❌ Annuler la création", callback_data: prodCreateCancelCb() }]
      ]
    }
  };
}

async function handleProdCreatePhotoMessage(staff: StaffMember, message: Obj, chatId: number | string): Promise<void> {
  if (staff.rank < RANK_RESPONSABLE) return;
  const draft = await getProductDraft(staff.telegram_user_id);
  if (!draft || draft.step !== "photos") return;

  if ((draft.images?.length ?? 0) >= 10) {
    await telegram("sendMessage", {
      chat_id: chatId,
      text: "⚠️ Limite atteinte : vous pouvez enregistrer au maximum 10 photos par produit."
    });
    return;
  }

  const photos = message.photo as Obj[] | undefined;
  if (!photos || photos.length === 0) return;

  // Telegram envoie plusieurs résolutions : la dernière est la plus haute qualité
  const best = photos[photos.length - 1];
  const fileId = best.file_id;
  if (typeof fileId !== "string") return;

  const file = await downloadTelegramFile(fileId);
  if (!file) {
    await telegram("sendMessage", { chat_id: chatId, text: "❌ Échec de réception de la photo, réessayez." });
    return;
  }

  const url = await uploadProductPhoto(staff.telegram_user_id, file.data, file.mime);
  if (!url) {
    await telegram("sendMessage", { chat_id: chatId, text: "❌ Échec d'enregistrement de la photo, réessayez." });
    return;
  }

  const supabase = db();
  let currentDraft: ProductDraft = draft;
  if (supabase) {
    const { data } = await supabase.rpc("telegram_staff_product_draft_upsert", {
      p_telegram_user_id: staff.telegram_user_id,
      p_store_code: null,
      p_patch: { append_image: url }
    });
    if (data) {
      currentDraft = data as ProductDraft;
    } else {
      currentDraft = { ...draft, images: [...(draft.images ?? []), url] };
    }
  }

  const screen = screenProdCreatePhotos(currentDraft);
  const total = currentDraft.images?.length ?? 1;
  const statusHeader = total > 1
    ? `📸 <b>${total} photos enregistrées !</b>\n\n`
    : `📸 <b>Photo reçue et enregistrée ! (Total : 1)</b>\n\n`;
  const text = statusHeader + screen.text;

  const targetMsgId = currentDraft.photo_message_id;
  let edited = false;

  if (targetMsgId) {
    try {
      const res = await telegram("editMessageText", {
        chat_id: chatId,
        message_id: targetMsgId,
        parse_mode: "HTML",
        text,
        reply_markup: screen.reply_markup
      });
      if (res?.ok) {
        edited = true;
      }
    } catch (e) {
      const errStr = String(e);
      if (errStr.includes("not modified")) {
        edited = true;
      }
    }
  }

  if (!edited) {
    const sent = await telegram("sendMessage", {
      chat_id: chatId,
      parse_mode: "HTML",
      text,
      reply_markup: screen.reply_markup
    });
    const newMsgId = (sent?.result as Obj | undefined)?.message_id;
    if (typeof newMsgId === "number" && supabase) {
      await supabase.rpc("telegram_staff_product_draft_upsert", {
        p_telegram_user_id: staff.telegram_user_id,
        p_store_code: null,
        p_patch: { photo_message_id: newMsgId }
      });
    }
  }
}

async function handleProdCreateCommit(staff: StaffMember, chatId: number | string): Promise<Screen> {
  const supabase = db();
  if (!supabase) return { text: "Service indisponible.", reply_markup: { inline_keyboard: [[{ text: "🏠 Accueil", callback_data: "nav:main" }]] } };
  const requestKey = `${chatId}:${Date.now()}`;
  const { data, error } = await supabase.rpc("telegram_staff_product_commit", {
    p_telegram_user_id: staff.telegram_user_id,
    p_request_key: requestKey
  });

  if (error || !data) {
    console.error("handleProdCreateCommit error:", error);
    return {
      text: "❌ Erreur lors de l'enregistrement du produit.",
      reply_markup: { inline_keyboard: [[{ text: "🏠 Accueil", callback_data: "nav:main" }]] }
    };
  }

  const res = data as {
    success: boolean;
    product_id: string;
    name: string;
    store_name: string;
    store_code?: string;
    stock: number;
    price: number;
    reason?: string;
  };

  if (!res.success) {
    return {
      text: "❌ Impossible d'enregistrer le produit (" + (res.reason ?? "erreur") + ").",
      reply_markup: { inline_keyboard: [[{ text: "🏠 Accueil", callback_data: "nav:main" }]] }
    };
  }

  // Alerte vers le groupe Telegram staff / direction pour validation
  const staffChatId = Deno.env.get("TELEGRAM_CHAT_ID");
  if (staffChatId) {
    try {
      await telegram("sendMessage", {
        chat_id: staffChatId,
        parse_mode: "HTML",
        text:
          `🆕 <b>Nouveau produit en boutique</b>\n\n` +
          `📱 <b>${escapeHtml(res.name)}</b>\n` +
          `🏬 Boutique : <b>${escapeHtml(res.store_name)}</b>\n` +
          `💰 Prix comptoir : <b>${money(res.price)}</b>\n` +
          `📦 Stock initial : <b>${res.stock} unité(s)</b>\n` +
          `👤 Enregistré par : <b>${escapeHtml(staff.name)}</b>\n\n` +
          `🔒 <i>Statut : Masqué du site public (En attente de validation Direction)</i>`,
        reply_markup: {
          inline_keyboard: [
            [{ text: "👁️ Examiner / Valider le produit", callback_data: prodReviewCb(res.product_id) }]
          ]
        }
      });
    } catch (e) {
      console.warn("Failed to notify staff chat on product commit:", e);
    }
  }

  if (res.store_code) {
    await rememberScope(staff, res.store_code);
  }

  return {
    text:
      `✅ <b>Produit enregistré en boutique !</b>\n\n` +
      `📱 <b>${escapeHtml(res.name)}</b>\n` +
      `🏬 Boutique : <b>${escapeHtml(res.store_name)}</b>\n` +
      `💰 Prix boutique : <b>${money(res.price)}</b>\n` +
      `📦 Stock disponible : <b>${res.stock} unité(s)</b>\n\n` +
      `🔒 <b>Visibilité : MASQUÉ DU SITE PUBLIC</b>\n` +
      `Ce produit est immédiatement vendable au comptoir dans votre magasin, mais reste masqué de la boutique en ligne jusqu'à validation par la Direction.\n\n` +
      `📢 <i>Le groupe Direction est informé pour la relecture et la mise en ligne.</i>`,
    reply_markup: {
      inline_keyboard: [
        [{ text: "🛒 Vendre ce produit", callback_data: saleStartCb(res.product_id, "stocks") }],
        [{ text: "📦 Retour aux stocks", callback_data: "nav:stocks" }],
        [{ text: "🏠 Accueil", callback_data: "nav:main" }]
      ]
    }
  };
}

async function handleProdCreateCancel(staff: StaffMember): Promise<Screen> {
  const supabase = db();
  if (supabase) {
    await supabase.rpc("telegram_staff_product_draft_cancel", { p_telegram_user_id: staff.telegram_user_id });
  }
  return await screenStocksCategories(staff);
}

// ── Direction : Validation & Publication de Produits (Jordan & Jennifer) ──────

async function screenPendingProductsList(staff: StaffMember): Promise<Screen> {
  if (staff.rank < RANK_DIRECTION) return deniedScreen();
  const supabase = db();
  if (!supabase) return { text: "Service indisponible.", reply_markup: { inline_keyboard: [[{ text: "🏠 Accueil", callback_data: "nav:main" }]] } };

  const { data: prods } = await supabase
    .from("products")
    .select("id, name, price, stock, category, created_at")
    .eq("is_published", false)
    .is("rejected_at", null)
    .order("created_at", { ascending: false })
    .limit(20);

  const list = (prods ?? []) as { id: string; name: string; price: number; stock: number; category: string }[];
  if (list.length === 0) {
    return {
      text:
        `✅ <b>Aucun produit en attente</b>\n\n` +
        `Tous les produits du catalogue sont actuellement validés et publiés sur le site web.`,
      reply_markup: {
        inline_keyboard: [
          [{ text: "📦 Retour aux stocks", callback_data: "nav:stocks" }],
          [{ text: "🏠 Accueil", callback_data: "nav:main" }]
        ]
      }
    };
  }

  const rows: InlineButton[][] = list.map(p => [
    { text: `📱 ${p.name.slice(0, 26)} (${money(p.price)})`, callback_data: prodReviewCb(p.id) }
  ]);
  rows.push([{ text: "📦 Retour aux stocks", callback_data: "nav:stocks" }, { text: "🏠 Accueil", callback_data: "nav:main" }]);

  return {
    text:
      `📝 <b>Produits en attente de publication (${list.length})</b>\n\n` +
      `Ces produits ont été créés par les responsables en magasin mais sont masqués du site web public.\n` +
      `Sélectionnez un appareil pour examiner sa fiche, enrichir sa description avec l'IA ou le publier :`,
    reply_markup: { inline_keyboard: rows }
  };
}

async function screenReviewPendingProduct(staff: StaffMember, productId: string, bannerNotice?: string): Promise<Screen> {
  if (staff.rank < RANK_DIRECTION) return deniedScreen();
  const supabase = db();
  if (!supabase) return { text: "Service indisponible.", reply_markup: { inline_keyboard: [[{ text: "🏠 Accueil", callback_data: "nav:main" }]] } };

  const { data: prod } = await supabase
    .from("products")
    .select("id, name, price, stock, category, condition, specs, description, images, is_published, rejected_at, brands(name)")
    .eq("id", productId)
    .maybeSingle();

  if (!prod || prod.rejected_at) {
    return {
      text: "❌ Produit introuvable ou déjà supprimé.",
      reply_markup: { inline_keyboard: [[{ text: "📝 Liste en attente", callback_data: prodPendingListCb() }]] }
    };
  }

  const { data: stocks } = await supabase
    .from("store_stock")
    .select("quantity, stores(name)")
    .eq("product_id", productId);

  const stockLines: string[] = [];
  for (const s of (stocks ?? []) as any[]) {
    if (s.stores?.name && (s.quantity ?? 0) > 0) {
      stockLines.push(`• ${s.stores.name} : <b>${s.quantity} unité(s)</b>`);
    }
  }

  const brandName = (prod as any).brands?.name ?? "";
  const condText = prod.condition === "new" ? "✨ Neuf scellé" : "🌟 Reconditionné / Occasion propre";
  const specs = Array.isArray(prod.specs) ? (prod.specs as { label: string; value: string }[]) : [];
  const specsSummary = specs.length > 0
    ? specs.map(s => `${s.label}: <b>${escapeHtml(s.value)}</b>`).join(" | ")
    : "<i>Aucune spec renseignée</i>";

  const photoCount = Array.isArray(prod.images) ? prod.images.length : 0;
  const desc = prod.description ? escapeHtml(prod.description) : "<i>Aucune description marketing</i>";

  let body = "";
  if (bannerNotice) {
    body += `${bannerNotice}\n\n`;
  }
  body +=
    `📝 <b>Examen de Fiche Produit (Direction)</b>\n\n` +
    `📱 <b>${escapeHtml(prod.name)}</b>\n` +
    (brandName ? `🏷️ Marque : <b>${escapeHtml(brandName)}</b>\n` : "") +
    `📂 Catégorie : <b>${escapeHtml(prod.category)}</b>\n` +
    `✨ État : <b>${condText}</b>\n` +
    `⚙️ Caractéristiques : ${specsSummary}\n` +
    `📸 Photos : <b>${photoCount} photo(s)</b>\n\n` +
    `🏬 <b>Stock physique par boutique :</b>\n` +
    (stockLines.length > 0 ? stockLines.join("\n") : "<i>Aucun stock boutique</i>") + "\n\n" +
    `💰 <b>Prix actuel : ${money(prod.price)}</b>\n\n` +
    `📝 <b>Description actuelle :</b>\n${desc}\n\n` +
    `🔒 <b>Visibilité actuelle :</b> ${prod.is_published ? "🟢 <b>Publié sur le site web</b>" : "🟡 <b>Masqué du site public</b>"}`;

  const rows: InlineButton[][] = [];
  if (!prod.is_published) {
    rows.push([{ text: "🤖 Enrichir avec l'IA (DeepSeek)", callback_data: prodAiEnrichCb(productId) }]);
    rows.push([{ text: "✏️ Modifier le prix public", callback_data: prodChangePriceCb(productId) }]);
    rows.push([{ text: "🌐 Valider & Publier sur le site", callback_data: prodPublishCb(productId) }]);
    rows.push([{ text: "🗑️ Rejeter / Supprimer ce produit", callback_data: prodRejectCb(productId) }]);
  } else {
    rows.push([{ text: "🔒 Masquer du site web (Désactiver)", callback_data: prodUnpublishCb(productId) }]);
    rows.push([{ text: "✏️ Modifier le prix", callback_data: prodChangePriceCb(productId) }]);
  }
  rows.push([
    { text: "📝 Liste en attente", callback_data: prodPendingListCb() },
    { text: "📦 Stocks", callback_data: "nav:stocks" }
  ]);

  return {
    text: body,
    reply_markup: { inline_keyboard: rows }
  };
}

async function handleDirectionAiEnrich(staff: StaffMember, productId: string): Promise<Screen> {
  if (staff.rank < RANK_DIRECTION) return deniedScreen();
  const supabase = db();
  if (!supabase) return { text: "Service indisponible.", reply_markup: { inline_keyboard: [[{ text: "🏠 Accueil", callback_data: "nav:main" }]] } };

  const { data: prod } = await supabase
    .from("products")
    .select("id, name, category, description, specs")
    .eq("id", productId)
    .single();

  if (!prod) return { text: "❌ Produit introuvable.", reply_markup: { inline_keyboard: [[{ text: "📝 Liste en attente", callback_data: prodPendingListCb() }]] } };

  try {
    const existingDesc = typeof prod.description === "string" ? prod.description : undefined;
    const prompt = buildProductEnricherPrompt(
      prod.name,
      prod.category,
      "all",
      existingDesc ? { description: existingDesc } : undefined
    );

    const rawAiText = await deepseekChatJson(prompt, { maxTokens: 1600 });
    const enriched = parseProductEnricherOutput(rawAiText, "all");

    // Fusionner les specs existantes (RAM, Stockage) avec les specs générées par l'IA
    const existingSpecs = Array.isArray(prod.specs) ? (prod.specs as { label: string; value: string }[]) : [];
    const finalSpecs: { label: string; value: string }[] = [];
    for (const s of existingSpecs) {
      if (s?.label && s?.value) finalSpecs.push({ label: s.label, value: s.value });
    }
    for (const s of enriched.specs ?? []) {
      if (s?.label && s?.value && !existingSpecs.some(e => e.label.toLowerCase() === s.label.toLowerCase())) {
        finalSpecs.push({ label: s.label, value: s.value });
      }
    }

    await supabase
      .from("products")
      .update({
        description: enriched.description ?? prod.description,
        specs: finalSpecs,
        updated_at: new Date().toISOString()
      })
      .eq("id", productId);

    return await screenReviewPendingProduct(
      staff,
      productId,
      "✨ <b>Enrichissement IA DeepSeek réussi !</b>\nDescription marketing et caractéristiques générées avec succès."
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("handleDirectionAiEnrich error:", err);
    return await screenReviewPendingProduct(
      staff,
      productId,
      `⚠️ <b>Échec de l'enrichissement IA</b> (${escapeHtml(msg)}).`
    );
  }
}

async function handleDirectionChangePricePrompt(staff: StaffMember, productId: string, chatId: number | string): Promise<Screen> {
  if (staff.rank < RANK_DIRECTION) return deniedScreen();
  await telegram("sendMessage", {
    chat_id: chatId,
    parse_mode: "HTML",
    text:
      "💰 <b>Modifier le prix public</b>\n\n" +
      "Entrez le nouveau prix en FCFA (ex: <i>350 000</i> ou <i>350k</i>) :\n\n" +
      PC_TAG_PUB_PRICE_PREFIX + productId,
    reply_markup: { force_reply: true, input_field_placeholder: "350 000" }
  });
  return {
    text: "⏳ <i>Répondez au message ci-dessus avec le nouveau montant...</i>",
    reply_markup: { inline_keyboard: [[{ text: "⬅️ Annuler", callback_data: prodReviewCb(productId) }]] }
  };
}

async function handleDirectionPriceReply(staff: StaffMember, productId: string, rawText: string): Promise<Screen> {
  if (staff.rank < RANK_DIRECTION) return deniedScreen();
  const price = parseProductPrice(rawText);
  if (!price) {
    return await screenReviewPendingProduct(
      staff,
      productId,
      "❌ <b>Prix non reconnu</b>. Entrez un montant valide (ex: 350 000 ou 350k)."
    );
  }

  const supabase = db();
  if (supabase) {
    // Pending products only: a published price changes through the ERP, not this review screen.
    await supabase.from("products").update({ price, updated_at: new Date().toISOString() })
      .eq("id", productId).eq("is_published", false);
  }
  return await screenReviewPendingProduct(staff, productId, `✅ <b>Prix public mis à jour : ${money(price)}</b>`);
}

async function handleDirectionPublish(staff: StaffMember, productId: string): Promise<Screen> {
  if (staff.rank < RANK_DIRECTION) return deniedScreen();
  const supabase = db();
  if (!supabase) return { text: "Service indisponible.", reply_markup: { inline_keyboard: [[{ text: "🏠 Accueil", callback_data: "nav:main" }]] } };

  const { data, error } = await supabase.rpc("telegram_staff_product_publish", {
    p_telegram_user_id: staff.telegram_user_id,
    p_product_id: productId
  });

  if (error || !data) {
    console.error("handleDirectionPublish error:", error);
    return {
      text: "❌ Erreur lors de la publication du produit.",
      reply_markup: { inline_keyboard: [[{ text: "📝 Liste en attente", callback_data: prodPendingListCb() }]] }
    };
  }

  const res = data as { success: boolean; name: string; price: number; reason?: string };
  if (!res.success) {
    return {
      text: "❌ Impossible de publier : " + (res.reason ?? "erreur"),
      reply_markup: { inline_keyboard: [[{ text: "📝 Liste en attente", callback_data: prodPendingListCb() }]] }
    };
  }

  // Alerte vers le groupe Telegram staff / direction
  const staffChatId = Deno.env.get("TELEGRAM_CHAT_ID");
  if (staffChatId) {
    try {
      await telegram("sendMessage", {
        chat_id: staffChatId,
        parse_mode: "HTML",
        text:
          `🎉 <b>Produit validé et publié sur le site web !</b>\n\n` +
          `📱 <b>${escapeHtml(res.name)}</b>\n` +
          `💰 Prix public final : <b>${money(res.price)}</b>\n` +
          `👤 Validé par : <b>${escapeHtml(staff.name)}</b>\n\n` +
          `🌐 <i>Ce produit est désormais en ligne et achetable sur <b>xeptionetwork.shop</b>.</i>`
      });
    } catch (e) {
      console.warn("Failed to notify staff chat on product publish:", e);
    }
  }

  return {
    text:
      `🎉 <b>Produit validé et publié sur le site web !</b>\n\n` +
      `📱 <b>${escapeHtml(res.name)}</b>\n` +
      `💰 Prix public final : <b>${money(res.price)}</b>\n\n` +
      `🌐 <i>Ce produit est désormais visible et achetable par tous les clients sur <b>xeptionetwork.shop</b>.</i>`,
    reply_markup: {
      inline_keyboard: [
        [{ text: "📝 Autres produits en attente", callback_data: prodPendingListCb() }],
        [{ text: "📦 Retour aux stocks", callback_data: "nav:stocks" }],
        [{ text: "🏠 Accueil", callback_data: "nav:main" }]
      ]
    }
  };
}

async function handleDirectionUnpublish(staff: StaffMember, productId: string): Promise<Screen> {
  if (staff.rank < RANK_DIRECTION) return deniedScreen();
  const supabase = db();
  if (!supabase) return { text: "Service indisponible.", reply_markup: { inline_keyboard: [[{ text: "🏠 Accueil", callback_data: "nav:main" }]] } };

  const { data, error } = await supabase.rpc("telegram_staff_product_unpublish", {
    p_telegram_user_id: staff.telegram_user_id,
    p_product_id: productId
  });

  if (error || !data) {
    console.error("handleDirectionUnpublish error:", error);
    return await screenReviewPendingProduct(staff, productId, "❌ Erreur lors de la désactivation du produit.");
  }

  const res = data as { success: boolean; name: string; reason?: string };
  if (!res.success) {
    return await screenReviewPendingProduct(staff, productId, "❌ Impossible de désactiver : " + (res.reason ?? "erreur"));
  }

  // Alerte vers le groupe Telegram staff / direction
  const staffChatId = Deno.env.get("TELEGRAM_CHAT_ID");
  if (staffChatId) {
    try {
      await telegram("sendMessage", {
        chat_id: staffChatId,
        parse_mode: "HTML",
        text:
          `🔒 <b>Produit désactivé du site web</b>\n\n` +
          `📱 <b>${escapeHtml(res.name)}</b>\n` +
          `👤 Désactivé par : <b>${escapeHtml(staff.name)}</b>\n\n` +
          `<i>Ce produit est désormais masqué de la boutique en ligne. Il reste vendable au comptoir magasin.</i>`
      });
    } catch (e) {
      console.warn("Failed to notify staff chat on product unpublish:", e);
    }
  }

  return await screenReviewPendingProduct(
    staff,
    productId,
    `🔒 <b>Produit désactivé et masqué du site web !</b>\n<i>Le produit n'est plus visible sur la boutique en ligne. Il reste au stock comptoir et peut être republié ou supprimé à tout moment.</i>`
  );
}

async function handleDirectionRejectPrompt(staff: StaffMember, productId: string): Promise<Screen> {
  if (staff.rank < RANK_DIRECTION) return deniedScreen();
  return {
    text:
      `⚠️ <b>Supprimer ce produit en attente ?</b>\n\n` +
      `Cette action va rejeter le produit et supprimer définitivement son stock du magasin.\n\n` +
      `Confirmez-vous la suppression ?`,
    reply_markup: {
      inline_keyboard: [
        [{ text: "🗑️ Oui, supprimer définitivement", callback_data: prodRejectConfirmCb(productId) }],
        [{ text: "⬅️ Non, annuler", callback_data: prodReviewCb(productId) }]
      ]
    }
  };
}

async function handleDirectionRejectConfirm(staff: StaffMember, productId: string): Promise<Screen> {
  if (staff.rank < RANK_DIRECTION) return deniedScreen();
  const supabase = db();
  if (!supabase) return { text: "Service indisponible.", reply_markup: { inline_keyboard: [[{ text: "🏠 Accueil", callback_data: "nav:main" }]] } };

  const { data, error } = await supabase.rpc("telegram_staff_product_reject", {
    p_telegram_user_id: staff.telegram_user_id,
    p_product_id: productId
  });

  const result = data as { success?: boolean; reason?: string; name?: string } | null;
  if (error || !result?.success) {
    if (error) console.error("handleDirectionRejectConfirm error:", error);
    const refusals: Record<string, string> = {
      has_sales: "Ce produit a déjà été vendu : il ne peut pas être refusé.",
      stock_reserved: "Du stock de ce produit est réservé : libérez-le avant de refuser.",
      cannot_reject_published_product: "Ce produit est déjà publié sur le site.",
      product_not_found: "Produit introuvable."
    };
    return {
      text: "❌ " + (refusals[result?.reason ?? ""] ?? "Erreur lors du refus du produit."),
      reply_markup: { inline_keyboard: [[{ text: "📝 Liste en attente", callback_data: prodPendingListCb() }]] }
    };
  }

  // Alerte vers le groupe Telegram staff / direction
  const staffChatId = Deno.env.get("TELEGRAM_CHAT_ID");
  if (staffChatId) {
    try {
      await telegram("sendMessage", {
        chat_id: staffChatId,
        parse_mode: "HTML",
        text:
          `🗑️ <b>Produit supprimé / refusé</b>\n\n` +
          `📱 <b>${escapeHtml(result.name ?? "Produit")}</b>\n` +
          `👤 Supprimé par : <b>${escapeHtml(staff.name)}</b>\n\n` +
          `<i>Le stock a été retiré et le produit a été définitivement supprimé du catalogue.</i>`
      });
    } catch (e) {
      console.warn("Failed to notify staff chat on product reject:", e);
    }
  }

  return {
    text: `🗑️ <b>Produit refusé.</b>\nIl reste masqué du site et son stock a été sorti (mouvement tracé).`,
    reply_markup: {
      inline_keyboard: [
        [{ text: "📝 Liste en attente", callback_data: prodPendingListCb() }],
        [{ text: "📦 Retour aux stocks", callback_data: "nav:stocks" }]
      ]
    }
  };
}


// ── Vente comptoir (scénario 1 : 1 article, paiement unique) ──────────────────
// Produit → moyen de paiement → client (ForceReply #VTE:) → récapitulatif → encaissement.
// État dans telegram_sale_drafts ; boutique, vendeur et prix résolus par les RPC.

const saleHome: InlineButton[] = [{ text: "🏠 Accueil", callback_data: "nav:main" }];

function saleMessage(text: string): Screen {
  return { text, reply_markup: { inline_keyboard: [saleHome] } };
}

function saleRefusal(result: { reason?: string; error?: string; order_id?: string }): Screen {
  if (result.reason === "completed") {
    return saleMessage(`ℹ️ Vente déjà enregistrée (commande <b>${escapeHtml(result.order_id ?? "")}</b>).`);
  }
  const base = SALE_REASON_TEXT[result.reason ?? ""] ?? "Vente non enregistrée, réessayez.";
  return saleMessage("❌ " + base + (result.error ? " : " + escapeHtml(result.error) : "") + ".");
}

async function screenSalePayment(staff: StaffMember, productId: string, backCat: string): Promise<Screen> {
  if (!staff.store) return saleRefusal({ reason: "no_store" });
  const [product] = await stockRows(staff.store, { productId, limit: 1, ascending: false });
  if (!product || product.stock < 1) return saleRefusal({ reason: product ? "out_of_stock" : "not_found" });
  const codes = Object.keys(PAY_CODES) as (keyof typeof PAY_CODES)[];
  return {
    text:
      `🛒 <b>${escapeHtml(product.name)}</b> — ${money(product.price)}\n\n` +
      `Comment le client paie-t-il ?`,
    reply_markup: {
      inline_keyboard: [
        ...codes.map(c => [{ text: payLabel(PAY_CODES[c]), callback_data: salePayCb(c, product.id) }]),
        [{ text: "🔀 Mixte (Espèces + Mobile)", callback_data: saleMixedPromptCb(product.id) }],
        [{ text: "🔁 Bon troc", callback_data: saleTrocPromptCb(product.id) }],
        [{ text: "⬅️ Précédent", callback_data: `nav:p:${product.id}:${backCat}${scopeSuffix(staff.store)}` }, ...saleHome]
      ]
    }
  };
}

async function actionSaleMixedPrompt(staff: StaffMember, productId: string, chatId: string | number): Promise<Screen | null> {
  if (!staff.store) return saleRefusal({ reason: "no_store" });
  const [product] = await stockRows(staff.store, { productId, limit: 1, ascending: false });
  if (!product || product.stock < 1) return saleRefusal({ reason: product ? "out_of_stock" : "not_found" });
  await telegram("sendMessage", {
    chat_id: chatId,
    text: saleMixedCashPrompt(product.id, product.name, product.price),
    parse_mode: "HTML",
    reply_markup: { force_reply: true, input_field_placeholder: "ex. 25000 ou 25k" }
  });
  return null;
}

async function actionSaleMixedCashReply(staff: StaffMember, productId: string, rawText: string): Promise<Screen> {
  if (!staff.store) return saleRefusal({ reason: "no_store" });
  const [product] = await stockRows(staff.store, { productId, limit: 1, ascending: false });
  if (!product || product.stock < 1) return saleRefusal({ reason: product ? "out_of_stock" : "not_found" });

  const cash = parseAmount(rawText);
  if (cash <= 0 || cash >= product.price) {
    return {
      text:
        `❌ <b>Montant espèces invalide</b>\n\n` +
        `Le montant en espèces doit être supérieur à 0 et inférieur au prix total (${money(product.price)}).\n` +
        `Vous avez saisi : <code>${escapeHtml(rawText)}</code>\n\n` +
        `Réessayez :`,
      reply_markup: {
        force_reply: true,
        input_field_placeholder: "ex. 25000 ou 25k"
      }
    };
  }

  const remaining = product.price - cash;
  return {
    text:
      `🔀 <b>Paiement mixte — ${escapeHtml(product.name)}</b>\n\n` +
      `💵 Espèces reçues : <b>${money(cash)}</b>\n` +
      `💰 Reste à régler : <b>${money(remaining)}</b>\n\n` +
      `Comment le client règle-t-il le reste ?`,
    reply_markup: {
      inline_keyboard: [
        [{ text: `🟠 Orange Money (${money(remaining)})`, callback_data: saleMixedChoiceCb("O", product.id, cash) }],
        [{ text: `🟡 MTN MoMo (${money(remaining)})`, callback_data: saleMixedChoiceCb("M", product.id, cash) }],
        [{ text: "❌ Annuler", callback_data: `nav:p:${product.id}:${SALE_CANCEL_BACK}${scopeSuffix(staff.store)}` }]
      ]
    }
  };
}

async function actionSaleMixedOpen(
  staff: StaffMember, mobileCode: "O" | "M", productId: string, cashAmount: number, chatId: string | number
): Promise<Screen | null> {
  const supabase = db();
  if (!supabase || (mobileCode !== "O" && mobileCode !== "M") || !productId || cashAmount <= 0) {
    return saleMessage("Action invalide.");
  }
  if (!staff.store) return saleRefusal({ reason: "no_store" });
  const [product] = await stockRows(staff.store, { productId, limit: 1, ascending: false });
  if (!product || product.stock < 1) return saleRefusal({ reason: product ? "out_of_stock" : "not_found" });

  const remaining = product.price - cashAmount;
  if (remaining <= 0) return saleMessage("Montant restant invalide.");
  const mobileChannel = mobileCode === "O" ? "om" : "momo";
  const split: PaymentSplitItem[] = [
    { channel: "cash", amount: cashAmount },
    { channel: mobileChannel, amount: remaining }
  ];

  const { data, error } = await supabase.rpc("telegram_staff_sale_draft_open", {
    p_telegram_user_id: staff.telegram_user_id,
    p_product_id: productId,
    p_payment_method: "MIXED",
    p_payment_split: split
  });
  if (error || !data) {
    console.error("telegram-bot-entry: mixed sale draft open failed", { code: error?.code });
    return saleMessage("Vente non démarrée, réessayez.");
  }
  const result = data as { changed: boolean; reason?: string; draft_id?: string; product_name?: string; price?: number };
  if (!result.changed || !result.draft_id) return saleRefusal(result);

  await telegram("sendMessage", {
    chat_id: chatId,
    text: salePrompt(result.draft_id, result.product_name ?? product.name, Number(result.price ?? product.price), "MIXED", split),
    reply_markup: { force_reply: true, input_field_placeholder: "Paul 699123456" }
  });
  return null;
}

function getTrocDeps(): TelegramSaleTrocDeps {
  return {
    db,
    telegram,
    stockRows,
    money,
    scopeSuffix,
    saleRefusal,
    saleMessage
  };
}

/** Opens the draft and asks for the customer; returns a Screen only on refusal. */
async function actionSaleOpen(staff: StaffMember, code: string, productId: string, chatId: string | number): Promise<Screen | null> {
  const supabase = db();
  if (!supabase || !isPayCode(code) || !productId) return saleMessage("Action invalide.");
  const { data, error } = await supabase.rpc("telegram_staff_sale_draft_open", {
    p_telegram_user_id: staff.telegram_user_id, p_product_id: productId, p_payment_method: PAY_CODES[code]
  });
  if (error || !data) {
    console.error("telegram-bot-entry: sale draft open failed", { code: error?.code });
    return saleMessage("Vente non démarrée, réessayez.");
  }
  const result = data as { changed: boolean; reason?: string; draft_id?: string; product_name?: string; price?: number };
  if (!result.changed || !result.draft_id) return saleRefusal(result);
  await telegram("sendMessage", {
    chat_id: chatId,
    text: salePrompt(result.draft_id, result.product_name ?? "", Number(result.price ?? 0), PAY_CODES[code]),
    reply_markup: { force_reply: true, input_field_placeholder: "Paul 699123456" }
  });
  return null;
}

async function actionSaleCustomer(staff: StaffMember, draftId: string, rawText: string): Promise<Screen> {
  const supabase = db();
  const customer = parseCustomerReply(rawText);
  if (!customer) {
    return {
      text: "Format non reconnu. Exemple : <b>Paul 699123456</b> (prénom puis numéro WhatsApp à 9 chiffres).",
      reply_markup: { inline_keyboard: [[{ text: "❌ Annuler la vente", callback_data: saleCancelCb(draftId) }]] }
    };
  }
  if (!supabase || !UUID_RE.test(draftId)) return saleMessage("Action invalide.");
  const { data, error } = await supabase.rpc("telegram_staff_sale_draft_set_customer", {
    p_telegram_user_id: staff.telegram_user_id, p_draft_id: draftId,
    p_customer_name: customer.name, p_customer_phone: customer.phone
  });
  if (error || !data) {
    console.error("telegram-bot-entry: sale customer failed", { code: error?.code });
    return saleMessage("Client non enregistré, réessayez.");
  }
  const result = data as {
    changed: boolean; reason?: string; order_id?: string; lines?: SaleLine[]; payment_method?: string;
    discount_amount?: number; customer_name?: string; customer_phone?: string; payment_split?: PaymentSplitItem[];
    trade_in_request_id?: string;
  };
  if (!result.changed) return saleRefusal(result);
  return {
    text: saleRecap({
      lines: (result.lines ?? []).map(l => ({ ...l, unit_price: Number(l.unit_price), quantity: Number(l.quantity) })),
      payment_method: result.payment_method ?? "", discount_amount: Number(result.discount_amount ?? 0),
      customer_name: result.customer_name ?? customer.name, customer_phone: result.customer_phone ?? customer.phone,
      payment_split: result.payment_split, trade_in_ref: result.trade_in_request_id
    }),
    reply_markup: {
      inline_keyboard: [
        [{ text: "✅ Valider l'encaissement", callback_data: saleConfirmCb(draftId) }],
        [{ text: "❌ Annuler", callback_data: saleCancelCb(draftId) }]
      ]
    }
  };
}

async function actionSaleComplete(staff: StaffMember, draftId: string): Promise<Screen> {
  const supabase = db();
  if (!supabase || !UUID_RE.test(draftId)) return saleMessage("Action invalide.");

  let draftRow: { lines: SaleLine[]; discount_amount: number; customer_phone: string | null; payment_split?: PaymentSplitItem[] | null; trade_in_request_id?: string | null } | null = null;
  try {
    const { data: dRow } = await supabase
      .from("telegram_sale_drafts")
      .select("lines, discount_amount, customer_phone, payment_split, trade_in_request_id")
      .eq("id", draftId)
      .maybeSingle();
    if (dRow) {
      draftRow = {
        lines: (dRow.lines as SaleLine[]) ?? [],
        discount_amount: Number(dRow.discount_amount ?? 0),
        customer_phone: dRow.customer_phone ?? null,
        payment_split: (dRow.payment_split as PaymentSplitItem[]) ?? null,
        trade_in_request_id: dRow.trade_in_request_id ?? null
      };
    }
  } catch (err) {
    console.warn("telegram-bot-entry: failed to load draft details for receipt", err);
  }

  const { data, error } = await supabase.rpc("telegram_staff_complete_sale", {
    p_telegram_user_id: staff.telegram_user_id, p_draft_id: draftId
  });
  if (error || !data) {
    console.error("telegram-bot-entry: sale complete failed", { code: error?.code });
    return saleMessage("Encaissement non confirmé. Vérifiez « 📊 Ventes du Jour » avant de réessayer.");
  }
  const result = data as { changed: boolean; reason?: string; error?: string; order_id?: string; total?: number; customer_name?: string; payment_method?: string };
  if (!result.changed) return saleRefusal(result);

  const receiptBtn = draftRow?.customer_phone
    ? buildSaleReceiptButton(draftRow.customer_phone, {
        order_id: result.order_id ?? "",
        lines: draftRow.lines ?? [],
        total: Number(result.total ?? 0),
        discount_amount: draftRow.discount_amount,
        payment_method: result.payment_method ?? "",
        payment_split: draftRow.payment_split,
        trade_in_ref: draftRow.trade_in_request_id ?? undefined,
        store_name: staff.store?.name ?? "Xeption",
        customer_name: result.customer_name ?? undefined,
        customer_phone: draftRow.customer_phone,
        created_at: new Date()
      })
    : null;

  const keyboard: InlineButton[][] = [];
  if (receiptBtn) {
    keyboard.push([receiptBtn]);
  }
  keyboard.push(saleHome);

  return {
    text:
      `✅ <b>Vente enregistrée</b>\n\n` +
      `Commande : <b>${escapeHtml(result.order_id ?? "")}</b>\n` +
      `Total : <b>${money(result.total)}</b> — ${escapeHtml(payLabel(result.payment_method ?? "", draftRow?.payment_split))}\n` +
      `Client : ${escapeHtml(result.customer_name ?? "")}\n\n` +
      `Stock de la boutique mis à jour, équipe prévenue.`,
    reply_markup: { inline_keyboard: keyboard }
  };
}

async function actionSaleCancel(staff: StaffMember, draftId: string): Promise<Screen> {
  const supabase = db();
  if (!supabase || !UUID_RE.test(draftId)) return saleMessage("Action invalide.");
  const { data, error } = await supabase.rpc("telegram_staff_sale_draft_cancel", {
    p_telegram_user_id: staff.telegram_user_id, p_draft_id: draftId
  });
  if (error || !data) return saleMessage("Annulation non confirmée, réessayez.");
  const result = data as { changed: boolean; reason?: string; order_id?: string };
  if (!result.changed && result.reason !== "cancelled") return saleRefusal(result);
  return saleMessage("🗑 Vente annulée. Aucun encaissement enregistré.");
}

async function screenStockLow(staff: StaffMember, storeCode?: string): Promise<Screen> {
  const store = await scopedStore(staff, storeCode);
  const products = await stockRows(store, { max: 2, limit: 8, ascending: true });

  let text = `⚠️ <b>Alertes Stocks Faibles & Ruptures</b> — ${escapeHtml(scopeLabel(store))}\n\n`;
  if (products.length === 0) {
    text += `✅ Tous les stocks sont au-dessus du seuil critique d'alerte.`;
  } else {
    for (const p of products) {
      const badge = p.stock === 0 ? "🚨 RUPTURE" : `⚠️ ${p.stock} restant(s)`;
      text += `• <b>${escapeHtml(p.name)}</b>\n  └ ${badge} — ${money(p.price)}\n`;
    }
  }

  return {
    text,
    reply_markup: {
      inline_keyboard: [[
        { text: "⬅️ Précédent (Stocks)", callback_data: "nav:stocks" + scopeSuffix(store) },
        { text: "🏠 Accueil", callback_data: "nav:main" }
      ]]
    }
  };
}

const TROC_OPEN_STATUSES = ["pending", "accepted", "contacted", "appointment"];
const TROC_REFUSAL_REASONS = [
  "Appareil non conforme au diagnostic",
  "Estimation refusée par le client",
  "Client injoignable",
  "Appareil non éligible au troc"
];

async function screenTrocList(staff: StaffMember): Promise<Screen> {
  if (staff.rank < RANK_RESPONSABLE) return deniedScreen();
  const supabase = db();
  const { data } = await supabase
    ?.from("trade_in_requests")
    .select("id, device_brand, device_model, trade_in_value_cash, trade_in_value, status")
    .in("status", TROC_OPEN_STATUSES)
    .order("created_at", { ascending: false })
    .limit(6) ?? { data: [] };

  const trocs = (data ?? []) as {
    id: string;
    device_brand: string | null;
    device_model: string | null;
    trade_in_value_cash: number | null;
    trade_in_value: number | null;
    status: string;
  }[];

  const buttons: InlineButton[][] = [];
  for (const t of trocs) {
    if (!cbFits(`nav:t_act:ref:${t.id}:0`)) continue;
    const model = `${t.device_brand || ""} ${t.device_model || ""}`.trim() || "Appareil";
    const val = money(t.trade_in_value_cash || t.trade_in_value);
    buttons.push([{ text: `TRC · ${model} (${val})`, callback_data: `nav:t_v:${t.id}` }]);
  }
  buttons.push(homeRow);

  return {
    text:
      `🔄 <b>Dossiers Smart Troc en attente</b>\n\n` +
      (buttons.length === 1
        ? "✅ Aucun dossier troc en attente pour le moment."
        : "Sélectionnez un dossier pour l'examiner :"),
    reply_markup: { inline_keyboard: buttons }
  };
}

async function screenTrocDetail(staff: StaffMember, trocId: string): Promise<Screen> {
  if (staff.rank < RANK_RESPONSABLE) return deniedScreen();
  const supabase = db();
  const { data } = await supabase
    ?.from("trade_in_requests")
    .select("id, customer_name, customer_phone, device_brand, device_model, device_storage, screen_condition, battery_health, trade_in_value_cash, trade_in_value, status")
    .eq("id", trocId)
    .maybeSingle() ?? { data: null };

  if (!data) {
    return {
      text: "❌ Dossier troc introuvable.",
      reply_markup: { inline_keyboard: [[{ text: "⬅️ Retour Liste", callback_data: "nav:troc" }]] }
    };
  }

  const model = `${data.device_brand || ""} ${data.device_model || ""} ${data.device_storage || ""}`.trim();
  const cond = [
    data.screen_condition ? "Écran " + data.screen_condition : null,
    data.battery_health ? "Batterie " + data.battery_health + "%" : null
  ].filter(Boolean).join(" · ") || "Non renseigné";

  const actions: InlineButton[][] = [];
  if (TROC_OPEN_STATUSES.includes(data.status)) {
    const row: InlineButton[] = [
      { text: "✅ Valider l'offre", callback_data: `nav:t_act:val:${data.id}` },
      { text: "❌ Refuser", callback_data: `nav:t_ref:${data.id}` }
    ];
    actions.push(row);
    if (data.status === "accepted") {
      actions.push([{ text: "📞 Marquer contacté", callback_data: `nav:t_act:ctc:${data.id}` }]);
    }
  }
  actions.push([
    { text: "⬅️ Précédent (Liste Trocs)", callback_data: "nav:troc" },
    { text: "🏠 Accueil", callback_data: "nav:main" }
  ]);

  return {
    text:
      `🔄 <b>Dossier Smart Troc #${escapeHtml(String(data.id).slice(0, 8))}</b>\n\n` +
      `• Client : <b>${escapeHtml(data.customer_name || "Client")}</b> (${escapeHtml(data.customer_phone || "—")})\n` +
      `• Appareil : <b>${escapeHtml(model)}</b>\n` +
      `• Diagnostic : ${escapeHtml(cond)}\n` +
      `• Estimation Cash : <b>${money(data.trade_in_value_cash)}</b>\n` +
      `• Bon d'achat boutique : <b>${money(data.trade_in_value)}</b>\n` +
      `• Statut : <i>${escapeHtml(data.status)}</i>`,
    reply_markup: { inline_keyboard: actions }
  };
}

function screenTrocRefuse(staff: StaffMember, trocId: string): Screen {
  if (staff.rank < RANK_RESPONSABLE) return deniedScreen();
  return {
    text: "❌ <b>Refuser le dossier</b>\n\nChoisissez le motif (il est enregistré dans l'ERP) :",
    reply_markup: {
      inline_keyboard: [
        ...TROC_REFUSAL_REASONS.map((reason, i) => [{ text: reason, callback_data: `nav:t_act:ref:${trocId}:${i}` }]),
        [{ text: "⬅️ Annuler", callback_data: `nav:t_v:${trocId}` }]
      ]
    }
  };
}

const TROC_ACTIONS: Record<string, string> = { val: "validated", ref: "refused", ctc: "contacted" };
const TROC_DONE: Record<string, string> = {
  validated: "✅ <b>Dossier troc validé.</b>",
  refused: "❌ <b>Dossier troc refusé.</b>",
  contacted: "📞 <b>Dossier marqué « client contacté ».</b>"
};

/** All checks (role, state machine, reason, audit) live in telegram_staff_troc_action. */
async function actionTroc(staff: StaffMember, action: string, trocId: string, reasonIndex?: string): Promise<Screen> {
  if (staff.rank < RANK_RESPONSABLE) return deniedScreen();
  const back: InlineButton[][] = [[
    { text: "⬅️ Retour aux Trocs", callback_data: "nav:troc" },
    { text: "🏠 Menu Principal", callback_data: "nav:main" }
  ]];
  const target = TROC_ACTIONS[action];
  const reason = action === "ref" ? TROC_REFUSAL_REASONS[Number(reasonIndex)] : undefined;
  const supabase = db();
  if (!target || !trocId || (action === "ref" && !reason) || !supabase) {
    return { text: "Action invalide.", reply_markup: { inline_keyboard: back } };
  }

  const { data, error } = await supabase.rpc("telegram_staff_troc_action", {
    p_request_id: trocId, p_action: target, p_reason: reason ?? null,
    p_telegram_user_id: staff.telegram_user_id
  });
  if (error) {
    const text = error.code === "42501"
      ? "🔒 Action réservée aux responsables et à la direction."
      : "⚠️ Action impossible : le dossier a changé d'état entre-temps. Rouvrez-le pour voir son statut.";
    return { text, reply_markup: { inline_keyboard: back } };
  }
  const result = data as { changed: boolean; status?: string; reason?: string };
  if (result.reason === "not_found") {
    return { text: "❌ Dossier troc introuvable.", reply_markup: { inline_keyboard: back } };
  }
  return {
    text:
      (TROC_DONE[result.status ?? target] ?? "Opération enregistrée.") +
      (result.changed ? "" : "\n\n<i>Déjà dans cet état : aucune modification.</i>") +
      (reason ? `\nMotif : ${escapeHtml(reason)}` : "") +
      `\n\nOpération par <b>${escapeHtml(staff.name)}</b>.`,
    reply_markup: { inline_keyboard: back }
  };
}


// ── Rapport de Caisse & Clôture Journalière Staff (délégué à _shared/telegramCashScreens) ──

function cashDeps() {
  return {
    supabase: db(),
    listStores,
    sendTelegram: async (chatId: string | number, payload: { text: string; parse_mode?: string; reply_markup?: unknown }) => {
      await telegram("sendMessage", { chat_id: chatId, ...payload });
    },
    staffChatId: Deno.env.get("TELEGRAM_CHAT_ID"),
    siteUrl: Deno.env.get("SITE_URL"),
    homeRow,
    getEnv: Deno.env.get
  };
}

const screenCashReportChooseStore = (staff: StaffMember) => screenCashReportChooseStoreExt(staff, cashDeps());
const screenCashReportHub = (staff: StaffMember, storeCodeOrId?: string) => screenCashReportHubExt(staff, storeCodeOrId, cashDeps());
const screenCashReportExpenses = (staff: StaffMember, storeId: string) => screenCashReportExpensesExt(staff, storeId, cashDeps());
const screenCashReportPreview = (staff: StaffMember, storeId: string) => screenCashReportPreviewExt(staff, storeId, cashDeps());
const actionCashReportSubmit = (staff: StaffMember, storeId: string) => actionCashReportSubmitExt(staff, storeId, cashDeps());


function debtDeps(): TelegramDebtDeps {
  return {
    supabase: db(),
    homeRow,
    renderHub: (staff: StaffMember, storeCodeOrId?: string) => screenCashReportHub(staff, storeCodeOrId)
  };
}

const screenCashReportDebts = (staff: StaffMember, storeId: string) => screenCashReportDebtsExt(staff, storeId, debtDeps());

function lockPayDeps(): LockPayDeps {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  return {
    supabase: db(),
    // L'Edge Function generate_unlock_code (seule détentrice de la clé AES) est appelée en HTTP.
    functionsBaseUrl: supabaseUrl ? `${supabaseUrl}/functions/v1` : "",
    operatorSecret: Deno.env.get("LOCK_PAY_OPERATOR_SECRET") ?? "",
    homeRow,
    cbFits,
    escapeHtml,
    // Modèle B par défaut : le bouton « Enrôler (appairage) » (modèle A push) n'apparaît que si activé.
    showPairPush: (Deno.env.get("LOCK_PAY_ENABLE_PAIR_PUSH") ?? "").trim() === "1"
  };
}

/** URL de l'APK Lock-Pay : env `LOCK_PAY_APK_URL` (ex. bascule vers l'APK release signé) sinon défaut. */
function lockPayApkUrl(): string {
  return (Deno.env.get("LOCK_PAY_APK_URL") ?? "").trim() || LOCK_PAY_APK_URL_DEFAULT;
}

const screenLockPayDevices = (staff: StaffMember) => screenLockPayDevicesExt(staff, lockPayDeps());
const screenLockPayDevice = (staff: StaffMember, deviceId: string) => screenLockPayDeviceExt(staff, deviceId, lockPayDeps());
const screenLockPayUnlockMode = (staff: StaffMember, deviceId: string, mode: string) =>
  screenLockPayUnlockModeExt(staff, deviceId, mode, lockPayDeps());
const actionGenerateUnlockCode = (staff: StaffMember, deviceId: string, durationDays: number) =>
  actionGenerateUnlockCodeExt(staff, deviceId, durationDays, lockPayDeps());
const actionNotifyDeviceUnlock = (staff: StaffMember, deviceId: string, durationDays: number) =>
  actionNotifyDeviceUnlockExt(staff, deviceId, durationDays, lockPayDeps());
const screenLockPayBlockConfirm = (staff: StaffMember, deviceId: string) =>
  screenLockPayBlockConfirmExt(staff, deviceId, lockPayDeps());
const actionLockPayBlock = (staff: StaffMember, deviceId: string) =>
  actionLockPayBlockExt(staff, deviceId, lockPayDeps());
const screenLockPayMarkPaidConfirm = (staff: StaffMember, installmentId: string) =>
  screenLockPayMarkPaidConfirmExt(staff, installmentId, lockPayDeps());
const actionLockPayMarkPaid = (staff: StaffMember, installmentId: string) =>
  actionLockPayMarkPaidExt(staff, installmentId, lockPayDeps());
const handleLockPayAmountReply = (staff: StaffMember, installmentId: string, rawText: string) =>
  handleLockPayAmountReplyExt(staff, installmentId, rawText, lockPayDeps());

// Enrôlement guidé (Option A : QR affiché in-chat). L'Edge Function enroll_device détient la clé AES
// et génère/chiffre le device_secret ; le bot ne fait que piloter la saisie et poster le QR.
function enrollDeps(): EnrollDeps {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  return {
    supabase: db(),
    functionsBaseUrl: supabaseUrl ? `${supabaseUrl}/functions/v1` : "",
    operatorSecret: Deno.env.get("LOCK_PAY_OPERATOR_SECRET") ?? "",
    homeRow,
    cbFits,
    escapeHtml
  };
}

const screenEnrollStart = (staff: StaffMember) => screenEnrollStartExt(staff, enrollDeps());
const screenEnrollStartPush = (staff: StaffMember) => screenEnrollStartPushExt(staff, enrollDeps());
const screenEnrollResume = (staff: StaffMember) => screenEnrollResumeExt(staff, enrollDeps());
const handleEnrollReply = (staff: StaffMember, step: EnrollStep, text: string) =>
  handleEnrollReplyExt(staff, step, text, enrollDeps());
const screenEnrollConfirm = (staff: StaffMember, countRaw: string) =>
  screenEnrollConfirmExt(staff, countRaw, enrollDeps());
const screenCustomSchedulePrompt = (staff: StaffMember) =>
  screenCustomSchedulePromptExt(staff, enrollDeps());
const actionEnrollConfirm = (staff: StaffMember) => actionEnrollConfirmExt(staff, enrollDeps());
const screenEnrollAttach = (staff: StaffMember, deviceId: string) =>
  screenEnrollAttachExt(staff, deviceId, enrollDeps());
const actionEnrollReject = (staff: StaffMember, deviceId: string) =>
  actionEnrollRejectExt(staff, deviceId, enrollDeps());

async function handleCashReportReply(staff: StaffMember, tag: CrTag, text: string): Promise<Screen> {
  const supabase = db();
  if (!supabase) return { text: "Service indisponible.", reply_markup: { inline_keyboard: [homeRow] } };

  // Clear active pending prompt on the draft except during multi-step debt wizard
  if (tag.action !== "DEBT_STEP1" && tag.action !== "DEBT_STEP2") {
    await supabase.from("store_cash_drafts")
      .update({ pending_action: null, pending_target_id: null, updated_at: new Date().toISOString() })
      .eq("telegram_user_id", staff.telegram_user_id);
  }

  // Traite les actions spécifiques à la caisse (OPEN, OPS, IN, OUT_PRESET, OUT, OBS)
  const cashScreen = await handleCashReportActionReply(staff, tag, text, cashDeps());
  if (cashScreen) return cashScreen;

  // Traite les actions spécifiques aux dettes (ADDDEBT, DEBT_STEP1, DEBT_STEP2, DEBT_STEP3, PAYDEBT)
  const debtScreen = await handleDebtReply(staff, tag, text, debtDeps());
  if (debtScreen) return debtScreen;

  return screenMain(staff);
}

/** Midnight in Douala (UTC+1, no DST). */
function todayStartDouala(): string {
  return new Date(Date.now() + 3600_000).toISOString().slice(0, 10) + "T00:00:00+01:00";
}

async function screenSalesToday(staff: StaffMember, storeCode?: string): Promise<Screen> {
  if (staff.rank < RANK_RESPONSABLE) return deniedScreen();
  const store = await scopedStore(staff, storeCode);
  if (staff.rank < RANK_DIRECTION && !store) return deniedScreen();
  const supabase = db();
  // Columns of orders are total and date; cancelled and returned orders are not sales.
  let query = supabase?.from("orders").select("id, total").gte("date", todayStartDouala())
    .not("status", "in", "(cancelled,returned)");
  if (store) query = query?.eq("store_id", store.id);
  const { data } = await query ?? { data: [] };

  const orders = (data ?? []) as { id: string; total: number | null }[];
  const total = orders.reduce((sum, o) => sum + (Number(o.total) || 0), 0);

  return {
    text:
      `📊 <b>Bilan des Ventes du Jour</b>\n` +
      `Point de vente : <b>${escapeHtml(scopeLabel(store))}</b>\n\n` +
      `• Commandes enregistrées : <b>${orders.length}</b>\n` +
      `• Total estimé : <b>${money(total)}</b>\n\n` +
      `<i>Pour les détails complets par vendeur et les clôtures de caisse, ouvrez la console Xeption App.</i>`,
    reply_markup: {
      inline_keyboard: [
        [{ text: "📲 Ouvrir Xeption App", web_app: { url: miniApp } }],
        homeRow
      ]
    }
  };
}


const TRANSFER_COOLDOWN_MS = 10 * 60 * 1000;

/** Alerts linked responsables / direction; one request per product and sender every 10 min. */
async function screenTransferConfirm(staff: StaffMember, productId: string, backCat: string, storeCode?: string): Promise<Screen> {
  const store = await scopedStore(staff, storeCode);
  const nav: InlineButton[][] = [[
    { text: "⬅️ Précédent", callback_data: `nav:p:${productId}:${backCat}${scopeSuffix(store)}` },
    { text: "🏠 Accueil", callback_data: "nav:main" }
  ]];
  const supabase = db();
  const [product] = await stockRows(null, { productId, limit: 1, ascending: false });
  if (!staff.store || !supabase || !product) {
    return { text: "❌ Transfert indisponible pour ce produit.", reply_markup: { inline_keyboard: nav } };
  }

  const { data: recent } = await supabase.from("telegram_staff_action_audit").select("id")
    .eq("telegram_user_id", staff.telegram_user_id).eq("action", "transfer.request")
    .eq("resource_id", product.id)
    .gte("created_at", new Date(Date.now() - TRANSFER_COOLDOWN_MS).toISOString()).limit(1);
  if (recent?.length) {
    return {
      text: "🚚 Demande déjà envoyée pour ce produit il y a moins de 10 minutes.",
      reply_markup: { inline_keyboard: nav }
    };
  }

  const { error } = await supabase.from("telegram_staff_action_audit").insert({
    telegram_user_id: staff.telegram_user_id, auth_user_id: staff.auth_user_id,
    action: "transfer.request", resource_id: product.id
  });
  if (error) {
    return { text: "⚠️ Demande non enregistrée, réessayez.", reply_markup: { inline_keyboard: nav } };
  }

  const alert = `🚚 <b>Demande de transfert</b>\n\n` +
    `<b>${escapeHtml(product.name)}</b>\n` +
    `Pour : <b>${escapeHtml(staff.store.name)}</b>\n` +
    `Demandé par : <b>${escapeHtml(staff.name)}</b>`;
  let sent = 0;
  for (const id of await managerTelegramIds(staff.telegram_user_id)) {
    await telegram("sendMessage", { chat_id: id, parse_mode: "HTML", text: alert })
      .then(() => { sent++; })
      .catch(() => console.error("telegram-bot-entry: transfer alert failed"));
  }

  return {
    text: sent > 0
      ? `🚚 <b>Demande de transfert envoyée</b> à ${sent} responsable(s).\n\n<b>${escapeHtml(product.name)}</b> → ${escapeHtml(staff.store.name)}`
      : "⚠️ Demande enregistrée, mais aucun responsable n'a encore associé son Telegram. Prévenez-les directement.",
    reply_markup: { inline_keyboard: nav }
  };
}

// ── Envoi & Remplacement d'écran ─────────────────────────────────────────────

async function renderScreen(chatId: number | string, messageId: number | undefined, screen: Screen): Promise<void> {
  if (messageId) {
    try {
      await telegram("editMessageText", {
        chat_id: chatId,
        message_id: messageId,
        text: screen.text,
        parse_mode: "HTML",
        reply_markup: screen.reply_markup
      });
      return;
    } catch {
      // Si l'édition échoue (ex: message identique ou trop ancien), on envoie un nouveau message
    }
  }

  await telegram("sendMessage", {
    chat_id: chatId,
    text: screen.text,
    parse_mode: "HTML",
    reply_markup: screen.reply_markup
  });
}

// ── Acquittement d'une notification staff (bouton « Vu ») ─────────────────────

async function ackStaffNotificationFromTelegram(notificationId: string, telegramUserId: string) {
  const supabase = db();
  if (!supabase) return { acknowledged: false, errorCode: "no_db" };
  const { data, error } = await supabase.rpc("ack_staff_notification_from_telegram", {
    p_notification_id: notificationId,
    p_telegram_user_id: telegramUserId
  });
  if (error && error.code !== "42501") console.error("telegram-bot-entry: notification ack failed", { code: error.code });
  return { acknowledged: data === true, errorCode: error?.code ?? null };
}

// ── Actions sur une commande depuis l'alerte du groupe (Livrée / Injoignable / Annuler) ──

async function telegramOrderAction(orderId: string, action: OrderRpcAction, telegramUserId: string, reason?: string) {
  const supabase = db();
  if (!supabase) throw new Error("no_db");
  const { data, error } = await supabase.rpc("telegram_staff_order_action", {
    p_order_id: orderId,
    p_action: action,
    p_telegram_user_id: telegramUserId,
    p_reason: reason ?? null
  });
  if (error && error.code !== "42501" && error.code !== "P0001") {
    console.error("telegram-bot-entry: order action failed", { code: error.code, action });
  }
  return { data: (data ?? null) as Record<string, unknown> | null, errorCode: error?.code ?? null, errorMessage: error?.message ?? null };
}

async function telegramOrderState(orderId: string) {
  const supabase = db();
  if (!supabase) throw new Error("no_db");
  const { data, error } = await supabase
    .from("orders").select("status,payment_status,delivery_mode").eq("id", orderId).maybeSingle();
  if (error) throw new Error("order_state_failed");
  if (!data) return null;
  return {
    status: String(data.status ?? ""),
    paymentStatus: (data.payment_status as string | null) ?? null,
    deliveryMode: (data.delivery_mode as string | null) ?? null
  };
}

// ── Routeur des Boutiques & Callbacks ─────────────────────────────────────────

async function handleCallbackQuery(cb: Obj): Promise<void> {
  const cbId = String(cb.id ?? "");
  const data = String(cb.data ?? "");
  const from = cb.from as Obj | undefined;
  const fromId = String(from?.id ?? "");
  const msg = cb.message as Obj | undefined;
  const chat = msg?.chat as Obj | undefined;
  const rawChatId = chat?.id;
  const isGroup = chat?.type === "group" || chat?.type === "supergroup";
  if (!isGroup && chat?.type !== "private") return;
  if (typeof rawChatId !== "number" && typeof rawChatId !== "string") return;

  const staff = await getStaff(fromId);

  // Bouton cliqué depuis le groupe Telegram Staff : router vers la discussion privée de l'utilisateur
  if (isGroup) {
    // « ✅ Vu » d'un bilan journalier : la RPC vérifie elle-même le rang (responsable+).
    if (await handleDigestAckCallback(cb, { ack: ackStaffNotificationFromTelegram, telegram })) return;
    // Boutons d'une alerte de commande : la RPC revérifie le lien staff et le rôle.
    if (await handleOrderActionCallback(cb, {
      actor: staff ? { rank: staff.rank, name: staff.name } : null,
      act: telegramOrderAction,
      orderState: telegramOrderState,
      telegram
    })) return;

    if (!staff || staff.rank < RANK_DIRECTION) {
      await telegram("answerCallbackQuery", {
        callback_query_id: cbId,
        text: "🔒 Seule la Direction (Jennifer / Jordan) peut examiner et valider ce produit.",
        show_alert: true
      }).catch(() => {});
      return;
    }

    const parts = data.split(":");
    const action = parts[1];

    if (action === "pcr_v") {
      await telegram("answerCallbackQuery", {
        callback_query_id: cbId,
        text: "👁️ Fiche produit ouverte dans votre discussion privée avec le bot !",
        show_alert: true
      }).catch(() => {});
      const reviewScreen = await screenReviewPendingProduct(staff, parts[2] ?? "");
      await renderScreen(fromId, undefined, reviewScreen);
      return;
    } else if (action === "pcr_list") {
      await telegram("answerCallbackQuery", {
        callback_query_id: cbId,
        text: "📝 Liste ouverte dans votre discussion privée avec le bot !",
        show_alert: true
      }).catch(() => {});
      const listScreen = await screenPendingProductsList(staff);
      await renderScreen(fromId, undefined, listScreen);
      return;
    }

    await telegram("answerCallbackQuery", {
      callback_query_id: cbId,
      text: "ℹ️ Action à effectuer dans votre discussion privée avec le bot.",
      show_alert: true
    }).catch(() => {});
    return;
  }

  const chatId: string | number = rawChatId;
  const messageId = typeof msg?.message_id === "number" ? msg.message_id : undefined;

  // Accuser réception immédiatement pour stopper le spinner Telegram
  await telegram("answerCallbackQuery", { callback_query_id: cbId }).catch(() => {});

  if (!staff) {
    await telegram("sendMessage", { chat_id: chatId, text: linkHint, reply_markup: shareKeyboard });
    return;
  }

  const parts = data.split(":");
  const action = parts[1];

  // Free-text search has no context: remember where direction is browsing.
  if (action === "store" || action === "stocks" || action === "sell") await rememberScope(staff, parts[2] || null);
  else if (action === "main") await rememberScope(staff, null);

  let screen: Screen;
  if (action === "store") {
    screen = await screenStore(staff, parts[2] ?? "");
  } else if (action === "stocks") {
    screen = await screenStocksCategories(staff, parts[2]);
  } else if (action === "sell") {
    screen = await screenSaleStart(staff, parts[2]);
    // Menu entry (not a "back"): open the search prompt right away so typing the name stays in sale mode.
    if (parts[3] !== SALE_BACK_FLAG) {
      await renderScreen(chatId, messageId, screen);
      await actionSaleSearchPrompt(staff, parts[2] || staff.store?.code || "", chatId);
      return;
    }
  } else if (action === "sellq") {
    await actionSaleSearchPrompt(staff, parts[2] ?? "", chatId);
    return;
  } else if (action === "cat") {
    screen = await screenCategory(staff, parts[2] || "apple", parts[3]);
  } else if (action === "p") {
    screen = await screenProductDetail(staff, parts[2] ?? "", parts[3] || "apple", parts[4]);
  } else if (action === "stock_low") {
    screen = await screenStockLow(staff, parts[2]);
  } else if (action === "trans") {
    screen = await screenTransferConfirm(staff, parts[2] ?? "", parts[3] || "apple", parts[4]);
  } else if (action === "sv") {
    screen = await screenSalePayment(staff, parts[2] ?? "", parts[3] || "apple");
  } else if (action === "smx") {
    const refusal = await actionSaleMixedPrompt(staff, parts[2] ?? "", chatId);
    if (!refusal) return;
    screen = refusal;
  } else if (action === "spx") {
    const choice = parseSaleMixedChoiceCb(query.data ?? "");
    if (!choice) return;
    const refusal = await actionSaleMixedOpen(staff, choice.mobileCode, choice.productId, choice.cashAmount, chatId);
    if (!refusal) return;
    screen = refusal;
  } else if (action === "str") {
    const refusal = await actionSaleTrocPrompt(staff, parts[2] ?? "", chatId, getTrocDeps());
    if (!refusal) return;
    screen = refusal;
  } else if (action === "stc" || action === "stcx") {
    const choice = parseSaleTrocChoiceCb(query.data ?? "");
    if (!choice) return;
    const refusal = await actionSaleTrocOpen(staff, choice.payCode, choice.productId, choice.tradeInId, chatId, getTrocDeps());
    if (!refusal) return;
    screen = refusal;
  } else if (action === "stpx") {
    const choice = parseSaleTrocMixedChoiceCb(query.data ?? "");
    if (!choice) return;
    const refusal = await actionSaleTrocMixedOpen(staff, choice.mobileCode, choice.productId, choice.tradeInId, choice.cashAmount, chatId, getTrocDeps());
    if (!refusal) return;
    screen = refusal;
  } else if (action === "sp") {
    const refusal = await actionSaleOpen(staff, parts[2] ?? "", parts[3] ?? "", chatId);
    if (!refusal) return;
    screen = refusal;
  } else if (action === "sc") {
    screen = await actionSaleComplete(staff, parts[2] ?? "");
  } else if (action === "sx") {
    screen = await actionSaleCancel(staff, parts[2] ?? "");
  } else if (action === "sr" || action === "sk") {
    const refusal = await actionStockPrompt(staff, action === "sr" ? "R" : "C", parts[2] ?? "", parts[3] ?? "", chatId);
    if (!refusal) return;
    screen = refusal;
  } else if (action === "sps") {
    screen = await screenProductSplit(staff, parts[2] ?? "", parts[3] || "apple");
  } else if (action === "spp") {
    screen = await actionSplitPreset(staff, parts[2] as any, parts[3] ?? "", parts[4] || "apple");
  } else if (action === "spm") {
    await actionSplitManualPrompt(staff, parts[2] ?? "", parts[3] || "apple", chatId);
    return;
  } else if (action === "sbm") {
    screen = await screenBulkMenu(staff);
  } else if (action === "sbc_list") {
    screen = await screenBulkCategories(staff);
  } else if (action === "sbb_list") {
    screen = await screenBulkBrands(staff);
  } else if (action === "sbp") {
    screen = await screenBulkPreview(staff, parts[2] as any, parts[3] ?? "", parts[4] as any);
  } else if (action === "sbe") {
    screen = await actionBulkExecute(staff, parts[2] as any, parts[3] ?? "", parts[4] as any);
  } else if (action === "pcs") {
    screen = await handleProdCreateStart(staff, parts[2]);
  } else if (action === "pcst") {
    screen = await handleProdCreateStore(staff, parts[2] ?? "");
  } else if (action === "pcdu") {
    screen = await handleProdCreateDupAnswer(staff, parts.slice(2).join(":"));
  } else if (action === "pcc") {
    screen = await handleProdCreateCat(staff, parts[2] ?? "");
  } else if (action === "pcb") {
    screen = await handleProdCreateBrand(staff, parts[2] ?? "");
  } else if (action === "pcb_all") {
    const draft = await getProductDraft(staff.telegram_user_id);
    screen = await handleProdCreateCat(staff, draft?.category ?? "phones", true);
  } else if (action === "pcso") {
    screen = await handleProdCreateStorage(staff, parts[2] ?? "");
  } else if (action === "pcrm") {
    screen = await handleProdCreateRam(staff, parts[2] ?? "");
  } else if (action === "pccn") {
    screen = await handleProdCreateCond(staff, parts[2] as "refurbished" | "new");
  } else if (action === "pc_skip_ph" || action === "pc_commit") {
    screen = await handleProdCreateCommit(staff, chatId);
  } else if (action === "pc_cancel") {
    screen = await handleProdCreateCancel(staff);
  } else if (action === "pcr_list") {
    screen = await screenPendingProductsList(staff);
  } else if (action === "pcr_v") {
    screen = await screenReviewPendingProduct(staff, parts[2] ?? "");
  } else if (action === "pcr_ai") {
    screen = await handleDirectionAiEnrich(staff, parts[2] ?? "");
  } else if (action === "pcr_pr") {
    screen = await handleDirectionChangePricePrompt(staff, parts[2] ?? "", chatId);
  } else if (action === "pcr_pub") {
    screen = await handleDirectionPublish(staff, parts[2] ?? "");
  } else if (action === "pcr_unpub") {
    screen = await handleDirectionUnpublish(staff, parts[2] ?? "");
  } else if (action === "pcr_del") {
    screen = await handleDirectionRejectPrompt(staff, parts[2] ?? "");
  } else if (action === "pcr_del_cf") {
    screen = await handleDirectionRejectConfirm(staff, parts[2] ?? "");
  } else if (action === "troc") {
    screen = await screenTrocList(staff);
  } else if (action === "t_v") {
    screen = await screenTrocDetail(staff, parts[2] ?? "");
  } else if (action === "t_ref") {
    screen = screenTrocRefuse(staff, parts[2] ?? "");
  } else if (action === "t_act") {
    screen = await actionTroc(staff, parts[2] ?? "", parts[3] ?? "", parts[4]);
  } else if (action === "sales") {
    screen = await screenSalesToday(staff, parts[2]);
  } else if (action === "act") {
    screen = await actionActivation(staff, parts[2] ?? "", parts[3] ?? "");
  } else if (action === "rh") {
    screen = await screenHr(staff);
  } else if (action === "rh_s") {
    screen = await screenHrStore(staff, parts[2] ?? "");
  } else if (action === "rh_p") {
    screen = await screenHrPending(staff);
  } else if (action === "rh_na") {
    screen = await screenHrNoAccount(staff);
  } else if (action === "rh_m") {
    screen = await screenHrMember(staff, parts[2] ?? "");
  } else if (action === "rh_xc") {
    screen = await screenHrDeactivateConfirm(staff, parts[2] ?? "");
  } else if (action === "rh_x") {
    screen = await actionHrActive(staff, parts[2] ?? "", parts[3] ?? "");
  } else if (action === "rh_o") {
    screen = await screenHrTargetPeriod(staff, parts[2] ?? "");
  } else if (action === "rh_op") {
    screen = await screenHrTargetAmount(staff, parts[2] ?? "", parts[3] ?? "");
  } else if (action === "rh_ov") {
    screen = await actionHrTarget(staff, parts[2] ?? "", Number(parts[3]) * 1000, parts[4] ?? "");
  } else if (action === "rh_oc") {
    // Free amount: a ForceReply whose text carries the context (see handleMessage).
    const period = parts[2] ?? "";
    const m = isHrPeriod(period) ? await hrMember(staff, parts[3] ?? "") : hrMessage("Action invalide.");
    if ("text" in m) {
      screen = m;
    } else {
      await telegram("sendMessage", {
        chat_id: chatId, text: objectivePrompt(period as HrPeriodKey, m.id, m.name),
        reply_markup: { force_reply: true, input_field_placeholder: "1500000" }
      });
      return;
    }
  } else if (action === "cr_choose") {
    screen = await screenCashReportChooseStore(staff);
  } else if (action === "cr_start" || action === "cr_hub") {
    screen = await screenCashReportHub(staff, parts[2]);
  } else if (action === "cr_open") {
    const storeId = parts[2] ?? "";
    const supabase = db();
    if (supabase) {
      await supabase.from("store_cash_drafts")
        .update({ pending_action: "OPEN", pending_target_id: storeId, updated_at: new Date().toISOString() })
        .eq("telegram_user_id", staff.telegram_user_id)
        .eq("store_id", storeId);
    }
    await telegram("sendMessage", {
      chat_id: chatId,
      text: "💰 <b>Solde trouvé ce matin</b>\n\nEntrez le montant en caisse ce matin (en FCFA, ex: 147000) :",
      parse_mode: "HTML",
      reply_markup: { force_reply: true, input_field_placeholder: "147000" }
    });
    return;
  } else if (action === "cr_ops") {
    const storeId = parts[2] ?? "";
    const supabase = db();
    if (supabase) {
      await supabase.from("store_cash_drafts")
        .update({ pending_action: "OPS", pending_target_id: storeId, updated_at: new Date().toISOString() })
        .eq("telegram_user_id", staff.telegram_user_id)
        .eq("store_id", storeId);
    }
    await telegram("sendMessage", {
      chat_id: chatId,
      text: `👥 <b>Opérateurs ayant tenu la boutique aujourd'hui</b>\n\nVous êtes automatiquement inclus(e) (${escapeHtml(staff.name)}).\nIndiquez les collègues qui ont travaillé dans cette boutique aujourd'hui (renforts d'autres boutiques, collègue dont le téléphone est HS...), séparés par / ou virgule :\nExemple : Jordan LADZOU / Yannick LADZOU / Sefora SOH`,
      parse_mode: "HTML",
      reply_markup: { force_reply: true, input_field_placeholder: "Nom 1 / Nom 2" }
    });
    return;
  } else if (action === "cr_in") {
    const storeId = parts[2] ?? "";
    const supabase = db();
    if (supabase) {
      await supabase.from("store_cash_drafts")
        .update({ pending_action: "IN", pending_target_id: storeId, updated_at: new Date().toISOString() })
        .eq("telegram_user_id", staff.telegram_user_id)
        .eq("store_id", storeId);
    }
    await telegram("sendMessage", {
      chat_id: chatId,
      text: "📥 <b>Ajouter une entrée de caisse</b>\n\nEntrez le libellé et le montant (ex: Sony 30.000f ou Vente 15000) :\n<i>Astuce : vous pouvez aussi coller plusieurs entrées d'un coup (une par ligne).</i>",
      parse_mode: "HTML",
      reply_markup: { force_reply: true, input_field_placeholder: "Sony 30000" }
    });
    return;
  } else if (action === "cr_out") {
    screen = await screenCashReportExpenses(staff, parts[2] ?? "");
  } else if (action === "cr_oq") {
    const presetCode = parts[2] ?? "";
    const storeId = parts[3] ?? "";
    const preset = EXPENSE_PRESETS[presetCode] ?? { label: "Dépense", icon: "💸" };
    const supabase = db();
    if (supabase && storeId) {
      await supabase.from("store_cash_drafts")
        .update({
          pending_action: "OUT_PRESET",
          pending_target_id: `${preset.label}:${storeId}`,
          updated_at: new Date().toISOString()
        })
        .eq("telegram_user_id", staff.telegram_user_id)
        .eq("store_id", storeId);
    }
    await telegram("sendMessage", {
      chat_id: chatId,
      text: `${preset.icon} <b>Dépense : ${escapeHtml(preset.label)}</b>\n\nEntrez le montant en FCFA (ex: 2000) :`,
      parse_mode: "HTML",
      reply_markup: { force_reply: true, input_field_placeholder: "2000" }
    });
    return;
  } else if (action === "cr_ofree") {
    const storeId = parts[2] ?? "";
    const supabase = db();
    if (supabase) {
      await supabase.from("store_cash_drafts")
        .update({ pending_action: "OUT", pending_target_id: storeId, updated_at: new Date().toISOString() })
        .eq("telegram_user_id", staff.telegram_user_id)
        .eq("store_id", storeId);
    }
    await telegram("sendMessage", {
      chat_id: chatId,
      text: "📤 <b>Autre dépense ou liste complète</b>\n\nEntrez le libellé et le montant (ex: ampoule 1500).\n<i>Vous pouvez aussi coller plusieurs lignes d'un coup.</i>",
      parse_mode: "HTML",
      reply_markup: { force_reply: true, input_field_placeholder: "ampoule 1500" }
    });
    return;
  } else if (action === "cr_oclr") {
    const storeId = parts[2] ?? "";
    const supabase = db();
    if (supabase) {
      await supabase.from("store_cash_drafts")
        .update({ outflow_items: [], updated_at: new Date().toISOString() })
        .eq("telegram_user_id", staff.telegram_user_id)
        .eq("store_id", storeId);
    }
    screen = await screenCashReportExpenses(staff, storeId);
  } else if (action === "cr_debts") {
    screen = await screenCashReportDebts(staff, parts[2] ?? "");
  } else if (action === "cr_dnew") {
    const storeId = parts[2] ?? "";
    const supabase = db();
    if (supabase && storeId) {
      await supabase.from("store_cash_drafts")
        .update({
          pending_action: "DEBT_STEP1",
          pending_target_id: JSON.stringify({ storeId }),
          updated_at: new Date().toISOString()
        })
        .eq("telegram_user_id", staff.telegram_user_id)
        .eq("store_id", storeId);
    }
    await telegram("sendMessage", {
      chat_id: chatId,
      text:
        "👤 <b>Nouvelle dette client (Étape 1/3)</b>\n\n" +
        "Entrez le <b>nom du client</b> et son <b>numéro de téléphone</b> :\n\n" +
        "<i>Exemples :</i>\n" +
        "• <code>Alain Kamga 699123456</code>\n" +
        "• <code>Mme Brigitte 677889900</code>\n" +
        "• <code>Ibrahim (690139586)</code>\n" +
        "<i>(Si vous n'avez pas de numéro, entrez simplement le nom)</i>",
      parse_mode: "HTML",
      reply_markup: { force_reply: true, input_field_placeholder: "Nom et téléphone (ex: Alain 699123456)" }
    });
    return;
  } else if (action === "cr_adddebt") {
    const storeId = parts[2] ?? "";
    const supabase = db();
    if (supabase && storeId) {
      await supabase.from("store_cash_drafts")
        .update({ pending_action: "ADDDEBT", pending_target_id: storeId, updated_at: new Date().toISOString() })
        .eq("telegram_user_id", staff.telegram_user_id)
        .eq("store_id", storeId);
    }
    await telegram("sendMessage", {
      chat_id: chatId,
      text:
        "📋 <b>Coller une liste brute de dettes</b>\n\n" +
        "Collez une ou plusieurs dettes clients (une par ligne) :\n\n" +
        "<i>Exemples :</i>\n" +
        "• <code>Mr yves Dell 5510 10.000f (691553252)</code>\n" +
        "• <code>Mr Ibrahim s26ultra 60.000f + 150.000f (690139586)</code>\n" +
        "• <code>*Franc allu ,iPhone 8 = 15 000 F</code>",
      parse_mode: "HTML",
      reply_markup: { force_reply: true, input_field_placeholder: "Collez vos dettes ici..." }
    });
    return;
  } else if (action === "cr_pd") {
    const debtId = parts[2] ?? "";
    const supabase = db();
    const { data: debt } = await supabase?.from("store_debts").select("store_id, customer_name, device_model, amount_due, amount_paid").eq("id", debtId).maybeSingle() ?? {};
    const rem = (debt?.amount_due || 0) - (debt?.amount_paid || 0);
    if (supabase && debt?.store_id) {
      await supabase.from("store_cash_drafts")
        .update({ pending_action: "PAYDEBT", pending_target_id: debtId, updated_at: new Date().toISOString() })
        .eq("telegram_user_id", staff.telegram_user_id)
        .eq("store_id", debt.store_id);
    }
    await telegram("sendMessage", {
      chat_id: chatId,
      text: `💰 <b>Règlement dette pour ${escapeHtml(debt?.customer_name ?? "client")}</b>\nReste dû : <b>${formatMoney(rem)}</b>\n\nEntrez le montant versé ce jour en FCFA :`,
      parse_mode: "HTML",
      reply_markup: { force_reply: true, input_field_placeholder: String(rem > 0 ? rem : 10000) }
    });
    return;
  } else if (action === "cr_obs") {
    const storeId = parts[2] ?? "";
    const supabase = db();
    if (supabase) {
      await supabase.from("store_cash_drafts")
        .update({ pending_action: "OBS", pending_target_id: storeId, updated_at: new Date().toISOString() })
        .eq("telegram_user_id", staff.telegram_user_id)
        .eq("store_id", storeId);
    }
    await telegram("sendMessage", {
      chat_id: chatId,
      text: "📝 <b>Observations de fin de journée</b>\n\nEntrez vos remarques, événements ou constats de la journée :",
      parse_mode: "HTML",
      reply_markup: { force_reply: true, input_field_placeholder: "Observations..." }
    });
    return;
  } else if (action === "cr_prev") {
    screen = await screenCashReportPreview(staff, parts[2] ?? "");
  } else if (action === "cr_send") {
    screen = await actionCashReportSubmit(staff, parts[2] ?? "");
  } else if (action === "lockpay") {
    // Déblocage Lock-Pay : réservé à la direction (émet un code offline contre paiement).
    screen = staff.rank >= RANK_DIRECTION ? await screenLockPayDevices(staff) : deniedScreen();
  } else if (action === "lp_app") {
    // Poste un QR de l'URL (publique) d'installation de l'app cliente sur le téléphone à équiper.
    if (staff.rank < RANK_DIRECTION) {
      screen = deniedScreen();
    } else {
      const url = lockPayApkUrl();
      // Version affichée = release active annoncée par device_heartbeat (source unique lock_pay.app_release).
      // Best-effort : un échec de lecture omet juste la ligne version, le QR reste posté.
      let versionLabel: string | null = null;
      try {
        const supabase = db();
        if (supabase) {
          const { data: release } = await supabase
            .schema("lock_pay")
            .from("app_release")
            .select("version_code, version_name")
            .eq("is_active", true)
            .order("version_code", { ascending: false })
            .limit(1)
            .maybeSingle();
          versionLabel = formatReleaseVersionLabel(release?.version_name, release?.version_code);
        }
      } catch (e) {
        console.error("[lock_pay] app version lookup failed", (e as Error)?.message);
      }
      let photoOk = true;
      try {
        const bytes = await qrPngBytes(url);
        await sendPhoto(chatId, bytes, buildAppDownloadCaption(url, escapeHtml, versionLabel));
      } catch (e) {
        photoOk = false;
        console.error("[lock_pay] app QR sendPhoto failed", (e as Error)?.message);
      }
      screen = photoOk
        ? {
            text:
              "📲 <b>QR d'installation ci-dessus</b>\n\n" +
              "Faites-le scanner sur le téléphone à équiper, ou transmettez le lien au client.",
            reply_markup: { inline_keyboard: [[{ text: "🔒 Lock-Pay", callback_data: "nav:lockpay" }], homeRow] }
          }
        : {
            text: `⚠️ Envoi du QR impossible. Lien direct :\n${escapeHtml(url)}`,
            reply_markup: { inline_keyboard: [[{ text: "🔒 Lock-Pay", callback_data: "nav:lockpay" }], homeRow] }
          };
    }
  } else if (action === "lp_dev") {
    screen = staff.rank >= RANK_DIRECTION ? await screenLockPayDevice(staff, parts[2] ?? "") : deniedScreen();
  } else if (action === "lp_unlock") {
    // Choix du mode de déblocage (r = à distance / push, c = code hors ligne), puis choix de la durée.
    screen = staff.rank >= RANK_DIRECTION
      ? screenLockPayUnlockMode(staff, parts[2] ?? "", parts[3] ?? "")
      : deniedScreen();
  } else if (action === "lp_gen") {
    screen = staff.rank >= RANK_DIRECTION
      ? await actionGenerateUnlockCode(staff, parts[2] ?? "", Number(parts[3]))
      : deniedScreen();
  } else if (action === "lp_push") {
    // Déblocage à distance : émet le code ET le pousse à l'appareil (notify_device, repli hors ligne).
    screen = staff.rank >= RANK_DIRECTION
      ? await actionNotifyDeviceUnlock(staff, parts[2] ?? "", Number(parts[3]))
      : deniedScreen();
  } else if (action === "lp_block") {
    // Écran de confirmation avant verrouillage manuel (action sensible).
    screen = staff.rank >= RANK_DIRECTION ? await screenLockPayBlockConfirm(staff, parts[2] ?? "") : deniedScreen();
  } else if (action === "lp_blockc") {
    // Exécution du verrouillage (active→locked, idempotent, tracé).
    screen = staff.rank >= RANK_DIRECTION ? await actionLockPayBlock(staff, parts[2] ?? "") : deniedScreen();
  } else if (action === "lp_pay") {
    // Écran de confirmation avant d'enregistrer un encaissement d'échéance.
    screen = staff.rank >= RANK_DIRECTION ? await screenLockPayMarkPaidConfirm(staff, parts[2] ?? "") : deniedScreen();
  } else if (action === "lp_payc") {
    // Exécution de l'encaissement + recalcul du statut appareil, tracé.
    screen = staff.rank >= RANK_DIRECTION ? await actionLockPayMarkPaid(staff, parts[2] ?? "") : deniedScreen();
  } else if (action === "lp_payx") {
    // Saisie d'un montant libre : prompt force_reply en NOUVEAU message (editMessageText ne porte
    // pas ForceReply) — on ne passe donc pas par renderScreen.
    if (staff.rank >= RANK_DIRECTION) {
      const s = screenLockPayMarkPaidAmountPrompt(parts[2] ?? "");
      await telegram("sendMessage", { chat_id: chatId, text: s.text, parse_mode: "HTML", reply_markup: s.reply_markup });
      return;
    }
    screen = deniedScreen();
  } else if (action === "lp_enroll") {
    // Démarre l'enrôlement : prompt force_reply envoyé en NOUVEAU message (editMessageText ne porte
    // pas ForceReply) — on ne passe donc pas par renderScreen.
    if (staff.rank >= RANK_DIRECTION) {
      const s = await screenEnrollStart(staff);
      await telegram("sendMessage", { chat_id: chatId, text: s.text, parse_mode: "HTML", reply_markup: s.reply_markup });
      return;
    }
    screen = deniedScreen();
  } else if (action === "lp_enroll_push") {
    // Démarre l'enrôlement par APPAIRAGE : poste le QR d'appairage (photo), puis l'écran d'attente.
    if (staff.rank < RANK_DIRECTION) {
      screen = deniedScreen();
    } else {
      const result = await screenEnrollStartPush(staff);
      if (result.photo) {
        try {
          await sendPhoto(chatId, result.photo.bytes, result.photo.caption);
        } catch (e) {
          console.error("[lock_pay] pair QR sendPhoto failed", (e as Error)?.message);
        }
      }
      screen = result.screen;
    }
  } else if (action === "lpe_begin") {
    // Reprise après annonce du téléphone (bouton du message `lockpay_announce`) : prompt réf client
    // en NOUVEAU message (force_reply) → même traitement que lp_enroll.
    if (staff.rank >= RANK_DIRECTION) {
      const s = await screenEnrollResume(staff);
      await telegram("sendMessage", { chat_id: chatId, text: s.text, parse_mode: "HTML", reply_markup: s.reply_markup });
      return;
    }
    screen = deniedScreen();
  } else if (action === "lpb_attach") {
    // Modèle B : « Rattacher » depuis la notif « appareil non rattaché » (bouton de `lockpay_announce`).
    // Amorce le brouillon avec le deviceId de la file puis prompt réf client en NOUVEAU message (force_reply).
    if (staff.rank >= RANK_DIRECTION) {
      const s = await screenEnrollAttach(staff, parts[2] ?? "");
      await telegram("sendMessage", { chat_id: chatId, text: s.text, parse_mode: "HTML", reply_markup: s.reply_markup });
      return;
    }
    screen = deniedScreen();
  } else if (action === "lpb_reject") {
    // Modèle B : « Ignorer » depuis la notif → marque la file `rejected` (gardé sur `announced`).
    screen = staff.rank >= RANK_DIRECTION ? await actionEnrollReject(staff, parts[2] ?? "") : deniedScreen();
  } else if (action === "lpe_n") {
    // Choix du nombre de tranches → écran de confirmation (boutons inline, edit possible).
    screen = staff.rank >= RANK_DIRECTION ? await screenEnrollConfirm(staff, parts[2] ?? "") : deniedScreen();
  } else if (action === "lpe_custom") {
    // Échéancier personnalisé : prompt force_reply en NOUVEAU message (tag #LPE:schedule) → saisie libre.
    if (staff.rank >= RANK_DIRECTION) {
      const s = await screenCustomSchedulePrompt(staff);
      await telegram("sendMessage", { chat_id: chatId, text: s.text, parse_mode: "HTML", reply_markup: s.reply_markup });
      return;
    }
    screen = deniedScreen();
  } else if (action === "lpe_go") {
    // Confirmation finale : crée l'appareil (edge) puis poste le QR (Option A), avant le récap.
    if (staff.rank < RANK_DIRECTION) {
      screen = deniedScreen();
    } else {
      const result = await actionEnrollConfirm(staff);
      let photoOk = true;
      if (result.photo) {
        try {
          await sendPhoto(chatId, result.photo.bytes, result.photo.caption);
        } catch (e) {
          photoOk = false;
          console.error("[lock_pay] sendPhoto failed", (e as Error)?.message);
        }
      }
      screen = photoOk
        ? result.screen
        : {
            text:
              "⚠️ Appareil enrôlé, mais l'envoi du QR a échoué. Re-provisionnez via le script technique " +
              "(provision-lock-pay-device).",
            reply_markup: { inline_keyboard: [[{ text: "🔒 Lock-Pay", callback_data: "nav:lockpay" }], homeRow] }
          };
    }
  } else {
    screen = await screenMain(staff);
  }
  await renderScreen(chatId, messageId, screen);
}

// ── Messages Entrants & Partage de Contact ────────────────────────────────────

async function handleMessage(message: Obj, chatId: number | string): Promise<void> {
  const from = message.from as Obj | undefined;
  const fromId = String(from?.id ?? "");

  if (message.contact && typeof message.contact === "object") {
    await handleContact(message, chatId);
    return;
  }

  const rawText = typeof message.text === "string" ? message.text.trim() : "";
  const [first = "", ...rest] = rawText.split(/\s+/);
  const cmd = first.split("@")[0].toLowerCase();

  // Reply to an "Autre montant" prompt. The tag is context only: the RPC re-checks the rank.
  const reply = message.reply_to_message as Obj | undefined;

  // Reply to a cash report prompt (#CR_... tag or DB pending_action)
  let crTag = (reply?.from as Obj | undefined)?.is_bot === true
    ? parseCrTag(String(reply?.text ?? ""))
    : null;

  if (!crTag && !cmd.startsWith("/")) {
    const supabase = db();
    if (supabase) {
      const { data: pendingDraft } = await supabase
        .from("store_cash_drafts")
        .select("store_id, pending_action, pending_target_id")
        .eq("telegram_user_id", fromId)
        .not("pending_action", "is", null)
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (pendingDraft?.pending_action) {
        crTag = {
          action: pendingDraft.pending_action as any,
          targetId: pendingDraft.pending_target_id || pendingDraft.store_id
        };
      }
    }
  }

  if (crTag) {
    const staff = await getStaff(fromId);
    if (!staff) {
      await telegram("sendMessage", { chat_id: chatId, text: linkHint, reply_markup: shareKeyboard });
      return;
    }
    const screen = await handleCashReportReply(staff, crTag, rawText);
    await renderScreen(chatId, undefined, screen);
    return;
  }
  const objective = (reply?.from as Obj | undefined)?.is_bot === true
    ? parseObjectiveTag(String(reply?.text ?? ""))
    : null;
  if (objective) {
    const staff = await getStaff(fromId);
    if (!staff) {
      await telegram("sendMessage", { chat_id: chatId, text: linkHint, reply_markup: shareKeyboard });
      return;
    }
    const amount = parseTargetAmount(rawText);
    const screen = amount === null
      ? hrMessage("Montant invalide (ex. 1500000 ou 1,5m). Touchez à nouveau « ✏️ Autre montant ».", hrMemberBack(objective.staffId))
      : await actionHrTarget(staff, objective.period, amount, objective.staffId);
    await renderScreen(chatId, undefined, screen);
    return;
  }

  // Reply to a sale prompt (#VTE:). The tag is context only: the RPC re-checks the owner.
  const sale = (reply?.from as Obj | undefined)?.is_bot === true
    ? parseSaleTag(String(reply?.text ?? ""))
    : null;
  if (sale) {
    const staff = await getStaff(fromId);
    if (!staff) {
      await telegram("sendMessage", { chat_id: chatId, text: linkHint, reply_markup: shareKeyboard });
      return;
    }
    await renderScreen(chatId, undefined, await actionSaleCustomer(staff, sale.draftId, rawText));
    return;
  }

  // Reply to a trade-in voucher prompt (#STR:).
  const trocSale = (reply?.from as Obj | undefined)?.is_bot === true
    ? parseTrocTag(String(reply?.text ?? ""))
    : null;
  if (trocSale) {
    const staff = await getStaff(fromId);
    if (!staff) {
      await telegram("sendMessage", { chat_id: chatId, text: linkHint, reply_markup: shareKeyboard });
      return;
    }
    await renderScreen(chatId, undefined, await actionSaleTrocRefReply(staff, trocSale.productId, rawText, getTrocDeps()));
    return;
  }

  // Reply to a trade-in mixed cash prompt (#STMX:).
  const trocMixedSale = (reply?.from as Obj | undefined)?.is_bot === true
    ? parseTrocMixedCashTag(String(reply?.text ?? ""))
    : null;
  if (trocMixedSale) {
    const staff = await getStaff(fromId);
    if (!staff) {
      await telegram("sendMessage", { chat_id: chatId, text: linkHint, reply_markup: shareKeyboard });
      return;
    }
    await renderScreen(chatId, undefined, await actionSaleTrocMixedCashReply(staff, trocMixedSale.productId, trocMixedSale.tradeInId, rawText, getTrocDeps()));
    return;
  }

  // Reply to a mixed payment prompt (#SMX:).
  const mixedSale = (reply?.from as Obj | undefined)?.is_bot === true
    ? parseMixedCashTag(String(reply?.text ?? ""))
    : null;
  if (mixedSale) {
    const staff = await getStaff(fromId);
    if (!staff) {
      await telegram("sendMessage", { chat_id: chatId, text: linkHint, reply_markup: shareKeyboard });
      return;
    }
    await renderScreen(chatId, undefined, await actionSaleMixedCashReply(staff, mixedSale.productId, rawText));
    return;
  }

  // Reply to the sale search prompt (#SELLQ:): search in sale mode (product sheets without stock tools).
  const saleSearch = (reply?.from as Obj | undefined)?.is_bot === true
    ? parseSaleSearchTag(String(reply?.text ?? ""))
    : null;
  if (saleSearch && rawText.length >= 2) {
    const staff = await getStaff(fromId);
    if (!staff) {
      await telegram("sendMessage", { chat_id: chatId, text: linkHint, reply_markup: shareKeyboard });
      return;
    }
    await renderScreen(chatId, undefined, await screenSearchResults(staff, rawText, saleSearch.storeCode, true));
    return;
  }

  // Reply to a stock prompt (#STK:). The prompt's message_id makes the update idempotent.
  const stock = (reply?.from as Obj | undefined)?.is_bot === true
    ? parseStockTag(String(reply?.text ?? ""))
    : null;
  if (stock) {
    const staff = await getStaff(fromId);
    if (!staff) {
      await telegram("sendMessage", { chat_id: chatId, text: linkHint, reply_markup: shareKeyboard });
      return;
    }
    const requestKey = `${chatId}:${String(reply?.message_id ?? "")}`;
    await renderScreen(chatId, undefined, await actionStockReply(staff, stock, rawText, requestKey));
    return;
  }

  // Reply to a stock redistribution prompt (#SPLIT:)
  const split = (reply?.from as Obj | undefined)?.is_bot === true
    ? parseSplitTag(String(reply?.text ?? ""))
    : null;
  if (split) {
    const staff = await getStaff(fromId);
    if (!staff) {
      await telegram("sendMessage", { chat_id: chatId, text: linkHint, reply_markup: shareKeyboard });
      return;
    }
    await renderScreen(chatId, undefined, await actionSplitReply(staff, split.productId, rawText));
    return;
  }

  // Reply to a product creation prompt (#PC:)
  const pcTag = (reply?.from as Obj | undefined)?.is_bot === true
    ? parsePcTag(String(reply?.text ?? ""))
    : null;
  if (pcTag) {
    const staff = await getStaff(fromId);
    if (!staff) {
      await telegram("sendMessage", { chat_id: chatId, text: linkHint, reply_markup: shareKeyboard });
      return;
    }
    if (pcTag === "NAME") {
      await renderScreen(chatId, undefined, await handleProdCreateNameReply(staff, rawText));
    } else if (pcTag === "PRICE") {
      await renderScreen(chatId, undefined, await handleProdCreatePriceReply(staff, rawText));
    } else if (pcTag === "STOCK") {
      const stockScreen = await handleProdCreateStockReply(staff, rawText);
      const sent = await telegram("sendMessage", {
        chat_id: chatId,
        text: stockScreen.text,
        parse_mode: "HTML",
        reply_markup: stockScreen.reply_markup
      });
      const sentMsgId = (sent?.result as Obj | undefined)?.message_id;
      if (typeof sentMsgId === "number") {
        const supabase = db();
        if (supabase) {
          await supabase.rpc("telegram_staff_product_draft_upsert", {
            p_telegram_user_id: staff.telegram_user_id,
            p_store_code: null,
            p_patch: { photo_message_id: sentMsgId }
          });
        }
      }
    }
    return;
  }

  // Reply to Direction public price change (#PC:PUB_PRICE:<productId>)
  const pubPriceProductId = (reply?.from as Obj | undefined)?.is_bot === true
    ? parsePcPubPriceTag(String(reply?.text ?? ""))
    : null;
  if (pubPriceProductId) {
    const staff = await getStaff(fromId);
    if (!staff) {
      await telegram("sendMessage", { chat_id: chatId, text: linkHint, reply_markup: shareKeyboard });
      return;
    }
    await renderScreen(chatId, undefined, await handleDirectionPriceReply(staff, pubPriceProductId, rawText));
    return;
  }

  // Reply to a Lock-Pay enrollment prompt (#LPE:<step>). Direction-only (re-checked here).
  const lpeStep = (reply?.from as Obj | undefined)?.is_bot === true
    ? parseLpeTag(String(reply?.text ?? ""))
    : null;
  if (lpeStep) {
    const staff = await getStaff(fromId);
    if (!staff) {
      await telegram("sendMessage", { chat_id: chatId, text: linkHint, reply_markup: shareKeyboard });
      return;
    }
    if (staff.rank < RANK_DIRECTION) {
      await renderScreen(chatId, undefined, deniedScreen());
      return;
    }
    await renderScreen(chatId, undefined, await handleEnrollReply(staff, lpeStep, rawText));
    return;
  }

  // Reply to a Lock-Pay encaissement amount prompt (#LPP:<installmentId>). Direction-only (re-checked here).
  const lppInstallmentId = (reply?.from as Obj | undefined)?.is_bot === true
    ? parseLppTag(String(reply?.text ?? ""))
    : null;
  if (lppInstallmentId) {
    const staff = await getStaff(fromId);
    if (!staff) {
      await telegram("sendMessage", { chat_id: chatId, text: linkHint, reply_markup: shareKeyboard });
      return;
    }
    if (staff.rank < RANK_DIRECTION) {
      await renderScreen(chatId, undefined, deniedScreen());
      return;
    }
    await renderScreen(chatId, undefined, await handleLockPayAmountReply(staff, lppInstallmentId, rawText));
    return;
  }

  // Photos sent during product creation
  if (Array.isArray(message.photo) && message.photo.length > 0) {
    const staff = await getStaff(fromId);
    if (staff) {
      await handleProdCreatePhotoMessage(staff, message, chatId);
      return;
    }
  }

  if (cmd === "/aide") {
    await telegram("sendMessage", {
      chat_id: chatId,
      parse_mode: "HTML",
      text:
        `ℹ️ <b>Aide Xeption Bot Staff</b>\n\n` +
        `• <b>Recherche express :</b> écrivez directement la marque ou le modèle dans la discussion (ex: <i>redmi</i>, <i>a3 pro</i>, <i>iphne 13</i>, <i>s24</i>).\n` +
        `  Le bot trouve le modèle correspondant même avec 2 à 3 fautes de frappe !\n\n` +
        `• <b>Vente comptoir :</b> touchez le modèle trouvé puis « 🛒 Vendre ce produit ».\n\n` +
        `• <b>Commandes :</b>\n` +
        `  /start ou /menu — Ouvrir le menu principal tactile\n` +
        `  /stock ou /prix &lt;modèle&gt; — Rechercher un modèle`
    });
    return;
  }

  if (cmd === "/stock" || cmd === "/prix") {
    const query = rest.join(" ").trim();
    if (!query) {
      await telegram("sendMessage", {
        chat_id: chatId, parse_mode: "HTML",
        text: "Précisez un produit, par exemple : <code>/stock iPhone 13</code> ou tapez directement <b>iPhone 13</b>."
      });
      return;
    }
    const staff = await getStaff(fromId);
    if (!staff) {
      await telegram("sendMessage", { chat_id: chatId, text: linkHint, reply_markup: shareKeyboard });
      return;
    }
    await renderScreen(chatId, undefined, await screenSearchResults(staff, query, staff.scope_store_code ?? undefined));
    return;
  }

  const staff = await getStaff(fromId);
  if (staff) {
    if (cmd !== "/start" && cmd !== "/menu" && rawText.length >= 2) {
      await renderScreen(chatId, undefined, await screenSearchResults(staff, rawText, staff.scope_store_code ?? undefined));
      return;
    }
    // Deep link from a staff notification (t.me/<bot>?start=<payload>): open the item directly.
    const target = cmd === "/start" ? parseStartPayload(rest[0]) : null;
    if (target?.kind === "product") {
      await renderScreen(chatId, undefined, await screenProductDetail(staff, target.id, "stocks", staff.scope_store_code ?? undefined));
      return;
    }
    if (target?.kind === "troc") {
      await renderScreen(chatId, undefined, await screenTrocDetail(staff, target.id));
      return;
    }
    if (target?.kind === "pending_review") {
      if (staff.rank >= RANK_DIRECTION) {
        await renderScreen(chatId, undefined, await screenReviewPendingProduct(staff, target.id));
      } else {
        await renderScreen(chatId, undefined, deniedScreen());
      }
      return;
    }
    await rememberScope(staff, null);
    await renderScreen(chatId, undefined, await screenMain(staff));
    return;
  }

  // Si pas encore associé : inviter à partager son numéro en 1 clic
  await telegram("sendMessage", {
    chat_id: chatId,
    parse_mode: "HTML",
    text:
      `👋 <b>Espace Staff Xeption</b>\n\n` +
      `📱 <b>Vendeurs :</b> touchez « ${SHARE_PHONE_TEXT} » ci-dessous pour vous identifier.\n` +
      `🏢 <b>Direction :</b> ERP Xeption → « Lier mon Telegram ».`,
    reply_markup: shareKeyboard
  });
}

// ── Webhook Handler Principal ────────────────────────────────────────────────

async function handleUpdate(request: Request): Promise<Response> {
  const supplied = request.headers.get("x-telegram-bot-api-secret-token") ?? "";
  if (!supplied || !constantTimeEqual(supplied, await webhookSecret())) {
    return json(401, { error: "UNAUTHORIZED" });
  }

  const raw = await request.text();
  if (raw.length > 32768) return json(413, { error: "TOO_LARGE" });

  let update: Obj;
  try {
    update = JSON.parse(raw) as Obj;
  } catch {
    return json(400, { error: "INVALID_JSON" });
  }

  if (update.callback_query && typeof update.callback_query === "object") {
    await handleCallbackQuery(update.callback_query as Obj);
    return json(200, { ok: true });
  }

  const message = update.message as Obj | undefined;
  if (!message) return json(200, { ok: true });

  const chat = message.chat as Obj | undefined;
  const chatId = chat?.id;
  if (chat?.type !== "private" || (typeof chatId !== "number" && typeof chatId !== "string")) {
    return json(200, { ok: true });
  }

  await handleMessage(message, chatId);
  return json(200, { ok: true });
}

// ── Configuration du Webhook & Commandes ─────────────────────────────────────

const COMMANDS = [
  { command: "start", description: "Ouvrir le menu principal tactile" },
  { command: "menu", description: "Accéder au tableau de bord staff" },
  { command: "stock", description: "Stock d'un produit (ou tapez le nom direct)" },
  { command: "prix", description: "Prix boutique d'un modèle" },
  { command: "aide", description: "Astuces de recherche et aide staff" }
];

async function configure(): Promise<Response> {
  const current = await telegram("getWebhookInfo");
  const details = (current.result ?? {}) as Obj;
  const existing = typeof details.url === "string" ? details.url : "";
  if (existing && existing !== webhookUrl) {
    // A bot may already be processed by another app. Do not steal its updates.
    return json(409, { status: "WEBHOOK_OWNED_BY_ANOTHER_SERVICE", changed: false });
  }

  await telegram("setChatMenuButton", {
    menu_button: { type: "web_app", text: "Ouvrir Xeption", web_app: { url: miniApp } }
  });

  await telegram("setMyCommands", { commands: COMMANDS, scope: { type: "all_private_chats" } });

  await telegram("setMyShortDescription", {
    short_description: "Console staff Xeption : gestion des stocks, trocs et opérations boutique."
  });

  await telegram("setMyDescription", {
    description:
      "Console mobile pour l'équipe Xeption. Stocks, suivi des trocs et ventes au pouce. L'accès aux données requiert un compte staff Xeption."
  });

  // allowed_updates must include callback_query for the inline menu; same call is a no-op.
  const allowed = ["message", "callback_query"];
  const currentAllowed = Array.isArray(details.allowed_updates) ? details.allowed_updates.map(String) : [];
  const webhookChanged = !existing || allowed.some(u => !currentAllowed.includes(u));
  if (webhookChanged) {
    await telegram("setWebhook", {
      url: webhookUrl,
      secret_token: await webhookSecret(),
      allowed_updates: allowed,
      drop_pending_updates: false
    });
  }

  return json(200, {
    status: "CONFIGURED",
    webhook: webhookUrl,
    menu_button: true,
    commands: COMMANDS.map(c => c.command),
    allowed_updates: allowed,
    webhook_changed: webhookChanged
  });
}

// ── Serveur Deno ─────────────────────────────────────────────────────────────

Deno.serve(async (request: Request) => {
  if (!token || !adminSecret) return json(503, { error: "UNCONFIGURED" });
  const pathname = new URL(request.url).pathname;
  if (request.method !== "POST") return json(405, { error: "METHOD_NOT_ALLOWED" });

  try {
    if (pathname.endsWith("/configure")) {
      const provided = request.headers.get("x-cron-secret") ?? "";
      if (!provided || !constantTimeEqual(provided, adminSecret)) {
        return json(401, { error: "UNAUTHORIZED" });
      }
      return await configure();
    }
    return await handleUpdate(request);
  } catch (err) {
    console.error("telegram-bot-entry error:", err);
    return json(502, { error: "BOT_API_UNAVAILABLE" });
  }
});
