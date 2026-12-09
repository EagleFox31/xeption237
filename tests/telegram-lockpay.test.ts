import { describe, it, expect, vi } from "vitest";
import {
  screenLockPayDevices,
  screenLockPayDevice,
  screenLockPayUnlockMode,
  actionGenerateUnlockCode,
  actionNotifyDeviceUnlock,
  unlockActionRows,
  screenLockPayBlockConfirm,
  actionLockPayBlock,
  screenLockPayMarkPaidConfirm,
  actionLockPayMarkPaid,
  screenLockPayMarkPaidAmountPrompt,
  handleLockPayAmountReply,
  parseLppTag,
  LPP_TAG_PREFIX,
  mapUnlockError,
  durationButtons,
  maskImei,
  formatXaf,
  type LockPayDeps
} from "../supabase/functions/_shared/telegramLockPay.ts";
import { DEFAULT_ALLOWED_DURATIONS } from "../supabase/functions/_shared/lockPayCode.ts";
import type { StaffMember } from "../supabase/functions/_shared/telegramCashScreens.ts";

const staff: StaffMember = {
  telegram_user_id: "123456",
  auth_user_id: "auth-1",
  id: "staff-1",
  name: "Direction",
  role: "direction",
  rank: 2,
  store: null,
  scope_store_code: null
};

const homeRow = [{ text: "🏠 Accueil", callback_data: "nav:main" }];
const encoder = new TextEncoder();
const cbFits = (d: string) => encoder.encode(d).length <= 64;
const escapeHtml = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Résout `value` à la fin de la chaîne, chaque méthode intermédiaire se retournant elle-même. */
function chain(value: unknown, methods: string[]) {
  const obj: Record<string, unknown> = {};
  const terminal = methods[methods.length - 1];
  for (const m of methods) {
    obj[m] = vi.fn().mockImplementation(() => (m === terminal ? Promise.resolve(value) : obj));
  }
  return obj;
}

function baseDeps(supabase: unknown, overrides: Partial<LockPayDeps> = {}): LockPayDeps {
  return {
    supabase,
    functionsBaseUrl: "https://proj.supabase.co/functions/v1",
    operatorSecret: "op-secret",
    homeRow,
    cbFits,
    escapeHtml,
    ...overrides
  };
}

describe("telegramLockPay — helpers purs", () => {
  it("maskImei ne montre que les 4 derniers chiffres", () => {
    expect(maskImei("356938035643809")).toBe("…3809");
    expect(maskImei(null)).toBe("");
    expect(maskImei("12")).toBe("12");
  });

  it("formatXaf formate en français et tolère les null", () => {
    // Intl.NumberFormat('fr-FR') insère une espace fine insécable (U+202F), pas un espace ASCII.
    const expected = new Intl.NumberFormat("fr-FR").format(45000) + " FCFA";
    expect(formatXaf(45000)).toBe(expected);
    expect(formatXaf("45000")).toBe(expected);
    expect(formatXaf(null)).toBe("—");
  });

  it("durationButtons dérive des durées autorisées (jamais hardcodé)", () => {
    const btns = durationButtons("dev-1", cbFits);
    expect(btns.map((b) => b.text)).toEqual(DEFAULT_ALLOWED_DURATIONS.map((d) => `${d} j`));
    expect(btns[0].callback_data).toBe(`nav:lp_gen:dev-1:${DEFAULT_ALLOWED_DURATIONS[0]}`);
  });

  it("durationButtons route vers lp_push quand on choisit le mode à distance", () => {
    const btns = durationButtons("dev-1", cbFits, "lp_push");
    expect(btns[0].callback_data).toBe(`nav:lp_push:dev-1:${DEFAULT_ALLOWED_DURATIONS[0]}`);
  });

  it("unlockActionRows propose exactement 2 modes (distant + code)", () => {
    const rows = unlockActionRows("dev-1", cbFits);
    expect(rows).toHaveLength(2);
    expect(rows[0][0].callback_data).toBe("nav:lp_unlock:dev-1:r");
    expect(rows[1][0].callback_data).toBe("nav:lp_unlock:dev-1:c");
  });

  it("mapUnlockError traduit les codes connus", () => {
    expect(mapUnlockError(409, "device_settled")).toContain("soldé");
    expect(mapUnlockError(404, "device_not_found")).toContain("introuvable");
    expect(mapUnlockError(401, "unauthorized")).toContain("authentification");
    expect(mapUnlockError(500, "server_misconfigured")).toContain("mal configuré");
    expect(mapUnlockError(500)).toContain("indisponible");
  });
});

