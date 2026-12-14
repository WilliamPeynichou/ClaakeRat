import { describe, expect, it } from "vitest";
import { parseFiche } from "../src/index.ts";
import { fiche } from "./sample.ts";

describe("fiche schema", () => {
  it("builds the envelope read by the server", () => {
    expect(fiche).toMatchObject({
      schemaVersion: 1,
      kind: "component",
      title: "#site-header, example.com",
      source: { url: "https://example.com/pricing", title: "Pricing", capturedAt: "2026-12-14T13:00:00Z" },
      viewport: { width: 1440, height: 900, dpr: 2 },
    });
  });

  it("round-trips through JSON", () => {
    expect(parseFiche(JSON.parse(JSON.stringify(fiche)))).toEqual(fiche);
  });

  it("rejects an unknown schema version and a broken node", () => {
    expect(() => parseFiche({ ...fiche, schemaVersion: 2 })).toThrow();
    const broken = structuredClone(fiche);
    delete (broken.analysis.tree.children?.[0] as { box?: unknown }).box;
    expect(() => parseFiche(broken)).toThrow();
  });
});
