import { describe, it, expect, vi } from "vitest";

// Même raison que la suite sœur : `lockPayQr.ts` importe `qrcode` depuis esm.sh (Deno), illisible
// par le loader ESM de Node. On stube pour que la suite charge sous Vitest.
vi.mock("../supabase/functions/_shared/lockPayQr.ts", () => ({
  qrPngBytes: async () => new Uint8Array([1, 2, 3]),
  dataUrlToBytes: () => new Uint8Array(),
}));

import {
  screenEnrollAttach,
  actionEnrollReject,
  actionEnrollConfirm,
  type EnrollDeps,
} from "../supabase/functions/_shared/telegramLockPayEnroll.ts";
import type { StaffMember } from "../supabase/functions/_shared/telegramCashScreens.ts";

const staff: StaffMember = {
  telegram_user_id: "123456",
  auth_user_id: "auth-1",
  id: "staff-1",
  name: "Direction",
  role: "direction",
  rank: 2,
  store: null,
  scope_store_code: null,
};

// Données fictives — aucun appareil réel, aucun IMEI, aucun secret.
const DEVICE_ID = "3f2a9c7b-1d4e-4a6b-8c9d-0e1f2a3b4c5d";

const homeRow = [{ text: "🏠 Accueil", callback_data: "nav:main" }];
const encoder = new TextEncoder();
const cbFits = (d: string) => encoder.encode(d).length <= 64;
const escapeHtml = (v: string) =>
  v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Fake Supabase routé par table :
 *  - `enrollment_request` : une ligne en mémoire (select/eq/maybeSingle) + update+eq+eq (gardé par statut) ;
 *  - `enroll_draft` : brouillon upserté (comme la suite sœur).
 * `update().eq().eq()` est « thenable » et n'applique le patch que si la garde de statut matche.
 */
function makeDb(opts?: {
  request?: Record<string, unknown> | null;
  draft?: Record<string, unknown> | null;
}) {
  const store = {
    request: (opts?.request ?? null) as Record<string, unknown> | null,
    draftStep: null as string | null,
    draft: (opts?.draft ?? null) as Record<string, unknown> | null,
  };

  function requestBuilder() {
    const b: Record<string, unknown> = {};
    b.select = () => b;
    b.maybeSingle = () => Promise.resolve({ data: store.request, error: null });
    b.update = (patch: Record<string, unknown>) => {
      const guards: Record<string, unknown> = {};
      const chain: Record<string, unknown> = {
        eq(col: string, val: unknown) {
          guards[col] = val;
          return chain;
        },
        then(resolve: (r: { error: null }) => void) {
          const row = store.request;
          const matches = row && Object.entries(guards).every(([c, v]) => row[c] === v);
          if (matches) store.request = { ...row, ...patch };
          resolve({ error: null });
        },
      };
      // `eq` peut être appelé plusieurs fois avant l'await.
      b.update = () => chain; // no-op si rappelé
      return chain;
    };
    b.eq = () => b;
    return b;
  }

  function draftBuilder() {
    const b: Record<string, unknown> = {};
    b.select = () => b;
    b.eq = () => b;
    b.maybeSingle = () =>
      Promise.resolve({ data: store.draft === null ? null : { draft: store.draft }, error: null });
    b.upsert = (row: { step: string; draft: Record<string, unknown> }) => {
      store.draftStep = row.step;
      store.draft = row.draft;
      return Promise.resolve({ error: null });
    };
    b.delete = () => ({ eq: () => Promise.resolve({ error: null }) });
    return b;
  }

  const supabase = {
    schema: () => ({
      from: (table: string) => (table === "enrollment_request" ? requestBuilder() : draftBuilder()),
    }),
  };
  return { supabase, store };
}

function baseDeps(supabase: unknown, overrides: Partial<EnrollDeps> = {}): EnrollDeps {
  return {
    supabase,
    functionsBaseUrl: "https://proj.supabase.co/functions/v1",
    operatorSecret: "op-secret",
    homeRow,
    cbFits,
    escapeHtml,
    ...overrides,
  };
}

