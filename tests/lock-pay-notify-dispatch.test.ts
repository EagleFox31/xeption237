import { describe, it, expect } from "vitest";
import {
  NOTIFY_DISPATCH_VERSION,
  NOTIFY_DISPATCH_PROJECT,
  DISPATCH_TEXT_MAX,
  MAX_DISPATCH_RETRY,
  attachCallbackData,
  rejectCallbackData,
  dispatchEventKey,
  sha256Hex,
  dispatchId,
  buildDispatchText,
  buildDispatchPayload,
  classifyDispatchResult,
  retryDecision,
  parseRetryAfterMs,
  RETRY_AFTER_CAP_MS,
} from "../supabase/functions/_shared/lockPayNotifyDispatch.ts";

// Données fictives — aucun appareil réel, aucun IMEI, aucun secret, aucun chat id réel.
const DEVICE_ID = "3f2a9c7b-1d4e-4a6b-8c9d-0e1f2a3b4c5d";
const RECIPIENT_A = "100000001";
const RECIPIENT_B = "100000002";

const utf8Len = (s: string): number => new TextEncoder().encode(s).length;

describe("callback_data (format réel Xeption, jamais tronqué)", () => {
  it("UUID complet dans le callback", () => {
    expect(attachCallbackData(DEVICE_ID)).toBe(`nav:lpb_attach:${DEVICE_ID}`);
    expect(rejectCallbackData(DEVICE_ID)).toBe(`nav:lpb_reject:${DEVICE_ID}`);
  });
  it("tient dans la borne 1–64 octets du contrat", () => {
    expect(utf8Len(attachCallbackData(DEVICE_ID))).toBeLessThanOrEqual(64);
    expect(utf8Len(rejectCallbackData(DEVICE_ID))).toBeLessThanOrEqual(64);
  });
});

describe("dispatchEventKey", () => {
  it("stable par (deviceId, announceCount) ; un reopen (count++) change la clé", () => {
    expect(dispatchEventKey(DEVICE_ID, 1)).toBe(`lpb_announce:${DEVICE_ID}:1`);
    expect(dispatchEventKey(DEVICE_ID, 1)).toBe(dispatchEventKey(DEVICE_ID, 1));
    expect(dispatchEventKey(DEVICE_ID, 2)).not.toBe(dispatchEventKey(DEVICE_ID, 1));
  });
});

