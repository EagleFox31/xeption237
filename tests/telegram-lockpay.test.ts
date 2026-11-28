import { describe, it, expect, vi } from "vitest";
import {
  screenLockPayDevices,
  screenLockPayDevice,
  actionGenerateUnlockCode,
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
    expect(kb[0][0].callback_data).toBe("nav:lp_dev:dev-1");
    expect(kb[1][0].callback_data).toBe("nav:lp_dev:dev-2");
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
  it("affiche la fiche + prochaine échéance + boutons de durée", async () => {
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
    const firstRow = screen.reply_markup.inline_keyboard![0];
    expect(firstRow[0].callback_data).toBe(`nav:lp_gen:dev-1:${DEFAULT_ALLOWED_DURATIONS[0]}`);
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
