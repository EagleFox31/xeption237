import { describe, expect, it } from "vitest";
import {
  LOCK_PAY_APK_URL_DEFAULT,
  LOCK_PAY_APP_DOWNLOAD_CB,
  buildAppDownloadCaption,
} from "../supabase/functions/_shared/lockPayApp";

describe("lockPayApp — URL & callback", () => {
  it("l'URL par défaut est publique, HTTPS et pointe l'APK", () => {
    expect(LOCK_PAY_APK_URL_DEFAULT).toMatch(/^https:\/\//);
    expect(LOCK_PAY_APK_URL_DEFAULT.endsWith(".apk")).toBe(true);
  });

  it("le callback du bouton tient dans la limite Telegram (64 octets)", () => {
    expect(new TextEncoder().encode(LOCK_PAY_APP_DOWNLOAD_CB).length).toBeLessThanOrEqual(64);
  });
});

describe("buildAppDownloadCaption", () => {
  it("inclut l'URL et le rappel « sources inconnues »", () => {
    const caption = buildAppDownloadCaption("https://ex.test/app.apk");
    expect(caption).toContain("https://ex.test/app.apk");
    expect(caption.toLowerCase()).toContain("sources inconnues");
  });

  it("échappe l'URL via l'escapeHtml injecté (pas d'injection HTML)", () => {
    const esc = (v: string) => v.replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const caption = buildAppDownloadCaption("https://ex.test/a?x=<b>", esc);
    expect(caption).toContain("https://ex.test/a?x=&lt;b&gt;");
    expect(caption).not.toContain("x=<b>");
  });

  it("sans escapeHtml, renvoie l'URL telle quelle (défaut identité)", () => {
    expect(buildAppDownloadCaption("https://ex.test/app.apk")).toContain("https://ex.test/app.apk");
  });
});
