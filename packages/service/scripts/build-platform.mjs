import { execFileSync } from "node:child_process";

if (process.platform === "darwin") {
    execFileSync(process.env.npm_execpath ?? "pnpm", ["run", "build:sweep"], {
        stdio: "inherit",
    });
}