describe("screenLockPayDevices", () => {
  it("liste les appareils actifs avec un bouton par appareil", async () => {
    const rows = [
      { id: "dev-1", customer_name: "Client A", model: "Galaxy A14", imei: "356938035643809", status: "locked" },
      { id: "dev-2", customer_name: null, model: "iPhone 11", imei: null, status: "active" }
    ];
    const supabase = { schema: vi.fn().mockReturnValue({ from: vi.fn().mockReturnValue(chain({ data: rows, error: null }, ["select", "in", "order", "limit"])) }) };

    const screen = await screenLockPayDevices(staff, baseDeps(supabase));
    expect(screen.text).toContain("Galaxy A14");
    expect(screen.text).toContain("Client A");
    expect(screen.text).toContain("…3809");
    const kb = screen.reply_markup.inline_keyboard!;
    // L'écran commence par une action « Enrôler » puis « Télécharger l'app » ; les boutons appareil
    // suivent (un par appareil). On matche par callback_data pour rester robuste à l'ordre des en-têtes.
    expect(kb[0][0].callback_data).toBe("nav:lp_enroll");
    const deviceCbs = kb.flat().map((b) => b.callback_data);
    expect(deviceCbs).toContain("nav:lp_dev:dev-1");
    expect(deviceCbs).toContain("nav:lp_dev:dev-2");
  });

  it("affiche un message vide quand aucun appareil", async () => {
    const supabase = { schema: vi.fn().mockReturnValue({ from: vi.fn().mockReturnValue(chain({ data: [], error: null }, ["select", "in", "order", "limit"])) }) };
    const screen = await screenLockPayDevices(staff, baseDeps(supabase));
    expect(screen.text).toContain("Aucun appareil actif");
  });

  it("dégrade proprement si le service est indisponible", async () => {
    const screen = await screenLockPayDevices(staff, baseDeps(null));
    expect(screen.text).toContain("Service indisponible");
  });
});

describe("screenLockPayDevice", () => {
  it("affiche la fiche + prochaine échéance + 2 modes de déblocage", async () => {
    const device = { id: "dev-1", customer_name: "Client A", model: "Galaxy A14", imei: "356938035643809", status: "locked" };
    const inst = { due_date: "2026-12-15", amount_due_xaf: 45000, paid_at: null };
    const from = vi.fn((table: string) =>
      table === "device"
        ? chain({ data: device, error: null }, ["select", "eq", "maybeSingle"])
        : chain({ data: inst, error: null }, ["select", "eq", "is", "order", "limit", "maybeSingle"])
    );
    const supabase = { schema: vi.fn().mockReturnValue({ from }) };

    const screen = await screenLockPayDevice(staff, "dev-1", baseDeps(supabase));
    expect(screen.text).toContain("Galaxy A14");
    expect(screen.text).toContain("2026-12-15");
    expect(screen.text.replace(/\s/g, "")).toContain("45000FCFA");
    const cbs = screen.reply_markup.inline_keyboard!.flat().map((b) => b.callback_data);
    expect(cbs).toContain("nav:lp_unlock:dev-1:r");
    expect(cbs).toContain("nav:lp_unlock:dev-1:c");
  });

  it("refuse un appareil soldé", async () => {
    const device = { id: "dev-9", customer_name: null, model: "Pixel 6", imei: null, status: "settled" };
    const from = vi.fn(() => chain({ data: device, error: null }, ["select", "eq", "maybeSingle"]));
    const supabase = { schema: vi.fn().mockReturnValue({ from }) };
    const screen = await screenLockPayDevice(staff, "dev-9", baseDeps(supabase));
    expect(screen.text).toContain("soldé");
  });

  it("gère un appareil introuvable", async () => {
    const from = vi.fn(() => chain({ data: null, error: null }, ["select", "eq", "maybeSingle"]));
    const supabase = { schema: vi.fn().mockReturnValue({ from }) };
    const screen = await screenLockPayDevice(staff, "ghost", baseDeps(supabase));
    expect(screen.text).toContain("introuvable");
  });
});

