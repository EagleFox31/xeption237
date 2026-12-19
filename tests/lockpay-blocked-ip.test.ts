import { describe, it, expect } from "vitest";
import { isBlockedIp } from "../supabase/functions/_shared/lockPayEnrollmentRequest.ts";

describe("isBlockedIp — liste de blocage de l'annonce Lock-Pay", () => {
  it("laisse tout passer quand la liste est vide ou absente", () => {
    expect(isBlockedIp(undefined, "203.0.113.7")).toBe(false);
    expect(isBlockedIp("", "203.0.113.7")).toBe(false);
  });

  it("bloque une adresse listée, espaces tolérés", () => {
    expect(isBlockedIp("198.51.100.1, 203.0.113.7", "203.0.113.7")).toBe(true);
  });

  it("ne bloque ni une adresse voisine ni une adresse inconnue", () => {
    expect(isBlockedIp("203.0.113.7", "203.0.113.70")).toBe(false);
    expect(isBlockedIp("203.0.113.7", null)).toBe(false);
  });
});
