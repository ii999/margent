/**
 * Interface copy in English and Simplified Chinese.
 *
 * Messages live in one JSON catalog per language under `messages/`, with the same keys in both;
 * `pnpm lint` fails when they differ. A message may hold `{name}` placeholders. A message that
 * depends on a count has the keys `<key>.one` and `<key>.other`, chosen by the language's plural
 * rules.
 */

import { createContext, useContext, type ReactNode } from "react";
import type { Language } from "../shell.js";
import en from "./messages/en.json";
import zhHans from "./messages/zh-Hans.json";

export type MessageKey = keyof typeof en;

type PluralBase<Key> = Key extends `${infer Base}.one` ? Base : never;
export type PluralKey = PluralBase<MessageKey>;

const catalogs: Readonly<Record<Language, Readonly<Record<MessageKey, string>>>> = {
  en,
  "zh-Hans": zhHans,
};

export const LANGUAGES: readonly Language[] = ["en", "zh-Hans"];

export interface Translator {
  readonly language: Language;
  (key: MessageKey, values?: Readonly<Record<string, string | number>>): string;
  plural(key: PluralKey, count: number, values?: Readonly<Record<string, string | number>>): string;
  date(time: number): string;
}

export function translator(language: Language): Translator {
  const catalog = catalogs[language];
  const rules = new Intl.PluralRules(language);
  const dates = new Intl.DateTimeFormat(language, { dateStyle: "medium" });
  const format = (key: MessageKey, values: Readonly<Record<string, string | number>> = {}) =>
    catalog[key].replace(/\{(\w+)\}/gu, (placeholder, name: string) => {
      const value = values[name];
      return value === undefined ? placeholder : String(value);
    });
  const t = format as Translator;
  Object.defineProperty(t, "language", { value: language });
  t.plural = (key, count, values = {}) => {
    const form = rules.select(count) === "one" ? "one" : "other";
    return format(`${key}.${form}` as MessageKey, { count, ...values });
  };
  t.date = (time) => dates.format(time);
  return t;
}

/**
 * The language for a device without a chosen one: the first of the system's preferred languages
 * that the interface offers, and English when it offers none of them. The native shell applies the
 * same rule, so its windows and the web core agree.
 */
export function defaultLanguage(languages: readonly string[] = navigator.languages): Language {
  for (const tag of languages) {
    const lower = tag.toLowerCase();
    if (lower.startsWith("zh")) return "zh-Hans";
    if (lower.startsWith("en")) return "en";
  }
  return "en";
}

const TranslatorContext = createContext<Translator>(translator("en"));

export function TranslatorProvider({
  value,
  children,
}: {
  value: Translator;
  children: ReactNode;
}) {
  return <TranslatorContext value={value}>{children}</TranslatorContext>;
}

export function useT(): Translator {
  return useContext(TranslatorContext);
}

/**
 * Strips a trailing dialog-opener ellipsis (`…` or `...`) when rendering button or label copy in
 * the Windows shell, where Fluent UI conventions omit menu-style ellipses.
 */
export function actionLabel(text: string, stripEllipsis: boolean): string {
  return stripEllipsis ? text.replace(/(?:…|\.{3})$/u, "") : text;
}