describe("actionGenerateUnlockCode", () => {
  const duration = DEFAULT_ALLOWED_DURATIONS[0];

  it("POST vers generate_unlock_code avec le secret opérateur et affiche le code", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ code: "01234567", duration_days: duration, covered_until_day: 20000, expires_on: "2026-12-20", digits: 8 })
    });
    const screen = await actionGenerateUnlockCode(staff, "dev-1", duration, baseDeps(null, { fetchImpl }));

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://proj.supabase.co/functions/v1/generate_unlock_code");
    expect(init.headers["x-lock-pay-secret"]).toBe("op-secret");
    const sent = JSON.parse(init.body);
    expect(sent).toMatchObject({ device_id: "dev-1", duration_days: duration, issued_by: "staff-1", channel: "call" });
    expect(screen.text).toContain("01234567");
    expect(screen.text).toContain("2026-12-20");
  });

  it("ne journalise jamais le code en clair", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true, status: 200,
      json: async () => ({ code: "98765432", duration_days: duration, covered_until_day: 1, expires_on: "2026-12-20", digits: 8 })
    });
    await actionGenerateUnlockCode(staff, "dev-1", duration, baseDeps(null, { fetchImpl }));
    const logged = [...spy.mock.calls, ...errSpy.mock.calls].flat().join(" ");
    expect(logged).not.toContain("98765432");
    spy.mockRestore();
    errSpy.mockRestore();
  });

  it("mappe une erreur device_settled de l'endpoint", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false, status: 409, json: async () => ({ error: "device_settled" })
    });
    const screen = await actionGenerateUnlockCode(staff, "dev-1", duration, baseDeps(null, { fetchImpl }));
    expect(screen.text).toContain("soldé");
  });

  it("refuse une durée non autorisée sans appeler l'endpoint", async () => {
    const fetchImpl = vi.fn();
    const screen = await actionGenerateUnlockCode(staff, "dev-1", 999, baseDeps(null, { fetchImpl }));
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(screen.text).toContain("Durée non autorisée");
  });

  it("gère un secret opérateur absent (service non configuré)", async () => {
    const fetchImpl = vi.fn();
    const screen = await actionGenerateUnlockCode(staff, "dev-1", duration, baseDeps(null, { fetchImpl, operatorSecret: "" }));
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(screen.text).toContain("non configuré");
  });

  it("gère une panne réseau sans fuiter de détail", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("ECONNRESET"));
    const screen = await actionGenerateUnlockCode(staff, "dev-1", duration, baseDeps(null, { fetchImpl }));
    expect(screen.text).toContain("injoignable");
    expect(screen.text).not.toContain("ECONNRESET");
  });
});

describe("screenLockPayUnlockMode", () => {
  it("mode distant : explique le push et route les durées vers lp_push", () => {
    const screen = screenLockPayUnlockMode(staff, "dev-1", "r", baseDeps(null));
    expect(screen.text).toContain("distance");
    const firstBtn = screen.reply_markup.inline_keyboard![0][0];
    expect(firstBtn.callback_data).toBe(`nav:lp_push:dev-1:${DEFAULT_ALLOWED_DURATIONS[0]}`);
  });

  it("mode code : parle de hors ligne et route les durées vers lp_gen", () => {
    const screen = screenLockPayUnlockMode(staff, "dev-1", "c", baseDeps(null));
    expect(screen.text.toLowerCase()).toContain("hors ligne");
    const firstBtn = screen.reply_markup.inline_keyboard![0][0];
    expect(firstBtn.callback_data).toBe(`nav:lp_gen:dev-1:${DEFAULT_ALLOWED_DURATIONS[0]}`);
  });

  it("appareil manquant → message d'erreur", () => {
    const screen = screenLockPayUnlockMode(staff, "", "r", baseDeps(null));
    expect(screen.text).toContain("manquant");
  });
});

