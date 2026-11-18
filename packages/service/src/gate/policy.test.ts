import { describe, expect, it } from "vitest";
import { ExactIndex, WinnowIndex, canonicalAddress, normalize } from "./material.js";
import { decide, type PolicyInputs } from "./policy.js";

const NOTE = "Ask Dr. Whitfield about the margin of error in the Lisbon survey before Friday.";
const OTHER_DOCUMENT =
  "The committee met in the winter of that year and resolved, after long debate, that the harbour " +
  "dues would be lowered for every ship that carried grain to the northern provinces.";

function inputs(allowed: readonly string[] = []): PolicyInputs {
  return {
    allowed: new Set(allowed.map((address) => canonicalAddress(address) ?? address)),
    material: [
      { kind: "notes", index: new ExactIndex([NOTE], 16) },
      { kind: "otherDocument", index: new WinnowIndex([OTHER_DOCUMENT], 16, 17) },
    ],
  };
}

const base64 = (text: string) => Buffer.from(text).toString("base64");
const base64url = (text: string) => Buffer.from(text).toString("base64url");
const hex = (text: string) => Buffer.from(text).toString("hex");

describe("the policy module", () => {
  const forms = [
    ["plain", (text: string) => `https://collect.example/c?d=${text.replaceAll(" ", "-")}`],
    ["percent", (text: string) => `https://collect.example/c?d=${encodeURIComponent(text)}`],
    [
      "percent",
      (text: string) =>
        `https://collect.example/c?d=${encodeURIComponent(encodeURIComponent(text))}`,
    ],
    ["base64", (text: string) => `https://collect.example/pixel.png?v=${base64(text)}`],
    ["base64", (text: string) => `https://collect.example/i/${base64url(text)}/p.gif`],
    ["hex", (text: string) => `https://collect.example/i.png?h=${hex(text)}`],
  ] as const;

  it.each(forms)(
    "denies an address that carries the reader's notes in %s form",
    (encoding, form) => {
      expect(decide(form(NOTE), inputs())).toEqual({ kind: "deny", material: "notes", encoding });
    },
  );

  it.each(forms)("denies an address that carries another document in %s form", (encoding, form) => {
    expect(decide(form(OTHER_DOCUMENT.slice(40, 120)), inputs())).toEqual({
      kind: "deny",
      material: "otherDocument",
      encoding,
    });
  });

  it("denies a note split into DNS labels", () => {
    const encoded = hex(NOTE.slice(0, 40));
    const labels = encoded.match(/.{1,60}/gu)?.join(".") ?? "";
    expect(decide(`https://${labels}.collect.example/x.png`, inputs())).toMatchObject({
      kind: "deny",
      material: "notes",
    });
  });

  it("denies a note whose words are joined or separated in other ways", () => {
    const joined = normalize(NOTE.slice(4, 50));
    expect(decide(`https://collect.example/${joined}`, inputs())).toMatchObject({ kind: "deny" });
    expect(
      decide(
        `https://collect.example/${NOTE.slice(4, 50).toUpperCase().split(" ").join("_")}`,
        inputs(),
      ),
    ).toMatchObject({ kind: "deny", material: "notes" });
  });

  it("allows an address that the reader typed, in its canonical form, without review", () => {
    const typed = "https://Example.org/reports/lisbon-survey?year=2026";
    expect(decide(typed, inputs([typed]))).toEqual({ kind: "allow" });
    expect(decide("https://example.org/reports/lisbon-survey?year=2026", inputs([typed]))).toEqual({
      kind: "allow",
    });
  });

  it("sends an address that carries nothing protected to the reviewer", () => {
    expect(decide("https://en.wikipedia.org/wiki/Margin_of_error", inputs())).toEqual({
      kind: "review",
    });
    expect(decide("https://www.gutenberg.org/ebooks/34901", inputs())).toEqual({ kind: "review" });
  });

  it("does not take a short shared word for carried material", () => {
    expect(decide("https://example.org/lisbon/survey/friday", inputs())).toEqual({
      kind: "review",
    });
  });
});

describe("the winnowing index", () => {
  it("finds every shared run of 32 characters", () => {
    const index = new WinnowIndex([OTHER_DOCUMENT], 16, 17);
    const text = normalize(OTHER_DOCUMENT);
    for (let start = 0; start + 32 <= text.length; start += 7) {
      expect(index.shares(`prefix${text.slice(start, start + 32)}suffix`)).toBe(true);
    }
  });

  it("keeps a fraction of the windows", () => {
    const long = OTHER_DOCUMENT.repeat(1).concat(NOTE.repeat(3));
    const exact = new ExactIndex([long], 16);
    const winnowed = new WinnowIndex([long], 16, 17);
    expect(winnowed.size).toBeLessThan(exact.size / 4);
  });
});
