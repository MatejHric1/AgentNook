import { describe, expect, it } from "vitest";
import { detectLang, translate } from "./i18n";
import { sk } from "./locales/sk";

describe("detectLang", () => {
  it("prefers the saved choice", () => {
    expect(detectLang("en", "sk-SK")).toBe("en");
    expect(detectLang("sk", "en-US")).toBe("sk");
  });
  it("falls back to the system language, then English", () => {
    expect(detectLang(null, "sk-SK")).toBe("sk");
    expect(detectLang(null, "cs-CZ")).toBe("sk");
    expect(detectLang(null, "de-DE")).toBe("en");
    expect(detectLang("klingon", undefined)).toBe("en");
  });
});

describe("translate", () => {
  it("returns the English text when there is no translation", () => {
    expect(translate({}, "Hello")).toBe("Hello");
  });
  it("fills in placeholders", () => {
    expect(translate({ "{0} of {1}": "{0} z {1}" }, "{0} of {1}", [3, 10])).toBe("3 z 10");
    expect(translate({}, "Version {0}", ["0.1.1"])).toBe("Version 0.1.1");
  });
});

describe("Slovak dictionary", () => {
  it("keeps the placeholders of every text", () => {
    const marks = (text: string) => (text.match(/\{\d+\}/g) ?? []).sort().join();
    for (const [en, translated] of Object.entries(sk)) {
      expect(marks(translated), en).toBe(marks(en));
    }
  });
});
