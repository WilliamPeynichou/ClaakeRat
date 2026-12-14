import { describe, expect, it } from "vitest";
import { colorsIn, normalise } from "../src/color.ts";
import { googleFontsFamilies, primaryFamily } from "../src/fonts.ts";

describe("normalise", () => {
  it("writes opaque colours as upper-case hex and translucent ones as rgba", () => {
    expect(normalise("rgb(94, 106, 210)")).toBe("#5E6AD2");
    expect(normalise("rgba(0, 0, 0, 0.1)")).toBe("rgba(0, 0, 0, 0.1)");
    expect(normalise("rgb(0 0 0 / 50%)")).toBe("rgba(0, 0, 0, 0.5)");
    expect(normalise("color(srgb 0.5 0 0.5)")).toBe("#800080");
    expect(normalise("rgba(0, 0, 0, 0)")).toBe("transparent");
  });

  it("normalises every colour of a composite value and trims long decimals", () => {
    const value = normalise("linear-gradient(135deg, rgb(255, 0, 0), rgba(0, 0, 255, 0.5)) 0px 0.123456px");
    expect(value).toBe("linear-gradient(135deg, #FF0000, rgba(0, 0, 255, 0.5)) 0px 0.123px");
    expect(colorsIn(value)).toEqual(["#FF0000", "rgba(0, 0, 255, 0.5)"]);
  });
});

describe("fonts", () => {
  it("reads family names from Google Fonts URLs", () => {
    expect(googleFontsFamilies("https://fonts.googleapis.com/css2?family=Inter:wght@400;500&family=Roboto+Mono&display=swap")).toEqual(["Inter", "Roboto Mono"]);
    expect(googleFontsFamilies("https://fonts.googleapis.com/css?family=Open+Sans:400,700|Lato")).toEqual(["Open Sans", "Lato"]);
  });

  it("takes the first family of a stack", () => {
    expect(primaryFamily('"Inter Variable", system-ui, sans-serif')).toBe("Inter Variable");
  });
});
