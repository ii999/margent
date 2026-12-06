// Bundles the service into a single ESM file with pi-coding-agent's own package version baked in.
//
// Inside a single-file esbuild bundle, pi-coding-agent's `config.js` is no longer inside its own
// package directory, so reading `package.json` at runtime either picks up Margent's version or
// falls back to `0.0.0`. `pi.dev` uses `VERSION` in `User-Agent` to select a compatible model
// catalog shard and responds 404 to unknown versions, so the bundler replaces the runtime lookup
// with the installed package's exact version.

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const VERSION_LINE = 'export const VERSION = pkg.version || "0.0.0";';

export function piVersionPlugin() {
    return {
        name: "margent-pi-version",
        setup(buildApi) {
            buildApi.onLoad(
                { filter: /[\\/]@earendil-works[\\/]pi-coding-agent[\\/]dist[\\/]config\.js$/ },
                async (args) => {
                    const pkgPath = join(dirname(args.path), "..", "package.json");
                    const [source, pkgText] = await Promise.all([
                        readFile(args.path, "utf8"),
                        readFile(pkgPath, "utf8"),
                    ]);
                    const { version } = JSON.parse(pkgText);
                    if (typeof version !== "string" || version === "") {
                        throw new Error(
                            `Could not determine @earendil-works/pi-coding-agent version from ${pkgPath}.`,
                        );
                    }
                    if (!source.includes(VERSION_LINE)) {
                        throw new Error(
                            `Expected ${VERSION_LINE} in ${args.path}; update build-service.mjs for this pi-coding-agent release.`,
                        );
                    }
                    return {
                        contents: source.replace(
                            VERSION_LINE,
                            `export const VERSION = ${JSON.stringify(version)};`,
                        ),
                        loader: "js",
                    };
                },
            );
        },
    };
}

export async function bundleService(options = {}) {
    const outfile = options.outfile ?? fileURLToPath(new URL("dist/service.mjs", import.meta.url));
    await build({
        entryPoints: [fileURLToPath(new URL("src/main.ts", import.meta.url))],
        bundle: true,
        platform: "node",
        format: "esm",
        target: "node22.19",
        outfile,
        banner: {
            js: "import { createRequire as __margentCreateRequire } from 'node:module'; const require = __margentCreateRequire(import.meta.url);",
        },
        plugins: [piVersionPlugin()],
        ...(options.logLevel === undefined ? {} : { logLevel: options.logLevel }),
    });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    await bundleService();
}
