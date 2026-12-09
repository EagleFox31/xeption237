import { describe, expect, it } from "vitest";
import {
  LOCK_PAY_APK_URL_DEFAULT,
  LOCK_PAY_APP_DOWNLOAD_CB,
  buildAppDownloadCaption,
  formatReleaseVersionLabel,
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

  it("affiche la ligne version quand un label est fourni", () => {
    const caption = buildAppDownloadCaption("https://ex.test/app.apk", (v) => v, "0.2.9 (build 12)");
    expect(caption).toContain("Version 0.2.9 (build 12)");
  });

  it("omet la ligne version quand le label est null ou vide", () => {
    expect(buildAppDownloadCaption("https://ex.test/app.apk", (v) => v, null)).not.toContain("Version");
    expect(buildAppDownloadCaption("https://ex.test/app.apk", (v) => v, "  ")).not.toContain("Version");
  });

  it("échappe le label de version (pas d'injection HTML)", () => {
    const esc = (v: string) => v.replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const caption = buildAppDownloadCaption("https://ex.test/app.apk", esc, "<b>x");
    expect(caption).toContain("Version &lt;b&gt;x");
    expect(caption).not.toContain("Version <b>x");
  });
});

describe("formatReleaseVersionLabel", () => {
  it("combine version_name et version_code", () => {
    expect(formatReleaseVersionLabel("0.2.9", 12)).toBe("0.2.9 (build 12)");
  });

  it("version_name seul", () => {
    expect(formatReleaseVersionLabel("0.2.9", null)).toBe("0.2.9");
    expect(formatReleaseVersionLabel("0.2.9")).toBe("0.2.9");
  });

  it("version_code seul", () => {
    expect(formatReleaseVersionLabel(null, 12)).toBe("build 12");
    expect(formatReleaseVersionLabel("  ", 12)).toBe("build 12");
  });

  it("renvoie null quand rien d'exploitable", () => {
    expect(formatReleaseVersionLabel(null, null)).toBeNull();
    expect(formatReleaseVersionLabel("", undefined)).toBeNull();
    expect(formatReleaseVersionLabel("0.2.9", Number.NaN)).toBe("0.2.9");
  });
});
