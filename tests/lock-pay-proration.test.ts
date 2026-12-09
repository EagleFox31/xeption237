import { describe, it, expect } from "vitest";
import {
  prorateUnlockDays,
  nearestAllowedDuration,
} from "../supabase/functions/_shared/lockPayProration.ts";
import { DEFAULT_ALLOWED_DURATIONS } from "../supabase/functions/_shared/lockPayCode.ts";

describe("nearestAllowedDuration", () => {
  const allowed = [7, 14, 30];

  it("renvoie le palier exact quand days tombe dessus", () => {
    expect(nearestAllowedDuration(7, allowed)).toBe(7);
    expect(nearestAllowedDuration(14, allowed)).toBe(14);
    expect(nearestAllowedDuration(30, allowed)).toBe(30);
  });

  it("borne en bas et en haut", () => {
    expect(nearestAllowedDuration(2, allowed)).toBe(7);
    expect(nearestAllowedDuration(0, allowed)).toBe(7);
    expect(nearestAllowedDuration(1000, allowed)).toBe(30);
  });

  it("choisit le plus proche", () => {
    expect(nearestAllowedDuration(9, allowed)).toBe(7); // |7-9|=2 < |14-9|=5
    expect(nearestAllowedDuration(12, allowed)).toBe(14); // |14-12|=2 < |7-12|=5
    expect(nearestAllowedDuration(23, allowed)).toBe(30); // |30-23|=7 < |14-23|=9
  });

  it("en cas d'égalité, prend le palier le plus grand (bénéfice client)", () => {
    expect(nearestAllowedDuration(10.5, allowed)).toBe(14); // équidistant 7/14 → 14
    expect(nearestAllowedDuration(22, allowed)).toBe(30); // équidistant 14/30 → 30
  });

  it("gère une entrée non finie en bornant au min", () => {
    expect(nearestAllowedDuration(Number.NaN, allowed)).toBe(7);
  });
});

describe("prorateUnlockDays", () => {
  it("une échéance pleine sur un crédit mensuel ≈ 30 jours", () => {
    // 2 échéances de 45000 = 90000 sur 60 j ; on paie 45000 → 30 j achetés → palier 30.
    const r = prorateUnlockDays({ amountPaidXaf: 45000, totalCreditXaf: 90000, totalCreditDays: 60 });
    expect(r.daysBought).toBe(30);
    expect(r.durationDays).toBe(30);
    expect(r.fallback).toBe(false);
  });

  it("paiement partiel → moins de jours, mappé sur un palier inférieur", () => {
    // 14000 sur un crédit de 60000 / 60 j → 14 j achetés → palier 14.
    const r = prorateUnlockDays({ amountPaidXaf: 14000, totalCreditXaf: 60000, totalCreditDays: 60 });
    expect(r.daysBought).toBe(14);
    expect(r.durationDays).toBe(14);
  });

  it("petit acompte → plancher au plus petit palier", () => {
    // 5000 sur 90000 / 90 j → 5 j → palier 7 (borné en bas).
    const r = prorateUnlockDays({ amountPaidXaf: 5000, totalCreditXaf: 90000, totalCreditDays: 90 });
    expect(r.daysBought).toBe(5);
    expect(r.durationDays).toBe(7);
  });

  it("gros paiement → plafonné au plus grand palier", () => {
    // 80000 sur 120000 / 120 j → 80 j → palier 30 (borné en haut).
    const r = prorateUnlockDays({ amountPaidXaf: 80000, totalCreditXaf: 120000, totalCreditDays: 120 });
    expect(r.daysBought).toBe(80);
    expect(r.durationDays).toBe(30);
  });

  it("la durée émise reste toujours dans DEFAULT_ALLOWED_DURATIONS", () => {
    for (const amount of [1000, 7000, 15000, 23000, 45000, 90000]) {
      const r = prorateUnlockDays({ amountPaidXaf: amount, totalCreditXaf: 90000, totalCreditDays: 90 });
      expect(DEFAULT_ALLOWED_DURATIONS).toContain(r.durationDays);
    }
  });

  it("repli prudent (palier max) sur entrées inexploitables", () => {
    const max = Math.max(...DEFAULT_ALLOWED_DURATIONS);
    expect(prorateUnlockDays({ amountPaidXaf: 0, totalCreditXaf: 90000, totalCreditDays: 60 }).fallback).toBe(true);
    expect(prorateUnlockDays({ amountPaidXaf: 45000, totalCreditXaf: 0, totalCreditDays: 60 })).toMatchObject({
      durationDays: max,
      fallback: true,
    });
    expect(prorateUnlockDays({ amountPaidXaf: 45000, totalCreditXaf: 90000, totalCreditDays: 0 }).durationDays).toBe(max);
    expect(prorateUnlockDays({ amountPaidXaf: Number.NaN, totalCreditXaf: 90000, totalCreditDays: 60 }).fallback).toBe(true);
  });

  it("respecte une liste de paliers personnalisée", () => {
    const r = prorateUnlockDays({
      amountPaidXaf: 20000,
      totalCreditXaf: 60000,
      totalCreditDays: 90,
      allowedDurations: [10, 20, 60],
    });
    expect(r.daysBought).toBe(30); // 20000/60000 × 90
    expect(r.durationDays).toBe(20); // plus proche de 30 dans {10,20,60}
  });
});