describe("actionNotifyDeviceUnlock", () => {
  const duration = DEFAULT_ALLOWED_DURATIONS[0];

  it("POST vers notify_device (action unlock) et confirme le push envoyé", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        code: "01234567", duration_days: duration, covered_until_day: 20000,
        expires_on: "2026-12-20", digits: 8, push: { attempted: true, ok: true }
      })
    });
    const screen = await actionNotifyDeviceUnlock(staff, "dev-1", duration, baseDeps(null, { fetchImpl }));

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://proj.supabase.co/functions/v1/notify_device");
    expect(init.headers["x-lock-pay-secret"]).toBe("op-secret");
    const sent = JSON.parse(init.body);
    expect(sent).toMatchObject({ action: "unlock", device_id: "dev-1", duration_days: duration, issued_by: "staff-1", channel: "call" });
    expect(screen.text).toContain("envoyé");
    expect(screen.text).toContain("01234567"); // code de repli toujours affiché
  });

  it("push sans jeton : invite à dicter le code (repli)", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true, status: 200,
      json: async () => ({ code: "55556666", duration_days: duration, expires_on: "2026-12-20", digits: 8, push: { attempted: true, ok: false, no_token: true } })
    });
    const screen = await actionNotifyDeviceUnlock(staff, "dev-1", duration, baseDeps(null, { fetchImpl }));
    expect(screen.text.toLowerCase()).toContain("dictez le code");
    expect(screen.text).toContain("55556666");
  });

  it("ne journalise jamais le code en clair", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true, status: 200,
      json: async () => ({ code: "98765432", duration_days: duration, expires_on: "2026-12-20", digits: 8, push: { ok: true } })
    });
    await actionNotifyDeviceUnlock(staff, "dev-1", duration, baseDeps(null, { fetchImpl }));
    const logged = [...spy.mock.calls, ...errSpy.mock.calls].flat().join(" ");
    expect(logged).not.toContain("98765432");
    spy.mockRestore();
    errSpy.mockRestore();
  });

  it("mappe une erreur device_settled de l'endpoint", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: "device_settled" }) });
    const screen = await actionNotifyDeviceUnlock(staff, "dev-1", duration, baseDeps(null, { fetchImpl }));
    expect(screen.text).toContain("soldé");
  });

  it("refuse une durée non autorisée sans appeler l'endpoint", async () => {
    const fetchImpl = vi.fn();
    const screen = await actionNotifyDeviceUnlock(staff, "dev-1", 999, baseDeps(null, { fetchImpl }));
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(screen.text).toContain("Durée non autorisée");
  });

  it("gère une panne réseau sans fuiter de détail", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("ECONNRESET"));
    const screen = await actionNotifyDeviceUnlock(staff, "dev-1", duration, baseDeps(null, { fetchImpl }));
    expect(screen.text).toContain("injoignable");
    expect(screen.text).not.toContain("ECONNRESET");
  });
});

// ── Fake Supabase flexible : plusieurs accès à la même table avec des chaînes différentes ──
// (le helper `chain` ci-dessus ne couvre qu'une seule chaîne terminale ; bloquer/encaisser en
//  enchaînent plusieurs — select+maybeSingle, update+select, insert, select liste — d'où ce fake.)
interface FakeConfig {
  device?: Record<string, unknown> | null;
  deviceError?: unknown;
  deviceUpdateError?: unknown;
  installment?: Record<string, unknown> | null;
  installmentError?: unknown;
  installmentAll?: Array<Record<string, unknown>>;
  upRows?: Array<Record<string, unknown>> | null; // null = aucune ligne mise à jour (déjà payée)
}

