import { describe, it, expect, vi } from "vitest";
import { dispatchAnnounceToNotify } from "../supabase/functions/_shared/lockPayNotifyDispatch.ts";

/**
 * Contrat de DISPONIBILITÉ / DURABILITÉ du dispatch Notify (modèle B), test MOCKÉ.
 *
 * Le provider (Notify) est stubbé via `fetchImpl` : aucun appel réseau réel, aucune clé live requise.
 * On couvre l'équivalent côté SOURCE du probe « JSON invalide → 400 sans appel provider » :
 *   1. rien de légitime à envoyer (0 destinataire Direction) ⇒ ZÉRO appel provider ;
 *   2. le provider refuse (HTTP 400) ⇒ DROP, un seul appel, pas de resend aveugle, outbox marquée `drop`.
 *
 * NB : le handler HTTP de `lockpay_announce` (parse `req.json()` → 400 `invalid_json` AVANT tout
 * dispatch) n'est pas importable en Vitest (import VALEUR `npm:@supabase/supabase-js@2` + fonction
 * anonyme dans `Deno.serve`). La garantie « entrée malformée ⇒ aucune émission » est donc vérifiée
 * ici à la frontière provider, seul endroit où « appel provider » a un sens côté source.
 */

// ── Données fictives (aucun appareil réel, aucun secret, aucun chat id réel) ───────────────────
const DEVICE_ID = "3f2a9c7b-1d4e-4a6b-8c9d-0e1f2a3b4c5d";
const BASE_URL = "https://notify.example.test";
const INGEST_KEY = "test-ingest-key-fictive";
const AUTH_USER_ID = "11111111-1111-4111-8111-111111111111";
const TELEGRAM_USER_ID = "100000001";
const DIRECTION_EMAIL = "direction@example.test";

/**
 * Faux client Supabase minimal : chaque méthode de requête renvoie le MÊME objet (chaînable) qui est
 * aussi « awaitable » (thenable) et résout vers le `{ data, error }` configuré pour la table. Couvre
 * les chaînes réellement appelées : `from().select().is().limit()`, `from().select().ilike().limit()`,
 * `schema().from().upsert()`, `schema().from().update().eq()`, et `auth.admin.getUserById()`.
 */
function makeQuery(result: unknown) {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "is", "ilike", "limit", "eq", "upsert", "update", "insert"]) {
    q[m] = () => q;
  }
  // Thenable : `await q` (à n'importe quelle profondeur de chaîne) résout vers `result`.
  q.then = (resolve: (v: unknown) => unknown) => resolve(result);
  return q;
}

interface FakeSupabaseConfig {
  links: unknown[];
  user: { email?: string; banned_until?: string } | null;
  staff: unknown[];
  onUpsert?: (row: unknown) => void;
  onUpdate?: (row: unknown) => void;
}

function makeFakeSupabase(cfg: FakeSupabaseConfig) {
  const publicFrom = (table: string) => {
    if (table === "telegram_staff_links") return makeQuery({ data: cfg.links, error: null });
    if (table === "staff") return makeQuery({ data: cfg.staff, error: null });
    return makeQuery({ data: [], error: null });
  };
  // `schema("lock_pay").from("notify_dispatch")` : upsert/update → capture + { error: null }.
  const lockPayQuery = () => {
    const q = makeQuery({ error: null });
    q.upsert = (row: unknown) => {
      cfg.onUpsert?.(row);
      return q;
    };
    q.update = (row: unknown) => {
      cfg.onUpdate?.(row);
      return q;
    };
    return q;
  };
  return {
    from: publicFrom,
    schema: () => ({ from: lockPayQuery }),
    auth: {
      admin: {
        getUserById: async () => ({ data: { user: cfg.user }, error: null }),
      },
    },
  } as never;
}

describe("dispatch Notify — contrat de disponibilité (provider stubbé)", () => {
  it("0 destinataire Direction ⇒ ZÉRO appel provider (rien de légitime à envoyer)", async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(new Response("{}", { status: 200 })));
    const supabase = makeFakeSupabase({ links: [], user: null, staff: [] });

    const summary = await dispatchAnnounceToNotify({
      supabase,
      baseUrl: BASE_URL,
      ingestKey: INGEST_KEY,
      deviceId: DEVICE_ID,
      announceCount: 1,
      model: "Appareil de test",
      androidRelease: "14",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(fetchImpl).not.toHaveBeenCalled(); // aucune émission vers Notify
    expect(summary).toEqual({ recipients: 0, accepted: 0, dropped: 0 });
  });

  it("provider répond 400 ⇒ DROP, un seul appel, pas de resend aveugle, outbox marquée drop", async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(new Response("{}", { status: 400 })));
    const updates: unknown[] = [];
    const supabase = makeFakeSupabase({
      links: [{ telegram_user_id: TELEGRAM_USER_ID, auth_user_id: AUTH_USER_ID }],
      user: { email: DIRECTION_EMAIL },
      staff: [{ email: DIRECTION_EMAIL, role: "direction" }],
      onUpdate: (row) => updates.push(row),
    });

    const summary = await dispatchAnnounceToNotify({
      supabase,
      baseUrl: BASE_URL,
      ingestKey: INGEST_KEY,
      deviceId: DEVICE_ID,
      announceCount: 1,
      model: "Appareil de test",
      androidRelease: "14",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    // 1 destinataire, 400 n'est PAS un 429 → aucun retry : un seul appel réseau.
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(summary).toEqual({ recipients: 1, accepted: 0, dropped: 1 });
    // Outbox : la ligne est marquée `drop` (pas `accepted`, pas de rejeu).
    expect(updates).toHaveLength(1);
    expect((updates[0] as { status?: string }).status).toBe("drop");
  });

  it("l'URL appelée est l'endpoint de contrat Notify, avec l'en-tête d'auth producteur", async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(new Response("{}", { status: 202 })));
    const supabase = makeFakeSupabase({
      links: [{ telegram_user_id: TELEGRAM_USER_ID, auth_user_id: AUTH_USER_ID }],
      user: { email: DIRECTION_EMAIL },
      staff: [{ email: DIRECTION_EMAIL, role: "direction" }],
    });

    const summary = await dispatchAnnounceToNotify({
      supabase,
      baseUrl: BASE_URL + "/", // slash final volontaire → doit être normalisé
      ingestKey: INGEST_KEY,
      deviceId: DEVICE_ID,
      announceCount: 1,
      model: null,
      androidRelease: null,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(summary).toEqual({ recipients: 1, accepted: 1, dropped: 0 });
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${BASE_URL}/v1/dispatch/xeption/telegram`);
    expect((init.headers as Record<string, string>)["x-notify-auth"]).toBe(INGEST_KEY);
    expect(init.method).toBe("POST");
  });
});
