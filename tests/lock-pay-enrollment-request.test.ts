import { describe, it, expect } from "vitest";
import {
  ENROLL_REQUEST_TTL_MS,
  RATE_LIMIT_MAX_NEW_PER_IP,
  CLAIM_SECRET_MIN_LEN,
  CLAIM_SECRET_MAX_LEN,
  truncateOrNull,
  isValidClaimSecret,
  installSecretOk,
  claimSecretMatches,
  isRateLimited,
  shortDeviceId,
  planAnnounce,
  type ExistingEnrollRequest,
} from "../supabase/functions/_shared/lockPayEnrollmentRequest.ts";

// Données fictives — aucun appareil réel, aucun IMEI, aucun secret de production.
const DEVICE_ID = "3f2a9c7b-1d4e-4a6b-8c9d-0e1f2a3b4c5d";
const NOW = 1_700_000_000_000;
const CLAIM = "a".repeat(CLAIM_SECRET_MIN_LEN);

describe("truncateOrNull", () => {
  it("coupe à la borne et trim", () => {
    expect(truncateOrNull("  Samsung  ", 4)).toBe("Sams");
    expect(truncateOrNull("Samsung", 40)).toBe("Samsung");
  });
  it("vide / non-string → null", () => {
    expect(truncateOrNull("   ", 10)).toBeNull();
    expect(truncateOrNull(undefined, 10)).toBeNull();
    expect(truncateOrNull(42, 10)).toBeNull();
  });
});

describe("isValidClaimSecret", () => {
  it("accepte une longueur plausible", () => {
    expect(isValidClaimSecret(CLAIM)).toBe(true);
    expect(isValidClaimSecret("x".repeat(CLAIM_SECRET_MAX_LEN))).toBe(true);
  });
  it("rejette trop court / trop long / non-string", () => {
    expect(isValidClaimSecret("short")).toBe(false);
    expect(isValidClaimSecret("x".repeat(CLAIM_SECRET_MAX_LEN + 1))).toBe(false);
    expect(isValidClaimSecret(123)).toBe(false);
  });
});

describe("installSecretOk (filtre (b))", () => {
  it("expected vide/absent → filtre inactif (laisse passer)", () => {
    expect(installSecretOk("", "whatever")).toBe(true);
    expect(installSecretOk(null, null)).toBe(true);
    expect(installSecretOk(undefined, undefined)).toBe(true);
  });
  it("expected configuré → match strict (après trim)", () => {
    expect(installSecretOk("sek", " sek ")).toBe(true);
    expect(installSecretOk("sek", "nope")).toBe(false);
    expect(installSecretOk("sek", undefined)).toBe(false);
  });
});

describe("claimSecretMatches (anti-usurpation poll/ack)", () => {
  it("jeton enregistré vide/absent → laisse passer (legacy, rien à usurper)", () => {
    expect(claimSecretMatches("", CLAIM)).toBe(true);
    expect(claimSecretMatches(null, CLAIM)).toBe(true);
    expect(claimSecretMatches(undefined, undefined)).toBe(true);
  });
  it("jeton enregistré → match strict après trim, sinon refus", () => {
    expect(claimSecretMatches(CLAIM, CLAIM)).toBe(true);
    expect(claimSecretMatches(CLAIM, ` ${CLAIM} `)).toBe(true);
    expect(claimSecretMatches(CLAIM, "b".repeat(CLAIM_SECRET_MIN_LEN))).toBe(false);
    expect(claimSecretMatches(CLAIM, null)).toBe(false);
    expect(claimSecretMatches(CLAIM, undefined)).toBe(false);
  });
});

describe("isRateLimited (socle (c))", () => {
  it("plafonne au seuil", () => {
    expect(isRateLimited(0)).toBe(false);
    expect(isRateLimited(RATE_LIMIT_MAX_NEW_PER_IP - 1)).toBe(false);
    expect(isRateLimited(RATE_LIMIT_MAX_NEW_PER_IP)).toBe(true);
    expect(isRateLimited(2, 2)).toBe(true);
  });
});

describe("shortDeviceId", () => {
  it("8 premiers caractères", () => {
    expect(shortDeviceId(DEVICE_ID)).toBe("3f2a9c7b");
  });
});

describe("planAnnounce — décision pure", () => {
  const existing = (over: Partial<ExistingEnrollRequest> = {}): ExistingEnrollRequest => ({
    status: "announced",
    claimSecret: CLAIM,
    announceCount: 1,
    expiresAtMs: NOW + ENROLL_REQUEST_TTL_MS,
    ...over,
  });

  it("aucune ligne → insert avec TTL", () => {
    const d = planAnnounce(null, { claimSecret: CLAIM }, NOW);
    expect(d).toEqual({ kind: "insert", expiresAtMs: NOW + ENROLL_REQUEST_TTL_MS });
  });

  it("claim_secret enregistré + entrant différent → claim_mismatch (quel que soit le statut)", () => {
    expect(planAnnounce(existing(), { claimSecret: "b".repeat(CLAIM_SECRET_MIN_LEN) }, NOW))
      .toEqual({ kind: "claim_mismatch" });
    expect(planAnnounce(existing({ status: "ready" }), { claimSecret: "autre-jeton-xxxxxx" }, NOW))
      .toEqual({ kind: "claim_mismatch" });
  });

  it("entrant null contre un jeton enregistré → claim_mismatch", () => {
    expect(planAnnounce(existing(), { claimSecret: null }, NOW)).toEqual({ kind: "claim_mismatch" });
  });

  it("announced non expiré + jeton concordant → refresh (pas de re-notif)", () => {
    expect(planAnnounce(existing({ announceCount: 2 }), { claimSecret: CLAIM }, NOW))
      .toEqual({ kind: "refresh", nextAnnounceCount: 3 });
  });

  it("announced mais TTL dépassé → reopen (traité comme expiré, re-notif)", () => {
    const d = planAnnounce(existing({ expiresAtMs: NOW - 1 }), { claimSecret: CLAIM }, NOW);
    expect(d).toEqual({ kind: "reopen", nextAnnounceCount: 2, expiresAtMs: NOW + ENROLL_REQUEST_TTL_MS });
  });

  it("expired / rejected → reopen", () => {
    expect(planAnnounce(existing({ status: "expired" }), { claimSecret: CLAIM }, NOW).kind).toBe("reopen");
    expect(planAnnounce(existing({ status: "rejected" }), { claimSecret: CLAIM }, NOW).kind).toBe("reopen");
  });

  it("ready / consumed → already_provisioned (l'app doit poller, pas re-annoncer)", () => {
    expect(planAnnounce(existing({ status: "ready" }), { claimSecret: CLAIM }, NOW))
      .toEqual({ kind: "already_provisioned", status: "ready" });
    expect(planAnnounce(existing({ status: "consumed" }), { claimSecret: CLAIM }, NOW))
      .toEqual({ kind: "already_provisioned", status: "consumed" });
  });

  it("sans jeton enregistré, un entrant quelconque passe (pas d'usurpation possible encore)", () => {
    expect(planAnnounce(existing({ claimSecret: null }), { claimSecret: CLAIM }, NOW).kind).toBe("refresh");
  });
});
