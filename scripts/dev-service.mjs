// Runs the built service for development in a browser, on a fixed port with a fixed secret and a
// data folder under .dev/, or the one INTERLEAF_DEV_DATA names. Build first with `pnpm build`. The browser needs the cookie
// `interleaf_secret` with the secret below, set on http://127.0.0.1:<port>.

import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = Number(process.env.INTERLEAF_DEV_PORT ?? 4317);
const dataFolder = process.env.INTERLEAF_DEV_DATA ?? `${root}.dev/dev-data`;
mkdirSync(dataFolder, { recursive: true });

const child = spawn(process.execPath, [`${root}packages/service/dist/service.mjs`], {
    stdio: ["pipe", "inherit", "inherit"],
});
child.stdin.write(
    `${JSON.stringify({ secret: "0".repeat(64), webRoot: `${root}packages/web/dist`, dataFolder, port })}\n`,
);
// No model credentials, as the shell hands over when the Keychain holds none.
child.stdin.write(
    `${JSON.stringify({ type: "credentials", credentials: {}, agreed: [], endpoints: [] })}\n`,
);
child.on("exit", (status) => process.exit(status ?? 1));
for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => child.stdin.end());
}