describe("screenEnrollAttach — rattachement depuis la notif Direction", () => {
  it("file `announced` : amorce le brouillon (model_b) pour le staff qui tape et demande la réf", async () => {
    const { supabase, store } = makeDb({
      request: { status: "announced", model: "Samsung SM-A125F", android_release: "13", app_version: "0.1.0" },
    });
    const screen = await screenEnrollAttach(staff, DEVICE_ID, baseDeps(supabase));
    expect(store.draftStep).toBe("customer_ref");
    expect(store.draft).toMatchObject({
      device_id: DEVICE_ID,
      model: "Samsung SM-A125F",
      android_release: "13",
      app_version: "0.1.0",
      model_b: true,
    });
    expect(screen.text).toContain("Samsung SM-A125F");
    expect(screen.text).toContain("#LPE:customer_ref");
  });

  it("deviceId invalide : refus sans toucher au brouillon", async () => {
    const { supabase, store } = makeDb({ request: { status: "announced" } });
    const screen = await screenEnrollAttach(staff, "pas-un-uuid", baseDeps(supabase));
    expect(store.draftStep).toBeNull();
    expect(screen.text).toContain("invalide");
  });

  it("ligne absente : message neutre, aucun brouillon", async () => {
    const { supabase, store } = makeDb({ request: null });
    const screen = await screenEnrollAttach(staff, DEVICE_ID, baseDeps(supabase));
    expect(store.draftStep).toBeNull();
    expect(screen.text).toContain("plus en attente");
  });

  it("déjà `ready`/`consumed` : message « déjà rattaché », aucun brouillon", async () => {
    for (const status of ["ready", "consumed"]) {
      const { supabase, store } = makeDb({ request: { status } });
      const screen = await screenEnrollAttach(staff, DEVICE_ID, baseDeps(supabase));
      expect(store.draftStep).toBeNull();
      expect(screen.text).toContain("déjà");
    }
  });
});

describe("actionEnrollReject — ignore une file en attente", () => {
  it("passe `announced` → `rejected` (gardé par statut) et efface la config", async () => {
    const { supabase, store } = makeDb({ request: { device_id: DEVICE_ID, status: "announced", config: "stale" } });
    const screen = await actionEnrollReject(staff, DEVICE_ID, baseDeps(supabase));
    expect(store.request).toMatchObject({ status: "rejected", config: null });
    expect(screen.text).toContain("ignoré");
  });

  it("deviceId invalide : refus, aucune écriture", async () => {
    const { supabase, store } = makeDb({ request: { status: "announced" } });
    const screen = await actionEnrollReject(staff, "nope", baseDeps(supabase));
    expect(store.request).toMatchObject({ status: "announced" });
    expect(screen.text).toContain("invalide");
  });
});

describe("actionEnrollConfirm — branche modèle B", () => {
  const modelBDraft = {
    customer_ref: "DOSSIER-204",
    customer_name: "Client Démo",
    model: "Samsung SM-A125F",
    imei: "",
    total_price_xaf: 135000,
    installment_count: 3,
    device_id: DEVICE_ID,
    android_release: "13",
    app_version: "0.1.0",
    model_b: true,
  };

  it("écrit le PROV1 dans enrollment_request (announced → ready) et ne met jamais le secret en légende", async () => {
    const { supabase, store } = makeDb({
      request: { device_id: DEVICE_ID, status: "announced", config: null },
      draft: modelBDraft,
    });
    // On force le step confirm côté draft-store : le chargement lit store.draft.
    store.draftStep = "confirm";
    const payload = `LOCKPAY-PROV1|${DEVICE_ID}|server-secret|6|7,14,30`;
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ device_id: DEVICE_ID, payload, installments: [] }),
    });
    const result = await actionEnrollConfirm(staff, baseDeps(supabase, { fetchImpl }));

    expect(store.request).toMatchObject({ status: "ready", config: payload });
    expect(result.photo?.bytes).toBeInstanceOf(Uint8Array);
    expect(result.photo?.caption ?? "").not.toContain(DEVICE_ID);
    expect(result.photo?.caption ?? "").not.toContain("server-secret");
  });
});