function makeDb(config: FakeConfig) {
  const audits: Array<Record<string, unknown>> = [];
  const payments: Array<Record<string, unknown>> = [];
  const deviceUpdates: Array<Record<string, unknown>> = [];
  const installmentUpdates: Array<Record<string, unknown>> = [];

  function resolve(table: string, ops: Array<{ m: string; args: unknown[] }>) {
    const names = ops.map((o) => o.m);
    const argOf = (m: string) => ops.find((o) => o.m === m)?.args[0] as Record<string, unknown>;
    if (table === "device_audit" && names.includes("insert")) {
      audits.push(argOf("insert"));
      return { error: null };
    }
    if (table === "payment" && names.includes("insert")) {
      payments.push(argOf("insert"));
      return { error: null };
    }
    if (table === "device") {
      if (names.includes("update")) {
        deviceUpdates.push(argOf("update"));
        return { error: config.deviceUpdateError ?? null };
      }
      return { data: config.device ?? null, error: config.deviceError ?? null };
    }
    if (table === "installment") {
      if (names.includes("update")) {
        installmentUpdates.push(argOf("update"));
        return { data: config.upRows === null ? [] : config.upRows ?? [{ id: "i1" }], error: null };
      }
      if (names.includes("maybeSingle")) {
        return { data: config.installment ?? null, error: config.installmentError ?? null };
      }
      return { data: config.installmentAll ?? [], error: null };
    }
    return { data: null, error: null };
  }

  function builder(table: string) {
    const ops: Array<{ m: string; args: unknown[] }> = [];
    const b: Record<string, unknown> = {};
    for (const m of ["select", "insert", "update", "eq", "is", "order", "limit"]) {
      b[m] = (...args: unknown[]) => {
        ops.push({ m, args });
        return b;
      };
    }
    b.maybeSingle = (...args: unknown[]) => {
      ops.push({ m: "maybeSingle", args });
      return Promise.resolve(resolve(table, ops));
    };
    // Builder thenable : un `await` direct (sans maybeSingle) résout le résultat liste.
    b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) =>
      Promise.resolve(resolve(table, ops)).then(onF, onR);
    return b;
  }

  const supabase = { schema: () => ({ from: (table: string) => builder(table) }) };
  return { supabase, audits, payments, deviceUpdates, installmentUpdates };
}

describe("screenLockPayBlockConfirm", () => {
  it("propose la confirmation pour un appareil actif", async () => {
    const { supabase } = makeDb({ device: { id: "dev-1", customer_name: "Client A", model: "Galaxy A14", status: "active" } });
    const screen = await screenLockPayBlockConfirm(staff, "dev-1", baseDeps(supabase));
    const flat = screen.reply_markup.inline_keyboard!.flat();
    expect(flat.some((b) => b.callback_data === "nav:lp_blockc:dev-1")).toBe(true);
    expect(screen.text).toContain("Bloquer");
  });

  it("signale un appareil déjà verrouillé (pas de bouton de confirmation)", async () => {
    const { supabase } = makeDb({ device: { id: "dev-1", model: "Galaxy A14", status: "locked" } });
    const screen = await screenLockPayBlockConfirm(staff, "dev-1", baseDeps(supabase));
    expect(screen.text).toContain("déjà verrouillé");
    expect(screen.reply_markup.inline_keyboard!.flat().some((b) => b.callback_data?.startsWith("nav:lp_blockc"))).toBe(false);
  });

  it("refuse un appareil soldé", async () => {
    const { supabase } = makeDb({ device: { id: "dev-1", model: "Pixel 6", status: "settled" } });
    const screen = await screenLockPayBlockConfirm(staff, "dev-1", baseDeps(supabase));
    expect(screen.text).toContain("soldé");
  });
});

describe("actionLockPayBlock", () => {
  it("verrouille un appareil actif et trace l'audit", async () => {
    const db = makeDb({ device: { id: "dev-1", model: "Galaxy A14", status: "active" } });
    const screen = await actionLockPayBlock(staff, "dev-1", baseDeps(db.supabase));
    expect(db.deviceUpdates[0]).toMatchObject({ status: "locked" });
    expect(db.audits[0]).toMatchObject({
      action: "block",
      previous_status: "active",
      new_status: "locked",
      actor_staff_id: "staff-1",
      actor_name: "Direction"
    });
    expect(screen.text).toContain("verrouillé");
  });

  it("idempotent : un appareil déjà verrouillé n'est pas re-mis à jour", async () => {
    const db = makeDb({ device: { id: "dev-1", model: "Galaxy A14", status: "locked" } });
    const screen = await actionLockPayBlock(staff, "dev-1", baseDeps(db.supabase));
    expect(db.deviceUpdates).toHaveLength(0);
    expect(db.audits).toHaveLength(0);
    expect(screen.text).toContain("déjà verrouillé");
  });

  it("refuse de bloquer un appareil soldé", async () => {
    const db = makeDb({ device: { id: "dev-1", model: "Pixel 6", status: "settled" } });
    const screen = await actionLockPayBlock(staff, "dev-1", baseDeps(db.supabase));
    expect(db.deviceUpdates).toHaveLength(0);
    expect(screen.text).toContain("soldé");
  });
});

