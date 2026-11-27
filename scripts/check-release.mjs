// Checks that a release tag agrees with the version the repository declares.
//
//   node scripts/check-release.mjs v1.2.3           fails unless every place names 1.2.3
//   node scripts/check-release.mjs --notes v1.2.3   prints the changelog section of 1.2.3
//   node scripts/check-release.mjs --self-test      checks the checks against fixtures
//
// The version appears as `MARKETING_VERSION` in apps/macos/BuildSupport/Interleaf.xcconfig, as
// `version` in the root package.json, and as the changelog heading `## [1.2.3] - YYYY-MM-DD`,
// whose date must be a real day and whose section must list at least one change. The tag is
// `v1.2.3`: three numbers of up to five digits without leading zeros, the grammar the update check
// of the application accepts.

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const FILES = {
    xcconfig: "apps/macos/BuildSupport/Interleaf.xcconfig",
    packageJson: "package.json",
    changelog: "CHANGELOG.md",
};

const VERSION = /^v((?:0|[1-9]\d{0,4})\.(?:0|[1-9]\d{0,4})\.(?:0|[1-9]\d{0,4}))$/u;

/** Whether `date`, written YYYY-MM-DD, names a day of the calendar. */
function isDay(date) {
    const parsed = new Date(`${date}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

/** The section of `version` in the changelog: its heading's date and its text. */
function changelogSection(changelog, version) {
    const lines = changelog.split("\n");
    const heading = new RegExp(
        `^## \\[${version.replaceAll(".", "\\.")}\\] - (\\d{4}-\\d{2}-\\d{2})$`,
        "u",
    );
    const start = lines.findIndex((line) => heading.test(line));
    if (start === -1) return undefined;
    const end = lines.findIndex((line, index) => index > start && line.startsWith("## "));
    return {
        date: heading.exec(lines[start])[1],
        text: lines
            .slice(start + 1, end === -1 ? undefined : end)
            .join("\n")
            .trim(),
    };
}

/** The problems that keep `tag` from being released from these files; empty when it can be. */
export function releaseProblems(tag, { xcconfig, packageJson, changelog }) {
    const match = VERSION.exec(tag);
    if (match === null)
        return [
            `The tag ${tag} does not have the form v<major>.<minor>.<patch>, three numbers of up to five digits without leading zeros.`,
        ];
    const version = match[1];
    const problems = [];
    const marketing = /^MARKETING_VERSION = (\S+)$/mu.exec(xcconfig)?.[1];
    if (marketing !== version)
        problems.push(
            `${FILES.xcconfig} sets MARKETING_VERSION to ${marketing ?? "nothing"}, not ${version}.`,
        );
    let manifest;
    try {
        manifest = JSON.parse(packageJson).version;
    } catch {
        manifest = undefined;
    }
    if (manifest !== version)
        problems.push(
            `${FILES.packageJson} has the version ${manifest ?? "nothing"}, not ${version}.`,
        );
    const section = changelogSection(changelog, version);
    if (section === undefined)
        problems.push(`${FILES.changelog} has no heading "## [${version}] - YYYY-MM-DD".`);
    else {
        if (!isDay(section.date))
            problems.push(
                `${FILES.changelog} dates ${version} ${section.date}, which is not a day.`,
            );
        if (!/^[-*] \S/mu.test(section.text))
            problems.push(`${FILES.changelog} lists no change under ${version}.`);
    }
    return problems;
}

async function readFiles() {
    const entries = await Promise.all(
        Object.entries(FILES).map(async ([key, path]) => [
            key,
            await readFile(new URL(path, `file://${root}`), "utf8"),
        ]),
    );
    return Object.fromEntries(entries);
}

function selfTest() {
    const agreeing = {
        xcconfig: "PRODUCT_NAME = Interleaf\nMARKETING_VERSION = 1.2.3\n",
        packageJson: JSON.stringify({ name: "interleaf", version: "1.2.3" }),
        changelog:
            "# Changelog\n\n## [Unreleased]\n\n## [1.2.3] - 2027-01-04\n\n### Added\n\n- A thing.\n\n## [1.2.2] - 2026-12-01\n\n- Earlier.\n",
    };
    const cases = [
        ["files that agree", "v1.2.3", agreeing, 0],
        ["a tag without v", "1.2.3", agreeing, 1],
        ["a prerelease tag", "v1.2.3-beta.1", agreeing, 1],
        [
            "another marketing version",
            "v1.2.3",
            { ...agreeing, xcconfig: "MARKETING_VERSION = 1.2.4\n" },
            1,
        ],
        [
            "another manifest version",
            "v1.2.3",
            { ...agreeing, packageJson: '{"version":"1.2.0"}' },
            1,
        ],
        [
            "no changelog section",
            "v1.2.4",
            {
                ...agreeing,
                xcconfig: "MARKETING_VERSION = 1.2.4\n",
                packageJson: '{"version":"1.2.4"}',
            },
            1,
        ],
        [
            "an empty section",
            "v1.2.3",
            {
                ...agreeing,
                changelog: "## [1.2.3] - 2027-01-04\n\n## [1.2.2] - 2026-12-01\n- Earlier.\n",
            },
            1,
        ],
        ["a leading zero", "v1.02.3", agreeing, 1],
        ["a number of six digits", "v1.2.123456", agreeing, 1],
        [
            "a date that is not a day",
            "v1.2.3",
            { ...agreeing, changelog: "## [1.2.3] - 2027-02-30\n\n- A thing.\n" },
            1,
        ],
        [
            "a section without a list item",
            "v1.2.3",
            { ...agreeing, changelog: "## [1.2.3] - 2027-01-04\n\n### Added\n" },
            1,
        ],
        [
            "a section without a date",
            "v1.2.3",
            { ...agreeing, changelog: "## [1.2.3]\n\n- A thing.\n" },
            1,
        ],
    ];
    const failures = [];
    for (const [name, tag, files, expected] of cases) {
        const found = releaseProblems(tag, files).length;
        if (found !== expected)
            failures.push(`${name}: ${String(found)} problems, expected ${String(expected)}`);
    }
    const notes = changelogSection(agreeing.changelog, "1.2.3")?.text;
    if (notes !== "### Added\n\n- A thing.")
        failures.push(`the notes of 1.2.3 are ${JSON.stringify(notes)}`);
    return failures;
}

const args = process.argv.slice(2);
if (args[0] === "--self-test") {
    const failures = selfTest();
    for (const failure of failures) console.error(failure);
    if (failures.length > 0) process.exit(1);
    console.log("The release checks pass their fixtures.");
} else if (args.length === 1 || (args.length === 2 && args[0] === "--notes")) {
    const tag = args.at(-1);
    const files = await readFiles();
    const problems = releaseProblems(tag, files);
    for (const problem of problems) console.error(problem);
    if (problems.length > 0) process.exit(1);
    if (args[0] === "--notes") console.log(changelogSection(files.changelog, tag.slice(1)).text);
    else console.log(`${tag} agrees with the declared version.`);
} else {
    console.error(
        "usage: node scripts/check-release.mjs [--notes] v<major>.<minor>.<patch> | --self-test",
    );
    process.exit(2);
}
