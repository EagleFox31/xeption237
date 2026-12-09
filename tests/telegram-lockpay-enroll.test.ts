import { describe, it, expect, vi } from "vitest";

// `lockPayQr.ts` importe `qrcode` depuis esm.sh (https:) → réservé à Deno, illisible par le loader
// ESM de Node. `telegramLockPayEnroll.ts` l'importe (pour `qrPngBytes`) ; on le stube ici pour que la
// suite charge sous Vitest. Le QR lui-même n'est pas l'objet du test (on vérifie le body envoyé à l'edge).
vi.mock("../supabase/functions/_shared/lockPayQr.ts", () => ({
  qrPngBytes: async () => new Uint8Array([1, 2, 3]),
  dataUrlToBytes: () => new Uint8Array(),
}));

import {
  screenEnrollStart,
  handleEnrollReply,
  actionEnrollConfirm,
  parseLpeTag,
  mapEnrollError,
  type EnrollDeps,
} from "../supabase/functions/_shared/telegramLockPayEnroll.ts";
import { DEVID_PAYLOAD_PREFIX } from "../supabase/functions/_shared/lockPayEnroll.ts";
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

// Données fictives — aucun appareil réel, aucun IMEI réel, aucun secret.
const DEVICE_ID = "3f2a9c7b-1d4e-4a6b-8c9d-0e1f2a3b4c5d";
const DEVID_QR = `${DEVID_PAYLOAD_PREFIX}|${DEVICE_ID}|Samsung SM-A125F|13|0.1.0`;

const homeRow = [{ text: "🏠 Accueil", callback_data: "nav:main" }];
const encoder = new TextEncoder();
const cbFits = (d: string) => encoder.encode(d).length <= 64;
const escapeHtml = (v: string) =>
  v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Fake Supabase, routé par table :
 *  - `enroll_draft` : un unique brouillon en mémoire (load/save/delete).
 *  - `device` : table d'appareils déjà enrôlés (défaut = aucun → l'enrôlement se poursuit normalement).
 * Couvre select+eq+maybeSingle, upsert, delete+eq.
 */