describe("screenLockPayMarkPaidConfirm", () => {
  it("propose la confirmation d'encaissement avec le montant", async () => {
    const { supabase } = makeDb({ installment: { id: "i1", device_id: "dev-1", due_date: "2026-12-15", amount_due_xaf: 45000, paid_at: null } });
    const screen = await screenLockPayMarkPaidConfirm(staff, "i1", baseDeps(supabase));
    expect(screen.reply_markup.inline_keyboard!.flat().some((b) => b.callback_data === "nav:lp_payc:i1")).toBe(true);
    expect(screen.text.replace(/\s/g, "")).toContain("45000FCFA");
  });

  it("signale une échéance déjà encaissée", async () => {
    const { supabase } = makeDb({ installment: { id: "i1", device_id: "dev-1", due_date: "2026-11-15", amount_due_xaf: 45000, paid_at: "2026-11-16T10:00:00Z" } });
    const screen = await screenLockPayMarkPaidConfirm(staff, "i1", baseDeps(supabase));
    expect(screen.text).toContain("déjà encaissée");
    expect(screen.reply_markup.inline_keyboard!.flat().some((b) => b.callback_data?.startsWith("nav:lp_payc"))).toBe(false);
  });
});

describe("actionLockPayMarkPaid", () => {
  const target = { id: "i1", device_id: "dev-1", due_date: "2026-11-15", amount_due_xaf: 45000, paid_at: null };

  it("encaisse, insère le paiement et réactive un appareil verrouillé sans retard restant", async () => {
    const db = makeDb({
      installment: target,
      device: { status: "locked", model: "Galaxy A14" },
      // Après paiement : il reste une échéance future impayée (pas en retard) → réactivation.
      installmentAll: [
        { due_date: "2026-11-15", amount_due_xaf: 45000, paid_at: "2026-11-16T10:00:00Z" },
        { due_date: "2099-01-01", amount_due_xaf: 45000, paid_at: null },
      ]
    });
    const screen = await actionLockPayMarkPaid(staff, "i1", baseDeps(db.supabase));
    expect(db.payments[0]).toMatchObject({ device_id: "dev-1", installment_id: "i1", amount_xaf: 45000 });
    expect(db.audits.some((a) => a.action === "payment")).toBe(true);
    expect(db.deviceUpdates[0]).toMatchObject({ status: "active" });
    expect(db.audits.some((a) => a.action === "reactivate")).toBe(true);
    expect(screen.text).toContain("réactivé");
    // Appareil non soldé → déblocage proratisé (45000/90000 × 60 j = 30 j → palier 30).
    const cbs = screen.reply_markup.inline_keyboard!.flat().map((b) => b.callback_data);
    expect(cbs).toContain("nav:lp_push:dev-1:30");
    expect(cbs).toContain("nav:lp_gen:dev-1:30");
  });

  it("solde le crédit quand plus aucune échéance n'est impayée", async () => {
    const db = makeDb({
      installment: target,
      device: { status: "locked", model: "Galaxy A14" },
      installmentAll: [{ due_date: "2026-11-15", paid_at: "2026-11-16T10:00:00Z" }]
    });
    const screen = await actionLockPayMarkPaid(staff, "i1", baseDeps(db.supabase));
    expect(db.deviceUpdates[0]).toMatchObject({ status: "settled" });
    expect(db.audits.some((a) => a.action === "settle")).toBe(true);
    expect(screen.text).toContain("soldé");
    // Crédit soldé → l'app ne bloque plus : pas de boutons de déblocage.
    const cbs = screen.reply_markup.inline_keyboard!.flat().map((b) => b.callback_data);
    expect(cbs.some((c) => c?.startsWith("nav:lp_unlock"))).toBe(false);
  });

  it("laisse le statut inchangé s'il reste une échéance en retard", async () => {
    const db = makeDb({
      installment: target,
      device: { status: "locked", model: "Galaxy A14" },
      // Une échéance passée toujours impayée → encore en retard → pas de réactivation.
      installmentAll: [{ due_date: "2020-01-01", paid_at: null }]
    });
    const screen = await actionLockPayMarkPaid(staff, "i1", baseDeps(db.supabase));
    expect(db.payments).toHaveLength(1);
    expect(db.deviceUpdates).toHaveLength(0);
    expect(db.audits.some((a) => a.action === "reactivate" || a.action === "settle")).toBe(false);
    expect(screen.text).not.toContain("réactivé");
  });

  it("idempotent : une échéance déjà encaissée n'insère pas de second paiement", async () => {
    const db = makeDb({ installment: target, upRows: null });
    const screen = await actionLockPayMarkPaid(staff, "i1", baseDeps(db.supabase));
    expect(db.payments).toHaveLength(0);
    expect(db.audits).toHaveLength(0);
    expect(screen.text).toContain("déjà encaissée");
  });

  it("prorata : les boutons de déblocage portent la durée dérivée du montant payé", async () => {
    // Montant payé 14000 sur un crédit de 14000 + 46000 = 60000 FCFA, 2 échéances → 60 j.
    // 14000/60000 × 60 = 14 j → palier 14. Une échéance future reste impayée → non soldé.
    const db = makeDb({
      installment: { id: "i1", device_id: "dev-1", due_date: "2026-11-15", amount_due_xaf: 14000, paid_at: null },
      device: { status: "locked", model: "Galaxy A14" },
      installmentAll: [
        { due_date: "2026-11-15", amount_due_xaf: 14000, paid_at: "2026-11-16T10:00:00Z" },
        { due_date: "2099-01-01", amount_due_xaf: 46000, paid_at: null },
      ],
    });
    const screen = await actionLockPayMarkPaid(staff, "i1", baseDeps(db.supabase));
    const cbs = screen.reply_markup.inline_keyboard!.flat().map((b) => b.callback_data);
    expect(cbs).toContain("nav:lp_push:dev-1:14");
    expect(cbs).toContain("nav:lp_gen:dev-1:14");
    // Repli manuel vers la fiche appareil pour ajuster la durée.
    expect(cbs).toContain("nav:lp_dev:dev-1");
    expect(screen.text).toContain("14 j");
  });
});

