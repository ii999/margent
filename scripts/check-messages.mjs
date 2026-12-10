// Fails when the interface copy of one language lacks a message that the other has.
//
// It compares the web core's message catalogs, which must have the same keys and the same
// placeholders in each message, and checks that every string of the native shells' string catalogs
// has an English and a Simplified Chinese translation.

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const WEB_CATALOGS = {
    en: "packages/web/src/i18n/messages/en.json",
    "zh-Hans": "packages/web/src/i18n/messages/zh-Hans.json",
};
const SHELL_CATALOGS = [
    "apps/macos/Margent/Localizable.xcstrings",
    "apps/ios/Margent/Localizable.xcstrings",
    "apps/ios/Margent/InfoPlist.xcstrings",
];
const ANDROID_CATALOGS = {
    en: "apps/android/app/src/main/res/values/strings.xml",
    "zh-Hans": "apps/android/app/src/main/res/values-zh-rCN/strings.xml",
};
const LANGUAGES = Object.keys(WEB_CATALOGS);

const problems = [];

async function readJson(path) {
    return JSON.parse(await readFile(new URL(path, `file://${root}`), "utf8"));
}

function placeholders(message) {
    return [...message.matchAll(/\{(\w+)\}/gu)]
        .map((match) => match[1])
        .sort()
        .join(",");
}

const catalogs = Object.fromEntries(
    await Promise.all(
        LANGUAGES.map(async (language) => [language, await readJson(WEB_CATALOGS[language])]),
    ),
);
const allKeys = new Set(LANGUAGES.flatMap((language) => Object.keys(catalogs[language])));
for (const key of [...allKeys].sort()) {
    const present = LANGUAGES.filter((language) => typeof catalogs[language][key] === "string");
    for (const language of LANGUAGES.filter((language) => !present.includes(language))) {
        problems.push(`${WEB_CATALOGS[language]}: no message "${key}"`);
    }
    if (present.length === LANGUAGES.length) {
        const [first, ...rest] = present.map((language) => placeholders(catalogs[language][key]));
        if (rest.some((other) => other !== first)) {
            problems.push(`"${key}": the languages use different placeholders`);
        }
    }
    const base = /^(.*)\.(one|other)$/u.exec(key)?.[1];
    if (base !== undefined && !(allKeys.has(`${base}.one`) && allKeys.has(`${base}.other`))) {
        problems.push(`"${base}": a counted message needs both .one and .other`);
    }
}

for (const catalog of SHELL_CATALOGS) {
    const shell = await readJson(catalog);
    for (const [key, entry] of Object.entries(shell.strings ?? {})) {
        if (entry.shouldTranslate === false) {
            continue;
        }
        for (const language of LANGUAGES) {
            const unit = entry.localizations?.[language]?.stringUnit;
            if (typeof unit?.value !== "string" || unit.value === "") {
                problems.push(`${catalog}: "${key}" has no ${language} translation`);
            }
        }
    }
}

function readAndroidStrings(xml) {
    const withoutComments = xml.replace(/<!--[\s\S]*?-->/gu, "");
    const entries = new Map();
    const pattern = /<string\s+([^>]*)>([\s\S]*?)<\/string>/gu;
    for (const match of withoutComments.matchAll(pattern)) {
        const attrs = match[1] ?? "";
        const value = (match[2] ?? "").trim();
        const name = /\bname="([^"]+)"/u.exec(attrs)?.[1];
        if (!name || /\btranslatable="false"/u.test(attrs)) continue;
        entries.set(name, value);
    }
    return entries;
}

function androidPlaceholders(message) {
    const cleaned = message.replace(/%%/gu, "");
    return [...cleaned.matchAll(/%(?:\d+\$)?[-#+ 0,(]*\d*(?:\.\d+)?[sdfx]/gu)]
        .map((match) => match[0])
        .sort()
        .join(",");
}

const androidCatalogs = Object.fromEntries(
    await Promise.all(
        LANGUAGES.map(async (language) => [
            language,
            readAndroidStrings(
                await readFile(new URL(ANDROID_CATALOGS[language], `file://${root}`), "utf8"),
            ),
        ]),
    ),
);
const allAndroidKeys = new Set(
    LANGUAGES.flatMap((language) => [...androidCatalogs[language].keys()]),
);
for (const key of [...allAndroidKeys].sort()) {
    const present = LANGUAGES.filter((language) => {
        const value = androidCatalogs[language].get(key);
        return typeof value === "string" && value !== "";
    });
    for (const language of LANGUAGES.filter((language) => !present.includes(language))) {
        problems.push(`${ANDROID_CATALOGS[language]}: no string "${key}"`);
    }
    if (present.length === LANGUAGES.length) {
        const [first, ...rest] = present.map((language) =>
            androidPlaceholders(androidCatalogs[language].get(key)),
        );
        if (rest.some((other) => other !== first)) {
            problems.push(`Android "${key}": the languages use different placeholders`);
        }
    }
}

if (problems.length > 0) {
    console.error(problems.join("\n"));
    process.exit(1);
}