function makeDraftDb(initial?: {
  step?: string;
  draft?: Record<string, unknown>;
  /** Appareils déjà enrôlés, indexés par device_id (= lock_pay.device.id). */
  devices?: Record<string, { status: string }>;
}) {
  const store: {
    step: string | null;
    draft: Record<string, unknown> | null;
    devices: Record<string, { status: string }>;
    deleted: boolean;
  } = {
    step: initial?.step ?? null,
    draft: initial?.draft ?? null,
    devices: initial?.devices ?? {},
    deleted: false,
  };

  function draftBuilder() {
    const b: Record<string, unknown> = {};
    b.select = () => b;
    b.eq = () => b;
    b.maybeSingle = () =>
      Promise.resolve({ data: store.draft === null ? null : { draft: store.draft }, error: null });
    b.upsert = (row: { step: string; draft: Record<string, unknown> }) => {
      store.step = row.step;
      store.draft = row.draft;
      return Promise.resolve({ error: null });
    };
    b.delete = () => ({
      eq: () => {
        store.deleted = true;
        store.draft = null;
        store.step = null;
        return Promise.resolve({ error: null });
      },
    });
    return b;
  }

  function deviceBuilder() {
    let lookupId = "";
    const b: Record<string, unknown> = {};
    b.select = () => b;
    b.eq = (_col: string, val: string) => {
      lookupId = val;
      return b;
    };
    b.maybeSingle = () => {
      const dev = store.devices[lookupId];
      return Promise.resolve({ data: dev ? { status: dev.status } : null, error: null });
    };
    return b;
  }

  const supabase = {
    schema: () => ({
      from: (table: string) => (table === "device" ? deviceBuilder() : draftBuilder()),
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

describe("parseLpeTag", () => {
  it("route l'étape identity (nouveau flux 2 scans)", () => {
    expect(parseLpeTag("Collez le QR…\n\n#LPE:identity")).toBe("identity");
  });
  it("route les étapes texte existantes", () => {
    expect(parseLpeTag("x\n#LPE:customer_name")).toBe("customer_name");
    expect(parseLpeTag("x\n#LPE:total")).toBe("total");
  });
  it("renvoie null hors tag", () => {
    expect(parseLpeTag("bonjour")).toBeNull();
  });
});

describe("screenEnrollStart — démarre par l'identité de l'appareil", () => {
  it("initialise le brouillon à l'étape identity et invite à scanner le QR", async () => {
    const { supabase, store } = makeDraftDb();
    const screen = await screenEnrollStart(staff, baseDeps(supabase));
    expect(store.step).toBe("identity");
    expect(store.draft).toEqual({});
    expect(screen.text).toContain("#LPE:identity");
    expect(screen.text).toContain("LOCKPAY-DEVID1");
    expect((screen.reply_markup as { force_reply?: boolean }).force_reply).toBe(true);
  });
});

describe("handleEnrollReply — étape identity", () => {
  it("un QR DEVID1 valide pré-remplit model + deviceId (verbatim) et passe au nom client", async () => {
    const { supabase, store } = makeDraftDb({ step: "identity", draft: {} });
    const screen = await handleEnrollReply(staff, "identity", DEVID_QR, baseDeps(supabase));
    expect(store.step).toBe("customer_name");
    expect(store.draft).toMatchObject({
      device_id: DEVICE_ID,
      model: "Samsung SM-A125F",
      android_release: "13",
      app_version: "0.1.0",
    });
    expect(screen.text).toContain("Samsung SM-A125F");
    expect(screen.text).toContain("#LPE:customer_name");
  });

  it("« - » bascule en saisie manuelle (aucun model pré-rempli)", async () => {
    const { supabase, store } = makeDraftDb({ step: "identity", draft: {} });
    const screen = await handleEnrollReply(staff, "identity", "-", baseDeps(supabase));
    expect(store.step).toBe("customer_name");
    expect(store.draft).toEqual({});
    expect(screen.text).toContain("#LPE:customer_name");
  });

  it("un payload non reconnu redemande l'identité sans avancer", async () => {
    const { supabase, store } = makeDraftDb({ step: "identity", draft: {} });
    const screen = await handleEnrollReply(staff, "identity", "coucou", baseDeps(supabase));
    expect(store.step).toBe("identity");
    expect(screen.text).toContain("non reconnu");
    expect(screen.text).toContain("#LPE:identity");
  });

  it("re-scan d'un appareil DÉJÀ enrôlé → écran MàJ (bouton télécharger) sans ré-enrôler", async () => {
    const { supabase, store } = makeDraftDb({
      step: "identity",
      draft: {},
      devices: { [DEVICE_ID]: { status: "active" } },
    });
    const screen = await handleEnrollReply(staff, "identity", DEVID_QR, baseDeps(supabase));
    // Pas de progression vers customer_name : le brouillon est supprimé.
    expect(store.deleted).toBe(true);
    expect(store.draft).toBeNull();
    expect(screen.text).toContain("déjà enrôlé");
    expect(screen.text).toContain("Samsung SM-A125F");
    const keyboard = (screen.reply_markup as { inline_keyboard?: { callback_data?: string }[][] })
      .inline_keyboard;
    const flat = (keyboard ?? []).flat();
    expect(flat.some((b) => b.callback_data === "nav:lp_app")).toBe(true);
  });
});

describe("handleEnrollReply — model-skip après scan", () => {
  it("si le modèle vient du scan, l'étape nom enchaîne directement sur l'IMEI", async () => {
    const { supabase, store } = makeDraftDb({
      step: "customer_name",
      draft: { device_id: DEVICE_ID, model: "Samsung SM-A125F" },
    });
    const screen = await handleEnrollReply(staff, "customer_name", "Alain Mballa", baseDeps(supabase));
    expect(store.step).toBe("imei");
    expect(store.draft).toMatchObject({ customer_name: "Alain Mballa", model: "Samsung SM-A125F" });
    expect(screen.text).toContain("IMEI");
    expect(screen.text).toContain("#LPE:imei");
  });

  it("sans modèle (flux manuel), l'étape nom demande le modèle", async () => {
    const { supabase, store } = makeDraftDb({
      step: "customer_name",
      draft: {},
    });
    const screen = await handleEnrollReply(staff, "customer_name", "Alain Mballa", baseDeps(supabase));
    expect(store.step).toBe("model");
    expect(screen.text).toContain("Modèle");
    expect(screen.text).toContain("#LPE:model");
  });
});

describe("actionEnrollConfirm — transmet le deviceId verbatim à l'edge", () => {
  const fullDraft = {
    customer_name: "Alain Mballa",
    model: "Samsung SM-A125F",
    imei: "",
    total_price_xaf: 135000,
    installment_count: 3,
    device_id: DEVICE_ID,
    android_release: "13",
    app_version: "0.1.0",
  };

  it("POST enroll_device avec device_id/android_release/app_version du scan", async () => {
    const { supabase } = makeDraftDb({ step: "confirm", draft: fullDraft });
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ device_id: DEVICE_ID, payload: `LOCKPAY-PROV1|${DEVICE_ID}|sek|6|7,14,30`, installments: [] }),
    });
    const result = await actionEnrollConfirm(staff, baseDeps(supabase, { fetchImpl }));

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://proj.supabase.co/functions/v1/enroll_device");
    const sent = JSON.parse(init.body);
    expect(sent).toMatchObject({
      device_id: DEVICE_ID,
      android_release: "13",
      app_version: "0.1.0",
      model: "Samsung SM-A125F",
      total_price_xaf: 135000,
      installment_count: 3,
    });
    // La réf client n'est plus transmise : la base la génère (DEFAULT séquentiel LPE-####).
    expect(sent.customer_ref).toBeUndefined();
    // Un QR doit être produit (secret dans les pixels, jamais en légende).
    expect(result.photo?.bytes).toBeInstanceOf(Uint8Array);
    expect(result.photo?.caption ?? "").not.toContain(DEVICE_ID);
  });

  it("flux manuel : device_id absent du body (l'edge en génère un)", async () => {
    const manualDraft = { ...fullDraft };
    delete (manualDraft as Record<string, unknown>).device_id;
    delete (manualDraft as Record<string, unknown>).android_release;
    delete (manualDraft as Record<string, unknown>).app_version;
    const { supabase } = makeDraftDb({ step: "confirm", draft: manualDraft });
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ device_id: "server-generated", payload: `LOCKPAY-PROV1|x|sek|6|7`, installments: [] }),
    });
    await actionEnrollConfirm(staff, baseDeps(supabase, { fetchImpl }));
    const sent = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(sent.device_id).toBeUndefined();
    expect(sent.android_release).toBeUndefined();
  });

  it("mappe device_id_invalid vers un message de rescan", () => {
    expect(mapEnrollError(400, "device_id_invalid")).toContain("Rescannez");
  });
});