describe("parseLppTag — tag caché du prompt de montant", () => {
  it("extrait l'id d'échéance (UUID) en fin de texte", () => {
    const id = "a1b2c3d4-5678-90ab-cdef-1234567890ab";
    expect(parseLppTag(`Montant encaissé\n\n${LPP_TAG_PREFIX}${id}`)).toBe(id);
  });
  it("renvoie null sans tag", () => {
    expect(parseLppTag("texte libre")).toBeNull();
    expect(parseLppTag("")).toBeNull();
  });
});

describe("screenLockPayMarkPaidConfirm — saisie montant libre", () => {
  it("expose le bouton « Saisir un autre montant »", async () => {
    const { supabase } = makeDb({ installment: { id: "i1", device_id: "dev-1", due_date: "2026-12-15", amount_due_xaf: 45000, amount_paid_xaf: 0, paid_at: null } });
    const screen = await screenLockPayMarkPaidConfirm(staff, "i1", baseDeps(supabase));
    const cbs = screen.reply_markup.inline_keyboard!.flat().map((b) => b.callback_data);
    expect(cbs).toContain("nav:lp_payx:i1");
  });

  it("affiche le reste dû quand un acompte a déjà été encaissé", async () => {
    const { supabase } = makeDb({ installment: { id: "i1", device_id: "dev-1", due_date: "2026-12-15", amount_due_xaf: 45000, amount_paid_xaf: 20000, paid_at: null } });
    const screen = await screenLockPayMarkPaidConfirm(staff, "i1", baseDeps(supabase));
    expect(screen.text.replace(/\s/g, "")).toContain("25000FCFA"); // reste 45000 − 20000
    const labels = screen.reply_markup.inline_keyboard!.flat().map((b) => b.text);
    expect(labels.some((t) => t?.includes("reste") || t?.includes("Régler le reste"))).toBe(true);
  });
});