describe("sha256Hex / dispatchId", () => {
  it("sha256 hex connu", async () => {
    expect(await sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
  it("id stable par (événement ET destinataire), distinct sinon", async () => {
    const key = dispatchEventKey(DEVICE_ID, 1);
    const id1 = await dispatchId(key, RECIPIENT_A);
    expect(id1).toMatch(/^[0-9a-f]{64}$/);
    expect(await dispatchId(key, RECIPIENT_A)).toBe(id1); // rejeu = même id
    expect(await dispatchId(key, RECIPIENT_B)).not.toBe(id1); // autre destinataire
    expect(await dispatchId(dispatchEventKey(DEVICE_ID, 2), RECIPIENT_A)).not.toBe(id1); // autre événement
  });
});

describe("buildDispatchText", () => {
  it("id court (pas l'UUID complet), modèle/android optionnels, borné", () => {
    const text = buildDispatchText(DEVICE_ID, "Galaxy A14", "13");
    expect(text).toContain("3f2a9c7b");
    expect(text).not.toContain(DEVICE_ID);
    expect(text).toContain("Galaxy A14");
    expect(text).toContain("13");
    expect(text.length).toBeLessThanOrEqual(DISPATCH_TEXT_MAX);
  });
  it("omet les lignes modèle/android si absents", () => {
    const text = buildDispatchText(DEVICE_ID, null, null);
    expect(text).not.toContain("Modèle :");
    expect(text).not.toContain("Android :");
  });
});

describe("buildDispatchPayload (contrat V1)", () => {
  it("forme complète : version/projet/recipient/boutons", () => {
    const occurredAtMs = 1_700_000_000_000;
    const expiresAtMs = occurredAtMs + 3_600_000;
    const p = buildDispatchPayload({
      id: "deadbeef",
      occurredAtMs,
      expiresAtMs,
      recipient: RECIPIENT_A,
      text: "x",
      deviceId: DEVICE_ID,
    });
    expect(p.version).toBe(NOTIFY_DISPATCH_VERSION);
    expect(p.project).toBe(NOTIFY_DISPATCH_PROJECT);
    expect(p.recipient).toBe(RECIPIENT_A);
    expect(p.occurredAt).toBe(new Date(occurredAtMs).toISOString());
    expect(p.expiresAt).toBe(new Date(expiresAtMs).toISOString());
    expect(p.message.buttons).toHaveLength(1);
    expect(p.message.buttons[0]).toHaveLength(2);
    expect(p.message.buttons[0][0].callback_data).toBe(attachCallbackData(DEVICE_ID));
    expect(p.message.buttons[0][1].callback_data).toBe(rejectCallbackData(DEVICE_ID));
  });
});

describe("classifyDispatchResult (conservateur)", () => {
  it("2xx = accepté, 429 = retry, reste/null = drop", () => {
    expect(classifyDispatchResult(200)).toBe("accepted");
    expect(classifyDispatchResult(202)).toBe("accepted");
    expect(classifyDispatchResult(429)).toBe("retry");
    expect(classifyDispatchResult(400)).toBe("drop");
    expect(classifyDispatchResult(500)).toBe("drop");
    expect(classifyDispatchResult(null)).toBe("drop"); // erreur réseau / ack incertain
  });
});

describe("retryDecision (429 seulement, borné, backoff)", () => {
  it("429 sous le plafond → retry avec backoff croissant", () => {
    expect(retryDecision(429, 1)).toEqual({ retry: true, backoffMs: 500 });
    expect(retryDecision(429, 2)).toEqual({ retry: true, backoffMs: 1000 });
  });
  it("429 au plafond → stop", () => {
    expect(retryDecision(429, MAX_DISPATCH_RETRY)).toEqual({ retry: false, backoffMs: 0 });
  });
  it("non-429 → jamais de retry", () => {
    expect(retryDecision(500, 1)).toEqual({ retry: false, backoffMs: 0 });
    expect(retryDecision(null, 1)).toEqual({ retry: false, backoffMs: 0 });
  });
});

describe("parseRetryAfterMs (contrat notify = secondes entières)", () => {
  it("secondes → millisecondes", () => {
    expect(parseRetryAfterMs("60")).toBe(60_000);
    expect(parseRetryAfterMs(" 1 ")).toBe(1_000);
  });
  it("absent / vide / non numérique / date HTTP → null (retombe sur backoff exponentiel)", () => {
    expect(parseRetryAfterMs(null)).toBeNull();
    expect(parseRetryAfterMs(undefined)).toBeNull();
    expect(parseRetryAfterMs("")).toBeNull();
    expect(parseRetryAfterMs("abc")).toBeNull();
    expect(parseRetryAfterMs("Wed, 21 Oct 2026 07:28:00 GMT")).toBeNull();
  });
});

describe("retryDecision — 429 quota notify (Retry-After) DISTINCT du 429 Telegram", () => {
  it("Retry-After sous le plafond → respecté tel quel", () => {
    expect(retryDecision(429, 1, 1_000)).toEqual({ retry: true, backoffMs: 1_000 });
    expect(retryDecision(429, 1, RETRY_AFTER_CAP_MS)).toEqual({ retry: true, backoffMs: RETRY_AFTER_CAP_MS });
  });
  it("Retry-After au-delà du plafond → stop en requête (réconciliation ultérieure, pas de blocage)", () => {
    expect(retryDecision(429, 1, 60_000)).toEqual({ retry: false, backoffMs: 0 });
  });
  it("sans Retry-After (429 Telegram) → backoff exponentiel inchangé", () => {
    expect(retryDecision(429, 1, null)).toEqual({ retry: true, backoffMs: 500 });
    expect(retryDecision(429, 2, null)).toEqual({ retry: true, backoffMs: 1_000 });
  });
});
