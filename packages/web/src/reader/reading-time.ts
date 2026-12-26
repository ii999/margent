import type { ReadingPath } from "@margent/document";
import type { Translator } from "../i18n/i18n.js";

export function duration(t: Translator, seconds: number) {
  return seconds < 60
    ? t("path.seconds", { count: seconds })
    : t("path.minuteCount", { count: Math.ceil(seconds / 60) });
}

export function routeTitle(t: Translator, path: ReadingPath) {
  const seconds = path.steps.reduce((sum, step) => sum + step.seconds, 0);
  return seconds ? t("path.total", { duration: duration(t, seconds) }) : t("path.heading");
}

const units =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const tens = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const digits = "零一二三四五六七八九";

function amount(value: string) {
  if (value === "半" || value === "half") return 0.5;
  if (value === "a" || value === "an") return 1;
  if (/^\d/u.test(value)) return Number(value);
  if (/^[a-z]/u.test(value)) {
    const [first = "", second = ""] = value.split(/[ -]/u);
    const count = units.indexOf(first);
    if (count >= 0) return second ? undefined : count;
    const ten = tens.indexOf(first);
    const one = second ? units.indexOf(second) : 0;
    if (ten >= 0 && one >= 0 && one < 10) return (ten + 2) * 10 + one;
    return;
  }
  const match =
    /^(?:([一二三四五六七八九])百零?)?(?:([一二三四五六七八九]?)十)?([一二三四五六七八九])?$/u.exec(
      value.replace("两", "二"),
    );
  if (!match) return;
  const digit = (s: string | undefined) => (s ? digits.indexOf(s) : 0);
  return digit(match[1]) * 100 + (match[2] === "" ? 1 : digit(match[2])) * 10 + digit(match[3]);
}

const quantities = String.raw`半|[零一二三四五六七八九两十百]+|\d+(?:\.\d+)?|\b(?:half|an?|${units.join("|")}|(?:${tens.join("|")})(?:[ -](?:${units.slice(1, 10).join("|")}))?)`;
const durationPhrase = new RegExp(
  String.raw`(${quantities})\s*(?:个)?(半|and a half)?\s*(小时|分钟|minutes?\b|mins?\b|hours?\b|hrs?\b|h(?=\d|\b))`,
  "u",
);
const extraMinutes = new RegExp(
  String.raw`^\s*(?:and\s+)?(${quantities})\s*(?:分钟|minutes?\b|mins?\b|m\b)`,
  "u",
);

/** Prefill a visible, editable time control from common English and Chinese duration phrases. */
export function suggestedMinutes(goal: string): number | undefined {
  const text = goal
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\bhalf an hour/gu, "half hour");
  const match = durationPhrase.exec(text);
  if (!match?.[1] || !match[3]) return;
  const n = amount(match[1]);
  if (!n) return;
  const hours = match[3] === "小时" || match[3].startsWith("h");
  const rest = text.slice(match.index + match[0].length);
  const extra = hours && extraMinutes.exec(rest)?.[1];
  const half = match[2] ?? (hours && rest.startsWith("半"));
  const minutes = Math.round(
    (n + (half ? 0.5 : 0)) * (hours ? 60 : 1) + (extra ? (amount(extra) ?? 0) : 0),
  );
  return Number.isSafeInteger(minutes) && minutes > 0 ? minutes : undefined;
}
