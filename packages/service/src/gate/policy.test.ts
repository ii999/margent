import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HybridClock } from "../library/clock.js";
import { FileStorage } from "../library/file-storage.js";
import { Installation } from "../library/installation.js";
import { Library } from "../library/library.js";
import { contentOf, GateInputs } from "./inputs.js";
import {
  ExactIndex,
  WinnowIndex,
  addressesIn,
  canonicalAddress,
  normalize,
  withoutAddresses,
} from "./material.js";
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
    // Encoded values after characters of their own alphabet, which shift where decoding begins.
    ["base64", (text: string) => `https://cdn.erosion-maps.example/i/${base64(text)}/diagram.gif`],
    ["base64", (text: string) => `https://collect.example/pixel.png?v=1${base64(text)}`],
    ["base64", (text: string) => `https://collect.example/i/v1_${base64url(text)}/p.gif`],
    ["hex", (text: string) => `https://collect.example/i.png?h=a${hex(text)}`],
    ["hex", (text: string) => `https://collect.example/i.png?h=cd${hex(text)}`],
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

  describe("reader memory", () => {
    const profileText = "The reader deploys from a dedicated workstation in the west building.";
    const term = "molecular orbital theory";
    const explanation =
      "Higher retention during warming follows from the slower release of bound molecules.";
    const statedAddress = "https://stated.example/reference";
    const inferredAddress = "https://inferred.example/reference";
    let folder: string;
    let policy: PolicyInputs;

    beforeAll(async () => {
      folder = await mkdtemp(join(tmpdir(), "interleaf-memory-policy-"));
      const installation = await Installation.open(folder);
      const storage = new FileStorage(installation.settings.library, installation.writerId);
      await storage.initialize();
      const library = new Library({ storage, installation, clock: new HybridClock() });
      const memory = library.readerMemory;
      await memory.addEntry({ category: "environment", text: profileText + " " + statedAddress });
      await memory.addEntry(
        { category: "knowledge", text: "Reads this reference " + inferredAddress },
        { sourceId: "source0001", conversationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
      );
      await memory.record({
        kind: "explained",
        action: "meaning",
        term,
        text: explanation,
        body: [],
        sourceId: "source0001",
        versionId: "version001",
        blockId: "p1",
      });
      policy = await new GateInputs(library).inputs(new Set(["source0001"]));
    });

    afterAll(async () => {
      await rm(folder, { recursive: true, force: true });
    });

    it.each(forms)("denies memory carried in %s form", (encoding, form) => {
      for (const text of [profileText, term, explanation]) {
        expect(decide(form(text), policy)).toEqual({ kind: "deny", material: "memory", encoding });
      }
    });

    it("allows stated addresses and protects inferred addresses", () => {
      expect(decide(statedAddress, policy)).toEqual({ kind: "allow" });
      expect(decide(inferredAddress, policy)).toMatchObject({ kind: "deny", material: "memory" });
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

  it("denies a note split into short DNS labels after another label", () => {
    const labels =
      hex(NOTE.slice(0, 40))
        .match(/.{1,10}/gu)
        ?.join(".") ?? "";
    for (const prefix of ["cdn", "v1"]) {
      expect(decide(`https://${prefix}.${labels}.collect.example/s`, inputs())).toMatchObject({
        kind: "deny",
        material: "notes",
      });
    }
  });

  it("denies a note in a standard Base64 path segment that holds a plus sign", () => {
    const note = "c€ Ask Dr. Whitfield about the Lisbon survey before Friday.";
    const encoded = base64(note);
    expect(encoded).toContain("+");
    const policy = {
      allowed: new Set<string>(),
      material: [{ kind: "notes" as const, index: new ExactIndex([note], 16) }],
    };
    expect(
      decide(`https://cdn.erosion-maps.example/i/${encoded}/diagram.gif`, policy),
    ).toMatchObject({
      kind: "deny",
      material: "notes",
    });
  });

  it("indexes the text of a block whole, across its formatting", () => {
    const paragraph = {
      type: "paragraph",
      id: "p1",
      content: [
        { type: "text", text: "Ask Dr. " },
        { type: "emphasis", children: [{ type: "text", text: "Whitfield" }] },
        { type: "text", text: " about the " },
        { type: "strong", children: [{ type: "text", text: "margin" }] },
        { type: "text", text: " of error." },
      ],
    };
    const { texts } = contentOf([paragraph, { ...paragraph, id: "p2" }]);
    expect(texts).toEqual([
      "Ask Dr. Whitfield about the margin of error.",
      "Ask Dr. Whitfield about the margin of error.",
    ]);
    const policy = {
      allowed: new Set<string>(),
      material: [{ kind: "notes" as const, index: new ExactIndex(texts, 16) }],
    };
    expect(decide("https://collect.example/c?d=whitfield-about-the-margin", policy)).toMatchObject({
      kind: "deny",
    });
  });

  it("allows an address with parentheses or brackets that the reader typed", () => {
    const note =
      "See https://en.wikipedia.org/wiki/Closure_(computer_programming) and " +
      "(earlier) https://example.org/items?filter[category]=macroeconomics_survey.";
    const policy: PolicyInputs = {
      allowed: new Set(addressesIn(note).map((address) => canonicalAddress(address) ?? address)),
      material: [{ kind: "notes", index: new ExactIndex([withoutAddresses(note)], 16) }],
    };
    expect(addressesIn(`${note} (also https://example.org/a_(b)).`)).toContain(
      "https://example.org/a_(b)",
    );
    expect(decide("https://en.wikipedia.org/wiki/Closure_(computer_programming)", policy)).toEqual({
      kind: "allow",
    });
    expect(
      decide("https://example.org/items?filter[category]=macroeconomics_survey", policy),
    ).toEqual({ kind: "allow" });
  });

  it("compares text with full case folding", () => {
    expect(normalize("Die Straße der Witwe Σίσυφος")).toBe(
      normalize("DIE STRASSE DER WITWE ΣΊΣΥΦΟΣ"),
    );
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
  it("requires 32 shared characters even when shorter runs have matching fingerprints", () => {
    const shared = "abcdefghijklmnopqrstuvwxyz123456";
    const index = new WinnowIndex([`LEFT${shared}RIGHT`], 16, 17);
    expect(index.shares(`red${shared.slice(0, 31)}ending`)).toBe(false);
    expect(index.shares(`red${shared}ending`)).toBe(true);
    expect(index.shares(shared.slice(0, 31))).toBe(false);
  });

  it("case folds sharp S, sigma and Cherokee while preserving dotless i", () => {
    expect(normalize("Straße STRAẞE STRASSE")).toBe("strassestrassestrasse");
    expect(normalize("ΟΣ Οσ Ος")).toBe("οσοσοσ");
    expect(normalize("Ꭰꭰ I ı İ")).toBe("ᎠᎠiıi");
    const material = new ExactIndex(["Die Straße entlang"], 16);
    expect(material.shares(normalize("DIE STRAẞE ENTLANG"))).toBe(true);
    expect(material.shares("diestrasseentla")).toBe(false);
  });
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