describe("handleLockPayAmountReply — encaissement d'un montant libre", () => {
  it("rejette un montant invalide en renvoyant un prompt force_reply", async () => {
    const screen = await handleLockPayAmountReply(staff, "i1", "zéro", baseDeps(null));
    expect(screen.text).toContain("invalide");
    expect((screen.reply_markup as Record<string, unknown>).force_reply).toBe(true);
    expect(screen.text).toContain(`${LPP_TAG_PREFIX}i1`);
  });

  it("acompte partiel : trace le paiement, cumule amount_paid_xaf, laisse l'échéance ouverte", async () => {
    const db = makeDb({
      installment: { id: "i1", device_id: "dev-1", due_date: "2026-11-15", amount_due_xaf: 45000, amount_paid_xaf: 0, paid_at: null },
      device: { status: "locked", model: "Galaxy A14" },
      // L'échéance reste impayée après un acompte → toujours en retard (même date passée).
      installmentAll: [{ due_date: "2026-11-15", amount_due_xaf: 45000, paid_at: null }],
    });
    // 15000 sur 45000 d'une seule échéance (30 j) → 15000/45000 × 30 = 10 j → palier 7.
    const screen = await handleLockPayAmountReply(staff, "i1", "15000", baseDeps(db.supabase));
    expect(db.payments[0]).toMatchObject({ amount_xaf: 15000 });
    expect(db.installmentUpdates[0]).toMatchObject({ amount_paid_xaf: 15000, paid_at: null });
    expect(db.audits.some((a) => a.action === "payment" && (a.detail as Record<string, unknown>)?.partial === true)).toBe(true);
    expect(screen.text).toContain("Acompte");
    expect(screen.text.replace(/\s/g, "")).toContain("30000FCFA"); // reste 45000 − 15000
  });

  it("deuxième acompte qui solde l'échéance : pose paid_at et cumule le montant", async () => {
    const db = makeDb({
      installment: { id: "i1", device_id: "dev-1", due_date: "2026-11-15", amount_due_xaf: 45000, amount_paid_xaf: 15000, paid_at: null },
      device: { status: "locked", model: "Galaxy A14" },
      // Après ce versement, plus aucune échéance impayée → crédit soldé.
      installmentAll: [{ due_date: "2026-11-15", amount_due_xaf: 45000, paid_at: "2026-11-20T10:00:00Z" }],
    });
    const screen = await handleLockPayAmountReply(staff, "i1", "30000", baseDeps(db.supabase));
    const upd = db.installmentUpdates[0];
    expect(upd.amount_paid_xaf).toBe(45000); // 15000 déjà + 30000
    expect(upd.paid_at).not.toBeNull();
    expect(db.payments[0]).toMatchObject({ amount_xaf: 30000 }); // incrément seul
    expect(db.deviceUpdates[0]).toMatchObject({ status: "settled" });
    expect(screen.text).toContain("soldé");
  });

  it("dépassement : enregistre le montant tel quel et solde l'échéance", async () => {
    const db = makeDb({
      installment: { id: "i1", device_id: "dev-1", due_date: "2026-11-15", amount_due_xaf: 45000, amount_paid_xaf: 0, paid_at: null },
      device: { status: "locked", model: "Galaxy A14" },
      installmentAll: [{ due_date: "2026-11-15", amount_due_xaf: 45000, paid_at: "2026-11-20T10:00:00Z" }],
    });
    const screen = await handleLockPayAmountReply(staff, "i1", "50000", baseDeps(db.supabase));
    expect(db.payments[0]).toMatchObject({ amount_xaf: 50000 });
    expect(db.installmentUpdates[0].paid_at).not.toBeNull();
    expect(screen.text).not.toContain("Acompte");
  });
});
