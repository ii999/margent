/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import type { TSchema } from "typebox";
import { Check } from "typebox/value";
import { describe, expect, it } from "vitest";
import {
  MacChromeState,
  MobileChromeState,
  parseShellAction,
  Preferences,
  shellActionFields,
  TEXT_SIZES,
  WindowsChromeState,
} from "./shell.js";

const root = new URL("../../../", import.meta.url);
const samples = (name: string): unknown[] =>
  JSON.parse(
    readFileSync(new URL(`packages/protocol/fixtures/shell/${name}.json`, root), "utf8"),
  ) as unknown[];

interface Shape {
  anyOf?: TSchema[];
  properties?: Record<string, TSchema>;
  required?: string[];
  items?: TSchema;
  enum?: unknown[];
  const?: unknown;
  type?: string;
}

/** The parts of `schema` that no value shows: an enum's value, a flag's state, an absent field. */
function missing(schema: TSchema, values: readonly unknown[], path = ""): string[] {
  const shape = schema as Shape;
  const lacks = (expected: readonly unknown[]) =>
    expected.filter((item) => !values.includes(item)).map((item) => `${path} = ${String(item)}`);
  if (values.length === 0) return [`${path} has no value`];
  if (shape.anyOf) {
    return shape.anyOf.flatMap((option) =>
      missing(
        option,
        values.filter((value) => Check(option, value)),
        path,
      ),
    );
  }
  if (shape.properties) {
    return Object.entries(shape.properties).flatMap(([name, field]) => {
      const present = (values as Record<string, unknown>[]).filter((value) => name in value);
      const always = present.length === values.length && !shape.required?.includes(name);
      return [
        ...(always ? [`${path}.${name} is never absent`] : []),
        ...missing(
          field,
          present.map((value) => value[name]),
          `${path}.${name}`,
        ),
      ];
    });
  }
  if (shape.items) return missing(shape.items, (values as unknown[][]).flat(), `${path}[]`);
  if (shape.enum) return lacks(shape.enum);
  if (shape.const !== undefined) return lacks([shape.const]);
  if (shape.type === "boolean") return lacks([true, false]);
  return [];
}

describe("the samples that the native applications decode", () => {
  it.each([
    ["macos", MacChromeState],
    ["windows", WindowsChromeState],
    ["mobile", MobileChromeState],
    ["preferences", Preferences],
  ] as const)("%s follow the contract and show all of it", (name, schema) => {
    const values = samples(name);
    expect(values.filter((value) => !Check(schema, value))).toEqual([]);
    // The states of a phone only carry the preferences, which have samples of their own.
    expect(
      missing(schema, values).filter(
        (gap) => name !== "mobile" || !gap.startsWith(".preferences."),
      ),
    ).toEqual([]);
  });

  it("include every text size", () => {
    const sizes = (samples("preferences") as Preferences[]).flatMap(
      ({ textSize }) => textSize ?? [],
    );
    expect(new Set(sizes)).toEqual(new Set(TEXT_SIZES));
  });
});

describe("parseShellAction", () => {
  it.each([
    [{ type: "openFind", query: null }, { type: "openFind" }],
    [{ type: "openFind", query: "  " }, { type: "openFind" }],
    [{ type: "openLibrarySettings", section: "general" }, { type: "openLibrarySettings" }],
    [
      { type: "turnPage", direction: 1, x: Number.NaN, y: 4, axis: "z", extra: true },
      { type: "turnPage", direction: 1, y: 4 },
    ],
    [
      { type: "openChapter", chapterId: "c1", blockId: null },
      { type: "openChapter", chapterId: "c1" },
    ],
  ])("leaves out an unusable optional field of %j", (sent, read) => {
    expect(parseShellAction(sent)).toEqual(read);
  });

  it.each([
    null,
    "goBack",
    {},
    { type: "unknown" },
    { type: "toString" },
    { type: "openChapter" },
    { type: "turnPage", direction: 2 },
    { type: "importPaths", paths: [] },
    { type: "pageTurnGesture", phase: "began", dx: Infinity, dy: 0, x: 0, y: 0, timestamp: 0 },
  ])("refuses %j", (sent) => {
    expect(parseShellAction(sent)).toBeNull();
  });
});

/**
 * The web core ignores an action it does not know, so a misspelled one would fail silently. The
 * native applications write each action as a literal where they send it, which these patterns find.
 */
const SOURCES = [
  { app: "macOS", folder: "apps/macos/Margent/", literal: /\[\s*"type": ("\w+")([^\]]*)/gu },
  { app: "iOS", folder: "apps/ios/Margent/", literal: /\[\s*"type": ("\w+")([^\]]*)/gu },
  {
    app: "Android",
    folder: "apps/android/app/src/main/kotlin/",
    literal: /dispatchAction\(\s*buildJsonObject \{\s*put\("type", ("\w+")\)([^}]*)/gu,
  },
  {
    app: "Windows",
    folder: "apps/windows/",
    literal:
      /(?:SendAction|SendReadingAction|ActionRequested\?\.Invoke)\(\s*new \{ type = ([^,}]+)([^}]*)/gu,
  },
];

const FIELD = {
  macOS: /"(\w+)":\s*([^,\n]+)/gu,
  iOS: /"(\w+)":\s*([^,\n]+)/gu,
  Android: /put\("(\w+)", ([^\n]+)\)/gu,
  Windows: /, (\w+)(?: = ([^,}]+))?/gu,
} as Record<string, RegExp>;

describe.each(SOURCES)("the actions that $app sends", ({ app, folder, literal }) => {
  const directory = new URL(folder, root);
  const sent = readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter(
      (path) =>
        /\.(?:swift|kt|cs)$/u.test(path) && !/(?:^|[\\/])(?:bin|obj|build|Tests)[\\/]/u.test(path),
    )
    .flatMap((path) =>
      [
        ...readFileSync(new URL(path.replaceAll("\\", "/"), directory), "utf8").matchAll(literal),
      ].flatMap(([, types = "", rest = ""]) =>
        [...types.matchAll(/"(\w+)"/gu)].map(([, type]) => ({
          path,
          type,
          fields: [...rest.matchAll(FIELD[app] ?? /$^/gu)].map(([, name = "", value = ""]) => ({
            name,
            value: value.trim(),
          })),
        })),
      ),
    );

  it("are in the contract with their fields", () => {
    expect(sent.map(({ type }) => type)).toContain("turnPage");
    const wrong = sent.flatMap(({ path, type, fields }) => {
      const known = shellActionFields(type);
      if (known === undefined) return [`${path}: unknown action ${String(type)}`];
      return [
        ...known.required
          .filter((name) => !fields.some((field) => field.name === name))
          .map((name) => `${path}: ${String(type)} lacks ${name}`),
        ...fields.flatMap(({ name, value }) => {
          const schema = known.properties[name];
          if (schema === undefined) return [`${path}: ${String(type)} has no field ${name}`];
          const written = /^(?:"[^"$\\]*"|-?\d+|true|false)$/u.test(value);
          return written && !Check(schema, JSON.parse(value))
            ? [`${path}: ${String(type)} cannot take ${name} = ${value}`]
            : [];
        }),
      ];
    });
    expect(wrong).toEqual([]);
  });
});
